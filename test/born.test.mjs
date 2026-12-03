import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deriveFacts } from '../src/features.mjs';
import { screen, reasonText } from '../src/screener.mjs';
import { createLogger } from '../src/logger.mjs';
import { createSolana, parsePumpswapPool, PUMPSWAP_PROGRAM } from '../src/solana.mjs';
import { b58decode, tokenAccountAddress, TOKEN_2022_PROGRAM } from '../src/ata.mjs';
import { openDb } from '../src/db.mjs';
import { cfg, packet, buy, crowd, SOL, SUPPLY, POOL, MINT, CREATED, memoryDbClock } from './helpers.mjs';

const run = (p) => { const facts = deriveFacts(p, cfg); return { facts, result: screen(facts, cfg, 'test') }; };
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);

// --- the PumpSwap pool account
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const PDA = tokenAccountAddress(SOL, USDC); // any address that sits off the curve
function poolAccount({ creator = SOL, base = USDC, quote = SOL, lpMint = PDA, lpSupply = 5_000n, coinCreator = null, owner = PUMPSWAP_PROGRAM, length = 301 } = {}) {
  const buf = Buffer.alloc(length);
  buf[8] = 254; buf.writeUInt16LE(1, 9);
  const put = (addr, at) => { if (at + 32 <= length) Buffer.from(b58decode(addr)).copy(buf, at); };
  put(creator, 11); put(base, 43); put(quote, 75); put(lpMint, 107);
  if (length >= 211) buf.writeBigUInt64LE(lpSupply, 203);
  if (coinCreator) put(coinCreator, 211);
  return { owner, data: [buf.toString('base64'), 'base64'] };
}

test('the pool account names who made the pool, whichever way round it lists its tokens', () => {
  const direct = parsePumpswapPool(poolAccount(), USDC);
  assert.equal(direct.ok, true);
  assert.equal(direct.creator, SOL);
  assert.equal(direct.creator_keypair, true); // a wallet made it
  assert.equal(direct.lp_mint, PDA);
  assert.equal(direct.lp_supply, '5000');
  assert.equal(direct.coin_creator, null);
  assert.equal(direct.index, 1);
  assert.equal(parsePumpswapPool(poolAccount({ base: SOL, quote: USDC }), USDC).ok, true); // tokens the other way round

  const graduate = parsePumpswapPool(poolAccount({ creator: PDA, coinCreator: SOL }), USDC);
  assert.equal(graduate.creator_keypair, false); // a program made it
  assert.equal(graduate.coin_creator, SOL);
});

test('a pool account we cannot trust is a failed read, never a guess', () => {
  assert.equal(parsePumpswapPool(null, USDC).ok, false);
  assert.equal(parsePumpswapPool(poolAccount({ owner: 'SomeOtherProgram' }), USDC).ok, false);
  assert.equal(parsePumpswapPool(poolAccount({ length: 200 }), USDC).ok, false);
  assert.equal(parsePumpswapPool(poolAccount(), 'SomeOtherMint').error, 'pool layout did not match');
  assert.equal(parsePumpswapPool({ owner: PUMPSWAP_PROGRAM, data: 'junk' }, USDC).ok, false);
});

test('liquidity tokens: burned, held by the maker, or unreadable', async () => {
  const answer = (value) => async () => ({ status: 200, json: async () => ({ result: { value } }) });
  const mintAcc = (supply) => ({ data: { parsed: { type: 'mint', info: { supply, decimals: 9 } } } });
  const tokenAcc = (owner, amount) => ({ data: { parsed: { info: { owner, mint: PDA, tokenAmount: { amount } } } } });
  const lp = (value) => createSolana({ rpcUrl: 'http://x', fetchImpl: answer(value) }).lpState(PDA, SOL);

  assert.deepEqual(await lp([mintAcc('0'), null, null]), { ok: true, mint_supply: '0', holder: SOL, holder_balance: '0', pool_balances: [] });
  assert.equal((await lp([mintAcc('900'), null, tokenAcc(SOL, '900')])).holder_balance, '900');
  assert.equal((await lp([mintAcc('900'), null, tokenAcc('SomeoneElse', '900')])).ok, false); // not the account we asked about
  assert.equal((await lp([{ data: ['', 'base64'] }, null, null])).ok, false); // not a liquidity token
  assert.equal((await lp([mintAcc('900'), null])).ok, false); // short answer
  assert.equal((await lp([mintAcc('900'), null, { data: 'junk' }])).ok, false);
  assert.ok(tokenAccountAddress(SOL, PDA, TOKEN_2022_PROGRAM));
});

