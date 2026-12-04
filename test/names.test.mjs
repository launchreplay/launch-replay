// A token that carries the name and ticker of one of the biggest coins.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deriveFacts, borrowedName } from '../src/features.mjs';
import { screen, reasonText } from '../src/screener.mjs';
import { createLogger } from '../src/logger.mjs';
import { openDb } from '../src/db.mjs';
import { cfg, packet, crowd, SOL, SUPPLY, memoryDbClock } from './helpers.mjs';

const run = (p) => { const facts = deriveFacts(p, cfg); return { facts, result: screen(facts, cfg, 'test') }; };
// Made-up coins, biggest first, shaped like CoinGecko's list.
const COINS = [
  { id: 'bigcoin', symbol: 'big', name: 'Bigcoin', rank: 1 },
  { id: 'starlight', symbol: 'slt', name: 'Starlight', rank: 23 },
  { id: 'safe', symbol: 'safe', name: 'Safe', rank: 140 },
  { id: 'ton-gram', symbol: 'gram', name: 'Gram (prev. Tonne)', rank: 32 },
  { id: 'ab', symbol: 'ab', name: 'AB', rank: 60 },
];

test('both the name and the ticker have to land on the same coin', () => {
  assert.deepEqual(borrowedName('Starlight', 'SLT', COINS), { id: 'starlight', name: 'Starlight', symbol: 'slt', rank: 23 });
  assert.equal(borrowedName('SLT', 'STARLIGHT', COINS).id, 'starlight'); // either way round
  assert.equal(borrowedName('slt', 'SLT', COINS).id, 'starlight'); // the ticker twice
  assert.equal(borrowedName('Star-Light!', '$SLT', COINS).id, 'starlight'); // letters and digits only
  assert.equal(borrowedName('Gram', 'GRAM', COINS).id, 'ton-gram'); // a coin whose full name is longer still has its ticker
  // One field alone is an ordinary word that happens to be somebody's ticker.
  assert.equal(borrowedName('ur btc is safe', 'SAFE', COINS), null);
  assert.equal(borrowedName('Starlight Markets', 'SLT', COINS), null);
  assert.equal(borrowedName('SLTcoin', 'SLT', COINS), null);
  // The two fields landing on two different coins is not a match either.
  assert.equal(borrowedName('Bigcoin', 'SLT', COINS), null);
  // Nothing shorter than three characters is matched, and junk is no match.
  assert.equal(borrowedName('AB', 'AB', COINS), null);
  for (const bad of [[null, 'SLT'], ['Starlight', undefined], ['', ''], [5, 5]]) assert.equal(borrowedName(...bad, COINS), null);
  assert.equal(borrowedName('Starlight', 'SLT', null), null);
});

test('a token with a big coin\'s name and ticker is flagged, unless CoinGecko lists it as that coin', () => {
  const listed = (over) => ({ list_at: '2026-12-03T09:00:00.000Z', top: 250, name: 'Starlight', symbol: 'SLT', is_listed: false, match: { id: 'starlight', name: 'Starlight', symbol: 'slt', rank: 23 }, ...over });
  const p = packet({ first: crowd(), over: { listed_name: listed() } });
  const { facts, result } = run(p);
  assert.deepEqual([result.status, result.reason], ['flagged', 'borrowed-name']);
  assert.deepEqual(result.checks.copy, { state: 'fail', reason: 'borrowed-name', coin: 'Starlight', ticker: 'slt', top: 250, value: 0 });
  assert.equal(reasonText(result), 'Uses the name and ticker of Starlight, a top-250 coin, but CoinGecko doesn\'t list this token as Starlight');
  assert.equal(facts.listed_name.match.id, 'starlight');

  // The real one: CoinGecko lists this very token as a coin, so it is never matched.
  assert.equal(run(packet({ first: crowd(), over: { listed_name: listed({ is_listed: true, match: null }) } })).result.checks.copy.state, 'pass');
  // No match: the check says what our own record says.
  assert.equal(run(packet({ first: crowd(), over: { listed_name: listed({ match: null }) } })).result.checks.copy.state, 'pass');
  // No list to look in: nothing is said either way, and a packet from before this existed reads the same.
  const noList = run(packet({ first: crowd(), over: { listed_name: { error: 'no-list' } } }));
  assert.deepEqual([noList.facts.listed_name, noList.result.checks.copy.state], [null, 'pass']);
  assert.equal(run(packet({ first: crowd() })).result.checks.copy.state, 'pass');
  // An earlier launch under the same name in our own record is still named first.
  const both = packet({ first: crowd(), over: { listed_name: listed() } });
  both.name_record.earlier = 2; both.name_record.recent = 2; both.name_record.first_at = '2026-12-03T09:00:00Z';
  assert.equal(run(both).result.reason, 'copy');
  // Our own record unread, the list read: the borrowed name still fails.
  const noRecord = packet({ first: crowd(), over: { listed_name: listed(), name_record: null } });
  assert.deepEqual([run(noRecord).result.reason, run(noRecord).result.checks.copy.value], ['borrowed-name', null]);
});

