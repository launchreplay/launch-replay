import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.mjs';
import { createCoinGecko, BudgetError, KeyError } from '../src/coingecko.mjs';
import { memoryDbClock } from './helpers.mjs';

const KEY = 'CG-test-key-not-real';
const budget = { coingeckoHardStop: 5, coingeckoWarn: 3, minIntervalMs: 100, maxRetries: 2, timeoutMs: 1000 };
const reply = (status, body, headers = {}) => ({ status, headers: { get: (k) => headers[k] ?? null }, text: async () => (body === null ? '' : JSON.stringify(body)) });

function setup(responses, over = {}) {
  const db = openDb(':memory:');
  const clock = memoryDbClock();
  const sent = [];
  const fetchImpl = async (url, init) => { sent.push({ url: String(url), headers: init.headers }); const r = responses.shift(); if (r instanceof Error) throw r; return r; };
  const warnings = [];
  const cg = createCoinGecko({ apiKey: KEY, db, budget: { ...budget, ...over }, fetchImpl, sleep: clock.sleep, now: clock.now, onWarn: (m) => warnings.push(m) });
  return { db, cg, sent, warnings };
}

test('a call is counted, logged, and carries the key only in the header', async () => {
  const { db, cg, sent } = setup([reply(200, { data: [] })]);
  const r = await cg.megafilter({ networks: 'solana', page: 1 });
  assert.equal(r.ok, true);
  assert.equal(cg.calls(), 1);
  assert.equal(sent[0].headers['x-cg-pro-api-key'], KEY);
  assert.ok(!sent[0].url.includes(KEY));
  assert.ok(sent[0].url.startsWith('https://pro-api.coingecko.com/api/v3/onchain/pools/megafilter?networks=solana'));
  const rows = db.raw.prepare('SELECT * FROM api_calls').all();
  assert.equal(rows.length, 1);
  assert.ok(!JSON.stringify(rows).includes(KEY));
  assert.equal(rows[0].endpoint, 'megafilter');
});

test('past the hard stop nothing is sent', async () => {
  const { cg, sent } = setup(Array.from({ length: 5 }, () => reply(200, { data: [] })));
  for (let i = 0; i < 5; i++) await cg.usage();
  await assert.rejects(() => cg.usage(), BudgetError);
  assert.equal(sent.length, 5);
  assert.equal(cg.calls(), 5);
});

test('the warning line fires once', async () => {
  const { cg, warnings } = setup(Array.from({ length: 4 }, () => reply(200, {})));
  for (let i = 0; i < 4; i++) await cg.usage();
  assert.equal(warnings.length, 1);
});

test('a 429 is retried and every attempt is counted', async () => {
  const { cg, sent } = setup([reply(429, { status: {} }, { 'retry-after': '1' }), reply(200, { data: [1] })]);
  const r = await cg.usage();
  assert.equal(r.ok, true);
  assert.equal(sent.length, 2);
  assert.equal(cg.calls(), 2);
});

test('a 404 is an answer, not a crash, and is not retried', async () => {
  const { cg, sent } = setup([reply(404, { errors: [{ status: '404' }] })]);
  const r = await cg.tokenInfo('solana', 'Missing');
  assert.deepEqual([r.ok, r.status], [false, 404]);
  assert.equal(sent.length, 1);
});

test('a network failure gives status 0 after the retries run out', async () => {
  const { cg } = setup([new Error('down'), new Error('down'), new Error('down')]);
  const r = await cg.usage();
  assert.deepEqual([r.ok, r.status], [false, 0]);
  assert.equal(cg.calls(), 3);
});

test('trades are paged with the cursor and stop at the page limit', async () => {
  const row = (i) => ({ attributes: { tx_hash: `t${i}` } });
  const { cg, sent } = setup([
    reply(200, { data: [row(1), row(2)], meta: { next_cursor: 'abc' } }),
    reply(200, { data: [row(3)], meta: { next_cursor: 'def' } }),
  ], { coingeckoHardStop: 50 });
  const r = await cg.tradesRange('solana', 'Pool', 100, 160, { perPage: 2, maxPages: 2 });
  assert.equal(r.rows.length, 3);
  assert.equal(r.truncated, true);
  assert.ok(sent[1].url.includes('cursor=abc'));
  assert.ok(sent[0].url.includes('from=100') && sent[0].url.includes('to=160'));
});

test('a network failure while reading trades is an error, never "no error"', async () => {
  const db = openDb(':memory:');
  const cg = createCoinGecko({ apiKey: 'k', db, budget: { coingeckoHardStop: 100, coingeckoWarn: 90, minIntervalMs: 0, maxRetries: 0, timeoutMs: 100 },
    fetchImpl: async () => { throw new Error('socket hang up'); }, sleep: async () => {}, now: () => 0 });
  const r = await cg.tradesRange('solana', 'Pool', 0, 60);
  assert.deepEqual([r.error, r.truncated, r.rows.length], ['network', true, 0]);
});