// --- how the pool was born
const curvePool = (createdAgoMin = 30) => ({ address: 'CurvePool', dex: 'pump-fun', created_at: new Date(Date.parse(CREATED) - createdAgoMin * 60_000).toISOString(), tx_h24: { buys: 400, buyers: 300 } });
const graduate = (p, over = {}) => {
  p.pumpswap = { ...p.pumpswap, creator: 'PumpAuthority', creator_keypair: false, coin_creator: 'CreatorWallet', index: 0 };
  p.token_pools = { ok: true, pools: [{ address: POOL, dex: 'pumpswap' }, curvePool()] };
  p.trades.curve_first = { pool: 'CurvePool', dex: 'pump-fun', from: 0, to: 60, pages: 1, truncated: false, error: null, rows: [], ...over };
  return p;
};

test('born: a wallet-made pool, a curve graduate, a program-made pool, and the cases we cannot tell', () => {
  const direct = run(packet({ first: crowd() })).facts.born;
  assert.deepEqual([direct.route, direct.maker, direct.maker_is_wallet, direct.curve_expected], ['direct', 'MakerWallet', true, false]);

  const grad = run(graduate(packet({ first: crowd() }))).facts.born;
  assert.deepEqual([grad.route, grad.curve_expected, grad.curve_pool, grad.curve_venue, grad.coin_creator], ['curve', true, 'CurvePool', 'pump-fun', 'CreatorWallet']);
  near(grad.minutes_on_curve, 30);

  // The chain alone is enough: a program made the pool and recorded a coin creator, though CoinGecko lists no curve.
  const chainOnly = packet({ first: crowd() });
  chainOnly.pumpswap = { ...chainOnly.pumpswap, creator_keypair: false, coin_creator: 'CreatorWallet' };
  assert.deepEqual([run(chainOnly).facts.born.route, run(chainOnly).facts.born.curve_expected], ['curve', true]);

  const program = packet({ first: crowd() });
  program.pumpswap = { ...program.pumpswap, creator_keypair: false, coin_creator: null };
  assert.deepEqual([run(program).facts.born.route, run(program).facts.born.curve_expected], ['program', false]);

  // On PumpSwap the pool account is needed to rule a curve out. CoinGecko listing none is not enough.
  const blind = packet({ first: crowd() });
  blind.pumpswap = { ok: false, error: 'timeout' };
  assert.deepEqual([run(blind).facts.born.route, run(blind).facts.born.curve_expected], ['no-curve-seen', null]);

  const nothing = packet({ first: crowd() });
  nothing.pumpswap = null; nothing.token_pools = { ok: false, error: 500 };
  assert.deepEqual([run(nothing).facts.born.route, run(nothing).facts.born.curve_expected], ['unread', null]);

  const meteora = packet({ first: crowd() });
  meteora.pool.dex = 'meteora-damm-v2'; meteora.pumpswap = null; meteora.lp = null;
  // Off PumpSwap we have no pool account to read, so a curve cannot be ruled out from CoinGecko's list alone.
  assert.deepEqual([run(meteora).facts.born.route, run(meteora).facts.born.curve_expected], ['no-curve-seen', null]);
  assert.equal(run(meteora).result.checks.early_buyers.state, 'unread');
});

// --- the curve stage
test('a creator who bought most of the curve and still holds it is flagged, though the pool trades look fine', () => {
  const first = crowd(); // twelve ordinary pool buyers, 6% between them
  const p = graduate(packet({ first }), { rows: [{ ...buy('CreatorWallet', 0.793 * SUPPLY, 40, -5), }] });
  p.cohort_balances.wallets.push({ w: 'CreatorWallet', balance: 0.793 * SUPPLY });
  const { facts, result } = run(p);
  assert.equal(facts.early_buyers, 13);
  assert.equal(facts.pool_first_minute_buyers, 12);
  near(facts.curve.creator_bought_share, 0.793);
  near(facts.curve.creator_holds_share, 0.793);
  near(facts.curve.biggest_buyer.bought_share, 0.793);
  assert.equal(result.status, 'flagged');
  assert.equal(result.reason, 'early-buyers');
  assert.equal(result.checks.creator_bought.state, 'pass'); // that check is about the pool's first minute only
  assert.equal(reasonText(result), 'Early buyers hold 85.3% of the supply');
});