test('the list of the biggest coins is read once a day, kept, and a bad answer is never used', async () => {
  const T = Date.parse('2026-12-03T10:05:00Z');
  const db = openDb(':memory:');
  const clock = memoryDbClock(T);
  const state = { listReads: 0, info: { name: 'Starlight', symbol: 'SLT', coingecko_coin_id: null }, pools: [] };
  const big = () => [...COINS, ...Array.from({ length: 200 }, (_, i) => ({ id: `coin${i}`, symbol: `c${i}x`, name: `Coin number ${i}`, market_cap_rank: 300 + i }))]
    .map((c) => ({ ...c, market_cap_rank: c.market_cap_rank ?? c.rank, current_price: 1 }));
  const cg = {
    calls: () => 0,
    megafilter: async (p) => ({ ok: true, status: 200, body: { data: p.page === 1 ? state.pools.map(([pool, mint]) => ({
      attributes: { address: pool, name: `${mint} / SOL`, pool_created_at: new Date(clock.now() - 200_000).toISOString(), reserve_in_usd: '40000' },
      relationships: { base_token: { data: { id: `solana_${mint}` } }, quote_token: { data: { id: `solana_${SOL}` } }, dex: { data: { id: 'pumpswap' } } } })) : [] } }),
    poolsMulti: async (_n, addrs) => ({ ok: true, status: 200, body: { data: addrs.map((a) => ({ attributes: { address: a, quote_token_balance: '100', quote_token_price_usd: '150' } })) } }),
    tokenInfo: async () => ({ ok: true, status: 200, body: { data: { attributes: { developer_address: null, mint_authority: 'no', freeze_authority: 'no', ...state.info } } } }),
    topHolders: async () => ({ ok: true, status: 200, body: { data: { attributes: { holders: [] } } } }),
    tokenPools: async () => ({ ok: true, status: 200, body: { data: [] } }),
    liquidityEvents: async () => ({ ok: true, status: 200, body: { data: [] } }),
    tradesRange: async (_n, pool, from) => ({ rows: Array.from({ length: 4 }, (_, i) => ({ block_timestamp: new Date(from * 1000 + 5000).toISOString(), tx_from_address: `B${i}`, kind: 'buy',
      from_token_address: SOL, to_token_address: pool.replace('Pool', 'Mint'), from_token_amount: '0.5', to_token_amount: String(4_000_000 - i), volume_in_usd: '75', tx_hash: `${pool}-${i}` })), pages: 1, truncated: false, error: null }),
    topCoins: async (n) => { state.listReads++; state.askedFor = n; return state.listAnswer ?? { ok: true, status: 200, body: big() }; },
  };
  const sol = {
    mintAccount: async () => ({ ok: true, program: 'token', supply: SUPPLY, decimals: 6, mint_authority: null, freeze_authority: null, extensions: [], hostile_extensions: [] }),
    tokenBalances: async (_m, _p, wallets) => ({ ok: true, wallets: wallets.map((w) => ({ w, balance: 0 })) }),
    pumpswapPool: async (pool) => ({ ok: true, index: 1, creator: `Maker-${pool}`, creator_keypair: true, lp_mint: 'Lp', lp_supply: '1000', coin_creator: null, pool_accounts: [] }),
    lpState: async () => ({ ok: true, mint_supply: '0', holder_balance: '0', pool_balances: [{ mint: SOL, amount: 100 }] }),
    firstFunder: async (w) => ({ ok: true, w, sigs: 12, long: false, funder: `Payer-of-${w}`, first_at: '2026-11-01T00:00:00.000Z' }),
    historyLength: async (w) => ({ ok: true, w, sigs: 12, long: false }),
  };
  const logger = createLogger({ cg, sol, db, cfg: structuredClone(cfg), version: { screener: 'test', packet: 1 }, now: clock.now });
  const look = (pool, stage = 't0') => { const r = db.raw.prepare('SELECT status, reason FROM screens WHERE pool = ? AND stage = ?').get(pool, stage); return [r.status, r.reason]; };

  state.pools = [['PoolA', 'MintA']];
  await logger.tick();
  assert.deepEqual([look('PoolA'), state.listReads, state.askedFor], [['flagged', 'borrowed-name'], 1, cfg.listedNames.top]);
  const kept = db.snapshotGet('PoolA', 't0').packet.listed_name;
  assert.deepEqual([kept.match.id, kept.match.rank, kept.top, kept.is_listed], ['starlight', 23, 250, false]);

  // A second launch minutes later uses the list already kept. This one CoinGecko lists as the coin itself.
  clock.advance(5 * 60_000);
  state.info = { name: 'Starlight', symbol: 'SLT', coingecko_coin_id: 'starlight' };
  state.pools = [['PoolB', 'MintB']];
  await logger.tick();
  assert.deepEqual([db.snapshotGet('PoolB', 't0').packet.listed_name.is_listed, db.snapshotGet('PoolB', 't0').packet.listed_name.match, state.listReads], [true, null, 1]);

  // The 30-minute look carries the first look's answer over. It does not ask again.
  state.pools = [];
  clock.advance(31 * 60_000);
  await logger.tick();
  assert.deepEqual([look('PoolA', 't30'), db.snapshotGet('PoolA', 't30').packet.listed_name.reused_from, state.listReads], [['flagged', 'borrowed-name'], 't0', 1]);

  // A day on, the list is read again. A short answer is not kept, the older list goes on being used, and the read
  // is not tried again for an hour.
  clock.advance(24 * 3_600_000);
  state.listAnswer = { ok: true, status: 200, body: COINS.slice(0, 2) };
  state.info = { name: 'Bigcoin', symbol: 'BIG', coingecko_coin_id: null };
  state.pools = [['PoolC', 'MintC']];
  await logger.tick();
  assert.deepEqual([look('PoolC'), state.listReads, db.snapshotGet('PoolC', 't0').packet.listed_name.list_at], [['flagged', 'borrowed-name'], 2, kept.list_at]);
  clock.advance(10 * 60_000);
  state.pools = [['PoolD', 'MintD']];
  await logger.tick();
  assert.equal(state.listReads, 2);

  // After a week without a good read, the old list is not used any more: nothing is said about the name.
  clock.advance(7 * 86_400_000);
  state.listAnswer = { ok: false, status: 500, body: null };
  state.pools = [['PoolE', 'MintE']];
  await logger.tick();
  assert.deepEqual([db.snapshotGet('PoolE', 't0').packet.listed_name, look('PoolE')[1] === 'borrowed-name'], [{ error: 'no-list' }, false]);

  // A client with no such call at all (an older one) does not cost the look.
  const db2 = openDb(':memory:');
  const { topCoins: _gone, ...older } = cg;
  state.pools = [['PoolF', 'MintF']];
  await createLogger({ cg: older, sol, db: db2, cfg: structuredClone(cfg), version: { screener: 'test', packet: 1 }, now: clock.now }).tick();
  assert.deepEqual(db2.snapshotGet('PoolF', 't0').packet.listed_name, { error: 'no-list' });
});
