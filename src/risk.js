// Rug-risk scorer. Score 0-100 from four live signals plus a small token-quality modifier.
//
// Key idea: in a constant-product pool, reserve_usd ~ 2 * sqrt(k * price), so
//   depth = reserve_usd / sqrt(price)
// stays flat when people trade and falls only when liquidity is removed.
// A liquidity pull leaves the price untouched, so price-based stop-losses miss it; depth doesn't.

const clamp01 = (x) => Math.max(0, Math.min(1, x));
const pct = (x) => `${(x * 100).toFixed(1)}%`;
const usd = (x) =>
  x === null || x === undefined
    ? 'n/a'
    : x >= 1000
      ? `$${Math.round(x).toLocaleString('en-US')}`
      : `$${x.toFixed(2)}`;

export function depthIndex(pool) {
  if (!pool?.reserveUsd || !pool?.priceUsd || pool.priceUsd <= 0) return null;
  return pool.reserveUsd / Math.sqrt(pool.priceUsd);
}

export const WEIGHTS = { depth: 40, sells: 20, price: 15, whale: 20, dev: 25, quality: 5 };
export const HARD_DEPTH_DROP = 0.5; // a 50% depth drop fires at once

export function scoreRisk({ pool, poolSource, trades, tradesSource, token, tokenSource, baseline, now = Date.now() }) {
  const signals = [];
  let hard = false;

  // 1. Liquidity depth vs its peak since arming
  const depth = depthIndex(pool);
  if (depth !== null && baseline?.peakDepth) {
    const drop = clamp01(1 - depth / baseline.peakDepth);
    const points = clamp01(drop / 0.25) * WEIGHTS.depth;
    if (drop >= HARD_DEPTH_DROP) hard = true;
    signals.push({
      id: 'depth',
      label: 'Liquidity pulled from pool',
      points,
      max: WEIGHTS.depth,
      detail: `Depth down ${pct(drop)} from its peak since arming; reserves now ${usd(pool.reserveUsd)}`,
      source: poolSource,
    });
  }

  // 2. Sell pressure over the last 5 minutes
  const m5 = pool?.txns?.m5;
  if (m5) {
    let { buys = 0, sells = 0 } = m5;
    if (pool.tokenIsBase === false) [buys, sells] = [sells, buys];
    const ratio = sells / Math.max(buys, 1);
    const points = sells >= 5 ? clamp01((ratio - 1.5) / 3.5) * WEIGHTS.sells : 0;
    signals.push({
      id: 'sells',
      label: 'Sell pressure',
      points,
      max: WEIGHTS.sells,
      detail: `${sells} sells vs ${buys} buys in 5 min (${ratio.toFixed(1)}x)`,
      source: poolSource,
    });
  }

  // 3. Price velocity over 5 minutes (only meaningful when our token is the pool's base)
  const pc = pool?.priceChange?.m5;
  if (pc !== null && pc !== undefined && pool.tokenIsBase !== false) {
    const points = pc < 0 ? clamp01(-pc / 15) * WEIGHTS.price : 0;
    signals.push({
      id: 'price',
      label: 'Price falling fast',
      points,
      max: WEIGHTS.price,
      detail: `Price ${pc >= 0 ? '+' : ''}${pc.toFixed(2)}% in 5 min`,
      source: poolSource,
    });
  }

  // 4. Large sells from single wallets in the last 10 minutes, relative to pool reserves
  if (trades && pool?.reserveUsd) {
    const cutoff = now - 10 * 60 * 1000;
    const byWallet = new Map();
    for (const t of trades) {
      const kind = pool.tokenIsBase === false ? (t.kind === 'buy' ? 'sell' : 'buy') : t.kind;
      if (kind !== 'sell' || !t.at || Date.parse(t.at) < cutoff) continue;
      byWallet.set(t.from, (byWallet.get(t.from) || 0) + (t.volumeUsd || 0));
    }
    let topWallet = null;
    let topUsd = 0;
    for (const [w, v] of byWallet) if (v > topUsd) [topWallet, topUsd] = [w, v];
    const share = topUsd / pool.reserveUsd;
    const points = clamp01(share / 0.1) * WEIGHTS.whale;
    signals.push({
      id: 'whale',
      label: 'One wallet dumping',
      points,
      max: WEIGHTS.whale,
      detail: topWallet
        ? `Wallet ${topWallet.slice(0, 4)}...${topWallet.slice(-4)} sold ${usd(topUsd)} in 10 min (${pct(share)} of reserves)`
        : 'No sells in the last 10 min',
      source: tradesSource,
    });
  }

  // 4b. The developer's own wallet selling (developer_address from CoinGecko token info)
  if (trades && token?.developerAddress) {
    const cutoff = now - 10 * 60 * 1000;
    let soldUsd = 0;
    let n = 0;
    for (const t of trades) {
      const kind = pool?.tokenIsBase === false ? (t.kind === 'buy' ? 'sell' : 'buy') : t.kind;
      if (kind === 'sell' && t.from === token.developerAddress && t.at && Date.parse(t.at) >= cutoff) {
        soldUsd += t.volumeUsd || 0;
        n++;
      }
    }
    const share = pool?.reserveUsd ? soldUsd / pool.reserveUsd : 0;
    if (share >= 0.05) hard = true; // the dev dumping 5%+ of the pool fires at once
    signals.push({
      id: 'dev',
      label: 'Developer selling',
      points: n ? Math.max(10, clamp01(share / 0.05) * WEIGHTS.dev) : 0,
      max: WEIGHTS.dev,
      detail: n ? `Developer wallet sold ${usd(soldUsd)} in ${n} trade(s) in 10 min (${pct(share)} of reserves)` : 'Developer wallet has not sold in the last 10 min',
      source: tradesSource,
    });
  }

  // 5. Token quality modifier from CoinGecko's GT score
  if (token) {
    const gs = token.gtScore;
    const points = gs === null || gs === undefined ? 0 : clamp01((40 - gs) / 40) * WEIGHTS.quality;
    signals.push({
      id: 'quality',
      label: 'Weak token score',
      points,
      max: WEIGHTS.quality,
      detail: `CoinGecko GT score ${gs === null || gs === undefined ? 'unavailable' : gs.toFixed(1)}`,
      source: tokenSource,
    });
  }

  const score = Math.min(100, Math.round(signals.reduce((s, x) => s + x.points, 0)));
  return { score: hard ? Math.max(score, 100) : score, hard, depth, signals };
}
