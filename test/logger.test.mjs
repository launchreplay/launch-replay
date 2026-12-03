import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.mjs';
import { createLogger } from '../src/logger.mjs';
import { parseMintAccount, createSolana } from '../src/solana.mjs';
import { cfg, SOL, SUPPLY, memoryDbClock } from './helpers.mjs';

const T = Date.parse('2026-12-03T10:05:00Z');
const ago = (s) => new Date(T - s * 1000).toISOString();
const mfRow = (pool, mint, dex, createdAgoSec, reserve = '40000') => ({
  attributes: { address: pool, name: `${mint} / SOL`, pool_created_at: ago(createdAgoSec), reserve_in_usd: reserve },
  relationships: { base_token: { data: { id: `solana_${mint}` } }, quote_token: { data: { id: `solana_${SOL}` } }, dex: { data: { id: dex } } },
});
const multiRow = (pool, sol) => ({ attributes: { address: pool, quote_token_balance: String(sol), quote_token_price_usd: '150', fdv_usd: '60000', base_token_price_usd: '0.00006' } });
const trade = (w, base, quote, mint, t) => ({ block_timestamp: t, tx_from_address: w, kind: 'buy', from_token_address: SOL, to_token_address: mint,
  from_token_amount: String(quote), to_token_amount: String(base), volume_in_usd: '50', tx_hash: `${w}-${t}` });

function world() {
  const db = openDb(':memory:');
  const clock = memoryDbClock(T);
  const calls = [];
  let n = 0;
  const state = { megafilter: [], multi: new Map(), balanceReads: 0, failBalances: false };
  const cg = {
    calls: () => n,
    megafilter: async (p) => { n++; calls.push(['megafilter', p.page]); return { ok: true, status: 200, body: { data: p.page === 1 ? state.megafilter : [] } }; },
    poolsMulti: async (_net, addrs) => { n++; calls.push(['multi', addrs.length]); return { ok: true, status: 200, body: { data: addrs.filter((a) => state.multi.has(a)).map((a) => state.multi.get(a)) } }; },
    tokenInfo: async () => { n++; return { ok: true, status: 200, body: { data: { attributes: { developer_address: 'Creator', mint_authority: 'no', freeze_authority: 'no', image: { thumb: 'x' } } } } }; },
    topHolders: async () => { n++; return { ok: true, status: 200, body: { data: { attributes: { holders: [] } } } }; },
    tokenPools: async () => { n++; return { ok: true, status: 200, body: { data: [] } }; },
    liquidityEvents: async () => { n++; return { ok: true, status: 200, body: { data: [] } }; },
    tradesRange: async (_net, pool, from, to) => {
      n++; calls.push(['trades', pool, from, to]);
      const rows = Array.from({ length: 9 }, (_, i) => trade(`W${i}`, pool === 'PoolBig' ? (0.4 * SUPPLY) / 9 : 4_000_000, 0.3 + i * 0.11, db.poolGet(pool).mint, ago(170)));
      return { rows, pages: 1, truncated: false, error: null };
    },
  };
  const sol = {
    mintAccount: async () => ({ ok: true, source: 'solana-rpc', program: 'token', supply: SUPPLY, decimals: 6, mint_authority: null, freeze_authority: null, extensions: [], hostile_extensions: [] }),
    firstFunder: async (w) => ({ ok: true, w, sigs: 12, long: false, funder: `Payer-of-${w}`, first_at: '2026-11-01T00:00:00.000Z' }),
    historyLength: async (w) => ({ ok: true, w, sigs: 12, long: false }),
    // A wallet made each PumpSwap pool and burned its liquidity tokens.
    pumpswapPool: async () => ({ ok: true, index: 1, creator: 'Maker', creator_keypair: true, lp_mint: 'Lp', lp_supply: '1000', coin_creator: null }),
    lpState: async () => ({ ok: true, mint_supply: '0', holder_balance: '0', pool_balances: [{ mint: SOL, amount: 100 }] }),
    // Every early buyer still holds what they bought: 4M each in the ordinary pool, 40% between them in the big one.
    tokenBalances: async (mint, _program, wallets) => {
      state.balanceReads++;
      if (state.failBalances) throw new Error('rpc down');
      return { ok: true, wallets: wallets.map((w) => ({ w, balance: mint === 'MintB' ? (0.4 * SUPPLY) / 9 : 4_000_000 })) };
    },
  };
  const logger = createLogger({ cg, sol, db, cfg, version: { screener: 'test', packet: 1 }, now: clock.now });
  return { db, clock, calls, state, logger };
}

