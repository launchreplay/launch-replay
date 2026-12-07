// The watch: pools a wallet can take the money out of, read on Solana on every pass. Made-up accounts throughout.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSolana, parseTokenAccount, PUMPSWAP_PROGRAM, DAMM_V2_PROGRAM } from '../src/solana.mjs';
import { tokenAccountAddress, b58decode, TOKEN_PROGRAM } from '../src/ata.mjs';
import { openDb } from '../src/db.mjs';
import { createWatch, baselineFrom, sharesOf } from '../src/watch.mjs';
import { cfg, packet, SOL } from './helpers.mjs';

const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const VAULT = tokenAccountAddress(SOL, USDC), POOL_A = tokenAccountAddress(USDC, SOL), POOL_B = tokenAccountAddress(VAULT, USDC), LP = tokenAccountAddress(POOL_A, USDC);
const put = (buf, addr, at) => Buffer.from(b58decode(addr)).copy(buf, at);
// A PumpSwap pool account: the token is USDC here and the money is SOL.
function pumpPool({ lp = 5_000n, owner = PUMPSWAP_PROGRAM } = {}) {
  const buf = Buffer.alloc(301);
  buf[8] = 254; buf.writeUInt16LE(1, 9);
  put(buf, SOL, 11); put(buf, USDC, 43); put(buf, SOL, 75); put(buf, LP, 107);
  buf.writeBigUInt64LE(lp, 203);
  return { owner, data: [buf.toString('base64'), 'base64'] };
}
function tokenAccount({ mint = SOL, amount = 0n, owner = TOKEN_PROGRAM, length = 165 } = {}) {
  const buf = Buffer.alloc(length);
  if (length >= 72) { put(buf, mint, 0); put(buf, POOL_A, 32); buf.writeBigUInt64LE(amount, 64); }
  return { owner, data: [buf.toString('base64'), 'base64'] };
}
// A Meteora DAMM v2 pool account that keeps its own count of what it holds.
function dammPool({ liquidity = 1_000_000n, money = 0n, feeMode = 0 } = {}) {
  const buf = Buffer.alloc(704);
  Buffer.from('f19a6d0411b16dbc', 'hex').copy(buf, 0);
  put(buf, USDC, 168); put(buf, SOL, 200); put(buf, SOL, 648);
  buf.writeBigUInt64LE(liquidity & 0xffffffffffffffffn, 360); buf.writeBigUInt64LE(liquidity >> 64n, 368);
  buf[484] = feeMode; buf.writeBigUInt64LE(1n, 632);
  buf.writeBigUInt64LE(5n, 680); buf.writeBigUInt64LE(money, 688); buf[696] = 1;
  return { owner: DAMM_V2_PROGRAM, data: [buf.toString('base64'), 'base64'] };
}
// A Solana node that answers getMultipleAccounts from a table of addresses.
function node(accounts, seen = []) {
  return createSolana({ rpcUrl: 'http://x', sleep: async () => {}, fetchImpl: async (_url, init) => {
    const body = JSON.parse(init.body);
    seen.push(body);
    const value = typeof accounts === 'function' ? accounts(body) : body.params[0].map((a) => accounts[a] ?? null);
    return { status: 200, json: async () => (value === 'fail' ? { error: { code: -32000, message: 'node is behind' } } : { result: { value } }), text: async () => '' };
  } });
}
const pump = { pool: POOL_A, dex: 'pumpswap', mint: USDC, quote_mint: SOL, vault: VAULT };
const damm = { pool: POOL_B, dex: 'meteora-damm-v2', mint: USDC, quote_mint: SOL, vault: null };

test('a token account read raw gives its token and its amount, and nothing for anything else', () => {
  const t = parseTokenAccount(tokenAccount({ amount: 123_456_789n }));
  assert.deepEqual([t.ok, t.mint, t.amount], [true, SOL, '123456789']);
  assert.equal(parseTokenAccount(null).ok, false);
  assert.equal(parseTokenAccount(tokenAccount({ owner: PUMPSWAP_PROGRAM })).error, 'not a token account');
  assert.equal(parseTokenAccount(tokenAccount({ length: 40 })).ok, false);
  assert.equal(parseTokenAccount({ owner: TOKEN_PROGRAM, data: 'junk' }).ok, false);
});

