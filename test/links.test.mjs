import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deriveFacts } from '../src/features.mjs';
import { screen, reasonText } from '../src/screener.mjs';
import { createLogger } from '../src/logger.mjs';
import { createSolana } from '../src/solana.mjs';
import { openDb } from '../src/db.mjs';
import { cfg, packet, buy, sell, crowd, SOL, SUPPLY, memoryDbClock } from './helpers.mjs';

const run = (p) => { const facts = deriveFacts(p, cfg); return { facts, result: screen(facts, cfg, 'test') }; };
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);
const paidBy = (p, wallet, funder, over = {}) => { Object.assign(p.funding.wallets.find((x) => x.w === wallet), { funder, funder_long: false, ...over }); return p; };

// --- who paid for a wallet's first transaction
test('the payer of a wallet\'s first transaction is read; a long history is not traced', async () => {
  const calls = [];
  const rpc = (answers) => async (_url, req) => { const m = JSON.parse(req.body).method; calls.push(m); return { status: 200, json: async () => ({ result: answers[m] }) }; };
  const sigs = (n) => Array.from({ length: n }, (_, i) => ({ signature: `sig${i}`, blockTime: 1796270000 - i }));
  const tx = (payer) => ({ transaction: { message: { accountKeys: [{ pubkey: payer }, { pubkey: 'Someone' }] } } });

  const a = await createSolana({ rpcUrl: 'http://x', fetchImpl: rpc({ getSignaturesForAddress: sigs(3), getTransaction: tx('Payer') }) }).firstFunder('Wallet', 1000);
  assert.deepEqual([a.ok, a.sigs, a.long, a.funder], [true, 3, false, 'Payer']);
  assert.equal(a.first_at, new Date((1796270000 - 2) * 1000).toISOString()); // the oldest of the three

  calls.length = 0;
  const long = await createSolana({ rpcUrl: 'http://x', fetchImpl: rpc({ getSignaturesForAddress: sigs(1000) }) }).firstFunder('Wallet', 1000);
  assert.deepEqual([long.ok, long.long, long.funder, calls], [true, true, null, ['getSignaturesForAddress']]); // no second read

  const own = await createSolana({ rpcUrl: 'http://x', fetchImpl: rpc({ getSignaturesForAddress: sigs(2), getTransaction: tx('Wallet') }) }).firstFunder('Wallet', 1000);
  assert.deepEqual([own.ok, own.funder], [true, null]); // it paid for its own first transaction: funded some other way
  // A wallet we ask about has signed something. An empty list is a node that is behind, not a wallet with no past.
  const none = await createSolana({ rpcUrl: 'http://x', fetchImpl: rpc({ getSignaturesForAddress: [] }) }).firstFunder('Wallet', 1000);
  assert.equal(none.ok, false);

  for (const bad of [{ getSignaturesForAddress: 'junk' }, { getSignaturesForAddress: [{}] }, { getSignaturesForAddress: sigs(2), getTransaction: null }, { getSignaturesForAddress: sigs(2), getTransaction: { transaction: {} } }])
    assert.equal((await createSolana({ rpcUrl: 'http://x', fetchImpl: rpc(bad) }).firstFunder('Wallet', 1000)).ok, false);

  const size = await createSolana({ rpcUrl: 'http://x', fetchImpl: rpc({ getSignaturesForAddress: sigs(1000) }) }).historyLength('Exchange', 1000);
  assert.deepEqual([size.ok, size.long], [true, true]);
});

// --- are the first buyers one group
test('wallets each paid for by a different wallet are not a group', () => {
  const { facts, result } = run(packet({ first: crowd() }));
  assert.deepEqual([facts.links.asked, facts.links.traced, facts.links.linked, facts.links.largest_group, facts.links.creator_linked], [7, 7, 0, 0, false]);
  assert.equal(result.checks.linked_buyers.state, 'pass');
});

test('the creator paying for an early buyer\'s wallet, or sharing a payer with one, is a link', () => {
  const direct = paidBy(packet({ first: crowd() }), 'Wallet03', 'CreatorWallet', { funder_long: null });
  const a = run(direct);
  assert.deepEqual([a.result.status, a.result.reason], ['flagged', 'linked-creator']);
  assert.deepEqual([a.facts.links.linked, a.facts.links.paid_each_other, a.facts.links.creator_linked], [2, 1, true]);
  near(a.facts.links.linked_bought_share, 5_000_000 / SUPPLY); // what the linked wallets bought in the first minute
  assert.equal(reasonText(a.result), '2 wallets, the creator\'s among them, were paid for by the same hand');

  const shared = paidBy(paidBy(packet({ first: crowd() }), 'Wallet03', 'OnePayer'), 'CreatorWallet', 'OnePayer');
  assert.equal(run(shared).result.reason, 'linked-creator');
  assert.deepEqual(run(shared).facts.links.groups, [{ funder: 'OnePayer', wallets: ['CreatorWallet', 'Wallet03'] }]);
});

