#!/usr/bin/env node
// Builds the static site from the collector's store. It only reads the store, and it makes no network calls.
//   node site/build.mjs [path/to/store.db] [--out site/dist] [--api api] [--noindex]
// --api: where the served site answers a pasted address that has no page (src/serve.mjs). Without it the pages only
// know what was built.
// Every number on the pages is counted here from what the logger stored. Nothing is estimated or filled in.
import { mkdirSync, writeFileSync, copyFileSync, rmSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { openDb } from '../src/db.mjs';
import { CONFIG } from '../src/config.mjs';
import { buildCard, wilson } from '../src/card.mjs';
import { CHECK_ORDER } from '../src/screener.mjs';
import { lateDoc } from '../src/late.mjs';
import { kindOf, firstHour, cohortStats } from './cohort.mjs';
import { lookView, bornView, liquidityView, makerView, buyersView, tapeOf, whyOf, safeTokenImage, tokenName, minutesIn as minutesBetween } from '../src/view.mjs';
import { layout, landingPage, boardPage, reportPage, judgePage, launchShell, walletShell, notFoundShell, aboutChecks, agentsPage } from './pages.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const flag = (name, dflt) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : dflt; };
const TAKES_VALUE = new Set(['--out', '--api', '--cards']);
const storePath = resolve(args.find((a, i) => !a.startsWith('--') && !(i > 0 && TAKES_VALUE.has(args[i - 1]))) ?? 'data/longtail.db');
// --single: one self-contained page plus one data file, for a preview where links between files do not work.
const SINGLE = args.includes('--single');
const out = resolve(flag('--out', join(here, SINGLE ? 'dist-preview' : 'dist')));
const API = SINGLE ? null : flag('--api', null);
if (!existsSync(storePath)) { console.error(`No store at ${storePath}`); process.exit(1); }

const db = openDb(storePath);
const q = (sql, ...p) => db.raw.prepare(sql).all(...p);
const json = (s, dflt = null) => { try { return JSON.parse(s); } catch { return dflt; } };
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const verKey = (v) => String(v).replace(/^v/, '').split('.').map((x) => Number(x) || 0);
const byVersion = (a, b) => { const x = verKey(a), y = verKey(b); for (let i = 0; i < Math.max(x.length, y.length); i++) { if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0); } return 0; };
const HORIZONS = CONFIG.outcomes.horizons.map((h) => h.id);
// The board lists a launch as through only after its 30-minute look, and only if at least this share of the money
// it had at our first look is still in the pool then. This is a rule of the board. It is not one of the checks.
const BOARD_KEEP = 0.5;
const OV = CONFIG.outcomes.version;

// ---------- when this export was made: the last thing the logger wrote, never the clock of the machine building the site
const lastTick = q('SELECT MAX(at) AS at FROM ticks')[0]?.at ?? q('SELECT MAX(at) AS at FROM screens')[0]?.at;
if (!lastTick) { console.error('The store has no looks in it yet.'); process.exit(1); }
const exportedMs = Date.parse(lastTick);
const since = (hours) => new Date(exportedMs - hours * 3_600_000).toISOString();
const firstSeen = q('SELECT MIN(first_seen_at) AS at FROM pools')[0]?.at ?? null;

// ---------- every launch we looked at
const pools = new Map(q('SELECT * FROM pools').map((p) => [p.pool, p]));
const looksBy = new Map(), outcomesBy = new Map();
// A day-three look is the judge's reading of a launch that lasted. It is kept apart: every count on the site is made
// from the looks at the launch itself.
const deepBy = new Map();
for (const s of q('SELECT pool, stage, at, screener_version, status, reason, checks, facts FROM screens ORDER BY at')) {
  if (s.stage !== 't0' && s.stage !== 't30') { deepBy.set(s.pool, { stage: s.stage, at: s.at, version: s.screener_version, status: s.status, reason: s.reason, checks: json(s.checks, {}), facts: json(s.facts, {}) }); continue; }
  if (!looksBy.has(s.pool)) looksBy.set(s.pool, []);
  looksBy.get(s.pool).push({ stage: s.stage, at: s.at, version: s.screener_version, status: s.status, reason: s.reason, checks: json(s.checks, {}), facts: json(s.facts, {}) });
}
// A card is a forecast of the last reading (day seven). One written at or after that reading was due is not a
// forecast, and is never shown or counted.
const LAST = CONFIG.outcomes.horizons[CONFIG.outcomes.horizons.length - 1];
// Nor is one for a launch the site does not grade standing at the judge's own reading (a grade set right says the
// money had already gone): the judge reads launches that lasted, and that one had not.
const cardFor = (s) => { const c = judgeBy.get(s.pool) ?? null;
  return c && Date.parse(c.at) < Date.parse(s.created_at) + LAST.min * 60_000 && (outcomesBy.get(s.pool) ?? []).some((x) => x.horizon === CONFIG.judge.reading && x.class === 'standing') ? c : null; };
// ---------- the judge's cards (src/judge.mjs), from their own small store. --cards names it; with none there are no cards.
// A card is the judge's call on a launch still standing at day three, made by a language model from the day-three look.
const cardsPath = flag('--cards', existsSync('data/judge.db') ? 'data/judge.db' : null);
const judgeBy = new Map();
if (cardsPath && existsSync(cardsPath)) {
  const cdb = new DatabaseSync(resolve(cardsPath), { readOnly: true });
  for (const c of cdb.prepare('SELECT pool, reading, version, at, model, call, plain_rule, confidence, reasons, reads FROM cards WHERE version = ? AND reading = ? ORDER BY at').all(CONFIG.judge.version, CONFIG.judge.reading)) {
    judgeBy.set(c.pool, { reading: c.reading, version: c.version, at: c.at, model: c.model, call: c.call, plain_rule: c.plain_rule, confidence: c.confidence, reasons: json(c.reasons, []), reads: json(c.reads, []) });
  }
  cdb.close();
}

// ---------- the watch: pools read on Solana between their looks (src/watch.mjs). An older store has none.
const hasWatch = q("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'watch'").length > 0;
const watchBy = new Map(hasWatch ? q('SELECT * FROM watch').map((w) => [w.pool, w]) : []);
const minsFrom = (a, b) => { const x = Date.parse(a), y = Date.parse(b); return Number.isFinite(x) && Number.isFinite(y) ? (y - x) / 60_000 : null; };
// What the watch saw of one pool, in minutes since the pool opened. gone_min: the pass that found half or more of the
// liquidity and the money gone; prev_min: the pass before it, when they were still there.
function watchView(pool) {
  const w = watchBy.get(pool);
  if (!w) return null;
  return { from_min: minsFrom(w.created_at, w.started_at), reads: w.reads, last_min: w.last_at ? minsFrom(w.created_at, w.last_at) : null,
    gone_min: w.gone_at ? minsFrom(w.created_at, w.gone_at) : null, prev_min: w.gone_at ? minsFrom(w.created_at, w.last_at ?? w.started_at) : null,
    lp: num(w.gone_at ? w.gone_lp : w.last_lp), money: num(w.gone_at ? w.gone_money : w.last_money), ended: w.ended_why ?? null };
}