test('what a pool holds is read in one call: the liquidity count, and the money on its money side', async () => {
  const seen = [];
  const sol = node({ [POOL_A]: pumpPool({ lp: 5_000n }), [VAULT]: tokenAccount({ amount: 90_000_000_000n }), [POOL_B]: dammPool({ liquidity: 777n, money: 42n }) }, seen);
  const s = await sol.poolStates([pump, damm]);
  assert.equal(seen.length, 1); // two pools, three accounts, one read
  assert.deepEqual(seen[0].params[0], [POOL_A, VAULT, POOL_B]);
  assert.deepEqual(s.get(POOL_A), { ok: true, lp: '5000', unowned: '0', money_raw: '90000000000' });
  assert.deepEqual(s.get(POOL_B), { ok: true, lp: '777', unowned: '0', money_raw: '42' });
  // a money account that holds some other token is not this pool's money
  const wrong = await node({ [POOL_A]: pumpPool(), [VAULT]: tokenAccount({ mint: USDC, amount: 5n }) }).poolStates([pump]);
  assert.deepEqual([wrong.get(POOL_A).ok, wrong.get(POOL_A).error], [false, "the pool's money account holds another token"]);
  // an account that is not there, a pool run by another program, and a node that fails: no reading, never a zero
  assert.equal((await node({ [VAULT]: tokenAccount({ amount: 5n }) }).poolStates([pump])).get(POOL_A).ok, false);
  assert.equal((await node({ [POOL_A]: pumpPool({ owner: DAMM_V2_PROGRAM }), [VAULT]: tokenAccount({ amount: 5n }) }).poolStates([pump])).get(POOL_A).ok, false);
  assert.equal((await node(() => 'fail').poolStates([pump, damm])).get(POOL_B).ok, false);
  // a short answer is not matched up by guesswork
  assert.equal((await node(() => [pumpPool()]).poolStates([pump])).get(POOL_A).error, 'pool answer did not match the request');
  // a pool on a venue the watch does not read
  assert.equal((await node({ [POOL_A]: pumpPool() }).poolStates([{ ...pump, dex: 'orca', vault: null }])).get(POOL_A).ok, false);
  // more than a hundred accounts are asked for in more than one call, and every pool still gets its answer
  const many = Array.from({ length: 60 }, (_, i) => ({ ...pump, pool: i === 0 ? POOL_A : i === 1 ? POOL_B : LP }));
  const calls = [];
  const big = await node((body) => body.params[0].map((a) => (a === VAULT ? tokenAccount({ amount: 7n }) : pumpPool({ lp: 9n }))), calls).poolStates(many);
  assert.equal(calls.length, 2);
  assert.equal(big.get(POOL_A).lp, '9');
});

test('the first look sets what every later reading is measured against', () => {
  const p = packet({ over: { lp: { ok: true, mint_supply: '1000000', holder: 'MakerWallet', holder_balance: '1000000', pool_balances: [{ address: VAULT, mint: SOL, amount: 100 }, { address: 'Other', mint: 'Tok', amount: 9 }] } } });
  assert.deepEqual(baselineFrom(p, cfg), { dex: 'pumpswap', vault: VAULT, base_lp: '1000000', base_unowned: '0', base_money: 100 });
  // no liquidity counted, or a pool account that was not read: nothing to watch
  assert.equal(baselineFrom({ ...p, pumpswap: { ...p.pumpswap, lp_supply: '0' } }, cfg), null);
  assert.equal(baselineFrom({ ...p, pumpswap: { ok: false, error: 'x' } }, cfg), null);
  // the money account unknown: the liquidity is still watched, with no money figure
  assert.deepEqual(baselineFrom(packet(), cfg), { dex: 'pumpswap', vault: null, base_lp: '1000000', base_unowned: '0', base_money: null });
  // Meteora DAMM v2 keeps both figures in the pool's own account; the money is in the money's own decimals
  const d = { pool: { dex: 'meteora-damm-v2', quote_mint: SOL }, damm_v2: { ok: true, liquidity: '5000', unowned_liquidity: '0', amounts: [{ mint: 'Tok', raw: '1' }, { mint: SOL, raw: '85000000000' }] } };
  assert.deepEqual(baselineFrom(d, cfg), { dex: 'meteora-damm-v2', vault: null, base_lp: '5000', base_unowned: '0', base_money: 85 });
  // a pool with only the sliver that belongs to nobody has nothing anyone can take
  assert.equal(baselineFrom({ ...d, damm_v2: { ...d.damm_v2, liquidity: '100', unowned_liquidity: '100' } }, cfg), null);
  assert.equal(baselineFrom({ pool: { dex: 'orca', quote_mint: SOL } }, cfg), null);
  // shares: of the liquidity anyone can take, and of the money
  const row = { base_lp: '1000', base_unowned: '0', base_money: 100, quote_mint: SOL };
  assert.deepEqual(sharesOf(row, { lp: '250', money_raw: '40000000000' }, cfg), { lp: 0.25, money: 0.4 });
  assert.deepEqual(sharesOf(row, { lp: '0', money_raw: '0' }, cfg), { lp: 0, money: 0 });
  assert.deepEqual(sharesOf(row, { lp: '1000', money_raw: null }, cfg), { lp: 1, money: null });
  assert.deepEqual(sharesOf({ ...row, base_unowned: '100' }, { lp: '100', money_raw: '1' }, cfg).lp, 0); // only the sliver left
  assert.equal(sharesOf(row, { lp: 'junk' }, cfg), null);
});

