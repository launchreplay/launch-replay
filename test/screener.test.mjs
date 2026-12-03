import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deriveFacts } from '../src/features.mjs';
import { screen, reasonText } from '../src/screener.mjs';
import { cfg, packet, buy, sell, crowd, holding, SUPPLY } from './helpers.mjs';

const run = (p) => { const facts = deriveFacts(p, cfg); return { facts, result: screen(facts, cfg, 'test') }; };
const nine = () => Array.from({ length: 9 }, (_, i) => buy(i + 1, (0.41 * SUPPLY) / 9, 1 + i * 0.3, 5 + i * 5));

test('an ordinary launch passes all nine checks', () => {
  const { facts, result } = run(packet({ first: crowd() }));
  assert.equal(result.status, 'passed');
  assert.equal(facts.early_buyers, 12);
  assert.ok(Math.abs(facts.held_onchain - 0.06) < 1e-9);
  assert.equal(facts.checked_bought_share, 1);
  assert.equal(facts.real_money_usd, 15000);
  assert.equal(reasonText(result), 'Passed all nine checks');
});

test('nine wallets holding 41% is flagged, with the number in the reason', () => {
  const { result } = run(packet({ first: nine() }));
  assert.equal(result.status, 'flagged');
  assert.equal(result.reason, 'early-buyers');
  assert.equal(reasonText(result), 'Early buyers hold 41.0% of the supply');
});

test('early buyers whose wallets are now empty are not counted as holding', () => {
  const first = nine();
  const { facts, result } = run(packet({ first, sold: first.map((b) => b.w) }));
  assert.ok(Math.abs(facts.first_minute_bought_share - 0.41) < 1e-9);
  assert.equal(facts.held_onchain, 0);
  assert.equal(facts.early_buyers_still_holding, 0);
  assert.equal(result.checks.early_buyers.state, 'pass');
});

test('the share comes from real balances, so churned volume cannot push it past the supply', () => {
  // The same tokens are bought and sold many times in the first minute: gross buying is 3x the supply.
  const first = [];
  for (let i = 0; i < 30; i++) { first.push(buy(i + 1, 0.1 * SUPPLY, 2 + i * 0.01, 5 + i)); first.push(sell(i + 1, 0.1 * SUPPLY, 2, 6 + i)); }
  const p = packet({ first });
  p.cohort_balances.wallets = holding(first).map((w, i) => ({ w: w.w, balance: i < 3 ? 0.02 * SUPPLY : 0 }));
  const { facts, result } = run(p);
  assert.ok(facts.first_minute_bought_share > 2.9);
  assert.ok(Math.abs(facts.held_onchain - 0.06) < 1e-9);
  assert.equal(result.checks.early_buyers.state, 'pass');
});

test('balances unread: no call on early buyers', () => {
  const p = packet({ first: crowd() });
  p.cohort_balances = { ok: false, error: 'timeout' };
  const { result } = run(p);
  assert.equal(result.checks.early_buyers.state, 'unread');
  assert.equal(result.status, 'unknown');
});

test('a pass needs most of the first-minute buying covered; a fail does not', () => {
  const first = crowd();
  const p = packet({ first });
  p.cohort_balances.wallets = holding(first).slice(0, 6); // half the buying checked
  assert.equal(run(p).result.checks.early_buyers.state, 'unread');

  const big = nine();
  const q = packet({ first: [...big, ...crowd()] });
  q.cohort_balances.wallets = holding(big); // only the nine big wallets checked, and they hold 41%
  assert.equal(run(q).result.reason, 'early-buyers');
});

test('an empty first-minute answer is unread, not proof that nobody bought', () => {
  const { facts, result } = run(packet({ first: [] }));
  assert.equal(facts.first_minute_empty, true);
  assert.deepEqual(result.unread, ['early_buyers', 'creator_bought', 'copy_paste_buyers']);
  assert.equal(result.status, 'unknown');
});

