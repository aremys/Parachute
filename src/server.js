import express from 'express';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { state, save, log, reset } from './state.js';
import { tokenPools, tokenInfo, poolInfo, poolOhlcvMinute, topHolders } from './coingecko.js';
import { depthIndex } from './risk.js';
import {
  tokenBalance,
  buildNonceSetupTx,
  buildExitTxs,
  checkSignedExit,
  buildDisarmTx,
  isPlainWallet,
  buildShadowExits,
  simulateShadow,
} from './solana.js';
import { startWatcher, tick, healthCheck } from './watcher.js';
import { sendTelegram, esc, ripcordLine } from './telegram.js';
import { suggestWallet, armShadow } from './shadow.js';
import { runPreflight } from './preflight.js';
import { resolveToken } from './resolve.js';
import { startBot } from './bot.js';

const app = express();
app.use(express.json({ limit: '1mb' }));
app.use(express.static(fileURLToPath(new URL('../public', import.meta.url))));

const wrap = (fn) => async (req, res) => {
  try {
    res.json(await fn(req, res));
  } catch (e) {
    console.error(e);
    res.status(400).json({ error: e.message });
  }
};

app.get('/api/config', (req, res) => res.json({ threshold: config.riskThreshold, pollSeconds: config.pollSeconds }));

// Step 1: look up the token, its main pool and the wallet's balance; return the nonce-account transaction.
app.post(
  '/api/prepare',
  wrap(async (req) => {
    const { owner, mint } = req.body;
    if (!owner || !mint) throw new Error('owner and mint are required');
    const { pools, source: poolsSource } = await tokenPools(mint);
    const main = pools.find((p) => p.tokenIsBase && p.reserveUsd > 0);
    if (!main) throw new Error('No CoinGecko pool found where this token is the base token.');
    const { info, source: tokenSource } = await tokenInfo(mint);
    const balance = await tokenBalance(owner, mint);
    if (balance.raw === '0') throw new Error(`This wallet holds no ${info.symbol || 'tokens'} for that mint.`);
    const nonce = await buildNonceSetupTx(owner);
    return { token: info, tokenSource, pool: main, poolsSource, otherPools: pools.slice(0, 5), balance, nonce };
  }),
);

// Step 2: build the exit swaps for the user to sign.
app.post(
  '/api/build-exits',
  wrap(async (req) => {
    const { owner, mint, amount, noncePubkey, floorPct } = req.body;
    const slippageBps = Math.round(Math.min(Math.max(Number(floorPct ?? 50), 5), 99) * 100);
    return buildExitTxs({ owner, mint, amount, noncePubkey, slippageBps });
  }),
);

// Step 3: store the signed exits and start watching.
app.post(
  '/api/arm',
  wrap(async (req) => {
    const { owner, mint, noncePubkey, amount, decimals, pool, token, tokenSource, exits, demoThreshold } = req.body;
    if (!exits?.length) throw new Error('No signed exits received');
    const checks = [];
    for (const ex of exits) checks.push({ route: ex.route, ...(await checkSignedExit(ex.signed)) });
    if (!checks.some((c) => c.ok)) throw new Error('None of the signed exits simulate successfully: ' + checks.map((c) => c.err).join('; '));

    const { pool: fresh, source } = await poolInfo(pool.address, mint);
    reset();
    state.armed = {
      at: new Date().toISOString(),
      owner,
      mint,
      noncePubkey,
      amount,
      decimals,
      pool: fresh,
      token,
      tokenSource,
      exits: exits.map((e) => ({ route: e.route, minOutLamports: e.minOutLamports, signed: e.signed })),
      threshold: demoThreshold ? Number(demoThreshold) : config.riskThreshold,
      demo: Boolean(demoThreshold),
      baseline: { peakDepth: depthIndex(fresh), peakAt: source.fetchedAt },
    };
    state.health = { at: new Date().toISOString(), ok: true, results: checks };
    save();
    log(`Armed ${token?.symbol || mint} on pool ${fresh.address} with ${exits.length} exit(s).`);
    await sendTelegram(
      `🪂 <b>Parachute packed for ${esc(token?.symbol || 'your token')}</b>\nYour sale is signed and ready. I only send it if the ripcord pulls.\n\n${ripcordLine(state.armed.threshold, state.armed.demo)}\n\nI\'ll message you here the moment it pulls.\n<i>Data by CoinGecko</i>`,
    );
    setTimeout(tick, 500);
    return { ok: true, checks };
  }),
);

// Shadow mode
app.get('/api/suggest-wallet', wrap(async (req) => suggestWallet(req.query.mint)));
app.post('/api/arm-shadow', wrap(async (req) => armShadow(req.body)));

// Pre-flight Check: a cited verdict before you buy
app.get(
  '/api/preflight/:q',
  wrap(async (req) => {
    const res = await resolveToken(decodeURIComponent(req.params.q));
    if (!res.matches.length) throw new Error(res.how === 'search' ? `No Solana token called "${res.query}" found.` : 'That address is not a token or pool on CoinGecko.');
    return runPreflight(res.matches[0].mint);
  }),
);

app.get('/api/status', (req, res) => {
  const a = state.armed;
  res.json({
    armed: a && {
      mode: a.mode || 'live',
      balanceUi: a.balanceUi,
      at: a.at,
      owner: a.owner,
      mint: a.mint,
      token: a.token,
      pool: { address: a.pool.address, name: a.pool.name, dex: a.pool.dex },
      exits: a.exits.map((e) => ({ route: e.route, minOutLamports: e.minOutLamports })),
      threshold: a.threshold,
      demo: a.demo,
      baseline: a.baseline,
      noncePubkey: a.noncePubkey,
    },
    latest: state.latest,
    history: state.history,
    health: state.health,
    fired: state.fired,
    log: state.log.slice(0, 15),
    pollSeconds: config.pollSeconds,
  });
});

app.post('/api/health', wrap(async () => healthCheck()));

app.post(
  '/api/disarm-tx',
  wrap(async () => {
    if (!state.armed) throw new Error('Nothing is armed');
    if (state.armed.mode === 'shadow') {
      log('Shadow watch stopped.');
      reset();
      return { shadow: true };
    }
    return { txBase64: await buildDisarmTx(state.armed.owner, state.armed.noncePubkey) };
  }),
);

app.post(
  '/api/disarmed',
  wrap(async (req) => {
    log(`Disarmed by user (nonce advanced in ${req.body.sig || 'unknown tx'}).`);
    reset();
    return { ok: true };
  }),
);


// Replay: minute candles for a pool, for the "where would it have exited" chart.
app.get(
  '/api/replay/:pool',
  wrap(async (req) => {
    const { candles, source } = await poolOhlcvMinute(req.params.pool, { beforeTimestamp: req.query.before });
    return { candles: candles.slice().reverse(), source };
  }),
);

app.listen(config.port, () => {
  console.log(`Parachute dashboard: http://localhost:${config.port}`);
  if (!config.coingeckoKey) console.warn('Warning: COINGECKO_API_KEY is empty in .env');
  startWatcher();
  startBot();
});