test('three early buyers with one payer are a group; two are not; an exchange links nobody', () => {
  const three = packet({ first: crowd() });
  for (const w of ['Wallet01', 'Wallet02', 'Wallet03']) paidBy(three, w, 'OnePayer');
  const a = run(three);
  assert.deepEqual([a.result.reason, a.result.checks.linked_buyers.value], ['linked-buyers', 3]);
  assert.equal(reasonText(a.result), '3 of the biggest early buyers were paid for by the same wallet');

  const two = packet({ first: crowd() });
  for (const w of ['Wallet02', 'Wallet03']) paidBy(two, w, 'OnePayer');
  assert.equal(run(two).result.checks.linked_buyers.state, 'pass');
  assert.equal(run(two).facts.links.linked, 2); // recorded all the same

  const exchange = packet({ first: crowd() });
  for (const w of ['Wallet01', 'Wallet02', 'Wallet03']) paidBy(exchange, w, 'BigExchange', { funder_long: true });
  assert.deepEqual([run(exchange).result.checks.linked_buyers.state, run(exchange).facts.links.linked], ['pass', 0]);

  const cannotTell = packet({ first: crowd() });
  for (const w of ['Wallet01', 'Wallet02', 'Wallet03']) paidBy(cannotTell, w, 'Mystery', { funder_long: null });
  const u = run(cannotTell);
  assert.deepEqual([u.facts.links.linked, u.facts.links.undecided_groups], [0, 1]); // not called a link...
  assert.deepEqual([u.result.checks.linked_buyers.state, u.result.status], ['unread', 'unknown']); // ...and not called clean either
});

test('wallets we could not trace mean no pass; a launch already screened out is not traced at all', () => {
  const partial = packet({ first: crowd() });
  partial.funding.wallets[5] = { w: partial.funding.wallets[5].w, error: 'timeout' };
  assert.equal(run(partial).result.checks.linked_buyers.state, 'unread');
  assert.equal(run(partial).result.status, 'unknown');
  for (const w of ['Wallet01', 'Wallet02', 'Wallet03']) paidBy(partial, w, 'OnePayer');
  assert.equal(run(partial).result.reason, 'linked-buyers'); // a group already found is a group, whoever else is missing

  const none = packet({ first: crowd() });
  none.funding = null;
  assert.equal(run(none).result.checks.linked_buyers.state, 'unread');
  const empty = packet({ first: crowd() });
  empty.funding.wallets = [];
  assert.equal(run(empty).result.checks.linked_buyers.state, 'unread');

  const skipped = packet({ first: crowd() });
  skipped.funding = { skipped: 'pullable', maker: skipped.funding.maker, wallets: [] };
  assert.equal(run(skipped).result.checks.linked_buyers.state, 'na');
});

test('what our record says about the wallet that paid for the pool\'s maker is kept beside the links', () => {
  const p = packet({ first: crowd() });
  p.funding.maker = { w: 'MakerWallet', sigs: 280, long: false, first_at: '2026-12-03T09:40:00.000Z', funder: 'EarlierMaker', funder_long: false,
    funder_record: { pools_before: 1, pulls_before: 1, pulled_usd_before: 51_000 }, funder_paid_for_makers: 2 };
  assert.deepEqual(run(p).facts.links.maker_funder, { read: true, funder: 'EarlierMaker', maker_transactions: 280, maker_first_at: '2026-12-03T09:40:00.000Z',
    made_pools_before: 1, pulls_before: 1, paid_for_other_makers: 2 });
  p.funding.maker = { w: 'MakerWallet', error: 'timeout' };
  assert.equal(run(p).facts.links.maker_funder.read, false);
});

// --- is it a copy
test('a name launched in the day before is a copy; an older one is recorded and is not', () => {
  const fresh = run(packet({ first: crowd() }));
  assert.equal(fresh.result.checks.copy.state, 'pass');
  assert.equal(fresh.result.checks.copy.record_since, '2026-12-01T00:00:00.000Z'); // a pass only means: not in our record

  // We started watching eight hours before this launch. "None found" covers a third of the day, so it is not a pass.
  const young = packet({ first: crowd() });
  young.name_record.record_since = '2026-12-03T02:00:00.000Z';
  assert.deepEqual([run(young).result.checks.copy.state, run(young).facts.copy.covered, run(young).result.status], ['na', false, 'passed']);
  // The record is old enough, but we were not watching for forty minutes of that day: the same.
  const holed = packet({ first: crowd() });
  holed.name_record.longest_gap_min = 40;
  assert.deepEqual([run(holed).result.checks.copy.state, run(holed).facts.copy.watched, run(holed).result.status], ['unread', false, 'unknown']); // missing data, not "does not apply"
  const cut = packet({ first: crowd() });
  cut.name_record.capped_in_window = 1; // one pass that day ran out of pages before it had caught up
  assert.deepEqual([run(cut).result.checks.copy.state, run(cut).facts.copy.watched], ['unread', false]);
  holed.name_record.longest_gap_min = null; // no passes on record in the window at all
  assert.equal(run(holed).result.checks.copy.state, 'unread');
  Object.assign(holed.name_record, { earlier: 1, recent: 1 });
  assert.equal(run(holed).result.reason, 'copy'); // a copy we did see is a copy, hole or no hole
  Object.assign(young.name_record, { earlier: 2, recent: 2 });
  assert.equal(run(young).result.reason, 'copy'); // a copy we did see is still a copy

  const copy = packet({ first: crowd() });
  Object.assign(copy.name_record, { earlier: 38, recent: 38, first_at: '2026-12-03T07:44:00Z' });
  const c = run(copy);
  assert.deepEqual([c.result.reason, c.result.checks.copy.value], ['copy', 38]);
  near(c.facts.copy.minutes_since_first, 136);
  assert.equal(reasonText(c.result), 'This name was launched 38 times already in the last day');
  Object.assign(copy.name_record, { earlier: 1, recent: 1 });
  assert.equal(reasonText(run(copy).result), 'This name was launched once already in the last day');

  const old = packet({ first: crowd() });
  Object.assign(old.name_record, { earlier: 5, recent: 0 });
  assert.deepEqual([run(old).result.checks.copy.state, run(old).result.checks.copy.all], ['pass', 5]);

  const unread = packet({ first: crowd() });
  unread.name_record = null;
  assert.equal(run(unread).result.checks.copy.state, 'unread');
});

