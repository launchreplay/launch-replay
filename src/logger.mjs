// The logger: find new pools, drop the ones with too little real money, take a snapshot of the rest,
// run the checks, and store everything. One pass is a "tick".
import { BudgetError } from './coingecko.mjs';
import { deriveFacts, earlyBuyers, curveWallets, curveSum, borrowedName } from './features.mjs';
import { moneySide } from './outcomes.mjs';
import { screen, reasonText } from './screener.mjs';

const stripNet = (id, network) => (typeof id === 'string' && id.startsWith(network + '_') ? id.slice(network.length + 1) : id ?? null);
const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const chunk = (arr, n) => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));
const sec = (ms) => Math.floor(ms / 1000);
const list = (v) => (Array.isArray(v) ? v.filter(Boolean) : []); // a malformed answer becomes an empty list, never a crash
const byAddress = (body) => new Map(list(body?.data).map((d) => [d.attributes?.address, d.attributes ?? null]));

export function compactTrade(a) {
  return { t: a.block_timestamp, w: a.tx_from_address, kind: a.kind, from: a.from_token_address, to: a.to_token_address,
    fa: a.from_token_amount, ta: a.to_token_amount, usd: a.volume_in_usd, tx: a.tx_hash, b: num(a.block_number) };
}

// One wallet's trading history, cut down to what the fingerprint uses.
export function compactProfile(w, at, body, knownQuotes) {
  const a = body?.data?.attributes;
  if (!a || typeof a !== 'object') return null;
  const stats = list(a.token_stats);
  // CoinGecko lists SOL and stablecoins as traded tokens. Their profit is kept apart so it can be taken out.
  const quoteRows = stats.filter((s) => knownQuotes[s.address]);
  return {
    w, at, realized_usd: num(a.total_realized_pnl_usd), unrealized_usd: num(a.total_unrealized_pnl_usd), tokens: num(a.total_tokens),
    quote_realized_usd: quoteRows.length ? quoteRows.reduce((s, r) => s + (num(r.realized_pnl_usd) ?? 0), 0) : null,
    top: stats.slice(0, 5).map((s) => ({ address: s.address ?? null, symbol: s.symbol ?? null, realized_usd: num(s.realized_pnl_usd),
      buys: s.total_buy_count ?? null, sells: s.total_sell_count ?? null, buy_usd: num(s.total_buy_usd), sell_usd: num(s.total_sell_usd) })),
  };
}

export function poolRefFromMegafilter(row, network) {
  const a = row?.attributes ?? {};
  return {
    pool: a.address,
    name: a.name ?? null,
    created_at: a.pool_created_at ?? null,
    reserve_usd: num(a.reserve_in_usd),
    mint: stripNet(row.relationships?.base_token?.data?.id, network),
    quote_mint: stripNet(row.relationships?.quote_token?.data?.id, network),
    dex: row.relationships?.dex?.data?.id ?? null,
  };
}

export function realMoneyUsd(attrs) {
  const bal = num(attrs?.quote_token_balance), px = num(attrs?.quote_token_price_usd);
  return bal !== null && px !== null ? bal * px : num(attrs?.quote_token_liquidity_usd);
}