test('one tick: curves and small pools are logged but not checked, the rest are screened', async () => {
  const { db, state, logger, calls } = world();
  state.megafilter = [
    mfRow('PoolYoung', 'MintY', 'pumpswap', 30),
    mfRow('PoolCurve', 'MintC', 'pump-fun', 200),
    mfRow('PoolSmall', 'MintS', 'pumpswap', 200),
    mfRow('PoolOk', 'MintO', 'pumpswap', 200),
    mfRow('PoolBig', 'MintB', 'meteora-damm-v2', 200),
  ];
  state.multi.set('PoolSmall', multiRow('PoolSmall', 20)).set('PoolOk', multiRow('PoolOk', 100)).set('PoolBig', multiRow('PoolBig', 100));

  const s = await logger.tick();
  assert.equal(s.fresh, 4);
  assert.equal(s.waiting, 1);
  assert.equal(s.admitted, 2);
  assert.deepEqual([s.passed, s.flagged, s.unknown], [1, 1, 0]);
  assert.equal(db.poolGet('PoolYoung'), null);
  assert.equal(db.poolGet('PoolCurve').reason, 'excluded-venue');
  assert.equal(db.poolGet('PoolSmall').reason, 'under-floor');
  assert.equal(db.poolGet('PoolSmall').real_money_usd, 3000);
  assert.equal(db.poolGet('PoolOk').admitted, 1);
  assert.deepEqual(calls.filter((c) => c[0] === 'multi'), [['multi', 3]]);

  const screens = db.raw.prepare('SELECT pool, status, reason FROM screens ORDER BY pool').all().map((r) => ({ ...r }));
  assert.deepEqual(screens, [
    { pool: 'PoolBig', status: 'flagged', reason: 'early-buyers' },
    { pool: 'PoolOk', status: 'passed', reason: null },
  ]);
  const packet = db.snapshotGet('PoolOk', 't0').packet;
  assert.equal(packet.trades.first.rows.length, 9);
  assert.equal(packet.token_info.image, undefined);

  // A second tick sees the same pools and reads nothing new about them.
  const before = calls.length;
  const s2 = await logger.tick();
  assert.equal(s2.snapshots, 0);
  assert.equal(calls.length - before, 1); // the one megafilter page
});

test('thirty minutes later the pool is looked at again, reusing the first trades', async () => {
  const { db, state, logger, clock, calls } = world();
  state.megafilter = [mfRow('PoolOk', 'MintO', 'pumpswap', 200)];
  state.multi.set('PoolOk', multiRow('PoolOk', 100));
  await logger.tick();
  state.megafilter = [];
  clock.advance(29 * 60_000);
  assert.equal((await logger.tick()).later, 0);
  clock.advance(2 * 60_000);
  calls.length = 0;
  const s = await logger.tick();
  assert.equal(s.later, 1);
  const t30 = db.snapshotGet('PoolOk', 't30').packet;
  assert.deepEqual([t30.trades.first.rows.length, t30.trades.first.reused_from], [0, 't0']); // stored once, with the first look
  assert.equal(t30.trades.first.t0_hash, db.snapshotGet('PoolOk', 't0').packet_hash);
  const facts30 = JSON.parse(db.raw.prepare("SELECT facts FROM screens WHERE stage = 't30'").get().facts);
  assert.equal(facts30.early_buyers, 9); // but the result was worked out from the full first minute
  assert.equal(calls.filter((c) => c[0] === 'trades').length, 0); // the first minute is not read twice
  assert.equal(t30.cohort_balances.wallets.length, 9); // but the balances are read again
  assert.equal(db.raw.prepare("SELECT COUNT(*) n FROM screens WHERE stage = 't30'").get().n, 1);
});

test('a pool that is looked at too late is not back-filled', async () => {
  const { db, state, logger, clock } = world();
  state.megafilter = [mfRow('PoolOk', 'MintO', 'pumpswap', 200)];
  state.multi.set('PoolOk', multiRow('PoolOk', 100));
  await logger.tick();
  state.megafilter = [];
  clock.advance(3 * 3600_000);
  assert.equal((await logger.tick()).later, 0);
  assert.equal(db.snapshotGet('PoolOk', 't30'), null);
});