test('the name record counts other tokens, earlier, whatever the capitals; never the same token or a later one', () => {
  const db = openDb(':memory:');
  const put = (pool, mint, name, at) => db.poolPut({ pool, mint, quote_mint: SOL, dex: 'pumpswap', name, created_at: at, first_seen_at: at, admitted: false, reason: 'under-floor' });
  put('P1', 'M1', 'Buffett / SOL', '2026-12-01T10:00:00Z');
  put('P2', 'M2', 'BUFFETT / SOL', '2026-12-03T09:00:00Z');
  put('P3', 'M3', 'buffett / SOL', '2026-12-03T09:30:00Z');
  put('P3b', 'M3', 'buffett / SOL', '2026-12-03T09:31:00Z'); // a second pool of the same token
  put('P4', 'M4', 'Buffett / SOL', '2026-12-03T10:00:00Z'); // this one
  put('P5', 'M5', 'Buffett / SOL', '2026-12-03T10:30:00Z'); // later
  put('P6', 'M6', 'Buffett / USDC', '2026-12-03T09:10:00Z'); // the same name, priced in something else
  put('P7', 'M7', 'Buffett Coin / SOL', '2026-12-03T09:20:00Z'); // a different name
  const r = db.sameName('Buffett / SOL', 'M4', '2026-12-03T10:00:00Z', '2026-12-02T10:00:00Z', '2026-12-03T10:02:00Z');
  assert.deepEqual([r.key, r.earlier, r.recent, r.first_at, r.record_since, r.pools_in_record], ['buffett', 4, 3, '2026-12-01T10:00:00Z', '2026-12-01T10:00:00Z', 7]);
  assert.equal(db.sameName('Fresh / SOL', 'M9', '2026-12-03T10:00:00Z', '2026-12-02T10:00:00Z', '2026-12-03T10:02:00Z').earlier, 0);
  assert.equal(db.sameName('Buffett / SOL', 'M1', '2026-12-01T10:00:00Z', '2026-11-30T10:00:00Z', '2026-12-01T10:02:00Z').earlier, 0); // the first one is never a copy
  // A launch exactly a day after the earlier one is still inside the window; a second later it is not.
  assert.equal(db.sameName('Buffett / SOL', 'M9', '2026-12-02T10:00:00Z', '2026-12-01T10:00:00Z', '2026-12-02T10:02:00Z').recent, 1);
  assert.equal(db.sameName('Buffett / SOL', 'M9', '2026-12-02T10:00:01Z', '2026-12-01T10:00:01Z', '2026-12-02T10:02:00Z').recent, 0);
});

// --- is the trading real
test('first-minute trading: wallets that bought and sold straight back, and how concentrated the buying was', () => {
  const first = [...crowd(), sell(1, 5_000_000, 0.3, 30), sell(2, 1_000_000, 0.1, 40), buy(1, 5_000_000, 0.4, 50), sell('Stranger', 10, 0.1, 55)];
  const f = run(packet({ first })).facts.flow;
  assert.equal(f.round_trip_wallets, 2);
  near(f.round_trip_share, 2 / 12);
  near(f.round_trip_bought, 15 / 65);
  near(f.buys_per_buyer, 13 / 12);
  near(f.top_buyer_share, 10 / 65);
  near(f.sell_share_of_trades, 3 / 16);
  const unread = packet({ first: [] });
  assert.equal(run(unread).facts.flow.round_trip_wallets, null); // no first minute read, so nothing is said
});

