// Every threshold the logger and the screener use lives here, under a version.
// A version is frozen once it has made calls on live data: change a number, bump the version.

// v0.1 (2026-12-03, two live pools only): early buyers' share from trade arithmetic. Dropped: it gave 224% on a real pool.
// v0.2 (2026-12-03, four live pools only): early buyers' share from their real balances on Solana.
// v0.3: after review. An empty or partial first-minute read, or a malformed balance answer, is unread and never a pass.
// v0.4: the five checks are unchanged. Each look now also records a wider fingerprint: what the biggest
//       early buyers have done before, who has bought into earlier launches we logged, buys that share a block,
//       and what kind of account each top holder is. These are recorded facts. They do not flag a launch.
// v0.5: a sixth check, "can someone pull the liquidity", read from the pool's own account on Solana (PumpSwap only so far).
//       Early buyers now include the first minute of the bonding curve when the token came off one, and a pass is
//       withheld when a curve stage existed but could not be read. The creator falls back to the pool's own record.
//       Each look also records how the pool was born, the curve stage, and who added or removed liquidity.
// v0.6: every pool that came off a bonding curve is now in, whatever its size; the $10k floor is for wallet-made pools.
//       A seventh check reads who held what at graduation, from every trade on the curve: one wallet leaving the
//       curve with 30% or more of the supply fails. Wallet histories are no longer read for pools already flagged
//       as pullable at the first look.
// v0.7: liquidity taken out is now measured in the pool's own money (SOL, USDC or USDT). CoinGecko's dollar figure
//       for a removal counts both sides of the pool, which made a removal look about twice its size.
// v0.8: two more checks. "A copy": the same name was launched in the day before, in our own record.
//       "The first buyers are one group": the wallet that paid for each wallet's first transaction is traced on Solana,
//       for the pool's maker, the creator and the biggest early buyers. Also recorded: whether the maker's funder made
//       or pulled an earlier pool, and how much of the first minute's trading was wallets buying and selling straight back.
// v0.9: after a read of the whole system. Three checks could pass on missing data and no longer can: early buyers
//       (a first minute with no buys, before the curve was read), the curve stage (when the token's list of pools was
//       not read), and mint/freeze (when only CoinGecko answered, so the token's own transfer rules were never seen).
//       A wallet that paid for several of the traced wallets makes them one group even when it is one of them.
//       The 30-minute look reads the pool's first minute again: CoinGecko's list of it is often still filling up at the first look.
// v0.10: "can someone pull the liquidity" is now read on Meteora DAMM v2 as well. Those pools have positions in place of a
//       liquidity token, so the pool's own account and every position on it are read from Solana. Fails when one wallet
//       can take out half or more, or the pool has nothing left; passes only when more than half is locked for good and
//       the money is still there. A removal by the address the pool names as its creator counts as the maker pulling.
// v0.11: "can someone pull the liquidity" is now read on Raydium's concentrated-liquidity pools too: the pool's own
//       account, every position on it, and whether the wallet that made the pool still holds the biggest ones. A share
//       is a share of the money in the positions at the pool's price. A pool a wallet made there, with no launchpad
//       in the token's list of pools, has no bonding-curve stage.
//       "A copy" also fails a token whose name and ticker are both those of one of the 250 biggest coins on CoinGecko
//       when CoinGecko does not list the token as that coin.
//       Tracing who paid for the first buyers' wallets gets more time, reads version-1 transactions, and is finished
//       at the 30-minute look for any wallet the first look did not get to, counted as the wallet stood at the first look.
export const VERSION = { screener: 'v0.11', packet: 11 };

