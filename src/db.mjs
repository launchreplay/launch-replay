// Local store (SQLite, built into Node). Everything the logger sees is kept, dead pools included.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';

// The token's own part of a pool's name ("Buffett / SOL" and "BUFFETT / USDC" are the same name), in lower case.
export const nameKey = (name) => (typeof name === 'string' && name.trim() ? name.split(' / ')[0].trim().replace(/[A-Z]/g, (c) => c.toLowerCase()) : null);

const SCHEMA = `
CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS api_calls (
  id INTEGER PRIMARY KEY, at TEXT NOT NULL, vendor TEXT NOT NULL, endpoint TEXT NOT NULL,
  status INTEGER, ms INTEGER, note TEXT
);
CREATE INDEX IF NOT EXISTS api_calls_at ON api_calls(at);
CREATE TABLE IF NOT EXISTS pools (
  pool TEXT PRIMARY KEY, mint TEXT, quote_mint TEXT, dex TEXT, name TEXT,
  created_at TEXT, first_seen_at TEXT NOT NULL,
  real_money_usd REAL, reserve_usd REAL,
  admitted INTEGER NOT NULL, reason TEXT
);
CREATE INDEX IF NOT EXISTS pools_seen ON pools(first_seen_at);
CREATE TABLE IF NOT EXISTS snapshots (
  id INTEGER PRIMARY KEY, pool TEXT NOT NULL, stage TEXT NOT NULL, at TEXT NOT NULL,
  packet BLOB NOT NULL, packet_hash TEXT NOT NULL, UNIQUE(pool, stage)
);
CREATE INDEX IF NOT EXISTS snapshots_stage_at ON snapshots(stage, at);
CREATE TABLE IF NOT EXISTS screens (
  id INTEGER PRIMARY KEY, pool TEXT NOT NULL, stage TEXT NOT NULL, at TEXT NOT NULL,
  screener_version TEXT NOT NULL, status TEXT NOT NULL, reason TEXT,
  checks TEXT NOT NULL, facts TEXT NOT NULL, packet_hash TEXT NOT NULL,
  UNIQUE(pool, stage, screener_version)
);
CREATE INDEX IF NOT EXISTS screens_at ON screens(at);
CREATE TABLE IF NOT EXISTS wallets (wallet TEXT PRIMARY KEY, at TEXT NOT NULL, profile TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS first_buyers (
  wallet TEXT NOT NULL, pool TEXT NOT NULL, at TEXT NOT NULL, share REAL, created_at TEXT, PRIMARY KEY(wallet, pool)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS buyer_pools (pool TEXT PRIMARY KEY, created_at TEXT NOT NULL, at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS pool_makers (pool TEXT PRIMARY KEY, maker TEXT NOT NULL, created_at TEXT NOT NULL, at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS pool_makers_maker ON pool_makers(maker);
CREATE TABLE IF NOT EXISTS pulls (
  pool TEXT NOT NULL, wallet TEXT NOT NULL, event_at TEXT, usd REAL, recorded_at TEXT NOT NULL, PRIMARY KEY(pool, wallet)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS pulls_wallet ON pulls(wallet);
CREATE TABLE IF NOT EXISTS funders (wallet TEXT PRIMARY KEY, funder TEXT, first_at TEXT, sigs INTEGER, long INTEGER, at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS funders_funder ON funders(funder);
CREATE TABLE IF NOT EXISTS wallet_sizes (wallet TEXT PRIMARY KEY, sigs INTEGER, long INTEGER, at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS outcomes (
  pool TEXT NOT NULL, horizon TEXT NOT NULL, version TEXT NOT NULL, at TEXT NOT NULL, age_min REAL, late INTEGER,
  class TEXT NOT NULL, cause TEXT, money_ratio REAL, price_ratio REAL, detail TEXT NOT NULL,
  PRIMARY KEY(pool, horizon, version)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS outcomes_horizon_at ON outcomes(horizon, version, at);
CREATE TABLE IF NOT EXISTS candles (
  pool TEXT NOT NULL, series TEXT NOT NULL, at TEXT NOT NULL, rows TEXT NOT NULL, note TEXT, PRIMARY KEY(pool, series)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS late_looks (id INTEGER PRIMARY KEY, pool TEXT NOT NULL, mint TEXT, at TEXT NOT NULL, doc TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS watch (
  pool TEXT PRIMARY KEY, dex TEXT NOT NULL, mint TEXT, quote_mint TEXT, vault TEXT, created_at TEXT NOT NULL, started_at TEXT NOT NULL,
  base_lp TEXT NOT NULL, base_unowned TEXT NOT NULL, base_money REAL,
  reads INTEGER NOT NULL DEFAULT 0, fails INTEGER NOT NULL DEFAULT 0, prev_at TEXT, last_at TEXT, last_lp REAL, last_money REAL,
  gone_at TEXT, gone_lp REAL, gone_money REAL, ended_at TEXT, ended_why TEXT
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS watch_open ON watch(ended_at);
CREATE INDEX IF NOT EXISTS late_looks_pool ON late_looks(pool, id);
CREATE INDEX IF NOT EXISTS late_looks_mint ON late_looks(mint);
CREATE TABLE IF NOT EXISTS ticks (
  id INTEGER PRIMARY KEY, at TEXT NOT NULL, pages INTEGER, seen INTEGER, fresh INTEGER,
  admitted INTEGER, snapshots INTEGER, errors INTEGER, capped INTEGER, note TEXT
);
`;

