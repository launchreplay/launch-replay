// A pasted wallet: its tokens from Solana, set against the record. Made-up data throughout: no real wallet or token.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWallet, holdingsFrom, worth, sortRows } from '../src/wallet.mjs';
import { createSite } from '../src/serve.mjs';
import { BudgetError } from '../src/coingecko.mjs';
import { TOKEN_PROGRAM } from '../src/ata.mjs';
import { cfg, SOL, memoryDbClock } from './helpers.mjs';

// Made-up addresses, in the letters a Solana address may use (no 0, O, I or l).
const addr = (name) => (name + 'x'.repeat(40)).slice(0, 40);
const tag = (i) => [...String(i).padStart(4, '0')].map((d) => 'abcdefghij'[d]).join('');
const WALLET = addr('WaxA'), OTHER = addr('PairA'), EMPTY = addr('Nobody');
const FLAGGED = addr('MintFxag'), LATE = addr('MintLate'), DUST = addr('MintDust'), BIG = addr('MintBig'), GHOST = addr('MintGhost'), FAKE = addr('MintFake'), NFT = addr('MintNft');
const acct = (mint, amount, decimals = 6) => ({ account: { data: { parsed: { info: { mint, tokenAmount: { amount: String(amount), decimals } } } } } });
const SYSTEM = '11111111111111111111111111111111';

function world({ accounts = null, tokens2022 = [], kinds = {}, prices = null, calls = 0 } = {}) {
  const clock = memoryDbClock(Date.parse('2026-12-10T12:00:00Z'));
  const state = { rpc: [], cg: [], days: new Map(), calls, cgFails: false, rpcFails: false, logs: [] };
  const held = accounts ?? [acct(FLAGGED, 5_000_000), acct(LATE, 2_000_000), acct(DUST, 1_000_000), acct(BIG, 3_000_000), acct(GHOST, 9_000_000), acct(FAKE, 1_000_000_000_000),
    acct(NFT, 1, 0), acct(SOL, 4_000_000_000, 9), acct(addr('MintZero'), 0), acct(BIG, 1_000_000)];
  const sol = { rpc: async (method, params) => {
    state.rpc.push(method);
    if (state.rpcFails) return { ok: false, error: 'down' };
    if (method === 'getAccountInfo') {
      const k = kinds[params[0]] ?? (params[0] === WALLET ? 'wallet' : params[0].startsWith('Pair') ? 'other' : 'none');
      return { ok: true, result: { value: k === 'none' ? null : { owner: k === 'wallet' ? SYSTEM : TOKEN_PROGRAM, executable: false } } };
    }
    if (method === 'getTokenAccountsByOwner') return { ok: true, result: { value: params[0] === EMPTY ? [] : params[1].programId === TOKEN_PROGRAM ? held : tokens2022 } };
    return { ok: false, error: 'unexpected' };
  } };
  const listed = prices ?? { [DUST]: { symbol: 'DUST', price_usd: '0.0000001', total_reserve_in_usd: '900' }, [BIG]: { symbol: 'BIG', price_usd: '2.5', total_reserve_in_usd: '50000' },
    [FAKE]: { symbol: 'FREE', price_usd: '12', total_reserve_in_usd: '0.4' }, [FLAGGED]: { symbol: 'FLG', price_usd: '0.01', total_reserve_in_usd: '0' }, [LATE]: { symbol: 'LT', price_usd: '1', total_reserve_in_usd: '8000' } };
  const cg = { calls: () => state.calls, tokensMulti: async (network, mints) => {
    state.cg.push(mints);
    if (state.cgFails === 'budget') throw new BudgetError(1, 1);
    if (state.cgFails) return { ok: false, status: 500 };
    return { ok: true, body: { data: mints.filter((m) => listed[m]).map((m) => ({ attributes: { address: m, ...listed[m] } })) } };
  } };
  const db = { bumpDay: (name, day, max) => { const k = `${name}:${day}`, n = state.days.get(k) ?? 0; if (n >= max) return { allowed: false, n }; state.days.set(k, n + 1); return { allowed: true, n: n + 1 }; } };
  const late = {
    find: (a) => (a === FLAGGED ? { state: 'page', pool: addr('PairFxag') } : a === LATE ? { state: 'done', pool: addr('PairLate'), at: '2026-12-09T08:00:00Z', fresh: false, look: { name: 'LATER', status: 'passed', why: null, image: 'assets/tok/abc.png' } } : null),
    brief: () => ({ name: 'FLAGGY', status: 'flagged', why: 'One wallet can take the money out', flagged_min: 2.2, created_at: '2026-12-08T10:00:00Z', outcome: { horizon: 'h1', class: 'emptied', cause: 'pulled' } }),
  };
  const wallet = createWallet({ sol, cg, db, cfg, late, now: clock.now, log: (m) => state.logs.push(m) });
  return { wallet, state, clock, sol };
}

