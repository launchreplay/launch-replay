# Launch Replay

Who bought a new Solana token first, and are they still holding?

Launch Replay watches new Solana pools from their first trade. A pool with at least $10k of real money in it gets five checks within a few minutes. If a check fails, the launch is flagged. Every result is stored, and later compared with what actually happened to the pool, including the pools that died.

This repository is the logger and the checks. The site, the AI judge and the report card are built on top of what this stores.

Status: early. Built from 1 December 2026 for the CoinGecko × Superteam "Long Tail" hackathon. Nothing here is financial advice.

## The five checks

Each check ends as pass, fail, unread or not applicable. An unread check is never treated as a pass.

| Check | What we read | Fails when |
|---|---|---|
| Real money in the pool | The pool's SOL, USDC or USDT balance, in dollars | Under $10k, or priced in something else |
| Early buyers hold too much | Every wallet that bought in the pool's first minute, then what those wallets hold on Solana right now | They hold more than 30% of the supply |
| The creator bought their own launch | The creator wallet, against the first-minute buyers | The creator is one of them |
| Copy-paste buyers | The sizes of first-minute buys | Five or more wallets bought the same amount, for 30% or more of the buying |
| More tokens can be minted, or wallets frozen | The token's own account on Solana | A mint or freeze authority is live, or the token has transfer rules that can be used against holders |

A launch is **flagged** if any check fails, **passed** if every check passes, and **unknown** if nothing failed but something could not be read.

The numbers above are version `v0.4`, set by hand. They live in [`src/config.mjs`](src/config.mjs). A version is frozen once it has made calls on live data; changing a number means a new version, graded on its own.

## The wider fingerprint

Five checks miss a lot. A launch can pass all of them while its biggest early buyers are bots that have each traded thousands of tokens. So every look also records who is behind the buying and the holding. These are facts on the card. They don't flag a launch yet, because we haven't graded them against outcomes.

| Recorded | Where it comes from |
|---|---|
| What the five biggest first-minute buyers have done before: how many tokens they've traded and what they've made | CoinGecko's wallet history, read at the launch and reused for a day |
| Which early buyers also bought in the first minute of earlier launches | Our own record, which starts when the logger starts |
| Buys that landed in the same block, which is about 0.4 seconds on Solana | Block numbers on CoinGecko's trades |
| What kind of account each top holder is: somebody's wallet, or an address only a program can move (a pool, a locker, a vesting contract, a team multisig) | CoinGecko's top-holder list, then each address read on Solana |
| How much of the pool's liquidity is locked | CoinGecko's pool data |

A wallet's history is read once, at the launch. Nothing it does afterwards is added to what we recorded about it then.

## Known limits

- "Early buyers" means buyers in the pool's first minute. Buyers on a launchpad's bonding curve, before the pool existed, are not in that group.
- A wallet that moves its tokens to a fresh wallet shows as no longer holding.
- We read the 200 biggest first-minute buyers. With more buyers than that, the share we report can only be too low, so a pass also needs those wallets to cover 80% of first-minute buying.
- CoinGecko's holder list and creator field are often empty for a token a few minutes old. That is why balances and authorities are read from Solana directly.
- For the same reason the holder picture is usually missing at the first look and only appears at the 30-minute look.
- We can tell that an address is controlled by a program. We don't yet name which program, so a locker, a pool and a team multisig look the same.
- Several wallets buying in one block can be one sender or several bots racing. We record it and don't say which.
- CoinGecko counts SOL and stablecoins as traded tokens in a wallet's history. We take that profit out when its rows are among the wallet's ten biggest. When they aren't, we leave the profit figure empty.
- "Seen before" only goes back as far as our own record, and only counts launches created earlier.

## Run it

Needs Node 24 or newer. There are no packages to install.

```
cp .env.example .env      # then put your CoinGecko API key in .env
npm test                  # offline tests, no network
node src/cli.mjs usage    # CoinGecko's call meter next to our own count
node src/cli.mjs tick     # one pass: find new pools, check them, store everything
node src/cli.mjs report   # what is in the local store
```

`node src/cli.mjs run` repeats a pass every two minutes. It only starts when `LONGTAIL_HOST=remote` is set, so it cannot be left running on a laptop by accident.

Every CoinGecko call is counted before it is sent. The client refuses to call past 350,000, which leaves room on a 500,000-call key.

## Data

Market data is powered by [CoinGecko API](https://www.coingecko.com/en/api): new pools, pool balances, token info, trades, top holders and wallet histories. Token accounts and wallet balances are read from Solana. The flags and results are ours and do not come from CoinGecko.

What the logger stores stays local in `data/`, which is not part of this repository.

## Licence

MIT
