// The first hour's price, minute by minute, for a launch's page. One CoinGecko call per launch, made once the hour
// is over, and kept. The candles are for showing what happened. No check and no grade reads them.

import { BudgetError } from './coingecko.mjs';

const num = (v) => { const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN; return Number.isFinite(n) ? n : null; };

// CoinGecko answers newest first, with one row per minute that had a trade: [unix seconds, open, high, low, close, volume in dollars].
// Kept: rows inside the pool's first hour, oldest first. A row that is not six numbers is dropped, and counted.
export function candleRows(list, createdSec, { leadSec = 60, spanSec = 3660 } = {}) {
  if (!Array.isArray(list)) return null;
  const rows = [];
  let dropped = 0;
  for (const r of list) {
    const row = Array.isArray(r) && r.length >= 6 ? r.slice(0, 6).map(num) : null;
    if (!row || row.some((x) => x === null) || row[1] <= 0 || row[4] <= 0) { dropped++; continue; }
    if (row[0] < createdSec - leadSec || row[0] > createdSec + spanSec) continue;
    rows.push(row);
  }
  rows.sort((a, b) => a[0] - b[0]);
  return { rows, dropped };
}

export function createCandles({ cg, db, cfg, now = Date.now, log = () => {} }) {
  const c = cfg.candles, network = cfg.network;
  const iso = (ms) => new Date(ms).toISOString();
  const fails = new Map(); // pool -> passes on which its read failed

  // One pass: launches whose first hour is over and whose candles we do not have yet, oldest first.
  // This is the least important thing a pass does, so it is the most tightly held:
  //   - it stops at the first failed read, so it never adds more than one failure to a run of them;
  //   - it stops after a set time, so it cannot push back the next pass's first looks;
  //   - a pool whose read has failed on a few passes is recorded as failed, so it cannot hold up the launches behind it.
  async function run({ max = c.perTick } = {}) {
    let done = 0, errors = 0;
    // Near the end of the call budget the calls that are left go to reading how launches ended.
    if (cg.calls() >= (cfg.budget.looksStop ?? Infinity)) return { done, errors, skipped: 'budget' };
    const started = now();
    const due = db.candlesDue(c.series, iso(started - c.afterMin * 60_000), iso(started - c.maxAgeHours * 3_600_000), max);
    const put = (pool, rows, note) => { db.candlePut({ pool, series: c.series, at: iso(now()), rows, note }); fails.delete(pool); done++; };
    for (const p of due) {
      if (now() - started > c.maxRunMs) break;
      const createdSec = Math.floor(Date.parse(p.created_at) / 1000);
      if (!Number.isFinite(createdSec)) { put(p.pool, [], 'no creation time'); continue; }
      let failed = null;
      try {
        const r = await cg.ohlcv(network, p.pool, 'minute', { aggregate: 1, limit: c.limit, before_timestamp: createdSec + c.afterMin * 60, currency: 'usd', token: 'base' });
        if (r.skipped) break; // CoinGecko is being stood off; nothing was sent
        if (r.ok) {
          const kept = candleRows(r.body?.data?.attributes?.ohlcv_list, createdSec, { spanSec: c.afterMin * 60 });
          if (kept) { put(p.pool, kept.rows, kept.dropped ? `${kept.dropped} rows dropped` : null); continue; }
          failed = 'malformed';
        } else if (c.refusals.includes(r.status)) {
          // CoinGecko's answer about this one pool: it does not know it, or will not serve it. Asking again changes nothing.
          put(p.pool, [], r.status === 404 ? 'not found' : `refused (${r.status})`); continue;
        } else if (r.status === 401 || r.status === 403) {
          // About our key, not about the pool. Nothing is stored, so the launches are read once it is put right.
          log(`candles: CoinGecko answered ${r.status}; nothing stored`); errors++; break;
        } else failed = String(r.status || 'network');
      } catch (e) {
        if (e instanceof BudgetError) throw e;
        failed = e?.message ?? 'failed';
      }
      errors++;
      const n = (fails.get(p.pool) ?? 0) + 1;
      if (n >= c.giveUpAfter) { db.candlePut({ pool: p.pool, series: c.series, at: iso(now()), rows: [], note: `failed (${failed})` }); fails.delete(p.pool); }
      else fails.set(p.pool, n);
      break; // one failure ends the pass; the rest wait two minutes
    }
    return { done, errors };
  }

  return { run };
}
