// Local store (SQLite, built into Node). Everything the logger sees is kept, dead pools included.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';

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

  const q = {
    kvGet: db.prepare('SELECT value FROM kv WHERE key = ?'),
    kvSet: db.prepare('INSERT INTO kv(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'),
    call: db.prepare('INSERT INTO api_calls(at, vendor, endpoint, status, ms, note) VALUES(?, ?, ?, ?, ?, ?)'),
    poolGet: db.prepare('SELECT * FROM pools WHERE pool = ?'),
    poolPut: db.prepare(`INSERT OR IGNORE INTO pools(pool, mint, quote_mint, dex, name, created_at, first_seen_at, real_money_usd, reserve_usd, admitted, reason)
      VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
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
      p.first_seen_at, p.real_money_usd ?? null, p.reserve_usd ?? null, p.admitted ? 1 : 0, p.reason ?? null).changes === 1,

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