export function createLogger({ cg, sol, db, cfg, version, now = Date.now, log = () => {}, grader = null, candler = null, watcher = null }) {
  const network = cfg.network;
  const iso = () => new Date(now()).toISOString();
  const makerFails = new Map(); // pools whose own account would not read, and how many times
  const traceFails = new Map(); // pool makers whose first transaction would not read, and how many times

  // A read that fails becomes { ok: false }, never an exception: one bad read must not cost the rest of the look.
  const guarded = async (fn) => {
    try { return await fn(); }
    catch (e) { if (e instanceof BudgetError) throw e; return { ok: false, error: e?.message ?? 'failed' }; }
  };

  // 1. Find pools we have not seen. Newest first, page until a whole page is already known.
  let cappedNow = false; // did this pass's read of the new-pools list hit its page limit

  async function discover() {
    const d = cfg.discovery;
    const fresh = [];
    let pages = 0, seen = 0, waiting = 0, capped = false, error = null;
    for (let page = 1; page <= d.maxPages; page++) {
      const r = await cg.megafilter({
        networks: network, dexes: d.dexes.length ? d.dexes.join(',') : undefined,
        pool_created_hour_max: d.poolMaxAgeHours, reserve_in_usd_min: d.reserveUsdMin,
        sort: 'pool_created_at_desc', page,
      });
      if (!r.ok) { error = r.status || 'network'; break; } // status 0 is a failure too
      pages++;
      const rows = list(r.body?.data);
      let unknownOnPage = 0;
      for (const row of rows) {
        const ref = poolRefFromMegafilter(row, network);
        if (!ref.pool) continue;
        seen++;
        if (db.poolGet(ref.pool) || fresh.some((f) => f.pool === ref.pool)) continue;
        const ageSec = (now() - Date.parse(ref.created_at)) / 1000;
        if (!Number.isFinite(ageSec)) { // no usable creation time: stored with the reason, never left to hang
          db.poolPut({ ...ref, first_seen_at: iso(), admitted: false, reason: 'created-at-unread' });
          continue;
        }
        // Too young: picked up on a later tick, once its first minute is over. These sit at the top of the
        // newest-first list, so they are no reason to read another page.
        if (ageSec < d.minAgeSec) { waiting++; continue; }
        unknownOnPage++;
        fresh.push(ref);
      }
      if (rows.length < 20 || unknownOnPage === 0) break;
      if (page === d.maxPages) capped = true;
    }
    return { fresh, pages, seen, waiting, capped, error };
  }

  // 2. Read the real balance of each new pool and decide whether it is in the universe.
  async function admit(fresh) {
    const admitted = [];
    let errors = 0;
    const dayStart = new Date(now()); dayStart.setUTCHours(0, 0, 0, 0);
    let room = cfg.snapshot.maxPerDay - db.snapshotsSince(dayStart.toISOString());

    const direct = [];
    for (const ref of fresh) {
      if (cfg.discovery.excludeDexes.includes(ref.dex)) {
        db.poolPut({ ...ref, first_seen_at: iso(), admitted: false, reason: 'excluded-venue' });
      } else direct.push(ref);
    }
    for (const group of chunk(direct, 50)) {
      const r = await cg.poolsMulti(network, group.map((g) => g.pool));
      if (!r.ok) { errors++; continue; } // not stored, so the next tick tries again
      const readAt = iso(); // when the pool's money was read: the first look itself can be seconds or minutes later
      const byAddr = byAddress(r.body);
      for (const ref of group) {
        const attrs = byAddr.get(ref.pool) ?? null;
        const money = attrs ? realMoneyUsd(attrs) : null;
        let reason = null;
        if (!attrs) reason = 'not-found';
        else if (attrs.launchpad_details && attrs.launchpad_details.completed === false) reason = 'bonding-curve';
        else if (!cfg.knownQuotes[ref.quote_mint]) reason = 'unknown-quote';
        else if (money === null) reason = 'balance-unread';
        else if (money < cfg.floorUsd) {
          // Under the floor. A pool that came off a bonding curve is still in: it starts small by design.
          // Only the pool's own account can say which it is. If that read fails, the pool waits for the next tick.
          reason = 'under-floor';
          if (ref.dex === 'pumpswap' && money >= cfg.graduateFloorUsd) {
            const made = await guarded(() => sol.pumpswapPool(ref.pool, ref.mint));
            if (!made.ok) {
              // Tried again on the next ticks. After three failures it is stored as unread, so it stops costing reads.
              errors++;
              const tries = (makerFails.get(ref.pool) ?? 0) + 1;
              if (tries < 3) { makerFails.set(ref.pool, tries); continue; }
              reason = 'maker-unread';
            } else if (made.creator_keypair === false) reason = room <= 0 ? 'daily-cap' : 'graduate';
            makerFails.delete(ref.pool);
          }
        } else if (room <= 0) reason = 'daily-cap';
        const ok = reason === null || reason === 'graduate';
        const stored = db.poolPut({ ...ref, first_seen_at: iso(), real_money_usd: money, admitted: ok, reason });
        if (ok && stored) { room--; admitted.push({ ref, attrs, readAt }); }
      }
    }
    return { admitted, errors };
  }

  // Who paid for a wallet's first transaction, and whether that payer has a long history of its own.
  // Both are kept for good, so a wallet is traced once however many launches it turns up in.
  // `limit`: how far back we are willing to look. A wallet with that many transactions or more is not traced.
  async function fundedBy(wallet, limit, late = undefined) {
    let f = db.funderGet(wallet);
    // Kept as "too long" under a smaller limit than we are willing to use now: look again.
    if (f && f.long && f.sigs < limit) f = null;
    // A late trace counts the wallet as it stood at the first look. A kept "long history" may have been written since
    // then, by a look at another launch, so it is read again. That answer is used for this look only: what is kept
    // stays as it is.
    const recheck = !!late && !!f && f.long === true;
    if (!f || recheck) {
      const r = await guarded(() => (late ? sol.firstFunder(wallet, limit, late) : sol.firstFunder(wallet, limit)));
      if (!r.ok) return { w: wallet, error: r.error ?? 'failed' };
      // A late read of an old launch counts a wallet as it stood weeks ago. That is not kept: the store's answer is
      // used by first looks, which need the wallet as it stands now.
      if (!recheck && !late?.noKeep) db.funderPut(r, iso());
      f = r;
    }
    // Kept from a longer look than this one allows: for this purpose it is not a throwaway, and its payer is not used.
    const long = f.long === true || f.sigs >= limit;
    return { w: wallet, sigs: f.sigs, long, funder: long ? null : f.funder ?? null, first_at: long ? null : f.first_at ?? null };
  }

  // Is this payer a service with a long history of its own? Kept for good. null when we could not tell.
  async function isService(payer) {
    let size = db.sizeGet(payer);
    if (!size) {
      size = await guarded(() => sol.historyLength(payer, cfg.funding.longHistory));
      if (!size.ok) return null;
      db.sizePut(size, iso());
    }
    return size.long === true;
  }

  // A payer only matters if it paid for two or more of the wallets. Only then is it worth asking whether it is a
  // service. null means we asked and could not tell, which is not the same as "not a service".
  // `late`: a late read asks weeks on. A payer that is big today may have been a fresh wallet at the launch, so
  // "a service" is not taken from today's size; it stays undecided. "Not a service" today was true then too.
  async function sizePayers(wallets, known, inTime, late = false) {
    const count = new Map();
    for (const x of wallets) if (x.funder && !known.has(x.funder)) count.set(x.funder, (count.get(x.funder) ?? 0) + 1);
    for (const [payer, n] of count) {
      if (n < 2) continue;
      // Already settled at an earlier look: the answer is kept, and a wallet traced since then takes it too.
      const settled = wallets.find((x) => x.funder === payer && typeof x.funder_long === 'boolean')?.funder_long;
      let service = typeof settled === 'boolean' ? settled : inTime() ? await isService(payer) : null;
      if (late && service === true) service = null;
      for (const x of wallets) if (x.funder === payer) x.funder_long = service;
    }
  }

  // The 30-minute look finishes the tracing the first look did not get to: wallets left unread there, and big early
  // buyers that only showed up once the first minute was read in full. Who paid for a wallet's first transaction never
  // changes, and the wallet's history is counted as it stood at the first look, so a late trace says nothing the
  // first look could not have said. A wallet that still cannot be traced stays unread.
  async function finishTracing(funding, firstLookAt, topBuyers, maker, stage) {
    const have = Array.isArray(funding.wallets) ? funding.wallets.filter((x) => x && typeof x.w === 'string') : [];
    // The first look asked about nobody (its read of the first minute failed, say). Its list was never built, so the
    // creator and the holders at graduation are not on it, and tracing a few buyers now would look like a full answer.
    if (!have.length) return funding;
    const fresh = topBuyers.filter((w) => !have.some((x) => x.w === w));
    const undecided = have.some((x) => x.funder && x.funder_long === null);
    if (!have.some((x) => x.error) && !fresh.length && !undecided) return funding;
    const asOf = sec(Date.parse(firstLookAt));
    if (!Number.isFinite(asOf)) return funding;
    const late = { asOf, fetch: cfg.funding.lateHistory };
    const started = now();
    const inTime = () => now() - started < cfg.funding.lookBudgetMs;
    const wallets = [];
    let finished = 0;
    for (const x of have) {
      if (!x.error || !inTime()) { wallets.push({ ...x }); continue; }
      const r = await fundedBy(x.w, cfg.funding.buyerHistory, late);
      wallets.push({ ...r, roles: x.roles ?? [], finished_at: stage });
      if (!r.error) finished++;
    }
    for (const w of fresh) {
      if (!inTime()) break; // left unasked, which the screener reads as unread
      const r = await fundedBy(w, cfg.funding.buyerHistory, late);
      wallets.push({ ...r, roles: ['early-buyer'], finished_at: stage });
      if (!r.error) finished++;
    }
    await sizePayers(wallets, new Set([...wallets.map((x) => x.w), maker].filter(Boolean)), inTime);
    return { ...funding, wallets, finished_at: stage, finished };
  }

  // What we have kept about who paid for a pool maker's first transaction, and what our own record says about that
  // payer: pools it made before this one, pulls we had recorded by the first look, other makers it paid for.
  // Read from what is kept, never from Solana: the slow read happens at the end of a pass, in traceMakers.
  function makerPayer(maker, pool, createdIso, knownAt) {
    const f = db.funderGet(maker);
    if (!f || (f.long && f.sigs < cfg.funding.longHistory)) return { w: maker, error: 'not traced yet' };
    const m = { w: maker, sigs: f.sigs, long: f.long === true, funder: f.long ? null : f.funder ?? null, first_at: f.first_at ?? null };
    if (m.funder) Object.assign(m, { funder_record: db.makerRecord(m.funder, pool, createdIso, knownAt), funder_paid_for_makers: db.makersFundedBy(m.funder, pool, createdIso) });
    return m;
  }

  // Trace a few pool makers back to their first transaction. This read can take ten seconds on the public endpoint,
  // so it runs last in a pass, a few at a time, and only fills the store.
  async function traceMakers(max = cfg.funding.makersPerTick) {
    let done = 0, errors = 0;
    for (const maker of db.makersUntraced(cfg.funding.longHistory, max * 4)) {
      if (done >= max) break;
      if ((traceFails.get(maker) ?? 0) >= 3) continue; // three failed tries: left alone
      const r = await fundedBy(maker, cfg.funding.longHistory);
      if (r.error) { traceFails.set(maker, (traceFails.get(maker) ?? 0) + 1); errors++; }
      done++;
    }
    return { done, errors };
  }

  // What the biggest first-minute buyers have done before. A wallet read in the last day is not read again.
  async function buyerProfiles(buyers) {
    const f = cfg.fingerprint;
    const dayStart = new Date(now()); dayStart.setUTCHours(0, 0, 0, 0);
    const fresh = new Date(now() - f.profileMaxAgeHours * 3_600_000).toISOString();
    const wallets = [];
    let capped = false;
    for (const b of buyers.slice(0, f.profileTop)) {
      const have = db.walletGet(b.w);
      if (have && have.at >= fresh) { wallets.push({ ...have.profile, cached: true }); continue; }
      // Counted from the call log, so retries inside the client are included.
      if (db.callsSince('coingecko', 'wallet_pnl', dayStart.toISOString()) >= f.profilesPerDay) { capped = true; wallets.push({ w: b.w, error: 'daily-cap' }); continue; }
      const r = await cg.walletPnl(b.w, network, f.profilePerPage);
      const at = iso();
      let profile = r.ok ? compactProfile(b.w, at, r.body, cfg.knownQuotes) : null;
      if (profile) db.walletPut(b.w, at, profile);
      else {
        profile = { w: b.w, at, error: r.ok ? 'malformed' : (r.status || 'network') };
        // A definite "nothing here" is kept like any other answer, so the same wallet is not asked about again today.
        if ([400, 404, 422].includes(r.status)) db.walletPut(b.w, at, profile);
      }
      wallets.push(profile);
    }
    return { wallets, capped };
  }

  // Trades over a stretch that may be longer than the 30 days one request allows. Read newest first, a window at a
  // time, until the start is reached or the page allowance runs out. Running out is a cut-short read, never a full one.
  // Rows come newest first inside a window, so a cut-short read is missing the oldest trades.
  // Windows share their edge second, and a row seen twice is counted once.
  async function longRange(pool, from, to, maxPages, endpoint = 'curve_trades', perDay = cfg.curve.pagesPerDay) {
    const span = cfg.curve.maxWindowSec;
    const dayStart = new Date(now()); dayStart.setUTCHours(0, 0, 0, 0);
    const rows = [], seen = new Set();
    let pages = 0, end = to;
    while (end > from) {
      if (pages >= maxPages) return { rows, pages, truncated: true, error: null };
      const left = perDay - db.callsSince('coingecko', endpoint, dayStart.toISOString());
      if (left <= 0) return { rows, pages, truncated: true, error: 'daily-cap' };
      const start = Math.max(from, end - span);
      const a = await cg.tradesRange(network, pool, start, end, { perPage: cfg.snapshot.perPage, maxPages: Math.min(maxPages - pages, left), endpoint });
      for (const r of a.rows) {
        const key = `${r.tx_hash}|${r.tx_from_address}|${r.from_token_address}|${r.to_token_address}|${r.from_token_amount}|${r.to_token_amount}`;
        if (!seen.has(key)) { seen.add(key); rows.push(r); }
      }
      pages += Math.max(a.pages, 1); // a window that came back empty still cost a call
      if (a.error) return { rows, pages, truncated: true, error: a.error };
      if (a.truncated) return { rows, pages, truncated: true, error: null };
      end = start;
      if (start === from) break;
    }
    return { rows, pages, truncated: false, error: null };
  }

  // CoinGecko's biggest coins, biggest first: one call, read again once a day and kept in the store. A failed read is
  // tried again after an hour, and until then the last list is used. A list older than a week is not used.
  let topCoinsTriedAt = 0;
  async function topCoins() {
    const L = cfg.listedNames;
    let kept = null;
    try { kept = JSON.parse(db.kvGet('top_coins') ?? 'null'); } catch { kept = null; }
    const age = kept?.at ? now() - Date.parse(kept.at) : Infinity;
    if (!(age < L.refreshHours * 3_600_000) && now() - topCoinsTriedAt >= L.retryMin * 60_000) {
      topCoinsTriedAt = now();
      const r = await cg.topCoins(L.top);
      const coins = r.ok && Array.isArray(r.body) ? r.body.filter((c) => c && typeof c.id === 'string' && typeof c.name === 'string' && typeof c.symbol === 'string')
        .map((c) => ({ id: c.id, symbol: c.symbol, name: c.name, rank: num(c.market_cap_rank) })) : [];
      // A short list is a bad answer, never a smaller top: half the size asked for is the least that is kept.
      if (coins.length >= L.top / 2) { kept = { at: iso(), top: L.top, coins }; db.kvSet('top_coins', JSON.stringify(kept)); }
      else log(`top coins not read: ${r.ok ? `${coins.length} usable rows` : `status ${r.status}`}`);
    }
    return kept?.at && Array.isArray(kept.coins) && now() - Date.parse(kept.at) < L.maxAgeDays * 86_400_000 ? kept : null;
  }

  // The token's name and ticker against that list. A token CoinGecko itself lists as a coin is that coin, so it is
  // not matched. With no list, or no token details, nothing is said.
  async function listedName(ti) {
    if (!ti || typeof ti !== 'object') return { error: 'token-info-unread' };
    const list = await guarded(() => topCoins());
    if (!list || list.ok === false) return { error: 'no-list' };
    // Whether CoinGecko lists this token as a coin is a field of its own. If the answer has no such field at all,
    // we cannot tell the real coin from a borrowed name, and say nothing.
    if (!('coingecko_coin_id' in ti)) return { error: 'listing-unread' };
    const isListed = typeof ti.coingecko_coin_id === 'string' && ti.coingecko_coin_id !== '';
    return { list_at: list.at, top: list.top, name: ti.name ?? null, symbol: ti.symbol ?? null, is_listed: isListed,
      match: isListed ? null : borrowedName(ti.name, ti.symbol, list.coins, cfg.listedNames.minLength) };
  }

  // Every pool the token trades in, cut down. A launchpad's bonding curve shows up here as a pool of its own.
  async function tokenPools(mint) {
    const r = await cg.tokenPools(network, mint);
    if (!r.ok) return { ok: false, error: r.status || 'network' };
    if (!Array.isArray(r.body?.data)) return { ok: false, error: 'malformed' };
    return { ok: true, pools: r.body.data.filter((d) => typeof d?.attributes?.address === 'string').map((d) => {
      const a = d.attributes;
      return { address: a.address, dex: d.relationships?.dex?.data?.id ?? null, created_at: a.pool_created_at ?? null, reserve_usd: num(a.reserve_in_usd),
        tx_h24: a.transactions?.h24 ?? null, sus_report: a.community_sus_report ?? null,
        sentiment_up_pct: num(a.sentiment_vote_positive_percentage), sentiment_down_pct: num(a.sentiment_vote_negative_percentage) };
    }) };
  }

  // 3. Everything we know about one pool at one moment, stored exactly as read.
  // `late`: a read asked for long after the launch, of a pool that never had a first look (see late.mjs). It reads
  // what a first look reads, with three differences: wallets are counted as they stood two minutes in, the first
  // buyers' trading histories are not read, and the whole-curve read is held to fewer pages.
  // And what the record says about the maker, the buyers and the name is asked as of two minutes in, not as of now:
  // a pull recorded weeks after this launch is not something it had "before".
  //   { pools, curvePages, curvePagesPerDay, traceBudgetMs }
  async function snapshot(ref, stage, attrs, attrsAt = null, late = null) {
    const w = cfg.snapshot;
    const at = iso();
    const created = sec(Date.parse(ref.created_at));
    const createdIso = new Date(created * 1000).toISOString();
    const until = sec(now()) - 5; // the API rejects a window that ends in the future
    const errors = {};
    const firstLook = stage === 't0';
    // "As known at the look" for our own record. A late read asks as of when a first look would have been taken.
    const knownAt = late ? new Date((created + w.firstWindowSec + 60) * 1000).toISOString() : at;

    const info = await cg.tokenInfo(network, ref.mint);
    if (!info.ok) errors.token_info = info.status;
    const holders = firstLook && !w.holdersAtFirstLook ? null : await cg.topHolders(network, ref.mint, w.holders);
    if (holders && !holders.ok) errors.top_holders = holders.status;

    // The first minute of trading never changes, but CoinGecko's LIST of it does: about two minutes in it is often
    // still filling up, with gaps anywhere in the minute, and nothing in the answer says so. So a later look reads the
    // minute again, uses the settled list, and records how much the first look was missing.
    const t0row = firstLook || late ? null : db.snapshotGet(ref.pool, 't0');
    const t0 = t0row?.packet ?? null;
    const readFirst = async () => {
      const to = Math.min(created + w.firstWindowSec, until);
      const a = await cg.tradesRange(network, ref.pool, created, to, { perPage: w.perPage, maxPages: w.tradePagesFirst });
      return { from: created, to, pages: a.pages, truncated: a.truncated, error: a.error, rows: a.rows.map(compactTrade) };
    };
    let first = await readFirst();
    if (!firstLook && t0) {
      const had = t0.trades?.first && !t0.trades.first.error && Array.isArray(t0.trades.first.rows) ? t0.trades.first.rows : null;
      if (!first.error) {
        // Row by row, counting repeats: two identical swaps in one transaction are two rows.
        // If either read was cut short the two lists cannot be compared, and nothing is said about the first look.
        // Nor can two empty lists: an empty answer cannot be told from a list that has not been filled in yet.
        const comparable = had && !first.truncated && !t0.trades.first.truncated && (had.length > 0 || first.rows.length > 0);
        const key = (r) => `${r.tx}|${r.w}|${r.from}|${r.to}|${r.fa}|${r.ta}|${r.b}`;
        const tally = (rows) => { const m = new Map(); for (const r of rows) m.set(key(r), (m.get(key(r)) ?? 0) + 1); return m; };
        const diff = (a, b) => { let n = 0; for (const [k, c] of a) n += Math.max(0, c - (b.get(k) ?? 0)); return n; };
        const now_ = comparable ? tally(first.rows) : null, then = comparable ? tally(had) : null;
        first = { ...first, reread: true, first_look_rows: had ? had.length : null,
          missing_at_first_look: comparable ? diff(now_, then) : null, // in the list now, not in it at the first look
          dropped_since_first_look: comparable ? diff(then, now_) : null }; // in the list at the first look, gone now
      } else if (had) {
        // The second read failed. What the first look had is used, marked as such: it may be incomplete.
        first = { ...t0.trades.first, reused_from: 't0', t0_hash: t0row?.packet_hash ?? null, reread_error: first.error };
      }
    }
    if (first.error) errors.trades_first = first.error;

    // How the pool was born. A bonding curve in the token's list of pools means people bought before this pool
    // existed, so the curve's own first minute is read too. Neither changes later, so both are read once.
    let pools;
    if (t0?.token_pools?.ok) pools = { ...t0.token_pools, reused_from: 't0' };
    else if (late?.pools?.ok) pools = late.pools; // already read, to find the pool
    else pools = await guarded(() => tokenPools(ref.mint));
    if (!pools.ok) errors.token_pools = pools.error;
    const curvePool = pools.ok ? pools.pools.find((p) => p.address !== ref.pool && cfg.discovery.excludeDexes.includes(p.dex)) ?? null : null;
    // The whole curve is read as well, to see what each wallet left it with. When that read is complete, the
    // curve's first minute is simply its earliest rows. When it is cut short, the first minute is read on its own.
    let curveFirst = null, curveHolders = null;
    const firstMinuteRead = async (from) => {
      const to = Math.min(from + cfg.curve.firstWindowSec, until);
      const a = await cg.tradesRange(network, curvePool.address, from, to, { perPage: w.perPage, maxPages: cfg.curve.tradePages });
      return { pool: curvePool.address, dex: curvePool.dex, from, to, pages: a.pages, truncated: a.truncated, error: a.error, rows: a.rows.map(compactTrade) };
    };
    if (t0?.trades?.curve_first && !t0.trades.curve_first.error) curveFirst = { ...t0.trades.curve_first, reused_from: 't0' };
    if (t0?.curve_holders && !t0.curve_holders.error) curveHolders = { ...t0.curve_holders, reused_from: 't0' };
    if (curvePool && (!curveFirst || !curveHolders)) {
      const from = sec(Date.parse(curvePool.created_at));
      if (!Number.isFinite(from)) {
        curveFirst ??= { pool: curvePool.address, dex: curvePool.dex, error: 'created-at-unread', rows: [] };
        curveHolders ??= { pool: curvePool.address, dex: curvePool.dex, error: 'created-at-unread', wallets: [] };
      } else {
        if (!curveHolders) {
          const to = Math.min(Math.max(created, from) + 5, until); // the curve stops trading when the pool is made
          const a = late ? await longRange(curvePool.address, from, to, late.curvePages ?? cfg.curve.fullPages, 'late_curve_trades', late.curvePagesPerDay ?? cfg.curve.pagesPerDay)
            : await longRange(curvePool.address, from, to, cfg.curve.fullPages);
          const rows = a.rows.map(compactTrade);
          // Totals are worked out over every wallet; only the biggest holders are kept one by one.
          const all = a.error ? [] : curveWallets(rows, ref.mint);
          const holding = all.filter((x) => x.net > 0);
          curveHolders = { pool: curvePool.address, dex: curvePool.dex, from, to, pages: a.pages, truncated: a.truncated, error: a.error,
            trades: rows.length, traders: all.length, holders: holding.length, net_total: holding.reduce((sum, x) => sum + x.net, 0),
            net_all: all.reduce((sum, x) => sum + x.net, 0), // everything bought on the curve less everything sold back to it
            wallets: all.slice(0, cfg.curve.holdersKept) };
          // The curve's first minute is cut out of the whole-curve read only when that read added up. Otherwise the
          // minute is read on its own below, which is cheap and does not depend on knowing what the curve should sell.
          if (!curveFirst && !a.error && !a.truncated && curveSum(curveHolders, cfg).addsUp === true) {
            const end = from + cfg.curve.firstWindowSec;
            curveFirst = { pool: curvePool.address, dex: curvePool.dex, from, to: Math.min(end, to), pages: 0, truncated: false, error: null, from_full_read: true,
              rows: rows.filter((r) => sec(Date.parse(r.t)) <= end) };
          }
        }
        curveFirst ??= await firstMinuteRead(from);
      }
      if (curveFirst.error) errors.trades_curve = curveFirst.error;
      if (curveHolders.error) errors.curve_holders = curveHolders.error;
    }

    const mint = await sol.mintAccount(ref.mint);
    if (!mint.ok) errors.mint_account = mint.error;

    // On PumpSwap the pool's own account names who made it, and its liquidity token shows whether the money can
    // be taken out. Read at every look, because that is exactly what changes.
    let pumpswap = null, lp = null;
    if (ref.dex === 'pumpswap') {
      pumpswap = await guarded(() => sol.pumpswapPool(ref.pool, ref.mint));
      if (!pumpswap.ok) errors.pumpswap = pumpswap.error;
      else { lp = await guarded(() => sol.lpState(pumpswap.lp_mint, pumpswap.creator, pumpswap.pool_accounts ?? [])); if (!lp.ok) errors.lp = lp.error; }
    }

    // A Meteora DAMM v2 pool has positions in place of a liquidity token. Read at every look, for the same reason.
    let dammV2 = null;
    if (ref.dex === 'meteora-damm-v2') {
      dammV2 = await guarded(() => sol.dammV2Pool(ref.pool, ref.mint, { holdersFor: cfg.dammV2.holdersFor, keep: cfg.dammV2.positionsKept }));
      if (!dammV2.ok) errors.damm_v2 = dammV2.error;
      else if (dammV2.positions && !dammV2.positions.ok) errors.damm_positions = dammV2.positions.error;
      else if (dammV2.positions?.holders_error) errors.damm_holders = dammV2.positions.holders_error;
    }

    // A Raydium concentrated-liquidity pool: positions too, and the pool's account names the wallet that made it.
    let clmm = null;
    if (ref.dex === 'raydium-clmm') {
      clmm = await guarded(() => sol.clmmPool(ref.pool, ref.mint, { holdersFor: cfg.clmm.holdersFor, keep: cfg.clmm.positionsKept }));
      if (!clmm.ok) errors.raydium_clmm = clmm.error;
      else if (clmm.positions && !clmm.positions.ok) errors.clmm_positions = clmm.positions.error;
      else if (clmm.positions?.holders_error) errors.clmm_holders = clmm.positions.holders_error;
      if (clmm.ok && clmm.balances_error) errors.clmm_balances = clmm.balances_error;
    }
    // The wallet that made the pool, where the pool's own account names one that signed for it.
    const madeBy = pumpswap?.ok ? pumpswap : clmm?.ok ? clmm : null;
    const makerWallet = madeBy && madeBy.creator_keypair === true ? madeBy.creator : null;

    // What the biggest early buyers hold right now, straight from Solana. Curve buyers count as early buyers.
    const buyers = first.error ? [] : earlyBuyers(first.rows, curveFirst && !curveFirst.error ? curveFirst.rows : [], ref.mint);
    let balances = { ok: false, error: 'not read' };
    if (!first.error && mint.ok) {
      const early = buyers.slice(0, w.cohortMax).map((b) => b.w);
      balances = early.length ? await sol.tokenBalances(ref.mint, mint.program, early) : { ok: true, wallets: [] };
      // The biggest holders at graduation that are not among the early buyers are read on their own,
      // so a failure there cannot cost the early-buyers reading.
      const known = new Set(early);
      const extra = curveHolders && !curveHolders.error ? curveHolders.wallets.filter((x) => x.net > 0).slice(0, cfg.curve.holdersChecked).map((x) => x.w).filter((x) => !known.has(x)) : [];
      if (balances.ok && extra.length) {
        const more = await guarded(() => sol.tokenBalances(ref.mint, mint.program, extra));
        if (more.ok && Array.isArray(more.wallets)) balances = { ...balances, wallets: [...balances.wallets, ...more.wallets] };
        else errors.graduation_balances = more.error ?? 'malformed';
      }
    }
    if (!balances.ok) errors.cohort_balances = balances.error;

    // Who the early buyers and the pool's maker are is read once, with the first look, so that nothing
    // a wallet does after the launch can leak into what we say about it at the launch.
    let profiles = null, repeat = null, makerRecord = null, funding = null, nameRecord = null, listed = null;
    if (t0 && !firstLook) {
      profiles = t0.buyer_profiles ? { ...t0.buyer_profiles, reused_from: 't0' } : null;
      repeat = t0.repeat_buyers ? { ...t0.repeat_buyers, reused_from: 't0' } : null;
      makerRecord = t0.maker_record ? { ...t0.maker_record, reused_from: 't0' } : null;
      funding = t0.funding ? { ...t0.funding, reused_from: 't0' } : null;
      nameRecord = t0.name_record ? { ...t0.name_record, reused_from: 't0' } : null;
      listed = t0.listed_name ? { ...t0.listed_name, reused_from: 't0' } : null;
      // Tracing the first look ran out of time for is finished here.
      if (funding && !funding.skipped && !first.error) {
        funding = await finishTracing(funding, t0.at, buyers.slice(0, cfg.funding.buyers).map((b) => b.w), makerWallet, stage);
      }
    } else {
      const checked = buyers.slice(0, cfg.fingerprint.recordBuyers).map((b) => b.w);
      const maker = makerWallet;
      // Does the token carry a big coin's name and ticker? Read against CoinGecko's list of the biggest coins.
      listed = await listedName(info.ok ? info.body.data?.attributes : null);
      makerRecord = { maker, ...(maker ? db.makerRecord(maker, ref.pool, createdIso, knownAt) : {}),
        buyers_checked: checked.length, operators_among_buyers: checked.length ? db.operatorsAmong(checked, ref.pool, createdIso, knownAt) : [] };

      // Other tokens launched under this name before this one, in everything we have seen.
      if (typeof ref.name === 'string' && ref.name) {
        const windowStart = new Date(created * 1000 - cfg.screener.copyWindowHours * 3_600_000).toISOString().slice(0, 19) + 'Z';
        nameRecord = { name: ref.name, window_hours: cfg.screener.copyWindowHours, max_gap_min: cfg.screener.copyMaxGapMin, window_start: windowStart, ...db.sameName(ref.name, ref.mint, ref.created_at, windowStart, knownAt) };
        if (cappedNow && !late) nameRecord.capped_in_window = (nameRecord.capped_in_window ?? 0) + 1; // this pass is not on record yet
      }

      // A pool its maker can pull is already screened out, so its buyers are not looked into any further.
      const digits = (v) => typeof v === 'string' && /^\d+$/.test(v);
      const pullable = pumpswap?.ok && pumpswap.creator_keypair === true && lp?.ok && digits(lp.mint_supply) && digits(lp.holder_balance)
        && BigInt(lp.mint_supply) > 0n && Number(BigInt(lp.holder_balance)) / Number(BigInt(lp.mint_supply)) >= cfg.screener.lpHeldMaxShare;

      // Who paid for each wallet's first transaction. On a launch not already screened out: the creator, the biggest
      // early buyers and the biggest holders at graduation. Only throwaway wallets can be traced this cheaply.
      funding = { maker: null, wallets: [], skipped: pullable ? 'pullable' : null };
      if (!pullable && !first.error) {
        const roles = new Map();
        const add = (w, role) => { if (typeof w === 'string' && w) roles.set(w, [...(roles.get(w) ?? []), role]); };
        add(info.ok ? info.body.data?.attributes?.developer_address : null, 'creator');
        add(pumpswap?.ok ? pumpswap.coin_creator : null, 'creator');
        for (const b of buyers.slice(0, cfg.funding.buyers)) add(b.w, 'early-buyer');
        if (curveHolders && !curveHolders.error) for (const h of curveHolders.wallets.filter((x) => x.net > 0).slice(0, cfg.funding.holders)) add(h.w, 'curve-holder');
        // Tracing has a time allowance per look. A wallet left over when it runs out is unread, never assumed clean.
        const started = now();
        const inTime = () => now() - started < (late?.traceBudgetMs ?? cfg.funding.lookBudgetMs);
        // A late read counts each wallet as it stood when a first look would have been taken.
        const asThen = late ? { asOf: sec(Date.parse(knownAt)), fetch: cfg.funding.lateHistory, noKeep: true } : undefined;
        for (const [wallet, r] of roles) {
          funding.wallets.push({ ...(inTime() ? await fundedBy(wallet, cfg.funding.buyerHistory, asThen) : { w: wallet, error: 'out of time' }), roles: [...new Set(r)] });
        }
        await sizePayers(funding.wallets, new Set([...roles.keys(), maker].filter(Boolean)), inTime, !!late);
      }

      if (!first.error) {
        const rec = db.buyersSeenBefore(checked, ref.pool, createdIso);
        repeat = { pools: rec.pools, since: rec.since, checked: checked.length, wallets: checked.filter((x) => rec.seen.has(x)).map((x) => ({ w: x, n: rec.seen.get(x) })) };
        if (pullable) profiles = { wallets: [], skipped: 'pullable' };
        // What a wallet has traded since the launch says nothing about who it was at the launch.
        else if (late) profiles = { wallets: [], skipped: 'late' };
        else {
          try { profiles = await buyerProfiles(buyers); }
          catch (e) { if (e instanceof BudgetError) throw e; errors.buyer_profiles = e.message; }
        }
      }
    }

    // Who paid for the pool maker's first transaction, as far as we have traced it by this look. Read from what is kept.
    // The pools and pulls counted against that payer are those from before this pool, as known at its first look.
    if (!firstLook && makerWallet) {
      funding = { ...(funding ?? { wallets: [], skipped: 'not traced at the first look' }), maker: makerPayer(makerWallet, ref.pool, createdIso, t0?.at ?? knownAt), maker_read_at: stage };
    }

    // Who added and removed liquidity. Nothing is listed for the pool's creation itself, so this is read from the later looks.
    let events = null;
    if (!firstLook && cfg.liquidity.eventDexes.includes(ref.dex)) {
      const r = await cg.liquidityEvents(network, ref.pool, { per_page: cfg.liquidity.eventsPerPage });
      if (!r.ok || !Array.isArray(r.body?.data)) { events = { ok: false, error: r.ok ? 'malformed' : (r.status || 'network') }; errors.liquidity_events = events.error; }
      // A full page with nothing saying it was the last one may not be the last one.
      else events = { ok: true, more: !!r.body.meta?.next_cursor || (r.body.data.length >= cfg.liquidity.eventsPerPage && !(r.body.meta && 'next_cursor' in r.body.meta)), rows: r.body.data.filter((d) => d?.attributes).map((d) => {
        const a = d.attributes;
        // q: the amount on the pool's money side. CoinGecko's dollar figure counts both sides, so it is kept but not used.
        return { t: a.block_timestamp, w: a.tx_from_address, kind: a.kind, q: moneySide(a, ref.quote_mint), usd: a.volume_in_usd, tx: a.tx_hash, b: num(a.block_number) };
      }) };
    }

    const ti = info.ok ? { ...info.body.data?.attributes } : null;
    if (ti) { delete ti.image; delete ti.banner_image_url; }
    const th = holders?.ok ? holders.body.data?.attributes : null;

    // What kind of account each listed holder is: somebody's wallet, or something only a program can move.
    const holderList = list(th?.holders).filter((h) => typeof h.address === 'string').slice(0, cfg.fingerprint.holderKindsMax);
    let kinds = { ok: true, accounts: [] };
    if (holderList.length) {
      kinds = await guarded(() => sol.accountKinds(holderList.map((h) => h.address)));
      if (!kinds.ok) errors.holder_kinds = kinds.error;
    }

    return {
      v: version.packet, stage, at,
      pool: { address: ref.pool, mint: ref.mint, quote_mint: ref.quote_mint, dex: ref.dex, name: ref.name, created_at: ref.created_at },
      pool_data: attrs ?? null,
      pool_data_at: attrs ? attrsAt : null,
      token_info: ti,
      token_pools: pools,
      top_holders: th ? { last_updated_at: th.last_updated_at ?? null,
        holders: list(th.holders).map((h) => ({ rank: h.rank, address: h.address, label: h.label ?? null, amount: h.amount, percentage: h.percentage })) } : null,
      trades: { first, curve_first: curveFirst },
      curve_holders: curveHolders,
      mint_account: mint,
      pumpswap, lp, damm_v2: dammV2, raydium_clmm: clmm,
      liquidity_events: events,
      cohort_balances: balances,
      buyer_profiles: profiles,
      repeat_buyers: repeat,
      maker_record: makerRecord,
      funding, name_record: nameRecord, listed_name: listed,
      holder_kinds: kinds,
      errors,
    };
  }

  function judge(ref, packet) {
    // Work out the result first, then store the snapshot and the result together or not at all.
    const facts = deriveFacts(packet, cfg);
    const result = screen(facts, cfg, version.screener);
    // The first minute of trading is stored once, with the first look. Later looks point back to it.
    let toStore = packet;
    if (packet.stage !== 't0') {
      const tr = { ...packet.trades };
      if (tr.first?.reused_from) tr.first = { ...tr.first, rows: [] };
      // Read again and found to be the same list as at the first look: no need to keep it twice.
      else if (tr.first?.reread && tr.first.missing_at_first_look === 0 && tr.first.dropped_since_first_look === 0) tr.first = { ...tr.first, rows: [], same_as_first_look: true };
      if (tr.curve_first?.reused_from) tr.curve_first = { ...tr.curve_first, rows: [] };
      toStore = { ...packet, trades: tr };
      for (const k of ['buyer_profiles', 'repeat_buyers']) if (packet[k]?.reused_from) toStore[k] = { ...packet[k], wallets: [] };
      if (packet.token_pools?.reused_from) toStore.token_pools = { ...packet.token_pools, pools: [] };
      if (packet.curve_holders?.reused_from) toStore.curve_holders = { ...packet.curve_holders, wallets: [] };
    }
    // Our own records, written only together with a stored look:
    // this pool's biggest early buyers and its maker (first look), and anyone seen taking liquidity out (later looks).
    const createdMs = Date.parse(ref.created_at);
    const createdIso = Number.isFinite(createdMs) ? new Date(createdMs).toISOString() : null;
    const curveRows = packet.trades?.curve_first && !packet.trades.curve_first.error ? packet.trades.curve_first.rows : [];
    const record = packet.stage === 't0' && facts.first_minute_read
      ? earlyBuyers(packet.trades.first.rows, curveRows, ref.mint).slice(0, cfg.fingerprint.recordBuyers).map((b) => ({ w: b.w, share: facts.supply ? b.bought / facts.supply : null }))
      : [];
    const maker = packet.stage === 't0' && facts.born?.maker_is_wallet === true ? facts.born.maker : null;
    // Only the maker, or a wallet that took out at least the floor, goes on record as having pulled a pool.
    const pulls = (Array.isArray(facts.liquidity?.removers) ? facts.liquidity.removers : []).filter((p) => p.w === (facts.liquidity?.maker ?? facts.born?.maker) || (p.usd !== null && p.usd >= cfg.floorUsd));
    db.tx(() => {
      const stored = db.snapshotPut(ref.pool, packet.stage, packet.at, toStore);
      if (stored.stored && createdIso) {
        if (record.length) db.buyersPut(ref.pool, createdIso, packet.at, record);
        if (maker) db.makerPut(ref.pool, maker, createdIso, packet.at);
        if (pulls.length) db.pullsPut(ref.pool, packet.at, pulls);
      }
      db.screenPut({ pool: ref.pool, stage: packet.stage, at: packet.at, version: result.version, status: result.status,
        reason: result.reason, checks: result.checks, facts, packet_hash: stored.hash });
    });
    log(`${packet.stage} ${ref.name ?? ref.pool} -> ${result.status}: ${reasonText(result)}`);
    // A pool someone can take the money out of is read on Solana on every pass from here on (watch.mjs).
    if (watcher && packet.stage === 't0') { try { watcher.start(ref, packet, result); } catch (e) { log(`watch not started for ${ref.pool}: ${e.message}`); } }
    return result;
  }

  // 4. Later looks at pools that were admitted earlier.
  async function laterLooks(limit) {
    let done = 0, errors = 0;
    for (const { stage, afterMin } of cfg.snapshot.laterStages) {
      const notAfter = new Date(now() - afterMin * 60_000).toISOString();
      const notBefore = new Date(now() - (afterMin + 30) * 60_000).toISOString(); // too late is never back-filled; the report command counts the ones that were missed
      const due = db.dueForStage(stage, notAfter, notBefore, Math.max(0, Math.min(500, limit - done)));
      for (const group of chunk(due, 50)) {
        const r = await cg.poolsMulti(network, group.map((g) => g.pool));
        if (!r.ok) { errors++; continue; }
        const readAt = iso();
        const byAddr = byAddress(r.body);
        for (const ref of group) {
          try { judge(ref, await snapshot(ref, stage, byAddr.get(ref.pool) ?? null, readAt)); done++; }
          catch (e) { if (e instanceof BudgetError) throw e; errors++; log(`error ${stage} ${ref.pool}: ${e.message}`); }
        }
      }
    }
    return { done, errors };
  }

  // 5. The day-three look: a launch still standing at its day-three reading is read again in full, and its price hour
  //    by hour since it opened is kept with the look. It is stored like any other look, under its own stage.
  const deepTries = new Map(); // pool -> looks attempted
  async function deepLooks() {
    const d = cfg.deep;
    let done = 0, errors = 0;
    if (!d) return { done, errors };
    const due = db.deepDue(d.horizon, cfg.outcomes.version, new Date(now() - d.withinHours * 3_600_000).toISOString(), d.stage, d.perTick * 4)
      .filter((p) => (deepTries.get(p.pool) ?? 0) < d.tries).slice(0, d.perTick);
    if (!due.length) return { done, errors };
    const r = await cg.poolsMulti(network, due.map((g) => g.pool));
    if (!r.ok) return { done, errors: 1 };
    const readAt = iso(), byAddr = byAddress(r.body);
    for (const ref of due) {
      // Left out of CoinGecko's answer on this pass: nothing to look at yet. It is asked for again on the next one.
      if (!byAddr.get(ref.pool)) continue;
      deepTries.set(ref.pool, (deepTries.get(ref.pool) ?? 0) + 1);
      try {
        const packet = await snapshot(ref, d.stage, byAddr.get(ref.pool) ?? null, readAt);
        // Price by the hour since the pool opened. Kept as it came: the hour, open, high, low, close and dollars traded.
        let hourly = { ok: false, error: 'not read' };
        if (typeof cg.ohlcv === 'function') {
          // Out of calls for the price by the hour: the look itself is kept, and says the price was not read.
          let h, spent = null;
          try { h = await cg.ohlcv(network, ref.pool, 'hour', { aggregate: 1, limit: d.hourlyLimit, currency: 'usd', token: 'base' }); }
          catch (e) { if (!(e instanceof BudgetError)) throw e; spent = e; h = { ok: false, status: 'budget' }; }
          if (spent) { judge(ref, { ...packet, hourly: { ok: false, error: 'budget' } }); done++; throw spent; }
          const list = h.ok ? h.body?.data?.attributes?.ohlcv_list : null;
          hourly = Array.isArray(list) ? { ok: true, rows: list.filter((x) => Array.isArray(x) && x.length >= 6 && x.every((v) => typeof v === 'number' && Number.isFinite(v))).sort((a, b) => a[0] - b[0]) }
            : { ok: false, error: h.ok ? 'malformed' : (h.status || 'network') };
        }
        judge(ref, { ...packet, hourly });
        done++;
      } catch (e) { if (e instanceof BudgetError) throw e; errors++; log(`error ${d.stage} ${ref.pool}: ${e.message}`); }
    }
    return { done, errors };
  }

  async function tick({ maxSnapshots = Infinity } = {}) {
    const at = iso();
    // Each step is fenced off: one bad answer must not cost the steps after it.
    const step = async (name, fn, fallback) => {
      try { return await fn(); }
      catch (e) { if (e instanceof BudgetError) throw e; log(`error in ${name}: ${e.message}`); return { ...fallback, errors: (fallback.errors ?? 0) + 1 }; }
    };
    // Close to the end of the call budget, no new looks are taken. What is left is kept for reading how the
    // launches already on record ended, which is worth more than a few more first looks.
    // First, the watch: the pools already being watched are read before anything slower, so they are read at an even pace.
    const watched = watcher ? await step('watch', () => watcher.run(), { read: 0, gone: 0, ended: 0, errors: 0 }) : { read: 0, gone: 0, ended: 0, errors: 0 };
    const looksOpen = cg.calls() < (cfg.budget.looksStop ?? Infinity);
    if (!looksOpen) log(`no new looks: ${cg.calls()} calls used, the line is ${cfg.budget.looksStop}`);
    const d = looksOpen ? await step('discover', discover, { fresh: [], pages: 0, seen: 0, waiting: 0, capped: false, error: 'crashed' })
      : { fresh: [], pages: 0, seen: 0, waiting: 0, capped: false, error: null };
    cappedNow = d.capped === true;
    const a = await step('admit', () => admit(d.fresh), { admitted: [], errors: 0 });
    let snapshots = 0, errors = a.errors + (d.error ? 1 : 0);
    const counts = { flagged: 0, passed: 0, unknown: 0 };

    // Pools admitted on an earlier tick whose first look failed get another try, for a few minutes only.
    const todo = [...a.admitted];
    const fresh = new Set(todo.map((x) => x.ref.pool));
    const pending = !looksOpen ? [] : db.pendingT0(new Date(now() - cfg.snapshot.retryT0Min * 60_000).toISOString()).filter((p) => !fresh.has(p.pool));
    const retry = await step('retry', async () => {
      const out = [];
      let failed = 0;
      for (const group of chunk(pending, 50)) {
        const r = await cg.poolsMulti(network, group.map((g) => g.pool));
        if (!r.ok) { failed++; continue; }
        const readAt = iso();
        const byAddr = byAddress(r.body);
        for (const ref of group) out.push({ ref, attrs: byAddr.get(ref.pool) ?? null, readAt });
      }
      return { out, errors: failed };
    }, { out: [], errors: 0 });
    todo.push(...retry.out);
    errors += retry.errors;

    for (const { ref, attrs, readAt } of todo) {
      if (snapshots >= maxSnapshots) break;
      try { counts[judge(ref, await snapshot(ref, 't0', attrs, readAt)).status]++; snapshots++; }
      catch (e) { if (e instanceof BudgetError) throw e; errors++; log(`error t0 ${ref.pool}: ${e.message}`); }
    }
    const later = looksOpen ? await step('later looks', () => laterLooks(maxSnapshots - snapshots), { done: 0, errors: 0 }) : { done: 0, errors: 0 };
    errors += later.errors;
    // Pool makers not yet traced back to their first transaction: a few, last, so a slow read delays nothing else.
    const traced = await step('maker traces', () => traceMakers(), { done: 0, errors: 0 });
    // What became of earlier launches: every reading that has come due.
    const graded = grader ? await step('outcomes', () => grader.run(), { done: 0, errors: 0 }) : { done: 0, errors: 0 };
    errors += graded.errors;
    // Launches a reading just found still standing at day three are looked at again in full, for the judge.
    const deep = looksOpen ? await step('day-three looks', () => deepLooks(), { done: 0, errors: 0 }) : { done: 0, errors: 0 };
    errors += deep.errors;
    // The first hour's price for launches whose hour is over. For the launch's page only; it comes last, and a failure
    // here is counted on its own, because it says nothing about how well this pass watched.
    const priced = candler ? await step('candles', () => candler.run(), { done: 0, errors: 0 }) : { done: 0, errors: 0 };
    const summary = { at, pages: d.pages, seen: d.seen, fresh: d.fresh.length, waiting: d.waiting, admitted: a.admitted.length,
      snapshots: snapshots + later.done, later: later.done, outcomes: graded.done, candles: priced.done, candle_errors: priced.errors, makers_traced: traced.done, day3_looks: deep.done, watched: watched.read, watch_gone: watched.gone, watch_errors: watched.errors, looks_open: looksOpen, errors, capped: d.capped, ...counts, calls: cg.calls() };
    db.tickPut({ ...summary, note: d.error ? `megafilter ${d.error}` : null });
    return summary;
  }

  return { discover, admit, snapshot, tick, laterLooks, deepLooks, traceMakers, tokenPools };
}