test('a curve stage that existed but could not be read withholds the pass', () => {
  const unread = graduate(packet({ first: crowd() }), { error: 500 });
  assert.equal(run(unread).result.checks.early_buyers.state, 'unread');
  assert.equal(run(unread).result.status, 'unknown');

  const empty = graduate(packet({ first: crowd() })); // an answer with no rows is not proof that nobody bought
  assert.equal(run(empty).result.checks.early_buyers.state, 'unread');

  const noRows = graduate(packet({ first: crowd() }));
  noRows.trades.curve_first = null; // the chain says there was a curve, CoinGecko lists none
  noRows.token_pools = { ok: true, pools: [{ address: POOL, dex: 'pumpswap' }] };
  assert.equal(run(noRows).result.checks.early_buyers.note, 'The bonding-curve stage could not be read in full.');

  const cut = graduate(packet({ first: crowd() }), { rows: [buy('CurveBuyer', 1_000_000, 1, -5)], truncated: true });
  cut.cohort_balances.wallets.push({ w: 'CurveBuyer', balance: 0 });
  assert.equal(run(cut).result.checks.early_buyers.state, 'unread'); // too busy to read in full: can fail, cannot pass

  const blind = packet({ first: crowd() });
  blind.pumpswap = { ok: false, error: 'timeout' }; blind.lp = null;
  assert.equal(run(blind).result.checks.early_buyers.note, 'We could not tell whether there was a bonding-curve stage.');
});

test('curve buyers who have sold out do not hold anything, and the launch can pass', () => {
  const p = graduate(packet({ first: crowd() }), { rows: [buy('CurveBuyer', 0.5 * SUPPLY, 20, -5)] });
  p.cohort_balances.wallets.push({ w: 'CurveBuyer', balance: 0 });
  const { facts, result } = run(p);
  assert.equal(result.checks.early_buyers.state, 'pass');
  assert.equal(result.status, 'passed');
  near(facts.curve.first_minute_bought_share, 0.5);
  near(facts.flow.early_buyers_out, 1 / 13);
  assert.ok(facts.flow.early_tokens_gone > 0.89);
});

// --- who can take the money out
test('a wallet that holds the pool\'s liquidity tokens can pull the pool: flagged, with the share', () => {
  const p = packet({ first: crowd() });
  p.lp = { ok: true, mint_supply: '1000000', holder: 'MakerWallet', holder_balance: '1000000' };
  const { facts, result } = run(p);
  assert.equal(result.status, 'flagged');
  assert.equal(result.reason, 'liquidity-pullable');
  assert.equal(facts.liquidity.maker_lp_share, 1);
  assert.equal(facts.liquidity.lp_redeemable_share, 1);
  assert.equal(reasonText(result), 'One wallet holds 100.0% of the pool\'s liquidity and can take it out');
});

test('burned liquidity passes; liquidity we cannot place is unread, on any venue', () => {
  assert.equal(run(packet({ first: crowd() })).result.checks.liquidity_pullable.state, 'pass');

  const elsewhere = packet({ first: crowd() });
  elsewhere.lp = { ok: true, mint_supply: '1000000', holder: 'MakerWallet', holder_balance: '100000' };
  assert.equal(run(elsewhere).result.checks.liquidity_pullable.state, 'unread'); // tokens exist, the maker holds a tenth
  assert.equal(run(elsewhere).result.status, 'unknown');

  const program = graduate(packet({ first: crowd() }), { rows: [buy('CurveBuyer', 1_000_000, 1, -5)] });
  program.cohort_balances.wallets.push({ w: 'CurveBuyer', balance: 0 });
  program.lp = { ok: true, mint_supply: '1000000', holder: 'PumpAuthority', holder_balance: '1000000' };
  assert.equal(run(program).result.checks.liquidity_pullable.state, 'unread'); // held by a program: not a wallet that can pull

  const lpUnread = packet({ first: crowd() });
  lpUnread.lp = { ok: false, error: 'timeout' };
  assert.equal(run(lpUnread).result.checks.liquidity_pullable.state, 'unread');

  const meteora = packet({ first: crowd() });
  meteora.pool.dex = 'meteora-damm-v2'; meteora.pumpswap = null; meteora.lp = null;
  assert.equal(run(meteora).result.checks.liquidity_pullable.note, 'Not read on this venue yet.');
  assert.equal(run(meteora).result.status, 'unknown');
});