// ---------- what the pool held on Solana at each look
// A grade is read from CoinGecko's figure for the money in a pool. That figure moves when the pool trades. When the
// liquidity is taken out of a pool and nobody trades in it again, the figure stays where it was, and the launch reads
// as still standing or gone quiet. Each look also reads the pool's money on Solana itself. So: when the second look
// found a tenth or less of what the first look found there, every later grade that says otherwise is set right here.
// The stored grade is never changed; the pages say how many were set right this way.
function goneOnChain(pool) {
  const looks = looksBy.get(pool) ?? [];
  const found = [];
  // The watch: the pass that found half or more of the liquidity and the money gone. Emptied when a tenth or less of
  // the money was left; otherwise half or more was taken out and some is left.
  const w = watchBy.get(pool);
  if (w?.gone_at) {
    const left = num(w.gone_money) ?? num(w.gone_lp) ?? 0;
    found.push({ at: w.gone_at, ratio: left, cls: left <= CONFIG.outcomes.emptiedRatio ? 'emptied' : 'pulled', cause: 'pulled', first_remove_min: null, by_maker: null, by: 'watch' });
  }
  const a = looks.find((l) => l.stage === 't0'), b = [...looks].reverse().find((l) => l.stage === 't30');
  const L0 = a?.facts?.liquidity, L = b?.facts?.liquidity;
  const m0 = num(L0?.pool_money_onchain_usd), m1 = num(L?.pool_money_onchain_usd);
  if (a && b && m0 !== null && m1 !== null && m0 > 0 && m1 / m0 <= CONFIG.outcomes.emptiedRatio) {
    // Taken out as liquidity, by what Solana and the liquidity events say; otherwise how it went is not known.
    const taken = (num(L.removed_share) !== null && L.removed_share >= CONFIG.outcomes.pulledShare) || (L.lp_outstanding === false && L0.lp_outstanding === true) || L.pool_liquidity_zero === true;
    found.push({ at: b.at, ratio: m1 / m0, cls: 'emptied', cause: taken ? 'pulled' : 'unread', first_remove_min: num(L.first_remove_min), by_maker: L.removed_by_maker ?? null, by: 'look' });
  }
  // oldest first: a grade is set against the newest of them that came before it
  return found.sort((x, y) => (x.at < y.at ? -1 : 1));
}
const STILL = new Set(['standing', 'quiet', 'dumped', 'unknown', 'delisted']);
const setRight = new Map(); // "horizon" -> how many grades were set right from the Solana read
const goneCache = new Map();
const goneFor = (pool) => { if (!goneCache.has(pool)) goneCache.set(pool, goneOnChain(pool)); return goneCache.get(pool); };
// One grade, set right when the second look had already found the money gone. "fixed" says what the stored grade was.
function graded(pool, o) {
  // The Solana read taken with the grade itself (kept beside it by the grader, once the watch is running).
  const c = o.detail?.onchain;
  const here = c && typeof c.lp === 'number' && c.lp <= CONFIG.watch.goneShare && (c.money === null || c.money === undefined || c.money <= CONFIG.watch.goneShare)
    ? { at: o.at, ratio: c.money ?? c.lp, cls: (c.money ?? c.lp) <= CONFIG.outcomes.emptiedRatio ? 'emptied' : 'pulled', cause: 'pulled', first_remove_min: null, by_maker: null, by: 'grade' } : null;
  // The read taken with the grade is the most direct, and decides alone when there is one: the money gone, or still
  // there (or back). Without it, the newest earlier sign decides. A second look's read does not reach past the hour
  // for a launch graded standing: five trades in the last hour say the pool is alive, whatever it held at minute 30.
  const earlier = goneFor(pool).filter((f) => f.at <= o.at && !(f.by === 'look' && o.horizon !== 'h1' && o.class === 'standing'));
  const g = c && typeof c.lp === 'number' ? here : earlier[earlier.length - 1] ?? null;
  if (!g || !STILL.has(o.class)) return o;
  const pulls = o.detail?.pulls ?? (g.first_remove_min !== null ? { removes: null, removed_usd: null, first_remove_min: g.first_remove_min, by_maker: g.by_maker } : undefined);
  return { ...o, class: g.cls, cause: g.cause, money_ratio: g.ratio, fixed: o.class, fixed_by: g.by, detail: { ...o.detail, ...(pulls ? { pulls } : {}) } };
}
for (const o of q('SELECT * FROM outcomes WHERE version = ?', OV)) {
  if (!outcomesBy.has(o.pool)) outcomesBy.set(o.pool, []);
  const fixed = graded(o.pool, { horizon: o.horizon, at: o.at, class: o.class, cause: o.cause, money_ratio: num(o.money_ratio), price_ratio: num(o.price_ratio), late: !!o.late, detail: json(o.detail, {}) });
  if (fixed.fixed) setRight.set(o.horizon, (setRight.get(o.horizon) ?? 0) + 1);
  outcomesBy.get(o.pool).push(fixed);
}
// The report card reads its rows from the store. The same grades, set right the same way.
function* rightRows(rows, horizon) {
  for (const r of rows) {
    const o = (outcomesBy.get(r.pool) ?? []).find((x) => x.horizon === horizon);
    yield o?.fixed ? { ...r, class: o.class, cause: o.cause, money_ratio: o.money_ratio, detail: JSON.stringify(o.detail) } : r;
  }
}
for (const list of outcomesBy.values()) list.sort((a, b) => HORIZONS.indexOf(a.horizon) - HORIZONS.indexOf(b.horizon));
const hasCandles = q("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'candles'").length > 0;
// From each stored candle the site takes the minute, its opening price and its closing price. Nothing else of the
// candles is published. `to` is the site's own: the second up to which the record is whole, so that a minute with no
// candle before it had no trade. The record was asked for up to afterMin minutes in, and its newest minutes may not
// have been listed yet when it was read, so `to` is the earlier of the two, less a margin. It is left out when the
// launch's start is not given, and when the record carries a note (rows were dropped from it).
const wholeTo = (r, created) => { const at = Date.parse(r.at) / 1000;
  return r.note || !Number.isFinite(at) || !Number.isFinite(created) ? null : Math.floor(Math.min(at - CONFIG.candles.settleSec, created + CONFIG.candles.afterMin * 60)); };
const candlesFor = (pool, created = NaN) => (hasCandles ? q('SELECT series, at, note, rows FROM candles WHERE pool = ?', pool)
  .map((r) => ({ series: r.series, ...(wholeTo(r, created) !== null ? { to: wholeTo(r, created) } : {}), rows: json(r.rows, []).filter((x) => Array.isArray(x) && x.length >= 5).map((x) => [x[0], x[1], x[4]]) })).filter((c) => c.rows.length) : []);

// The token's picture, as the market-data provider lists it. Kept only from its own image hosts, and never for a
// token it marks as not safe for work. A later look's picture replaces an earlier one.
const imageBy = new Map();
for (const r of q('SELECT pool, packet FROM snapshots ORDER BY id')) {
  let ti = null;
  try { ti = JSON.parse(gunzipSync(r.packet).toString('utf8')).token_info; } catch { continue; }
  if (!ti) continue;
  if (ti.is_nsfw) { imageBy.set(r.pool, null); continue; }
  const img = safeTokenImage(ti.image_url);
  if (img) imageBy.set(r.pool, img);
}
// The first hour's price as a shape for a row: up to 31 heights from 0 to 100, and where the hour ended against
// where it began. The highest minute is always one of the points.
// `until`: the minute the money was taken out, when known. Prices after it mean nothing and are left out, and so is
// the minute it happened in, whose last trade can come after the removal.
function sparkFor(pool, created, until = null) {
  const c = candlesFor(pool).find((x) => x.series === 'm1');
  if (!c) return null;
  const t0 = Date.parse(created) / 1000;
  const pts = c.rows.map((r) => ({ m: (r[0] - t0) / 60, o: Number(r[1]), c: Number(r[2]) })).filter((p) => Number.isFinite(p.m) && p.o > 0 && p.c > 0 && p.m >= -1 && p.m <= 61 && (until === null || p.m + 1 <= until)).sort((a, b) => a.m - b.m);
  if (pts.length < 5) return null;
  // 1x is the first trade, unless the pool opened far below its price: then it is the price after the first minute (as on the cards).
  const far = pts[0].c / pts[0].o > 20;
  const vals = far ? pts.map((p) => p.c) : [pts[0].o, ...pts.map((p) => p.c)], max = Math.max(...vals), N = 30;
  const at = [...new Set(Array.from({ length: N + 1 }, (_, i) => Math.round((i * (vals.length - 1)) / N)))];
  const peak = vals.indexOf(max);
  if (!at.includes(peak)) { const near = at.reduce((a, b) => (Math.abs(b - peak) < Math.abs(a - peak) ? b : a)); if (near !== 0 && near !== vals.length - 1) at[at.indexOf(near)] = peak; else { at.push(peak); at.sort((a, b) => a - b); } }
  return { v: at.map((i) => Math.round((vals[i] / max) * 100)), e: Number((vals[vals.length - 1] / vals[0]).toPrecision(3)) };
}

