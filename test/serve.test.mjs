// The served site: files from the build, and one live question. Made-up data throughout.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import { createSite } from '../src/serve.mjs';
import { cfg, memoryDbClock } from './helpers.mjs';

const addr = (tag) => (tag + 'x'.repeat(40)).slice(0, 40);
const TOKEN = addr('TokenA'), PAIR = addr('PairA'), GONE = addr('PairGxne');

function world(opts = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'lr-site-'));
  mkdirSync(join(dir, 'data', 'launch'), { recursive: true });
  writeFileSync(join(dir, 'index.html'), '<!doctype html><title>home</title>');
  writeFileSync(join(dir, 'data', 'launch', `${PAIR}.json`), '{"pool":"x"}');
  writeFileSync(join(dir, 'notes.md'), 'not a page');
  const clock = memoryDbClock(Date.parse('2026-12-10T12:00:00Z'));
  const state = { found: new Map(), answers: new Map(), reads: [], open: [] };
  const late = {
    find: (a) => state.found.get(a) ?? null,
    brief: (pool) => { if (state.briefFails) throw new Error('database is locked'); return { pool, name: 'TOK', status: 'flagged', why: 'reason' }; },
    // A read waits until the test lets it finish.
    read: (a) => new Promise((done) => { state.reads.push(a); state.open.push(() => done(typeof state.answers.get(a) === 'function' ? state.answers.get(a)() : state.answers.get(a) ?? { state: 'failed', why: 'error' })); }),
  };
  const site = createSite({ dir, late, cfg, now: clock.now, ...opts });
  // Let every waiting read finish, one after another, and wait for the line to empty.
  const finish = async () => { for (let i = 0; i < 20; i++) { await new Promise((r) => setImmediate(r)); const next = state.open.shift(); if (next) next(); } await site.idle(); };
  return { dir, clock, state, site, finish, done: () => rmSync(dir, { recursive: true, force: true }) };
}
const look = (pool) => ({ late: true, pool, looks: [{ at: 'now' }] });

test('a pasted address is read once, and the page asks again until the answer is there', async () => {
  const w = world();
  w.state.answers.set(TOKEN, () => { w.state.found.set(TOKEN, { state: 'done', pool: PAIR, fresh: true, look: look(PAIR) }); return { state: 'done', pool: PAIR, look: look(PAIR), facts: { secret: 1 } }; });
  assert.deepEqual(w.site.look(TOKEN, 'a'), [202, { state: 'reading' }]);
  assert.deepEqual(w.site.look(TOKEN, 'b'), [202, { state: 'reading' }]); // someone else asking meanwhile starts nothing new
  await w.finish();
  assert.deepEqual(w.state.reads, [TOKEN]);
  const [status, body] = w.site.look(TOKEN, 'a');
  assert.equal(status, 200);
  assert.deepEqual(body, { state: 'done', pool: PAIR, look: look(PAIR) }); // the facts behind the read never go out
  assert.deepEqual(w.state.reads, [TOKEN]);
  w.done();
});

test('"nothing there" is remembered for a while, then asked again', async () => {
  const w = world();
  w.state.answers.set(TOKEN, { state: 'none', why: 'not-listed' });
  w.site.look(TOKEN, 'a');
  await w.finish();
  assert.deepEqual(w.site.look(TOKEN, 'a'), [200, { state: 'none', why: 'not-listed', name: null }]);
  assert.deepEqual(w.site.look(TOKEN, 'b'), [200, { state: 'none', why: 'not-listed', name: null }]);
  assert.equal(w.state.reads.length, 1);
  w.clock.advance((cfg.late.noneKeepMin + 1) * 60_000);
  assert.deepEqual(w.site.look(TOKEN, 'a'), [202, { state: 'reading' }]);
  await w.finish();
  assert.equal(w.state.reads.length, 2);
  w.done();
});

