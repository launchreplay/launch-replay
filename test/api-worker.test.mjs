// The door between the site on Cloudflare and the live server: what it lets through, and what it never does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import defaultExport, { answer, callerKey, localLimiter, ADDRESS, CALLER_HEADER } from '../deploy/cloudflare/api-worker.mjs';
import { ADDRESS as LATE_ADDRESS } from '../src/late.mjs';

const A = 'So11111111111111111111111111111111111111112';
const ask = (path, init = {}) => new Request(`https://site.example${path}`, init);
// A stand-in for the box: records what reached it and answers as told.
const boxOf = (reply) => { const seen = []; return { seen, fetch: async (url, init) => { seen.push({ url, init }); return typeof reply === 'function' ? reply(url, init) : reply; } }; };
const jsonReply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });

test('the door tests an address exactly as the live server does', () => {
  assert.equal(ADDRESS.source, LATE_ADDRESS.source);
  assert.equal(ADDRESS.flags, LATE_ADDRESS.flags);
});

test('a good question reaches the box with the address, the caller, and nothing else of the visitor\'s', async () => {
  const box = boxOf(jsonReply(202, { state: 'reading' }));
  const r = await answer(ask(`/api/look?a=${A}&extra=1`, { headers: { 'cf-connecting-ip': '203.0.113.7', Cookie: 'x=1', Authorization: 'Bearer nope', [CALLER_HEADER]: 'forged' } }), { box });
  assert.equal(r.status, 202);
  assert.deepEqual(await r.json(), { state: 'reading' });
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.equal(box.seen.length, 1);
  assert.equal(box.seen[0].url, `http://box/api/look?a=${A}`);
  assert.deepEqual(Object.keys(box.seen[0].init.headers).sort(), ['Accept', CALLER_HEADER].sort());
  assert.equal(box.seen[0].init.headers[CALLER_HEADER], '203.0.113.7'); // Cloudflare's header, never the visitor's own
  assert.equal(box.seen[0].init.method, 'GET');
});

test('one visitor is one share: an IPv4 address, or the /64 an IPv6 address sits in', async () => {
  assert.equal(callerKey('203.0.113.7'), '203.0.113.7');
  assert.equal(callerKey('::ffff:203.0.113.7'), '203.0.113.7');
  // Every address in one /64 is the same visitor, however it is written.
  const same = ['2001:db8:12:3400::1', '2001:0db8:0012:3400:ffff:ffff:ffff:ffff', '2001:DB8:12:3400:a:b:c:d', '2001:db8:12:3400::'];
  assert.deepEqual([...new Set(same.map(callerKey))], ['2001:db8:12:3400::/64']);
  assert.notEqual(callerKey('2001:db8:12:3401::1'), callerKey('2001:db8:12:3400::1'));
  assert.equal(callerKey('::1'), '0:0:0:0::/64');
  assert.equal(callerKey('fe80::1%eth0'), 'fe80:0:0:0::/64');
  // Anything that is not an address shares the one allowance for the unknown.
  for (const bad of [null, undefined, '', 'unknown', 'not an ip', '1.2.3', '2001:db8::1::2', '1:2:3:4:5:6:7:8:9', '12345::1', 'g::1', '203.0.113.7, 198.51.100.1']) assert.equal(callerKey(bad), 'unknown', String(bad));
  // The share is what the limiter counts and what the box is told. The address itself goes no further.
  const box = boxOf(() => jsonReply(200, {}));
  const keys = [];
  await answer(ask(`/api/look?a=${A}`, { headers: { 'cf-connecting-ip': '2001:db8:12:3400:1:2:3:4' } }), { box, limiter: { limit: async ({ key }) => { keys.push(key); return { success: true }; } } });
  assert.deepEqual(keys, ['2001:db8:12:3400::/64']);
  assert.equal(box.seen[0].init.headers[CALLER_HEADER], '2001:db8:12:3400::/64');
});

test('a visitor with no address on the request shares one allowance with every other such visitor', async () => {
  const box = boxOf(jsonReply(200, { state: 'none', why: 'nothing-there', name: null }));
  await answer(ask(`/api/wallet?a=${A}`), { box });
  assert.equal(box.seen[0].init.headers[CALLER_HEADER], 'unknown');
  assert.equal(box.seen[0].url, `http://box/api/wallet?a=${A}`);
});

test('nothing but the two questions, asked with GET and a real address, reaches the box', async () => {
  const box = boxOf(jsonReply(200, {}));
  const cases = [
    [ask(`/api/look?a=${A}`, { method: 'POST' }), 405],
    [ask(`/api/look?a=${A}`, { method: 'DELETE' }), 405],
    [ask(`/api/other?a=${A}`), 404],
    [ask(`/api/look/../../etc/passwd?a=${A}`), 404],
    [ask('/api/look'), 400],
    [ask('/api/look?a=short'), 400],
    [ask(`/api/look?a=${A}%0d%0aX-Injected:1`), 400],
    [ask(`/api/look?a=${'1'.repeat(45)}`), 400],
    [ask(`/api/wallet?a=${A.replace('S', '0')}`), 400], // 0 is not in the alphabet
    [ask(`/api/look?a=${A}`, { method: 'HEAD' }), 200],
  ];
  for (const [req, status] of cases) assert.equal((await answer(req, { box })).status, status, `${req.method} ${req.url}`);
  assert.equal(box.seen.length, 0);
  assert.equal((await answer(ask(`/api/look?a=${A}`, { method: 'POST' }), { box })).headers.get('allow'), 'GET, HEAD');
});