// Was the money taken out, at any reading? And the minute the first of it left, when that came after the first look.
// The record keeps the minute of a pool's first removal of any size. When that one came before the first look, the
// minute of the pull itself is not on record, and nothing is timed from it.
const wasPulled = (s) => (outcomesBy.get(s.pool) ?? []).some((o) => o.cause === 'pulled' || o.class === 'pulled');
const pulledAfterLook = (s) => { const m = removedAt(s); return wasPulled(s) && m !== null && s.first_look_min !== null && m > s.first_look_min ? m : null; };
const removedAt = (s) => (outcomesBy.get(s.pool) ?? []).map((o) => o.detail?.pulls?.first_remove_min).find((m) => typeof m === 'number' && m > 0) ?? null;
const minutesIn = (p, at) => minutesBetween(p.created_at, at);
// One launch, from every look we took at it, whichever version of the checks took each one.
//   status        what the first look said, or "flagged" if any look flagged it. This is what the report card grades.
//   board_status  the least good thing any look said: flagged, then couldn't read everything, then passed.
//   place         where it sits on the board (see BOARD_KEEP).
// A launch's address becomes a file name and a link, so only letters and digits are taken: nothing that could name another folder.
const ADDRESS = /^[A-Za-z0-9]{20,60}$/;
const WAIT_MIN = 65; // the 30-minute look is taken 30 to 60 minutes after the first one; past this it was missed
const SETTLED_LATER = ['linked_buyers']; // checks a later look can finish for an earlier one (see summary)
function summary(pool) {
  const p = pools.get(pool), looks = looksBy.get(pool) ?? []; // oldest first
  if (!p || !looks.length || !ADDRESS.test(pool)) return null;
  const first = looks.find((l) => l.stage === 't0') ?? looks[0], last = looks[looks.length - 1];
  const t30 = [...looks].reverse().find((l) => l.stage === 't30') ?? null;
  const flaggedAt = looks.find((l) => l.status === 'flagged') ?? null;
  // What we said is what the first look said, which is also what the report card grades. A later look can add a flag.
  // It never turns "couldn't read everything" into a pass.
  const said = flaggedAt ?? first;
  const why = whyOf(said);
  const unreadIn = (l) => CHECK_ORDER.filter((c) => l.checks[c]?.state === 'unread');
  // One check is about something that cannot change after the launch: who paid for the first buyers' wallets. When the
  // first look ran out of time on it and a later look finished the same tracing, it has been read. Every other check
  // left unread at any look stays unread on the board: what a later look sees can have changed since the launch.
  // Read at the later look: a pass, or every wallet traced and none of them new enough to have a payer on record.
  // "Not traced" is not a reading.
  const settled = (c) => c?.state === 'pass' || (c?.state === 'na' && c.throwaway === 0);
  const stillUnread = (l) => unreadIn(l).filter((c) => !(SETTLED_LATER.includes(c) && looks.some((m) => m.at > l.at && settled(m.checks[c]))));
  const unsure = looks.find((l) => l.status === 'unknown' && stillUnread(l).length > 0) ?? null;
  const boardStatus = flaggedAt ? 'flagged' : unsure ? 'unknown' : 'passed';

  const m0 = num(first.facts?.real_money_usd), m30 = t30 ? num(t30.facts?.real_money_usd) : null;
  const kept = t30 && t30 !== first && m0 !== null && m0 > 0 && m30 !== null ? m30 / m0 : null;
  const sinceFirst = (exportedMs - Date.parse(first.at)) / 60_000;
  // flagged: failed a check at any look. gone: nothing failed, but under half the money was left at the 30-minute look.
  // wait: no 30-minute look yet, and it can still come. unjudged: that look was missed, or the money could not be
  // compared. through: everything else.
  const place = flaggedAt ? 'flagged' : kept !== null ? (kept < BOARD_KEEP ? 'gone' : 'through') : !t30 && sinceFirst <= WAIT_MIN ? 'wait' : 'unjudged';
  const graded = (outcomesBy.get(pool) ?? []).filter((o) => o.class !== 'missed');
  const latest = graded[graded.length - 1] ?? null;
  return {
    pool, mint: p.mint, name: tokenName(p.name), dex: p.dex, created_at: p.created_at, version: first.version,
    status: said.status, reason: said.status === 'flagged' ? said.reason : null, why, unread: said.status === 'unknown' ? unreadIn(said) : [],
    board_status: boardStatus, board_unread: boardStatus === 'unknown' ? stillUnread(unsure) : [],
    flagged_min: flaggedAt ? minutesIn(p, flaggedAt.at) : null, first_look_min: minutesIn(p, first.at),
    money: num(first.facts?.real_money_usd), held: num(first.facts?.held_onchain), bought: num(first.facts?.first_minute_bought_share),
    // The share the early buyers hold is only a finding when that check came back as a pass or a fail. Unread, it can be an undercount.
    held_read: ['pass', 'fail'].includes(first.checks?.early_buyers?.state),
    born: first.facts?.born?.route ?? null,
    place, kept, had_t30: !!t30,
    outcome: latest ? { horizon: latest.horizon, class: latest.class, cause: latest.cause, money_ratio: latest.money_ratio } : null,
    looks, first, last, said,
  };
}
const all = [...looksBy.keys()].map(summary).filter(Boolean).sort((a, b) => (a.created_at < b.created_at ? 1 : -1));

// ---------- late reads: tokens someone asked about that never had a look of their own. Each gets a page. None is on
// the board, in the feed or on the report card.
// A token read in more than one of its pools is found, by its own address, at its first pool.
const lateDocs = db.latePools().filter((pool) => !looksBy.has(pool)).map((pool) => lateDoc(db.lateFor(pool, CONFIG.late.looksKept)))
  .sort((a, b) => Number(b.launch_pool === true) - Number(a.launch_pool === true));

// ---------- names used by more than one token. Counted over every pool on record, checked or not.
const nameOf = (name) => tokenName(name).trim().toLowerCase();
const mintsByName = new Map();
for (const p of pools.values()) { if (!p.mint || !p.name) continue; const k = nameOf(p.name); if (!mintsByName.has(k)) mintsByName.set(k, new Set()); mintsByName.get(k).add(p.mint); }
const sameName = (s) => mintsByName.get(String(s.name).trim().toLowerCase())?.size ?? 1;

// ---------- the board: the last 24 hours the logger was running
const dayStart = since(24);
const day = all.filter((s) => s.created_at >= dayStart);
const seenDay = q('SELECT admitted, reason, COUNT(*) AS n FROM pools WHERE created_at >= ? GROUP BY 1, 2', dayStart);
const count = (rows, f) => rows.filter(f).reduce((s, r) => s + r.n, 0);
const board = {
  exported_at: lastTick, record_since: firstSeen, window_hours: 24,
  seen: count(seenDay, () => true), checked: day.length,
  too_small: count(seenDay, (r) => !r.admitted && r.reason === 'under-floor'),
  on_curve: count(seenDay, (r) => !r.admitted && r.reason === 'bonding-curve'),
  not_checked_other: count(seenDay, (r) => !r.admitted && r.reason !== 'under-floor' && r.reason !== 'bonding-curve'),
  // Let in, but with no first look on record: reached too late, past the day's limit, or the look failed.
  no_look: Math.max(0, count(seenDay, (r) => !!r.admitted) - day.length),
  flagged: day.filter((s) => s.place === 'flagged').length, gone: day.filter((s) => s.place === 'gone').length, wait: day.filter((s) => s.place === 'wait').length,
  unjudged: day.filter((s) => s.place === 'unjudged').length, through: day.filter((s) => s.place === 'through').length,
  // "Passed every check" means at both looks.
  through_passed: day.filter((s) => s.place === 'through' && s.board_status === 'passed').length, through_unknown: day.filter((s) => s.place === 'through' && s.board_status === 'unknown').length,
  keep: BOARD_KEEP,
};
// A row for the report card says what the first look said. A row for the board also says where the launch sits now.
const watchGone = (s) => { const v = watchView(s.pool); return v && v.gone_min !== null ? v : null; };
const row = (s) => ({ ...(!s.outcome && watchGone(s) ? { wg: Math.max(1, Math.round(watchGone(s).gone_min)), ...((watchGone(s).money ?? watchGone(s).lp ?? 0) > CONFIG.outcomes.emptiedRatio ? { wh: 1 } : {}) } : {}), p: s.pool, n: s.name, d: s.dex, c: s.created_at, i: imageBy.get(s.pool) ?? undefined, q: sparkFor(s.pool, s.created_at, wasPulled(s) ? removedAt(s) : null) ?? undefined, m: s.money, h: s.held_read ? s.held : null, s: s.status, w: s.why, u: s.unread, fm: s.flagged_min, x: sameName(s),
  o: s.outcome ? [s.outcome.horizon, s.outcome.class, s.outcome.cause, s.outcome.money_ratio] : null });
