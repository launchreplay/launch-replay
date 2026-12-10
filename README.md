# Launch Replay

Checks on new Solana tokens, minutes after their pool opens.

Launch Replay watches new Solana pools from about two minutes after they open. It sees the pools CoinGecko lists on six venues once they hold about $5k; in one 15-minute sample on 3 December 2026 that was 22 of the 58 new pools there, and the rest were smaller. Of those, every PumpSwap pool that came off a bonding curve, and every other pool with at least $10k of real money in it, gets nine checks. If a check fails, the launch is flagged. Every result is stored, and later compared with what actually happened to the pool, including the pools that died.

This repository is the logger, the checks, the outcome grader, the report card and the site built from what they store.

Status: early. Built from 1 December 2026 for the CoinGecko × Superteam "Long Tail" hackathon. Nothing here is financial advice.

## The nine checks

Each check ends as pass, fail, unread or not applicable. An unread check is never treated as a pass.

| Check | What we read | Fails when |
|---|---|---|
| Someone can pull the liquidity | The pool's own account on Solana. On PumpSwap it names the wallet that made the pool, and we read that wallet's share of the pool's liquidity tokens. On Meteora DAMM v2 there are no liquidity tokens, so we read every position on the pool and who holds the biggest ones. On Raydium's concentrated-liquidity pools we read every position too, and whether the wallet that made the pool still holds the biggest ones. Later looks also read who has taken liquidity out | One wallet holds half or more of the liquidity and is free to take it out. Or the pool's maker has already taken liquidity out, or half or more of it is already gone |
| One wallet bought up the bonding curve | Every trade on the token's bonding curve. What each wallet bought there, less what it sold there, is what it held when the token graduated | One wallet left the curve with 30% or more of the supply. It still fails if that wallet has sold since |
| The first buyers are one group | The wallet that paid for each wallet's first transaction, read on Solana for the creator, the six biggest early buyers and the three biggest holders at graduation | Three of them were paid for by one wallet, or two if one is the creator or the pool's maker. A payer with a long history of its own, such as an exchange, links nobody |
| It's a copy | Every pool we have seen, by the token's name, whatever it is priced in. Also CoinGecko's list of the 250 biggest coins, read once a day | A different token was launched under the same name in the day before. Or the token's name and ticker are both those of one of the 250 biggest coins, and CoinGecko doesn't list the token as that coin |
| Early buyers hold too much | Every wallet that bought in the pool's first minute, and in the first minute of the bonding curve if the token came off one. Then what those wallets hold on Solana right now | They hold more than 30% of the supply |
| The creator bought their own launch | The creator wallet, against the pool's first-minute buyers | The creator is one of them |
| Copy-paste buyers | The sizes of first-minute buys | Five or more wallets bought the same amount, to three significant figures, and those buys were 30% or more of the first minute's buying |
| More tokens can be minted, or wallets frozen | The token's own account on Solana | A mint or freeze authority is live, or the token has transfer rules that can be used against holders |
| Real money in the pool | The pool's SOL, USDC or USDT balance, in dollars | Under $10k for a wallet-made pool, under $1k for a pool that came off a curve, or priced in something else |

A launch is **flagged** if any check fails, **unknown** if nothing failed but something could not be read, and **passed** otherwise. A check that does not apply does not stand in the way of a pass.

A flag says what can happen, or what already has. It is not a forecast, and a pass does not mean a launch is safe: a pool nobody can pull can still be sold down to nothing. What each check has meant so far is on the report card.

Most new pools in this universe are made by a wallet that keeps the liquidity, so most launches are flagged by the first check. That is what the data says, and it matches how most of them end. What separates the rest is the job of the report card.

The numbers above are version `v0.11`, set by hand. They live in [`src/config.mjs`](src/config.mjs). A version is frozen once it has made calls on live data; changing a number means a new version, graded on its own.

## How a pool was born