test('token accounts are added up by token; empty ones, NFTs and the money coins are counted apart', () => {
  const h = holdingsFrom([acct(BIG, 3), acct(BIG, 4), acct(DUST, 0), acct(NFT, 1, 0), acct(SOL, 5, 9), acct(addr('MintMany'), 7, 0), { account: { data: 'base64' } }, acct('not an address', 5), acct(FAKE, '1e9')], cfg);
  assert.deepEqual(h.tokens.map((t) => [t.mint, t.raw]), [[BIG, 7n], [addr('MintMany'), 7n]]);
  assert.deepEqual([h.nfts, h.money, h.unread], [1, 1, 3]);
});

test('a holding is never worth more than its pools hold of the token', () => {
  assert.deepEqual(worth(10, 2, 5000), { usd: 20, capped: false });
  assert.deepEqual(worth(1_000_000, 12, 0.4), { usd: 0.4, capped: true });
  assert.deepEqual(worth(10, null, 5000), { usd: null, capped: false });
  assert.deepEqual(worth(10, 2, null), { usd: 20, capped: false });
});

test('a wallet\'s tokens are set against the record, and leftovers with no record are folded away', async () => {
  const w = world();
  const r = await w.wallet.read(WALLET);
  assert.equal(r.state, 'done');
  assert.deepEqual(r.counts, { held: 6, not_listed: 0, nfts: 1, money: 1, unread: 0 });
  assert.equal(r.priced, 'all');
  const by = Object.fromEntries(r.tokens.map((t) => [t.mint, t]));
  // A launch that had a look of its own: the call, the minute, and how it ended. Shown even though it is worth nothing.
  assert.deepEqual(by[FLAGGED].rec, { kind: 'look', status: 'flagged', why: 'One wallet can take the money out', flagged_min: 2.2, outcome: { horizon: 'h1', class: 'emptied', cause: 'pulled' }, at: '2026-12-08T10:00:00Z' });
  assert.equal(by[FLAGGED].name, 'FLAGGY');
  assert.equal(by[FLAGGED].fold, false);
  assert.deepEqual([by[FLAGGED].usd, by[FLAGGED].capped], [0, true]);
  // A late read on file.
  assert.deepEqual([by[LATE].rec.kind, by[LATE].rec.status, by[LATE].name, by[LATE].image, by[LATE].fold], ['late', 'passed', 'LATER', 'assets/tok/abc.png', false]);
  // No record: a real holding is listed; one worth under a dollar, one with a made-up price over an empty pool, and
  // one CoinGecko has no pool for are folded away. The two accounts of one token are one row.
  assert.deepEqual([by[BIG].rec, by[BIG].fold, by[BIG].usd, by[BIG].amount, by[BIG].name], [null, false, 10, 4, 'BIG']);
  assert.deepEqual([by[DUST].fold, by[DUST].usd < 1], [true, true]);
  assert.deepEqual([by[FAKE].fold, by[FAKE].usd, by[FAKE].capped], [true, 0.4, true]);
  assert.deepEqual([by[GHOST].fold, by[GHOST].no_pool, by[GHOST].usd, by[GHOST].name], [true, true, null, null]);
  // Checked tokens lead, flagged first.
  assert.deepEqual(r.tokens.slice(0, 3).map((t) => t.mint), [FLAGGED, LATE, BIG]);
  // One CoinGecko call for the lot, and the wallet's address is in no log line.
  assert.equal(w.state.cg.length, 1);
  assert.ok(w.state.logs.length && !w.state.logs.some((l) => l.includes(WALLET)));
  // Asked again within a few minutes: nothing is read.
  const before = w.state.rpc.length;
  assert.deepEqual(await w.wallet.read(WALLET), r);
  assert.deepEqual(w.wallet.cached(WALLET), r);
  assert.equal(w.state.rpc.length, before);
  w.clock.advance((cfg.wallet.keepMin + 1) * 60_000);
  assert.equal(w.wallet.cached(WALLET), null);
});

