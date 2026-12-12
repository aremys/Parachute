// Quick check that every service in .env answers. Usage: npm run check [tokenMint]
import 'dotenv/config';
import { tokenPools, tokenInfo, poolTrades } from '../src/coingecko.js';
import { connection } from '../src/solana.js';
import { buildSwap } from '../src/jupiter.js';
import { sendTelegram } from '../src/telegram.js';
import { depthIndex } from '../src/risk.js';

const mint = process.argv[2] || 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN'; // JUP by default
const ok = (m) => console.log('OK   ' + m);
const bad = (m, e) => console.log('FAIL ' + m + ': ' + e.message);

try {
  const { pools } = await tokenPools(mint);
  const p = pools.find((x) => x.tokenIsBase) || pools[0];
  ok(`CoinGecko pools: ${pools.length} found; top ${p.name}, reserves $${Math.round(p.reserveUsd)}, depth index ${depthIndex(p)?.toFixed(0)}`);
  const { trades } = await poolTrades(p.address);
  ok(`CoinGecko trades: ${trades.length} recent`);
  const { info } = await tokenInfo(mint);
  ok(`CoinGecko token info: ${info.symbol}, GT score ${info.gtScore}`);
} catch (e) {
  bad('CoinGecko', e);
}
try {
  const slot = await connection.getSlot();
  ok(`Solana RPC: slot ${slot}`);
} catch (e) {
  bad('Solana RPC', e);
}
try {
  const b = await buildSwap({
    inputMint: mint,
    outputMint: 'So11111111111111111111111111111111111111112',
    amount: 1000000,
    taker: 'So11111111111111111111111111111111111111112',
    slippageBps: 100,
  });
  ok(`Jupiter /build: route ${(b.routePlan || []).map((r) => r.swapInfo?.label).join(' + ')}`);
} catch (e) {
  bad('Jupiter', e);
}
const t = await sendTelegram('<b>Parachute setup check</b>: Telegram works.');
t.ok ? ok('Telegram message sent') : console.log('SKIP Telegram (' + (t.description || 'not configured') + ')');