// What the first look read about how a launch was put together. mk: the maker wallet's earlier pools on record and the
// pools it is on record taking money out of. pad: a launchpad made the pool once its sale ended. by: how many of the
// biggest first-minute buyers had been first into five or more earlier launches, of how many checked; only once the
// record held enough earlier launches to say (the same floor the launch page uses).
const SERIAL_RECORD_MIN = 50;
const structureOf = (s) => {
  const f = s.first.facts, m = makerView(f), b = buyersView(f);
  const by = b && b.checked > 0 && b.pools_in_record >= SERIAL_RECORD_MIN && b.seen_5 !== null ? [b.seen_5, b.checked] : null;
  return { mk: m && m.pools_before !== null ? [m.pools_before, m.pulls_before ?? 0] : null, who: m?.w ?? null, pad: !m && f?.born?.route === 'curve', by, serial: by ? by[0] / by[1] : null };
};
const boardRow = (s) => { const st = structureOf(s); return { ...row(s), s: s.board_status, u: s.board_unread, g: s.place, k: s.kept, t: s.had_t30,
  // e: what the first look read on who can empty the pool. f: the checks that failed, at the look that said the most.
  e: s.first.checks?.liquidity_pullable?.state ?? null, f: CHECK_ORDER.filter((c) => s.said.checks?.[c]?.state === 'fail'),
  // mk, pd, by: who made the pool and how many of the first buyers checked were regulars (see structureOf)
  ...(st.mk ? { mk: st.mk } : {}), ...(st.pad ? { pd: 1 } : {}), ...(st.by ? { by: st.by } : {}) }; };
// Launches lists only what no check flagged: flagged launches are a count there.
const boardRows = day.filter((s) => s.place !== 'flagged').map(boardRow);
// What the Launches page lists when there are any: the day's launches nobody can empty, flagged for something else or
// not. Launches one wallet can empty are nearly all gone within the day, so they are a count there.
const cantRows = day.filter((s) => s.first.checks?.liquidity_pullable?.state === 'pass').map(boardRow);
// The screener lists every launch read in the day, newest first. The one-page preview carries only the launches it
// has a file for, so it lists those.
const screenRows = SINGLE ? (() => { const has = new Set([...boardRows, ...cantRows].map((r) => r.p)); return day.filter((s) => has.has(s.pool)).map(boardRow); })() : day.map(boardRow);

// ---------- one launch to open the page with: the biggest pool we flagged in that day that then lost its money
const emptied = day.filter((s) => s.status === 'flagged' && s.outcome?.class === 'emptied' && s.money !== null && s.flagged_min !== null && s.flagged_min < 15);
// ...and whose first hour has enough minutes on record to draw: a pool emptied in its third minute leaves an empty chart.
const drawn = (s) => (candlesFor(s.pool).find((c) => c.series === 'm1')?.rows.length ?? 0) >= 15;
// ...and with the removal inside that hour, late enough for the price to have a shape before it.
const pulledAt = (s) => (outcomesBy.get(s.pool) ?? []).map((o) => o.detail?.pulls?.first_remove_min).find((m) => typeof m === 'number') ?? null;
const plainStory = (s) => { const m = pulledAt(s); return s.reason === 'liquidity-pullable' && s.outcome?.cause === 'pulled' && drawn(s) && m !== null && m >= 10 && m <= 50; };
const hasPast = (s) => (s.first.facts?.maker_record?.pulls_before ?? 0) >= 1;
const hero = emptied.sort((a, b) => Number(plainStory(b)) - Number(plainStory(a)) || Number(hasPast(b)) - Number(hasPast(a)) || b.money - a.money)[0] ?? null;

// ---------- the long tail: every pool CoinGecko listed in the last three hours, and what became of each.
// A pool that was checked carries the call the full list gives it, and "gone" when nothing failed but under half
// its money was left at the second look. A flagged one also carries the check it failed. A pool that was not checked
// is "small" when it was under the floor, and "other" for any other reason, a first look still to come included.
const tailStart = since(3);
const callOf = new Map(all.map((s) => [s.pool, { k: s.place === 'gone' ? 'gone' : s.board_status, r: s.place === 'flagged' ? s.reason : null }]));
const tail = q('SELECT pool, real_money_usd, admitted, reason FROM pools WHERE created_at >= ?', tailStart)
  .map((p) => ({ usd: num(p.real_money_usd), ...(p.admitted ? callOf.get(p.pool) ?? { k: 'other' } : { k: p.reason === 'under-floor' ? 'small' : 'other' }) }));

// ---------- the report card, one per version of the checks that has anything graded
const versions = [...new Set(q('SELECT DISTINCT screener_version AS v FROM screens').map((r) => r.v))].sort(byVersion).reverse();
function* onlyRoute(rows, route) { for (const r of rows) { if (json(r.facts, {})?.born?.route === route) yield r; } }
const cards = [];
for (const v of versions) {
  const perHorizon = {};
  for (const h of HORIZONS) {
    const card = buildCard(rightRows(db.cardRows(h, OV, v), h), { horizon: h, screener: v, cfg: CONFIG });
    card.set_right = [...db.cardRows(h, OV, v)].filter((r) => { const age = num(json(r.facts, {})?.age_sec); return age !== null && age <= CONFIG.outcomes.maxFirstLookAgeSec && (outcomesBy.get(r.pool) ?? []).some((x) => x.horizon === h && x.fixed); }).length;
    if (card.all.n > 0) {
      // Like with like. A launch that passes every check has, so far, always come off a launchpad sale, while most
      // flagged launches are pools a wallet made itself. So the same grading is also done on launchpad launches alone.
      const pad = buildCard(onlyRoute(rightRows(db.cardRows(h, OV, v), h), 'curve'), { horizon: h, screener: v, cfg: CONFIG });
      card.launchpad = { flagged: pad.by_result?.flagged?.standing ?? null, passed: pad.by_result?.passed?.standing ?? null, passed_n: pad.by_result?.passed?.n ?? 0 };
      perHorizon[h] = card;
    }
  }
  const span = q("SELECT MIN(at) AS a, MAX(at) AS b, COUNT(*) AS n FROM screens WHERE screener_version = ? AND stage = 't0'", v)[0];
  const graded = Math.max(0, ...Object.values(perHorizon).map((c) => c.all.graded));
  if (Object.keys(perHorizon).length) cards.push({ version: v, from: span.a, to: span.b, looks: span.n, graded, horizons: perHorizon });
}
// The page "Report card" opens on is the newest version of the checks that has anything graded.
const mainCard = cards.find((c) => c.graded > 0) ?? cards[0] ?? null;
const cardFile = (c) => (c === mainCard ? 'report-card.html' : `report-card-${c.version}.html`);
// Recently graded launches for a version's card: what that version said, and what happened.
const cutoff = since(48);
const keepsPage = (s) => s.created_at >= cutoff || s.status !== 'flagged' || s.outcome?.class === 'standing';
const gradedRecent = (version) => all.filter((s) => s.outcome && s.version === version).slice(0, 40).map((s) => ({ ...row(s), ...(!SINGLE && !keepsPage(s) ? { np: true } : {}) }));