// --- the logger
const T = Date.parse('2026-12-03T10:05:00Z');
function world() {
  const db = openDb(':memory:');
  const clock = memoryDbClock(T);
  const state = { pools: [], makers: new Map(), payers: new Map(), traced: [], sized: [], lpHeld: false, failTrace: new Set(), history: new Map(), limits: new Map() };
  const cg = {
    calls: () => 0,
    megafilter: async (p) => ({ ok: true, status: 200, body: { data: p.page === 1 ? state.pools.map(([pool, mint, name, age = 200]) => ({
      attributes: { address: pool, name, pool_created_at: new Date(clock.now() - age * 1000).toISOString(), reserve_in_usd: '40000' },
      relationships: { base_token: { data: { id: `solana_${mint}` } }, quote_token: { data: { id: `solana_${SOL}` } }, dex: { data: { id: 'pumpswap' } } } })) : [] } }),
    poolsMulti: async (_n, addrs) => ({ ok: true, status: 200, body: { data: addrs.map((a) => ({ attributes: { address: a, quote_token_balance: '100', quote_token_price_usd: '150' } })) } }),
    tokenInfo: async () => ({ ok: true, status: 200, body: { data: { attributes: { developer_address: null, mint_authority: 'no', freeze_authority: 'no' } } } }),
    topHolders: async () => ({ ok: true, status: 200, body: { data: { attributes: { holders: [] } } } }),
    tokenPools: async () => ({ ok: true, status: 200, body: { data: [] } }),
    liquidityEvents: async () => ({ ok: true, status: 200, body: { data: [], meta: { next_cursor: null } } }),
    tradesRange: async (_n, pool, from) => ({ rows: Array.from({ length: 4 }, (_, i) => ({ block_timestamp: new Date(from * 1000 + 5000).toISOString(), block_number: 500 + i, tx_from_address: `B${i}`, kind: 'buy',
      from_token_address: SOL, to_token_address: db.poolGet(pool).mint, from_token_amount: '0.5', to_token_amount: String(4_000_000 - i), volume_in_usd: '75', tx_hash: `${pool}-${i}` })), pages: 1, truncated: false, error: null }),
    walletPnl: async () => ({ ok: true, status: 200, body: { data: { attributes: { total_realized_pnl_usd: '1', total_unrealized_pnl_usd: '0', total_tokens: 3, token_stats: [] } } } }),
  };
  const sol = {
    mintAccount: async () => ({ ok: true, program: 'token', supply: SUPPLY, decimals: 6, mint_authority: null, freeze_authority: null, extensions: [], hostile_extensions: [] }),
    tokenBalances: async (_m, _p, wallets) => ({ ok: true, wallets: wallets.map((w) => ({ w, balance: 0 })) }),
    pumpswapPool: async (pool) => ({ ok: true, index: 1, creator: state.makers.get(pool) ?? `Maker-${pool}`, creator_keypair: true, lp_mint: 'Lp', lp_supply: '1000', coin_creator: null, pool_accounts: [] }),
    lpState: async () => (state.lpHeld ? { ok: true, mint_supply: '1000', holder_balance: '1000', pool_balances: [{ mint: SOL, amount: 100 }] } : { ok: true, mint_supply: '0', holder_balance: '0', pool_balances: [{ mint: SOL, amount: 100 }] }),
    firstFunder: async (w, limit) => {
      state.traced.push(w); state.limits.set(w, limit);
      if (state.slowTraceMs) clock.advance(state.slowTraceMs);
      if (state.failTrace.has(w)) return { ok: false, error: 'timeout' };
      const sigs = state.history.get(w) ?? 20;
      if (sigs >= limit) return { ok: true, w, sigs: limit, long: true, funder: null, first_at: null };
      return { ok: true, w, sigs, long: false, funder: state.payers.get(w) ?? `Payer-of-${w}`, first_at: '2026-12-03T09:00:00.000Z' };
    },
    historyLength: async (w) => { state.sized.push(w); if (state.failSize) return { ok: false, error: 'timeout' }; return { ok: true, w, sigs: w === 'Exchange' ? 1000 : 30, long: w === 'Exchange' }; },
  };
  const logger = createLogger({ cg, sol, db, cfg: structuredClone(cfg), version: { screener: 'test', packet: 8 }, now: clock.now });
  const look = (pool, stage = 't0') => { const r = db.raw.prepare('SELECT status, reason, facts, checks FROM screens WHERE pool = ? AND stage = ?').get(pool, stage); return { status: r.status, reason: r.reason, facts: JSON.parse(r.facts), checks: JSON.parse(r.checks) }; };
  return { db, clock, state, logger, look };
}

test('a second token under the same name is flagged as a copy; the first is not', async () => {
  const { clock, state, logger, look } = world();
  state.pools = [['PoolA', 'MintA', 'Buffett / SOL']];
  await logger.tick();
  assert.deepEqual([look('PoolA').status, look('PoolA').facts.copy.recent], ['passed', 0]);
  clock.advance(10 * 60_000);
  state.pools = [['PoolB', 'MintB', 'buffett / SOL']];
  await logger.tick();
  const b = look('PoolB');
  assert.deepEqual([b.status, b.reason, b.facts.copy.recent], ['flagged', 'copy', 1]);
  assert.ok(Math.abs(b.facts.copy.minutes_since_first - 10) < 0.01);
});

test('wallets are traced once and kept; early buyers paid for by one wallet are flagged as a group', async () => {
  const { clock, state, logger, look } = world();
  for (const w of ['B0', 'B1', 'B2']) state.payers.set(w, 'OneHand');
  state.pools = [['PoolA', 'MintA', 'Alpha / SOL']];
  await logger.tick();
  const a = look('PoolA');
  assert.deepEqual([a.reason, a.facts.links.largest_group, a.facts.links.traced], ['linked-buyers', 3, 4]);
  assert.deepEqual([...state.traced].sort(), ['B0', 'B1', 'B2', 'B3', 'Maker-PoolA']); // the maker is traced last in the pass, after the look
  assert.deepEqual(state.sized, ['OneHand']); // only a payer that paid for two or more is sized

  const tracedBefore = state.traced.length, sizedBefore = state.sized.length;
  clock.advance(120_000);
  state.pools = [['PoolB', 'MintB', 'Beta / SOL']];
  await logger.tick();
  assert.deepEqual([state.traced.length - tracedBefore, state.sized.length - sizedBefore], [1, 0]); // only the new pool's maker: the buyers and their payer were already known
  assert.equal(look('PoolB').reason, 'linked-buyers');
});