How a pool can die depends on how it was made, so every look records it.

| Born | What it means | How we know |
|---|---|---|
| Made by a wallet | Somebody created the pool and put the money in themselves. They hold the liquidity tokens and can take the money back out | The PumpSwap pool account names its maker, and the maker is an ordinary wallet |
| Off a bonding curve | The token was sold on a launchpad's curve first, then moved to a pool by the launchpad's program. The liquidity tokens are burned, so the pool can't be pulled. It can still be dumped | The pool was made by a program and records a coin creator, or CoinGecko lists the curve as one of the token's pools |

A pool that came off a curve starts with whatever the launchpad put in. On pump.fun that is about 85 SOL, roughly $6k today. So a dollar floor would keep out exactly the pools that can't be pulled. They are all let in, and judged on who holds the token.

For a token that came off a curve, people bought before the pool existed. We read every trade on the curve from CoinGecko. That gives who held what at graduation: the biggest wallet, the ten biggest, the creator. Then we read what those wallets hold on Solana now. The curve's first-minute buyers also count as early buyers. If we know there was a curve and can't read all of it, the launch can't pass. "All of it" is checked: what we read has to add up to the 793.1M tokens a pump.fun curve sells.

We also keep our own record of who made each pool and who took liquidity out of each pool, so a new launch can be checked against what its maker did before. A maker who uses a fresh wallet for every pool has no history, so we also read who paid for the maker's first transaction, and check that wallet against the record. That read is slow, so it runs at the end of each pass and shows up from the 30-minute look.

## What happened next, and the report card

Every launch we looked at is read again 1 hour, 6 hours, 24 hours, 3 days and 7 days after its pool was created. Each reading says how the launch stands: emptied, pulled, dumped, quiet or still standing. When the money is gone, we record why: who took the liquidity out, how much, and how many minutes in. The rules are in [`OUTCOMES.md`](OUTCOMES.md). The thresholds were set before any launch was graded and haven't changed since.

The report card sets each check against those outcomes. Of the launches a check failed, how many were still standing an hour later? Of the ones it passed? It does the same for figures other tools print, such as CoinGecko's score and the size of the pool, so you can see which of them separate anything.

```
node src/cli.mjs card --horizon h1
```

Once a launch's first hour is over, its price for that hour is read once, minute by minute, and kept. That is for showing the launch on its page. No check and no grade uses it.

Every number on it is a count of launches, a share of such a count with a 95% interval, or the minutes to a first removal across those launches. Launches with no outcome yet are shown as waiting. Each version of the checks is graded on its own.

## The judge: one more read at day three

Most launches are gone within hours. A launch still standing at its day-three reading gets one more full look: holders, the first buyers' balances now, who can take the money out, and its price by the hour since it opened. A language model then reads that record and says how the launch is likely to stand at day seven: **Weak**, **Unclear** or **Holding up**, with up to three reasons.

```
node src/cli.mjs judge --dry              # what would be read, and a plain rule's call on each. Sends nothing.
node src/cli.mjs judge --cap-sonnet 5 --cap-haiku 1 --max 5    # read five launches; each model stays under its own cap
```

- **What the model is shown.** Numbers, true/false and fixed words from our own lists. No token name, no address and no free text from the chain: a token's name is written by whoever launched it, and it never reaches the model.
- **Three reads, one call.** Each launch is read three separate times. "Holding up" needs two of the three and no "Weak" among them. "Weak" needs two. Anything else is "Unclear".
- **Which model.** Claude Sonnet 5.5. If it fails on a launch, the whole card is done again by Claude Haiku 5.5, and Haiku takes over when Sonnet has no room left under its cap. A card's three reads are always one model's, and the card names it.
- **Nothing from later.** The record stops at the day-three look. No grade or price from after it is shown, and the day-seven grade never is.
- **One card per launch.** A card is written once and never replaced. It keeps the record it was made from. Once a launch's day-seven reading is due, no card is written for it, and a card dated after that mark is never shown or counted.
- **Graded like everything else.** At day seven the launch is graded by the same rules as every other reading, and the report card counts how each call turned out. Beside it sits a plain rule that looks only at the money in the pool. If the judge can't beat that, the report card will show it.
- **Spend.** Each model has its own cap in dollars (`--cap-sonnet`, `--cap-haiku`), and a model given no cap is never called. With no cap at all the command sends nothing. Every call is priced at its worst before it is sent and refused if it could take its model past its cap. That worst case is written down before the call goes out and replaced by the real cost when the answer comes back. A call that never answers stays counted at its worst. What was spent is kept beside the cards, so a cap holds across runs.