test('call after call failing: the client stands off, sends nothing and counts nothing, then tries again', async () => {
  const db = openDb(':memory:');
  let t = 0, sent = 0;
  // Each call retries twice, so three failed CALLS are nine failed attempts. The stand-off counts calls.
  const cg = createCoinGecko({ apiKey: 'k', db, budget: { coingeckoHardStop: 1000, coingeckoWarn: 900, minIntervalMs: 0, maxRetries: 2, timeoutMs: 100, outageAfter: 3, outageMs: 60_000 },
    fetchImpl: async () => { sent++; return { status: 503, headers: { get: () => null }, text: async () => '' }; }, sleep: async () => {}, now: () => t });
  assert.equal((await cg.get('x', '/x')).ok, false);
  assert.equal((await cg.get('x', '/x')).skipped, undefined); // two failed calls: still trying
  assert.equal((await cg.get('x', '/x')).ok, false);
  assert.deepEqual([sent, cg.calls()], [9, 9]);
  const off = await cg.get('x', '/x');
  assert.deepEqual([off.ok, off.skipped, sent, cg.calls()], [false, 'outage', 9, 9]); // not sent, not counted, and not an answer
  t = 61_000;
  await cg.get('x', '/x');
  assert.equal(sent, 12); // and it tries again once the stand-off is over
});

test('a definite "no" from CoinGecko means it is up; an answer we cannot parse does not', async () => {
  const db = openDb(':memory:');
  const replies = [503, 503, 404, 503, 503, 200, 503];
  let i = 0;
  const cg = createCoinGecko({ apiKey: 'k', db, budget: { coingeckoHardStop: 1000, coingeckoWarn: 900, minIntervalMs: 0, maxRetries: 0, timeoutMs: 100, outageAfter: 3, outageMs: 60_000 },
    fetchImpl: async () => { const st = replies[i++]; return { status: st, headers: { get: () => null }, text: async () => (st === 200 ? 'not json' : '') }; }, sleep: async () => {}, now: () => 0 });
  for (let k = 0; k < 6; k++) assert.equal((await cg.get('x', '/x')).skipped, undefined); // 503 503 404(clears) 503 503 200-unparseable(does not clear)
  await cg.get('x', '/x'); // the third failure in a row since the 404
  assert.equal((await cg.get('x', '/x')).skipped, 'outage');
});

// A first run with no key in .env gets its own kind of error, which the command line turns into one plain line.
test('with no key the client refuses to start, with an error the command line can name', () => {
  for (const apiKey of [undefined, '']) assert.throws(() => createCoinGecko({ apiKey, db: openDb(':memory:'), budget: {} }), KeyError);
});

test('a client given a day\'s allowance stops at it, retries included, and starts again the next day', async () => {
  let t = Date.parse('2026-12-11T10:00:00Z');
  const days = new Map();
  let total = 0;
  const db = {
    bumpCalls: () => ({ allowed: true, n: ++total }), logCall: () => {},
    bumpDay: (name, day, max) => { const k = `${name}:${day}`, n = days.get(k) ?? 0; if (n >= max) return { allowed: false, n }; days.set(k, n + 1); return { allowed: true, n: n + 1 }; },
  };
  const budget = { coingeckoHardStop: 1000, coingeckoWarn: 900, minIntervalMs: 0, maxRetries: 2, timeoutMs: 1000 };
  let sentCalls = 0;
  const failing = async () => { sentCalls++; return { status: 500, headers: { get: () => null }, text: async () => '' }; };
  const cg = createCoinGecko({ apiKey: 'k', db, budget, fetchImpl: failing, sleep: async () => {}, now: () => t, dayCap: { name: 'visitor-calls', max: 4 } });
  // One call that fails is tried three times in all, and each try counts against the day.
  assert.equal((await cg.tokenInfo('solana', 'MintA')).ok, false);
  assert.equal(days.get('visitor-calls:2026-12-11'), 3);
  // The next call gets one try, then the day is used up: the client refuses, and nothing more is sent.
  await assert.rejects(() => cg.tokenInfo('solana', 'MintB'), BudgetError);
  assert.equal(sentCalls, 4);
  await assert.rejects(() => cg.tokenInfo('solana', 'MintC'), BudgetError);
  assert.equal(sentCalls, 4);
  assert.equal(total, 4); // a refused call is not counted against the key's own budget either
  t += 24 * 3_600_000;
  assert.equal((await cg.tokenInfo('solana', 'MintD')).ok, false);
  assert.equal(days.get('visitor-calls:2026-12-12'), 3);
  // A client with no allowance of its own is not counted by the day at all.
  const plain = createCoinGecko({ apiKey: 'k', db, budget, fetchImpl: failing, sleep: async () => {}, now: () => t });
  await plain.tokenInfo('solana', 'MintE');
  assert.equal(days.get('visitor-calls:2026-12-12'), 3);
});