test('an exchange paying for several buyers links nobody; an untraced wallet withholds the pass', async () => {
  const { state, logger, look } = world();
  for (const w of ['B0', 'B1', 'B2']) state.payers.set(w, 'Exchange');
  state.pools = [['PoolA', 'MintA', 'Alpha / SOL']];
  await logger.tick();
  assert.deepEqual([look('PoolA').status, look('PoolA').facts.links.linked], ['passed', 0]);

  const w2 = world();
  w2.state.failTrace.add('B2');
  w2.state.pools = [['PoolA', 'MintA', 'Alpha / SOL']];
  await w2.logger.tick();
  assert.deepEqual([w2.look('PoolA').status, w2.look('PoolA').reason], ['unknown', 'unread:linked_buyers']);
});

test('a pool maker paid for by an earlier maker: read at the 30-minute look, judged on what we knew at the first', async () => {
  const { db, clock, state, logger, look } = world();
  state.lpHeld = true; // wallet-made pools whose maker holds the liquidity: flagged, and their buyers are not traced
  state.pools = [['PoolA', 'MintA', 'Alpha / SOL']];
  await logger.tick();
  assert.equal(look('PoolA').reason, 'liquidity-pullable');
  assert.deepEqual([look('PoolA').facts.links.skipped, look('PoolA').facts.links.maker_funder], ['pullable', null]); // nothing slow inside the first look
  assert.deepEqual(state.traced, ['Maker-PoolA']); // the maker is traced after it, at the end of the pass

  // The first maker pulls, then pays for the second pool's maker, as an operator moving its money on would.
  db.pullsPut('PoolA', new Date(clock.now() + 60_000).toISOString(), [{ w: 'Maker-PoolA', event_at: null, usd: 51_000 }]);
  state.payers.set('Maker-PoolB', 'Maker-PoolA');
  clock.advance(10 * 60_000);
  state.pools = [['PoolB', 'MintB', 'Beta / SOL']];
  await logger.tick();
  // A pull recorded AFTER PoolB's first look must not count as known when PoolB launched.
  db.pullsPut('PoolX', new Date(clock.now() + 5 * 60_000).toISOString(), [{ w: 'Maker-PoolA', event_at: null, usd: 20_000 }]);
  state.pools = [];
  clock.advance(31 * 60_000);
  await logger.tick(); // the 30-minute looks of both pools
  assert.deepEqual(state.traced, ['Maker-PoolA', 'Maker-PoolB']); // each once, kept, and read back at the 30-minute look
  assert.equal(state.limits.get('Maker-PoolB'), cfg.funding.longHistory);
  const m = look('PoolB', 't30').facts.links.maker_funder;
  assert.deepEqual([m.read, m.funder, m.made_pools_before, m.pulls_before, m.paid_for_other_makers], [true, 'Maker-PoolA', 1, 1, 0]);
  assert.equal(look('PoolB', 't30').facts.links.skipped, 'pullable'); // the rest is carried over from the first look

  // A third pool, its maker paid for by the same first wallet: that wallet has now paid for another maker before.
  state.payers.set('Maker-PoolC', 'Maker-PoolA');
  state.pools = [['PoolC', 'MintC', 'Gamma / SOL']];
  await logger.tick();
  state.pools = [];
  clock.advance(31 * 60_000);
  await logger.tick();
  assert.equal(look('PoolC', 't30').facts.links.maker_funder.paid_for_other_makers, 1);

  // A maker whose trace fails is recorded as unread. Nothing is guessed.
  const w2 = world();
  w2.state.lpHeld = true;
  w2.state.failTrace.add('Maker-PoolA');
  w2.state.pools = [['PoolA', 'MintA', 'Alpha / SOL']];
  await w2.logger.tick();
  w2.state.pools = [];
  w2.clock.advance(31 * 60_000);
  await w2.logger.tick();
  assert.equal(w2.look('PoolA', 't30').facts.links.maker_funder.read, false);
});

test('an early buyer with a real history is not traced; the same wallet as a pool maker is, with the longer look', async () => {
  const { clock, state, logger, look } = world();
  state.history.set('B0', 400); // a busy trader, not a throwaway
  state.pools = [['PoolA', 'MintA', 'Alpha / SOL']];
  await logger.tick();
  const k = look('PoolA').facts.links;
  assert.deepEqual([k.asked, k.traced, k.throwaway, look('PoolA').status], [4, 4, 3, 'passed']); // read, found too long to be a throwaway, and that is an answer
  assert.equal(state.limits.get('B0'), cfg.funding.buyerHistory);

  // B0 now makes a pool of its own. What we kept about it was "25 or more"; as a maker it gets the longer look.
  clock.advance(120_000);
  state.makers.set('PoolB', 'B0');
  state.pools = [['PoolB', 'MintB', 'Beta / SOL']];
  await logger.tick();
  state.pools = [];
  clock.advance(31 * 60_000);
  await logger.tick();
  assert.equal(state.limits.get('B0'), cfg.funding.longHistory);
  const m = look('PoolB', 't30').facts.links.maker_funder;
  assert.deepEqual([m.funder, m.maker_transactions], ['Payer-of-B0', 400]);
});