test('liquidity that has been taken out is flagged with the amount, the minute and who did it', () => {
  const p = packet({ first: crowd() });
  p.stage = 't30';
  p.liquidity_events = { ok: true, more: false, rows: [
    { t: '2026-12-03T10:07:36Z', w: 'MakerWallet', kind: 'remove', usd: '0.1' },
    { t: '2026-12-03T10:07:00Z', w: 'MakerWallet', kind: 'remove', usd: '102048.9' },
    { t: '2026-12-03T10:01:00Z', w: 'Someone', kind: 'add', usd: '50' },
    null,
  ] };
  const { facts, result } = run(p);
  assert.equal(result.reason, 'liquidity-pulled');
  near(facts.liquidity.first_remove_min, 7);
  assert.equal(facts.liquidity.removed_by_maker, true);
  assert.deepEqual(facts.liquidity.removers.map((r) => [r.w, r.event_at]), [['MakerWallet', '2026-12-03T10:07:00Z']]);
  assert.equal(reasonText(result), '$102,049 of liquidity was taken out');

  const failed = packet({ first: crowd() });
  failed.liquidity_events = { ok: false, error: 500 };
  assert.equal(run(failed).facts.liquidity.events_read, false);
});

test('no liquidity tokens: burned if the money is still in the pool, pulled if it is not, unread if we cannot see', () => {
  // The ordinary test launch: a wallet made the pool, no liquidity tokens exist, 100 SOL still sits in the pool.
  const burned = run(packet({ first: crowd() }));
  assert.equal(burned.result.checks.liquidity_pullable.state, 'pass');
  near(burned.facts.liquidity.pool_money_onchain_usd, 15_000);

  // The maker emptied the pool before our first look. CoinGecko's figure still shows the money; the chain does not.
  const emptied = packet({ first: crowd() });
  emptied.lp.pool_balances = [{ mint: SOL, amount: 0.0004 }, { mint: MINT, amount: 12 }];
  const e = run(emptied);
  assert.equal(e.result.status, 'flagged');
  assert.equal(e.result.reason, 'liquidity-pulled');
  assert.equal(reasonText(e.result), 'The pool\'s liquidity has been taken out');

  for (const balances of [undefined, [], [{ mint: SOL, amount: null }], [{ mint: 'SomethingElse', amount: 100 }]]) {
    const blind = packet({ first: crowd() });
    blind.lp.pool_balances = balances;
    assert.equal(run(blind).result.checks.liquidity_pullable.state, 'unread'); // never a pass on a guess
  }
  const noPrice = packet({ first: crowd() });
  noPrice.pool_data.quote_token_price_usd = null;
  assert.equal(run(noPrice).result.checks.liquidity_pullable.state, 'unread');

  // A graduate: a program made the pool, so no wallet could have withdrawn. Burned is burned.
  const grad = graduate(packet({ first: crowd() }), { rows: [buy('CurveBuyer', 1_000_000, 1, -5)] });
  grad.cohort_balances.wallets.push({ w: 'CurveBuyer', balance: 0 });
  grad.lp.pool_balances = [];
  assert.equal(run(grad).result.checks.liquidity_pullable.state, 'pass');
});

test('liquidity events: the maker removing is a pull whatever the amount; a stranger taking a little is not', () => {
  const at = (rows, more = false) => { const p = packet({ first: crowd() }); p.stage = 't30'; p.liquidity_events = { ok: true, more, rows }; return run(p); };

  const noUsd = at([{ t: '2026-12-03T10:07:00Z', w: 'MakerWallet', kind: 'remove', usd: null }]);
  assert.equal(noUsd.result.reason, 'liquidity-pulled');
  assert.equal(noUsd.result.checks.liquidity_pullable.value, null); // the amount is unread, and is not shown as zero
  assert.equal(reasonText(noUsd.result), 'The pool\'s liquidity has been taken out');

  const stranger = at([{ t: '2026-12-03T10:07:00Z', w: 'Stranger', kind: 'remove', usd: '5' }]);
  assert.equal(stranger.result.checks.liquidity_pullable.state, 'pass'); // $5 out of $15,005: recorded, not a pull
  near(stranger.facts.liquidity.removed_share, 5 / 15_005);
  assert.equal(stranger.facts.liquidity.removed_by_maker, false);

  const strangerBig = at([{ t: '2026-12-03T10:07:00Z', w: 'Stranger', kind: 'remove', usd: '40000' }]);
  assert.equal(strangerBig.result.reason, 'liquidity-pulled'); // most of the money that was there is gone

  const strangerNoUsd = at([{ t: '2026-12-03T10:07:00Z', w: 'Stranger', kind: 'remove', usd: null }]);
  assert.equal(strangerNoUsd.result.checks.liquidity_pullable.state, 'pass'); // the pool's own balance still decides
  assert.equal(strangerNoUsd.facts.liquidity.removed_share, null);

  // Events unread, or more pages than we read: the pool's own balance still decides, so nothing is guessed.
  const more = at([{ t: '2026-12-03T10:01:00Z', w: 'Someone', kind: 'add', usd: '50' }], true);
  assert.equal(more.facts.liquidity.events_more, true);
  assert.equal(more.result.checks.liquidity_pullable.state, 'pass');
});

