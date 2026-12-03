// The first hour's price, read once per launch after the hour is over, for the launch's page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { candleRows, createCandles } from '../src/candles.mjs';
import { BudgetError } from '../src/coingecko.mjs';
import { openDb } from '../src/db.mjs';
import { cfg, SOL } from './helpers.mjs';

const T = Date.parse('2026-12-03T12:00:00Z');
const agoIso = (min) => new Date(T - min * 60_000).toISOString().slice(0, 19) + 'Z';
const sec = (iso) => Math.floor(Date.parse(iso) / 1000);

test('candles are kept oldest first, inside the first hour, and a row that is not six good numbers is dropped', () => {
  const created = 1_796_300_000;
  const list = [
    [created + 3900, 2, 2, 2, 2, 10], // past the hour: not kept
    [created + 120, '1.5', 1.6, 1.4, 1.55, 300], // numbers as text are read
    [created + 60, 1, 1.5, 1, 1.5, 200],
    [created - 30, 1, 1, 1, 1, 50], // the minute the pool opened in starts before the pool does
    [created - 600, 9, 9, 9, 9, 1], // well before the pool: not kept
    [created + 180, 1.5, 1.5, null, 1.5, 1], // a hole
    [created + 240, 0, 1, 0, 0, 1], // a price of zero is not a price
    'junk',
  ];
  const kept = candleRows(list, created);
  assert.deepEqual(kept.rows.map((r) => r[0] - created), [-30, 60, 120]);
  assert.deepEqual(kept.rows[2], [created + 120, 1.5, 1.6, 1.4, 1.55, 300]);
  assert.equal(kept.dropped, 3);
  assert.equal(candleRows(null, created), null); // no list at all is a bad answer, never "no trades"
  assert.deepEqual(candleRows([], created), { rows: [], dropped: 0 });
});

function world({ calls = 0 } = {}) {
  const db = openDb(':memory:');
  const asked = [];
  const state = { answer: (pool, createdSec) => ({ ok: true, status: 200, body: { data: { attributes: { ohlcv_list: [[createdSec + 60, 1, 2, 1, 2, 100], [createdSec, 1, 1, 1, 1, 50]] } } } }), calls };
  const cg = {
    calls: () => state.calls,
    ohlcv: async (network, pool, timeframe, params) => { state.calls++; asked.push([network, pool, timeframe, params]); return state.answer(pool, params.before_timestamp - cfg.candles.afterMin * 60); },
  };
  const put = (pool, minAgo, { look = true, admitted = true } = {}) => {
    db.poolPut({ pool, mint: `Mint-${pool}`, quote_mint: SOL, dex: 'pumpswap', name: `${pool} / SOL`, created_at: agoIso(minAgo), first_seen_at: agoIso(minAgo), admitted, reason: admitted ? null : 'under-floor' });
    if (look) db.snapshotPut(pool, 't0', agoIso(minAgo - 3), { v: 1, pool: { address: pool } });
  };
  const candler = createCandles({ cg, db, cfg, now: () => T });
  return { db, cg, asked, state, put, candler };
}

test('only launches we looked at, whose first hour is over, and not older than two days, are read', async () => {
  const { db, asked, put, candler } = world();
  put('Old', 49 * 60); // too old to go back for
  put('Ready', 90);
  put('AlsoReady', 63);
  put('TooYoung', 61);
  put('NoLook', 90, { look: false });
  put('NotChecked', 90, { admitted: false });
  const r = await candler.run();
  assert.deepEqual(r, { done: 2, errors: 0 });
  assert.deepEqual(asked.map((a) => a[1]), ['Ready', 'AlsoReady']); // oldest first
  const [network, , timeframe, params] = asked[0];
  assert.deepEqual([network, timeframe, params.aggregate, params.limit, params.currency, params.token], ['solana', 'minute', 1, cfg.candles.limit, 'usd', 'base']);
  assert.equal(params.before_timestamp, sec(agoIso(90)) + cfg.candles.afterMin * 60);
  const stored = db.candlesFor('Ready');
  assert.deepEqual([stored.length, stored[0].series, stored[0].rows.length, stored[0].rows[0][0] < stored[0].rows[1][0], stored[0].note], [1, 'm1', 2, true, null]);
  // a second pass asks for nothing it already has
  assert.deepEqual(await candler.run(), { done: 0, errors: 0 });
  assert.equal(asked.length, 2);
});

test('an hour with no trades is stored as empty; a pool CoinGecko does not know is stored as not found', async () => {
  const { db, state, put, candler } = world();
  put('Silent', 90); put('Gone', 80);
  put('Odd', 70);
  state.answer = (pool) => (pool === 'Gone' ? { ok: false, status: 404, body: null } : pool === 'Odd' ? { ok: false, status: 422, body: null } : { ok: true, status: 200, body: { data: { attributes: { ohlcv_list: [] } } } });
  assert.deepEqual(await candler.run(), { done: 3, errors: 0 });
  assert.equal(db.candlesFor('Odd')[0].note, 'refused (422)'); // recorded, so it is not asked for on every pass
  assert.deepEqual([db.candlesFor('Silent')[0].rows, db.candlesFor('Silent')[0].note], [[], null]);
  assert.deepEqual([db.candlesFor('Gone')[0].rows, db.candlesFor('Gone')[0].note], [[], 'not found']);
});

