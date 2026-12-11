// A late read. Someone asks about a token the watching never looked at: it was too small at the start, it launched
// before the record began, or it was simply missed. The same nine checks are run on it now.
//
// What a late read can still see: the pool's first minute of trades (they never change), what those first buyers hold
// today, who can take the money out today, the token's own rules, and the first hour's price.
// What it cannot see: what anybody held two minutes in. And it is made knowing how things turned out.
// So a late read is kept apart from the looks: it is never graded and never counts on the report card.
//
// A late read can say less than a first look, never more. The rules in lateRules below take answers away where the
// passing of time has made them unsafe. None of them can turn a check into a pass.
import { BudgetError } from './coingecko.mjs';
import { deriveFacts } from './features.mjs';
import { screen, CHECK_ORDER } from './screener.mjs';
import { candleRows } from './candles.mjs';
import { lookView, bornView, liquidityView, makerView, buyersView, tapeOf, whyOf, safeTokenImage, tokenName, minutesIn } from './view.mjs';

export const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
// CoinGecko lists a token's pools 20 to a page. A full first page means there may be more, older ones among them.
const POOLS_PAGE = 20;

const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const sec = (ms) => Math.floor(ms / 1000);

// Why a late read left a check unread. The page turns each into its own sentence.
export const LATE_NOTES = {
  soldOrPulled: 'No liquidity tokens exist and little money is left. Taken out or sold down: a late read cannot tell.',
  notFirstPool: 'Not the token\'s first pool, so its first buyers are not the launch\'s.',
  recordStartsLater: 'The record of names does not go back to the day before this launch.',
  removalsUncounted: 'Liquidity has been taken out of this pool, and a late read cannot tell how much of the pool that was.',
  listIsTodays: 'The list of the biggest coins is today\'s, and this launch is older than that list can speak for.',
};

// Liquidity removals, as a late read may use them. Weeks after a launch, people have added and taken out liquidity
// for ordinary reasons, and only the latest events are read. So removals count against a pool only when:
//   - the list is whole;
//   - what was taken out, less what was added, is real money (the small floor or more); and
//   - that is half or more of what the pool would hold with it put back.
// A pool that was sold down to nothing, with someone taking a little out along the way, does not get there.
export function removalsCount(packet, facts, cfg) {
  const L = facts?.liquidity, ev = packet?.liquidity_events;
  if (!L?.events_read || L.events_more || !ev?.ok || !Array.isArray(ev.rows)) return false;
  const price = num(packet.pool_data?.quote_token_price_usd);
  const now = L.pool_money_onchain_usd ?? facts.real_money_usd ?? null;
  if (price === null || now === null) return false;
  let removed = 0, added = 0;
  for (const r of ev.rows) {
    if (r?.kind !== 'remove' && r?.kind !== 'add') continue;
    const q = num(r.q);
    if (q === null) return false; // an amount that could not be read: the sums cannot be trusted
    if (r.kind === 'remove') removed += q; else added += q;
  }
  const netUsd = (removed - added) * price;
  return netUsd >= cfg.graduateFloorUsd && netUsd / (netUsd + now) >= cfg.screener.lpHeldMaxShare;
}