// ---------- what happened to launches that got the same first reading (see cohort.mjs). Every launch on record counts.
// A launch's minute record, or null when there is none. A record stored with a note is a read that failed or was
// refused, which says nothing about trading, so it is no record either.
const m1Record = hasCandles ? db.raw.prepare("SELECT rows, note FROM candles WHERE pool = ? AND series = 'm1'") : null;
const m1For = (pool) => { const r = m1Record?.get(pool); return r && !r.note ? json(r.rows, []).filter((x) => Array.isArray(x) && x.length >= 5).map((x) => [x[0], x[1], x[4]]) : null; };
// At six hours: the money gone (emptied, or half taken out), the price down 80% with the money still there, or kept.
// A reading that was missed or could not be graded is no reading, never "gone".
const SIX = { emptied: 'gone', pulled: 'gone', dumped: 'dumped', standing: 'kept', quiet: 'kept' };
const cohortRow = (s) => {
  const p = pools.get(s.pool), six = (outcomesBy.get(s.pool) ?? []).find((o) => o.horizon === 'h6') ?? null;
  const b = s.first.facts?.born;
  const created = Date.parse(p.created_at) / 1000, out = pulledAfterLook(s);
  const m1 = m1For(s.pool), look = Date.parse(s.first.at) / 1000;
  return { kind: kindOf(s.first.checks, s.first.facts), hour: firstHour(m1, created, look, out === null ? null : created + out * 60), kept: s.kept,
    // the same hour read one minute further: with the minute the money left in
    hour_with: out === null ? null : firstHour(m1, created, look, created + out * 60 + 60),
    six: six ? SIX[six.class] ?? null : null, six_removed: six?.cause === 'pulled', maker: b?.maker_is_wallet === true && b.maker ? b.maker : null, cut: out !== null && out <= 61 };
};
const cohortRows = all.map(cohortRow);
const cohorts = cohortStats(cohortRows);
// Of the launches one wallet could empty that stopped trading inside their hour (with a price on both sides): how many
// stopped where the money was taken out.
const stoppedPulled = cohortRows.filter((r) => r.kind === 'pullable' && r.hour && r.hour.stopped_min !== null && Number.isFinite(r.hour.last_price) && r.cut).length;
// The lower count for the same claim: each launch read with the minute its money left in, whose last trade can come
// after the removal. The true share lies between the two.
const withMinute = cohortRows.filter((r) => r.kind === 'pullable').map((r) => r.hour_with ?? r.hour).filter((h) => h && h.stopped_min !== null && Number.isFinite(h.last_price));
const stoppedWithMinute = withMinute.length >= 30 ? { n: withMinute.length, k: withMinute.filter((h) => h.last_price >= 1).length, share: withMinute.filter((h) => h.last_price >= 1).length / withMinute.length } : null;

// ---------- what the whole record shows, for the landing page. Every launch on record counts, dead ones included.
const median = (a) => { const v = [...a].sort((x, y) => x - y); return v.length ? v[Math.floor((v.length - 1) / 2)] : null; };
const GONE = new Set(['emptied', 'pulled']);
const record = all.map((s) => {
  const outs = outcomesBy.get(s.pool) ?? [], six = outs.find((o) => o.horizon === 'h6') ?? null;
  const flaggedAt = s.looks.find((l) => l.status === 'flagged') ?? null, p = pools.get(s.pool);
  // A pool that was no longer listed at six hours is counted, as not standing and not as money gone: leaving it
  // out would flatter the rest. The day-later counts and the report card treat it the same way.
  return { six: six && !['missed', 'unknown'].includes(six.class) ? six : null, look: s.first_look_min, flag: flaggedAt ? minutesIn(p, flaggedAt.at) : null, place: s.place,
    pulled: wasPulled(s), start: wasPulled(s) ? removedAt(s) : null, v: s.version, // start: the minute the first money left a pool that was pulled
    can: s.first.checks?.liquidity_pullable?.state ?? null, // what the first look read on who can take the money out
    // a day on, and what the first two looks read: for the launches nobody can empty (see claims.day)
    // A pool that was no longer listed a day on is counted, as not standing: leaving it out would flatter the rest.
    day: (() => { const o = outs.find((x) => x.horizon === 'h24'); return o && !['missed', 'unknown'].includes(o.class) ? o.class : null; })(),
    kept: s.kept, status: s.first.status, sale: s.first.checks?.curve_holders?.state === 'fail' ? s.first.checks.curve_holders.reason : null,
    // who made the pool and who bought first, as the first look read them: for the counts by launch structure (claims.structure)
    maker: structureOf(s).mk, maker_w: structureOf(s).who, pad: structureOf(s).pad, serial: structureOf(s).serial };
});
const graded6 = record.filter((r) => r.six), gone6 = graded6.filter((r) => GONE.has(r.six.class));
const taken6 = (r) => r.six.cause === 'pulled' || r.six.class === 'pulled';
// Launches whose money was taken out. Timed: the first of it left after the first look, so a flag can be set against it.
// A launch first read more than ten minutes in is left out of the timing, as it is on the report card.
const LATE_LOOK_MIN = CONFIG.outcomes.maxFirstLookAgeSec / 60;
const pulledAll = record.filter((r) => r.pulled && r.start !== null && r.look !== null);
const pulled = pulledAll.filter((r) => r.look <= LATE_LOOK_MIN);
const timed = pulled.filter((r) => r.start > r.look), flaggedFirst = timed.filter((r) => r.flag !== null && r.flag < r.start);
const perMinute = Array(61).fill(0);
for (const r of pulledAll) if (r.start <= 60) perMinute[Math.min(60, Math.floor(r.start))]++;
const claims = {
  launches: record.length, flagged_any: record.filter((r) => r.flag !== null).length,
  six_n: graded6.length, six_gone: gone6.length, six_taken: gone6.filter(taken6).length, six_sold: gone6.filter((r) => !taken6(r) && r.six.cause === 'sold-out').length,
  six_standing: graded6.filter((r) => r.six.class === 'standing').length, six_quiet: graded6.filter((r) => r.six.class === 'quiet').length, six_dumped: graded6.filter((r) => r.six.class === 'dumped').length,
  // No longer listed by CoinGecko at six hours: counted, as not standing. With gone, standing, quiet and dumped it makes up six_n.
  six_delisted: graded6.filter((r) => r.six.class === 'delisted').length,
  timed: timed.length, flagged_first: flaggedFirst.length, not_flagged_in_time: timed.length - flaggedFirst.length, lead_median: median(flaggedFirst.map((r) => r.start - r.flag)),
  // Money had started leaving before the first look, so the pull has no minute on record and nothing is timed from it.
  untimed: pulled.length - timed.length, late_looks: pulledAll.length - pulled.length,
};
// The one check a pull depends on, set against what happened, over every launch with a six-hour grade: the same
// launches as the "gone within six hours" count, so the three groups add up to it. "Pulled" is at any reading.
// Where every liquidity token is burned nobody can pull, so that side is zero by construction: it says the reading
// is consistent, not that the check predicts anything. The launches where the check could not be read are the third
// group, and the pages show them.
{
  const old = record.filter((r) => r.six);
  const can = old.filter((r) => r.can === 'fail'), cant = old.filter((r) => r.can === 'pass'), unread = old.filter((r) => r.can !== 'fail' && r.can !== 'pass');
  claims.split = { n: old.length, can_n: can.length, can_pulled: can.filter((r) => r.pulled).length, cant_n: cant.length, cant_pulled: cant.filter((r) => r.pulled).length,
    unread_n: unread.length, unread_pulled: unread.filter((r) => r.pulled).length };
}
// A day on. Launches one wallet can pull are nearly all gone by then. The rest are pools nobody can pull, which is not
// the same as safe: most of them are sold down to nothing by their own holders, and the pages say so. Each group
// below is something read at the first look or the second look, with how many of its launches were still standing a
// day after the pool opened ({ n, k }). Every launch with a one-day grade counts.
// Two groups an earlier version showed are left out on purpose. "A bigger pool" and "the creator bought in" turned
// out to be one pattern, a creator who bought most of their own launchpad sale, repeated under a handful of names;
// counted once per name they sat at the baseline.
{
  const D = record.filter((r) => r.day);
  const grp = (rows) => ({ n: rows.length, k: rows.filter((r) => r.day === 'standing').length });
  const cant = D.filter((r) => r.can === 'pass'), has = (v) => v !== null && v !== undefined;
  claims.day = { n: D.length, can: grp(D.filter((r) => r.can === 'fail')), cant: grp(cant), cant_gone: cant.filter((r) => GONE.has(r.day)).length,
    kept: grp(cant.filter((r) => has(r.kept) && r.kept >= BOARD_KEEP)), lost: grp(cant.filter((r) => has(r.kept) && r.kept < BOARD_KEEP)),
    other_held: grp(cant.filter((r) => r.sale === 'curve-one-wallet')),
    passed: grp(cant.filter((r) => r.status === 'passed')), flagged: grp(cant.filter((r) => r.status === 'flagged')),
    never_flagged: grp(cant.filter((r) => r.place === 'through')) };
  // By how the launch was put together, over every launch a day old, pullable or not: who made the pool, and how
  // many of its biggest first-minute buyers were regulars. Each is { n, k }: launches, and still trading a day later.
  const ser = D.filter((r) => r.serial !== null);
  claims.structure = { n: D.length,
    maker_pulled: grp(D.filter((r) => r.maker && r.maker[1] > 0)), maker_clean: grp(D.filter((r) => r.maker && r.maker[0] > 0 && r.maker[1] === 0)),
    // a wallet with a pull on record is counted once, as one that had pulled, whether or not it had a pool of its own before
    maker_first: grp(D.filter((r) => r.maker && r.maker[0] === 0 && r.maker[1] === 0)), pad: grp(D.filter((r) => r.pad)),
    // the launches from wallets that had pulled before are many launches from far fewer wallets, and the page says how many
    maker_pulled_wallets: new Set(D.filter((r) => r.maker && r.maker[1] > 0).map((r) => r.maker_w)).size,
    // every launch that passed every check at the first look, whoever could pull its pool
    passed: grp(D.filter((r) => r.status === 'passed')),
    serial_most: grp(ser.filter((r) => r.serial >= 0.5)), serial_some: grp(ser.filter((r) => r.serial > 0 && r.serial < 0.5)), serial_none: grp(ser.filter((r) => r.serial === 0)), serial_n: ser.length };
  // and how launches that passed every check at the first look went on
  board.passed_later = claims.structure.passed;
  // "Quiet" (under five trades in the hour) counts as no longer standing at the reading it is graded at. It is not
  // always the end, and the report card says how often it wasn't.
  const quiet = record.filter((r) => r.six?.class === 'quiet' && r.day);
  claims.quiet = { n: quiet.length, back: quiet.filter((r) => r.day === 'standing').length };
}
// Which versions of the checks the misses came from: the newest run of versions with timed pulls and no miss among them.
{
  const flaggedSet = new Set(flaggedFirst), byV = new Map();
  for (const r of timed) { const t = byV.get(r.v) ?? { n: 0, missed: 0 }; t.n++; if (!flaggedSet.has(r)) t.missed++; byV.set(r.v, t); }
  const vs = [...byV.keys()].sort(byVersion), clean = [];
  for (let i = vs.length - 1; i >= 0 && byV.get(vs[i]).missed === 0; i--) clean.unshift(vs[i]);
  claims.clean_since = clean.length && clean.length < vs.length ? { from: clean[0], to: clean[clean.length - 1], n: clean.reduce((s, v) => s + byV.get(v).n, 0), before: vs[vs.length - clean.length - 1] } : null;
}
// How the launches listed as not flagged (through both looks with their money) went on: of those graded at six hours, how many were still trading.
const throughSix = record.filter((r) => r.place === 'through' && r.six);
board.later = { n: throughSix.length, standing: throughSix.filter((r) => r.six.class === 'standing').length, quiet: throughSix.filter((r) => r.six.class === 'quiet').length,
  lost: throughSix.filter((r) => ['emptied', 'pulled', 'dumped'].includes(r.six.class)).length };