test('a "too many requests" answer from Solana gets one more try, then is a failed read', async () => {
  let n = 0;
  const flaky = async () => { n++; return n === 1 ? { status: 429, json: async () => ({ error: { code: 429, message: 'Too many requests' } }) } : { status: 200, json: async () => ({ result: { value: [null] } }) }; };
  const sol = createSolana({ rpcUrl: 'http://x', fetchImpl: flaky, sleep: async () => {} });
  assert.equal((await sol.accountKinds(['A'])).ok, true);
  assert.equal(n, 2);
  let m = 0;
  const refused = async () => { m++; return { status: 200, json: async () => ({ error: { code: 429, message: 'Too many requests for a specific RPC call' } }) }; };
  const sol2 = createSolana({ rpcUrl: 'http://x', fetchImpl: refused, sleep: async () => {} });
  assert.equal((await sol2.accountKinds(['A'])).ok, false);
  assert.equal(m, 2);
});

test('the daily cap counts first looks, not later ones', () => {
  const db = openDb(':memory:');
  db.snapshotPut('P1', 't0', '2026-12-03T10:00:00Z', { a: 1 });
  db.snapshotPut('P1', 't30', '2026-12-03T10:30:00Z', { a: 2 });
  assert.equal(db.snapshotsSince('2026-12-03T00:00:00Z'), 1);
});