test('a token, a pool and an empty address are not wallets; a wallet with no SOL left still is', async () => {
  const w = world();
  assert.deepEqual(await w.wallet.read(OTHER), { state: 'none', why: 'not-a-wallet' });
  assert.deepEqual(w.state.rpc, ['getAccountInfo']); // its token accounts are never asked for
  assert.deepEqual(await w.wallet.read(EMPTY), { state: 'none', why: 'nothing-there' });
  assert.deepEqual(await w.wallet.read('<script>'), { state: 'none', why: 'not-an-address' });
  // No account of its own, but token accounts: an emptied wallet.
  const gone = addr('WaxGone');
  const r = await w.wallet.read(gone);
  assert.equal(r.state, 'done');
  assert.equal(r.counts.held, 6);
  assert.deepEqual(await w.wallet.kind(gone), { ok: true, kind: 'none' });
});

test('a price that was not read is never taken for "no pool", and nothing is folded on it', async () => {
  const w = world();
  w.state.cgFails = true;
  const r = await w.wallet.read(WALLET);
  assert.equal(r.priced, 'none');
  assert.ok(r.tokens.every((t) => t.usd === null && t.no_pool === false && t.fold === false));
  // Out of calls: the same, and the budget error goes no further.
  const w2 = world();
  w2.state.cgFails = 'budget';
  assert.equal((await w2.wallet.read(WALLET)).priced, 'none');
  // Past the line where new looks stop, CoinGecko is not asked at all.
  const w3 = world({ calls: cfg.budget.looksStop });
  const r3 = await w3.wallet.read(WALLET);
  assert.equal(w3.state.cg.length, 0);
  assert.deepEqual([r3.priced, r3.tokens.some((t) => t.fold), r3.tokens.filter((t) => t.rec).length], ['none', false, 2]);
});

test('a wallet holding a great many tokens costs three CoinGecko calls at most, and says how many it left out', async () => {
  const many = Array.from({ length: cfg.wallet.maxListed + 25 }, (_, i) => acct(addr(`Mint${tag(i)}`), 1_000_000));
  const w = world({ accounts: [...many, acct(FLAGGED, 5)] });
  const r = await w.wallet.read(WALLET);
  assert.equal(w.state.cg.length, Math.ceil(cfg.wallet.maxPriced / cfg.wallet.perCall));
  assert.ok(w.state.cg.every((g) => g.length <= cfg.wallet.perCall));
  assert.deepEqual([r.tokens.length, r.counts.held, r.counts.not_listed, r.priced], [cfg.wallet.maxListed, cfg.wallet.maxListed + 26, 26, 'some']);
  // The token on record is listed and priced, whatever its place among the accounts.
  assert.ok(w.state.cg[0].includes(FLAGGED) && r.tokens[0].mint === FLAGGED);
  // Tokens past the ones priced are not folded: nothing is known about them.
  assert.ok(r.tokens.filter((t) => !w.state.cg.flat().includes(t.mint)).every((t) => !t.fold && !t.no_pool));
});