test('one caller, and the line as a whole, can only ask for so much', async () => {
  const w = world();
  const many = Array.from({ length: cfg.late.perCallerPerHour + 1 }, (_, i) => addr(`Txken${'abcdefghij'[i]}`));
  // The line: only so many reads may wait at once, whoever asks.
  for (let i = 0; i < cfg.late.queueMax; i++) assert.equal(w.site.look(many[i], `caller-${i}`)[0], 202);
  assert.deepEqual(w.site.look(addr('TxkenLate'), 'someone-else'), [429, { state: 'refused', why: 'busy' }]);
  await w.finish();
  // One caller: a few an hour.
  const w2 = world();
  for (let i = 0; i < cfg.late.perCallerPerHour; i++) { assert.equal(w2.site.look(many[i], 'greedy')[0], 202); await w2.finish(); }
  assert.deepEqual(w2.site.look(many[cfg.late.perCallerPerHour], 'greedy'), [429, { state: 'refused', why: 'slow-down' }]);
  assert.equal(w2.site.look(many[cfg.late.perCallerPerHour], 'patient')[0], 202); // someone else is not held back by it
  await w2.finish();
  w2.clock.advance(3_600_001);
  assert.equal(w2.site.look(addr('TxkenNext'), 'greedy')[0], 202);
  await w2.finish();
  // A refusal starts no read.
  assert.equal(w2.state.reads.length, cfg.late.perCallerPerHour + 2);
  w.done(); w2.done();
});

test('an old late read is read again, and stands if the new read does not come off', async () => {
  const w = world();
  w.state.found.set(TOKEN, { state: 'done', pool: PAIR, fresh: false, look: look(PAIR) });
  w.state.answers.set(TOKEN, { state: 'refused', why: 'daily-limit' });
  assert.deepEqual(w.site.look(TOKEN, 'a'), [202, { state: 'reading' }]);
  await w.finish();
  assert.deepEqual(w.site.look(TOKEN, 'a'), [200, { state: 'done', pool: PAIR, look: look(PAIR) }]);
  w.done();
});

test('a launch with a look of its own goes to its page, or to a few fields when the page is no longer kept', () => {
  const w = world();
  w.state.found.set(TOKEN, { state: 'page', pool: PAIR });
  assert.deepEqual(w.site.look(TOKEN, 'a'), [200, { state: 'page', pool: PAIR, has_page: true, brief: { pool: PAIR, name: 'TOK', status: 'flagged', why: 'reason' } }]);
  w.state.found.set(GONE, { state: 'page', pool: GONE });
  assert.equal(w.site.look(GONE, 'a')[1].has_page, false);
  w.state.found.set(addr('Sxn'), { state: 'none', why: 'quote-coin' });
  assert.deepEqual(w.site.look(addr('Sxn'), 'a'), [200, { state: 'none', why: 'quote-coin', name: null }]);
  assert.deepEqual(w.site.look('<script>', 'a'), [400, { state: 'none', why: 'not-an-address' }]);
  assert.deepEqual(w.site.look(undefined, 'a'), [400, { state: 'none', why: 'not-an-address' }]);
  assert.equal(w.state.reads.length, 0);
  w.done();
});

test('a read that cannot be answered does not stop the line', async () => {
  const w = world();
  // The read ends at a launch's own page, and the store will not answer when asked about it.
  w.state.answers.set(TOKEN, { state: 'page', pool: PAIR });
  w.state.briefFails = true;
  assert.equal(w.site.look(TOKEN, 'a')[0], 202);
  await w.finish();
  assert.deepEqual(w.site.look(TOKEN, 'a'), [200, { state: 'failed', why: 'error', name: null }]);
  // The next address is read as usual.
  w.state.briefFails = false;
  const next = addr('TxkenNext');
  w.state.answers.set(next, { state: 'none', why: 'not-listed' });
  assert.equal(w.site.look(next, 'a')[0], 202);
  await w.finish();
  assert.deepEqual(w.site.look(next, 'a'), [200, { state: 'none', why: 'not-listed', name: null }]);
  w.done();
});

test('behind a proxy, each visitor is counted by the address the proxy names', async () => {
  const w = world({ callerHeader: 'X-Forwarded-For' });
  const server = await w.site.listen(0);
  const port = server.address().port;
  const ask = (a, from) => fetch(`http://127.0.0.1:${port}/api/look?a=${a}`, { headers: from ? { 'x-forwarded-for': from } : {} }).then((r) => r.status);
  const many = Array.from({ length: cfg.late.perCallerPerHour + 1 }, (_, i) => addr(`Txken${'abcdefghij'[i]}`));
  try {
    // The visitor can write anything in front; the proxy's own entry is the last one.
    for (let i = 0; i < cfg.late.perCallerPerHour; i++) { assert.equal(await ask(many[i], `made-up-${i}, 203.0.113.7`), 202); await w.finish(); }
    assert.equal(await ask(many[cfg.late.perCallerPerHour], 'someone-else, 203.0.113.7'), 429);
    assert.equal(await ask(many[cfg.late.perCallerPerHour], '203.0.113.8'), 202); // another visitor through the same proxy
    await w.finish();
  } finally {
    await new Promise((r) => server.close(r));
    w.done();
  }
});

