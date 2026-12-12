import 'dotenv/config';

const num = (v, d) => (v === undefined || v === '' ? d : Number(v));

export const config = {
  port: num(process.env.PORT, 3000),
  coingeckoKey: process.env.COINGECKO_API_KEY || '',
  coingeckoPlan: (process.env.COINGECKO_PLAN || 'demo').toLowerCase(),
  rpcUrl: process.env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com',
  jupiterKey: process.env.JUPITER_API_KEY || '',
  telegramToken: process.env.TELEGRAM_BOT_TOKEN || '',
  telegramChatId: process.env.TELEGRAM_CHAT_ID || '',
  pollSeconds: num(process.env.POLL_SECONDS, 20),
  riskThreshold: num(process.env.RISK_THRESHOLD, 60),
  confirmPolls: num(process.env.CONFIRM_POLLS, 2),
  priorityMicroLamports: num(process.env.PRIORITY_MICROLAMPORTS, 500000),
};

export const SOL_MINT = 'So11111111111111111111111111111111111111112';