export const CONFIG = {
  network: 'solana',

  // The floor: a pool a wallet made is only checked if it holds at least this much real money (quote side).
  floorUsd: 10_000,
  // A pool that came off a bonding curve starts with whatever the launchpad put in (about 85 SOL on pump.fun),
  // so it is judged on who holds the token, with only a small floor to leave out pools that are already empty.
  graduateFloorUsd: 1_000,

  // "Real money" means one of these on the quote side. Anything else is not counted.
  knownQuotes: {
    So11111111111111111111111111111111111111112: 'SOL',
    EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: 'USDC',
    Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: 'USDT',
  },

  discovery: {
    everyMs: 120_000,
    // Megafilter pages per tick. An ordinary pass stops at page two. After a stop, the pass has to read back through
    // everything it missed, up to an hour of new pools; a pass that still hits the limit may have missed some.
    maxPages: 15,
    poolMaxAgeHours: 1,
    // CoinGecko's reserve figure counts both sides of the pool, so it is only a coarse pre-filter.
    reserveUsdMin: 5_000, // low enough to see a graduate, whose two sides add up to about $10k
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
    holdersAtFirstLook: false, // CoinGecko's holder list is empty two minutes in; it is read from the later look on
    laterStages: [{ stage: 't30', afterMin: 30 }],
    maxPerDay: 1500,
  },

  // The bonding-curve stage of a token that graduated from a launchpad.
  // maxWindowSec: CoinGecko takes at most 30 days of trades per request; a curve can run longer than that.
  curve: {
    firstWindowSec: 60, tradePages: 2, fullPages: 10, holdersKept: 300, holdersChecked: 100, maxWindowSec: 29 * 86_400,
    pagesPerDay: 4000, // CoinGecko calls a day spent on whole-curve reads; past it the curve is marked unread
    // How many tokens a launchpad's curve sells before the token graduates. A whole-curve read only counts as whole
    // when what we read adds up to this. pump.fun: 793.1M, matched on live graduates on 2026-12-03 to within 0.2%.
    // A venue with no figure here can be read and can fail the curve check, but cannot pass it.
    soldByVenue: { 'pump-fun': 793_100_000 },
    soldTolerance: 0.03,
  },

  // Who put the money in and who took it out. CoinGecko lists these events for two Solana venues only.
  liquidity: { eventDexes: ['pumpswap', 'meteora-damm-v2'], eventsPerPage: 50 },
  // Meteora DAMM v2: positions kept per look, and how many of the biggest have their holder looked up.
  dammV2: { positionsKept: 20, holdersFor: 3 },
  // Raydium concentrated liquidity: the same two numbers.
  clmm: { positionsKept: 20, holdersFor: 3 },
  // A token that carries a big coin's name. The list of the biggest coins is one CoinGecko call, read again once a
  // day. A list older than maxAgeDays is not used. A name or ticker shorter than minLength is never matched.
  listedNames: { since: 'v0.11', top: 250, refreshHours: 24, retryMin: 60, maxAgeDays: 7, minLength: 3 },
  quoteDecimals: { SOL: 9, USDC: 6, USDT: 6 },
  // The judge (judge.mjs): a language model that reads a launch's day-three look and says how it is likely to stand
  // at day seven. Three reads make a card. The models are tried in this order; the last is the cheapest, and takes
  // over when a model fails or has no room left under its own spend cap. Prices are dollars per million tokens, in
  // and out, from Anthropic's price list on 2026-12-07. Each model has a cap of its own, given when the judge is run
  // (--cap-<name>); a model given no cap is not used. A run stops after `stopAfterFailed` launches in a row that no
  // model could write a card for: each of them was paid for, and the next is unlikely to go better.
  judge: { version: 'j2', reading: 'd3', runs: 3, maxTokens: 6000, effort: 'medium', apiVersion: '2026-10-21', stopAfterFailed: 3,
    models: [{ id: 'claude-sonnet-5-5', name: 'sonnet', in: 2, out: 10 }, { id: 'claude-haiku-5-5', name: 'haiku', in: 0.1, out: 0.5 }] },
  // The day-three look. A launch still standing at its day-three reading is read again in full, with its price hour by
  // hour since it opened. This is what the judge reads (the judge itself is not called here). It has to be taken on
  // the day: holders, balances and the pool as they stood then cannot be read back later.
  //   withinHours: how long after the reading a look may still be taken. tries: looks attempted for one launch.
  deep: { horizon: 'd3', stage: 'd3', perTick: 3, withinHours: 12, tries: 3, hourlyLimit: 100 },
  // The watch. A pool whose liquidity a wallet can take out is read on Solana on every pass (watch.mjs): its own count
  // of liquidity and the money on its money side, against what the first look found. One Solana read for fifty pools,
  // and no CoinGecko call. It stops when half or more of both has gone, or when the pool is this many minutes old.
  watch: { dexes: ['pumpswap', 'meteora-damm-v2'], minutes: 360, goneShare: 0.5, giveUpAfter: 5 },
  // The first hour's price, minute by minute, for a launch's page: one CoinGecko call per launch once the hour is over.
  // Launches older than maxAgeHours are not gone back for. A pass stops after a few failed calls and tries again later.
  // A pass stops at the first failed read and after maxRunMs. A pool whose read fails on giveUpAfter passes is recorded
  // as failed. The listed statuses are CoinGecko's answer about one pool and are recorded at once.
  // settleSec: the newest minutes of a candle record may not be listed yet when it is read. A record is taken to
  // be whole only up to this long before it was read.
  candles: { series: 'm1', afterMin: 62, settleSec: 180, maxAgeHours: 48, perTick: 40, limit: 90, maxRunMs: 20_000, giveUpAfter: 3, refusals: [400, 404, 422] },

  // Who paid for a wallet's first transaction. Two Solana reads per wallet, kept for good: a wallet's first transaction never changes.
  funding: {
    buyers: 6, // biggest early buyers traced, on launches not already flagged as pullable
    holders: 3, // biggest holders at graduation traced as well
    // Listing a wallet's last 25 transactions takes a tenth of a second on the public endpoint; listing 1,000 can take ten.
    // So an early buyer or holder is only traced when it is a throwaway wallet: fewer than this many transactions ever.
    buyerHistory: 25,
    // Solana time one look may spend on tracing; wallets left over are unread. Eleven wallets at two spaced reads each
    // need about seven seconds before any waiting on the node, and 8 seconds left three in ten of them unread.
    lookBudgetMs: 14_000,
    // The 30-minute look finishes any wallet the first look did not get to. It lists this many transactions, because
    // the wallet may have kept trading since, and counts only those from before the first look.
    lateHistory: 100,
    makersPerTick: 2, // pool makers traced with the slower read at the end of each pass
    // The pool's maker is worth the slower read, and gets it at the 30-minute look, where a slow answer delays nothing.
    // With this many transactions or more it is not traced back to its start. A payer with this many is a service
    // (an exchange, a bot router) and links nobody; a payer is only sized when it paid for two or more of the wallets.
    longHistory: 1000,
  },

  // What became of each launch. The rules are in OUTCOMES.md; a change there is a new version here.
  outcomes: {
    version: 'o1',
    // Read this long after the pool was created.
    horizons: [{ id: 'h1', min: 60 }, { id: 'h6', min: 360 }, { id: 'h24', min: 1440 }, { id: 'd3', min: 4320 }, { id: 'd7', min: 10_080 }],
    emptiedRatio: 0.10, // the pool holds a tenth or less of the money it held at our first look
    pulledShare: 0.5, // half or more of the money that was there was taken out as liquidity
    dumpedPriceRatio: 0.20, // the price is a fifth or less of the price at our first look
    quietTrades: 5, // fewer trades than this in the last hour
    eventsBelowRatio: 0.5, // liquidity events are read once the money has at least halved
    eventPages: 3, // pages of liquidity events read for one pool (50 events a page)
    graceMin: 30, graceShare: 0.25, // a reading not made within this long of its time is recorded as missed
    perTick: 200,
    maxFirstLookAgeSec: 600, // a first look later than this is left out of the report card: it was not made at the launch
  },

  screener: {
    lpHeldMaxShare: 0.5, // one wallet holding this much of the pool's liquidity tokens can pull the pool
    curveWalletMaxShare: 0.30, // one wallet leaving the bonding curve with this much of the supply
    copyWindowHours: 24, // the same name launched within this long before is a copy
    // A hole this long in our watching, inside that window, and a clean answer is not a pass. CoinGecko's list of new
    // pools reaches back an hour, so a shorter stop loses little; a pool pulled within minutes can still slip through one.
    copyMaxGapMin: 50,
    linkedGroupMin: 3, // this many of the traced wallets paid for by one wallet is a group (two, if one of them is the creator or the maker)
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
    // roughly 8,000 to 10,000 calls a day and whole-curve reads up to 4,000 more, so 20 days is typically about 330k.
    // A bad stretch could reach the hard stop a few days early; the stop holds and logging pauses.
    profilesPerDay: 4500,
    profilePerPage: 10,
    recordBuyers: 100, // first-minute buyers kept per pool for the repeat-buyer record, biggest first
    holderKindsMax: 40,
    veteranTokens: 500, // "has traded at least this many tokens"
    bigWinnerUsd: 100_000, // "has realized at least this much profit"
  },

  // A late read: the same nine checks, made when someone asks about a token that never had a first look (late.mjs).
  // It is never stored as a look, never graded, and never changes a version of the checks.
  // One costs about 10 CoinGecko calls, and up to 25 with a long launchpad sale, so the day's counts and the page
  // limits keep it out of the watching's way.
  late: {
    perDay: 60, // late reads made in one UTC day, whoever asked
    asksPerDay: 300, // addresses looked up in a day, most of which lead to no read (two or three calls each)
    perCallerPerHour: 6, perCallerPerDay: 10, queueMax: 4, // one caller's share, and how many may wait in line
    // Asks over the wire in a minute, wallets and checks on a read under way included: one caller's, and everybody's.
    // A page asks again every 2.5 seconds while a read runs, so one open page is 24 a minute.
    asksPerCallerPerMin: 120, asksPerMin: 600, callersKept: 5000,
    // What the live server sends in answer to asks in a day, in bytes: in all, and to one caller. Past either the
    // ask is turned away until midnight UTC. It bounds what leaves the box, which is the one charge on it that
    // grows with use. One caller's share is a thirtieth of the day's, so no one caller can use the day up.
    bytesPerDay: 1_500_000_000, bytesPerCallerPerDay: 50_000_000,
    refreshHours: 6, // a token read this recently is shown as it was read, not read again
    minAgeSec: 180, // younger than this, the first minute is not settled yet
    curvePages: 4, // pages of a launchpad sale read (the watching reads up to 10)
    curvePagesPerDay: 600, // counted apart from the watching's own allowance for launchpad sales
    traceBudgetMs: 8_000, // Solana time spent on who paid for the first buyers' wallets
    looksKept: 8, // earlier late reads of the same pool shown with the newest
    noneKeepMin: 10, // "nothing at that address" is remembered this long, so it is not asked again and again
    // Asking Solana what a pasted address is (a wallet, or something to read) costs one read and no late read. It
    // has an allowance of its own; past any of these the address is read as a token, as if nobody had asked.
    sortsPerCallerPerHour: 30, sortsPerDay: 5000, sortMax: 4,
    answersKept: 2000, // answers held in memory at once; the oldest go first
  },
  // A pasted wallet: its tokens are read from Solana and set against the record. No check is run here.
  wallet: {
    perDay: 200, // wallets read in one UTC day, whoever asked
    kindsPerDay: 6000, // "what is at this address?" reads in a day (one small Solana read each), wallet or not
    maxAnswerBytes: 1_500_000, // a wallet's list of token accounts bigger than this is not read (about 2,500 tokens)
    perCallerPerHour: 20, perCallerPerDay: 40, queueMax: 4, // one caller's share, and how many may wait in line
    keepMin: 10, keepMax: 500, // an answer is reused this long; at most this many are held in memory
    perCall: 50, // tokens priced in one CoinGecko call (the Analyst plan's limit)
    maxPriced: 150, // so a wallet costs at most three CoinGecko calls
    maxListed: 300, // tokens sent to the page; a wallet holding more is told how many were left out
    foldUnderUsd: 1, // an unchecked token worth less than this is folded away
  },

  budget: {
    coingeckoHardStop: 420_000, // of the 500k on the key; the client refuses to call past this
    coingeckoWarn: 320_000,
    looksStop: 390_000, // past this, no new looks are taken; what is left is kept for reading how earlier launches ended
    // CoinGecko calls the live server may make in one UTC day, for everything visitors ask. It is deliberately
    // under what the day's reads could add up to at their worst: when visitors and the collector want the same
    // calls, the collector gets them.
    visitorCallsPerDay: 1500,
    outageAfter: 4, outageMs: 90_000, // this many calls failing in a row: stop calling for this long, so an outage cannot eat the budget or a whole pass
    meterEveryTicks: 30, // how often our own count is checked against CoinGecko's meter
    minIntervalMs: 260, // about 230 calls a minute, under half the plan's limit
    rpcMinIntervalMs: 300, // public Solana endpoint: at most about 33 reads per 10 seconds from us
    maxRetries: 2,
    timeoutMs: 15_000,
  },
};