// --- the logger: curve trades, our own record of makers and pulls
const T = Date.parse('2026-12-03T10:05:00Z');
function world() {
  const db = openDb(':memory:');
  const clock = memoryDbClock(T);
  const state = { pools: [], calls: [], curve: new Set(), lpHeld: true, events: new Map(), makers: new Map() };
  const count = (name) => state.calls.filter((c) => c === name).length;
  const trade = (w, mint, i, t) => ({ block_timestamp: t, block_number: 500 + i, tx_from_address: w, kind: 'buy', from_token_address: SOL,
    to_token_address: mint, from_token_amount: String(0.3 + i * 0.1), to_token_amount: String(4_000_000 - i * 1000), volume_in_usd: '50', tx_hash: `${w}-${mint}-${t}` });
  const cg = {
    calls: () => state.calls.length,
    megafilter: async (p) => ({ ok: true, status: 200, body: { data: p.page === 1 ? state.pools.map(([pool, mint, age = 200]) => ({
      attributes: { address: pool, name: `${mint} / SOL`, pool_created_at: new Date(clock.now() - age * 1000).toISOString(), reserve_in_usd: '40000' },
      relationships: { base_token: { data: { id: `solana_${mint}` } }, quote_token: { data: { id: `solana_${SOL}` } }, dex: { data: { id: 'pumpswap' } } } })) : [] } }),
    poolsMulti: async (_n, addrs) => ({ ok: true, status: 200, body: { data: addrs.map((a) => ({ attributes: { address: a, quote_token_balance: '100', quote_token_price_usd: '150' } })) } }),
    tokenInfo: async () => { state.calls.push('info'); return { ok: true, status: 200, body: { data: { attributes: { developer_address: null, mint_authority: 'no', freeze_authority: 'no' } } } }; },
    topHolders: async () => { state.calls.push('holders'); return { ok: true, status: 200, body: { data: { attributes: { holders: [] } } } }; },
    tokenPools: async (_n, mint) => {
      state.calls.push('token_pools');
      const data = [{ attributes: { address: db.raw.prepare('SELECT pool FROM pools WHERE mint = ?').get(mint).pool, pool_created_at: new Date(T - 200_000).toISOString() }, relationships: { dex: { data: { id: 'pumpswap' } } } }];
      if (state.curve.has(mint)) data.push({ attributes: { address: `Curve-${mint}`, pool_created_at: new Date(T - 3_600_000).toISOString(), transactions: { h24: { buys: 900, buyers: 700 } } }, relationships: { dex: { data: { id: 'pump-fun' } } } });
      return { ok: true, status: 200, body: { data } };
    },
    tradesRange: async (_n, pool, from, to) => {
      state.calls.push(pool.startsWith('Curve-') ? 'curve_trades' : 'trades');
      if (pool.startsWith('Curve-')) return { rows: [trade('CurveWhale', pool.slice(6), 0, new Date(from * 1000 + 2000).toISOString())], pages: 1, truncated: false, error: null };
      return { rows: Array.from({ length: 6 }, (_, i) => trade(`W${i}`, db.poolGet(pool).mint, i, new Date(from * 1000 + 5000).toISOString())), pages: 1, truncated: false, error: null };
    },
    walletPnl: async () => ({ ok: true, status: 200, body: { data: { attributes: { total_realized_pnl_usd: '5', total_unrealized_pnl_usd: '0', total_tokens: 7, token_stats: [] } } } }),
    liquidityEvents: async (_n, pool) => { state.calls.push('events'); return { ok: true, status: 200, body: { data: (state.events.get(pool) ?? []).map((attributes) => ({ attributes })) } }; },
  };
  const sol = {
    mintAccount: async () => ({ ok: true, program: 'token', supply: SUPPLY, decimals: 6, mint_authority: null, freeze_authority: null, extensions: [], hostile_extensions: [] }),
    tokenBalances: async (_m, _p, wallets) => ({ ok: true, wallets: wallets.map((w) => ({ w, balance: 0 })) }),
    accountKinds: async (addrs) => ({ ok: true, accounts: addrs.map((a) => ({ a, keypair: true, exists: false, owner: null })) }),
    pumpswapPool: async (pool) => {
      const mint = db.poolGet(pool).mint;
      return state.curve.has(mint)
        ? { ok: true, index: 0, creator: 'PumpAuthority', creator_keypair: false, lp_mint: 'Lp', lp_supply: '1000', coin_creator: 'Dev' }
        : { ok: true, index: 1, creator: state.makers.get(pool) ?? 'MakerA', creator_keypair: true, lp_mint: 'Lp', lp_supply: '1000', coin_creator: null };
    },
    lpState: async (_lp, holder) => (holder === 'PumpAuthority' ? { ok: true, mint_supply: '0', holder_balance: '0', pool_balances: [{ mint: SOL, amount: 100 }] }
      : state.lpHeld ? { ok: true, mint_supply: '1000', holder_balance: '1000', pool_balances: [{ mint: SOL, amount: 100 }] }
      : { ok: true, mint_supply: '0', holder_balance: '0', pool_balances: [{ mint: SOL, amount: 0.001 }] }),
  };
  const logger = createLogger({ cg, sol, db, cfg: structuredClone(cfg), version: { screener: 'test', packet: 5 }, now: clock.now });
  return { db, clock, state, logger, count };
}
const screenOf = (db, pool, stage = 't0') => { const r = db.raw.prepare('SELECT status, reason, facts FROM screens WHERE pool = ? AND stage = ?').get(pool, stage); return { status: r.status, reason: r.reason, facts: JSON.parse(r.facts) }; };

