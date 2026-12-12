// Shadow mode, shared by the dashboard and the Telegram bot.
import { config } from './config.js';
import { save, log, newWatch } from './state.js';
import { tokenPools, tokenInfo, poolInfo, topHolders } from './coingecko.js';
import { depthIndex } from './risk.js';
import { tokenBalance, isPlainWallet, buildShadowExits, simulateShadow } from './solana.js';
import { sendTelegram, esc, bigNum, sol, ripcordLine } from './telegram.js';
import { tick } from './watcher.js';

// Find a real wallet that holds the token, from CoinGecko top holders (paid plans).
export async function suggestWallet(mint) {
  const { holders, source } = await topHolders(mint);
  for (const h of holders.slice(0, 25)) {
    if (h.label) continue; // skip labelled pools, exchanges, programs
    if (await isPlainWallet(h.address).catch(() => false)) return { address: h.address, percentage: h.percentage, source };
  }
  throw new Error('No plain wallet found among the top holders. Paste a wallet address instead.');
}

export async function armShadow({ owner, mint, floorPct = 50, demoThreshold = null, watchId, chatId = null }) {
  if (!owner || !mint) throw new Error('wallet and mint are required');
  if (!watchId) throw new Error('missing watch id');
  const { pools } = await tokenPools(mint);
  const main = pools.find((p) => p.tokenIsBase && p.reserveUsd > 0);
  if (!main) throw new Error('No CoinGecko pool found where this token is the base token.');
  const { info, source: tokenSource } = await tokenInfo(mint);
  const balance = await tokenBalance(owner, mint);
  if (balance.raw === '0') throw new Error(`That wallet holds no ${info.symbol || 'tokens'} for this mint.`);
  const slippageBps = Math.round(Math.min(Math.max(Number(floorPct ?? 50), 5), 99) * 100);
  const exits = await buildShadowExits({ owner, mint, amount: balance.raw, slippageBps });
  const checks = [];
  for (const e of exits) checks.push({ route: e.route, ...(await simulateShadow(owner, e.txBase64)) });

  const { pool: fresh, source } = await poolInfo(main.address, mint);
  const w = newWatch(watchId, chatId);
  w.armed = {
    mode: 'shadow',
    at: new Date().toISOString(),
    owner,
    mint,
    amount: balance.raw,
    decimals: balance.decimals,
    balanceUi: balance.ui,
    slippageBps,
    pool: fresh,
    token: info,
    tokenSource,
    exits: exits.map((e) => ({ route: e.route, minOutLamports: e.minOutLamports, unsigned: e.txBase64 })),
    threshold: demoThreshold ? Number(demoThreshold) : config.riskThreshold,
    demo: Boolean(demoThreshold),
    baseline: { peakDepth: depthIndex(fresh), peakAt: source.fetchedAt },
  };
  w.health = { at: new Date().toISOString(), ok: checks.some((c) => c.ok), results: checks };
  save();
  log(`[${watchId}] Shadow-armed ${info.symbol} for wallet ${owner.slice(0, 4)}...${owner.slice(-4)} (${balance.ui} held) on ${fresh.name}.`);
  const okSim = checks.find((c) => c.ok);
  const sym = esc(info.symbol || 'the token');
  await sendTelegram(
    `🪂 <b>Watching ${sym}</b>\n` +
      `Wallet ${esc(owner.slice(0, 4))}…${esc(owner.slice(-4))} holds ${bigNum(balance.ui)} ${sym}` +
      (okSim ? `, worth about <b>${sol(okSim.receivedLamports)} SOL</b> if sold now.` : '. I couldn\'t test a sale yet, but I\'ll keep trying.') +
      `\n\n${ripcordLine(w.armed.threshold, w.armed.demo)}\n\nI\'ll message you here the moment it pulls.\n<i>Shadow mode: nothing is signed or sent · data by CoinGecko</i>`,
    chatId,
  );
  setTimeout(tick, 500);
  return { ok: true, checks, token: info, balance };
}