test('over http: the built files and nothing else', async () => {
  const w = world();
  const server = await w.site.listen(0);
  const port = server.address().port;
  // A raw request, so the path goes out exactly as written.
  const get = (path, method = 'GET') => new Promise((ok, bad) => {
    const r = request({ host: '127.0.0.1', port, path, method }, (res) => { let body = ''; res.setEncoding('utf8'); res.on('data', (c) => { body += c; }); res.on('end', () => ok({ status: res.statusCode, type: res.headers['content-type'], sniff: res.headers['x-content-type-options'], cache: res.headers['cache-control'], body })); });
    r.on('error', bad); r.end();
  });
  try {
    const home = await get('/');
    assert.equal(home.status, 200);
    assert.match(home.type, /^text\/html/);
    assert.equal(home.sniff, 'nosniff');
    assert.match(home.body, /<title>home/);
    assert.equal((await get('/index.html?x=1')).status, 200);
    assert.equal((await get(`/data/launch/${PAIR}.json`)).body, '{"pool":"x"}');
    // Outside the built site, however the path is written.
    for (const p of ['/../package.json', '/%2e%2e/package.json', '/..%2fpackage.json', '/data/..%2f..%2fpackage.json', '/data/%2e%2e/%2e%2e/%2e%2e/package.json', '//etc/passwd', '/%00', '/%zz', '/..%5cpackage.json', '/..%5c..%5cpackage.json', '/data%5c..%5c..%5cpackage.json', '/NUL.json', '/nul.html', '/con%20.json', '/LPT1.html', '/data/conout$.json', '/data/CON.json', '/COM1.txt', '/C:%5cWindows%5cwin.ini']) {
      const r = await get(p);
      assert.equal(r.status, 404, p);
      assert.doesNotMatch(r.body, /launch-replay/, p);
    }
    assert.equal((await get('/notes.md')).status, 404); // a kind of file the site does not have
    assert.equal((await get('/missing.html')).status, 404);
    assert.equal((await get('/', 'POST')).status, 405);
    // The one live question.
    const bad = await get('/api/look?a=nope');
    assert.equal(bad.status, 400);
    assert.equal(bad.cache, 'no-store');
    assert.deepEqual(JSON.parse(bad.body), { state: 'none', why: 'not-an-address' });
    assert.equal((await get('/api/look')).status, 400);
    assert.equal((await get('/api/other')).status, 404);
    // Asking whether the question is there starts no read.
    const head = await get(`/api/look?a=${TOKEN}`, 'HEAD');
    assert.deepEqual([head.status, head.body, w.state.reads.length], [200, '', 0]);
    const first = await get(`/api/look?a=${TOKEN}`);
    assert.equal(first.status, 202);
    assert.equal(w.state.reads.length, 1);
    assert.deepEqual(JSON.parse(first.body), { state: 'reading' });
    await w.finish();
  } finally {
    await new Promise((r) => server.close(r));
    w.done();
  }
});

test('every ask over the wire is counted: so many a minute from one caller, and so many from everybody', async () => {
  const tight = { ...cfg, late: { ...cfg.late, asksPerCallerPerMin: 3, asksPerMin: 7, callersKept: 2 } };
  const w = world({ callerHeader: 'x-lr-caller', cfg: tight });
  const server = await w.site.listen(0);
  const { port } = server.address();
  const ask = (path, from) => fetch(`http://127.0.0.1:${port}${path}`, { headers: { 'x-lr-caller': from } }).then(async (r) => [r.status, (await r.json()).why ?? null]);
  try {
    w.state.found.set(TOKEN, { state: 'none', why: 'not-listed' }); // an answer that costs no read
    const a = [];
    for (let i = 0; i < 5; i++) a.push(await ask(`/api/look?a=${TOKEN}`, 'one'));
    assert.deepEqual(a.map((x) => x[0]), [200, 200, 200, 429, 429]);
    assert.equal(a[4][1], 'too-fast');
    // A wallet ask counts against the same minute, and another caller has a share of their own.
    assert.deepEqual(await ask(`/api/wallet?a=${TOKEN}`, 'one'), [429, 'too-fast']);
    assert.equal((await ask(`/api/look?a=${TOKEN}`, 'two'))[0], 200);
    // Everybody together: the eighth ask of the minute is turned away as "busy", whoever sends it.
    assert.deepEqual(await ask(`/api/look?a=${TOKEN}`, 'three'), [429, 'busy']);
    assert.equal(w.state.reads.length, 0);
    // A minute on, the counts start again.
    w.clock.advance(60_000);
    assert.equal((await ask(`/api/look?a=${TOKEN}`, 'one'))[0], 200);
  } finally { server.close(); w.done(); }
});