// When the first money left the pools that were pulled, minute by minute over the first hour, with the minute of a
// typical first look.
const gap = { pulled: pulledAll.length, in_first_hour: pulledAll.filter((r) => r.start <= 60).length, per_minute: perMinute, look_median: median(record.map((r) => r.look).filter((m) => m !== null)), start_median: median(pulledAll.map((r) => r.start)),
  // Launches one wallet could empty that stopped trading inside their first hour: was the last trade below the first look's price?
  stopped_n: cohorts.pullable?.stopped_priced ?? null, stopped_above: cohorts.pullable?.stopped_above ?? null, stopped_pulled: stoppedPulled, stopped_with_minute: stoppedWithMinute };

// ---------- one file per launch that has a page
const withPage = all.filter(keepsPage);
function launchFile(s) {
  const p = pools.get(s.pool);
  const t0 = db.snapshotGet(s.pool, 't0')?.packet ?? null;
  const createdMs = Date.parse(p.created_at);
  // First-minute trades as the first look saw them.
  const tape = tapeOf(t0?.trades?.first?.rows, createdMs, p.mint);
  const outs = outcomesBy.get(s.pool) ?? [];
  const money0 = s.money;
  return {
    pool: s.pool, mint: p.mint, name: s.name, pair: p.name, dex: p.dex, created_at: p.created_at, exported_at: lastTick, version: s.version,
    status: s.status, reason: s.reason, why: s.why, flagged_min: s.flagged_min,
    looks: s.looks.map((l) => lookView(l, p.created_at)),
    born: bornView(s.first.facts),
    liquidity: liquidityView(s.last.facts),
    outcomes: outs.map((o) => ({ horizon: o.horizon, at: o.at, class: o.class, cause: o.cause, late: o.late, money_ratio: o.money_ratio, price_ratio: o.price_ratio, ...(o.fixed ? { fixed: o.fixed, fixed_by: o.fixed_by } : {}),
      money: o.money_ratio !== null && money0 !== null ? o.money_ratio * money0 : null,
      pulls: o.detail?.pulls ? { removes: num(o.detail.pulls.removes), removed_usd: num(o.detail.pulls.removed_usd), first_remove_min: num(o.detail.pulls.first_remove_min), by_maker: o.detail.pulls.by_maker ?? null } : null })),
    tape, tape_whole: t0?.trades?.first ? !t0.trades.first.truncated && !t0.trades.first.error : null,
    candles: candlesFor(s.pool, Date.parse(p.created_at) / 1000),
    image: imageBy.get(s.pool) ?? null,
    // The first reading's group, and what happened to every launch on record that got the same one, beside all launches.
    kind: kindOf(s.first.checks, s.first.facts), like: cohorts[kindOf(s.first.checks, s.first.facts)] ?? null, like_rest: cohorts.rest[kindOf(s.first.checks, s.first.facts)] ?? null, record_since: firstSeen,
    // The wallet that made the pool, and what the record already held about it when the first look was taken.
    maker: makerView(s.first.facts),
    // The biggest first-minute buyers against the record of earlier launches, as it stood at the first look.
    buyers: buyersView(s.first.facts),
    limit_early: CONFIG.screener.earlyBuyersMaxShare,
    same_name: sameName(s),
    // what the watch saw of this pool between its looks, if it was watched
    watch: watchView(s.pool),
    // the judge's card, for a launch that was still standing at day three and has been read
    judge: cardFor(s),
  };
}

