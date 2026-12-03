import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deriveFacts } from '../src/features.mjs';
import { screen } from '../src/screener.mjs';
import { compactProfile, createLogger } from '../src/logger.mjs';
import { createSolana, onCurve } from '../src/solana.mjs';
import { tokenAccountAddress } from '../src/ata.mjs';
import { openDb } from '../src/db.mjs';
import { cfg, packet, buy, crowd, SOL, SUPPLY, POOL, memoryDbClock } from './helpers.mjs';

const fp = (p) => deriveFacts(p, cfg).fingerprint;
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);
const profile = (w, tokens, realized, quote = null) => ({ w, at: '2026-12-03T10:02:00Z', realized_usd: realized, unrealized_usd: 0, tokens, quote_realized_usd: quote, top: [] });

test('a packet without the wider reads has an empty fingerprint and the same result', () => {
  const p = packet({ first: crowd() });
  const f = fp(p);
  assert.equal(f.history, null);
  assert.equal(f.repeat, null);
  assert.equal(f.holders, null);
  assert.equal(f.same_block, null); // the rows carry no block number
  assert.equal(screen(deriveFacts(p, cfg), cfg, 'test').status, 'passed');
});

test('the fingerprint never changes the result of a look', () => {
  const first = crowd();
  const plain = screen(deriveFacts(packet({ first }), cfg), cfg, 'test');
  const p = packet({ first });
  p.buyer_profiles = { wallets: first.slice(0, 8).map((b) => profile(b.w, 9000, 2_000_000)) };
  p.repeat_buyers = { pools: 50, since: '2026-12-03T00:00:00Z', checked: 12, wallets: first.map((b) => ({ w: b.w, n: 40 })) };
  assert.deepEqual(screen(deriveFacts(p, cfg), cfg, 'test'), plain);
});

test('wallet history: veterans and big winners are counted, with the share of buying they did', () => {
  const first = crowd(); // twelve wallets, 5M each
  const p = packet({ first });
  p.buyer_profiles = { wallets: [
    profile('Wallet01', 4400, 870_000, 438_000), // SOL profit is taken out: 432k left
    profile('Wallet02', 600, 20_000),
    profile('Wallet03', 12, 150_000, 149_000), // nearly all of it booked on SOL: 1k left
    { w: 'Wallet04', at: 'x', error: 404 },
    profile('NotABuyer', 9999, 9_999_999),
  ] };
  const h = fp(p).history;
  assert.equal(h.asked, 4); // the wallet that did not buy is ignored
  assert.equal(h.read, 3);
  assert.equal(h.veterans, 2);
  near(h.veterans_bought, 2 / 12);
  assert.equal(h.big_winners, 1);
  assert.equal(h.wallets[0].realized_usd, 432_000);
  assert.equal(h.wallets[1].realized_usd, null); // no SOL row was read, so the profit cannot be cleaned
  assert.equal(h.wallets[1].realized_with_sol_usd, 20_000);
  assert.equal(h.profit_known, 2);
  assert.equal(h.wallets[2].realized_usd, 1_000);
  assert.equal(h.wallets[3].read, false);
  assert.equal(h.wallets[3].tokens_traded, null);
  near(h.wallets[0].holds_share, 5_000_000 / SUPPLY);
});

test('repeat buyers: wallets seen in earlier launches, and how much of the buying was theirs', () => {
  const p = packet({ first: crowd() });
  p.repeat_buyers = { pools: 30, since: '2026-12-03T00:00:00Z', checked: 12, wallets: [{ w: 'Wallet01', n: 7 }, { w: 'Wallet02', n: 1 }, { w: 'Stranger', n: 99 }] };
  const r = fp(p).repeat;
  assert.equal(r.seen_before, 2);
  assert.equal(r.seen_5_or_more, 1);
  near(r.bought_by_seen_before, 2 / 12);
  assert.equal(r.top[0].w, 'Wallet01');
  assert.equal(r.pools_in_record, 30);
});

test('same-block buying is read only when every buy carries its block', () => {
  const first = crowd().map((b, i) => ({ ...b, b: i < 5 ? 1000 : 1001 + i }));
  const s = fp(packet({ first })).same_block;
  assert.equal(s.first_block_buyers, 5);
  assert.equal(s.largest_group, 5);
  near(s.first_block_bought, 5 / 12);
  const partial = crowd().map((b, i) => ({ ...b, b: i === 0 ? null : 1000 }));
  assert.equal(fp(packet({ first: partial })).same_block, null);
});