test('the pool\'s maker paying for an early buyer is a link, though the maker itself is never traced at the first look', async () => {
  const p = packet({ first: crowd() });
  paidBy(p, 'Wallet02', 'MakerWallet');
  const { facts, result } = run(p);
  assert.deepEqual([result.reason, facts.links.linked, facts.links.creator_linked], ['linked-creator', 2, true]);

  // A second creator address from the pool's own record counts as the creator too.
  const q = packet({ first: crowd() });
  q.funding.wallets.push({ w: 'CoinCreator', sigs: 30, long: true, funder: null, roles: ['creator'] });
  paidBy(q, 'Wallet02', 'CoinCreator');
  assert.equal(run(q).result.reason, 'linked-creator');

  // In the logger: the maker pays for one early buyer.
  const { state, logger, look } = world();
  state.payers.set('B1', 'Maker-PoolA');
  state.pools = [['PoolA', 'MintA', 'Alpha / SOL']];
  await logger.tick();
  assert.deepEqual([look('PoolA').reason, look('PoolA').facts.links.paid_each_other], ['linked-creator', 1]);
  assert.deepEqual(state.sized, []); // a payer who is one of them is not sized: no service to rule out
});

test('when every wallet asked has a real history, nobody\'s payer is known: not a pass, and not a flag', async () => {
  const p = packet({ first: crowd() });
  for (const x of p.funding.wallets) Object.assign(x, { sigs: 25, long: true, funder: null });
  const { facts, result } = run(p);
  assert.deepEqual([facts.links.traced, facts.links.throwaway, result.checks.linked_buyers.state], [7, 0, 'na']);
  assert.equal(result.checks.linked_buyers.note, 'Their payers cannot be traced: every wallet asked has 25 or more transactions.');

  const { state, logger, look } = world();
  for (const w of ['B0', 'B1', 'B2', 'B3']) state.history.set(w, 5000);
  state.pools = [['PoolA', 'MintA', 'Alpha / SOL']];
  await logger.tick();
  assert.deepEqual([look('PoolA').facts.links.throwaway, look('PoolA').status], [0, 'passed']);
});

test('a payer we could not size, and tracing that runs out of time, both leave the check unread', async () => {
  const a = world();
  for (const w of ['B0', 'B1', 'B2']) a.state.payers.set(w, 'Unsizable');
  a.state.failSize = true;
  a.state.pools = [['PoolA', 'MintA', 'Alpha / SOL']];
  await a.logger.tick();
  assert.deepEqual([a.look('PoolA').status, a.look('PoolA').reason, a.look('PoolA').facts.links.undecided_groups], ['unknown', 'unread:linked_buyers', 1]);

  const b = world();
  b.state.slowTraceMs = 5000; // each trace takes five seconds: the allowance for one look is fourteen
  b.state.pools = [['PoolA', 'MintA', 'Alpha / SOL']];
  await b.logger.tick();
  const k = b.look('PoolA').facts.links;
  assert.deepEqual([k.asked, k.traced, b.look('PoolA').reason], [4, 3, 'unread:linked_buyers']);

  // The 30-minute look finishes the wallet that was left over, and the sizing of a payer nobody could size before.
  b.state.slowTraceMs = 0;
  b.state.pools = [];
  b.clock.advance(31 * 60_000);
  await b.logger.tick();
  const k30 = b.look('PoolA', 't30');
  assert.deepEqual([k30.facts.links.asked, k30.facts.links.traced, k30.checks.linked_buyers.state], [4, 4, 'pass']);

  a.state.failSize = false;
  a.state.pools = [];
  a.clock.advance(31 * 60_000);
  await a.logger.tick();
  // 'Unsizable' turns out to be an ordinary wallet that paid for three of the buyers: a group, found half an hour late.
  assert.deepEqual([a.look('PoolA', 't30').reason, a.look('PoolA', 't30').facts.links.largest_group], ['linked-buyers', 3]);

  // A wallet that still cannot be traced at the 30-minute look stays unread.
  const c = world();
  c.state.failTrace.add('B2');
  c.state.pools = [['PoolA', 'MintA', 'Alpha / SOL']];
  await c.logger.tick();
  c.state.pools = [];
  c.clock.advance(31 * 60_000);
  await c.logger.tick();
  assert.deepEqual([c.look('PoolA', 't30').facts.links.traced, c.look('PoolA', 't30').checks.linked_buyers.state], [3, 'unread']);
});

