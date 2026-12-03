import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.mjs';
import { createCoinGecko, BudgetError } from '../src/coingecko.mjs';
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