test('a visitor past the allowance is told to slow down, and the box hears nothing', async () => {
  const box = boxOf(() => jsonReply(200, {}));
  const keys = [];
  const limiter = { limit: async ({ key }) => { keys.push(key); return { success: keys.length <= 2 }; } };
  const go = () => answer(ask(`/api/look?a=${A}`, { headers: { 'cf-connecting-ip': '198.51.100.9' } }), { box, limiter });
  assert.equal((await go()).status, 200);
  assert.equal((await go()).status, 200);
  const r = await go();
  assert.equal(r.status, 429);
  assert.deepEqual(await r.json(), { state: 'refused', why: 'too-fast' });
  assert.equal(r.headers.get('retry-after'), '60');
  assert.equal(box.seen.length, 2);
  assert.deepEqual(keys, ['198.51.100.9', '198.51.100.9', '198.51.100.9']);
  // A limiter that breaks does not take the site down with it: the box's own limits still stand.
  const broken = { limit: async () => { throw new Error('down'); } };
  assert.equal((await answer(ask(`/api/look?a=${A}`), { box, limiter: broken })).status, 200);
});

test('an ask made from another site\'s page is turned away; the site\'s own pages and plain programs are not', async () => {
  const box = boxOf(() => jsonReply(200, {}));
  const from = (site) => answer(ask(`/api/look?a=${A}`, { headers: site === null ? {} : { 'sec-fetch-site': site } }), { box });
  for (const site of ['cross-site', 'same-site', 'anything-else']) {
    const r = await from(site);
    assert.equal(r.status, 403, site);
    assert.deepEqual(await r.json(), { state: 'refused', why: 'elsewhere' });
  }
  assert.equal(box.seen.length, 0);
  for (const site of ['same-origin', 'none', null]) assert.equal((await from(site)).status, 200, String(site));
  assert.equal(box.seen.length, 3);
});

test('the Worker\'s own counts: so many asks a period for a key, forgotten when the period is over', async () => {
  let t = 1_000_000;
  const l = localLimiter({ limit: 3, periodMs: 60_000, maxKeys: 2, now: () => t });
  const ask1 = (key) => l.limit({ key }).success;
  assert.deepEqual([ask1('a'), ask1('a'), ask1('a'), ask1('a'), ask1('a')], [true, true, true, false, false]);
  assert.equal(ask1('b'), true); // another visitor has a share of their own
  t += 59_999;
  assert.equal(ask1('a'), false);
  t += 1;
  assert.deepEqual([ask1('a'), ask1('a'), ask1('a'), ask1('a')], [true, true, true, false]); // a new period
  // Never more keys held than asked for: the oldest is let go, and starts again if it comes back.
  assert.equal(ask1('c'), true);
  assert.equal(ask1('d'), true);
  assert.equal(ask1('a'), true);
});

test('everybody together has a count as well, and past it the answer is "busy"', async () => {
  const box = boxOf(() => jsonReply(200, {}));
  const everyone = localLimiter({ limit: 2, maxKeys: 1 });
  const from = (ip) => answer(ask(`/api/look?a=${A}`, { headers: { 'cf-connecting-ip': ip } }), { box, limiter: localLimiter({ limit: 5 }), everyone });
  assert.equal((await from('203.0.113.1')).status, 200);
  assert.equal((await from('203.0.113.2')).status, 200);
  const r = await from('203.0.113.3');
  assert.equal(r.status, 429);
  assert.deepEqual(await r.json(), { state: 'refused', why: 'busy' });
  assert.equal(box.seen.length, 2);
  // The Worker as deployed: with no box bound it fails plainly, and it never throws.
  const bare = await defaultExport.fetch(ask(`/api/look?a=${A}`), {});
  assert.equal(bare.status, 503);
});

test('the box\'s own answers pass through; anything else becomes one plain failure', async () => {
  for (const status of [200, 202, 400, 404, 429, 500]) {
    const r = await answer(ask(`/api/look?a=${A}`), { box: boxOf(jsonReply(status, { state: 'x' })) });
    assert.equal(r.status, status);
    assert.equal(r.headers.get('content-type'), 'application/json; charset=utf-8');
  }
  const failed = { state: 'failed', why: 'error' };
  const bad = [
    boxOf(new Response('<html>', { status: 200, headers: { 'Content-Type': 'text/html' } })), // not the live server's answer
    boxOf(new Response('not json', { status: 200, headers: { 'Content-Type': 'application/json' } })),
    boxOf(jsonReply(302, {})), boxOf(jsonReply(503, {})), boxOf(jsonReply(201, {})),
    boxOf(() => { throw new Error('tunnel down'); }),
    boxOf(jsonReply(200, { big: 'x'.repeat(2_100_000) })),
  ];
  for (const box of bad) {
    const r = await answer(ask(`/api/look?a=${A}`), { box });
    assert.equal(r.status, 503);
    assert.deepEqual(await r.json(), failed);
  }
  // No box at all: the same plain failure, as JSON, so the page says "the read failed" and not "no server".
  const none = await answer(ask(`/api/look?a=${A}`), {});
  assert.equal(none.status, 503);
  assert.deepEqual(await none.json(), failed);
  // Nothing the box sets beyond its body and status goes back to the visitor.
  const chatty = await answer(ask(`/api/look?a=${A}`), { box: boxOf(new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json', 'Set-Cookie': 'a=b', 'X-Internal': '1' } })) });
  assert.equal(chatty.headers.get('set-cookie'), null);
  assert.equal(chatty.headers.get('x-internal'), null);
});
