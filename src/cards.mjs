// Where the judge's cards are kept, and every dollar it has spent. Its own small store, apart from the collector's:
// the collector's store is replaced whenever a newer copy is pulled, and these must outlive that.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS cards (
  pool TEXT NOT NULL, reading TEXT NOT NULL, version TEXT NOT NULL, at TEXT NOT NULL, model TEXT NOT NULL,
  call TEXT NOT NULL, plain_rule TEXT, confidence TEXT, reasons TEXT NOT NULL, reads TEXT NOT NULL,
  packet_hash TEXT NOT NULL, prompt_hash TEXT NOT NULL, usage TEXT, cost_usd REAL, packet TEXT NOT NULL,
  PRIMARY KEY(pool, reading, version)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS spend (id INTEGER PRIMARY KEY, at TEXT NOT NULL, model TEXT NOT NULL, input_tokens INTEGER, output_tokens INTEGER, usd REAL NOT NULL, state TEXT);
`;

export function openCards(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA busy_timeout = 10000');
  db.exec(SCHEMA);
  // a ledger from before calls were held at their worst case
  if (!db.prepare('PRAGMA table_info(spend)').all().some((c) => c.name === 'state')) db.exec('ALTER TABLE spend ADD COLUMN state TEXT');
  const q = {
    has: db.prepare('SELECT 1 FROM cards WHERE pool = ? AND reading = ? AND version = ?'),
    // A card is written once. A second card for the same launch, reading and judge version is refused, never swapped in.
    put: db.prepare('INSERT OR IGNORE INTO cards(pool, reading, version, at, model, call, plain_rule, confidence, reasons, reads, packet_hash, prompt_hash, usage, cost_usd, packet) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'),
    all: db.prepare('SELECT pool, reading, version, at, model, call, plain_rule, confidence, reasons, reads, packet_hash, prompt_hash, cost_usd FROM cards ORDER BY at'),
    spent: db.prepare("SELECT COALESCE(SUM(usd), 0) AS usd, COUNT(*) AS n, COALESCE(SUM(state = 'held'), 0) AS held FROM spend"),
    spentOf: db.prepare('SELECT COALESCE(SUM(usd), 0) AS usd FROM spend WHERE model = ?'),
    byModel: db.prepare("SELECT model, COALESCE(SUM(usd), 0) AS usd, COUNT(*) AS n, COALESCE(SUM(state = 'held'), 0) AS held FROM spend GROUP BY model"),
    add: db.prepare('INSERT INTO spend(at, model, input_tokens, output_tokens, usd, state) VALUES(?, ?, ?, ?, ?, ?)'),
    settle: db.prepare('UPDATE spend SET input_tokens = ?, output_tokens = ?, usd = ?, state = ? WHERE id = ?'),
    drop: db.prepare('DELETE FROM spend WHERE id = ?'),
  };
  const row = (r) => ({ ...r, reasons: JSON.parse(r.reasons), reads: JSON.parse(r.reads) });
  return {
    has: (pool, reading, version) => !!q.has.get(pool, reading, version),
    put: (c, packet) => q.put.run(c.pool, c.reading, c.version, c.at, c.model, c.call, c.plain_rule ?? null, c.confidence ?? null, JSON.stringify(c.reasons), JSON.stringify(c.reads),
      c.packet_hash, c.prompt_hash, JSON.stringify(c.usage ?? null), c.cost_usd ?? null, JSON.stringify(packet)).changes === 1,
    all: () => q.all.all().map(row),
    // what has been spent: on one model, or (with no model named) in all
    spent: (model) => (model ? q.spentOf.get(model).usd : q.spent.get().usd),
    byModel: () => q.byModel.all(),
    calls: () => q.spent.get().n,
    // calls whose cost was never learned (no answer came back, or one that could not be read): counted at their worst
    held: () => q.spent.get().held,
    add: (s) => { q.add.run(s.at, s.model, s.input_tokens ?? 0, s.output_tokens ?? 0, s.usd, s.state ?? 'paid'); },
    // Before a call is sent, the most it could cost is written down, and only if what that model has spent stays
    // within `limit`, the model's own cap.
    // Checked and written in one step, so two runs at once cannot both take the same room. Returns the row's id, or
    // null when there is no room. The row stands at that worst case until the call's real cost is known.
    reserve: (s, limit) => {
      db.exec('BEGIN IMMEDIATE');
      try {
        if (!(limit > 0) || q.spentOf.get(s.model).usd + s.usd > limit) { db.exec('ROLLBACK'); return null; }
        const id = Number(q.add.run(s.at, s.model, 0, 0, s.usd, 'held').lastInsertRowid);
        db.exec('COMMIT');
        return id;
      } catch (e) { try { db.exec('ROLLBACK'); } catch { /* nothing open */ } throw e; }
    },
    // What the call did cost, in place of the worst case.
    settle: (id, s) => { q.settle.run(s.input_tokens ?? 0, s.output_tokens ?? 0, s.usd, 'paid', id); },
    // The API answered that it did not run the request: nothing was charged, so nothing is held.
    release: (id) => { q.drop.run(id); },
    close: () => db.close(),
    raw: db,
  };
}
