// Pre-flight Check: a cited verdict on a token BEFORE you buy, built only from CoinGecko data.
// Most Solana rugs are one sudden liquidity sweep, which no watcher can outrun, so the best
// protection is spotting the setup before you jump in.
import { tokenInfo, tokenPools, poolTrades, topHolders } from './coingecko.js';

const usd = (x) => (x == null ? 'n/a' : x >= 1e6 ? `$${(x / 1e6).toFixed(2)}M` : x >= 1e3 ? `$${(x / 1e3).toFixed(1)}k` : `$${Math.round(x)}`);
// CoinGecko may return an address, 'yes'/'no', or null. Anything other than a clear "none" counts as live.
const authState = (auth) => {
  if (auth === null || auth === undefined || auth === false) return 'none';
  const v = String(auth).trim().toLowerCase();
  if (v === '' || v === 'no' || v === 'none' || v === 'null' || v === 'renounced') return 'none';
  return 'live';
};
const isLive = (auth) => authState(auth) === 'live';

function ageText(ms) {
  const h = ms / 3.6e6;
  return h < 1 ? `${Math.round(h * 60)} minutes` : h < 48 ? `${Math.round(h)} hours` : `${Math.round(h / 24)} days`;
}

export async function runPreflight(mint) {
  const checks = [];
  const add = (c) => checks.push(c);

  const [{ info, source: infoSrc }, { pools, source: poolsSrc }] = await Promise.all([tokenInfo(mint), tokenPools(mint)]);
  const main = pools.find((p) => p.tokenIsBase && p.reserveUsd > 0) || pools[0] || null;

  // 1. Honeypot
  add({
    id: 'honeypot',
    label: 'Can you sell it?',
    level: info.isHoneypot === true ? 'red' : info.isHoneypot === false ? 'green' : 'unknown',
    detail: info.isHoneypot === true ? 'CoinGecko flags this token as a honeypot: buyers may not be able to sell.' : info.isHoneypot === false ? 'Not flagged as a honeypot.' : 'Honeypot status not available.',
    source: infoSrc,
  });

  // 2. Freeze authority
  add({
    id: 'freeze',
    label: 'Can your tokens be frozen?',
    level: isLive(info.freezeAuthority) ? 'red' : 'green',
    detail: isLive(info.freezeAuthority) ? 'A freeze authority still exists: someone can freeze holders\' tokens and block selling.' : 'No freeze authority.',
    source: infoSrc,
  });

  // 3. Mint authority
  add({
    id: 'mint',
    label: 'Can more tokens be printed?',
    level: isLive(info.mintAuthority) ? 'amber' : 'green',
    detail: isLive(info.mintAuthority) ? 'A mint authority still exists: new supply can be created and dumped.' : 'Mint authority renounced.',
    source: infoSrc,
  });

  // 4. Developer holding
  const dev = info.developerHoldingPct;
  add({
    id: 'dev',
    label: 'How much does the dev hold?',
    level: dev == null ? 'unknown' : dev >= 10 ? 'red' : dev >= 3 ? 'amber' : 'green',
    detail: dev == null ? 'Developer wallet not identified.' : `Developer wallet holds ${dev.toFixed(2)}% of supply.`,
    source: infoSrc,
  });

  // 5. Holder concentration
  const top10 = info.holders?.distribution_percentage?.top_10 != null ? Number(info.holders.distribution_percentage.top_10) : null;
  add({
    id: 'concentration',
    label: 'Who holds the supply?',
    level: top10 == null ? 'unknown' : top10 >= 90 ? 'red' : top10 >= 50 ? 'amber' : 'green',
    detail:
      top10 == null
        ? 'Holder distribution not available.'
        : `Top 10 wallets hold ${top10.toFixed(1)}% of supply${info.holders?.count ? ` across ${Number(info.holders.count).toLocaleString('en-US')} holders` : ''} (this can include pool and exchange wallets).`,
    source: infoSrc,
  });

  // 6. Liquidity depth
  if (main) {
    add({
      id: 'liquidity',
      label: 'Is there enough liquidity to exit?',
      level: main.reserveUsd < 10000 ? 'red' : main.reserveUsd < 50000 ? 'amber' : 'green',
      detail: `Main pool ${main.name} holds ${usd(main.reserveUsd)}${pools.length > 1 ? ` (${pools.length} pools found)` : ''}.`,
      source: poolsSrc,
    });
    const cap = main.marketCapUsd || main.fdvUsd;
    if (cap && main.reserveUsd < 500000) { // only meaningful for small tokens
      const ratio = main.reserveUsd / cap;
      add({
        id: 'liqratio',
        label: 'Liquidity vs. market cap',
        level: ratio < 0.02 ? 'amber' : 'green',
        detail: `Pool liquidity is ${(ratio * 100).toFixed(1)}% of the ${usd(cap)} ${main.marketCapUsd ? 'market cap' : 'FDV'}: ${ratio < 0.02 ? 'large holders could not exit without crashing the price' : 'reasonable depth'}.`,
        source: poolsSrc,
      });
    }
    // 7. Pool age
    if (main.createdAt) {
      const age = Date.now() - Date.parse(main.createdAt);
      add({
        id: 'age',
        label: 'How old is the pool?',
        level: age < 3.6e6 ? 'red' : age < 864e5 ? 'amber' : 'green',
        detail: `Main pool created ${ageText(age)} ago.`,
        source: poolsSrc,
      });
    }
  } else {
    add({ id: 'liquidity', label: 'Is there enough liquidity to exit?', level: 'red', detail: 'No pool found on CoinGecko.', source: poolsSrc });
  }

  // 8. CoinGecko GT score
  const gs = info.gtScore;
  add({
    id: 'gtscore',
    label: 'CoinGecko trust score',
    level: gs == null ? 'unknown' : gs < 30 ? 'red' : gs < 45 ? 'amber' : 'green',
    detail: gs == null ? 'GT score not available.' : `GT score ${gs.toFixed(1)} / 100${info.gtVerified ? ' (verified)' : ''}.`,
    source: infoSrc,
  });

  // 9. Is the developer selling right now?
  if (info.developerAddress && main) {
    try {
      const { trades, source } = await poolTrades(main.address);
      const devSells = trades.filter((t) => t.from === info.developerAddress && (main.tokenIsBase === false ? t.kind === 'buy' : t.kind === 'sell'));
      const sold = devSells.reduce((s, t) => s + (t.volumeUsd || 0), 0);
      add({
        id: 'devselling',
        label: 'Is the dev selling?',
        level: devSells.length ? 'red' : 'green',
        detail: devSells.length ? `Developer wallet sold ${usd(sold)} in ${devSells.length} recent trade(s).` : 'No developer sells in recent pool trades.',
        source,
      });
    } catch {
      /* trades are optional */
    }
  }

  // 10. Largest single holder (paid plans only)
  try {
    const { holders, source } = await topHolders(mint);
    const top = holders.find((h) => !h.label);
    if (top) {
      add({
        id: 'whale',
        label: 'Largest unlabelled holder',
        level: top.percentage >= 10 ? 'amber' : 'green',
        detail: `Wallet ${top.address.slice(0, 4)}...${top.address.slice(-4)} holds ${top.percentage?.toFixed(2)}% of supply.`,
        source,
      });
    }
  } catch {
    /* top holders need a paid CoinGecko plan */
  }

  // Plain-English line for anything worth knowing (need-to-know only: passes are left out)
  const PLAIN = {
    honeypot: () => 'You may not be able to sell it',
    freeze: () => 'Someone can freeze your tokens',
    mint: () => 'More tokens can still be created',
    dev: () => `The creator holds ${dev?.toFixed(1)}% of all tokens`,
    concentration: () => (top10 >= 90 ? `10 wallets own ${top10?.toFixed(0)}% of all tokens, so a few people control it` : `10 wallets own ${top10?.toFixed(0)}% of all tokens`),
    liquidity: () => (main ? `Very little money in the pool (${usd(main.reserveUsd)}), so it's hard to sell` : 'No trading pool found'),
    liqratio: () => 'The pool is small for a token this size, so big sells crash the price',
    age: () => {
      const ms = main?.createdAt ? Date.now() - Date.parse(main.createdAt) : null;
      return ms != null && ms < 60000 ? 'Brand new: launched less than a minute ago' : `Brand new: the pool is only ${ms != null ? ageText(ms) : 'hours'} old`;
    },
    gtscore: () => `CoinGecko rates it low (${gs?.toFixed(0)}/100)`,
    devselling: () => 'The creator is selling right now',
    whale: (c) => `One wallet holds ${Math.round(parseFloat((c.detail.match(/([\d.]+)%/) || [])[1] || '0'))}% of all tokens`,
  };
  // Established tokens: big, old pools. Their largest wallets are mostly exchanges, pools and vaults,
  // so holder concentration is not a rug signal there. Leave it out of the verdict.
  const poolAgeDays = main?.createdAt ? (Date.now() - Date.parse(main.createdAt)) / 864e5 : 0;
  const holderCount = Number(info.holders?.count || 0);
  const established = Boolean(info.coingeckoCoinId) || (holderCount >= 20000 && poolAgeDays >= 30);
  if (established) {
    for (const c of checks) if (['concentration', 'whale', 'liqratio'].includes(c.id) && c.level === 'amber') c.level = 'green';
  }
  for (const c of checks) c.plain = c.level === 'red' || c.level === 'amber' ? (PLAIN[c.id] ? PLAIN[c.id](c) : c.detail) : null;
  if (checks.find((c) => c.id === 'liquidity')?.level === 'amber') checks.find((c) => c.id === 'liquidity').plain = `Not much money in the pool (${usd(main?.reserveUsd)})`;
  if (checks.find((c) => c.id === 'age')?.level === 'amber') checks.find((c) => c.id === 'age').plain = `New: the pool is ${ageText(Date.now() - Date.parse(main.createdAt))} old`;

  const reds = checks.filter((c) => c.level === 'red').length;
  const ambers = checks.filter((c) => c.level === 'amber').length;
  const verdict = reds ? 'red' : ambers >= 2 ? 'amber' : 'green';
  const headline = verdict === 'red' ? "Danger, don't buy" : verdict === 'amber' ? 'Be careful' : 'Looks OK';
  const summary =
    verdict === 'red'
      ? 'Serious warning signs found.'
      : verdict === 'amber'
        ? 'A few things to know before you buy.'
        : established
          ? (info.coingeckoCoinId ? 'Officially listed on CoinGecko. No major warning signs right now.' : 'An established token. No major warning signs right now.')
          : 'No major warning signs right now.';
  return {
    mint,
    token: { name: info.name, symbol: info.symbol, developerAddress: info.developerAddress, listed: Boolean(info.coingeckoCoinId) },
    pool: main && { address: main.address, name: main.name, reserveUsd: main.reserveUsd, priceUsd: main.priceUsd },
    verdict,
    headline,
    summary,
    reds,
    ambers,
    flags: checks.filter((c) => c.plain).sort((a, b) => (a.level === 'red' ? -1 : 1) - (b.level === 'red' ? -1 : 1)).map((c) => ({ level: c.level, text: c.plain })),
    checks,
    note: 'Not a guarantee.',
    checkedAt: new Date().toISOString(),
  };
}
