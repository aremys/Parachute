# Hosting Parachute so it runs 24/7

Parachute is one Node app: the website, the agent and the Telegram bot run together. Free hosting on Render works.

## 1. Deploy on Render (about 5 minutes)

1. Sign in at [render.com](https://render.com) with your GitHub account.
2. Click **New +** → **Blueprint**, then pick the `parachute` repo. Render reads `render.yaml`.
3. Render asks for the secret values. Paste the same values as in your local `.env`:
   - `COINGECKO_API_KEY`
   - `SOLANA_RPC_URL` (or leave it as `https://api.mainnet-beta.solana.com`)
   - `TELEGRAM_BOT_TOKEN`
   - `TELEGRAM_CHAT_ID`
   - `JUPITER_API_KEY` (optional, can be left blank)
4. Click **Apply**. The first build takes 2 to 4 minutes. Your live link looks like `https://parachute-xxxx.onrender.com`.

**Important:** stop `npm start` on your laptop once Render is running. A Telegram bot can only be read by one copy at a time.

## 2. Keep it awake (free)

Render's free plan puts the app to sleep after 15 minutes without visits, and a sleeping app can't answer Telegram. A free uptime monitor keeps it awake.

1. Sign up at [uptimerobot.com](https://uptimerobot.com).
2. Click **Add New Monitor** → type **HTTP(s)**.
3. URL: `https://<your-render-link>/api/status`, interval **5 minutes**.
4. Save.

## 3. Check it

- Open your Render link: the home screen with the tank should load.
- Send `/start` to your bot in Telegram: it should answer within a few seconds.