// ---------- the feed for other agents: what we said about each launch of the last day, and how we graded it.
// Our calls only. No price, pool size or holder figure goes in: those are CoinGecko's data, not ours to pass on.
const CALL = { flagged: 'flagged', unknown: 'could_not_check_everything', passed: 'no_red_flags' };
const PLACE = { through: 'got_through', wait: 'too_new', gone: 'lost_its_money', unjudged: 'second_look_missed', flagged: 'flagged' };
const feed = {
  about: "Launch Replay's calls on new Solana launches, last 24 hours, newest first. Calls and grades only. Not financial advice.",
  updated_at: lastTick,
  calls: day.map((s) => ({
    token: s.mint, pool: s.pool, name: s.name, venue: s.dex, launched_at: s.created_at, checks_version: s.version,
    call: CALL[s.board_status], reason: s.status === 'flagged' ? s.reason : null, at_minute: s.flagged_min === null ? null : Math.max(1, Math.round(s.flagged_min)),
    place: PLACE[s.place], outcome: s.outcome ? { at: s.outcome.horizon, result: s.outcome.class } : null,
    // Launch Replay's own Solana read between looks: the minute by which half or more of the liquidity and money had gone.
    ...(watchBy.has(s.pool) ? { money_taken_out_by_minute: watchGone(s) ? Math.max(1, Math.round(watchGone(s).gone_min)) : null } : {}),
  })),
};

// ---------- write it all
rmSync(out, { recursive: true, force: true });
const heroData = hero ? launchFile(hero) : null;
const ctx = { cfg: CONFIG, exported_at: lastTick, record_since: firstSeen, set_right: Object.fromEntries(setRight), versions: cards.map((c) => c.version), current: versions[0] ?? 'not set', api: API };
// The landing page offers three launches to start with. Each is there for a reason that is counted, never chosen by hand.
const byPoolAll = new Map(all.map((s) => [s.pool, s]));
// A label is a superlative, so it only ever goes on the launch that is the one: if that launch is already the example
// or another pick, the label is not handed to the runner-up.
// A name is shown once: many tokens share one, and two cards under the same name read as one launch twice.
const taken = new Set(hero ? [hero.pool] : []), namesShown = new Set(hero ? [nameOf(hero.name)] : []);
const free = (s) => !taken.has(s.pool) && !namesShown.has(nameOf(s.name));
const take = (why, s) => { taken.add(s.pool); namesShown.add(nameOf(s.name)); return { why, doc: launchFile(s) }; };
const pick = (why, list) => { const s = list[0]; return s && free(s) ? take(why, s) : null; };
const fill = (why, list) => { const s = list.find(free); return s ? take(why, s) : null; };
const emptiedToday = day.filter((s) => s.outcome?.class === 'emptied' && s.money !== null).sort((a, b) => b.money - a.money);
const poolsBefore = (s) => (s.first.facts?.born?.maker_is_wallet === true ? s.first.facts?.maker_record?.pools_before ?? 0 : 0);
const busiestMaker = day.filter((s) => poolsBefore(s) >= 2).sort((a, b) => poolsBefore(b) - poolsBefore(a));
const stillTrading = day.filter((s) => s.outcome?.class === 'standing').sort((a, b) => HORIZONS.indexOf(b.outcome.horizon) - HORIZONS.indexOf(a.outcome.horizon) || (b.money ?? 0) - (a.money ?? 0));
const through = boardRows.filter((r) => r.g === 'through').map((r) => byPoolAll.get(r.p));
const picks = [pick('The biggest pool that was emptied', emptiedToday), pick('Its maker had the most earlier pools', busiestMaker), fill('Still trading at its latest reading', stillTrading)].filter(Boolean);
// Places left free go to the newest launches that no look flagged and that kept their money to the second look.
while (picks.length < 3) { const more = fill('Not flagged at either look', through); if (!more) break; picks.push(more); }
const firstVersions = [...new Set(all.map((s) => s.version))].sort(byVersion);
const bigCoin = firstVersions.some((v) => byVersion(v, CONFIG.listedNames.since) >= 0);
const noPullCheck = all.filter((s) => !s.first.checks?.liquidity_pullable).length;
const readBy = firstVersions.length ? `The launches here were first read by checks ${firstVersions.length > 1 ? `${firstVersions[0]} to ${firstVersions[firstVersions.length - 1]}` : firstVersions[0]}.${noPullCheck ? ` ${noPullCheck.toLocaleString('en-US')} of the earliest ${noPullCheck === 1 ? 'was' : 'were'} read before the check on who can take the money out existed.` : ''}` : null;
// Does a flag mean anything? The report card's own six-hour figures for the newest graded version of the checks: of the
// launches the first look flagged, and of those it found no red flags on, how many were still standing.
// What the first look's reading of the pool means, at six hours: launches one wallet could empty against launches
// that came off a launchpad sale. Counted over every launch on record that was graded then.
const goneBy = (kind) => { const g = cohortRows.filter((r) => r.kind === kind && ['gone', 'dumped', 'kept'].includes(r.six)); return wilson(g.filter((r) => r.six === 'gone').length, g.length); };
claims.kinds = { pullable: goneBy('pullable'), launchpad: goneBy('launchpad') };
const boardHtml = boardPage({ board, rows: screenRows, ctx });
// The judge so far: its calls, and how each kind stood at day seven once that reading is in. Launches on the site only.
// Counted: a launch that was standing at the judge's own reading (as the site grades it, set right where it was),
// with a card written before its day-seven mark. Graded: against a day-seven reading made after the card.
const judged = all.filter((s) => cardFor(s)).map((s) => {
  const c = cardFor(s), o = (outcomesBy.get(s.pool) ?? []).find((x) => x.horizon === LAST.id && !['missed', 'unknown'].includes(x.class) && x.at > c.at) ?? null;
  return { p: s.pool, n: s.name, i: imageBy.get(s.pool) ?? null, c: s.created_at, call: c.call, rule: c.plain_rule, model: c.model, at: c.at, later: o ? o.class : null, d7: o ? [o.horizon, o.class, o.cause ?? null, o.money_ratio ?? null] : null }; });
// The calls themselves, newest first, each with a page to open. The list is capped; the counts above it are not.
const JUDGE_ROWS = 60;
const judgeRows = [...judged].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : a.c < b.c ? 1 : -1)).slice(0, JUDGE_ROWS).map(({ p, n, i, call, rule, d7 }) => ({ p, n, i, call, rule, d7 }));
const tallyBy = (key) => Object.fromEntries(['weak', 'unclear', 'holding_up'].map((k) => { const g = judged.filter((x) => x[key] === k), graded = g.filter((x) => x.later !== null);
  return [k, { n: g.length, graded: graded.length, standing: graded.filter((x) => x.later === 'standing').length }]; }));
const judgeTally = judged.length ? { n: judged.length, first: judged.map((x) => x.at).sort()[0], models: [...new Set(judged.map((x) => x.model))], judge: tallyBy('call'), rule: tallyBy('rule'), rows: judgeRows,
  // when the first of them reaches its day-seven reading
  due: new Date(Math.min(...judged.map((x) => Date.parse(x.c))) + LAST.min * 60_000).toISOString(),
  // every launch on the site standing at the judge's reading, read or not
  standing: all.filter((s) => (outcomesBy.get(s.pool) ?? []).some((o) => o.horizon === CONFIG.judge.reading && o.class === 'standing')).length } : null;
