# Parachute whitepaper

**Price lies. Liquidity doesn't.**

Parachute checks a Solana token before you buy it. While you hold it, Parachute watches the token's pool and gets you out on the first serious warning sign, using a sale you approved in advance. It never holds your keys or your money.

*Plain-language edition, December 2026. Data by CoinGecko API.*

---

## 1. The problem

Buying a brand-new token on Solana is mostly a losing game, and the numbers show how badly.

![Out of every 1,000 Pump.fun tokens, only about 14 kept $1,000 in their pool. 93% of 388,000 Raydium pools had 90% or more of their money pulled. The median rug was $2,832.](docs/whitepaper/1-the-problem.svg)

- Over **7 million** tokens were launched on Pump.fun between January 2024 and March 2025. Only about **97,000** of them (1.4%) still had at least $1,000 in their pool.
- Researchers studied **388,000** Raydium pools. In about **93%** of them, the person who created the pool later pulled out 90% or more of the money.
- The typical rug is small: a median of **$2,832**. That's too small for anyone to chase, and it happens hundreds of thousands of times.

*Source: [Solidus Labs, 2025 Rug Pull Report](https://www.soliduslabs.com/reports/solana-rug-pulls-pump-dumps-crypto-compliance). Solidus counts a token as collapsed when its pool falls below $1,000. It measures money leaving pools, not anyone's intent. Pump.fun [disputed the report](https://www.coindesk.com/business/2025/05/07/98-of-tokens-on-pump-fun-have-been-rug-pulls-or-an-act-of-fraud-new-report-says). A separate academic study flagged 76,469 of 100,063 new Solana tokens from early 2025 as rug pulls ([SolRugDetector](https://arxiv.org/abs/2603.24625)).*

## 2. Why the price chart can't warn you

Every token trades through a pool: a pot holding the token on one side and SOL on the other. The price is just the balance between the two sides.

When the creator takes the same share out of both sides, that balance doesn't change, so **the price doesn't move**. But the pot is now nearly empty, and when you try to sell, there is very little money left to pay you.

![Before: 100 SOL in the pool, price 0.0001 SOL, your tokens sell for 16.7 SOL. After the creator pulls 90%: 10 SOL in the pool, the same price, your tokens sell for 6.7 SOL.](docs/whitepaper/2-why-charts-lie.svg)

A price alert would never go off. Parachute watches **the money in the pool**, not the price.

## 3. How Parachute works

![Four steps: check before you buy, pack your parachute, Parachute keeps watch, ripcord.](docs/whitepaper/3-how-it-works.svg)

1. **Check before you buy.** Paste a token on the website or send it to the Parachute Telegram bot. You get a red, amber or green answer in seconds.
2. **Pack your parachute.** In your own wallet, you approve a ready-made sale of the token. Nothing is sent yet.
3. **Parachute keeps watch.** Every 20 seconds it checks whether money is leaving the pool, whether the creator is selling, and more.
4. **Ripcord!** When the danger crosses the line you chose, the sale goes through, the SOL lands in your wallet, and Telegram tells you exactly why.

**Try it first, risk-free.** *Shadow mode* runs all four steps on any wallet, even one you don't own, without approving or sending anything. When the ripcord would fire, Parachute tests the sale against the live Solana network and reports exactly how much SOL it would have saved.

## 4. Step 1: the Pre-flight Check

Most rugs happen in a single moment, too fast for anyone to react. So the best protection is not buying the trap in the first place.

![Example result: three red flags (tokens can be frozen, the creator holds 14.2%, the pool is 40 minutes old), one warning (thin pool) and two passes. The verdict reads High risk: don't jump.](docs/whitepaper/4-preflight-check.svg)

The check answers the questions a careful trader would ask, using CoinGecko's live data:

| Question | Why it matters |
| --- | --- |
| Can you sell it at all? | Some tokens are traps: you can buy but never sell. |
| Can your tokens be frozen? | Someone may still have the power to lock your tokens. |
| Can more tokens be printed? | New supply can be created and dumped on you. |
| How much does the creator hold, and are they selling? | A creator holding a big share can crash the price on their own. |
| Who holds the rest? | If a few wallets own most of it, a few people decide its fate. |
| Is there enough money in the pool to get out? | A thin pool means you can't sell without crashing the price. |
| How old is the pool? | Most rugs happen in a pool's first hours. |
| What is CoinGecko's trust score? | CoinGecko's own overall rating of the token. |

Every answer shows where its data came from and when it was fetched. A green result means there are no major warning signs right now. It is not a guarantee.

## 5. Step 3: what Parachute watches for

![Five warning signs (money leaving the pool, the creator's wallet selling, one wallet dumping, sells swamping buys, price falling fast) feed one danger score from 0 to 100, with a ripcord line you set.](docs/whitepaper/5-warning-signs.svg)

Parachute combines five warning signs into one **danger score** from 0 to 100. You choose where the ripcord sits. A few signs are so serious that they pull the ripcord straight away, such as half the pool's money suddenly vanishing or the creator dumping a large share of the pool.

## 6. Why it's safe

![Two cheques with the same serial number: Sale A is cashed, Sale B is rejected because the serial number was already used.](docs/whitepaper/6-why-its-safe.svg)

Think of the ready-made sales as **two cheques that share one serial number**. Each one sells through a different market, in case one market dries up. Whichever is cashed first goes through, and the other is automatically rejected.

- **At most one sale can ever happen.**
- **Parachute can't change the cheques.** It can't touch the amount, the lowest price you'll accept, or where the money goes. That is always your own wallet.
- **It never sees your keys.** You approve everything in your own wallet.
- **You can cancel at any time.** One click on *Disarm* voids both cheques.
- **It keeps checking the cheques.** If the market moves so much that a sale would no longer work, Parachute tells you to re-pack.

## 7. What Parachute can't do

- **It can't beat a rug that happens in one instant.** If the money is pulled out all at once, nobody has time to react. That is why the Pre-flight Check matters most.
- **It checks every 20 seconds, not continuously.** It catches rugs that unfold over minutes, not those over in a second.
- **The lowest price you'll accept is fixed when you approve.** After big market moves, re-pack so your exit stays realistic.
- **A green check is not a promise.** Things can change after you buy.
- **It relies on its data.** If CoinGecko or Solana is slow, so is Parachute.
- **It isn't financial advice.** It's a tool that shows you what the pool is really doing and acts on rules you set.

## 8. Built with

- **CoinGecko API** for every number Parachute shows: token safety facts, pools, trades and holders
- **Jupiter** to find the best market for your sale
- **Solana** for approving and settling the sale

## 9. What's next

- A hosted version, so nobody has to run Parachute on their own computer
- One parachute for your whole wallet
- The Pre-flight Check shown on trading sites before you click buy
- A shared early-warning feed between Parachute users

---

*Parachute was built for the Long Tail AI Agents track. Data by CoinGecko API.*