test('holders: program-held and wallet-held shares, the biggest single wallet, and unread kinds', () => {
  const first = crowd();
  const p = packet({ first });
  p.top_holders = { holders: [
    { rank: 1, address: 'Vault', amount: String(0.6 * SUPPLY), label: null },
    { rank: 2, address: 'Whale', amount: String(0.2 * SUPPLY), label: null },
    { rank: 3, address: 'Wallet01', amount: '5000000', label: null },
    { rank: 4, address: 'Locker', amount: String(0.05 * SUPPLY), label: null },
    { rank: 5, address: 'Mystery', amount: String(0.01 * SUPPLY), label: null },
    { rank: 6, address: POOL, amount: String(0.02 * SUPPLY), label: null },
  ] };
  p.holder_kinds = { ok: true, accounts: [
    { a: 'Vault', keypair: false, exists: false, owner: null },
    { a: 'Whale', keypair: true, exists: true, owner: '11111111111111111111111111111111' },
    { a: 'Wallet01', keypair: true, exists: false, owner: null },
    { a: 'Locker', keypair: true, exists: true, owner: 'SomeLockerProgram' },
    { a: 'Mystery', keypair: null, exists: true, owner: null },
  ] };
  const h = fp(p).holders;
  assert.equal(h.listed, 6);
  assert.equal(h.program_held.n, 3);
  near(h.program_held.share, 0.67);
  assert.equal(h.wallet_held.n, 2);
  near(h.wallet_held.share, 0.205);
  assert.equal(h.unread, 1);
  near(h.biggest_wallet_share, 0.2);
  assert.equal(h.early_buyers_among_them, 1);
  assert.equal(h.top[3].owner, 'SomeLockerProgram');
});

test('holders listed but kinds unread: no holder picture at all', () => {
  const p = packet({ first: crowd() });
  p.top_holders = { holders: [{ rank: 1, address: 'Vault', amount: '1' }] };
  p.holder_kinds = { ok: false, error: 'timeout' };
  assert.equal(fp(p).holders, null);
});

test('a wallet history is cut down, and profit booked on SOL is kept apart', () => {
  const body = { data: { attributes: { total_realized_pnl_usd: '870371.5', total_unrealized_pnl_usd: '-304.5', total_tokens: 4407, token_stats: [
    { address: SOL, symbol: 'SOL', realized_pnl_usd: '438641.7', total_buy_count: 69257, total_sell_count: 70351 },
    { address: 'TokenX', symbol: 'X', realized_pnl_usd: '1200', total_buy_count: 3, total_sell_count: 2, total_buy_usd: '50', total_sell_usd: '1250' },
  ] } } };
  const c = compactProfile('W', 'now', body, cfg.knownQuotes);
  assert.equal(c.tokens, 4407);
  assert.equal(c.quote_realized_usd, 438641.7);
  assert.equal(c.top.length, 2);
  assert.equal(compactProfile('W', 'now', { data: null }, cfg.knownQuotes), null);
  assert.equal(compactProfile('W', 'now', { data: { attributes: { token_stats: 'nope' } } }, cfg.knownQuotes).tokens, null);
});