const home = landingPage({ board, hero: heroData, claims, gap, judge: judgeTally, card: mainCard, ctx });
const judgeHtml = judgePage({ judge: judgeTally, ctx });
const cardBody = (c) => reportPage({ claims: c === mainCard ? claims : null, gap: c === mainCard ? gap : null, checks: aboutChecks(CONFIG, { bigCoin }), judge: c === mainCard ? judgeTally : null, card: c, newest: cards[0], others: SINGLE ? [] : cards.filter((x) => x !== c).map((x) => ({ version: x.version, file: cardFile(x), looks: x.looks, graded: x.graded })), recent: gradedRecent(c.version), ctx });
// The mark, the tab icon and the hero art.
function copyImages() {
  const from = join(here, 'assets', 'img');
  if (!existsSync(from)) return;
  mkdirSync(join(out, 'assets', 'img'), { recursive: true });
  for (const f of readdirSync(from)) copyFileSync(join(from, f), join(out, 'assets', 'img', f));
}
if (SINGLE) {
  // Every view in one page. Only launches that have a row on it get their data, in one file beside the page.
  mkdirSync(out, { recursive: true });
  copyImages();
  const shown = new Set([...boardRows.map((r) => r.p), ...cantRows.map((r) => r.p), ...(mainCard ? gradedRecent(mainCard.version).map((r) => r.p) : []), ...(hero ? [hero.pool] : []), ...picks.map((p) => p.doc.pool), ...judgeRows.map((r) => r.p), ...feed.calls.slice(0, 15).map((c) => c.pool), ...feed.calls.filter((c) => c.call === 'flagged' && c.outcome).slice(0, 1).map((c) => c.pool)]);
  const byPool = new Map(all.map((s) => [s.pool, s]));
  const launches = {}, index = {};
  for (const pool of shown) { const s = byPool.get(pool); if (!s) continue; launches[pool] = launchFile(s); index[pool] = pool; if (s.mint) index[s.mint] = pool; }
  for (const d of lateDocs) { launches[d.pool] = d; index[d.pool] = d.pool; if (d.mint && !Object.hasOwn(index, d.mint)) index[d.mint] = d.pool; }
  writeFileSync(join(out, 'launches.json'), JSON.stringify({ launches, index }));
  writeFileSync(join(out, 'feed.json'), JSON.stringify(feed));
  const css = ['style.css', 'site.css'].map((f) => readFileSync(join(here, 'assets', f), 'utf8')).join('\n');
  const js = ['card.js', 'app.js'].map((f) => readFileSync(join(here, 'assets', f), 'utf8')).join('\n').replace(/<\/script/gi, '<\\/script');
  const hide = (html, id) => html.replace(/<main class="view([^"]*)"/, `<main class="view$1" id="${id}" hidden`);
  const body = [home, boardHtml.replace('<main class="view" id="board-page"', '<main class="view" id="board-page" hidden'), hide(mainCard ? cardBody(mainCard) : reportPage({ card: null, others: [], recent: [], ctx }), 'report'), launchShell().replace('<main class="view" id="launch"', '<main class="view" id="launch" hidden'), judgeHtml.replace('<main class="view" id="judge-page"', '<main class="view" id="judge-page" hidden'), agentsPage({ feed, ctx }).replace('<main class="view" id="agents"', '<main class="view" id="agents" hidden')].join('\n');
  writeFileSync(join(out, 'index.html'), layout({ page: 'home', title: 'Launch Replay: how new Solana tokens were launched', ctx, body, single: { css, js } }));
  console.log(`  one-page preview: ${Object.keys(launches).length} launches carried in launches.json`);
} else {
  mkdirSync(join(out, 'data', 'launch'), { recursive: true });
  mkdirSync(join(out, 'assets'), { recursive: true });
  for (const f of ['style.css', 'site.css', 'card.js', 'app.js']) copyFileSync(join(here, 'assets', f), join(out, 'assets', f));
  copyImages();
  const index = {};
  for (const s of withPage) {
    writeFileSync(join(out, 'data', 'launch', `${s.pool}.json`), JSON.stringify(launchFile(s)));
    index[s.pool] = s.pool; if (s.mint) index[s.mint] = s.pool;
  }
  for (const d of lateDocs) {
    writeFileSync(join(out, 'data', 'launch', `${d.pool}.json`), JSON.stringify(d));
    index[d.pool] = d.pool; if (d.mint && !Object.hasOwn(index, d.mint)) index[d.mint] = d.pool;
  }
  writeFileSync(join(out, 'data', 'index.json'), JSON.stringify(index));
  writeFileSync(join(out, 'index.html'), layout({ page: 'home', title: 'Launch Replay: how new Solana tokens were launched', ctx, body: home }));
  writeFileSync(join(out, 'launches.html'), layout({ page: 'launches', title: 'Launches | Launch Replay', ctx, body: boardHtml }));
  writeFileSync(join(out, 'launch.html'), layout({ page: 'launch', title: 'One launch | Launch Replay', ctx, body: launchShell() }));
  if (API) writeFileSync(join(out, 'wallet.html'), layout({ page: 'wallet', title: 'Check a wallet | Launch Replay', ctx, body: walletShell() }));
  // For a file host (Cloudflare Pages reads both). The not-found page can be shown at any depth of path, so its
  // links start from the top of the site. --noindex is for a test copy: it asks search engines to leave it out.
  writeFileSync(join(out, '404.html'), layout({ page: 'none', title: 'Not found | Launch Replay', ctx, body: notFoundShell() }).replace('<meta charset="utf-8">', '<meta charset="utf-8">\n<base href="/">\n<meta name="robots" content="noindex">'));
  // Only the two live questions are ever handed to a function; every other path is a file or the not-found page.
  if (API) writeFileSync(join(out, '_routes.json'), JSON.stringify({ version: 1, include: ['/api/look', '/api/wallet'], exclude: [] }));
  writeFileSync(join(out, 'feed.json'), JSON.stringify(feed));
  writeFileSync(join(out, 'judge.html'), layout({ page: 'judge', title: 'Claude\'s grades | Launch Replay', ctx, body: judgeHtml }));
  writeFileSync(join(out, 'agents.html'), layout({ page: 'agents', title: 'For agents | Launch Replay', ctx, body: agentsPage({ feed, ctx }) }));
  for (const c of cards) writeFileSync(join(out, cardFile(c)), layout({ page: 'report', title: `Report card ${c.version} | Launch Replay`, ctx, body: cardBody(c) }));
  if (!cards.length) writeFileSync(join(out, 'report-card.html'), layout({ page: 'report', title: 'Report card | Launch Replay', ctx, body: reportPage({ card: null, others: [], recent: [], ctx }) }));
  // The headers every file goes out with. The policy lets a page run the site's own two scripts and the small
  // inline ones the pages carry (named by their hash), and nothing else: a token's name is somebody else's text,
  // and if one ever got past the escaping it still could not run. Pictures come from CoinGecko's two hosts only.
  const inline = new Set();
  for (const f of readdirSync(out).filter((n) => n.endsWith('.html'))) {
    for (const m of readFileSync(join(out, f), 'utf8').matchAll(/<script(?![^>]*\bsrc=)([^>]*)>([\s\S]*?)<\/script>/g)) {
      if (/\btype="(?!text\/javascript|module)/.test(m[1])) continue; // a block of data, not a script
      inline.add(`'sha256-${createHash('sha256').update(m[2]).digest('base64')}'`);
    }
  }
  const policy = ["default-src 'none'", `script-src 'self' ${[...inline].join(' ')}`.trim(), "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com", 'font-src https://fonts.gstatic.com',
    "img-src 'self' data: https://assets.geckoterminal.com https://coin-images.coingecko.com", "connect-src 'self'", "base-uri 'self'", "form-action 'self'", "frame-ancestors 'none'"].join('; ');
  writeFileSync(join(out, '_headers'), ['/*', `  Content-Security-Policy: ${policy}`, '  X-Content-Type-Options: nosniff', '  Referrer-Policy: no-referrer', '  X-Frame-Options: DENY', '  Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=()', ...(args.includes('--noindex') ? ['  X-Robots-Tag: noindex, nofollow'] : []), ''].join('\n'));
}
console.log(`site built in ${out}`);
console.log(`  store ${storePath}, last written ${lastTick}`);
console.log(`  last 24h: ${board.seen} pools seen, ${board.checked} checked (${board.flagged} screened out, ${board.gone} lost half their money by minute 30, ${board.wait} waiting, ${board.unjudged} not judged at minute 30, ${board.through} through both looks)`);
console.log(`  ${withPage.length} launch pages, ${lateDocs.length} late reads, report cards for ${cards.map((c) => c.version).join(', ') || 'no version yet'}, hero ${hero ? hero.name : 'none'}`);
