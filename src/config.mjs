// Every threshold the logger and the screener use lives here, under a version.
// A version is frozen once it has made calls on live data: change a number, bump the version.

// v0.1 (2026-12-03, two live pools only): early buyers' share from trade arithmetic. Dropped: it gave 224% on a real pool.
// v0.2 (2026-12-03, four live pools only): early buyers' share from their real balances on Solana.
// v0.3: after review. An empty or partial first-minute read, or a malformed balance answer, is unread and never a pass.
// v0.4: the five checks are unchanged. Each look now also records a wider fingerprint: what the biggest
//       early buyers have done before, who has bought into earlier launches we logged, buys that share a block,
//       and what kind of account each top holder is. These are recorded facts. They do not flag a launch.
export const VERSION = { screener: 'v0.4', packet: 4 };

export const CONFIG = {
  network: 'solana',

  // The floor: a pool is only checked if it holds at least this much real money (quote side).
  floorUsd: 10_000,

  // "Real money" means one of these on the quote side. Anything else is not counted.
  knownQuotes: {
    So11111111111111111111111111111111111111112: 'SOL',
    EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: 'USDC',
    Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: 'USDT',
  },

  discovery: {
    everyMs: 120_000,
    maxPages: 5, // megafilter pages per tick; hitting the cap is logged as a coverage gap
    poolMaxAgeHours: 1,
    // CoinGecko's reserve figure counts both sides of the pool, so it is only a coarse pre-filter.
    reserveUsdMin: 10_000,
    // The venues where a pool is an ordinary AMM pool (ids read from CoinGecko's venue list, 2026-12-03).
    dexes: ['pumpswap', 'meteora-damm-v2', 'meteora', 'raydium', 'raydium-clmm', 'orca'],
    // Bonding-curve launchpads are outside the universe; this catches them if the allow-list is ever emptied.
    excludeDexes: ['pump-fun', 'meteora-dbc', 'raydium-launchlab', 'letsbonk-fun', 'boop-fun', 'moonit', 'moonshot'],
    minAgeSec: 90, // wait until the first minute of trading is complete
  },

  snapshot: {
    firstWindowSec: 60,
    tradePagesFirst: 3,
    perPage: 300,
    cohortMax: 200, // early buyers whose real balances are read, biggest first (100 per Solana read)
    retryT0Min: 10, // a first look that failed is retried for this long, then counted as missed
    holders: 'max',
    laterStages: [{ stage: 't30', afterMin: 30 }],
    maxPerDay: 1500,
  },

  screener: {
    earlyBuyersMaxShare: 0.30,
    minCohortCoverage: 0.8, // a pass needs the checked wallets to cover this much of first-minute buying
    lotMinWallets: 5,
    lotMinVolumeShare: 0.30,
    creatorUnknownBlocks: false,
  },

  // The wider fingerprint. Nothing here changes a result; the two thresholds only name things on the card.
  fingerprint: {
    profileTop: 5, // biggest first-minute buyers whose trading history is read from CoinGecko
    profileMaxAgeHours: 24, // a wallet's history is reused for this long before it is read again
    // CoinGecko calls a day spent on wallet histories; past it they are marked unread. The looks themselves cost
    // about 8,600 calls a day, so 20 days of both stays near 260k, under the hard stop.
    profilesPerDay: 4500,
    profilePerPage: 10,
    recordBuyers: 100, // first-minute buyers kept per pool for the repeat-buyer record, biggest first
    holderKindsMax: 40,
    veteranTokens: 500, // "has traded at least this many tokens"
    bigWinnerUsd: 100_000, // "has realized at least this much profit"
  },

  budget: {
    coingeckoHardStop: 350_000, // of the 500k on the key; the client refuses to call past this
    coingeckoWarn: 250_000,
    minIntervalMs: 260, // about 230 calls a minute, under half the plan's limit
    maxRetries: 2,
    timeoutMs: 15_000,
  },
};
