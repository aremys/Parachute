// Durable-nonce exits. The user pre-signs a few exit swaps that all share ONE nonce account.
// Whichever lands first advances the nonce, which voids the rest: at most one exit can ever run,
// and the agent can only broadcast what the user signed. It can't change amount, route or destination.
import {
  Connection,
  PublicKey,
  Keypair,
  SystemProgram,
  Transaction,
  TransactionMessage,
  VersionedTransaction,
  ComputeBudgetProgram,
  NONCE_ACCOUNT_LENGTH,
} from '@solana/web3.js';
import { config, SOL_MINT } from './config.js';
import { buildSwap, toIx, routeLabels } from './jupiter.js';

export const connection = new Connection(config.rpcUrl, 'confirmed');

export async function tokenBalance(owner, mint) {
  const res = await connection.getParsedTokenAccountsByOwner(new PublicKey(owner), { mint: new PublicKey(mint) });
  let raw = 0n;
  let decimals = 0;
  for (const acc of res.value) {
    const t = acc.account.data.parsed.info.tokenAmount;
    raw += BigInt(t.amount);
    decimals = t.decimals;
  }
  return { raw: raw.toString(), decimals, ui: Number(raw) / 10 ** decimals };
}

// Step 1: a transaction that creates a nonce account owned by the user.
export async function buildNonceSetupTx(owner) {
  const user = new PublicKey(owner);
  const nonce = Keypair.generate();
  const lamports = await connection.getMinimumBalanceForRentExemption(NONCE_ACCOUNT_LENGTH);
  const tx = new Transaction().add(
    SystemProgram.createAccount({
      fromPubkey: user,
      newAccountPubkey: nonce.publicKey,
      lamports,
      space: NONCE_ACCOUNT_LENGTH,
      programId: SystemProgram.programId,
    }),
    SystemProgram.nonceInitialize({ noncePubkey: nonce.publicKey, authorizedPubkey: user }),
  );
  const { blockhash } = await connection.getLatestBlockhash();
  tx.recentBlockhash = blockhash;
  tx.feePayer = user;
  tx.partialSign(nonce);
  return {
    noncePubkey: nonce.publicKey.toBase58(),
    rentLamports: lamports,
    txBase64: tx.serialize({ requireAllSignatures: false }).toString('base64'),
  };
}

async function lookupTables(map) {
  const keys = Object.keys(map || {});
  const out = [];
  for (const k of keys) {
    const res = await connection.getAddressLookupTable(new PublicKey(k));
    if (res.value) out.push(res.value);
  }
  return out;
}

function compile({ user, nonceValue, noncePubkey, build, cuLimit, alts }) {
  const ixs = [
    SystemProgram.nonceAdvance({ noncePubkey, authorizedPubkey: user }), // must be first
    ComputeBudgetProgram.setComputeUnitLimit({ units: cuLimit }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: config.priorityMicroLamports }),
    ...(build.setupInstructions || []).map(toIx),
    toIx(build.swapInstruction),
    ...(build.cleanupInstruction ? [toIx(build.cleanupInstruction)] : []),
    ...(build.otherInstructions || []).map(toIx),
  ];
  const msg = new TransactionMessage({ payerKey: user, recentBlockhash: nonceValue, instructions: ixs }).compileToV0Message(alts);
  return new VersionedTransaction(msg);
}

// Step 2: up to two exit swaps (token -> SOL) on different routes, sharing the nonce.
export async function buildExitTxs({ owner, mint, amount, noncePubkey, slippageBps }) {
  const user = new PublicKey(owner);
  const nonceKey = new PublicKey(noncePubkey);
  const nonceAcc = await connection.getNonce(nonceKey);
  if (!nonceAcc) throw new Error('Nonce account not found yet. Wait a few seconds and try again.');
  if (!nonceAcc.authorizedPubkey.equals(user)) throw new Error('Nonce account is not controlled by this wallet.');

  const exits = [];
  const usedLabels = [];
  for (let i = 0; i < 2; i++) {
    let build;
    try {
      build = await buildSwap({
        inputMint: mint,
        outputMint: SOL_MINT,
        amount,
        taker: owner,
        slippageBps,
        excludeDexes: usedLabels,
      });
    } catch (e) {
      if (i === 0) throw e;
      break; // no second independent route; one exit is still fine
    }
    const labels = routeLabels(build);
    usedLabels.push(...labels);
    const alts = await lookupTables(build.addressesByLookupTableAddress);

    // Simulate once with a generous limit to size the compute budget.
    let cuLimit = 400000;
    let simNote = null;
    try {
      const probe = compile({ user, nonceValue: nonceAcc.nonce, noncePubkey: nonceKey, build, cuLimit: 1_400_000, alts });
      const sim = await connection.simulateTransaction(probe, { sigVerify: false });
      if (sim.value.err) simNote = JSON.stringify(sim.value.err);
      else if (sim.value.unitsConsumed) cuLimit = Math.min(1_400_000, Math.ceil(sim.value.unitsConsumed * 1.3));
    } catch (e) {
      simNote = e.message;
    }

    const tx = compile({ user, nonceValue: nonceAcc.nonce, noncePubkey: nonceKey, build, cuLimit, alts });
    exits.push({
      route: labels.join(' + ') || 'unknown route',
      outLamports: build.outAmount,
      minOutLamports: build.otherAmountThreshold,
      cuLimit,
      simNote,
      txBase64: Buffer.from(tx.serialize()).toString('base64'),
    });
  }
  return { nonceValue: nonceAcc.nonce, exits };
}