test('the token account parser reads authorities, supply and hostile extensions', () => {
  const value = { owner: 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb', data: { parsed: { type: 'mint', info: {
    decimals: 6, supply: '1000000000000000', mintAuthority: null, freezeAuthority: 'Someone',
    extensions: [{ extension: 'transferFeeConfig', state: { newerTransferFee: { transferFeeBasisPoints: 500 } } }, { extension: 'metadataPointer', state: {} }],
  } } } };
  const m = parseMintAccount(value);
  assert.equal(m.supply, 1_000_000_000);
  assert.equal(m.program, 'token-2022');
  assert.equal(m.freeze_authority, 'Someone');
  assert.deepEqual(m.hostile_extensions, ['transfer-fee-500bps']);
  assert.equal(parseMintAccount(null).ok, false);
});

test('a first look that crashes is retried on the next tick, then given up on', async () => {
  const { db, state, logger, clock } = world();
  state.megafilter = [mfRow('PoolOk', 'MintO', 'pumpswap', 200)];
  state.multi.set('PoolOk', multiRow('PoolOk', 100));
  state.failBalances = true;
  const s1 = await logger.tick();
  assert.deepEqual([s1.admitted, s1.snapshots, s1.errors], [1, 0, 1]);
  state.failBalances = false;
  clock.advance(2 * 60_000);
  const s2 = await logger.tick();
  assert.deepEqual([s2.admitted, s2.snapshots, s2.passed], [0, 1, 1]);
  assert.ok(db.snapshotGet('PoolOk', 't0'));

  const w2 = world();
  w2.state.megafilter = [mfRow('PoolOk', 'MintO', 'pumpswap', 200)];
  w2.state.multi.set('PoolOk', multiRow('PoolOk', 100));
  w2.state.failBalances = true;
  await w2.logger.tick();
  w2.state.failBalances = false;
  w2.clock.advance(11 * 60_000);
  assert.equal((await w2.logger.tick()).snapshots, 0);
});

test('a pool with no creation time is stored with the reason, and young pools do not cause extra pages', async () => {
  const { db, state, logger, calls } = world();
  const broken = mfRow('PoolNoDate', 'MintN', 'pumpswap', 200);
  broken.attributes.pool_created_at = null;
  state.megafilter = [broken, ...Array.from({ length: 19 }, (_, i) => mfRow(`PoolYoung${i}`, `MintY${i}`, 'pumpswap', 20))];
  const s = await logger.tick();
  assert.equal(db.poolGet('PoolNoDate').reason, 'created-at-unread');
  assert.equal(s.waiting, 19);
  assert.deepEqual(calls.filter((c) => c[0] === 'megafilter'), [['megafilter', 1]]);
});

test('malformed answers do not crash the tick or the later looks', async () => {
  const { state, logger, clock } = world();
  state.megafilter = [mfRow('PoolOk', 'MintO', 'pumpswap', 200)];
  state.multi.set('PoolOk', multiRow('PoolOk', 100));
  await logger.tick();
  clock.advance(31 * 60_000);
  state.megafilter = { not: 'a list' };
  const s = await logger.tick();
  assert.equal(s.later, 1);
  state.megafilter = [null, { attributes: null }, 7];
  assert.equal((await logger.tick()).errors, 0);
});

test('a balance answer that is short or malformed is a failed read, never zero balances', async () => {
  const wallets = ['11111111111111111111111111111111', 'So11111111111111111111111111111111111111112'];
  const mint = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
  const withAnswer = (result) => createSolana({ rpcUrl: 'http://rpc.test', fetchImpl: async () => ({ status: 200, json: async () => ({ result }) }) });
  assert.equal((await withAnswer({ value: [null] }).tokenBalances(mint, 'token', wallets)).ok, false);
  assert.equal((await withAnswer({}).tokenBalances(mint, 'token', wallets)).ok, false);
  const good = await withAnswer({ value: [null, { data: { parsed: { info: { owner: wallets[1], mint, tokenAmount: { uiAmountString: '12.5' } } } } }] }).tokenBalances(mint, 'token', wallets);
  assert.deepEqual(good.wallets.map((w) => w.balance), [0, 12.5]);
  const odd = await withAnswer({ value: [{ data: ['base64'] }, { data: { parsed: { info: { owner: 'SomeoneElse', mint } } } }] }).tokenBalances(mint, 'token', wallets);
  assert.deepEqual(odd.wallets.map((w) => w.balance), [null, null]);
});