test('a wallet-made pool is flagged at the first look, and the pull is recorded against its maker at the later look', async () => {
  const { db, clock, state, logger, count } = world();
  state.pools = [['PoolA', 'MintA']];
  await logger.tick();
  const a = screenOf(db, 'PoolA');
  assert.deepEqual([a.status, a.reason], ['flagged', 'liquidity-pullable']);
  assert.deepEqual([a.facts.born.route, a.facts.born.maker, a.facts.maker_record.pools_before, a.facts.maker_record.pulls_before], ['direct', 'MakerA', 0, 0]);
  assert.equal(count('holders'), 0); // the holder list is not read two minutes in
  assert.equal(count('events'), 0);
  assert.equal(db.raw.prepare('SELECT maker FROM pool_makers WHERE pool = ?').get('PoolA').maker, 'MakerA');

  // Seven minutes in, the maker takes the money out. The 30-minute look sees it.
  state.lpHeld = false;
  state.events.set('PoolA', [{ block_timestamp: new Date(T + 220_000).toISOString(), tx_from_address: 'MakerA', kind: 'remove', volume_in_usd: '95061.4', tx_hash: 'x', block_number: 9 },
    { block_timestamp: new Date(T + 230_000).toISOString(), tx_from_address: 'Bystander', kind: 'remove', volume_in_usd: '12', tx_hash: 'y', block_number: 10 }]);
  state.pools = [];
  clock.advance(31 * 60_000);
  await logger.tick();
  const later = screenOf(db, 'PoolA', 't30');
  assert.equal(later.reason, 'liquidity-pulled');
  assert.equal(later.facts.liquidity.removed_by_maker, true);
  assert.deepEqual([count('holders'), count('events'), count('token_pools')], [1, 1, 1]); // pools list is reused, not read again
  assert.deepEqual(db.raw.prepare('SELECT wallet FROM pulls WHERE pool = ?').all('PoolA').map((r) => r.wallet), ['MakerA']); // the $12 bystander is not on record
  assert.deepEqual(db.snapshotGet('PoolA', 't30').packet.token_pools.pools, []);

  // The same wallet makes another pool. Our record now says what it did last time.
  state.lpHeld = true;
  state.pools = [['PoolB', 'MintB']];
  state.makers.set('PoolB', 'MakerA');
  clock.advance(120_000);
  await logger.tick();
  const m = screenOf(db, 'PoolB').facts.maker_record;
  assert.deepEqual([m.pools_before, m.pulls_before, Math.round(m.pulled_usd_before)], [1, 1, 95061]);

  // A different maker, but one of its early buyers is the wallet that pulled before.
  state.pools = [['PoolC', 'MintC']];
  state.makers.set('PoolC', 'W3');
  clock.advance(120_000);
  await logger.tick();
  assert.equal(screenOf(db, 'PoolC').facts.maker_record.operators_among_buyers, 0);
  state.pools = [['PoolD', 'MintD']];
  state.makers.set('PoolD', 'MakerZ');
  clock.advance(120_000);
  await logger.tick();
  assert.equal(screenOf(db, 'PoolD').facts.maker_record.operators_among_buyers, 1); // W3 made PoolC and bought here
});

test('a graduate: the curve\'s first minute is read once, its buyers join the early buyers, and nothing can be pulled', async () => {
  const { db, clock, state, logger, count } = world();
  state.curve.add('MintG');
  state.pools = [['PoolG', 'MintG']];
  await logger.tick();
  const g = screenOf(db, 'PoolG');
  assert.deepEqual([g.facts.born.route, g.facts.born.curve_pool, g.facts.creator, g.facts.creator_source], ['curve', 'Curve-MintG', 'Dev', 'pool-record']);
  near(g.facts.born.minutes_on_curve, 60 - 200 / 60);
  assert.equal(g.facts.curve.first_minute_buyers, 1);
  assert.equal(g.facts.early_buyers, 7);
  assert.equal(g.facts.liquidity.lp_outstanding, false);
  assert.equal(g.status, 'passed');
  assert.equal(count('curve_trades'), 1);
  assert.equal(db.raw.prepare('SELECT COUNT(*) n FROM pool_makers').get().n, 0); // a program made it: no maker to record
  assert.equal(db.raw.prepare("SELECT COUNT(*) n FROM first_buyers WHERE wallet = 'CurveWhale'").get().n, 1);

  state.pools = [];
  clock.advance(31 * 60_000);
  await logger.tick();
  assert.equal(count('curve_trades'), 1);
  const stored = db.snapshotGet('PoolG', 't30').packet;
  assert.deepEqual(stored.trades.curve_first.rows, []);
  assert.equal(screenOf(db, 'PoolG', 't30').facts.curve.first_minute_buyers, 1);
});

test('newer pools by the same maker never count as its history', async () => {
  const { db, state, logger } = world();
  state.pools = [['PoolNew', 'MintN', 120], ['PoolOld', 'MintO', 300]]; // both by MakerA, listed newest first
  await logger.tick();
  assert.equal(screenOf(db, 'PoolOld').facts.maker_record.pools_before, 0);
  assert.equal(screenOf(db, 'PoolNew').facts.maker_record.pools_before, 0); // looked at first, so the older one was not on record yet
});