test('only so many wallets are read in a day, and a failed Solana read is a failure, never an empty wallet', async () => {
  const w = world();
  w.state.days.set('wallet:2026-12-10', cfg.wallet.perDay);
  assert.deepEqual(await w.wallet.read(WALLET), { state: 'refused', why: 'daily-limit' });
  const w2 = world();
  w2.state.rpcFails = true;
  assert.deepEqual(await w2.wallet.read(WALLET), { state: 'failed', why: 'solana' });
  assert.deepEqual(await w2.wallet.kind(WALLET), { ok: false });
  assert.equal(w2.wallet.cached(WALLET), null);
});

test('asking what is at an address has a day\'s allowance of its own, and a wallet\'s list is read with a size limit', async () => {
  // Past the allowance nothing is asked of Solana: a wallet read is refused, and the bare question gets no answer.
  const w = world();
  w.state.days.set('wallet-kind:2026-12-10', cfg.wallet.kindsPerDay);
  assert.deepEqual(await w.wallet.read(WALLET), { state: 'refused', why: 'daily-limit' });
  assert.deepEqual(await w.wallet.kind(addr('PairThing')), { ok: false, why: 'daily-limit' });
  assert.deepEqual(w.state.rpc, []);
  // An address that is not a wallet costs a read, and is counted: it is never free to ask.
  const w2 = world();
  assert.deepEqual(await w2.wallet.read(addr('PairThing')), { state: 'none', why: 'not-a-wallet' });
  assert.equal(w2.state.days.get('wallet-kind:2026-12-10'), 1);
  assert.equal(w2.state.days.get('wallet:2026-12-10'), undefined);
  // The same address asked again inside its keep time is answered from memory and counted once.
  await w2.wallet.kind(addr('PairThing'));
  assert.equal(w2.state.days.get('wallet-kind:2026-12-10'), 1);
  // The list of a wallet's token accounts is asked for with the limit from the settings.
  const w3 = world();
  const limits = [];
  const rpc = w3.sol.rpc;
  w3.sol.rpc = async (method, params, opts) => { if (method === 'getTokenAccountsByOwner') limits.push(opts?.maxBytes); return rpc(method, params, opts); };
  assert.equal((await w3.wallet.read(WALLET)).state, 'done');
  assert.deepEqual(limits, [cfg.wallet.maxAnswerBytes, cfg.wallet.maxAnswerBytes]);
  // A list too big to read is said to be too many tokens, not a failure to try again.
  const w4 = world();
  const rpc4 = w4.sol.rpc;
  w4.sol.rpc = async (method, params, opts) => (method === 'getTokenAccountsByOwner' ? { ok: false, status: 200, error: 'too big' } : rpc4(method, params, opts));
  assert.deepEqual(await w4.wallet.read(WALLET), { state: 'none', why: 'too-many' });
  // Asked again, the same answer comes from memory: no further read of Solana, and no further wallet off the day's count.
  const before = [w4.state.rpc.length, w4.state.days.get('wallet:2026-12-10')];
  assert.deepEqual(await w4.wallet.read(WALLET), { state: 'none', why: 'too-many' });
  assert.deepEqual([w4.state.rpc.length, w4.state.days.get('wallet:2026-12-10')], before);
  // Asking what is at an address asks for none of the account's data, with a small limit on the answer.
  const w5 = world();
  const asked = [];
  const rpc5 = w5.sol.rpc;
  w5.sol.rpc = async (method, params, opts) => { if (method === 'getAccountInfo') asked.push([params[1], opts]); return rpc5(method, params, opts); };
  await w5.wallet.kind(WALLET);
  assert.deepEqual(asked, [[{ encoding: 'base64', dataSlice: { offset: 0, length: 0 }, commitment: 'confirmed' }, { maxBytes: 16_384 }]]);
});

test('rows sort with checked tokens first, flagged leading, then by what they are worth', () => {
  const rows = [{ name: 'c', usd: 5, rec: null }, { name: 'a', usd: 9, rec: { status: 'passed' } }, { name: 'd', usd: null, rec: null }, { name: 'b', usd: 1, rec: { status: 'flagged' } }, { name: 'e', usd: 50, rec: null }];
  assert.deepEqual(sortRows(rows).map((r) => r.name), ['b', 'a', 'e', 'c', 'd']);
});

