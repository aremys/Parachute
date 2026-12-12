// The agent loop: for every watch, read CoinGecko, score risk, fire a pre-signed exit when risk stays high.
import { config } from './config.js';
import { save, log, allWatches, sweep } from './state.js';
import { poolInfo, poolTrades } from './coingecko.js';
import { scoreRisk, depthIndex } from './risk.js';
import { checkSignedExit, sendAndConfirm, tokenBalance, buildShadowExits, simulateShadow } from './solana.js';
import { sendTelegram, esc, reasons, sol } from './telegram.js';

const HEALTH_EVERY_MS = { live: 5 * 60 * 1000, shadow: 10 * 60 * 1000 };
let running = false;

export async function tick() {
  if (running) return;
  running = true;
  try {
    sweep();
    for (const w of allWatches()) {
      // A stuck network call must never freeze the whole watcher: give each watch 90 seconds.
      if (w.armed && !w.fired) {
        await Promise.race([tickWatch(w), new Promise((r) => setTimeout(r, 90000))]);
      }
    }
    save();
  } finally {
    running = false;
  }
}

async function tickWatch(w) {
  const a = w.armed;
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
    const result = scoreRisk({ pool, poolSource, trades, tradesSource, token: a.token, tokenSource: a.tokenSource, baseline: a.baseline });
    const threshold = a.threshold ?? config.riskThreshold;
    w.latest = { at: poolSource.fetchedAt, threshold, priceUsd: pool.priceUsd, reserveUsd: pool.reserveUsd, ...result };
    w.history.push({ at: poolSource.fetchedAt, score: result.score, priceUsd: pool.priceUsd, reserveUsd: pool.reserveUsd });
    w.history = w.history.slice(-360);

    w.streak = result.score >= threshold ? (w.streak || 0) + 1 : 0;
    if (result.hard || w.streak >= config.confirmPolls) {
      log(`[${w.id}] Risk ${result.score} >= ${threshold} (${result.hard ? 'hard trigger' : `${w.streak} polls in a row`}). Firing.`);
      await fire(w, result, threshold);
    }
    const every = HEALTH_EVERY_MS[a.mode === 'shadow' ? 'shadow' : 'live'];
    if (!w.fired && (!w.health || Date.now() - Date.parse(w.health.at) > every)) await healthCheck(w);
  } catch (e) {
    log(`[${w.id}] Tick error: ${e.message}`);
  }
}

// Shadow mode: rebuild exits for the watched wallet's current balance, then simulate them.
async function shadowRebuildAndSimulate(w) {
  const a = w.armed;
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

export async function healthCheck(w) {
  const a = w?.armed;
  if (!a) return null;
  if (a.mode === 'shadow') {
    const results = await shadowRebuildAndSimulate(w).catch((e) => [{ route: 'n/a', ok: false, err: e.message }]);
    w.health = { at: new Date().toISOString(), ok: results.some((r) => r.ok), results };
    save();
    return w.health;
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
  const wasOk = w.health?.ok ?? true;
  w.health = { at: new Date().toISOString(), ok, results };
  if (!ok && wasOk) {
    log(`[${w.id}] Health check: no exit would land right now.`);
    await sendTelegram(
      `⚠️ <b>Your parachute for ${esc(a.token?.symbol || 'this token')} needs re-packing.</b>\nThe ready-made sale wouldn\'t go through right now, usually because the market moved a lot. Open the dashboard and arm it again.`,
      w.chatId,
    );
  }
  save();
  return w.health;
}

async function fire(w, result, threshold) {
  const a = w.armed;
  if (a.mode === 'shadow') return fireShadow(w, result, threshold);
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
      w.fired = { at: new Date().toISOString(), sig: sent.sig, route: ex.route, score: result.score, threshold, signals: result.signals };
      log(`[${w.id}] Exit landed via ${ex.route}: ${sent.sig}`);
      await sendTelegram(
        `🪂 <b>Ripcord pulled: you\'re out of ${esc(a.token?.symbol || 'the token')}.</b>\nDanger reached <b>${result.score}</b>/100 (your line: ${threshold}${a.demo ? ', demo setting' : ''}).\n\n<b>Why</b>\n${reasons(result.signals)}\n\nThe SOL is in your wallet. <a href="https://solscan.io/tx/${sent.sig}">View the sale</a>\n<i>Data by CoinGecko</i>`,
        w.chatId,
      );
      save();
      return;
    }
  }
  w.fired = { at: new Date().toISOString(), failed: true, attempts, score: result.score, threshold, signals: result.signals };
  log(`[${w.id}] All exits failed.`);
  await sendTelegram(
    `⚠️ <b>Danger on ${esc(a.token?.symbol || 'your token')}, but the sale didn\'t go through.</b>\nDanger reached ${result.score}/100.\n\n<b>Why</b>\n${reasons(result.signals)}\n\n<b>Sell manually now if you can.</b>`,
    w.chatId,
  );
  save();
}

async function fireShadow(w, result, threshold) {
  const a = w.armed;
  const results = await shadowRebuildAndSimulate(w).catch((e) => [{ route: 'n/a', ok: false, err: e.message }]);
  const best = results.find((r) => r.ok);
  w.fired = {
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
  log(best ? `[${w.id}] Shadow exit: would sell via ${best.route} for ${(best.receivedLamports / 1e9).toFixed(4)} SOL.` : `[${w.id}] Shadow exit: no route would have landed.`);
  await sendTelegram(
    `🪂 <b>Ripcord pulled on ${esc(a.token?.symbol || 'the token')}</b>\nDanger reached <b>${result.score}</b>/100 (your line: ${threshold}${a.demo ? ', demo setting' : ''}).\n\n<b>Why</b>\n${reasons(result.signals)}\n\n` +
      (best
        ? `Selling now would return <b>${sol(best.receivedLamports)} SOL</b>. This was shadow mode, so nothing was sold.`
        : 'No sale would go through right now. In real life: sell manually.') +
      `\n<i>Data by CoinGecko</i>`,
    w.chatId,
  );
  save();
}

export function startWatcher() {
  log(`Watcher running every ${config.pollSeconds}s (one watch per person, up to 25 at once).`);
  setInterval(tick, config.pollSeconds * 1000);
  tick();
}