test('address kinds: a made-up string is not an address, and a short answer is a failed read', async () => {
  assert.equal(onCurve('Wallet01'), null);
  assert.equal(onCurve('So11111111111111111111111111111111111111112'), true);
  // An associated token account is derived to sit off the curve: nobody holds a key for it.
  assert.equal(onCurve(tokenAccountAddress('So11111111111111111111111111111111111111112', 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v')), false);
  const answer = (value) => async () => ({ status: 200, json: async () => ({ result: { value } }) });
  const good = createSolana({ rpcUrl: 'http://x', fetchImpl: answer([{ owner: 'Prog', executable: false, space: 10 }, null]) });
  const r = await good.accountKinds(['A', 'B']);
  assert.equal(r.ok, true);
  assert.deepEqual([r.accounts[0].owner, r.accounts[0].exists, r.accounts[1].exists], ['Prog', true, false]);
  const short = createSolana({ rpcUrl: 'http://x', fetchImpl: answer([null]) });
  assert.equal((await short.accountKinds(['A', 'B'])).ok, false);
  const odd = await createSolana({ rpcUrl: 'http://x', fetchImpl: answer([{ executable: false }, 'junk']) }).accountKinds(['A', 'B']);
  assert.deepEqual(odd.accounts.map((a) => a.exists), [null, null]); // rows without an owner are unread, never "exists"
});

test('odd inputs are unread, and never cost the checks', () => {
  const first = crowd().map((b, i) => ({ ...b, b: i < 5 ? '1000' : 'not-a-block' }));
  const p = packet({ first });
  const facts = deriveFacts(p, cfg);
  assert.equal(facts.fingerprint.same_block, null); // some buys had no readable block
  assert.equal(screen(facts, cfg, 'test').status, 'passed');
  const strings = crowd().map((b, i) => ({ ...b, b: i < 5 ? '1000' : String(1001 + i) }));
  assert.equal(fp(packet({ first: strings })).same_block.first_block_buyers, 5); // numbers that arrive as text still count

  const q = packet({ first: crowd() });
  q.top_holders = { holders: [{ address: 'A', amount: '10' }, { address: 'B', amount: '10' }, { address: 'C', amount: '10' }, null] };
  q.holder_kinds = { ok: true, accounts: [
    { a: 'A', keypair: true, exists: true, owner: null }, // an account with no owner: malformed
    { a: 'B', keypair: false, exists: null, owner: null }, // the row itself was unreadable
    { a: 'C', keypair: true, exists: true, owner: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA' }, // a token account, not an owner
  ] };
  const h = fp(q).holders;
  assert.equal(h.unread, 3);
  assert.equal(h.program_held.n + h.wallet_held.n, 0);

  const broken = packet({ first: crowd() });
  broken.buyer_profiles = { wallets: [null, 7, { w: 'Wallet01' }] };
  broken.repeat_buyers = { wallets: [null, { w: 'Wallet01' }] };
  assert.equal(screen(deriveFacts(broken, cfg), cfg, 'test').status, 'passed');
});

// --- the logger: profiles are cached and capped, and the repeat-buyer record builds up pool by pool
const T = Date.parse('2026-12-03T10:05:00Z');
const ago = (s) => new Date(T - s * 1000).toISOString();
function world(over = {}) {
  const db = openDb(':memory:');
  const clock = memoryDbClock(T);
  const local = structuredClone(cfg);
  Object.assign(local.fingerprint, over);
  const state = { pools: [], pnlCalls: [], holders: [] };
  const trade = (w, mint, i) => ({ block_timestamp: ago(170), block_number: 500 + (i < 3 ? 0 : i), tx_from_address: w, kind: 'buy', from_token_address: SOL,
    to_token_address: mint, from_token_amount: String(0.3 + i * 0.1), to_token_amount: String(4_000_000 - i * 1000), volume_in_usd: '50', tx_hash: `${w}-${mint}` });
  const cg = {
    calls: () => 0,
    megafilter: async (p) => ({ ok: true, status: 200, body: { data: p.page === 1 ? state.pools.map(([pool, mint, age = 200]) => ({
      attributes: { address: pool, name: `${mint} / SOL`, pool_created_at: new Date(clock.now() - age * 1000).toISOString(), reserve_in_usd: '40000' },
      relationships: { base_token: { data: { id: `solana_${mint}` } }, quote_token: { data: { id: `solana_${SOL}` } }, dex: { data: { id: 'pumpswap' } } } })) : [] } }),
    poolsMulti: async (_n, addrs) => ({ ok: true, status: 200, body: { data: addrs.map((a) => ({ attributes: { address: a, quote_token_balance: '100', quote_token_price_usd: '150' } })) } }),
    tokenInfo: async () => ({ ok: true, status: 200, body: { data: { attributes: { developer_address: null, mint_authority: 'no', freeze_authority: 'no' } } } }),
    topHolders: async () => ({ ok: true, status: 200, body: { data: { attributes: { holders: state.holders } } } }),
    tokenPools: async () => ({ ok: true, status: 200, body: { data: [] } }),
    liquidityEvents: async () => ({ ok: true, status: 200, body: { data: [] } }),
    tradesRange: async (_n, pool) => ({ rows: Array.from({ length: 6 }, (_, i) => trade(`W${i}`, db.poolGet(pool).mint, i)), pages: 1, truncated: false, error: null }),
    walletPnl: async (w) => {
      state.pnlCalls.push(w);
      db.logCall({ at: new Date(clock.now()).toISOString(), vendor: 'coingecko', endpoint: 'wallet_pnl', status: state.pnlStatus ?? 200 });
      if (state.pnlStatus) return { ok: false, status: state.pnlStatus, body: null };
      return { ok: true, status: 200, body: { data: { attributes: { total_realized_pnl_usd: '5', total_unrealized_pnl_usd: '0', total_tokens: 700, token_stats: [] } } } };
    },
  };
  const sol = {
    mintAccount: async () => ({ ok: true, program: 'token', supply: SUPPLY, decimals: 6, mint_authority: null, freeze_authority: null, extensions: [], hostile_extensions: [] }),
    firstFunder: async (w) => ({ ok: true, w, sigs: 12, long: false, funder: `Payer-of-${w}`, first_at: '2026-11-01T00:00:00.000Z' }),
    historyLength: async (w) => ({ ok: true, w, sigs: 12, long: false }),
    tokenBalances: async (_m, _p, wallets) => ({ ok: true, wallets: wallets.map((w) => ({ w, balance: 1 })) }),
    pumpswapPool: async () => ({ ok: true, index: 1, creator: 'Maker', creator_keypair: true, lp_mint: 'Lp', lp_supply: '1000', coin_creator: null }),
    lpState: async () => ({ ok: true, mint_supply: '0', holder_balance: '0', pool_balances: [{ mint: SOL, amount: 100 }] }),
    accountKinds: async (addrs) => ({ ok: true, accounts: addrs.map((a) => ({ a, keypair: false, exists: false, owner: null })) }),
  };
  const logger = createLogger({ cg, sol, db, cfg: local, version: { screener: 'test', packet: 4 }, now: clock.now });
  return { db, clock, state, logger };
}
const factsOf = (db, pool, stage = 't0') => JSON.parse(db.raw.prepare('SELECT facts FROM screens WHERE pool = ? AND stage = ?').get(pool, stage).facts);

test('the second launch sees the wallets from the first, and their history is not read twice', async () => {
  const { db, clock, state, logger } = world({ profileTop: 4 });
  state.pools = [['PoolA', 'MintA']];
  await logger.tick();
  assert.equal(state.pnlCalls.length, 4);
  const a = factsOf(db, 'PoolA').fingerprint;
  assert.equal(a.repeat.seen_before, 0);
  assert.equal(a.repeat.pools_in_record, 0);
  assert.equal(a.history.veterans, 4);
  assert.equal(a.same_block.first_block_buyers, 3);

  clock.advance(120_000);
  state.pools = [['PoolB', 'MintB']];
  await logger.tick();
  assert.equal(state.pnlCalls.length, 4); // all four came from the store
  const b = factsOf(db, 'PoolB').fingerprint;
  assert.equal(b.repeat.seen_before, 6);
  assert.equal(b.repeat.pools_in_record, 1);
  assert.equal(b.history.read, 4);
  assert.equal(db.raw.prepare('SELECT COUNT(*) n FROM first_buyers').get().n, 12);

  clock.advance(25 * 3_600_000); // a day later the stored history is too old and is read again
  state.pools = [['PoolC', 'MintC']];
  await logger.tick();
  assert.equal(state.pnlCalls.length, 8);
});

test('past the daily cap, wallet histories are marked unread and nothing is called', async () => {
  const { db, state, logger } = world({ profileTop: 4, profilesPerDay: 2 });
  state.pools = [['PoolA', 'MintA']];
  await logger.tick();
  assert.equal(state.pnlCalls.length, 2);
  const h = factsOf(db, 'PoolA').fingerprint.history;
  assert.equal(h.read, 2);
  assert.equal(h.capped, true);
});

test('the later look reuses who the early buyers were, and reads holder kinds again', async () => {
  const { db, clock, state, logger } = world({ profileTop: 3 });
  state.pools = [['PoolA', 'MintA']];
  await logger.tick();
  state.pools = [];
  state.holders = [{ rank: 1, address: 'Vault', amount: String(0.7 * SUPPLY) }, { rank: 2, address: 'W0', amount: '4000000' }];
  clock.advance(31 * 60_000);
  await logger.tick();
  assert.equal(state.pnlCalls.length, 3); // nothing new was read about the wallets
  const f = factsOf(db, 'PoolA', 't30').fingerprint;
  assert.equal(f.history.read, 3);
  assert.equal(f.holders.listed, 2);
  assert.equal(f.holders.early_buyers_among_them, 1);
  const stored = db.snapshotGet('PoolA', 't30').packet;
  assert.deepEqual(stored.buyer_profiles.wallets, []); // kept once, with the first look
  assert.equal(stored.buyer_profiles.reused_from, 't0');
});

test('two launches in one pass, newest first: the older one never counts the newer one as seen before', async () => {
  const { db, state, logger } = world({ profileTop: 2 });
  state.pools = [['PoolNew', 'MintN', 120], ['PoolOld', 'MintO', 300]]; // the list comes newest first
  await logger.tick();
  const older = factsOf(db, 'PoolOld').fingerprint.repeat;
  assert.equal(older.seen_before, 0);
  assert.equal(older.pools_in_record, 0);
  // Looked at first, so the older pool was not in the record yet. That is an undercount, never a leak.
  assert.equal(factsOf(db, 'PoolNew').fingerprint.repeat.seen_before, 0);
});

test('a definite "nothing here" for a wallet is remembered; a network failure is not', async () => {
  const { clock, state, logger } = world({ profileTop: 2 });
  state.pnlStatus = 404;
  state.pools = [['PoolA', 'MintA']];
  await logger.tick();
  assert.equal(state.pnlCalls.length, 2);
  clock.advance(120_000);
  state.pools = [['PoolB', 'MintB']];
  await logger.tick();
  assert.equal(state.pnlCalls.length, 2); // remembered

  const w2 = world({ profileTop: 2 });
  w2.state.pnlStatus = 500;
  w2.state.pools = [['PoolA', 'MintA']];
  await w2.logger.tick();
  w2.clock.advance(120_000);
  w2.state.pools = [['PoolB', 'MintB']];
  await w2.logger.tick();
  assert.equal(w2.state.pnlCalls.length, 4); // asked again
});