test('a first minute with sells but no buys has no early buyers', () => {
  const { result } = run(packet({ first: [sell(1, 1_000_000, 0.4, 20)] }));
  assert.equal(result.checks.early_buyers.state, 'pass');
  assert.equal(result.checks.early_buyers.value, 0);
});

test('rows that do not belong to this token are not usable evidence', () => {
  const p = packet({ first: crowd() });
  for (const r of p.trades.first.rows) r.to = 'SomeOtherMint';
  assert.equal(run(p).result.status, 'unknown');
});

test('a balance we could not parse is left out, so coverage drops and the pass is withheld', () => {
  const p = packet({ first: crowd() });
  p.cohort_balances.wallets = p.cohort_balances.wallets.map((w, i) => (i < 8 ? { ...w, balance: null } : w));
  assert.equal(run(p).result.checks.early_buyers.state, 'unread');
});

test('the creator buying their own launch in the first minute is flagged', () => {
  const { result } = run(packet({ first: [...crowd(), buy('CreatorWallet', 1_000_000, 0.2)] }));
  assert.equal(result.status, 'flagged');
  assert.equal(result.reason, 'creator-bought');
});

test('no creator on record does not block a pass', () => {
  const p = packet({ first: crowd() });
  p.token_info.developer_address = null;
  p.pumpswap = { ...p.pumpswap, creator: 'SomeProgramAddress', creator_keypair: false }; // a program made the pool: no wallet to fall back on
  const { result } = run(p);
  assert.equal(result.checks.creator_bought.state, 'na');
  assert.equal(result.status, 'passed');

  // With no creator from CoinGecko, the wallet that made the pool stands in, and its own buy counts.
  const q = packet({ first: [...crowd(), buy('MakerWallet', 1_000_000, 0.2)] });
  q.token_info.developer_address = null;
  const r = run(q);
  assert.equal(r.facts.creator_source, 'pool-maker');
  assert.equal(r.result.reason, 'creator-bought');
});

test('six wallets buying the same amount for most of the volume is flagged', () => {
  const lots = Array.from({ length: 6 }, (_, i) => buy(20 + i, 8_000_000, 0.5, 10 + i));
  const { facts, result } = run(packet({ first: [...lots, buy(1, 3_000_000, 0.19), buy(2, 2_000_000, 0.13)] }));
  assert.equal(facts.lot.wallets, 6);
  assert.equal(result.reason, 'copy-paste-buyers');
});

test('a few people buying the same round amount is not enough', () => {
  const { result } = run(packet({ first: [...crowd(), buy(30, 1_000_000, 1), buy(31, 1_000_000, 1), buy(32, 1_000_000, 1)] }));
  assert.equal(result.checks.copy_paste_buyers.state, 'pass');
});

test('a live mint authority is flagged', () => {
  const p = packet({ first: crowd() });
  p.mint_account.mint_authority = 'SomeAuthority';
  assert.equal(run(p).result.reason, 'mint-live');
});

test('a live freeze authority and hostile token rules are flagged', () => {
  const a = packet({ first: crowd() });
  a.mint_account.freeze_authority = 'SomeAuthority';
  assert.equal(run(a).result.reason, 'freeze-live');
  const b = packet({ first: crowd() });
  b.mint_account.hostile_extensions = ['permanent-delegate'];
  assert.equal(run(b).result.reason, 'token-rules');
});

test('a failed read is unknown and never a pass', () => {
  const p = packet({ first: crowd() });
  p.mint_account = { ok: false, error: 'timeout' };
  p.token_info = null;
  p.pool_data.fdv_usd = null;
  const { result } = run(p);
  assert.equal(result.status, 'unknown');
  assert.equal(result.checks.mint_freeze.state, 'unread');
  assert.equal(result.checks.early_buyers.state, 'unread'); // no supply to measure against
});

