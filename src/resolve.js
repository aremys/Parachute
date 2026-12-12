// Turn whatever someone types into a token address:
// a mint, a pool address, a pump.fun / DexScreener / Birdeye / GeckoTerminal / Solscan link, a name or a $SYMBOL.
import { tokenPools, poolInfo, searchPools } from './coingecko.js';

const B58 = /[1-9A-HJ-NP-Za-km-z]{32,44}/g;
const mintOf = (pool) => (pool.baseTokenId || '').replace(/^solana_/, '');

async function fromAddress(addr) {
  // A token mint has pools; a pool address has a base token.
  try {
    const { pools } = await tokenPools(addr);
    if (pools.length) return { mint: addr, how: 'address' };
  } catch {
    /* not a token */
  }
  try {
    const { pool } = await poolInfo(addr);
    const mint = mintOf(pool);
    if (mint) return { mint, how: 'pool' };
  } catch {
    /* not a pool either */
  }
  return null;
}

export async function resolveToken(input) {
  const text = String(input || '').trim();
  if (!text) return { matches: [] };

  // 1. Any address inside the text, including inside a link
  const addrs = [...new Set(text.match(B58) || [])];
  for (const a of addrs) {
    const hit = await fromAddress(a);
    if (hit) return { matches: [{ mint: hit.mint, symbol: null, reserveUsd: null }], how: hit.how };
  }
  if (addrs.length) return { matches: [], how: 'address' };

  // 2. A name or $SYMBOL: search CoinGecko, group pools by token, rank by liquidity
  const q = text.replace(/^\$/, '').slice(0, 40);
  const { pools } = await searchPools(q);
  const byMint = new Map();
  for (const p of pools) {
    const mint = mintOf(p);
    if (!mint) continue;
    const cur = byMint.get(mint) || { mint, symbol: p.symbol, name: p.tokenName, reserveUsd: 0, volumeUsd: 0, listed: false };
    cur.reserveUsd += p.reserveUsd || 0;
    cur.volumeUsd += p.volumeUsd?.h24 || 0;
    cur.listed = cur.listed || p.listed;
    byMint.set(mint, cur);
  }
  const exact = (m) => String(m.symbol || '').toLowerCase() === q.toLowerCase() || String(m.name || '').toLowerCase() === q.toLowerCase();
  // Rank: exact name match, then officially listed on CoinGecko (hard to fake), then 24h volume, then liquidity.
  const matches = [...byMint.values()]
    .sort((a, b) => exact(b) - exact(a) || b.listed - a.listed || b.volumeUsd - a.volumeUsd || b.reserveUsd - a.reserveUsd)
    .slice(0, 5);
  return { matches, how: 'search', query: q };
}
