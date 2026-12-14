# Launch Replay

A launch screener for new Solana tokens: who made each one, who bought first, what it was flagged for, and how it ended.

**Live: [launch-replay.pages.dev](https://launch-replay.pages.dev)**

**Demo video (2 minutes): [x.com/launchreplay/status/2132359476271571187](https://x.com/launchreplay/status/2132359476271571187)**

Launch Replay watches the new Solana pools CoinGecko lists. About three minutes after a pool opens it reads how the launch was put together: the wallet that made the pool and what that wallet did before, the biggest first-minute buyers and how many of them are regulars, and nine checks that flag the launch if one fails. Then it follows every launch it read, flagged or not, and grades how it ended an hour, six hours, a day, three days and a week later. A launch still standing at day three gets a grade from Claude, and that grade is checked at day seven. Dead launches stay in every count. Paste any token or wallet address and it's set against that record.

Built from 1 December 2026 for the CoinGecko × Superteam "Long Tail" hackathon. Nothing here is financial advice.

## What the record shows

Counted from the launches checked between 3 and 14 December 2026. The site recounts every figure each time it's built.

- **Most are gone fast.** 14,240 of the 15,891 launches old enough to grade had lost their money within six hours.
- **Who made the pool says a lot.** Of the launches a day old, 3,990 came from 235 wallets that had already taken money out of an earlier pool. None was still trading a day later. Of the 3,199 whose pool a launchpad made once its sale ended, 431 were.
- **The first buyers are mostly regulars.** A regular is a wallet that had already been a first-minute buyer of five or more earlier launches. In 10,673 of 14,568 launches, regulars were half or more of the biggest first-minute buyers. Where none of them were, 29 of 104 launches were still trading a day later. Everywhere else it was about 3%.
- **Every flag has meant trouble, and no flag isn't a pass.** Six flags were each followed by 92% to 99% of their launches dying within six hours. A seventh, first buyers who are one group, by 78% (63 of 81). With no flag at all it was 67% (147 of 220).
- **The first half hour says a lot.** Among the launches nobody could pull, 412 of the 1,632 that still had half their money at the second look were trading a day later. Of the 1,546 that had lost more than half by then, 13 were.
- **Claude's grade is early.** By 14 December, 85 of its day-three grades had reached day seven. Of the launches it graded Weak, 1 of 13 was still standing. Of those it graded Holding up, 21 of 47 were. A plain rule on money alone got 3 of 22 and 19 of 43, which is too close to say Claude beats it.

These lines were picked after looking at this record, so they describe it. They aren't a forecast.

## What it looks like

![The landing page: how launches stood a day later, by who made the pool](docs/img/landing-who-made.png)

![Launches: the last day's launches, each with who made it, who bought first and what it was flagged for](docs/img/screener.png)

![One launch's page: flagged at minute 3, the money pulled within the hour, who made it and who bought first](docs/img/launch-page.png)

![The report card: three counts of launches a day later, and each check set against what happened](docs/img/report-card.png)

## How it works

1. **Find.** Every two minutes, new pools on six Solana venues from CoinGecko's on-chain API.
2. **Read.** About three minutes in: who made the pool and that wallet's earlier pools, who bought in the first minute and how many of them are regulars, and nine checks. A second look comes at about half an hour. A check that can't be read never counts as clean.
3. **Watch.** A pool one wallet can empty is re-read on Solana on every pass for six hours, so the minute the money left is known.
4. **Grade.** Each launch is graded at one hour, six hours, a day, three days and a week, by rules written before anything was graded ([OUTCOMES.md](OUTCOMES.md)).
5. **Publish.** A static site built from the store: a screener of the last day's launches, a report card, a page for each launch that replays its first hour, and a feed of the last day's calls that an agent can read.
6. **Look up.** A small live server answers a pasted token or wallet. A token that was never checked gets the same nine checks, made now.
7. **Grade with Claude.** Claude Sonnet 5.5 reads the record of each launch still standing at day three (who made it, who bought first, the flags, three days of money and trades) and grades it Weak, Unclear or Holding up, with its reasons. At day seven the launch is graded again by the fixed rules and the grade is checked against it. Every grade sits beside a plain rule it has to beat.

The nine checks one by one, how launches are graded, late reads, wallet reads and every known limit are in [docs/how-it-works.md](docs/how-it-works.md).

## Run it

Needs Node 24 or newer. There are no packages to install.

```
cp .env.example .env      # then put your CoinGecko API key in .env
npm test                  # offline tests, no network
node src/cli.mjs usage    # CoinGecko's call meter next to our own count
node src/cli.mjs tick     # one pass: find new pools, check them, store everything
node src/cli.mjs report   # what is in the local store
node src/cli.mjs card     # each check against what happened to the launches
node src/cli.mjs late <address>   # one late read of a token or pool that never had a look
node src/cli.mjs wallet <address> # the tokens in a wallet, set against the record
node site/build.mjs --api api     # build the site from the store, into site/dist. No network
node src/cli.mjs serve    # the built site on 127.0.0.1:8787, answering pasted addresses
```

What to expect from a fresh copy:

- **The first `tick` is slow.** It catches up on the last hour of new pools and reads Solana at a polite pace. On a clean clone on 2026-12-10 a pass took about three minutes, and the first two passes used about 200 CoinGecko calls between them.
- **`card` has nothing to grade at first.** A launch is graded an hour after its pool opens, by a later `tick`. Run `tick` again after an hour and the first outcomes appear.
- **`serve` needs a built site.** Run `node site/build.mjs --api api` after a `tick`. Both commands say so if you skip a step.
- **With no key in `.env`**, every command that needs the network stops with one line saying so. `npm test`, `report`, `card` and the site build work with no key.

`node src/cli.mjs run` repeats a pass every two minutes. It only starts when `LONGTAIL_HOST=remote` is set, so it cannot be left running on a laptop by accident.

Every CoinGecko call is counted before it is sent. The client refuses to call past 420,000, which leaves room on a 500,000-call key.

## How the CoinGecko API is used

CoinGecko's on-chain endpoints are where every launch starts. The logger finds new pools there, reads who bought in the first minute, and comes back to the same pools at every later reading to see how they ended. All calls go to `pro-api.coingecko.com/api/v3` with an Analyst key, and every one is counted before it's sent ([`src/coingecko.mjs`](src/coingecko.mjs)).

| What it's for | Endpoint |
|---|---|
| New pools on PumpSwap, Meteora, Meteora DAMM v2, Raydium, Raydium CLMM and Orca, newest first, every two minutes | `/onchain/pools/megafilter` |
| The money in each pool: at the first look, at 1 hour, 6 hours, 1 day, 3 days and 7 days | `/onchain/networks/solana/pools/multi/{pools}` |
| Every trade in a pool's first minute, and every trade on a token's bonding curve before it graduated | `/onchain/networks/solana/pools/{pool}/trades/range` |
| Money added to or taken out of a pool, who did it and when. This is how a pull is told apart from a sell-off | `/onchain/networks/solana/pools/{pool}/liquidity_events` |
| A token's pools, which shows whether it came off a launchpad curve | `/onchain/networks/solana/tokens/{mint}/pools` |
| Name, picture and CoinGecko's score for the token. The report card grades that score against outcomes too | `/onchain/networks/solana/tokens/{mint}/info` |
| The biggest holders, from the 30-minute look on | `/onchain/networks/solana/tokens/{mint}/top_holders` |
| What the five biggest first-minute buyers have traded before, and what they made | `/onchain/wallets/{wallet}/pnl` |
| Price by the minute for a launch's first hour (its page), and by the hour up to day three (the judge) | `/onchain/networks/solana/pools/{pool}/ohlcv/{minute,hour}` |
| A name and a price for the tokens in a pasted wallet, 50 to a call | `/onchain/networks/solana/tokens/multi/{mints}` |
| The 250 biggest coins, once a day, so a token borrowing a big coin's name and ticker is caught | `/coins/markets` |
| The venue list, and the key's own call meter | `/onchain/networks/solana/dexes`, `/key` |

The flags, the grades and the judge's calls are Launch Replay's own and don't come from CoinGecko. The feed for agents carries only those calls, never CoinGecko's prices, pool figures or holder lists. Wherever the site shows CoinGecko data, it says "Powered by CoinGecko API" with a link.

## How Solana is used

A launch can be emptied within minutes, often before CoinGecko's figures for it change. So the checks that decide whether money can leave read the chain directly, through Solana's JSON-RPC ([`src/solana.mjs`](src/solana.mjs)):

- **Who can take the money out.** The pool's own account on PumpSwap names its maker and the supply of liquidity tokens. Then the maker's balance of those tokens is read. On Meteora DAMM v2 and Raydium CLMM, every position on the pool is read (`getProgramAccounts`). On Meteora that shows who holds the biggest positions, and on Raydium whether the pool's maker still does.
- **The token's rules.** The mint account says whether more can be minted, whether wallets can be frozen, and whether the token has transfer rules that can be turned on holders.
- **What early buyers hold now.** Token balances of the first-minute buyers and the curve's biggest buyers, read in batches of 100 (`getMultipleAccounts`).
- **Who paid for a wallet.** For a fresh wallet, the oldest transaction is read to see who paid for it (`getSignaturesForAddress`, `getTransaction`). Three early buyers paid for by one wallet means one group.
- **What kind of account a holder is.** A person's wallet, or an address only a program can move, such as a pool or a locker.
- **A pasted wallet.** What kind of account the address is, then its token accounts under both token programs (`getTokenAccountsByOwner`). That is the whole of the wallet page's Solana side: balances only.
- **The watch.** Every PumpSwap and Meteora DAMM v2 pool whose money a wallet can take out is read again on every two-minute pass, for six hours: the pool's own liquidity count and its money account. The first pass that finds half of both gone fixes when the money left, to within one pass. When CoinGecko's figure for an emptied pool hasn't moved, these reads set its grade right.

These are read-only calls to the public endpoint (or `SOLANA_RPC_URL`), at most about 33 every 10 seconds, and each one is logged with its timing. Launch Replay holds no wallet, signs nothing and sends no transactions.

## How it's hosted

The pages are plain files on Cloudflare Pages. The two live questions, a pasted token and a pasted wallet, need the store and the CoinGecko key, so they're answered by `src/serve.mjs` on the same small server that runs the collector. That server accepts no connections from outside. It keeps one tunnel open to Cloudflare, and a Worker with no public address is the only thing that can send a request down it ([`deploy/cloudflare/`](deploy/cloudflare/), [`deploy/box-serve.sh`](deploy/box-serve.sh), [`deploy/stack.yaml`](deploy/stack.yaml)).

The pages don't rebuild themselves. [`deploy/refresh.mjs`](deploy/refresh.mjs) does it in one command, run by hand on a separate machine because the collector's server is too small to build them. Each run downloads the newest backup of the store, has the judge read the launches that reached day three under its dollar caps, builds the site, checks the build and publishes it. A run that fails leaves the published pages as they were.

What a visitor can cost is bounded on the server, where the count is exact:

- 120 asks a minute from one visitor, and a daily share of reads for each visitor.
- 1,500 CoinGecko calls a day for everything visitors ask, counted apart from the collector's own.
- The live server and the tunnel are held to a small share of the processor and memory, so a flood can't slow the collecting.
- A pasted address is never written to a log or to the store, unless it's a token CoinGecko lists, which then gets a page like any other launch.

## Limits worth knowing

- It only sees pools CoinGecko lists on six venues, once they hold about $5k. Smaller launches aren't in the record.
- Who can take the money out can't be read on every venue. Where it can't, the check is "couldn't be read", never a pass.
- "Still trading" means over a tenth of the money is left, the price is above a fifth of the start, and there were at least five trades in the last hour. A launch that goes quiet can come back, and the report card says how often.
- The record starts on 3 December 2026. Nothing here has been tested across a different market.
- Claude's grades are unproven. They're published before the outcome so that they can be checked.

The full list is in [docs/how-it-works.md](docs/how-it-works.md#known-limits).

## Tests

`npm test` runs about 290 offline tests with made-up data and no network.

## Data

What the logger stores is not part of this repository. Run locally, it sits in `data/`. Our own collector keeps it on its server, with a private backup.

## Licence

MIT. See [`LICENSE`](LICENSE).