// Signed exits: verify signatures and that each still simulates against the current nonce.
export async function checkSignedExit(signedBase64) {
  const tx = VersionedTransaction.deserialize(Buffer.from(signedBase64, 'base64'));
  const sim = await connection.simulateTransaction(tx, { sigVerify: true });
  return { ok: !sim.value.err, err: sim.value.err ? JSON.stringify(sim.value.err) : null, logs: sim.value.logs?.slice(-5) };
}

export async function sendAndConfirm(signedBase64, timeoutMs = 60000) {
  const raw = Buffer.from(signedBase64, 'base64');
  const sig = await connection.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 });
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const st = (await connection.getSignatureStatuses([sig])).value[0];
    if (st?.err) return { sig, ok: false, err: JSON.stringify(st.err) };
    if (st?.confirmationStatus === 'confirmed' || st?.confirmationStatus === 'finalized') return { sig, ok: true };
    await connection.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 }).catch(() => {});
    await new Promise((r) => setTimeout(r, 2000));
  }
  return { sig, ok: false, err: 'Timed out waiting for confirmation' };
}

// ---------- Shadow mode: watch any wallet with no signing and no funds ----------
// Exits are built for the watched wallet and checked with mainnet simulation
// (sigVerify off, fresh blockhash), which reports how much SOL the wallet would receive.

export async function isPlainWallet(address) {
  const info = await connection.getAccountInfo(new PublicKey(address));
  return Boolean(info && info.owner.equals(SystemProgram.programId) && info.lamports >= 5_000_000);
}

export async function buildShadowExits({ owner, mint, amount, slippageBps }) {
  const user = new PublicKey(owner);
  const exits = [];
  const usedLabels = [];
  for (let i = 0; i < 2; i++) {
    let build;
    try {
      build = await buildSwap({ inputMint: mint, outputMint: SOL_MINT, amount, taker: owner, slippageBps, excludeDexes: usedLabels });
    } catch (e) {
      if (i === 0) throw e;
      break;
    }
    const labels = routeLabels(build);
    usedLabels.push(...labels);
    const alts = await lookupTables(build.addressesByLookupTableAddress);
    const ixs = [
      ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }),
      ComputeBudgetProgram.setComputeUnitPrice({ microLamports: config.priorityMicroLamports }),
      ...(build.setupInstructions || []).map(toIx),
      toIx(build.swapInstruction),
      ...(build.cleanupInstruction ? [toIx(build.cleanupInstruction)] : []),
      ...(build.otherInstructions || []).map(toIx),
    ];
    const { blockhash } = await connection.getLatestBlockhash();
    const msg = new TransactionMessage({ payerKey: user, recentBlockhash: blockhash, instructions: ixs }).compileToV0Message(alts);
    exits.push({
      route: labels.join(' + ') || 'unknown route',
      outLamports: build.outAmount,
      minOutLamports: build.otherAmountThreshold,
      txBase64: Buffer.from(new VersionedTransaction(msg).serialize()).toString('base64'),
    });
  }
  return exits;
}

export async function simulateShadow(owner, txBase64) {
  const tx = VersionedTransaction.deserialize(Buffer.from(txBase64, 'base64'));
  const before = await connection.getBalance(new PublicKey(owner));
  const sim = await connection.simulateTransaction(tx, {
    sigVerify: false,
    replaceRecentBlockhash: true,
    accounts: { encoding: 'base64', addresses: [owner] },
  });
  if (sim.value.err) return { ok: false, err: JSON.stringify(sim.value.err), logs: sim.value.logs?.slice(-4) };
  const after = sim.value.accounts?.[0]?.lamports;
  return {
    ok: true,
    slot: sim.context.slot,
    unitsConsumed: sim.value.unitsConsumed,
    receivedLamports: after !== undefined ? after - before : null,
  };
}

// Disarm: the user advances the nonce, which voids every pre-signed exit at once.
export async function buildDisarmTx(owner, noncePubkey) {
  const user = new PublicKey(owner);
  const tx = new Transaction().add(SystemProgram.nonceAdvance({ noncePubkey: new PublicKey(noncePubkey), authorizedPubkey: user }));
  const { blockhash } = await connection.getLatestBlockhash();
  tx.recentBlockhash = blockhash;
  tx.feePayer = user;
  return tx.serialize({ requireAllSignatures: false }).toString('base64');
}
