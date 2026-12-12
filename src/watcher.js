// The agent loop: read CoinGecko, score risk, fire a pre-signed exit when risk stays high.
import { config } from './config.js';
import { state, save, log } from './state.js';
import { poolInfo, poolTrades } from './coingecko.js';
import { scoreRisk, depthIndex } from './risk.js';
import { checkSignedExit, sendAndConfirm, tokenBalance, buildShadowExits, simulateShadow } from './solana.js';
import { sendTelegram, esc, reasons, sol } from './telegram.js';

const HEALTH_EVERY_MS = 5 * 60 * 1000;
let running = false;
let streak = 0;

export async function tick() {
  const a = state.armed;
  if (!a || state.fired || running) return;
  running = true;
  try {
    const [{ pool, source: poolSource }, { trades, source: tradesSource }] = await Promise.all([
      poolInfo(a.pool.address, a.mint),
      poolTrades(a.pool.address),
    ]);

    const depth = depthIndex(pool);
    if (depth !== null && depth > (a.baseline.peakDepth || 0)) {
      a.baseline.peakDepth = depth;
      a.baseline.peakAt = poolSource.fetchedAt;
    }

    const result = scoreRisk({
      pool,
      poolSource,
      trades,
      tradesSource,
      token: a.token,
      tokenSource: a.tokenSource,
      baseline: a.baseline,
    });
    const threshold = a.threshold ?? config.riskThreshold;
    state.latest = { at: poolSource.fetchedAt, threshold, priceUsd: pool.priceUsd, reserveUsd: pool.reserveUsd, ...result };
    state.history.push({ at: poolSource.fetchedAt, score: result.score, priceUsd: pool.priceUsd, reserveUsd: pool.reserveUsd });
    state.history = state.history.slice(-360);

    streak = result.score >= threshold ? streak + 1 : 0;
    if (result.hard || streak >= config.confirmPolls) {
      log(`Risk ${result.score} >= ${threshold} (${result.hard ? 'hard trigger' : `${streak} polls in a row`}). Firing.`);
      await fire(result, threshold);
    }

    if (!state.fired && (!state.health || Date.now() - Date.parse(state.health.at) > HEALTH_EVERY_MS)) {
      await healthCheck();
    }
    save();
  } catch (e) {
    log(`Tick error: ${e.message}`);
  } finally {
    running = false;
  }
}

// Shadow mode: rebuild exits for the watched wallet's current balance, then simulate them.
async function shadowRebuildAndSimulate() {
  const a = state.armed;
  const bal = await tokenBalance(a.owner, a.mint);
  a.amount = bal.raw;
  a.balanceUi = bal.ui;
  if (bal.raw === '0') return [{ route: 'n/a', ok: false, err: 'Watched wallet no longer holds the token' }];
  const exits = await buildShadowExits({ owner: a.owner, mint: a.mint, amount: bal.raw, slippageBps: a.slippageBps });
  a.exits = exits.map((e) => ({ route: e.route, minOutLamports: e.minOutLamports, unsigned: e.txBase64 }));
  const results = [];
  for (const e of exits) results.push({ route: e.route, ...(await simulateShadow(a.owner, e.txBase64)) });
  return results;
}

export async function healthCheck() {
  const a = state.armed;
  if (!a) return null;
  if (a.mode === 'shadow') {
    const results = await shadowRebuildAndSimulate().catch((e) => [{ route: 'n/a', ok: false, err: e.message }]);
    state.health = { at: new Date().toISOString(), ok: results.some((r) => r.ok), results };
    save();
    return state.health;
  }
  const results = [];
  for (const ex of a.exits) {
    try {
      results.push({ route: ex.route, ...(await checkSignedExit(ex.signed)) });
    } catch (e) {
      results.push({ route: ex.route, ok: false, err: e.message });
    }
  }
  const ok = results.some((r) => r.ok);
  const wasOk = state.health?.ok ?? true;
  state.health = { at: new Date().toISOString(), ok, results };
  if (!ok && wasOk) {
    log('Health check: no exit would land right now.');
    await sendTelegram(
      `⚠️ <b>Your parachute for ${esc(a.token?.symbol || 'this token')} needs re-packing.</b>\nThe ready-made sale wouldn\'t go through right now, usually because the market moved a lot. Open the dashboard and arm it again.`,
    );
  }
  save();
  return state.health;
}

async function fire(result, threshold) {
  const a = state.armed;
  if (a.mode === 'shadow') return fireShadow(result, threshold);
  const attempts = [];
  for (const ex of a.exits) {
    const check = await checkSignedExit(ex.signed).catch((e) => ({ ok: false, err: e.message }));
    if (!check.ok) {
      attempts.push({ route: ex.route, stage: 'simulate', err: check.err });
      continue;
    }
    const sent = await sendAndConfirm(ex.signed);
    attempts.push({ route: ex.route, stage: 'send', ...sent });
    if (sent.ok) {
      state.fired = { at: new Date().toISOString(), sig: sent.sig, route: ex.route, score: result.score, threshold, signals: result.signals };
      log(`Exit landed via ${ex.route}: ${sent.sig}`);
      await sendTelegram(
        `🪂 <b>Ripcord pulled: you\'re out of ${esc(a.token?.symbol || 'the token')}.</b>\nDanger reached <b>${result.score}</b>/100 (your line: ${threshold}${a.demo ? ', demo setting' : ''}).\n\n<b>Why</b>\n${reasons(result.signals)}\n\nThe SOL is in your wallet. <a href="https://solscan.io/tx/${sent.sig}">View the sale</a>\n<i>Data by CoinGecko</i>`,
      );
      save();
      return;
    }
  }
  state.fired = { at: new Date().toISOString(), failed: true, attempts, score: result.score, threshold, signals: result.signals };
  log('All exits failed.');
  await sendTelegram(
    `⚠️ <b>Danger on ${esc(a.token?.symbol || 'your token')}, but the sale didn\'t go through.</b>\nDanger reached ${result.score}/100.\n\n<b>Why</b>\n${reasons(result.signals)}\n\n<b>Sell manually now if you can.</b>`,
  );
  save();
}

async function fireShadow(result, threshold) {
  const a = state.armed;
  const results = await shadowRebuildAndSimulate().catch((e) => [{ route: 'n/a', ok: false, err: e.message }]);
  const best = results.find((r) => r.ok);
  state.fired = {
    shadow: true,
    at: new Date().toISOString(),
    route: best?.route,
    receivedLamports: best?.receivedLamports ?? null,
    slot: best?.slot,
    failed: !best,
    attempts: results,
    score: result.score,
    threshold,
    signals: result.signals,
  };
  log(best ? `Shadow exit: would have sold via ${best.route} for ${(best.receivedLamports / 1e9).toFixed(4)} SOL (simulated at slot ${best.slot}).` : 'Shadow exit: no route would have landed.');
  await sendTelegram(
    `🪂 <b>Ripcord pulled on ${esc(a.token?.symbol || 'the token')}</b>\nDanger reached <b>${result.score}</b>/100 (your line: ${threshold}${a.demo ? ', demo setting' : ''}).\n\n<b>Why</b>\n${reasons(result.signals)}\n\n` +
      (best
        ? `Selling now would return <b>${sol(best.receivedLamports)} SOL</b>. This was shadow mode, so nothing was sold.`
        : 'No sale would go through right now. In real life: sell manually.') +
      `\n<i>Data by CoinGecko</i>`,
  );
  save();
}

export function startWatcher() {
  log(`Watcher running every ${config.pollSeconds}s.`);
  setInterval(tick, config.pollSeconds * 1000);
  tick();
}