// ---- the served site
function site(opts = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'lr-wallet-'));
  writeFileSync(join(dir, 'index.html'), '<!doctype html><title>home</title>');
  const w = world(opts.world);
  const reads = [];
  const late = { find: () => null, brief: () => null, read: async (a) => { reads.push(a); return { state: 'none', why: 'not-listed' }; } };
  const s = createSite({ dir, late, cfg, wallet: w.wallet, now: w.clock.now });
  return { ...w, s, reads, done: () => rmSync(dir, { recursive: true, force: true }) };
}

test('a pasted wallet is sent to the wallet\'s page with no late read, and a token is read as before', async () => {
  const t = site();
  assert.deepEqual(t.s.look(WALLET, 'a'), [202, { state: 'reading' }]);
  await t.s.idle();
  assert.deepEqual(t.s.look(WALLET, 'a'), [200, { state: 'wallet' }]);
  // An address with no account at all goes the same way: the wallet's page says whether anything is there.
  t.s.look(EMPTY, 'a');
  await t.s.idle();
  assert.deepEqual(t.s.look(EMPTY, 'a'), [200, { state: 'wallet' }]);
  assert.deepEqual(t.reads, []);
  // Neither used up the caller's late reads: every one of them is still there.
  for (let i = 0; i < cfg.late.perCallerPerHour; i++) { assert.equal(t.s.look(addr(`Pair${tag(i)}`), 'a')[0], 202); await t.s.idle(); }
  assert.equal(t.reads.length, cfg.late.perCallerPerHour);
  assert.deepEqual(t.s.look(addr('PairLast'), 'a'), [429, { state: 'refused', why: 'slow-down' }]);
  t.done();
});

test('when Solana gives no answer about an address, it is read as a token, as before', async () => {
  const t = site();
  t.state.rpcFails = true;
  t.s.look(WALLET, 'a');
  await t.s.idle();
  assert.deepEqual(t.reads, [WALLET]);
  t.done();
});

test('the wallet question: one read however many ask, a share for each caller, and no answer without the wallet reader', async () => {
  const t = site();
  const [a, b] = await Promise.all([t.s.walletLook(WALLET, 'a'), t.s.walletLook(WALLET, 'b')]);
  assert.equal(a[0], 200);
  assert.equal(a[1].state, 'done');
  assert.deepEqual(b, a);
  assert.equal(t.state.rpc.filter((m) => m === 'getTokenAccountsByOwner').length, 2); // one read: two token programs
  assert.deepEqual(await t.s.walletLook(OTHER, 'a'), [200, { state: 'none', why: 'not-a-wallet' }]);
  assert.deepEqual(await t.s.walletLook('nope', 'a'), [400, { state: 'none', why: 'not-an-address' }]);
  // A caller's share. An answer already in hand costs nothing.
  const t2 = site();
  for (let i = 0; i < cfg.wallet.perCallerPerHour; i++) assert.equal((await t2.s.walletLook(addr(`Nobody${tag(i)}`), 'greedy'))[0], 200);
  assert.deepEqual(await t2.s.walletLook(WALLET, 'greedy'), [429, { state: 'refused', why: 'slow-down' }]);
  assert.equal((await t2.s.walletLook(WALLET, 'patient'))[0], 200);
  assert.equal((await t2.s.walletLook(WALLET, 'greedy'))[0], 200);
  // The day's allowance used up.
  t2.state.days.set('wallet:2026-12-10', cfg.wallet.perDay);
  assert.deepEqual(await t2.s.walletLook(addr('WaxNew'), 'patient'), [429, { state: 'refused', why: 'daily-limit' }]);
  // A site started without the wallet reader does not have the question.
  const dir = mkdtempSync(join(tmpdir(), 'lr-wallet-'));
  const plain = createSite({ dir, late: { find: () => null }, cfg });
  assert.deepEqual(await plain.walletLook(WALLET, 'a'), [404, { state: 'none', why: 'no-such-question' }]);
  rmSync(dir, { recursive: true, force: true });
  t.done(); t2.done();
});