The judge needs `ANTHROPIC_API_KEY` in `.env`. Nothing else in the project uses it. Its cards are kept in `data/judge.db`, apart from the logger's store.

## A late read: paste any token

Most new pools never get a first look. About half are too small at the start, and anything that launched before the logger was running was never seen. So the site's paste box takes any Solana token or pool address (and a wallet: see the next section). If there's no page for it, the same nine checks are run on it right then, and the result gets a page of its own, marked as a late read.

```
node src/cli.mjs late <token or pool address>
node site/build.mjs --api api && node src/cli.mjs serve    # the built site, answering pasted addresses
```

One read takes about half a minute and about 10 CoinGecko calls, up to 25 when there is a long launchpad sale to read.

What a late read can still see:

- the pool's first minute of trades, which never change, and what those buyers hold today;
- who can take the money out today, and whether the money is still there;
- the token's own rules, its name against the biggest coins, and the first hour's price;
- what our record held about the pool's maker and the name two minutes after the pool opened. Nothing recorded since is used.

What it can't see is what anybody held two minutes in. And it's made knowing how things turned out. So a late read is kept apart from the looks: it is never graded, never on the board or the feed, and never counts on the report card.

**Which pool is read.** A pasted token is read in its first pool that is priced in SOL, USDC or USDT, because the checks are about the launch. CoinGecko lists a token's pools 20 at a time. When that list is full, older pools may be missing from it and the first one can't be told; then the pool holding the most money is read. A pasted pool address is read as that pool.

A late read can say less than a first look, never more. These rules take answers away, and none of them can turn a check into a pass:

- **Not the first pool.** When the pool being read isn't the token's first pool of any kind, or the first can't be told, the four checks about first buyers are unread. Whoever traded in that pool's first minute didn't buy the launch. That covers a token that launched against some other coin: its first buyers are in a pool we can't read. One exception: the PumpSwap pool pump.fun makes when a sale ends (the program's pool number 0 for the token) is its first pool, whatever the list shows.
- **Removals.** Weeks after a launch, people have added and taken out liquidity for ordinary reasons, and we read only the latest 50 events. Removals count against a pool only when that list is whole, and what was taken out, less what was added, is at least $1,000 and at least half of what the pool would hold with it put back. When removals are listed that a first look would have failed the launch on, and they don't count, the check is unread. It never passes on the strength of removals being left out.
- **Sold down or pulled.** A pool with no liquidity tokens and little money left is a pull at a first look: the money was there minutes ago. Weeks on, a pool that was simply sold down looks the same. Without removals that count, the check is unread. "No real money left in the pool" is still said, because that is true either way.
- **The name.** The name check is unread for a launch our record of names doesn't cover. At a first look it says "does not apply", which would let an old token through with no copy check at all. And the list of the 250 biggest coins is today's, so a token carrying a big coin's name is only flagged for it within a week of its launch.
- **Who paid for the wallets.** A payer with a long history is a service, and links nobody. A payer that is busy today may have been a fresh wallet at the launch, so on a late read it is left undecided, and the check is unread.

Limits: at most 150 late reads a day, 600 addresses looked up, and six reads an hour from one caller, one at a time. A token read in the last six hours is shown as it was read. Each wallet is counted as it stood two minutes after the pool opened, and it can only be traced back to who paid for it if it has made fewer than 100 transactions in all, so on an old token that check is usually unread. Who can take the money out is not read on Orca, on Raydium's ordinary pools or on Meteora's older pools, and on a PumpSwap pool with several liquidity providers we can't see who holds the most. So on the large, old tokens people are likeliest to paste, the check that matters most is often unread. Late reads stop when new looks stop, near the end of the call budget.

The server listens on 127.0.0.1 unless told otherwise. Behind a proxy, pass `--caller-header` with the header the proxy writes the visitor's address into, or every visitor shares one caller's allowance.

## A wallet: paste its address

The same box takes a wallet address. The server asks Solana what the address is (30 such questions an hour from one caller; past that, an address is read as a token). For a wallet, it reads every token the wallet holds and sets each one against the record:

- a token that had a look at launch shows what was said then, and how it ended;
- a token with a late read on file shows that read;
- any other token is listed as not checked. Tapping it runs the nine checks on it, one token at a time.

```
node src/cli.mjs wallet <wallet address>
```

Nothing is connected and nothing is signed. The address is pasted and only public balances are read. The wallet read writes the address to neither the store nor its log. An answer is kept in memory for 10 minutes, so asking twice reads nothing.

Wallets collect leftovers: tokens sent to them unasked, and tokens that went to nothing. So a token with no record is folded away when CoinGecko lists no pool for it, or when the holding is worth under $1. A price times a balance can be far more than anyone could sell for, so a holding is never counted as worth more than the token's pools hold of it. A token that was checked is always shown, even when it's worth nothing: that is the reason to look. NFTs, SOL and the dollar coins are counted and not listed.

A wallet costs three Solana reads and one CoinGecko call for every 50 tokens: three at most, before any retry. When a price can't be read, nothing is folded on it. Limits: 400 wallets a day, 20 an hour from one caller, and 300 tokens listed for one wallet.

## The wider fingerprint

A list of checks misses a lot. A launch can pass all of them while its biggest early buyers are bots that have each traded thousands of tokens. So every look also records who is behind the buying and the holding. These are facts on the card. They don't flag a launch yet, because we haven't graded them against outcomes.

| Recorded | Where it comes from |
|---|---|
| What the five biggest first-minute buyers have done before: how many tokens they've traded and what they've made | CoinGecko's wallet history, read at the launch and reused for a day |
| Which early buyers also bought in the first minute of earlier launches | Our own record, which starts when the logger starts |
| Buys that landed in the same block, which is about 0.4 seconds on Solana | Block numbers on CoinGecko's trades |
| How much of the first minute's buying came from wallets that sold straight back, and how much one buyer did | CoinGecko's trades |
| What kind of account each top holder is: somebody's wallet, or an address only a program can move (a pool, a locker, a vesting contract, a team multisig) | CoinGecko's top-holder list, then each address read on Solana |
| How much of the pool's liquidity is locked | CoinGecko's pool data |

A wallet's history is read once, at the launch. Nothing it does afterwards is added to what we recorded about it then.

## Known limits

- CoinGecko's list of a pool's first minute is often still filling up when we first read it, about two minutes in, and nothing in the answer says so. In a sample of 13 early looks, 6 had gained trades by the time we read them again. So what a first look says about first-minute buyers is provisional. The 30-minute look reads the minute again, uses the settled list, and records what the first look was missing. The report card grades the first-minute checks on the first looks that had the whole minute, as well as on all of them.
- "Early buyers" means buyers in the first minute of the pool and of the bonding curve. People who bought later on the curve, before the pool existed, are not in that group.
- Only PumpSwap graduates are let in under $10k. A graduate on another venue still needs $10k.
- We only know how many tokens a curve sells for pump.fun. A curve on another launchpad can fail the curve check and can't pass it.
- At most 1,500 launches get a first look in a day. Past that they are kept out and counted as kept out.
- Near the end of the call budget no new looks are taken, so that what is left can go on reading how earlier launches ended.
- We read at most 3,000 trades of a bonding curve. A busier curve is a partial read: it can fail the curve check and can't pass it.
- Holdings at graduation come from trades on the curve. Tokens a buyer passed to another wallet still count against the buyer.
- Wallet histories are not read for a PumpSwap pool its maker can pull.
- Who holds a pool's liquidity is read on PumpSwap, on Meteora DAMM v2 and on Raydium's concentrated-liquidity pools. On other venues that check is unread, so those launches can't pass yet.
- On a Raydium concentrated-liquidity pool nothing is locked inside the pool itself, so that check can fail or stay unread there, and can't pass. A share is a share of the money the positions hold at the pool's current price. The only holder we look for is the wallet that made the pool: the public Solana endpoint refuses the read that would name any other holder, so a position that wallet has passed on is "holder unknown".
- The big-coin part of the copy check needs the token's name and its ticker to both land on the same coin among CoinGecko's 250 biggest. A token that matches on only one of the two is missed on purpose: plenty of ordinary words are some coin's ticker. A token that shares both with a big coin by chance is flagged. If the list can't be read for a week, this part says nothing.
- A wallet the first look had no time to trace is traced at the 30-minute look, with its history counted as it stood at the first look. If it has made 100 or more transactions by then, it stays unread.
- On Meteora DAMM v2 a launch passes that check only when more than half of the pool's liquidity is locked for good and the pool still holds $10k of real money. It fails when one wallet holds positions that are free to take out half or more, or when the pool has nothing left. Anything in between is unread: liquidity spread over several holders, locked on a timer, held by a program we don't name yet, or in a position whose holder we couldn't see. We look up who holds the three biggest positions that aren't locked for good, and add up positions held by the same wallet. Liquidity split across two or more wallets isn't caught, and neither are a wallet's smaller positions past those three.
- A Meteora DAMM v2 pool names a creator, and that address owns the first position. A removal by that address counts as the maker taking liquidity out, as on PumpSwap. Whoever paid to open the pool chose that address; it didn't have to sign.
- How a Meteora pool was made (by a wallet, or moved over from a launchpad) is not read yet, and neither is its maker's record.
- CoinGecko lists liquidity being added or removed for PumpSwap and Meteora DAMM v2 pools only.
- Only a throwaway wallet, one with fewer than 25 transactions, can be traced back to who paid for it. Most big early buyers are trading bots with long histories, and those are not traced.
- The name check only knows the pools we have seen, from 3 December 2026 on: pools on the venues we watch that reached $5k. A pass means "not in our record", not "original". Until the record goes back a full day before a launch, the check says "does not apply" instead of passing. If there is a hole of more than 50 minutes in our watching that day, or a pass that ran out of pages while catching up, it is unread. CoinGecko's list of new pools reaches back about an hour, so a shorter stop loses little, though a pool made and pulled inside one could still slip past.
- When every wallet we ask about has 25 or more transactions, nobody's payer is known. The group check then says "does not apply". It does not pass.
- The public Solana endpoint is slow for long transaction lists, so tracing has a time allowance per look. Wallets left over are unread.
- A wallet that moves its tokens to a fresh wallet shows as no longer holding.
- We read the 200 biggest first-minute buyers. With more buyers than that, the share we report can only be too low, so a pass also needs those wallets to cover 80% of first-minute buying.
- CoinGecko's holder list and creator field are often empty for a token a few minutes old. That is why balances and authorities are read from Solana directly.
- For the same reason the holder list is not read at the first look, only at the 30-minute look.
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

## Data

What the logger stores is not part of this repository. Run locally, it sits in `data/`. Our own collector keeps it on its server, with a private backup.

## Licence

MIT. See [`LICENSE`](LICENSE).