export function openDb(file) {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA);
  // A store made before the record kept creation times gets the column; its old rows are never counted.
  if (!db.prepare("SELECT 1 FROM pragma_table_info('first_buyers') WHERE name = 'created_at'").get()) db.exec('ALTER TABLE first_buyers ADD COLUMN created_at TEXT');
  // The name a pool is matched on. Added to stores made before the copy check, and filled in for the pools already there.
  if (!db.prepare("SELECT 1 FROM pragma_table_info('pools') WHERE name = 'name_key'").get()) {
    db.exec('ALTER TABLE pools ADD COLUMN name_key TEXT');
    const fill = db.prepare('UPDATE pools SET name_key = ? WHERE pool = ?');
    for (const r of db.prepare('SELECT pool, name FROM pools').all()) fill.run(nameKey(r.name), r.pool);
  }
  db.exec('CREATE INDEX IF NOT EXISTS pools_name_key ON pools(name_key, created_at)');
  // A pasted address is looked up as a pool or as a token on every ask. Without this, each lookup read every pool.
  db.exec('CREATE INDEX IF NOT EXISTS pools_mint ON pools(mint)');

  const q = {
    kvGet: db.prepare('SELECT value FROM kv WHERE key = ?'),
    watchStart: db.prepare('INSERT OR IGNORE INTO watch(pool, dex, mint, quote_mint, vault, created_at, started_at, base_lp, base_unowned, base_money) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'),
    watchOpen: db.prepare('SELECT * FROM watch WHERE ended_at IS NULL ORDER BY started_at'),
    // launches graded standing at one reading, with no look of the given stage yet
    deepDue: db.prepare(`SELECT p.pool, p.mint, p.quote_mint, p.dex, p.name, p.created_at FROM outcomes o JOIN pools p ON p.pool = o.pool
      WHERE o.horizon = ?1 AND o.version = ?2 AND o.class = 'standing' AND o.at >= ?3
        AND NOT EXISTS (SELECT 1 FROM snapshots s WHERE s.pool = o.pool AND s.stage = ?4) ORDER BY o.at DESC LIMIT ?5`),
    watchFor: db.prepare('SELECT * FROM watch WHERE pool = ?'),
    // a reading that is not the end: the one before it is kept, so the moment the money left lies between the two
    watchRead: db.prepare('UPDATE watch SET reads = reads + 1, fails = 0, prev_at = last_at, last_at = ?2, last_lp = ?3, last_money = ?4 WHERE pool = ?1'),
    watchGone: db.prepare("UPDATE watch SET reads = reads + 1, fails = 0, gone_at = ?2, gone_lp = ?3, gone_money = ?4, ended_at = ?2, ended_why = 'gone' WHERE pool = ?1 AND ended_at IS NULL"),
    watchFail: db.prepare('UPDATE watch SET fails = fails + 1 WHERE pool = ?'),
    watchEnd: db.prepare('UPDATE watch SET ended_at = ?2, ended_why = ?3 WHERE pool = ?1 AND ended_at IS NULL'),
    kvSet: db.prepare('INSERT INTO kv(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'),
    call: db.prepare('INSERT INTO api_calls(at, vendor, endpoint, status, ms, note) VALUES(?, ?, ?, ?, ?, ?)'),
    poolGet: db.prepare('SELECT * FROM pools WHERE pool = ?'),
    poolPut: db.prepare(`INSERT OR IGNORE INTO pools(pool, mint, quote_mint, dex, name, created_at, first_seen_at, real_money_usd, reserve_usd, admitted, reason, name_key)
      VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    snapPut: db.prepare('INSERT OR IGNORE INTO snapshots(pool, stage, at, packet, packet_hash) VALUES(?, ?, ?, ?, ?)'),
    snapGet: db.prepare('SELECT * FROM snapshots WHERE pool = ? AND stage = ?'),
    screenPut: db.prepare(`INSERT OR IGNORE INTO screens(pool, stage, at, screener_version, status, reason, checks, facts, packet_hash)
      VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    tickPut: db.prepare('INSERT INTO ticks(at, pages, seen, fresh, admitted, snapshots, errors, capped, note) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)'),
    due: db.prepare(`SELECT p.pool, p.mint, p.quote_mint, p.dex, p.name, p.created_at, s.at AS t0_at FROM pools p
      JOIN snapshots s ON s.pool = p.pool AND s.stage = 't0'
      WHERE p.admitted = 1 AND s.at <= ? AND s.at >= ?
        AND NOT EXISTS (SELECT 1 FROM snapshots x WHERE x.pool = p.pool AND x.stage = ?)
      ORDER BY s.at LIMIT ?`),
    snapsSince: db.prepare("SELECT COUNT(*) AS n FROM snapshots WHERE stage = 't0' AND at >= ?"),
    walletGet: db.prepare('SELECT at, profile FROM wallets WHERE wallet = ?'),
    walletPut: db.prepare('INSERT INTO wallets(wallet, at, profile) VALUES(?, ?, ?) ON CONFLICT(wallet) DO UPDATE SET at = excluded.at, profile = excluded.profile'),
    buyerPut: db.prepare('INSERT OR IGNORE INTO first_buyers(wallet, pool, at, share, created_at) VALUES(?, ?, ?, ?, ?)'),
    buyerPoolPut: db.prepare('INSERT OR IGNORE INTO buyer_pools(pool, created_at, at) VALUES(?, ?, ?)'),
    buyersBefore: db.prepare(`SELECT wallet, COUNT(*) AS n FROM first_buyers
      WHERE wallet IN (SELECT value FROM json_each(?)) AND pool <> ? AND created_at < ? GROUP BY wallet`),
    buyersRecord: db.prepare('SELECT COUNT(*) AS pools, MIN(created_at) AS since FROM buyer_pools WHERE pool <> ? AND created_at < ?'),
    callsSince: db.prepare('SELECT COUNT(*) AS n FROM api_calls WHERE vendor = ? AND endpoint = ? AND at >= ?'),
    makerPut: db.prepare('INSERT OR IGNORE INTO pool_makers(pool, maker, created_at, at) VALUES(?, ?, ?, ?)'),
    pullPut: db.prepare('INSERT OR IGNORE INTO pulls(pool, wallet, event_at, usd, recorded_at) VALUES(?, ?, ?, ?, ?)'),
    makerPools: db.prepare('SELECT COUNT(*) AS n FROM pool_makers WHERE maker = ? AND pool <> ? AND created_at < ?'),
    makerPulls: db.prepare('SELECT COUNT(*) AS n, SUM(usd) AS usd FROM pulls WHERE wallet = ? AND pool <> ? AND recorded_at <= ?'),
    operators: db.prepare(`SELECT maker AS w FROM pool_makers WHERE maker IN (SELECT value FROM json_each(?1)) AND pool <> ?2 AND created_at < ?3
      UNION SELECT wallet AS w FROM pulls WHERE wallet IN (SELECT value FROM json_each(?1)) AND pool <> ?2 AND recorded_at <= ?4`),
    funderGet: db.prepare('SELECT wallet AS w, funder, first_at, sigs, long FROM funders WHERE wallet = ?'),
    funderPut: db.prepare(`INSERT INTO funders(wallet, funder, first_at, sigs, long, at) VALUES(?, ?, ?, ?, ?, ?)
      ON CONFLICT(wallet) DO UPDATE SET funder = excluded.funder, first_at = excluded.first_at, sigs = excluded.sigs, long = excluded.long, at = excluded.at`),
    sizeGet: db.prepare('SELECT wallet AS w, sigs, long FROM wallet_sizes WHERE wallet = ?'),
    sizePut: db.prepare('INSERT OR IGNORE INTO wallet_sizes(wallet, sigs, long, at) VALUES(?, ?, ?, ?)'),
    fundedMakers: db.prepare(`SELECT COUNT(*) AS n FROM pool_makers m JOIN funders f ON f.wallet = m.maker
      WHERE f.funder = ?1 AND m.pool <> ?2 AND m.created_at < ?3`),
    sameName: db.prepare(`SELECT COUNT(DISTINCT mint) AS n, COUNT(DISTINCT CASE WHEN created_at >= ?4 THEN mint END) AS recent, MIN(created_at) AS first
      FROM pools WHERE name_key = ?1 AND mint <> ?2 AND created_at < ?3`),
    // When we started seeing pools at all. first_seen_at, not created_at: a pool can be up to an hour old when we first see it.
    recordStart: db.prepare('SELECT MIN(first_seen_at) AS first, COUNT(*) AS n FROM pools WHERE first_seen_at <= ?'),
    // Holes in our own watching: the longest stretch with no pass inside a window, and how long after its start the first pass came.
    // A pass only counts as watching when it actually read CoinGecko's list of new pools.
    watchGaps: db.prepare(`SELECT MAX(g) AS longest, MIN(at) AS first, MAX(at) AS last, COUNT(*) AS passes FROM (
      SELECT at, (julianday(at) - julianday(LAG(at) OVER (ORDER BY at))) * 1440 AS g FROM ticks
      WHERE pages > 0 AND note IS NULL AND capped = 0 AND julianday(at) >= julianday(?1) AND julianday(at) <= julianday(?2))`),
    cappedIn: db.prepare('SELECT COUNT(*) AS n FROM ticks WHERE capped = 1 AND julianday(at) >= julianday(?1) AND julianday(at) <= julianday(?2)'),
    passes: db.prepare(`SELECT COUNT(*) AS n, SUM(pages > 0 AND note IS NULL) AS looked, SUM(capped) AS capped, SUM(errors > 0) AS with_errors, MIN(at) AS first, MAX(at) AS last,
      (SELECT MAX(g) FROM (SELECT (julianday(at) - julianday(LAG(at) OVER (ORDER BY at))) * 1440 AS g FROM ticks WHERE pages > 0 AND note IS NULL)) AS longest_gap_min FROM ticks`),
    makersUntraced: db.prepare(`SELECT m.maker, MAX(m.at) AS at FROM pool_makers m
      WHERE NOT EXISTS (SELECT 1 FROM funders f WHERE f.wallet = m.maker AND (f.long = 0 OR f.sigs >= ?1))
      GROUP BY m.maker ORDER BY 2 DESC LIMIT ?2`),
    outcomePut: db.prepare(`INSERT OR IGNORE INTO outcomes(pool, horizon, version, at, age_min, late, class, cause, money_ratio, price_ratio, detail)
      VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    outcomesDue: db.prepare(`SELECT p.pool, p.mint, p.quote_mint, p.dex, p.name, p.created_at FROM pools p
      WHERE p.admitted = 1 AND julianday(p.created_at) <= julianday(?1)
        AND EXISTS (SELECT 1 FROM snapshots s WHERE s.pool = p.pool AND s.stage = 't0')
        AND NOT EXISTS (SELECT 1 FROM outcomes o WHERE o.pool = p.pool AND o.horizon = ?2 AND o.version = ?3)
      ORDER BY p.created_at LIMIT ?4`),
    outcomesFor: db.prepare('SELECT horizon, at, class, cause, money_ratio, price_ratio, detail FROM outcomes WHERE pool = ? AND version = ? ORDER BY at'),
    candlePut: db.prepare('INSERT OR IGNORE INTO candles(pool, series, at, rows, note) VALUES(?, ?, ?, ?, ?)'),
    candlesGet: db.prepare('SELECT series, at, rows, note FROM candles WHERE pool = ?'),
    candlesDue: db.prepare(`SELECT p.pool, p.created_at FROM pools p
      WHERE p.admitted = 1 AND julianday(p.created_at) <= julianday(?2) AND julianday(p.created_at) >= julianday(?3)
        AND EXISTS (SELECT 1 FROM snapshots s WHERE s.pool = p.pool AND s.stage = 't0')
        AND NOT EXISTS (SELECT 1 FROM candles c WHERE c.pool = p.pool AND c.series = ?1)
      ORDER BY p.created_at LIMIT ?4`),
    coverPools: db.prepare("SELECT admitted, COALESCE(reason, '') AS reason, COUNT(*) AS n FROM pools GROUP BY 1, 2 ORDER BY 3 DESC"),
    coverNoLook: db.prepare(`SELECT COUNT(*) AS n FROM pools p WHERE p.admitted = 1 AND p.first_seen_at < ?
      AND NOT EXISTS (SELECT 1 FROM snapshots s WHERE s.pool = p.pool AND s.stage = 't0')`),
    coverLooks: db.prepare("SELECT screener_version AS v, COUNT(*) AS n, MIN(at) AS first, MAX(at) AS last FROM screens WHERE stage = 't0' GROUP BY 1 ORDER BY 3"),
    looksFor: db.prepare('SELECT stage, at, facts FROM screens WHERE pool = ? ORDER BY at'),
    cardRows: db.prepare(`SELECT s.pool, s.screener_version AS v, s.status, s.reason, s.checks, s.facts, p.dex,
        o.class, o.cause, o.money_ratio, o.price_ratio, o.late, o.detail,
        json_extract(t.facts, '$.first_minute_listing.reread') AS fm_reread, json_extract(t.facts, '$.first_minute_listing.missing_at_first_look') AS fm_missing,
        json_extract(t.facts, '$.first_minute_listing.dropped_since_first_look') AS fm_dropped
      FROM screens s JOIN pools p ON p.pool = s.pool
      LEFT JOIN outcomes o ON o.pool = s.pool AND o.horizon = ?1 AND o.version = ?2
      LEFT JOIN screens t ON t.pool = s.pool AND t.stage = 't30' AND t.screener_version = s.screener_version
      WHERE s.stage = 't0' AND s.screener_version = ?3`),
    latePut: db.prepare('INSERT INTO late_looks(pool, mint, at, doc) VALUES(?, ?, ?, ?)'),
    lateFor: db.prepare('SELECT at, doc FROM (SELECT id, at, doc FROM late_looks WHERE pool = ? ORDER BY id DESC LIMIT ?) ORDER BY id'),
    // By pool address: that pool. By token address: the pool a read of the token itself chose, never one that was
    // only ever read because someone pasted that pool's own address.
    latePoolOf: db.prepare(`SELECT pool FROM late_looks WHERE pool = ?1 OR (mint = ?1 AND json_extract(doc, '$.asked_pool') = 0)
      ORDER BY (pool = ?1) DESC, id DESC LIMIT 1`),
    latePools: db.prepare('SELECT DISTINCT pool FROM late_looks'),
    // A pool, or a token's newest pool, that has a look of its own on record.
    lookedPool: db.prepare(`SELECT p.pool FROM pools p WHERE (p.pool = ?1 OR p.mint = ?1) AND EXISTS (SELECT 1 FROM screens s WHERE s.pool = p.pool)
      ORDER BY (p.pool = ?1) DESC, p.created_at DESC LIMIT 1`),
    pendingT0: db.prepare(`SELECT pool, mint, quote_mint, dex, name, created_at FROM pools p
      WHERE admitted = 1 AND first_seen_at >= ?
        AND NOT EXISTS (SELECT 1 FROM snapshots s WHERE s.pool = p.pool AND s.stage = 't0')
      ORDER BY first_seen_at`),
  };

  function tx(fn) {
    db.exec('BEGIN IMMEDIATE');
    let out;
    try { out = fn(); } catch (e) { try { db.exec('ROLLBACK'); } catch { /* keep the first error */ } throw e; }
    db.exec('COMMIT');
    return out;
  }

  return {
    raw: db,
    close: () => db.close(),
    kvGet: (k) => q.kvGet.get(k)?.value ?? null,
    // The watch: one row for each pool being read on Solana between its looks.
    watchStart: (w) => q.watchStart.run(w.pool, w.dex, w.mint ?? null, w.quote_mint ?? null, w.vault ?? null, w.created_at, w.started_at, w.base_lp, w.base_unowned ?? '0', w.base_money ?? null).changes === 1,
    watchOpen: () => q.watchOpen.all(),
    deepDue: (horizon, version, sinceIso, stage, limit) => q.deepDue.all(horizon, version, sinceIso, stage, Math.max(0, Math.floor(limit))),
    watchFor: (pool) => q.watchFor.get(pool) ?? null,
    watchRead: (pool, at, lp, money) => { q.watchRead.run(pool, at, lp, money); },
    watchGone: (pool, at, lp, money) => q.watchGone.run(pool, at, lp, money).changes === 1,
    watchFail: (pool) => { q.watchFail.run(pool); return q.watchFor.get(pool)?.fails ?? 0; },
    watchEnd: (pool, at, why) => { q.watchEnd.run(pool, at, why); },
    kvSet: (k, v) => { q.kvSet.run(k, String(v)); },

    // Count a call BEFORE it is made. Returns { allowed, n }. Past the hard stop nothing is counted or sent.
    bumpCalls(vendor, hardStop) {
      const key = `calls:${vendor}`;
      return tx(() => {
        const n = Number(q.kvGet.get(key)?.value ?? 0);
        if (n >= hardStop) return { allowed: false, n };
        q.kvSet.run(key, String(n + 1));
        return { allowed: true, n: n + 1 };
      });
    },
    // The count never goes down: used to catch up with CoinGecko's own meter after a restart on a fresh store.
    callsAtLeast(vendor, n) {
      return tx(() => {
        const key = `calls:${vendor}`;
        const have = Number(q.kvGet.get(key)?.value ?? 0);
        if (Number.isFinite(n) && n > have) q.kvSet.run(key, String(Math.floor(n)));
        return Math.max(have, Number.isFinite(n) ? Math.floor(n) : 0);
      });
    },
    tx,
    callCount: (vendor) => Number(q.kvGet.get(`calls:${vendor}`)?.value ?? 0),
    logCall: (c) => { q.call.run(c.at, c.vendor, c.endpoint, c.status ?? null, c.ms ?? null, c.note ?? null); },

    poolGet: (pool) => q.poolGet.get(pool) ?? null,
    poolPut: (p) => q.poolPut.run(p.pool, p.mint ?? null, p.quote_mint ?? null, p.dex ?? null, p.name ?? null, p.created_at ?? null,
      p.first_seen_at, p.real_money_usd ?? null, p.reserve_usd ?? null, p.admitted ? 1 : 0, p.reason ?? null, nameKey(p.name)).changes === 1,

    snapshotPut(pool, stage, at, packet) {
      const json = JSON.stringify(packet);
      const hash = createHash('sha256').update(json).digest('hex');
      const ok = q.snapPut.run(pool, stage, at, gzipSync(json), hash).changes === 1;
      return { stored: ok, hash };
    },
    snapshotGet(pool, stage) {
      const r = q.snapGet.get(pool, stage);
      return r ? { ...r, packet: JSON.parse(gunzipSync(r.packet).toString('utf8')) } : null;
    },
    screenPut: (s) => q.screenPut.run(s.pool, s.stage, s.at, s.version, s.status, s.reason ?? null,
      JSON.stringify(s.checks), JSON.stringify(s.facts), s.packet_hash).changes === 1,
    tickPut: (t) => { q.tickPut.run(t.at, t.pages, t.seen, t.fresh, t.admitted, t.snapshots, t.errors, t.capped ? 1 : 0, t.note ?? null); },
    dueForStage: (stage, notAfterIso, notBeforeIso, limit) => q.due.all(notAfterIso, notBeforeIso, stage, limit),
    snapshotsSince: (iso) => q.snapsSince.get(iso).n,
    pendingT0: (sinceIso) => q.pendingT0.all(sinceIso),

    // One wallet's stored trading history, and when it was read.
    walletGet(wallet) { const r = q.walletGet.get(wallet); return r ? { at: r.at, profile: JSON.parse(r.profile) } : null; },
    walletPut: (wallet, at, profile) => { q.walletPut.run(wallet, at, JSON.stringify(profile)); },
    callsSince: (vendor, endpoint, iso) => q.callsSince.get(vendor, endpoint, iso).n,

    // Who paid for a wallet's first transaction. Kept for good: it cannot change.
    funderGet(wallet) { const r = q.funderGet.get(wallet); return r ? { ok: true, ...r, long: r.long === 1 } : null; },
    funderPut: (f, at) => { q.funderPut.run(f.w, f.funder ?? null, f.first_at ?? null, f.sigs ?? null, f.long ? 1 : 0, at); },
    sizeGet(wallet) { const r = q.sizeGet.get(wallet); return r ? { ok: true, ...r, long: r.long === 1 } : null; },
    sizePut: (s, at) => { q.sizePut.run(s.w, s.sigs ?? null, s.long ? 1 : 0, at); },
    // Earlier pools whose maker was paid for by this same wallet.
    makersFundedBy: (funder, pool, createdIso) => q.fundedMakers.get(funder, pool, createdIso).n,
    // Other tokens launched under the same name before this one, in everything we have seen. "recent" is within the window.
    sameName(name, mint, createdAt, windowStart, lookAt) {
      const r = q.sameName.get(nameKey(name), mint, createdAt, windowStart), rec = q.recordStart.get(lookAt);
      const w = q.watchGaps.get(windowStart, lookAt);
      // The stretch from the window's start to our first pass in it counts as a hole. So does the stretch from our last
      // stored pass to this look: after a long stop, the pass doing this look has not been written yet.
      const lead = w.first ? (Date.parse(w.first) - Date.parse(windowStart)) / 60_000 : null;
      const trail = w.last ? (Date.parse(lookAt) - Date.parse(w.last)) / 60_000 : null;
      return { key: nameKey(name), earlier: r.n, recent: r.recent ?? 0, first_at: r.first ?? null, record_since: rec.first ?? null, pools_in_record: rec.n,
        passes_in_window: w.passes, longest_gap_min: w.passes ? Math.max(w.longest ?? 0, lead ?? 0, trail ?? 0) : null,
        // A pass that hit its page limit may have left pools unseen, and nothing later goes back for them.
        capped_in_window: q.cappedIn.get(windowStart, lookAt).n };
    },
    // Pool makers not yet traced back to their first transaction with the longer read, newest first.
    makersUntraced: (longHistory, limit) => q.makersUntraced.all(longHistory, limit).map((r) => r.maker),

    // What became of a launch at each reading. Written once, never changed.
    outcomePut: (x) => q.outcomePut.run(x.pool, x.horizon, x.version, x.at, x.age_min ?? null, x.late ? 1 : 0, x.class, x.cause ?? null,
      x.money_ratio ?? null, x.price_ratio ?? null, JSON.stringify(x.detail ?? {})).changes === 1,
    outcomesDue: (horizon, version, cutoffIso, limit) => q.outcomesDue.all(cutoffIso, horizon, version, Math.max(0, Math.floor(limit))),
    outcomesFor: (pool, version) => q.outcomesFor.all(pool, version).map((r) => ({ ...r, detail: JSON.parse(r.detail) })),
    // Price candles kept for showing a launch. Written once per pool and series.
    candlePut: (x) => q.candlePut.run(x.pool, x.series, x.at, JSON.stringify(x.rows ?? []), x.note ?? null).changes === 1,
    candlesFor: (pool) => q.candlesGet.all(pool).map((r) => ({ ...r, rows: JSON.parse(r.rows) })),
    candlesDue: (series, cutoffIso, oldestIso, limit) => q.candlesDue.all(series, cutoffIso, oldestIso, Math.max(0, Math.floor(limit))),
    // Everything the report card does not grade, so it can say so: pools kept out and why, and looks that never happened.
    coverage: (olderThanIso) => ({ pools: q.coverPools.all(), admitted_without_first_look: q.coverNoLook.get(olderThanIso).n, first_looks: q.coverLooks.all(), passes: q.passes.get() }),
    looksFor: (pool) => q.looksFor.all(pool).map((r) => ({ stage: r.stage, at: r.at, facts: JSON.parse(r.facts) })),
    cardRows: (horizon, version, screener) => q.cardRows.iterate(horizon, version, screener),

    // Our own record of who made which pool, and who took liquidity out of which pool.
    makerPut: (pool, maker, createdIso, at) => { q.makerPut.run(pool, maker, createdIso, at); },
    pullsPut: (pool, at, pulls) => { for (const p of pulls) q.pullPut.run(pool, p.w, p.event_at ?? null, p.usd ?? null, at); },
    // What we already knew about this wallet when we looked: earlier pools it made, and pulls we had recorded by then.
    makerRecord(maker, pool, createdIso, at) {
      const pulls = q.makerPulls.get(maker, pool, at);
      return { pools_before: q.makerPools.get(maker, pool, createdIso).n, pulls_before: pulls.n, pulled_usd_before: pulls.usd ?? 0 };
    },
    // Which of these wallets made an earlier pool or are on record pulling one.
    operatorsAmong: (wallets, pool, createdIso, at) => q.operators.all(JSON.stringify(wallets), pool, createdIso, at).map((r) => r.w),

    // Late reads: made when someone asks about a pool that never had a look. Kept apart from the looks, and never graded.
    latePut: (x) => { q.latePut.run(x.pool, x.mint ?? null, x.at, JSON.stringify(x.doc)); },
    // The newest `limit` late reads of one pool, oldest first.
    lateFor: (pool, limit = 8) => q.lateFor.all(pool, Math.max(1, Math.floor(limit))).map((r) => ({ at: r.at, doc: JSON.parse(r.doc) })),
    latePoolOf: (address) => q.latePoolOf.get(address)?.pool ?? null,
    latePools: () => q.latePools.all().map((r) => r.pool),
    lookedPool: (address) => q.lookedPool.get(address)?.pool ?? null,
    // Count one more of something in a day, unless the day is full. Returns { allowed, n }.
    bumpDay(name, day, max) {
      const key = `day:${name}:${day}`;
      return tx(() => {
        const n = Number(q.kvGet.get(key)?.value ?? 0);
        if (n >= max) return { allowed: false, n };
        q.kvSet.run(key, String(n + 1));
        return { allowed: true, n: n + 1 };
      });
    },

    // Our own record of who bought in the first minute of which pool. It only ever grows.
    buyersPut(pool, createdIso, at, buyers) {
      q.buyerPoolPut.run(pool, createdIso, at);
      for (const b of buyers) q.buyerPut.run(b.w, pool, at, b.share ?? null, createdIso);
    },
    // How many pools CREATED BEFORE this one each of these wallets bought into in the first minute.
    // Pools are not always looked at in the order they were created, so the creation time decides, not the row order.
    buyersSeenBefore(wallets, pool, createdIso) {
      const seen = new Map(q.buyersBefore.all(JSON.stringify(wallets), pool, createdIso).map((r) => [r.wallet, r.n]));
      const rec = q.buyersRecord.get(pool, createdIso);
      return { pools: rec.pools, since: rec.since ?? null, seen };
    },
  };
}