// What a late read takes back from the checks' answers.
//   counted     did the listed removals count (removalsCount)
//   launchPool  is the pool being read the token's first pool, as far as the list of its pools can show
//   uncounted   removals are listed that a first look would have failed the launch on, and they did not count
export function lateRules(result, facts, { counted, launchPool, uncounted = false }, cfg = null) {
  const checks = { ...result.checks };
  // 0. Removals that did not count are left out of the checks, which then rest on what the pool holds today. That
  //    must never read as "nobody can take the money out": somebody did take some, and a first look seeing the same
  //    removals would have failed the launch. So a pass there is taken back.
  if (uncounted && checks.liquidity_pullable?.state === 'pass') checks.liquidity_pullable = { state: 'unread', note: LATE_NOTES.removalsUncounted };
  // 4. A token carrying a big coin's name. The list of big coins is today's. For a launch older than the list is
  //    trusted for, the coin may not have been big then, so the finding is not made.
  const maxAgeSec = (cfg?.listedNames?.maxAgeDays ?? Infinity) * 86_400;
  if (checks.copy?.state === 'fail' && checks.copy.reason === 'borrowed-name' && !(facts.age_sec <= maxAgeSec)) checks.copy = { state: 'unread', note: LATE_NOTES.listIsTodays };
  // 1. A pool with no liquidity tokens and little money left. At a first look that is a pull: the money was there
  //    minutes ago. Weeks on, a pool that was simply sold down looks the same. Without removals that count, unread.
  const lp = checks.liquidity_pullable;
  if (lp?.state === 'fail' && lp.reason === 'liquidity-pulled' && facts.liquidity?.kind === 'tokens' && !counted) {
    checks.liquidity_pullable = { state: 'unread', left_usd: lp.left_usd ?? null, note: LATE_NOTES.soldOrPulled };
  }
  // 2. Not the token's first pool. Whoever traded in this pool's first minute did not buy the launch, so nothing
  //    about them is a finding about the launch, good or bad.
  if (!launchPool) for (const k of ['early_buyers', 'creator_bought', 'copy_paste_buyers', 'linked_buyers']) checks[k] = { state: 'unread', note: LATE_NOTES.notFirstPool };
  // 3. A launch from before the record of names began. At a first look "does not apply" is right for a day or two.
  //    For an old token it would let a launch through with no copy check at all, for good.
  if (checks.copy?.state === 'na') checks.copy = { state: 'unread', record_since: checks.copy.record_since ?? null, note: LATE_NOTES.recordStartsLater };
  const failed = CHECK_ORDER.filter((id) => checks[id].state === 'fail'), unread = CHECK_ORDER.filter((id) => checks[id].state === 'unread');
  return { ...result, checks, failed, unread, status: failed.length ? 'flagged' : unread.length ? 'unknown' : 'passed',
    reason: failed.length ? checks[failed[0]].reason : unread.length ? `unread:${unread[0]}` : null };
}

// The pool a launchpad made when the token's sale ended: on PumpSwap, a pool made by the program itself that names
// the coin's creator. A token gets one of those, and it is the first pool it trades in, whatever else is listed.
// It is the program's pool number 0 for the token; a pool some other program made later has another number.
export const graduationPool = (facts) => facts?.born?.venue === 'pumpswap' && facts.born.maker_is_wallet === false && facts.born.pool_index === 0
  && typeof facts.born.coin_creator === 'string' && facts.born.coin_creator !== '';

// The result of the checks on a late packet, with the facts they were run on.
// launchPool: the list of the token's pools shows this one to be its first. A graduation pool is one whatever the list shows.
export function judgeLate(packet, cfg, version, { launchPool = true } = {}) {
  let facts = deriveFacts(packet, cfg);
  const listed = facts.liquidity?.events_read ? { removes: facts.liquidity.removes ?? 0, whole: facts.liquidity.events_more !== true } : null;
  const counted = removalsCount(packet, facts, cfg);
  // What a first look would say with the same removals in front of it.
  const asFirstLook = listed ? screen(facts, cfg, version).checks.liquidity_pullable : null;
  const uncounted = !counted && asFirstLook?.state === 'fail' && asFirstLook.reason === 'liquidity-pulled';
  // Removals that do not count are left out altogether: the check then rests on what the pool holds on Solana today.
  if (listed && !counted) facts = deriveFacts({ ...packet, liquidity_events: null }, cfg);
  const first = launchPool || graduationPool(facts);
  return { facts, result: lateRules(screen(facts, cfg, version), facts, { counted, launchPool: first, uncounted }, cfg), removals: listed ? { ...listed, counted } : null, launchPool: first };
}

// The page for a pool: its newest late read, with the earlier ones' readings in front of it, oldest first.
// `rows` is what the store holds for the pool, oldest first.
export function lateDoc(rows) {
  const last = rows[rows.length - 1].doc;
  return { ...last, looks: rows.map((r) => r.doc.looks?.[0]).filter(Boolean) };
}