test('the watch starts on pools someone can empty, records the pass that found the money gone, and stops', async () => {
  const db = openDb(':memory:');
  let t = Date.parse('2026-12-03T10:03:00Z');
  const state = { lp: 5_000n, money: 100_000_000_000n, fail: false };
  const sol = node(() => (state.fail ? 'fail' : [pumpPool({ lp: state.lp }), tokenAccount({ amount: state.money })]));
  const lines = [];
  const watch = createWatch({ sol, db, cfg, now: () => t, log: (m) => lines.push(m) });
  const ref = { pool: POOL_A, mint: USDC, quote_mint: SOL, dex: 'pumpswap', created_at: '2026-12-03T10:00:00Z' };
  const first = { stage: 't0', at: '2026-12-03T10:03:00.000Z', pool: { dex: 'pumpswap', quote_mint: SOL }, pumpswap: { ok: true, lp_supply: '5000' },
    lp: { ok: true, pool_balances: [{ address: VAULT, mint: SOL, amount: 100 }] } };
  const check = (state_, reason = null) => ({ checks: { liquidity_pullable: { state: state_, reason } } });

  // not watched: nobody can take it out, the money had already gone, a later look, a venue the watch does not read
  assert.equal(watch.start(ref, first, check('pass')), false);
  assert.equal(watch.start(ref, first, check('fail', 'liquidity-pulled')), false);
  assert.equal(watch.start(ref, { ...first, stage: 't30' }, check('fail', 'liquidity-pullable')), false);
  assert.equal(watch.start({ ...ref, dex: 'orca' }, first, check('fail', 'liquidity-pullable')), false);
  assert.equal(db.watchOpen().length, 0);
  // watched: one wallet can take it out. Started once, however often it is asked.
  assert.equal(watch.start(ref, first, check('fail', 'liquidity-pullable')), true);
  assert.equal(watch.start(ref, first, check('fail', 'liquidity-pullable')), false);
  assert.equal(db.watchOpen().length, 1);

  // two passes with the money there
  t += 120_000; assert.deepEqual(await watch.run(), { read: 1, gone: 0, ended: 0, errors: 0 });
  state.money = 80_000_000_000n; // someone sold: the money is down a fifth, the liquidity is all there
  t += 120_000; assert.deepEqual(await watch.run(), { read: 1, gone: 0, ended: 0, errors: 0 });
  let row = db.watchFor(POOL_A);
  assert.deepEqual([row.reads, row.last_lp, row.last_money, row.gone_at, row.prev_at, row.last_at], [2, 1, 0.8, null, '2026-12-03T10:05:00.000Z', '2026-12-03T10:07:00.000Z']);
  // the money sold right down with the liquidity untouched is not a pull, and the watch goes on
  state.money = 10_000_000_000n;
  t += 120_000; assert.equal((await watch.run()).gone, 0);
  // a read that fails says nothing, and does not count as a reading
  state.fail = true;
  t += 120_000; assert.deepEqual(await watch.run(), { read: 0, gone: 0, ended: 0, errors: 1 });
  state.fail = false;
  // the liquidity is taken out, and the money with it
  state.lp = 0n; state.money = 1_000n;
  t += 120_000; assert.deepEqual(await watch.run(), { read: 1, gone: 1, ended: 1, errors: 0 });
  row = db.watchFor(POOL_A);
  assert.deepEqual([row.gone_at, row.gone_lp, row.ended_why, row.last_at, row.fails], ['2026-12-03T10:13:00.000Z', 0, 'gone', '2026-12-03T10:09:00.000Z', 0]);
  assert.ok(row.gone_money < 0.001);
  assert.match(lines[0], /liquidity at 0%, money at 0% of the first look, seen at minute 13\.0/);
  // it is not read again
  t += 120_000; assert.deepEqual(await watch.run(), { read: 0, gone: 0, ended: 0, errors: 0 });

  // one reading for a grade, whenever it is asked: what the pool holds now, or that it could not be read
  // A pool the watch saw emptied is not read again: what it found stands, even with the node down.
  state.fail = true;
  const now = await watch.readOne(POOL_A);
  assert.deepEqual([now.ok, now.lp, now.seen, now.at], [true, 0, 'watch', '2026-12-03T10:13:00.000Z']);
  assert.equal(await watch.readOne(POOL_B), null); // never watched
  db.close();
});