test('a late trace counts a wallet\'s history as it stood at the first look, and reads version-1 transactions', async () => {
  const calls = [];
  const rpc = (answers) => async (_url, req) => {
    const { method, params } = JSON.parse(req.body);
    calls.push([method, params[1]?.limit ?? params[1]?.maxSupportedTransactionVersion]);
    const a = typeof answers[method] === 'function' ? answers[method](params) : answers[method];
    return { status: 200, json: async () => a };
  };
  const T0 = 1796270000;
  // 40 transactions: 30 of them after the first look, 10 before it.
  const sigs = (n, after) => Array.from({ length: n }, (_, i) => ({ signature: `sig${i}`, blockTime: i < after ? T0 + 600 - i : T0 - 100 - i }));
  const tx = (payer) => ({ result: { transaction: { message: { accountKeys: [{ pubkey: payer }] } } } });

  const late = await createSolana({ rpcUrl: 'http://x', fetchImpl: rpc({ getSignaturesForAddress: { result: sigs(40, 30) }, getTransaction: tx('Payer') }) })
    .firstFunder('Wallet', 25, { asOf: T0, fetch: 100 });
  assert.deepEqual([late.ok, late.sigs, late.long, late.funder], [true, 10, false, 'Payer']); // ten by the first look: a throwaway then
  assert.deepEqual(calls[0], ['getSignaturesForAddress', 100]);

  // Without the cut-off the same wallet reads as having a history. That is the first look's rule, unchanged.
  const plain = await createSolana({ rpcUrl: 'http://x', fetchImpl: rpc({ getSignaturesForAddress: { result: sigs(25, 0) } }) }).firstFunder('Wallet', 25);
  assert.deepEqual([plain.long, plain.sigs], [true, 25]);
  // 30 before the first look: a real history then, however late we ask.
  const busy = await createSolana({ rpcUrl: 'http://x', fetchImpl: rpc({ getSignaturesForAddress: { result: sigs(60, 30) } }) }).firstFunder('Wallet', 25, { asOf: T0, fetch: 100 });
  assert.deepEqual([busy.ok, busy.long, busy.sigs], [true, true, 30]);
  // The list came back full with fewer than 25 from before the first look: its start is out of reach. Unread.
  const full = await createSolana({ rpcUrl: 'http://x', fetchImpl: rpc({ getSignaturesForAddress: { result: sigs(100, 90) } }) }).firstFunder('Wallet', 25, { asOf: T0, fetch: 100 });
  assert.deepEqual([full.ok, full.error], [false, 'history too long for a late trace']);

  // A first transaction in a newer format: the node refuses and names the version it wants, and that is asked for once.
  calls.length = 0;
  const refuse = (version) => ({ error: { code: -32015, message: `Transaction version (${version}) is not supported by the requesting client. Please try the request again with the following configuration parameter: "maxSupportedTransactionVersion": ${version}` } });
  const newer = await createSolana({ rpcUrl: 'http://x', fetchImpl: rpc({ getSignaturesForAddress: { result: sigs(3, 0) },
    getTransaction: (params) => (params[1].maxSupportedTransactionVersion >= 2 ? tx('Payer') : refuse(2)) }) }).firstFunder('Wallet', 25);
  assert.deepEqual([newer.ok, newer.funder], [true, 'Payer']);
  assert.deepEqual(calls.map((c) => c[1]), [25, 1, 2]); // version 1 is asked for first
  const never = await createSolana({ rpcUrl: 'http://x', fetchImpl: rpc({ getSignaturesForAddress: { result: sigs(3, 0) }, getTransaction: () => refuse(2) }) }).firstFunder('Wallet', 25);
  assert.equal(never.ok, false);
});

test('pool makers are traced a few at a time, last in the pass, and a maker that will not read is left alone after three tries', async () => {
  const { db, clock, state, logger } = world();
  state.lpHeld = true;
  state.pools = [['P1', 'M1', 'One / SOL'], ['P2', 'M2', 'Two / SOL'], ['P3', 'M3', 'Three / SOL']];
  const s1 = await logger.tick();
  assert.deepEqual([s1.makers_traced, state.traced.length], [2, 2]); // two a pass
  state.pools = [];
  clock.advance(120_000);
  assert.equal((await logger.tick()).makers_traced, 1);
  clock.advance(120_000);
  assert.equal((await logger.tick()).makers_traced, 0); // all three kept; nothing is read twice
  assert.equal(db.raw.prepare('SELECT COUNT(*) n FROM funders').get().n, 3);

  const w2 = world();
  w2.state.lpHeld = true;
  w2.state.failTrace.add('Maker-P1');
  w2.state.pools = [['P1', 'M1', 'One / SOL']];
  for (let i = 0; i < 5; i++) { await w2.logger.tick(); w2.state.pools = []; w2.clock.advance(120_000); }
  assert.equal(w2.state.traced.filter((w) => w === 'Maker-P1').length, 3);
});

test('one of the traced wallets paying for others makes a group of them all', () => {
  // The biggest early buyer paid for two more: three wallets, one hand.
  const three = packet({ first: crowd() });
  paidBy(paidBy(three, 'Wallet02', 'Wallet01'), 'Wallet03', 'Wallet01');
  const a = run(three);
  assert.deepEqual([a.result.reason, a.facts.links.linked, a.facts.links.largest_group], ['linked-buyers', 3, 3]);

  // It paid for one more: two wallets, linked and recorded, short of a group.
  const two = paidBy(packet({ first: crowd() }), 'Wallet02', 'Wallet01');
  const b = run(two);
  assert.deepEqual([b.result.checks.linked_buyers.state, b.facts.links.linked, b.facts.links.largest_group], ['pass', 2, 2]);
});