export function createLate({ cg, sol, db, cfg, version, logger, now = Date.now, log = () => {} }) {
  const network = cfg.network, L = cfg.late;
  const iso = () => new Date(now()).toISOString();
  const strip = (id) => (typeof id === 'string' && id.startsWith(network + '_') ? id.slice(network.length + 1) : id ?? null);

  // What the store already holds for an address. No network.
  //   { state: 'page', pool }            the pool, or the token's pool, had a look of its own
  //   { state: 'done', pool, fresh, look }   a late read is on file; `fresh` when it is new enough to show as it is
  //   { state: 'none', why: 'quote-coin' }   SOL or a dollar coin: the money side of a pool, never the token asked about
  function find(address) {
    if (typeof address !== 'string' || !ADDRESS.test(address)) return null;
    if (cfg.knownQuotes[address]) return { state: 'none', why: 'quote-coin' };
    const own = db.lookedPool(address);
    if (own) return { state: 'page', pool: own };
    const pool = db.latePoolOf(address);
    if (!pool) return null;
    const rows = db.lateFor(pool, L.looksKept);
    if (!rows.length) return null;
    const at = rows[rows.length - 1].at;
    return { state: 'done', pool, at, fresh: now() - Date.parse(at) < L.refreshHours * 3_600_000, look: lateDoc(rows) };
  }

  // A launch that had a look of its own, in a few fields: for a pool whose page is no longer kept.
  function brief(pool) {
    const p = db.poolGet(pool);
    const looks = db.raw.prepare("SELECT stage, at, status, reason, checks FROM screens WHERE pool = ? AND stage IN ('t0', 't30') ORDER BY at").all(pool)
      .map((l) => { let checks = {}; try { checks = JSON.parse(l.checks); } catch { /* shown without its reason */ } return { ...l, checks }; });
    if (!p || !looks.length) return null;
    const said = looks.find((l) => l.status === 'flagged') ?? looks.find((l) => l.stage === 't0') ?? looks[0];
    const graded = db.outcomesFor(pool, cfg.outcomes.version).filter((o) => o.class !== 'missed');
    const last = graded[graded.length - 1] ?? null;
    return { pool, mint: p.mint, name: tokenName(p.name), dex: p.dex, created_at: p.created_at, status: said.status, why: whyOf(said),
      flagged_min: said.status === 'flagged' ? minutesIn(p.created_at, said.at) : null,
      outcome: last ? { horizon: last.horizon, class: last.class, cause: last.cause ?? null } : null };
  }

  // One pool as CoinGecko lists it, from a row of either the token's list of pools or a read of the pool itself.
  const poolOf = (d) => {
    const a = d?.attributes;
    if (typeof a?.address !== 'string') return null;
    return { address: a.address, dex: d.relationships?.dex?.data?.id ?? null, created_at: a.pool_created_at ?? null, reserve_usd: num(a.reserve_in_usd), name: a.name ?? null,
      base: strip(d.relationships?.base_token?.data?.id), quote: strip(d.relationships?.quote_token?.data?.id),
      tx_h24: a.transactions?.h24 ?? null, sus_report: a.community_sus_report ?? null,
      sentiment_up_pct: num(a.sentiment_vote_positive_percentage), sentiment_down_pct: num(a.sentiment_vote_negative_percentage) };
  };
  // A token's pools (the first page: the 20 with the most trading). A 404 is CoinGecko saying it knows no such token.
  // Anything else that is not an answer is a failure, never "nothing there".
  async function poolsOf(mint) {
    const r = await cg.tokenPools(network, mint);
    if (!r.ok) return r.status === 404 ? { ok: true, known: false, rows: [] } : { ok: false };
    if (!Array.isArray(r.body?.data)) return { ok: false };
    return { ok: true, known: true, rows: r.body.data.map(poolOf).filter(Boolean) };
  }
  // One pool by its own address. { ok: true, row: null } when CoinGecko knows no such pool.
  async function poolAt(address) {
    const r = await cg.poolsMulti(network, [address]);
    if (!r.ok) return r.status === 404 ? { ok: true, row: null } : { ok: false };
    if (!Array.isArray(r.body?.data)) return { ok: false };
    return { ok: true, row: r.body.data.find((d) => d?.attributes?.address === address) ?? null, at: iso() };
  }

  // Read one address now. Every answer is one of:
  //   { state: 'page', pool }       it has a page of its own after all
  //   { state: 'done', pool, look } read, and kept
  //   { state: 'none', why }        nothing to read: not listed, still on a launchpad, too new, ...
  //   { state: 'refused', why }     the day's allowance or the call budget is used up
  //   { state: 'failed', why }      a read failed; asking again later may work
  async function read(address) {
    if (typeof address !== 'string' || !ADDRESS.test(address)) return { state: 'none', why: 'not-an-address' };
    if (cfg.knownQuotes[address]) return { state: 'none', why: 'quote-coin' };
    if (cg.calls() >= (cfg.budget.looksStop ?? Infinity)) return { state: 'refused', why: 'budget' };
    const day = iso().slice(0, 10);
    // Two counts a day. Asking at all costs two or three calls; a full read costs ten or more. Each has its own
    // allowance, so a flood of addresses that lead nowhere cannot use up the day's reads.
    if (!db.bumpDay('late-ask', day, L.asksPerDay).allowed) return { state: 'refused', why: 'daily-limit' };
    try {
      // 1. Is it a token, or one of a token's pools?
      let mint = address, asked = null;
      let pools = await poolsOf(address);
      if (!pools.ok) return { state: 'failed', why: 'coingecko' };
      if (!pools.rows.some((r) => r.base === address)) {
        const p = await poolAt(address);
        if (!p.ok) return { state: 'failed', why: 'coingecko' };
        // No pool at that address. A token CoinGecko lists only as the money side of other tokens' pools has nothing to read.
        if (!p.row) return pools.rows.length ? { state: 'none', why: 'no-readable-pool', name: null } : { state: 'none', why: 'not-listed' };
        asked = { ...poolOf(p.row), attrs: p.row.attributes, at: p.at };
        mint = asked.base;
        if (typeof mint !== 'string' || !ADDRESS.test(mint)) return { state: 'none', why: 'not-listed' };
        if (cfg.knownQuotes[mint]) return { state: 'none', why: 'quote-coin' }; // a pool of SOL against a dollar coin, say
        pools = await poolsOf(mint);
        if (!pools.ok) return { state: 'failed', why: 'coingecko' };
      }

      // 2. Which pool to read.
      //    A pasted pool: that pool.
      //    A pasted token: its first pool, because the checks are about the launch. When the list of its pools is
      //    full, older pools may be missing from it, so the first one cannot be told; then the pool holding the most
      //    money is read, and the checks about first buyers are left unread (lateRules).
      const curve = (r) => cfg.discovery.excludeDexes.includes(r.dex);
      const ms = (r) => Date.parse(r.created_at);
      const own = pools.rows.filter((r) => r.base === mint);
      const usable = own.filter((r) => cfg.knownQuotes[r.quote] && !curve(r) && ADDRESS.test(r.address) && Number.isFinite(ms(r)));
      const listFull = pools.rows.length >= POOLS_PAGE;
      const earliest = [...usable].sort((a, b) => ms(a) - ms(b))[0] ?? null;
      // The first of all its pools, whatever it is priced in. A token that launched against some other coin has a
      // first pool we cannot read, and its first buyers are there, not in the first pool we can.
      const earliestAny = own.filter((r) => !curve(r) && Number.isFinite(ms(r))).sort((a, b) => ms(a) - ms(b))[0] ?? null;
      const biggest = [...usable].sort((a, b) => (b.reserve_usd ?? 0) - (a.reserve_usd ?? 0))[0] ?? null;
      const name = tokenName((asked ?? earliest ?? own[0])?.name ?? null);
      let pick;
      if (asked) {
        if (curve(asked)) return { state: 'none', why: 'launchpad-pool', name };
        if (!cfg.knownQuotes[asked.quote] || !Number.isFinite(ms(asked))) return { state: 'none', why: 'no-readable-pool', name };
        pick = asked;
      } else {
        pick = listFull ? biggest : earliest;
        // Launchpad pools and nothing else: the sale is still on. Other pools, none of them readable: not the same thing.
        if (!pick) return { state: 'none', why: own.length && own.every(curve) ? 'on-launchpad' : 'no-readable-pool', name };
      }
      const firstOnList = !listFull && earliestAny?.address === pick.address;
      // An older pool of the token on the list: this one is not its first. With neither, the list cannot say.
      const olderListed = !!earliestAny && earliestAny.address !== pick.address && ms(earliestAny) < ms(pick);
      const looked = db.lookedPool(pick.address);
      if (looked) return { state: 'page', pool: looked };
      const ageSec = (now() - ms(pick)) / 1000;
      if (ageSec < L.minAgeSec) return { state: 'none', why: 'too-new', name };

      // 3. The pool's money now, then everything a first look reads.
      let attrs = asked?.attrs ?? null, readAt = asked?.at ?? null;
      if (!attrs) {
        const p = await poolAt(pick.address);
        if (!p.ok || !p.row) return { state: 'failed', why: 'coingecko' };
        attrs = p.row.attributes; readAt = p.at;
      }
      if (attrs.launchpad_details && attrs.launchpad_details.completed === false) return { state: 'none', why: 'on-launchpad', name };
      if (!db.bumpDay('late', day, L.perDay).allowed) return { state: 'refused', why: 'daily-limit' };
      const ref = { pool: pick.address, mint, quote_mint: pick.quote, dex: pick.dex, name: pick.name, created_at: pick.created_at };
      // The token's pools, cut down as the watching keeps them. A launchpad sale comes before the pool it feeds, so a
      // launchpad pool that opened after this one is some later listing of an old token, and is left out.
      const cut = { ok: true, pools: pools.rows.filter((x) => !(curve(x) && ms(x) > ms(pick)))
        .map((x) => ({ address: x.address, dex: x.dex, created_at: x.created_at, reserve_usd: x.reserve_usd, tx_h24: x.tx_h24,
          sus_report: x.sus_report, sentiment_up_pct: x.sentiment_up_pct, sentiment_down_pct: x.sentiment_down_pct })) };
      const packet = await logger.snapshot(ref, 'late', attrs, readAt, { pools: cut, curvePages: L.curvePages, curvePagesPerDay: L.curvePagesPerDay, traceBudgetMs: L.traceBudgetMs });
      const { facts, result, removals, launchPool } = judgeLate(packet, cfg, version.screener, { launchPool: firstOnList });

      // 4. The first hour's price, for the chart. One call; a failure only costs the chart.
      const created = sec(ms(pick));
      let candles = [];
      const before = Math.min(created + cfg.candles.afterMin * 60, sec(now()) - 5);
      const oh = await cg.ohlcv(network, ref.pool, 'minute', { aggregate: 1, limit: cfg.candles.limit, before_timestamp: before, currency: 'usd', token: 'base' });
      const kept = oh.ok ? candleRows(oh.body?.data?.attributes?.ohlcv_list, created, { spanSec: cfg.candles.afterMin * 60 }) : null;
      // `to`: the second up to which the candles are whole, so a minute with no candle before it had no trade. The
      // newest minutes may not be listed yet, so for a young pool it stops a margin short of now.
      const to = Math.min(created + cfg.candles.afterMin * 60, sec(now()) - (cfg.candles.settleSec ?? 180));
      if (kept?.rows.length) candles = [{ series: cfg.candles.series, ...(kept.dropped ? {} : { to }), rows: kept.rows.map((x) => [x[0], x[1], x[4]]) }];

      const look = { stage: 'late', at: packet.at, status: result.status, reason: result.reason, checks: result.checks, facts };
      const top10 = num(facts.baseline?.top10_pct);
      const view = { ...lookView(look, ref.created_at), holders: num(facts.baseline?.holders), top10: top10 === null ? null : top10 / 100 };
      const ti = packet.token_info;
      const first = packet.trades?.first ?? null;
      // Another pool of the token that holds more than the one read, by CoinGecko's own figure for each.
      // Only worth saying when that pool holds real money: two dead pools are not "more" and "less".
      const other = biggest && biggest.address !== pick.address && (biggest.reserve_usd ?? 0) >= cfg.graduateFloorUsd
        && (biggest.reserve_usd ?? 0) > (pick.reserve_usd ?? num(attrs.reserve_in_usd) ?? 0) ? biggest.address : null;
      const doc = {
        late: true, pool: ref.pool, mint, name, pair: ref.name, dex: ref.dex, created_at: ref.created_at, exported_at: packet.at, version: version.screener,
        status: result.status, reason: result.status === 'flagged' ? result.reason : null, why: view.why, flagged_min: null,
        looks: [view], born: bornView(facts), liquidity: liquidityView(facts), outcomes: [],
        tape: first && !first.error ? tapeOf(first.rows, created * 1000, mint) : [], tape_whole: first ? !first.truncated && !first.error : null,
        candles, image: ti && !ti.is_nsfw ? safeTokenImage(ti.image_url) : null,
        kind: null, like: null, like_rest: null, record_since: null,
        maker: makerView(facts), buyers: launchPool ? buyersView(facts) : null, limit_early: cfg.screener.earlyBuyersMaxShare, same_name: 1,
        // The token's own pools on CoinGecko's list, launchpad sales left out; whether that list was full; whether the
        // pool read is its first; and a bigger pool, if the one read is not the biggest.
        pools_listed: own.filter((r) => !curve(r)).length, list_full: listFull, launch_pool: launchPool, first_pool: launchPool ? 'yes' : olderListed ? 'no' : 'unknown',
        asked_pool: !!asked, other_pool: other, removals,
      };
      db.latePut({ pool: ref.pool, mint, at: packet.at, doc });
      log(`late ${ref.name ?? ref.pool} -> ${result.status}${result.reason ? ` (${result.reason})` : ''}`);
      return { state: 'done', pool: ref.pool, look: lateDoc(db.lateFor(ref.pool, L.looksKept)), facts };
    } catch (e) {
      if (e instanceof BudgetError) return { state: 'refused', why: 'budget' };
      // The address is left out, and taken out of the error's own words: it may be somebody's wallet.
      log(`late read failed: ${String(e?.message ?? e).replaceAll(address, '<address>')}`);
      return { state: 'failed', why: 'error' };
    }
  }

  return { find, brief, read };
}