test('the watch gives up on a pool it cannot read, and lets go of one that is old', async () => {
  const db = openDb(':memory:');
  let t = Date.parse('2026-12-03T10:03:00Z');
  // fail: this pool's own account is not there. down: the node itself does not answer.
  const state = { fail: true, down: false };
  const sol = node(() => (state.down ? 'fail' : state.fail ? [null] : [dammPool({ liquidity: 1_000n, money: 85_000_000_000n })]));
  const watch = createWatch({ sol, db, cfg, now: () => t });
  const first = { stage: 't0', at: '2026-12-03T10:03:00.000Z', pool: { dex: 'meteora-damm-v2', quote_mint: SOL }, damm_v2: { ok: true, liquidity: '1000', unowned_liquidity: '0', amounts: [{ mint: SOL, raw: '85000000000' }] } };
  const ref = { pool: POOL_B, mint: USDC, quote_mint: SOL, dex: 'meteora-damm-v2', created_at: '2026-12-03T10:00:00Z' };
  // a check that could not be read is watched too: nobody has said the money can't be taken out
  assert.equal(watch.start(ref, first, { checks: { liquidity_pullable: { state: 'unread' } } }), true);
  for (let i = 1; i < cfg.watch.giveUpAfter; i++) { t += 120_000; assert.deepEqual(await watch.run(), { read: 0, gone: 0, ended: 0, errors: 1 }); }
  // one good reading, and the count of failures starts again
  state.fail = false;
  t += 120_000; assert.deepEqual(await watch.run(), { read: 1, gone: 0, ended: 0, errors: 0 });
  assert.deepEqual([db.watchFor(POOL_B).fails, db.watchFor(POOL_B).last_lp, db.watchFor(POOL_B).last_money], [0, 1, 1]);
  // The node goes down for longer than the watch's patience. That says nothing about the pool, so nothing is given up.
  state.fail = false; state.down = true;
  for (let i = 0; i < cfg.watch.giveUpAfter + 3; i++) { t += 120_000; assert.deepEqual(await watch.run(), { read: 0, gone: 0, ended: 0, errors: 1 }); }
  assert.deepEqual([db.watchFor(POOL_B).fails, db.watchFor(POOL_B).ended_at], [0, null]);
  // a reading for a grade, with the node down: no reading, and the pool is still watched
  assert.equal((await watch.readOne(POOL_B)).ok, false);
  state.down = false; state.fail = true;
  for (let i = 1; i < cfg.watch.giveUpAfter; i++) { t += 120_000; await watch.run(); }
  t += 120_000; assert.deepEqual(await watch.run(), { read: 0, gone: 0, ended: 1, errors: 1 });
  assert.equal(db.watchFor(POOL_B).ended_why, 'unread');

  // another pool, still holding everything when it reaches the age the watch stops at
  const db2 = openDb(':memory:');
  let t2 = Date.parse('2026-12-03T10:03:00Z');
  const w2 = createWatch({ sol: node(() => [dammPool({ liquidity: 1_000n, money: 85_000_000_000n })]), db: db2, cfg, now: () => t2 });
  w2.start(ref, first, { checks: { liquidity_pullable: { state: 'fail', reason: 'liquidity-pullable' } } });
  t2 = Date.parse('2026-12-03T10:00:00Z') + cfg.watch.minutes * 60_000 - 1000;
  assert.equal((await w2.run()).read, 1);
  t2 += 120_000;
  assert.deepEqual(await w2.run(), { read: 0, gone: 0, ended: 1, errors: 0 });
  assert.deepEqual([db2.watchFor(POOL_B).ended_why, db2.watchFor(POOL_B).gone_at], ['time', null]);
  db.close(); db2.close();
});