test('the name record knows when we were not watching', () => {
  const db = openDb(':memory:');
  const tick = (at) => db.tickPut({ at, pages: 2, seen: 40, fresh: 0, admitted: 0, snapshots: 0, errors: 0, capped: false, note: null });
  for (let m = 0; m <= 120; m += 2) if (m < 40 || m > 70) tick(new Date(Date.parse('2026-12-03T08:00:00Z') + m * 60_000).toISOString()); // a half-hour hole
  const r = db.sameName('X / SOL', 'M', '2026-12-03T10:00:00Z', '2026-12-03T08:00:00Z', '2026-12-03T10:00:00Z');
  assert.ok(Math.abs(r.longest_gap_min - 34) < 0.01);
  const late = db.sameName('X / SOL', 'M', '2026-12-03T10:00:00Z', '2026-12-03T07:00:00Z', '2026-12-03T10:00:00Z'); // the window starts an hour before our first pass
  assert.ok(Math.abs(late.longest_gap_min - 60) < 0.01);
  assert.equal(openDb(':memory:').sameName('X / SOL', 'M', '2026-12-03T10:00:00Z', '2026-12-03T08:00:00Z', '2026-12-03T10:00:00Z').longest_gap_min, null);

  // The collector stopped at 08:30 and came back at 18:00. A look in its first pass back sees the hole,
  // though that pass itself is not on record yet.
  const stopped = openDb(':memory:');
  const put = (d, at, pages = 2, note = null) => d.tickPut({ at, pages, seen: 40, fresh: 0, admitted: 0, snapshots: 0, errors: 0, capped: false, note });
  for (let m = 0; m <= 30; m += 2) put(stopped, new Date(Date.parse('2026-12-03T08:00:00Z') + m * 60_000).toISOString());
  const back = stopped.sameName('X / SOL', 'M', '2026-12-03T17:30:00Z', '2026-12-03T08:00:00Z', '2026-12-03T17:59:30Z');
  assert.ok(back.longest_gap_min > 560);

  // A pass that ran out of pages is counted, so that a clean answer for that day is not taken as read.
  const full = openDb(':memory:');
  for (let m = 0; m <= 120; m += 2) full.tickPut({ at: new Date(Date.parse('2026-12-03T08:00:00Z') + m * 60_000).toISOString(), pages: m === 60 ? 15 : 2, seen: 40, fresh: 0, admitted: 0, snapshots: 0, errors: 0, capped: m === 60, note: null });
  const f = full.sameName('X / SOL', 'M', '2026-12-03T10:00:00Z', '2026-12-03T08:00:00Z', '2026-12-03T10:00:00Z');
  assert.equal(f.capped_in_window, 1);
  assert.equal(full.sameName('X / SOL', 'M', '2026-12-03T12:00:00Z', '2026-12-03T09:30:00Z', '2026-12-03T12:00:00Z').capped_in_window, 0); // outside the window: not counted
  assert.equal(r.capped_in_window, 0);

  // Passes that never read the list of new pools are not watching: a failed read, or the budget stop.
  const blind = openDb(':memory:');
  for (let m = 0; m <= 120; m += 2) {
    const at = new Date(Date.parse('2026-12-03T08:00:00Z') + m * 60_000).toISOString();
    if (m >= 40 && m <= 70) put(blind, at, m < 56 ? 0 : 1, m < 56 ? null : 'megafilter network'); else put(blind, at);
  }
  assert.ok(Math.abs(blind.sameName('X / SOL', 'M', '2026-12-03T10:00:00Z', '2026-12-03T08:00:00Z', '2026-12-03T10:00:00Z').longest_gap_min - 34) < 0.01);
});

test('a late trace does not take a kept "long history" on trust, and does not finish a list the first look never built', async () => {
  // B0 and B1 share a payer. B2 shares it too, but could not be traced at the first look.
  const a = world();
  for (const w of ['B0', 'B1', 'B2']) a.state.payers.set(w, 'OneHand');
  a.state.failTrace.add('B2');
  a.state.pools = [['PoolA', 'MintA', 'Alpha / SOL']];
  await a.logger.tick();
  assert.deepEqual([a.look('PoolA').reason, a.look('PoolA').facts.links.traced], ['unread:linked_buyers', 3]);
  // Before the 30-minute look, a look at some other launch finds B2 busy and keeps that. It was not busy at our first look.
  a.db.funderPut({ w: 'B2', funder: null, first_at: null, sigs: 25, long: true }, new Date(a.clock.now() + 600_000).toISOString());
  a.state.failTrace.clear();
  a.state.pools = [];
  a.clock.advance(31 * 60_000);
  await a.logger.tick();
  // B2 is read again as it stood at the first look, and the group of three is found.
  assert.deepEqual([a.look('PoolA', 't30').reason, a.look('PoolA', 't30').facts.links.largest_group], ['linked-buyers', 3]);
  assert.equal(a.db.funderGet('B2').long, true); // what was kept about B2 is left as it was

  // The same wallet, and this time the read at the 30-minute look fails: unread, never "busy, so nobody's business".
  const b = world();
  for (const w of ['B0', 'B1', 'B2']) b.state.payers.set(w, 'OneHand');
  b.state.failTrace.add('B2');
  b.state.pools = [['PoolA', 'MintA', 'Alpha / SOL']];
  await b.logger.tick();
  b.db.funderPut({ w: 'B2', funder: null, first_at: null, sigs: 25, long: true }, new Date(b.clock.now() + 600_000).toISOString());
  b.state.pools = [];
  b.clock.advance(31 * 60_000);
  await b.logger.tick();
  assert.deepEqual([b.look('PoolA', 't30').checks.linked_buyers.state, b.look('PoolA', 't30').facts.links.traced], ['unread', 3]);
});

test('a node that refuses the newer transaction version outright is asked the old way once', async () => {
  const asked = [];
  const fetchImpl = async (_url, req) => {
    const { method, params } = JSON.parse(req.body);
    if (method === 'getSignaturesForAddress') return { status: 200, json: async () => ({ result: [{ signature: 'sig0', blockTime: 1796270000 }] }) };
    asked.push(params[1].maxSupportedTransactionVersion);
    return { status: 200, json: async () => (params[1].maxSupportedTransactionVersion === 0
      ? { result: { transaction: { message: { accountKeys: [{ pubkey: 'Payer' }] } } } } : { error: { code: -32602, message: 'Invalid params: invalid value for maxSupportedTransactionVersion' } }) };
  };
  const r = await createSolana({ rpcUrl: 'http://x', fetchImpl }).firstFunder('Wallet', 25);
  assert.deepEqual([r.ok, r.funder, asked], [true, 'Payer', [1, 0]]);
});
