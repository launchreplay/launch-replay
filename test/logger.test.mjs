import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.mjs';
import { createLogger } from '../src/logger.mjs';
import { buildCard } from '../src/card.mjs';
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

function world(useCfg = cfg) {
  const db = openDb(':memory:');
  const clock = memoryDbClock(T);
  const calls = [];
  let n = 0;
  const state = { megafilter: [], multi: new Map(), balanceReads: 0, failBalances: false };
  const cg = {
    calls: () => n,
    megafilter: async (p) => { n++; calls.push(['megafilter', p.page]); return { ok: true, status: 200, body: { data: p.page === 1 ? state.megafilter : [] } }; },
    poolsMulti: async (_net, addrs) => { n++; calls.push(['multi', addrs.length]); return { ok: true, status: 200, body: { data: addrs.filter((a) => state.multi.has(a)).map((a) => state.multi.get(a)) } }; },
    tokenInfo: async () => { n++; clock.advance(state.infoDelayMs ?? 0); return { ok: true, status: 200, body: { data: { attributes: { developer_address: 'Creator', mint_authority: 'no', freeze_authority: 'no', image: { thumb: 'x' } } } } }; },
    topHolders: async () => { n++; return { ok: true, status: 200, body: { data: { attributes: { holders: [] } } } }; },
    tokenPools: async () => { n++; return { ok: true, status: 200, body: { data: [] } }; },
    liquidityEvents: async () => { n++; return { ok: true, status: 200, body: { data: [] } }; },
    ohlcv: async (_net, pool, timeframe, params) => { n++; calls.push(['ohlcv', pool, timeframe, params.limit]); return state.failHourly ? { ok: false, status: 500 } : { ok: true, status: 200, body: { data: { attributes: { ohlcv_list: state.hourly ?? [] } } } }; },
    ohlcv: async (_net, pool, timeframe, params) => { n++; calls.push(['ohlcv', pool, timeframe, params.limit]); return state.failHourly ? { ok: false, status: 500 } : { ok: true, status: 200, body: { data: { attributes: { ohlcv_list: state.hourly ?? [] } } } }; },
    tradesRange: async (_net, pool, from, to) => {
      n++; calls.push(['trades', pool, from, to]);
      if (state.failTrades) return { rows: [], pages: 0, truncated: true, error: 500 };
      if (state.cutTrades) return { rows: Array.from({ length: 3 }, (_, i) => trade(`W${i}`, 4_000_000, 0.3 + i * 0.11, db.poolGet(pool).mint, new Date(Date.parse(db.poolGet(pool).created_at) + 30_000).toISOString())), pages: 3, truncated: true, error: null };
      const rows = Array.from({ length: state.firstMinuteRows ?? 9 }, (_, i) => trade(`W${i}`, pool === 'PoolBig' ? (0.4 * SUPPLY) / 9 : 4_000_000, 0.3 + i * 0.11, db.poolGet(pool).mint, new Date(Date.parse(db.poolGet(pool).created_at) + 30_000).toISOString()));
      return { rows, pages: 1, truncated: false, error: null };
    },
  };
  const sol = {
    mintAccount: async () => ({ ok: true, source: 'solana-rpc', program: 'token', supply: SUPPLY, decimals: 6, mint_authority: null, freeze_authority: null, extensions: [], hostile_extensions: [] }),
    firstFunder: async (w, _limit, late) => {
      if (late) { (state.lateTraces ??= []).push([w, late]); if (state.failLateTraces) return { ok: false, error: 'timeout' }; }
      return { ok: true, w, sigs: 12, long: false, funder: `Payer-of-${w}`, first_at: '2026-11-01T00:00:00.000Z' };
    },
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
  const logger = createLogger({ cg, sol, db, cfg: useCfg, version: { screener: 'test', packet: 1 }, now: clock.now });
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

test('thirty minutes later the pool is looked at again, and its first minute is read again', async () => {
  const { db, state, logger, clock, calls } = world();
  state.megafilter = [mfRow('PoolOk', 'MintO', 'pumpswap', 200)];
  state.multi.set('PoolOk', multiRow('PoolOk', 100));
  state.firstMinuteRows = 5; // CoinGecko's list is still filling up: five of the nine trades are there at the first look
  await logger.tick();
  assert.equal(JSON.parse(db.raw.prepare("SELECT facts FROM screens WHERE stage = 't0'").get().facts).early_buyers, 5);
  state.firstMinuteRows = 9;
  state.megafilter = [];
  clock.advance(29 * 60_000);
  assert.equal((await logger.tick()).later, 0);
  clock.advance(2 * 60_000);
  calls.length = 0;
  const s = await logger.tick();
  assert.equal(s.later, 1);
  const t30 = db.snapshotGet('PoolOk', 't30').packet;
  assert.deepEqual([t30.trades.first.rows.length, t30.trades.first.reread, t30.trades.first.first_look_rows, t30.trades.first.missing_at_first_look], [9, true, 5, 4]);
  const facts30 = JSON.parse(db.raw.prepare("SELECT facts FROM screens WHERE stage = 't30'").get().facts);
  assert.equal(facts30.early_buyers, 9); // worked out from the settled list
  assert.deepEqual(facts30.first_minute_listing, { reread: true, at_first_look: 5, now: 9, missing_at_first_look: 4, dropped_since_first_look: 0 });
  // Four buyers turned up that the first look never traced, one of them among the six biggest. This look traces it,
  // counting its history as it stood at the first look, so linked buyers is read in full.
  const checks30 = JSON.parse(db.raw.prepare("SELECT checks FROM screens WHERE stage = 't30'").get().checks);
  assert.equal(checks30.linked_buyers.state, 'pass');
  assert.equal(facts30.links.top_buyers_not_asked, 0);
  const late = t30.funding.wallets.filter((x) => x.finished_at === 't30');
  assert.deepEqual([late.length, late[0].roles, t30.funding.finished_at, t30.funding.finished], [1, ['early-buyer'], 't30', 1]);
  const firstLookSec = Math.floor(Date.parse(db.snapshotGet('PoolOk', 't0').packet.at) / 1000);
  assert.deepEqual(state.lateTraces, [[late[0].w, { asOf: firstLookSec, fetch: cfg.funding.lateHistory }]]);
  // The card reads this through the store: this first look did not have the whole minute.
  const fromStore = [...db.cardRows('h1', cfg.outcomes.version, 'test')];
  assert.deepEqual([fromStore.length, fromStore[0].fm_reread, fromStore[0].fm_missing, fromStore[0].fm_dropped], [1, 1, 4, 0]);
  assert.equal(buildCard(fromStore, { horizon: 'h1', screener: 'test', cfg }).first_minute_at_first_look['partial at the first look'].n, 1);
  assert.equal(calls.filter((c) => c[0] === 'trades').length, 1);
  assert.equal(t30.cohort_balances.wallets.length, 9); // and the balances are read for all nine
  assert.equal(db.raw.prepare("SELECT COUNT(*) n FROM screens WHERE stage = 't30'").get().n, 1);

  // If the second read fails, what the first look had is used, and marked as possibly incomplete.
  const w2 = world();
  w2.state.megafilter = [mfRow('PoolOk', 'MintO', 'pumpswap', 200)];
  w2.state.multi.set('PoolOk', multiRow('PoolOk', 100));
  await w2.logger.tick();
  w2.state.megafilter = [];
  w2.state.failTrades = true;
  w2.clock.advance(31 * 60_000);
  await w2.logger.tick();
  const p = w2.db.snapshotGet('PoolOk', 't30').packet;
  assert.deepEqual([p.trades.first.reused_from, p.trades.first.reread_error, p.trades.first.rows.length], ['t0', 500, 0]);
  assert.deepEqual(JSON.parse(w2.db.raw.prepare("SELECT facts FROM screens WHERE stage = 't30'").get().facts).first_minute_listing, { reread: false, error: 500 });
});

test('a first minute that reads the same thirty minutes on is kept once, and counted as whole', async () => {
  const { db, state, logger, clock } = world();
  state.megafilter = [mfRow('PoolOk', 'MintO', 'pumpswap', 200)];
  state.multi.set('PoolOk', multiRow('PoolOk', 100));
  await logger.tick();
  state.megafilter = [];
  clock.advance(31 * 60_000);
  await logger.tick();
  const first = db.snapshotGet('PoolOk', 't30').packet.trades.first;
  assert.deepEqual([first.rows.length, first.same_as_first_look, first.first_look_rows, first.missing_at_first_look, first.dropped_since_first_look], [0, true, 9, 0, 0]);
  const row = db.raw.prepare("SELECT status, facts FROM screens WHERE stage = 't30'").get();
  const facts = JSON.parse(row.facts);
  assert.equal(facts.early_buyers, 9); // worked out before the rows were dropped from the stored copy
  assert.equal(facts.links.top_buyers_not_asked, 0);
  assert.equal(row.status, 'passed');
  const card = buildCard([...db.cardRows('h1', cfg.outcomes.version, 'test')], { horizon: 'h1', screener: 'test', cfg });
  assert.equal(card.first_minute_at_first_look['whole at the first look'].n, 1);
});

test('a first minute that is empty at both reads is not called whole', async () => {
  const { db, state, logger, clock } = world();
  state.megafilter = [mfRow('PoolOk', 'MintO', 'pumpswap', 200)];
  state.multi.set('PoolOk', multiRow('PoolOk', 100));
  state.firstMinuteRows = 0;
  await logger.tick();
  state.megafilter = [];
  clock.advance(31 * 60_000);
  await logger.tick();
  const first = db.snapshotGet('PoolOk', 't30').packet.trades.first;
  assert.deepEqual([first.reread, first.missing_at_first_look, first.dropped_since_first_look, first.same_as_first_look], [true, null, null, undefined]);
  const card = buildCard([...db.cardRows('h1', cfg.outcomes.version, 'test')], { horizon: 'h1', screener: 'test', cfg });
  assert.equal(card.first_minute_at_first_look['not checked'].n, 1);
});

test('a second read that is cut short, or comes back shorter, says nothing good about the first look', async () => {
  // Cut short: the two lists cannot be compared at all.
  const a = world();
  a.state.megafilter = [mfRow('PoolOk', 'MintO', 'pumpswap', 200)];
  a.state.multi.set('PoolOk', multiRow('PoolOk', 100));
  await a.logger.tick();
  a.state.megafilter = [];
  a.state.cutTrades = true;
  a.clock.advance(31 * 60_000);
  await a.logger.tick();
  const cut = a.db.snapshotGet('PoolOk', 't30').packet.trades.first;
  assert.deepEqual([cut.reread, cut.truncated, cut.missing_at_first_look, cut.dropped_since_first_look], [true, true, null, null]);
  const cardA = buildCard([...a.db.cardRows('h1', cfg.outcomes.version, 'test')], { horizon: 'h1', screener: 'test', cfg });
  assert.equal(cardA.first_minute_at_first_look['not checked'].n, 1);

  // Shorter: trades the first look had are gone from the list. That first look is not counted as whole either.
  const b = world();
  b.state.megafilter = [mfRow('PoolOk', 'MintO', 'pumpswap', 200)];
  b.state.multi.set('PoolOk', multiRow('PoolOk', 100));
  await b.logger.tick();
  b.state.megafilter = [];
  b.state.firstMinuteRows = 7;
  b.clock.advance(31 * 60_000);
  await b.logger.tick();
  const shorter = b.db.snapshotGet('PoolOk', 't30').packet.trades.first;
  assert.deepEqual([shorter.rows.length, shorter.missing_at_first_look, shorter.dropped_since_first_look], [7, 0, 2]);
  const cardB = buildCard([...b.db.cardRows('h1', cfg.outcomes.version, 'test')], { horizon: 'h1', screener: 'test', cfg });
  assert.equal(cardB.first_minute_at_first_look['partial at the first look'].n, 1);
});

test('a pass that runs out of pages says so in the looks it takes, before it is on record itself', async () => {
  const local = structuredClone(cfg);
  local.discovery.maxPages = 1;
  const { db, state, logger } = world(local);
  state.megafilter = [mfRow('PoolOk', 'MintO', 'pumpswap', 200), ...Array.from({ length: 19 }, (_, i) => mfRow(`PoolX${i}`, `MintX${i}`, 'pumpswap', 200))];
  state.multi.set('PoolOk', multiRow('PoolOk', 100));
  const s = await logger.tick();
  assert.equal(s.capped, true);
  assert.equal(db.snapshotGet('PoolOk', 't0').packet.name_record.capped_in_window, 1);
  assert.equal(JSON.parse(db.raw.prepare("SELECT facts FROM screens WHERE pool = 'PoolOk'").get().facts).copy.watched, false);
  // The next pass is an ordinary one, and now the full pass is on record: still counted, once.
  state.megafilter = [mfRow('PoolNext', 'MintN', 'pumpswap', 200)];
  state.multi.set('PoolNext', multiRow('PoolNext', 100));
  const s2 = await logger.tick();
  assert.equal(s2.capped, false);
  assert.equal(db.snapshotGet('PoolNext', 't0').packet.name_record.capped_in_window, 1);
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

test('near the end of the call budget no new looks are taken, and outcomes are still read', async () => {
  const { db, state, logger, clock } = world();
  // A store with work waiting: one pool admitted with no first look yet, and one whose 30-minute look is due.
  state.megafilter = [mfRow('PoolOk', 'MintO', 'pumpswap', 200)];
  state.multi.set('PoolOk', multiRow('PoolOk', 100));
  await logger.tick();
  state.megafilter = [mfRow('PoolTwo', 'MintT', 'pumpswap', 200)];
  state.multi.set('PoolTwo', multiRow('PoolTwo', 100));
  state.failBalances = true; // PoolTwo's first look fails and waits for a retry
  clock.advance(31 * 60_000);
  await logger.tick();
  assert.equal(db.snapshotGet('PoolTwo', 't0'), null);

  const local = structuredClone(cfg);
  local.budget.looksStop = 0; // already past the line
  let graded = 0;
  const boom = async () => { throw new Error('a CoinGecko call was made'); };
  const cg = { calls: () => 5, megafilter: boom, poolsMulti: boom, tokenInfo: boom, topHolders: boom, tradesRange: boom, tokenPools: boom, liquidityEvents: boom, walletPnl: boom };
  const stopped = createLogger({ cg, sol: {}, db, cfg: local, version: { screener: 'test', packet: 9 }, now: clock.now, grader: { run: async () => { graded++; return { done: 3, errors: 0 }; } } });
  clock.advance(120_000);
  const s = await stopped.tick();
  assert.deepEqual([s.looks_open, s.admitted, s.snapshots, s.later, s.outcomes, s.errors, graded], [false, 0, 0, 0, 3, 0, 1]); // nothing called, nothing thrown
  assert.equal((await logger.tick()).looks_open, true);
});

test('a look records when the pool\'s money was read, which is before the look itself', async () => {
  const { db, state, logger } = world();
  // Two pools admitted from one read of their money. The second is looked at after the first, seven seconds on.
  state.megafilter = [mfRow('PoolOk', 'MintO', 'pumpswap', 200), mfRow('PoolTwo', 'MintT', 'pumpswap', 200)];
  state.multi.set('PoolOk', multiRow('PoolOk', 100)).set('PoolTwo', multiRow('PoolTwo', 100));
  state.infoDelayMs = 7000;
  await logger.tick();
  const a = db.snapshotGet('PoolOk', 't0').packet, b = db.snapshotGet('PoolTwo', 't0').packet;
  assert.equal(a.pool_data_at, b.pool_data_at); // one read of the money for both
  assert.deepEqual([Date.parse(a.at) - Date.parse(a.pool_data_at), Date.parse(b.at) - Date.parse(b.pool_data_at)], [0, 7000]);
});

test('a first look that could not read the first minute built no list of wallets, and the second look does not make one up', async () => {
  const { db, state, logger, clock } = world();
  state.megafilter = [mfRow('PoolOk', 'MintO', 'pumpswap', 200)];
  state.multi.set('PoolOk', multiRow('PoolOk', 100));
  state.failTrades = true;
  await logger.tick();
  assert.deepEqual(db.snapshotGet('PoolOk', 't0').packet.funding.wallets, []);
  state.failTrades = false;
  state.megafilter = [];
  clock.advance(31 * 60_000);
  await logger.tick();
  // The minute reads now, and its buyers are known. The creator was never on a list, so tracing only the buyers
  // would look like a full answer. Nothing is traced, and the check stays unread.
  const t30 = db.snapshotGet('PoolOk', 't30').packet;
  const checks30 = JSON.parse(db.raw.prepare("SELECT checks FROM screens WHERE stage = 't30'").get().checks);
  assert.deepEqual([t30.trades.first.rows.length > 0, t30.funding.wallets, t30.funding.finished_at ?? null, state.lateTraces ?? null, checks30.linked_buyers.state], [true, [], null, null, 'unread']);
});

test('a launch still standing at its day-three reading is looked at again in full, once, with its price by the hour', async () => {
  const { db, state, logger, clock, calls } = world();
  state.megafilter = [mfRow('PoolOk', 'MintO', 'pumpswap', 200), mfRow('PoolGone', 'MintG', 'pumpswap', 190)];
  state.multi.set('PoolOk', multiRow('PoolOk', 100));
  state.multi.set('PoolGone', multiRow('PoolGone', 100));
  await logger.tick();
  state.megafilter = [];
  // three days on: one launch is graded standing, the other emptied
  clock.advance(3 * 24 * 3_600_000);
  const grade = (pool, cls) => db.outcomePut({ pool, horizon: 'd3', version: cfg.outcomes.version, at: new Date(clock.now()).toISOString(), age_min: 4320, late: false, class: cls, cause: null, money_ratio: 1, price_ratio: 1, detail: {} });
  grade('PoolOk', 'standing'); grade('PoolGone', 'emptied');
  // newest first, as CoinGecko sends them, with one row that is not six numbers
  state.hourly = [[7200, 1.2, 1.4, 1.1, 1.3, 900], [3600, 1, 1.2, 0.9, 1.2, 500], [0, 'x', 1, 1, 1, 1]];
  calls.length = 0;
  const t = await logger.tick();
  assert.equal(t.day3_looks, 1);
  const looks = db.raw.prepare("SELECT pool, stage, status FROM screens WHERE stage = 'd3'").all();
  assert.deepEqual(looks.map((l) => l.pool), ['PoolOk']); // only the one still standing
  assert.deepEqual(calls.filter((c) => c[0] === 'ohlcv'), [['ohlcv', 'PoolOk', 'hour', cfg.deep.hourlyLimit]]);
  const packet = db.snapshotGet('PoolOk', 'd3').packet;
  assert.deepEqual(packet.hourly, { ok: true, rows: [[3600, 1, 1.2, 0.9, 1.2, 500], [7200, 1.2, 1.4, 1.1, 1.3, 900]] }); // oldest first, the bad row dropped
  assert.equal(packet.stage, 'd3');
  // it is read as it is now: the first buyers' balances were read again
  assert.ok(state.balanceReads >= 2);
  // once is enough: the next pass takes no second look
  assert.equal((await logger.tick()).day3_looks, 0);
  assert.equal(db.raw.prepare("SELECT COUNT(*) n FROM snapshots WHERE stage = 'd3'").get().n, 1);
  // the looks at the launch itself are untouched, and nothing new is watched or recorded as a first buyer
  assert.equal(db.raw.prepare("SELECT COUNT(*) n FROM screens WHERE stage = 't0'").get().n, 2);
});

test('a day-three look that fails is tried a few times and then left, and a reading too long ago is not looked at late', async () => {
  const { db, state, logger, clock } = world();
  state.megafilter = [mfRow('PoolOk', 'MintO', 'pumpswap', 200)];
  state.multi.set('PoolOk', multiRow('PoolOk', 100));
  await logger.tick();
  state.megafilter = [];
  clock.advance(3 * 24 * 3_600_000);
  db.outcomePut({ pool: 'PoolOk', horizon: 'd3', version: cfg.outcomes.version, at: new Date(clock.now()).toISOString(), age_min: 4320, late: false, class: 'standing', cause: null, money_ratio: 1, price_ratio: 1, detail: {} });
  // the price by the hour does not come back: the look is still taken, and says so
  state.failHourly = true;
  assert.equal((await logger.tick()).day3_looks, 1);
  assert.deepEqual(db.snapshotGet('PoolOk', 'd3').packet.hourly, { ok: false, error: 500 });

  // another launch, whose look keeps crashing: three tries, then no more
  const w = world();
  w.state.megafilter = [mfRow('PoolBad', 'MintB2', 'pumpswap', 200)];
  w.state.multi.set('PoolBad', multiRow('PoolBad', 100));
  await w.logger.tick();
  w.state.megafilter = [];
  w.clock.advance(3 * 24 * 3_600_000);
  w.db.outcomePut({ pool: 'PoolBad', horizon: 'd3', version: cfg.outcomes.version, at: new Date(w.clock.now()).toISOString(), age_min: 4320, late: false, class: 'standing', cause: null, money_ratio: 1, price_ratio: 1, detail: {} });
  w.state.failBalances = true; // the Solana read of the first buyers throws
  let tried = 0;
  for (let i = 0; i < 6; i++) { const t = await w.logger.tick(); tried += t.errors; assert.equal(t.day3_looks, 0); }
  assert.equal(w.db.raw.prepare("SELECT COUNT(*) n FROM snapshots WHERE stage = 'd3'").get().n, 0);
  assert.ok(tried <= cfg.deep.tries, `${tried} tries`);
  // and a reading from longer ago than the window is not looked at now: the launch as it is today is not the launch then
  const late = world();
  late.state.megafilter = [mfRow('PoolOld', 'MintOld', 'pumpswap', 200)];
  late.state.multi.set('PoolOld', multiRow('PoolOld', 100));
  await late.logger.tick();
  late.state.megafilter = [];
  late.clock.advance(3 * 24 * 3_600_000);
  late.db.outcomePut({ pool: 'PoolOld', horizon: 'd3', version: cfg.outcomes.version, at: new Date(late.clock.now()).toISOString(), age_min: 4320, late: false, class: 'standing', cause: null, money_ratio: 1, price_ratio: 1, detail: {} });
  late.clock.advance((cfg.deep.withinHours + 1) * 3_600_000);
  assert.equal((await late.logger.tick()).day3_looks, 0);
});

test('a launch still standing at its day-three reading is looked at again in full, once, with its price by the hour', async () => {
  const { db, state, logger, clock, calls } = world();
  state.megafilter = [mfRow('PoolOk', 'MintO', 'pumpswap', 200), mfRow('PoolGone', 'MintG', 'pumpswap', 190)];
  state.multi.set('PoolOk', multiRow('PoolOk', 100));
  state.multi.set('PoolGone', multiRow('PoolGone', 100));
  await logger.tick();
  state.megafilter = [];
  // three days on: one launch is graded standing, the other emptied
  clock.advance(3 * 24 * 3_600_000);
  const grade = (pool, cls) => db.outcomePut({ pool, horizon: 'd3', version: cfg.outcomes.version, at: new Date(clock.now()).toISOString(), age_min: 4320, late: false, class: cls, cause: null, money_ratio: 1, price_ratio: 1, detail: {} });
  grade('PoolOk', 'standing'); grade('PoolGone', 'emptied');
  // newest first, as CoinGecko sends them, with one row that is not six numbers
  state.hourly = [[7200, 1.2, 1.4, 1.1, 1.3, 900], [3600, 1, 1.2, 0.9, 1.2, 500], [0, 'x', 1, 1, 1, 1]];
  calls.length = 0;
  const t = await logger.tick();
  assert.equal(t.day3_looks, 1);
  const looks = db.raw.prepare("SELECT pool, stage, status FROM screens WHERE stage = 'd3'").all();
  assert.deepEqual(looks.map((l) => l.pool), ['PoolOk']); // only the one still standing
  assert.deepEqual(calls.filter((c) => c[0] === 'ohlcv'), [['ohlcv', 'PoolOk', 'hour', cfg.deep.hourlyLimit]]);
  const packet = db.snapshotGet('PoolOk', 'd3').packet;
  assert.deepEqual(packet.hourly, { ok: true, rows: [[3600, 1, 1.2, 0.9, 1.2, 500], [7200, 1.2, 1.4, 1.1, 1.3, 900]] }); // oldest first, the bad row dropped
  assert.equal(packet.stage, 'd3');
  // it is read as it is now: the first buyers' balances were read again
  assert.ok(state.balanceReads >= 2);
  // once is enough: the next pass takes no second look
  assert.equal((await logger.tick()).day3_looks, 0);
  assert.equal(db.raw.prepare("SELECT COUNT(*) n FROM snapshots WHERE stage = 'd3'").get().n, 1);
  // the looks at the launch itself are untouched, and nothing new is watched or recorded as a first buyer
  assert.equal(db.raw.prepare("SELECT COUNT(*) n FROM screens WHERE stage = 't0'").get().n, 2);
});

test('a day-three look that fails is tried a few times and then left, and a reading too long ago is not looked at late', async () => {
  const { db, state, logger, clock } = world();
  state.megafilter = [mfRow('PoolOk', 'MintO', 'pumpswap', 200)];
  state.multi.set('PoolOk', multiRow('PoolOk', 100));
  await logger.tick();
  state.megafilter = [];
  clock.advance(3 * 24 * 3_600_000);
  db.outcomePut({ pool: 'PoolOk', horizon: 'd3', version: cfg.outcomes.version, at: new Date(clock.now()).toISOString(), age_min: 4320, late: false, class: 'standing', cause: null, money_ratio: 1, price_ratio: 1, detail: {} });
  // the price by the hour does not come back: the look is still taken, and says so
  state.failHourly = true;
  assert.equal((await logger.tick()).day3_looks, 1);
  assert.deepEqual(db.snapshotGet('PoolOk', 'd3').packet.hourly, { ok: false, error: 500 });

  // another launch, whose look keeps crashing: three tries, then no more
  const w = world();
  w.state.megafilter = [mfRow('PoolBad', 'MintB2', 'pumpswap', 200)];
  w.state.multi.set('PoolBad', multiRow('PoolBad', 100));
  await w.logger.tick();
  w.state.megafilter = [];
  w.clock.advance(3 * 24 * 3_600_000);
  w.db.outcomePut({ pool: 'PoolBad', horizon: 'd3', version: cfg.outcomes.version, at: new Date(w.clock.now()).toISOString(), age_min: 4320, late: false, class: 'standing', cause: null, money_ratio: 1, price_ratio: 1, detail: {} });
  w.state.failBalances = true; // the Solana read of the first buyers throws
  let tried = 0;
  for (let i = 0; i < 6; i++) { const t = await w.logger.tick(); tried += t.errors; assert.equal(t.day3_looks, 0); }
  assert.equal(w.db.raw.prepare("SELECT COUNT(*) n FROM snapshots WHERE stage = 'd3'").get().n, 0);
  assert.ok(tried <= cfg.deep.tries, `${tried} tries`);
  // and a reading from longer ago than the window is not looked at now: the launch as it is today is not the launch then
  const late = world();
  late.state.megafilter = [mfRow('PoolOld', 'MintOld', 'pumpswap', 200)];
  late.state.multi.set('PoolOld', multiRow('PoolOld', 100));
  await late.logger.tick();
  late.state.megafilter = [];
  late.clock.advance(3 * 24 * 3_600_000);
  late.db.outcomePut({ pool: 'PoolOld', horizon: 'd3', version: cfg.outcomes.version, at: new Date(late.clock.now()).toISOString(), age_min: 4320, late: false, class: 'standing', cause: null, money_ratio: 1, price_ratio: 1, detail: {} });
  late.clock.advance((cfg.deep.withinHours + 1) * 3_600_000);
  assert.equal((await late.logger.tick()).day3_looks, 0);
});