test('asking what an address is has an allowance of its own; past it, an address is read as a token and nothing is handed back', async () => {
  const t = site();
  // Addresses that lead nowhere: each costs one Solana read, and the caller gets only so many an hour.
  for (let i = 0; i < cfg.late.sortsPerCallerPerHour; i++) { assert.equal(t.s.look(addr(`Nobody${tag(i)}`), 'flood')[0], 202); await t.s.idle(); }
  assert.deepEqual(t.reads, []);
  const asked = t.state.rpc.length;
  // The next ones are not asked of Solana at all. They go to the line of late reads and use up the caller's share.
  for (let i = 0; i < cfg.late.perCallerPerHour; i++) { assert.equal(t.s.look(addr(`Nobody${tag(100 + i)}`), 'flood')[0], 202); await t.s.idle(); }
  assert.equal(t.state.rpc.length, asked);
  assert.equal(t.reads.length, cfg.late.perCallerPerHour);
  assert.deepEqual(t.s.look(addr('NobodyLast'), 'flood'), [429, { state: 'refused', why: 'slow-down' }]);
  // Someone else is not held back by it.
  t.s.look(WALLET, 'visitor');
  await t.s.idle();
  assert.deepEqual(t.s.look(WALLET, 'visitor'), [200, { state: 'wallet' }]);
  t.done();
});

test('one CoinGecko call failing among several leaves "some" prices, and no token is said to have no pool', async () => {
  const many = Array.from({ length: cfg.wallet.perCall + 10 }, (_, i) => acct(addr(`Mint${tag(i)}`), 1_000_000));
  const w = world({ accounts: many, prices: Object.fromEntries(many.slice(0, 5).map((a) => [a.account.data.parsed.info.mint, { symbol: 'OK', price_usd: '3', total_reserve_in_usd: '9000' }])) });
  const real = w.state;
  Object.defineProperty(real, 'cgFails', { get: () => real.cg.length === 2 }); // the second call fails
  const r = await w.wallet.read(WALLET);
  assert.equal(real.cg.length, 2);
  assert.equal(r.priced, 'some');
  assert.ok(r.tokens.every((x) => x.no_pool === false));
  assert.equal(r.tokens.filter((x) => x.usd === 3).length, 5);
});

test('over http: the wallet question answers as JSON, and only so many reads may wait', async () => {
  const { request } = await import('node:http');
  const t = site();
  const server = await t.s.listen(0);
  const get = (path, method = 'GET') => new Promise((ok, bad) => { const q = request({ host: '127.0.0.1', port: server.address().port, path, method }, (res) => { let b = ''; res.on('data', (d) => { b += d; }); res.on('end', () => ok({ status: res.statusCode, type: res.headers['content-type'], body: b })); }); q.on('error', bad); q.end(); });
  try {
    const r = await get(`/api/wallet?a=${WALLET}`);
    assert.equal(r.status, 200);
    assert.ok(r.type.startsWith('application/json'));
    assert.equal(JSON.parse(r.body).state, 'done');
    assert.equal((await get(`/api/wallet?a=${WALLET}`, 'HEAD')).status, 200);
    assert.equal(t.state.rpc.filter((m) => m === 'getTokenAccountsByOwner').length, 2); // asking whether the question exists reads nothing
    assert.equal((await get('/api/wallet?a=%3Cscript%3E')).status, 400);
  } finally { server.close(); }
  // The line: started together, only so many are taken, whoever asks.
  const t2 = site();
  const all = await Promise.all(Array.from({ length: cfg.wallet.queueMax + 1 }, (_, i) => t2.s.walletLook(addr(`Nobody${tag(i)}`), `caller-${i}`)));
  assert.deepEqual(all.map((x) => x[0]), [...Array(cfg.wallet.queueMax).fill(200), 429]);
  assert.deepEqual(all[cfg.wallet.queueMax][1], { state: 'refused', why: 'busy' });
  t.done(); t2.done();
});