test('one caller has a day\'s share of reads as well as an hour\'s, and the day has a limit on what is sent', async () => {
  // Reads: three a day for one caller here, however the hours fall.
  const tight = { ...cfg, late: { ...cfg.late, perCallerPerDay: 3, perCallerPerHour: 2 } };
  const w = world({ cfg: tight });
  const fresh = (i) => addr(`Tok${'abcdefgh'[i]}`);
  assert.equal(w.site.look(fresh(0), 'one')[0], 202);
  assert.equal(w.site.look(fresh(1), 'one')[0], 202);
  assert.deepEqual(w.site.look(fresh(2), 'one'), [429, { state: 'refused', why: 'slow-down' }]); // the hour's share
  await w.finish();
  w.clock.advance(3_600_001);
  assert.equal(w.site.look(fresh(3), 'one')[0], 202);
  await w.finish();
  w.clock.advance(3_600_001);
  assert.deepEqual(w.site.look(fresh(4), 'one'), [429, { state: 'refused', why: 'daily-limit' }]); // the day's share
  assert.equal(w.site.look(fresh(4), 'two')[0], 202); // somebody else still has theirs
  await w.finish();
  assert.equal(w.state.reads.length, 4);
  w.clock.advance(24 * 3_600_000);
  assert.equal(w.site.look(fresh(5), 'one')[0], 202); // a new day
  await w.finish();
  w.done();

  // Bytes: once the day's allowance has been sent, every ask is turned away until the day turns.
  const small = { ...cfg, late: { ...cfg.late, bytesPerDay: 100 } };
  const b = world({ callerHeader: 'x-lr-caller', cfg: small });
  b.state.found.set(TOKEN, { state: 'none', why: 'not-listed' });
  const server = await b.site.listen(0);
  const { port } = server.address();
  const ask = () => fetch(`http://127.0.0.1:${port}/api/look?a=${TOKEN}`, { headers: { 'x-lr-caller': 'c' } }).then(async (r) => [r.status, (await r.json()).why]);
  try {
    const seen = [];
    for (let i = 0; i < 6; i++) seen.push(await ask());
    const firstNo = seen.findIndex((s) => s[0] === 429);
    assert.ok(firstNo >= 1 && firstNo <= 3, `refused from ask ${firstNo}`); // each answer is about 50 bytes
    assert.deepEqual(seen[5], [429, 'daily-limit']);
    b.clock.advance(24 * 3_600_000);
    assert.equal((await ask())[0], 200);
  } finally { server.close(); b.done(); }

  // One caller's share of the bytes is used up long before the day's: they are turned away, nobody else is.
  const shared = { ...cfg, late: { ...cfg.late, bytesPerDay: 1_000_000, bytesPerCallerPerDay: 100 } };
  const c = world({ callerHeader: 'x-lr-caller', cfg: shared });
  c.state.found.set(TOKEN, { state: 'none', why: 'not-listed' });
  const server2 = await c.site.listen(0);
  const port2 = server2.address().port;
  const askAs = (who) => fetch(`http://127.0.0.1:${port2}/api/look?a=${TOKEN}`, { headers: { 'x-lr-caller': who } }).then(async (r) => [r.status, (await r.json()).why]);
  try {
    const mine = [];
    for (let i = 0; i < 6; i++) mine.push(await askAs('greedy'));
    assert.deepEqual(mine[0], [200, 'not-listed']);
    assert.deepEqual(mine[5], [429, 'daily-limit']);
    assert.deepEqual(await askAs('someone-else'), [200, 'not-listed']);
  } finally { server2.close(); c.done(); }
});