test('when the chain read fails, CoinGecko can still show a live authority, but cannot clear the token', () => {
  const p = packet({ first: crowd() });
  p.mint_account = { ok: false, error: 'timeout' };
  const { facts, result } = run(p);
  assert.equal(facts.authority_source, 'coingecko-token-info');
  assert.equal(facts.supply_source, 'fdv-over-price');
  // CoinGecko says no mint and no freeze authority. It says nothing about the token's own transfer rules.
  assert.equal(result.checks.mint_freeze.state, 'unread');
  assert.equal(result.status, 'unknown');
  p.token_info.mint_authority = 'yes';
  assert.equal(run(p).result.reason, 'mint-live'); // a live authority is a live authority, whoever reports it
});

test('token info that says nothing about authorities is not read as safe', () => {
  const p = packet({ first: crowd() });
  p.mint_account = { ok: false, error: 'timeout' };
  p.token_info.mint_authority = null;
  assert.equal(run(p).result.checks.mint_freeze.state, 'unread');
});

test('first-minute trades unread: no call on early buyers, creator or copy-paste', () => {
  const p = packet({ first: [] });
  p.trades.first.error = 500;
  const { result } = run(p);
  assert.equal(result.status, 'unknown');
  assert.deepEqual(result.unread, ['early_buyers', 'creator_bought', 'copy_paste_buyers']);
});

test('a first minute too busy to read in full can still fail, but never pass', () => {
  const big = packet({ first: nine() });
  big.trades.first.truncated = true;
  assert.equal(run(big).result.reason, 'early-buyers');
  const quiet = packet({ first: crowd() });
  quiet.trades.first.truncated = true;
  const r = run(quiet).result;
  assert.equal(r.checks.early_buyers.state, 'unread');
  assert.equal(r.checks.creator_bought.state, 'unread');
  assert.equal(r.checks.copy_paste_buyers.state, 'unread');
  assert.equal(r.status, 'unknown');
});

test('a pool priced in an unknown token, or with too little money, fails the money check', () => {
  const p = packet({ first: crowd() });
  p.pool.quote_mint = 'SomeOtherToken';
  assert.equal(run(p).result.reason, 'unknown-quote');
  const q = packet({ first: crowd() });
  q.pool_data.quote_token_balance = '20';
  assert.equal(run(q).result.reason, 'thin-pool');
});

test('the same packet always gives the same result', () => {
  const p = packet({ first: nine() });
  assert.deepEqual(run(p).result, run(structuredClone(p)).result);
});

test('a first minute with no buys is only "nobody bought early" once the curve stage has been read too', () => {
  const sellsOnly = () => packet({ first: [sell(1, 1_000_000, 0.4, 20)] });
  assert.equal(run(sellsOnly()).result.checks.early_buyers.state, 'pass'); // no curve, first minute read in full

  // The token came off a curve, and the curve read failed. People may hold most of the supply from there.
  const grad = sellsOnly();
  grad.pumpswap = { ...grad.pumpswap, creator: 'PumpAuthority', creator_keypair: false, coin_creator: 'CreatorWallet' };
  grad.trades.curve_first = { pool: 'CurvePool', dex: 'pump-fun', error: 429, rows: [] };
  const g = run(grad);
  assert.deepEqual([g.facts.early_buyers, g.result.checks.early_buyers.state, g.result.status], [0, 'unread', 'unknown']);

  const cut = sellsOnly();
  cut.trades.first.truncated = true;
  assert.equal(run(cut).result.checks.early_buyers.state, 'unread');
});

test('"no curve" needs the token\'s list of pools to have been read; a failed read is not "none listed"', () => {
  const p = packet({ first: crowd() });
  p.token_pools = { ok: false, error: 500 };
  const { facts, result } = run(p);
  assert.deepEqual([facts.born.route, facts.born.curve_expected], ['direct', null]);
  assert.deepEqual([result.checks.curve_holders.state, result.checks.early_buyers.state, result.status], ['unread', 'unread', 'unknown']);
});
