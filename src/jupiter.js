// Jupiter Swap V2 /build: raw swap instructions we assemble into our own durable-nonce transaction.
import { PublicKey, TransactionInstruction } from '@solana/web3.js';
import { config } from './config.js';

const BASE = 'https://api.jup.ag/swap/v2';
let lastCall = 0;

async function throttle() {
  // Keyless access is limited to 0.5 requests/second.
  const gap = config.jupiterKey ? 1100 : 2200;
  const wait = lastCall + gap - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastCall = Date.now();
}

export async function buildSwap({ inputMint, outputMint, amount, taker, slippageBps, excludeDexes }) {
  await throttle();
  const url = new URL(`${BASE}/build`);
  url.searchParams.set('inputMint', inputMint);
  url.searchParams.set('outputMint', outputMint);
  url.searchParams.set('amount', String(amount));
  url.searchParams.set('taker', taker);
  url.searchParams.set('slippageBps', String(slippageBps));
  url.searchParams.set('wrapAndUnwrapSol', 'true');
  if (excludeDexes?.length) url.searchParams.set('excludeDexes', excludeDexes.join(','));
  const headers = { accept: 'application/json' };
  if (config.jupiterKey) headers['x-api-key'] = config.jupiterKey;
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`Jupiter ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return res.json();
}

export function toIx(i) {
  return new TransactionInstruction({
    programId: new PublicKey(i.programId),
    keys: i.accounts.map((a) => ({ pubkey: new PublicKey(a.pubkey), isSigner: a.isSigner, isWritable: a.isWritable })),
    data: Buffer.from(i.data, 'base64'),
  });
}

export function routeLabels(build) {
  return [...new Set((build.routePlan || []).map((r) => r.swapInfo?.label).filter(Boolean))];
}
