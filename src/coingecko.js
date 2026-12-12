// CoinGecko onchain (GeckoTerminal) client. Every call returns the data plus a
// `source` record, so each figure the agent reports can be traced to its endpoint and time.
import { config } from './config.js';

const NET = 'solana';

function base() {
  return config.coingeckoPlan === 'pro'
    ? 'https://pro-api.coingecko.com/api/v3/onchain'
    : 'https://api.coingecko.com/api/v3/onchain';
}

function headers() {
  const h = { accept: 'application/json' };
  if (config.coingeckoKey) {
    h[config.coingeckoPlan === 'pro' ? 'x-cg-pro-api-key' : 'x-cg-demo-api-key'] = config.coingeckoKey;
  }
  return h;
}

async function cg(path, params = {}) {
  const url = new URL(base() + path);
  for (const [k, v] of Object.entries(params)) if (v !== undefined) url.searchParams.set(k, String(v));
  const res = await fetch(url, { headers: headers(), signal: AbortSignal.timeout(20000) });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`CoinGecko ${res.status} on ${path}: ${body.slice(0, 200)}`);
  }
  const json = await res.json();
  return {
    json,
    source: { endpoint: `/onchain${path}`, fetchedAt: new Date().toISOString() },
  };
}

const num = (v) => (v === null || v === undefined || v === '' ? null : Number(v));

export function parsePool(p, mint) {
  const a = p.attributes || {};
  const baseId = p.relationships?.base_token?.data?.id || '';
  const quoteId = p.relationships?.quote_token?.data?.id || '';
  return {
    address: a.address,
    name: a.name,
    dex: p.relationships?.dex?.data?.id || null,
    tokenIsBase: mint ? baseId === `${NET}_${mint}` : null,
    baseTokenId: baseId,
    quoteTokenId: quoteId,
    priceUsd: num(a.base_token_price_usd),
    reserveUsd: num(a.reserve_in_usd),
    priceChange: {
      m5: num(a.price_change_percentage?.m5),
      m15: num(a.price_change_percentage?.m15),
      h1: num(a.price_change_percentage?.h1),
    },
    txns: {
      m5: a.transactions?.m5 || null,
      m15: a.transactions?.m15 || null,
      h1: a.transactions?.h1 || null,
    },
    volumeUsd: { m5: num(a.volume_usd?.m5), h1: num(a.volume_usd?.h1), h24: num(a.volume_usd?.h24) },
    fdvUsd: num(a.fdv_usd),
    marketCapUsd: num(a.market_cap_usd),
    createdAt: a.pool_created_at || null,
  };
}

// Top pools for a token, most liquid first.
export async function tokenPools(mint) {
  const { json, source } = await cg(`/networks/${NET}/tokens/${mint}/pools`);
  const pools = (json.data || []).map((p) => parsePool(p, mint));
  pools.sort((a, b) => (b.reserveUsd || 0) - (a.reserveUsd || 0));
  return { pools, source };
}

export async function poolInfo(address, mint) {
  const { json, source } = await cg(`/networks/${NET}/pools/${address}`);
  return { pool: parsePool(json.data, mint), source };
}

export async function poolTrades(address) {
  const { json, source } = await cg(`/networks/${NET}/pools/${address}/trades`);
  const trades = (json.data || []).map((t) => {
    const a = t.attributes || {};
    return {
      kind: a.kind, // 'buy' or 'sell', relative to the pool's base token
      volumeUsd: num(a.volume_in_usd),
      from: a.tx_from_address,
      txHash: a.tx_hash,
      at: a.block_timestamp,
    };
  });
  return { trades, source };
}

export async function tokenInfo(mint) {
  const { json, source } = await cg(`/networks/${NET}/tokens/${mint}/info`);
  const a = json.data?.attributes || {};
  return {
    info: {
      name: a.name,
      symbol: a.symbol,
      gtScore: num(a.gt_score),
      gtScoreDetails: a.gt_score_details || null,
      gtVerified: a.gt_verified ?? null,
      coingeckoCoinId: a.coingecko_coin_id || null,
      holders: a.holders || null,
      mintAuthority: a.mint_authority ?? null,
      freezeAuthority: a.freeze_authority ?? null,
      isHoneypot: a.is_honeypot ?? null,
      developerAddress: a.developer_address || null,
      developerHoldingPct: num(a.developer_holding_percentage),
      launchpad: a.launchpad_details || null,
    },
    source,
  };
}

// Search Solana pools by token name, symbol or address.
export async function searchPools(query) {
  const { json, source } = await cg('/search/pools', { query, network: NET, include: 'base_token' });
  const tokens = new Map((json.included || []).filter((x) => x.type === 'token').map((x) => [x.id, x.attributes || {}]));
  const pools = (json.data || []).map((p) => {
    const pool = parsePool(p);
    const t = tokens.get(pool.baseTokenId) || {};
    return { ...pool, symbol: t.symbol || String(pool.name || '').split(' / ')[0], tokenName: t.name || null, listed: Boolean(t.coingecko_coin_id) };
  });
  return { pools, source };
}

// Trending and brand-new Solana pools, for the bot's discovery menus.
export async function trendingPools() {
  const { json, source } = await cg(`/networks/${NET}/trending_pools`);
  return { pools: (json.data || []).map((p) => parsePool(p)), source };
}

export async function newPools() {
  const { json, source } = await cg(`/networks/${NET}/new_pools`);
  return { pools: (json.data || []).map((p) => parsePool(p)), source };
}

// Top holders (paid plans). The response shape is read defensively.
export async function topHolders(mint) {
  const { json, source } = await cg(`/networks/${NET}/tokens/${mint}/top_holders`, { holders: 40 });
  const a = json.data?.attributes || {};
  const list = a.holders || [];
  const holders = list
    .map((h) => ({ rank: h.rank, address: h.address, label: h.label || null, percentage: num(h.percentage), valueUsd: num(h.value) }))
    .filter((h) => h.address);
  return { holders, source };
}

// Minute candles for the replay view: [timestamp, open, high, low, close, volume].
export async function poolOhlcvMinute(address, { aggregate = 1, limit = 1000, beforeTimestamp } = {}) {
  const { json, source } = await cg(`/networks/${NET}/pools/${address}/ohlcv/minute`, {
    aggregate,
    limit,
    before_timestamp: beforeTimestamp,
    currency: 'usd',
  });
  return { candles: json.data?.attributes?.ohlcv_list || [], source };
}