test('a failed or malformed answer ends the pass at once, stores nothing, and is asked again', async () => {
  const { db, asked, state, put, candler } = world();
  for (let i = 0; i < 6; i++) put(`P${i}`, 200 - i);
  state.answer = () => ({ ok: false, status: 500, body: null });
  assert.deepEqual(await candler.run(), { done: 0, errors: 1 });
  assert.equal(asked.length, 1); // one failure, one call: it did not go on down the list
  assert.equal(db.candlesFor('P0').length, 0);
  state.answer = () => ({ ok: true, status: 200, body: { data: { attributes: {} } } }); // an answer with no list in it
  assert.deepEqual(await candler.run(), { done: 0, errors: 1 });
  assert.equal(db.candlesFor('P0').length, 0);
  // CoinGecko is being stood off: nothing was sent, nothing is counted as an error
  state.answer = () => ({ ok: false, status: 0, body: null, skipped: 'outage' });
  assert.deepEqual(await candler.run(), { done: 0, errors: 0 });
  // and when it answers again, the same launches are read
  state.answer = (pool, createdSec) => ({ ok: true, status: 200, body: { data: { attributes: { ohlcv_list: [[createdSec + 60, 1, 1, 1, 1, 5], 'junk'] } } } });
  assert.equal((await candler.run()).done, 6);
  assert.deepEqual([db.candlesFor('P0')[0].rows.length, db.candlesFor('P0')[0].note], [1, '1 rows dropped']);
});

test('one pool that always fails holds the others up for a few passes, and then no longer', async () => {
  const { db, asked, state, put, candler } = world();
  put('Stuck', 200); put('FineA', 150); put('FineB', 100);
  state.answer = (pool, createdSec) => (pool === 'Stuck' ? { ok: false, status: 500, body: null } : { ok: true, status: 200, body: { data: { attributes: { ohlcv_list: [[createdSec + 60, 1, 1, 1, 1, 5]] } } } });
  for (let pass = 1; pass < cfg.candles.giveUpAfter; pass++) assert.deepEqual(await candler.run(), { done: 0, errors: 1 });
  assert.equal(db.candlesFor('FineA').length, 0);
  // the pass on which it is given up: recorded as failed, and the pass still ends there
  assert.deepEqual(await candler.run(), { done: 0, errors: 1 });
  assert.deepEqual([db.candlesFor('Stuck')[0].rows, db.candlesFor('Stuck')[0].note], [[], 'failed (500)']);
  // the next pass reaches the launches behind it
  assert.deepEqual(await candler.run(), { done: 2, errors: 0 });
  assert.equal(asked.filter((a) => a[1] === 'Stuck').length, cfg.candles.giveUpAfter); // and it is never asked for again
  assert.equal(db.candlesFor('FineB')[0].rows.length, 1);
});

test('an answer about our key stores nothing, so the launches are read once the key is put right', async () => {
  const { db, asked, state, put, candler } = world();
  put('A', 200); put('B', 150);
  for (const status of [401, 403]) {
    state.answer = () => ({ ok: false, status, body: null });
    assert.deepEqual(await candler.run(), { done: 0, errors: 1 });
  }
  assert.deepEqual([asked.length, db.candlesFor('A').length, db.candlesFor('B').length], [2, 0, 0]);
  for (let i = 0; i < 5; i++) await candler.run(); // however often it happens, the pool is not written off for it
  assert.equal(db.candlesFor('A').length, 0);
  state.answer = (pool, createdSec) => ({ ok: true, status: 200, body: { data: { attributes: { ohlcv_list: [[createdSec + 60, 1, 1, 1, 1, 5]] } } } });
  assert.deepEqual(await candler.run(), { done: 2, errors: 0 });
});

test('a pass stops after its time allowance, however many launches are waiting', async () => {
  const db = openDb(':memory:');
  let clock = T, calls = 0;
  for (let i = 0; i < 10; i++) {
    db.poolPut({ pool: `P${i}`, mint: `M${i}`, quote_mint: SOL, dex: 'pumpswap', name: `P${i} / SOL`, created_at: agoIso(200 - i), first_seen_at: agoIso(200 - i), admitted: true, reason: null });
    db.snapshotPut(`P${i}`, 't0', agoIso(197 - i), { v: 1 });
  }
  const cg = { calls: () => calls, ohlcv: async () => { calls++; clock += 8000; return { ok: true, status: 200, body: { data: { attributes: { ohlcv_list: [] } } } }; } }; // each answer takes eight seconds
  const r = await createCandles({ cg, db, cfg, now: () => clock }).run();
  assert.deepEqual([r.done, calls], [3, 3]); // 0 s, 8 s and 16 s in; at 24 s the allowance of 20 s is spent
});

test('near the end of the call budget no candles are read, and running out of budget is not swallowed', async () => {
  const near = world({ calls: cfg.budget.looksStop });
  near.put('Ready', 90);
  assert.deepEqual(await near.candler.run(), { done: 0, errors: 0, skipped: 'budget' });
  assert.equal(near.asked.length, 0);
  const out = world();
  out.put('Ready', 90);
  out.state.answer = () => { throw new BudgetError(420_000, 420_000); };
  await assert.rejects(() => out.candler.run(), BudgetError);
});
