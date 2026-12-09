# Submission answers (draft)

Short answers for the Superteam Earn form. The figures are from the export of 7 December 2026, 17:43 UTC. Refresh them from the report card before submitting.

## How did you use the CoinGecko API?

CoinGecko's on-chain API is where every launch starts. Every two minutes Launch Replay pulls new Solana pools from the megafilter endpoint across six venues. For each pool with real money in it, it reads the first minute of trades, the bonding-curve trades for pump.fun graduates, liquidity events, top holders, token info and what the biggest early buyers have traded before, and runs nine checks on that. Then it comes back to the same pools through pools/multi at 1 hour, 6 hours, 1 day, 3 days and 7 days to grade how each launch ended, dead ones included. The report card sets every check, and CoinGecko's own token score, against those grades. The price charts use CoinGecko's minute and hourly candles. So far 5,109 launches have been checked and followed under the current checks. Of the 4,717 pulls that started after a first look made within 10 minutes of the pool opening, the flag came first in 4,616, about 10 minutes ahead at the median.

## How did you use Solana?

A pool can be emptied before any market figure for it changes, so the checks about money leaving read Solana directly over JSON-RPC. Launch Replay reads the pool's own account to see who holds the liquidity on PumpSwap, Meteora DAMM v2 and Raydium CLMM. It reads the token's mint account for mint and freeze authority and transfer rules, and what the early buyers hold right now. For fresh buyer wallets it reads who paid for their first transaction, which ties buyers that are one group. A watch re-reads every pullable PumpSwap and Meteora pool on each two-minute pass for six hours, so the moment the money left is known to within one pass, and a grade is set right when CoinGecko's figure for an emptied pool hasn't moved. Paste a wallet address and its token accounts are read too: each token it holds is set against the record, so you see which were flagged at launch and how they ended. These calls only read. Launch Replay holds no wallet and signs nothing.
