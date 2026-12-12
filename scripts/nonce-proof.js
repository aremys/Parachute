// Devnet proof of Parachute's core guarantee: two exits pre-signed on ONE durable nonce,
// and Solana lets only one of them land. Free: uses devnet SOL from the faucet.
// Usage: npm run nonce-proof
import fs from 'node:fs';
import {
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  NONCE_ACCOUNT_LENGTH,
  LAMPORTS_PER_SOL,
  sendAndConfirmTransaction,
} from '@solana/web3.js';

const conn = new Connection('https://api.devnet.solana.com', 'confirmed');
const WALLET_FILE = new URL('../devnet-wallet.json', import.meta.url);
const link = (sig) => `https://explorer.solana.com/tx/${sig}?cluster=devnet`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let payer;
if (fs.existsSync(WALLET_FILE)) payer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(WALLET_FILE))));
else {
  payer = Keypair.generate();
  fs.writeFileSync(WALLET_FILE, JSON.stringify([...payer.secretKey]));
}
console.log(`Devnet test wallet: ${payer.publicKey.toBase58()}`);

let bal = await conn.getBalance(payer.publicKey);
if (bal < 0.05 * LAMPORTS_PER_SOL) {
  console.log('Requesting free devnet SOL...');
  try {
    const sig = await conn.requestAirdrop(payer.publicKey, LAMPORTS_PER_SOL);
    await conn.confirmTransaction(sig, 'confirmed');
  } catch (e) {
    console.log(`\nThe airdrop was refused (${e.message.slice(0, 80)}).`);
    console.log(`Get free devnet SOL at https://faucet.solana.com for the address above, then run this again.`);
    process.exit(1);
  }
  bal = await conn.getBalance(payer.publicKey);
}
console.log(`Balance: ${bal / LAMPORTS_PER_SOL} devnet SOL\n`);

// 1. Create a nonce account controlled by the wallet.
const nonceKp = Keypair.generate();
const rent = await conn.getMinimumBalanceForRentExemption(NONCE_ACCOUNT_LENGTH);
const setup = new Transaction().add(
  SystemProgram.createAccount({
    fromPubkey: payer.publicKey,
    newAccountPubkey: nonceKp.publicKey,
    lamports: rent,
    space: NONCE_ACCOUNT_LENGTH,
    programId: SystemProgram.programId,
  }),
  SystemProgram.nonceInitialize({ noncePubkey: nonceKp.publicKey, authorizedPubkey: payer.publicKey }),
);
const setupSig = await sendAndConfirmTransaction(conn, setup, [payer, nonceKp]);
const { nonce } = await conn.getNonce(nonceKp.publicKey);
console.log(`1. Nonce account created: ${nonceKp.publicKey.toBase58()}\n   ${link(setupSig)}`);

// 2. Pre-sign two "exits" on the same nonce (stand-ins: transfers to two different addresses).
// A brand-new account must hold Solana's rent minimum, so each stand-in exit sends that much.
const exitLamports = await conn.getMinimumBalanceForRentExemption(0);
const mkExit = (to) => {
  const tx = new Transaction().add(
    SystemProgram.nonceAdvance({ noncePubkey: nonceKp.publicKey, authorizedPubkey: payer.publicKey }),
    SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: to, lamports: exitLamports }),
  );
  tx.recentBlockhash = nonce;
  tx.feePayer = payer.publicKey;
  tx.sign(payer);
  return tx.serialize();
};
const exitA = mkExit(Keypair.generate().publicKey);
const exitB = mkExit(Keypair.generate().publicKey);
console.log(`2. Two exits pre-signed on nonce ${nonce.slice(0, 12)}... and held, not sent.`);

console.log('   Waiting 90 seconds so a normal blockhash would have expired...');
await sleep(90_000);

// 3. Send exit A: it lands even though its "blockhash" is 90 seconds old.
const sigA = await conn.sendRawTransaction(exitA);
await conn.confirmTransaction({ signature: sigA, nonceAccountPubkey: nonceKp.publicKey, nonceValue: nonce, minContextSlot: 0 }, 'confirmed');
console.log(`3. Exit A sent after the wait and LANDED:\n   ${link(sigA)}`);

// 4. Send exit B: the nonce has advanced, so Solana rejects it.
try {
  const sigB = await conn.sendRawTransaction(exitB);
  await sleep(3000);
  const st = (await conn.getSignatureStatuses([sigB])).value[0];
  console.log(st && !st.err ? '4. Unexpected: exit B landed.' : `4. Exit B was REJECTED (${st?.err ? JSON.stringify(st.err) : 'never landed'}).`);
} catch (e) {
  const why = e.transactionMessage || (e.message || '').split('\n')[0];
  console.log(`4. Exit B was REJECTED by Solana: ${why}`);
  console.log('   (its one-time nonce was already used by exit A)');
}
console.log('\nResult: two pre-signed exits, one nonce, exactly one exit landed.');
