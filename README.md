# Parachute

> **Live demo:** [parachute-mqy1.onrender.com](https://parachute-mqy1.onrender.com) · **Telegram bot:** [@Parachuutebot](https://t.me/Parachuutebot) (send `bonk`, or tap New launches) · **Demo video:** [watch on X](https://x.com/RM_Shinigami/status/2131796050461573586)
>
> **New here? Start with the [plain-language whitepaper](WHITEPAPER.md).** It explains the problem and how Parachute works, in pictures and without technical terms.

**Rug protection for Solana long-tail tokens, in two parts, both driven by CoinGecko onchain data:**

1. **Pre-flight Check, before you buy:** a cited red/amber/green verdict. It covers honeypot flag, freeze and mint authority, developer holding, holder concentration, liquidity, pool age, GT score, and whether the dev is selling.
2. **Parachute, while you hold:** a non-custodial agent that scores rug risk every 20 seconds and fires an exit swap you pre-signed. It never holds your keys or funds.

Most Solana rugs are a single sudden liquidity sweep ([Solidus Labs, 2025](https://www.soliduslabs.com/reports/solana-rug-pulls-pump-dumps-crypto-compliance)), and no watcher can outrun one transaction. So the check before you buy does the heavy lifting. The exit covers staged pulls, dev dumps and slow bleeds.

## Why price stop-losses miss rugs

In a constant-product pool, reserves in USD are roughly 2 × √(k × price). When a dev pulls liquidity, **the price doesn't move**, so a price stop-loss never fires, but your exit is gone. Parachute tracks a **depth index** instead:

```
depth = reserve_in_usd / sqrt(price_usd)
```

Normal trading leaves depth flat. Only adding or removing liquidity changes it, so a falling depth means someone is pulling liquidity, even while the chart looks calm.

## How it works

1. **Arm.** You pick a token you hold. Parachute finds its most liquid pool on CoinGecko, then builds up to two exit swaps (token → SOL) on different Jupiter routes.
2. **Pre-sign with a durable nonce.** Both exits use the same durable nonce account, which you own. Durable nonces don't expire like normal blockhashes. Whichever exit lands first advances the nonce, which voids the other. **At most one exit can ever run**, and the agent can only broadcast what you signed. It can't change the amount, route or destination.
3. **Watch.** Every 20 seconds the agent scores risk from 0 to 100 from live CoinGecko data. Every point is shown with the endpoint and time it came from.
4. **Fire.** If risk stays at or above the threshold for 2 checks in a row, or depth falls 50% at once, the agent tests each exit and broadcasts the first one that would succeed. It then sends a cited Telegram alert.
5. **Stay healthy.** Every 5 minutes it tests the signed exits and tells you if they would no longer land, so you can re-arm.
6. **Disarm anytime.** One click advances the nonce, which voids every pre-signed exit.

## Risk signals

| Signal | Max points | CoinGecko data |
|---|---|---|
| Liquidity depth down from its peak since arming (full at −25%; −50% fires at once) | 40 | Pool info: `reserve_in_usd`, `base_token_price_usd` |
| Sell pressure: 5-minute sells vs buys | 20 | Pool info: `transactions.m5` |
| One wallet's sells in 10 minutes as a share of reserves | 20 | Pool trades: `kind`, `volume_in_usd`, `tx_from_address` |
| 5-minute price drop | 15 | Pool info: `price_change_percentage.m5` |
| Developer wallet selling (5%+ of reserves in 10 minutes fires at once) | 25 | Pool trades + token info: `developer_address` |
| Low GT score | 5 | Token info: `gt_score` |

## Screenshots

| Pre-flight Check on a brand-new launch | Copycat protection |
|---|---|
| ![A pool launched under a minute ago with about $1k in it is flagged Danger, don't buy](docs/screenshots/1-new-launch-danger.png) | ![Typing bonk finds the official token listed on CoinGecko and warns about a copycat](docs/screenshots/2-copycat-protection.png) |

| Danger crosses the ripcord (demo setting) | Ripcord pulled: exit tested live, Telegram explains why |
|---|---|
| ![The dashboard: risk past the ripcord, Leaving](docs/screenshots/3-ripcord-dashboard.png) | ![The canopy screen with the tested exit, and the Telegram alert](docs/screenshots/4-ripcord-pulled.png) |

## Telegram bot

| Command | What it does |
|---|---|
| `/check <anything>` (or just send it) | Pre-flight Check. Accepts a token name or `$SYMBOL`, a mint, a pool address, or a pump.fun / DexScreener / Birdeye / GeckoTerminal link. Warns when copycat tokens share the name. |
| `/watch <mint>` | Watch a token in shadow mode on a real holder's wallet (add `demo` for a fast ripcord). Every chat gets its own watch |
| `/status` | Current risk, top signals and exit health |
| `/stop` | Stop your watch |
| `/trending` | Trending Solana pools from CoinGecko, each with a one-tap Pre-flight Check |
| `/new` | The newest Solana pools, where most rugs happen, each with a one-tap check |

Every Telegram chat and every website visitor gets their own watch, so many people can use Parachute at once (up to 25 active watches, each running for up to 3 hours). Typing `/` in the chat shows these commands. Refresh buttons update the same message instead of adding new ones.

## How the CoinGecko API is used

- `GET /onchain/networks/solana/tokens/{mint}/pools`: finds the token's most liquid pool where it is the base token.
- `GET /onchain/networks/solana/pools/{pool}`: reserves, price, 5-minute transactions and price change, polled every check.
- `GET /onchain/networks/solana/pools/{pool}/trades`: recent trades, used to spot one wallet dumping.
- `GET /onchain/networks/solana/tokens/{mint}/info`: GT score, honeypot flag, mint and freeze authority, developer address and holding, holder count and distribution. The developer address also powers the live "developer selling" signal.
- `GET /onchain/search/pools`: turns a name, `$SYMBOL` or pool address into the right token, and spots copycats that share a name.
- `GET /onchain/networks/solana/trending_pools` and `/new_pools`: the bot's Trending and New launches lists.
- `GET /onchain/networks/solana/tokens/{mint}/top_holders` (paid plans): largest unlabelled holder in the Pre-flight Check, and a real holder to watch in shadow mode.
- `GET /onchain/networks/solana/pools/{pool}/ohlcv/minute`: minute candles for the replay view.

Every figure on the dashboard and in alerts carries its endpoint and fetch time. Works on the Demo plan, at about 6 calls a minute.

## How Solana is used

- A **durable nonce account** owned by the user (`SystemProgram.nonceInitialize`). Each exit starts with `nonceAdvance`, which makes it exactly-once.
- **Versioned (v0) transactions** built from Jupiter Swap V2 `/build` instructions, with address lookup tables. The compute budget is sized by simulation.
- **Simulation before broadcast** (`simulateTransaction` with signature checks) for arming, health checks and firing.
- Wallet signing in Phantom or Solflare (`signAllTransactions`). The server only ever sees signed transactions.

## On-chain proof: at most one exit can land

`npm run nonce-proof` signs two exits on one durable nonce, waits 90 seconds (long enough for a normal blockhash to expire), then sends both. A recorded run on Solana devnet:

| Step | Result | Explorer |
|---|---|---|
| Nonce account created | `BPK8gQpq7qxw8coEvrJLZCwDkYL3zqEQ6ozJxv2FWYLi` | [view](https://explorer.solana.com/tx/4Y1U6LQtwT9do3bmoqKjTDNwMVfZvK8YBwZ9SCMdxCrVFXCnPtygPnb6dnCDLFsFQXLDFXR8bU14hxjjEmnVEeQr?cluster=devnet) |
| Exit A, sent 90 s after signing | **Landed** | [view](https://explorer.solana.com/tx/5WJJGeSm4ybwDgmbUnR9DRAqcfazZMY8eauMEfrBS8cr68iEzinePNVs5D7CeGDnnoWzyBo8Us7AF4xuX1dfHmsW?cluster=devnet) |
| Exit B, same nonce | **Rejected** by Solana: `Blockhash not found`, because exit A already advanced the nonce | n/a |

## Run it (Windows, macOS, Linux)

Needs Node 20 or later.

```
npm install
copy .env.example .env      # macOS/Linux: cp .env.example .env
# fill in COINGECKO_API_KEY and TELEGRAM_BOT_TOKEN, then:
npm run telegram-id         # prints TELEGRAM_CHAT_ID; paste it into .env
npm run check               # checks CoinGecko, RPC, Jupiter and Telegram
npm start                   # open http://localhost:3000
```

## Honest limits

- It can't beat a rug done in a single transaction, and Solidus Labs found that is how most Solana rugs happen. That is why the Pre-flight Check exists. The exit covers what happens in stages. Checks run every 20 seconds.
- The worst fill is fixed when you sign. Re-arm after big moves.
- Exits can go stale if a route's pools change. The health check warns you when that happens.
- "Demo threshold" mode lowers the trigger so the exit can be shown live. It's labelled wherever it's on.

Data by CoinGecko API.
