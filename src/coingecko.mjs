// CoinGecko API client. Every call is counted before it is sent and logged after it returns.
// The key travels only in the request header. It is never written to the log, the store or an error.

export class BudgetError extends Error {
  constructor(n, stop) { super(`CoinGecko call budget reached: ${n} of ${stop}. No call was sent.`); this.name = 'BudgetError'; }
}
// No key at all: the one mistake a first run makes. Said in a line, not thrown as a stack trace (see cli.mjs).
export class KeyError extends Error {
  constructor() { super('COINGECKO_API_KEY is not set'); this.name = 'KeyError'; }
}

const BASE = 'https://pro-api.coingecko.com/api/v3';
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

// dayCap: { name, max }, optional. Calls made through this client in one UTC day, retries included, counted in the
// store under that name. Past it the client refuses to call, as it does past the hard stop. The live server is
// given one, so what visitors ask for can never eat into what the collector needs.
export function createCoinGecko({ apiKey, db, budget, fetchImpl = globalThis.fetch, sleep = pause, now = Date.now, onWarn = () => {}, dayCap = null }) {
  if (!apiKey) throw new KeyError();
  let lastAt = 0;
  let warned = false;
  let failStreak = 0, outageUntil = 0;

  // Returns { ok, status, body }. A 404 is a recorded answer, not an exception. Network failures return status 0.
  async function get(endpoint, path, params = {}) {
    const url = new URL(BASE + path);
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));

    // CoinGecko has been failing call after call: stand off for a while. Not counted, not sent, and never an answer.
    if (now() < outageUntil) return { ok: false, status: 0, body: null, skipped: 'outage' };

    for (let attempt = 0; ; attempt++) {
      if (dayCap) {
        const day = db.bumpDay(dayCap.name, new Date(now()).toISOString().slice(0, 10), dayCap.max);
        if (!day.allowed) throw new BudgetError(day.n, dayCap.max);
      }
      const gate = db.bumpCalls('coingecko', budget.coingeckoHardStop);
      if (!gate.allowed) throw new BudgetError(gate.n, budget.coingeckoHardStop);
      if (!warned && gate.n >= budget.coingeckoWarn) { warned = true; onWarn(`CoinGecko calls at ${gate.n}, warning line is ${budget.coingeckoWarn}`); }

      const wait = lastAt + budget.minIntervalMs - now();
      if (wait > 0) await sleep(wait);
      lastAt = now();

      const t0 = now();
      let status = 0, body = null, note = null, retryAfter = 0;
      try {
        const res = await fetchImpl(url, {
          headers: { accept: 'application/json', 'x-cg-pro-api-key': apiKey },
          signal: AbortSignal.timeout(budget.timeoutMs),
        });
        status = res.status;
        retryAfter = Number(res.headers?.get?.('retry-after')) || 0;
        const text = await res.text();
        try { body = text ? JSON.parse(text) : null; } catch { note = 'non-json body'; }
      } catch (e) {
        note = e?.name === 'TimeoutError' ? 'timeout' : 'network error';
      }
      db.logCall({ at: new Date(t0).toISOString(), vendor: 'coingecko', endpoint, status, ms: now() - t0, note });

      if (status >= 200 && status < 300 && body !== null) { failStreak = 0; return { ok: true, status, body }; }
      const retryable = status === 429 || status >= 500 || status === 0;
      if (retryable && attempt < budget.maxRetries) {
        await sleep(status === 429 ? Math.min(60_000, Math.max(retryAfter * 1000, 5000 * (attempt + 1))) : 1500 * (attempt + 1));
        continue;
      }
      if (retryable && ++failStreak >= (budget.outageAfter ?? Infinity)) { outageUntil = now() + (budget.outageMs ?? 0); failStreak = 0; onWarn(`CoinGecko failed ${budget.outageAfter} calls in a row; standing off for ${Math.round((budget.outageMs ?? 0) / 1000)}s`); }
      else if (status >= 400 && status < 500) failStreak = 0; // a definite answer from CoinGecko: it is up
      return { ok: false, status, body };
    }
  }

  const net = (network) => `/onchain/networks/${network}`;

  return {
    get,
    calls: () => db.callCount('coingecko'),
    usage: () => get('key', '/key'),
    // The biggest coins by market value, biggest first: one call for up to 250 of them.
    topCoins: (n = 250) => get('coins_markets', '/coins/markets', { vs_currency: 'usd', order: 'market_cap_desc', per_page: n, page: 1 }),
    dexes: (network, page = 1) => get('dexes', `${net(network)}/dexes`, { page }),
    megafilter: (params) => get('megafilter', '/onchain/pools/megafilter', params),
    poolsMulti: (network, addresses) => get('pools_multi', `${net(network)}/pools/multi/${addresses.join(',')}`, { include_composition: true, include_volume_breakdown: true }),
    // Name, price and reserve for up to 50 tokens in one call. A token CoinGecko doesn't know is left out of the answer.
    tokensMulti: (network, mints) => get('tokens_multi', `${net(network)}/tokens/multi/${mints.join(',')}`),
    tokenInfo: (network, mint) => get('token_info', `${net(network)}/tokens/${mint}/info`),
    topHolders: (network, mint, holders = 'max') => get('top_holders', `${net(network)}/tokens/${mint}/top_holders`, { holders }),
    // Every pool a token trades in. A launchpad's bonding curve is listed as a pool of its own.
    tokenPools: (network, mint) => get('token_pools', `${net(network)}/tokens/${mint}/pools`, { include_gt_community_data: true }),
    // A wallet's trading history across every token it has touched on these networks.
    walletPnl: (address, networks, perPage = 10) => get('wallet_pnl', `/onchain/wallets/${address}/pnl`, { networks, per_page: perPage }),
    liquidityEvents: (network, pool, params = {}) => get('liquidity_events', `${net(network)}/pools/${pool}/liquidity_events`, params),
    // Price candles for one pool. timeframe is 'minute', 'hour' or 'day'; the answer is newest first.
    ohlcv: (network, pool, timeframe, params = {}) => get('ohlcv', `${net(network)}/pools/${pool}/ohlcv/${timeframe}`, params),

    // All trades in [fromSec, toSec], newest or oldest first as the API returns them, up to maxPages pages.
    async tradesRange(network, pool, fromSec, toSec, { perPage = 300, maxPages = 3, endpoint = 'trades_range' } = {}) {
      const rows = [];
      let cursor, pages = 0;
      for (;;) {
        const r = await get(endpoint, `${net(network)}/pools/${pool}/trades/range`, { from: fromSec, to: toSec, per_page: perPage, cursor });
        if (!r.ok) return { rows, pages, truncated: true, error: r.status || 'network' }; // status 0 is a failure, never "no error"
        pages++;
        if (!Array.isArray(r.body.data)) return { rows, pages, truncated: true, error: 'malformed' };
        for (const d of r.body.data) if (d?.attributes) rows.push(d.attributes);
        cursor = r.body.meta?.next_cursor ?? null;
        if (!cursor) return { rows, pages, truncated: false, error: null };
        if (pages >= maxPages) return { rows, pages, truncated: true, error: null };
      }
    },
  };
}
