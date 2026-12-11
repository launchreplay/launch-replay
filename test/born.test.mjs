import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deriveFacts, curveWallets } from '../src/features.mjs';
import { screen, reasonText } from '../src/screener.mjs';
import { createLogger } from '../src/logger.mjs';
import { createSolana, parsePumpswapPool, PUMPSWAP_PROGRAM } from '../src/solana.mjs';
import { b58decode, tokenAccountAddress, TOKEN_2022_PROGRAM } from '../src/ata.mjs';
import { openDb } from '../src/db.mjs';
import { cfg, packet, buy, sell, crowd, SOL, SUPPLY, POOL, MINT, CREATED, memoryDbClock } from './helpers.mjs';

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
  // The whole curve, as each wallet's bought and sold. In these tests the curve's first minute is the whole curve.
  const c = p.trades.curve_first, wallets = c.error ? [] : curveWallets(c.rows, MINT);
  // net_all: by default the curve as a whole adds up to what a pump.fun curve sells, as if many small wallets bought the rest.
  p.curve_holders = { pool: 'CurvePool', dex: 'pump-fun', truncated: c.truncated, error: c.error, trades: c.rows.length, traders: wallets.length, net_all: 793_100_000, wallets, ...(over.holders ?? {}) };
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
  assert.deepEqual(result.failed, ['curve_holders', 'early_buyers']);
  assert.equal(result.reason, 'curve-creator');
  assert.equal(result.checks.creator_bought.state, 'pass'); // that check is about the pool's first minute only
  assert.equal(reasonText(result), 'The creator left the bonding curve with 79.3% of the supply');
  near(result.checks.early_buyers.value, 0.853);
  near(facts.graduation.creator_share, 0.793);
  near(facts.graduation.creator_holds_now_share, 0.793);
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
  const p = graduate(packet({ first: crowd() }), { rows: [buy('CurveBuyer', 0.2 * SUPPLY, 20, -5)] });
  p.cohort_balances.wallets.push({ w: 'CurveBuyer', balance: 0 });
  // Not traced, the biggest early buyer of all leaves the linked-buyers check without an answer.
  assert.equal(run(p).result.checks.linked_buyers.state, 'unread');
  p.funding.wallets.push({ w: 'CurveBuyer', sigs: 12, long: false, funder: 'Payer-of-CurveBuyer', roles: ['early-buyer'] });
  const { facts, result } = run(p);
  assert.equal(result.checks.early_buyers.state, 'pass');
  assert.equal(result.checks.curve_holders.state, 'pass');
  assert.equal(result.status, 'passed');
  near(facts.curve.first_minute_bought_share, 0.2);
  near(facts.flow.early_buyers_out, 1 / 13);
  assert.ok(facts.flow.early_tokens_gone > 0.75);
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
    { t: '2026-12-03T10:07:36Z', w: 'MakerWallet', kind: 'remove', q: '0.0007', usd: '0.2' },
    { t: '2026-12-03T10:07:00Z', w: 'MakerWallet', kind: 'remove', q: '680.326', usd: '204097.8' }, // CoinGecko's figure counts both sides; ours is the money side
    { t: '2026-12-03T10:01:00Z', w: 'Someone', kind: 'add', q: '0.3', usd: '90' },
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

  const noUsd = at([{ t: '2026-12-03T10:07:00Z', w: 'MakerWallet', kind: 'remove', q: null }]);
  assert.equal(noUsd.result.reason, 'liquidity-pulled');
  assert.equal(noUsd.result.checks.liquidity_pullable.value, null); // the amount is unread, and is not shown as zero
  assert.equal(reasonText(noUsd.result), 'The pool\'s liquidity has been taken out');

  const stranger = at([{ t: '2026-12-03T10:07:00Z', w: 'Stranger', kind: 'remove', q: String(5 / 150) }]);
  assert.equal(stranger.result.checks.liquidity_pullable.state, 'pass'); // $5 out of $15,005: recorded, not a pull
  near(stranger.facts.liquidity.removed_share, 5 / 15_005);
  assert.equal(stranger.facts.liquidity.removed_by_maker, false);

  const strangerBig = at([{ t: '2026-12-03T10:07:00Z', w: 'Stranger', kind: 'remove', q: String(40_000 / 150) }]);
  assert.equal(strangerBig.result.reason, 'liquidity-pulled'); // most of the money that was there is gone

  const strangerNoUsd = at([{ t: '2026-12-03T10:07:00Z', w: 'Stranger', kind: 'remove', q: null }]);
  assert.equal(strangerNoUsd.result.checks.liquidity_pullable.state, 'pass'); // the pool's own balance still decides
  assert.equal(strangerNoUsd.facts.liquidity.removed_share, null);

  // Events unread, or more pages than we read: the pool's own balance still decides, so nothing is guessed.
  const more = at([{ t: '2026-12-03T10:01:00Z', w: 'Someone', kind: 'add', q: '0.3' }], true);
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
  const state = { pools: [], calls: [], curve: new Set(), lpHeld: true, events: new Map(), makers: new Map(), pnlCalls: 0, cutCurve: false };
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
      if (state.curve.has(mint)) data.push({ attributes: { address: `Curve-${mint}`, pool_created_at: new Date(T - 3_600_000).toISOString(), transactions: { h24: { buys: 900, buyers: 700 } } }, relationships: { dex: { data: { id: state.curveDex ?? 'pump-fun' } } } });
      return { ok: true, status: 200, body: { data } };
    },
    tradesRange: async (_n, pool, from, to) => {
      state.calls.push(pool.startsWith('Curve-') ? 'curve_trades' : 'trades');
      if (pool.startsWith('Curve-')) return { rows: [trade('CurveWhale', pool.slice(6), 0, new Date(from * 1000 + 2000).toISOString())], pages: 1, truncated: state.cutCurve && to - from > 100, error: null };
      return { rows: Array.from({ length: 6 }, (_, i) => trade(`W${i}`, db.poolGet(pool).mint, i, new Date(from * 1000 + 5000).toISOString())), pages: 1, truncated: false, error: null };
    },
    walletPnl: async () => { state.pnlCalls++; return { ok: true, status: 200, body: { data: { attributes: { total_realized_pnl_usd: '5', total_unrealized_pnl_usd: '0', total_tokens: 7, token_stats: [] } } } }; },
    liquidityEvents: async (_n, pool) => { state.calls.push('events'); return { ok: true, status: 200, body: { data: (state.events.get(pool) ?? []).map((attributes) => ({ attributes })) } }; },
  };
  const sol = {
    mintAccount: async () => ({ ok: true, program: 'token', supply: SUPPLY, decimals: 6, mint_authority: null, freeze_authority: null, extensions: [], hostile_extensions: [] }),
    firstFunder: async (w) => ({ ok: true, w, sigs: 12, long: false, funder: `Payer-of-${w}`, first_at: '2026-11-01T00:00:00.000Z' }),
    historyLength: async (w) => ({ ok: true, w, sigs: 12, long: false }),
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
  const local = structuredClone(cfg);
  local.curve.soldByVenue = { 'pump-fun': 4_000_000 }; // the one mock curve trade
  const logger = createLogger({ cg, sol, db, cfg: local, version: { screener: 'test', packet: 6 }, now: clock.now });
  return { db, clock, state, logger, count, cfg: local };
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
  // The pool lists SOL first, as wallet-made pools do. 633.74 SOL at $150 is $95,061; CoinGecko's own figure counts both sides.
  state.events.set('PoolA', [{ block_timestamp: new Date(T + 220_000).toISOString(), tx_from_address: 'MakerA', kind: 'remove', volume_in_usd: '190122', tx_hash: 'x', block_number: 9,
      base_token_address: SOL, base_token_amount: '633.74', quote_token_address: 'MintA', quote_token_amount: '900000000' },
    { block_timestamp: new Date(T + 230_000).toISOString(), tx_from_address: 'Bystander', kind: 'remove', volume_in_usd: '24', tx_hash: 'y', block_number: 10,
      base_token_address: SOL, base_token_amount: '0.08', quote_token_address: 'MintA', quote_token_amount: '1000' }]);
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

// --- who held what at graduation
test('curve wallets: bought less sold is what a wallet left the curve with', () => {
  const rows = [buy('A', 100, 1, -50), buy('A', 50, 1, -40), sell('A', 30, 0.2, -30), buy('B', 10, 1, -20), sell('B', 10, 1, -10), { w: 'C', from: 'Other', to: 'Thing', fa: '1', ta: '1' }, null];
  const w = curveWallets(rows, MINT);
  assert.deepEqual(w.map((x) => [x.w, x.bought, x.sold, x.net, x.buys, x.sells]), [['A', 150, 30, 120, 2, 1], ['B', 10, 10, 0, 1, 1]]);
  assert.deepEqual(curveWallets('junk', MINT), []);
});

test('holders at graduation: the biggest wallet, the top ten, the creator, and what they hold now', () => {
  const rows = [buy('CreatorWallet', 0.10 * SUPPLY, 5, -300), buy('Big', 0.25 * SUPPLY, 12, -200), sell('Big', 0.05 * SUPPLY, 3, -100),
    ...Array.from({ length: 12 }, (_, i) => buy(`C${i}`, 0.04 * SUPPLY, 2, -90 + i))];
  const p = graduate(packet({ first: crowd() }), { rows });
  p.cohort_balances.wallets.push({ w: 'Big', balance: 0.2 * SUPPLY }, { w: 'CreatorWallet', balance: 0 }, { w: 'C0', balance: 0.04 * SUPPLY });
  const { facts, result } = run(p);
  const g = facts.graduation;
  assert.deepEqual([g.read, g.complete, g.traders, g.holders], [true, true, 14, 14]);
  near(g.biggest.share, 0.20);
  assert.equal(g.biggest.is_creator, false);
  near(g.biggest.holds_now_share, 0.20);
  near(g.top10_share, 0.20 + 0.10 + 8 * 0.04);
  near(g.left_curve_share, 0.20 + 0.10 + 12 * 0.04);
  near(g.creator_share, 0.10);
  assert.equal(g.creator_holds_now_share, 0);
  assert.deepEqual([g.checked, g.checked_mostly_gone], [3, 1]);
  near(g.checked_hold_now_share, 0.24);
  assert.equal(result.checks.curve_holders.state, 'pass');
  near(result.checks.curve_holders.value, 0.20);
});

test('one wallet leaving the curve with 30% or more fails, even if it has sold since, and even on a partial read', () => {
  const sold = graduate(packet({ first: crowd() }), { rows: [buy('Whale', 0.5 * SUPPLY, 20, -5)] });
  sold.cohort_balances.wallets.push({ w: 'Whale', balance: 0 });
  const a = run(sold);
  assert.equal(a.result.reason, 'curve-one-wallet');
  assert.equal(a.result.checks.early_buyers.state, 'pass'); // it holds nothing now
  assert.equal(a.result.checks.curve_holders.holds_now, 0);
  assert.equal(reasonText(a.result), 'One wallet left the bonding curve with 50.0% of the supply');

  const partial = graduate(packet({ first: crowd() }), { rows: [buy('Whale', 0.5 * SUPPLY, 20, -5)], truncated: true });
  assert.equal(run(partial).result.checks.curve_holders.state, 'fail'); // over the line is over the line

  const partialSmall = graduate(packet({ first: crowd() }), { rows: [buy('Minnow', 0.01 * SUPPLY, 1, -5)], truncated: true });
  assert.equal(run(partialSmall).result.checks.curve_holders.state, 'unread'); // a bigger wallet may be in the part we did not read

  // Only the biggest holders are kept one by one. The totals still cover everyone, and the check still reads.
  const many = graduate(packet({ first: crowd() }), { rows: [buy('Minnow', 0.01 * SUPPLY, 1, -5)] });
  many.cohort_balances.wallets.push({ w: 'Minnow', balance: 0 });
  Object.assign(many.curve_holders, { traders: 900, holders: 640, net_total: 0.79 * SUPPLY });
  const m = run(many);
  assert.equal(m.result.checks.curve_holders.state, 'pass');
  assert.deepEqual([m.facts.graduation.traders, m.facts.graduation.holders], [900, 640]);
  near(m.facts.graduation.left_curve_share, 0.79);
  assert.equal(m.facts.graduation.creator_share, null); // the creator is not among the wallets kept
});

test('the curve check does not apply without a curve, and is unread when we cannot tell', () => {
  assert.equal(run(packet({ first: crowd() })).result.checks.curve_holders.state, 'na');
  const blind = packet({ first: crowd() });
  blind.pumpswap = { ok: false, error: 'timeout' }; blind.lp = null;
  assert.equal(run(blind).result.checks.curve_holders.state, 'unread');
  const unread = graduate(packet({ first: crowd() }), { error: 500 });
  assert.equal(run(unread).result.checks.curve_holders.note, 'The bonding-curve stage could not be read in full.');
  const noRead = graduate(packet({ first: crowd() }), { rows: [buy('X', 1_000_000, 1, -5)] });
  noRead.curve_holders = null; // an older look that never read the whole curve
  assert.equal(run(noRead).result.checks.curve_holders.state, 'unread');
});

test('real money: a graduate only needs the small floor; a wallet-made pool needs the full one', () => {
  const small = (p) => { p.pool_data.quote_token_balance = '30'; return p; }; // 30 SOL at $150 is $4,500
  const grad = small(graduate(packet({ first: crowd() }), { rows: [buy('CurveBuyer', 1_000_000, 1, -5)] }));
  grad.cohort_balances.wallets.push({ w: 'CurveBuyer', balance: 0 });
  assert.equal(run(grad).result.checks.real_money.state, 'pass');
  assert.equal(run(grad).result.status, 'passed');
  assert.equal(run(small(packet({ first: crowd() }))).result.reason, 'thin-pool');
  const empty = graduate(packet({ first: crowd() }), { rows: [buy('CurveBuyer', 1_000_000, 1, -5)] });
  empty.pool_data.quote_token_balance = '3';
  assert.equal(run(empty).result.checks.real_money.state, 'fail');
  const unplaced = small(packet({ first: crowd() }));
  unplaced.pumpswap = { ok: false, error: 'timeout' };
  assert.equal(run(unplaced).result.checks.real_money.state, 'unread'); // between the two floors and we could not place it: no verdict
  unplaced.pool_data.quote_token_balance = '3';
  assert.equal(run(unplaced).result.checks.real_money.state, 'fail'); // under both floors
  unplaced.pool_data.quote_token_balance = '100';
  assert.equal(run(unplaced).result.checks.real_money.state, 'pass'); // over both
});

// --- the logger: letting graduates in, and what it no longer pays for
test('a graduate under the floor is let in; a wallet-made pool under the floor is not; an unread pool waits', async () => {
  const db = openDb(':memory:');
  const clock = memoryDbClock(T);
  const state = { rows: [], fail: false, pnl: 0, tradeCalls: [] };
  const mf = (pool, mint) => ({ attributes: { address: pool, name: `${mint} / SOL`, pool_created_at: new Date(clock.now() - 200_000).toISOString(), reserve_in_usd: '9000' },
    relationships: { base_token: { data: { id: `solana_${mint}` } }, quote_token: { data: { id: `solana_${SOL}` } }, dex: { data: { id: 'pumpswap' } } } });
  const curveRow = (w, amount, sec) => ({ block_timestamp: new Date(T - 3_600_000 + sec * 1000).toISOString(), block_number: sec, tx_from_address: w, kind: 'buy', from_token_address: SOL,
    to_token_address: 'MintG', from_token_amount: '1', to_token_amount: String(amount), volume_in_usd: '70', tx_hash: `${w}-${sec}` });
  const cg = {
    calls: () => 0,
    megafilter: async (p) => ({ ok: true, status: 200, body: { data: p.page === 1 ? state.rows : [] } }),
    poolsMulti: async (_n, addrs) => ({ ok: true, status: 200, body: { data: addrs.map((a) => ({ attributes: { address: a, quote_token_balance: '30', quote_token_price_usd: '150' } })) } }), // $4,500
    tokenInfo: async () => ({ ok: true, status: 200, body: { data: { attributes: { developer_address: null, mint_authority: 'no', freeze_authority: 'no' } } } }),
    topHolders: async () => ({ ok: true, status: 200, body: { data: { attributes: { holders: [] } } } }),
    tokenPools: async (_n, mint) => ({ ok: true, status: 200, body: { data: mint === 'MintG' ? [{ attributes: { address: 'CurveG', pool_created_at: new Date(T - 3_600_000).toISOString() }, relationships: { dex: { data: { id: 'pump-fun' } } } }] : [] } }),
    tradesRange: async (_n, pool, from, to, opts) => {
      state.tradeCalls.push([pool, to - from, opts.maxPages]);
      if (pool === 'CurveG') {
        if (to - from > 100) return { rows: [curveRow('Dev', 0.05 * SUPPLY, 1), curveRow('Late', 0.02 * SUPPLY, 900)], pages: 1, truncated: state.cut === true, error: null };
        return { rows: [curveRow('Dev', 0.05 * SUPPLY, 1)], pages: 1, truncated: false, error: null };
      }
      return { rows: [{ ...curveRow('PoolBuyer', 1_000_000, 0), to_token_address: db.poolGet(pool).mint, block_timestamp: new Date(from * 1000 + 3000).toISOString() }], pages: 1, truncated: false, error: null };
    },
    walletPnl: async () => { state.pnl++; return { ok: true, status: 200, body: { data: { attributes: { total_realized_pnl_usd: '1', total_unrealized_pnl_usd: '0', total_tokens: 3, token_stats: [] } } } }; },
    liquidityEvents: async () => ({ ok: true, status: 200, body: { data: [] } }),
  };
  const graduatePool = { ok: true, index: 0, creator: 'PumpAuthority', creator_keypair: false, lp_mint: 'Lp', lp_supply: '1000', coin_creator: 'Dev', pool_accounts: [] };
  const walletPool = { ok: true, index: 1, creator: 'MakerW', creator_keypair: true, lp_mint: 'Lp', lp_supply: '1000', coin_creator: null, pool_accounts: [] };
  const sol = {
    mintAccount: async () => ({ ok: true, program: 'token', supply: SUPPLY, decimals: 6, mint_authority: null, freeze_authority: null, extensions: [], hostile_extensions: [] }),
    firstFunder: async (w) => ({ ok: true, w, sigs: 12, long: false, funder: `Payer-of-${w}`, first_at: '2026-11-01T00:00:00.000Z' }),
    historyLength: async (w) => ({ ok: true, w, sigs: 12, long: false }),
    tokenBalances: async (_m, _p, wallets) => ({ ok: true, wallets: wallets.map((w) => ({ w, balance: 0 })) }),
    accountKinds: async (addrs) => ({ ok: true, accounts: addrs.map((a) => ({ a, keypair: true, exists: false, owner: null })) }),
    pumpswapPool: async (pool) => { if (state.fail) throw new Error('rpc down'); return pool === 'PoolG' ? graduatePool : walletPool; },
    lpState: async (_lp, holder) => (holder === 'PumpAuthority' ? { ok: true, mint_supply: '0', holder_balance: '0', pool_balances: [] } : { ok: true, mint_supply: '1000', holder_balance: '1000', pool_balances: [] }),
  };
  const local = structuredClone(cfg);
  local.curve.soldByVenue = { 'pump-fun': 0.07 * SUPPLY }; // Dev and Late between them
  const logger = createLogger({ cg, sol, db, cfg: local, version: { screener: 'test', packet: 6 }, now: clock.now });

  state.rows = [mf('PoolG', 'MintG'), mf('PoolW', 'MintW')];
  state.fail = true;
  const s0 = await logger.tick();
  assert.deepEqual([s0.admitted, s0.errors > 0, db.poolGet('PoolG'), db.poolGet('PoolW')], [0, true, null, null]); // nothing decided on a failed read
  await logger.tick();
  assert.equal(db.poolGet('PoolG'), null); // a second failure: still waiting

  state.fail = false;
  clock.advance(120_000);
  const s1 = await logger.tick();
  assert.deepEqual([s1.admitted, s1.snapshots], [1, 1]);
  assert.deepEqual([db.poolGet('PoolG').admitted, db.poolGet('PoolG').reason], [1, 'graduate']);
  assert.deepEqual([db.poolGet('PoolW').admitted, db.poolGet('PoolW').reason], [0, 'under-floor']);

  const g = screenOf(db, 'PoolG');
  assert.equal(g.status, 'passed'); // $4,500 is enough for a graduate
  assert.deepEqual([g.facts.graduation.traders, g.facts.graduation.holders, g.facts.graduation.complete], [2, 2, true]);
  near(g.facts.graduation.biggest.share, 0.05);
  assert.equal(g.facts.graduation.biggest.is_creator, true);
  assert.equal(g.facts.curve.first_minute_buyers, 1); // taken from the whole-curve read: one call for the curve, not two
  assert.deepEqual(state.tradeCalls.filter((c) => c[0] === 'CurveG').map((c) => c[2]), [cfg.curve.fullPages]);
  assert.equal(state.pnl, 2); // histories are read for the two first-minute buyers (Dev on the curve, one in the pool): this launch is not screened out
});

test('a whole-curve read that is cut short still gets the curve\'s first minute on its own', async () => {
  const { db, state, logger } = world();
  state.curve.add('MintG');
  state.cutCurve = true;
  state.pools = [['PoolG', 'MintG']];
  await logger.tick();
  const g = screenOf(db, 'PoolG');
  assert.equal(g.facts.graduation.complete, false);
  assert.equal(g.facts.curve.read, true);
  assert.equal(g.status, 'unknown'); // the curve check cannot pass on a partial read
});

test('a curve on a launchpad whose sale size we do not know gets its first minute read on its own', async () => {
  const { db, state, logger, count } = world();
  state.curve.add('MintG');
  state.curveDex = 'moonshot'; // nothing says what this curve should have sold, so the whole-curve read cannot be shown to add up
  state.pools = [['PoolG', 'MintG']];
  await logger.tick();
  assert.equal(count('curve_trades'), 2); // the whole curve, then its first minute
  const p = db.snapshotGet('PoolG', 't0').packet;
  assert.equal(p.trades.curve_first.from_full_read, undefined);
  const g = screenOf(db, 'PoolG');
  assert.equal(g.facts.curve.read, true);
  assert.equal(g.facts.graduation.complete, false); // and the holders at graduation stay unproven
  assert.equal(g.status, 'unknown');
});

test('buyers\' histories are not read for a pool its maker can pull', async () => {
  const { db, state, logger } = world();
  state.pools = [['PoolA', 'MintA']];
  await logger.tick();
  assert.equal(state.pnlCalls, 0);
  assert.deepEqual(screenOf(db, 'PoolA').facts.fingerprint.history, { skipped: 'pullable' }); // skipped, never shown as "no veterans"
  assert.equal(db.snapshotGet('PoolA', 't0').packet.buyer_profiles.skipped, 'pullable');
});

test('a curve that ran longer than one request allows is read back in steps, and running out of pages is a cut-short read', async () => {
  const mk = (ageDays, pagesAllowed) => {
    const db = openDb(':memory:');
    const clock = memoryDbClock(T);
    const local = structuredClone(cfg);
    local.curve.fullPages = pagesAllowed;
    local.curve.soldByVenue = { 'pump-fun': 0.06 * SUPPLY }; // Dev in the oldest window, one late buyer in the newest
    const windows = [];
    const curveCreated = T - ageDays * 86_400_000;
    const row = (w, t, amount) => ({ block_timestamp: new Date(t).toISOString(), block_number: 1, tx_from_address: w, kind: 'buy', from_token_address: SOL, to_token_address: 'MintG',
      from_token_amount: '1', to_token_amount: String(amount), volume_in_usd: '70', tx_hash: `${w}-${t}` });
    const cg = {
      calls: () => 0,
      megafilter: async (p) => ({ ok: true, status: 200, body: { data: p.page === 1 ? [{ attributes: { address: 'PoolG', name: 'G / SOL', pool_created_at: new Date(T - 200_000).toISOString(), reserve_in_usd: '40000' },
        relationships: { base_token: { data: { id: 'solana_MintG' } }, quote_token: { data: { id: `solana_${SOL}` } }, dex: { data: { id: 'pumpswap' } } } }] : [] } }),
      poolsMulti: async (_n, addrs) => ({ ok: true, status: 200, body: { data: addrs.map((a) => ({ attributes: { address: a, quote_token_balance: '100', quote_token_price_usd: '150' } })) } }),
      tokenInfo: async () => ({ ok: true, status: 200, body: { data: { attributes: { developer_address: null, mint_authority: 'no', freeze_authority: 'no' } } } }),
      tokenPools: async () => ({ ok: true, status: 200, body: { data: [{ attributes: { address: 'CurveG', pool_created_at: new Date(curveCreated).toISOString() }, relationships: { dex: { data: { id: 'pump-fun' } } } }] } }),
      tradesRange: async (_n, pool, from, to) => {
        if (pool !== 'CurveG') return { rows: [row('PoolBuyer', from * 1000 + 3000, 1_000_000)], pages: 1, truncated: false, error: null };
        if (to - from > 30 * 86_400) return { rows: [], pages: 0, truncated: true, error: 400 }; // what the API does with a longer window
        windows.push(Math.round((to - from) / 86_400));
        const inFirstMinute = from * 1000 <= curveCreated + 1000;
        return { rows: inFirstMinute ? [row('Dev', curveCreated + 1000, 0.05 * SUPPLY), row('Late', T - 300_000, 0.01 * SUPPLY)].filter((r) => Date.parse(r.block_timestamp) >= from * 1000 && Date.parse(r.block_timestamp) <= to * 1000)
          : [row('Late', T - 300_000, 0.01 * SUPPLY)].filter((r) => Date.parse(r.block_timestamp) >= from * 1000 && Date.parse(r.block_timestamp) <= to * 1000), pages: 1, truncated: false, error: null };
      },
      walletPnl: async () => ({ ok: true, status: 200, body: { data: { attributes: { total_realized_pnl_usd: '1', total_unrealized_pnl_usd: '0', total_tokens: 3, token_stats: [] } } } }),
    };
    const sol = {
      mintAccount: async () => ({ ok: true, program: 'token', supply: SUPPLY, decimals: 6, mint_authority: null, freeze_authority: null, extensions: [], hostile_extensions: [] }),
      firstFunder: async (w) => ({ ok: true, w, sigs: 12, long: false, funder: `Payer-of-${w}`, first_at: '2026-11-01T00:00:00.000Z' }),
      historyLength: async (w) => ({ ok: true, w, sigs: 12, long: false }),
      tokenBalances: async (_m, _p, wallets) => ({ ok: true, wallets: wallets.map((w) => ({ w, balance: 0 })) }),
      pumpswapPool: async () => ({ ok: true, index: 0, creator: 'PumpAuthority', creator_keypair: false, lp_mint: 'Lp', lp_supply: '1000', coin_creator: 'Dev', pool_accounts: [] }),
      lpState: async () => ({ ok: true, mint_supply: '0', holder_balance: '0', pool_balances: [] }),
    };
    return { db, windows, logger: createLogger({ cg, sol, db, cfg: local, version: { screener: 'test', packet: 6 }, now: clock.now }) };
  };

  const full = mk(55, 6);
  await full.logger.tick();
  const g = screenOf(full.db, 'PoolG').facts.graduation;
  assert.deepEqual(full.windows, [29, 26]); // two steps back, each within what one request allows
  assert.deepEqual([g.complete, g.traders], [true, 2]);
  assert.equal(screenOf(full.db, 'PoolG').status, 'passed');

  const short = mk(200, 3); // seven windows needed, three pages allowed
  await short.logger.tick();
  const s = screenOf(short.db, 'PoolG');
  assert.equal(s.facts.graduation.complete, false);
  assert.equal(s.facts.curve.read, true); // the curve's first minute is still read on its own
  assert.equal(s.status, 'unknown');
});

test('a curve answer that comes back short is not a whole curve, even when nothing says it was cut', () => {
  // 400 rows, no "more pages" marker, biggest wallet 12%: it looks clean, and only 20% of the supply is accounted for.
  const short = graduate(packet({ first: crowd() }), { rows: [buy('Mid', 0.12 * SUPPLY, 5, -5), buy('Other', 0.08 * SUPPLY, 4, -4)], holders: { net_all: 0.2 * SUPPLY } });
  short.cohort_balances.wallets.push({ w: 'Mid', balance: 0 }, { w: 'Other', balance: 0 });
  const r = run(short);
  assert.deepEqual([r.facts.graduation.read, r.facts.graduation.adds_up, r.facts.graduation.complete], [true, false, false]);
  assert.equal(r.result.checks.curve_holders.state, 'unread');
  assert.equal(r.result.status, 'unknown');

  // A launchpad we have no figure for: readable, can fail, cannot pass.
  const other = graduate(packet({ first: crowd() }), { rows: [buy('Mid', 0.12 * SUPPLY, 5, -5)] });
  other.cohort_balances.wallets.push({ w: 'Mid', balance: 0 });
  other.curve_holders.dex = 'meteora-dbc';
  assert.equal(run(other).facts.graduation.adds_up, null);
  assert.equal(run(other).result.checks.curve_holders.state, 'unread');
  const otherWhale = graduate(packet({ first: crowd() }), { rows: [buy('Whale', 0.4 * SUPPLY, 5, -5)] });
  otherWhale.curve_holders.dex = 'meteora-dbc';
  assert.equal(run(otherWhale).result.checks.curve_holders.state, 'fail');

  // On a partial read the creator's own figure is left empty: its first buy is the oldest trade, the first one lost.
  const cut = graduate(packet({ first: crowd() }), { rows: [buy('Mid', 0.12 * SUPPLY, 5, -5)], truncated: true });
  assert.equal(run(cut).facts.graduation.creator_share, null);
});

test('a pool account that will not read is given up on after three tries, and stored as unread', async () => {
  const db = openDb(':memory:');
  const clock = memoryDbClock(T);
  let reads = 0;
  const cg = {
    calls: () => 0,
    megafilter: async (p) => ({ ok: true, status: 200, body: { data: p.page === 1 ? [{ attributes: { address: 'PoolX', name: 'X / SOL', pool_created_at: new Date(clock.now() - 200_000).toISOString(), reserve_in_usd: '9000' },
      relationships: { base_token: { data: { id: 'solana_MintX' } }, quote_token: { data: { id: `solana_${SOL}` } }, dex: { data: { id: 'pumpswap' } } } }] : [] } }),
    poolsMulti: async (_n, addrs) => ({ ok: true, status: 200, body: { data: addrs.map((a) => ({ attributes: { address: a, quote_token_balance: '30', quote_token_price_usd: '150' } })) } }),
  };
  const sol = { pumpswapPool: async () => { reads++; return { ok: false, error: 'pool layout did not match' }; } };
  const logger = createLogger({ cg, sol, db, cfg: structuredClone(cfg), version: { screener: 'test', packet: 6 }, now: clock.now });
  for (let i = 0; i < 5; i++) { await logger.tick(); clock.advance(120_000); }
  assert.equal(reads, 3);
  assert.deepEqual([db.poolGet('PoolX').admitted, db.poolGet('PoolX').reason], [0, 'maker-unread']);
});

test('whole-curve reads stop at their daily allowance, and the curve is then unread', async () => {
  const { db, state, logger, cfg: local } = world();
  local.curve.pagesPerDay = 2;
  for (let i = 0; i < 2; i++) db.logCall({ at: new Date(T).toISOString(), vendor: 'coingecko', endpoint: 'curve_trades', status: 200 });
  state.curve.add('MintG');
  state.pools = [['PoolG', 'MintG']];
  await logger.tick();
  const g = screenOf(db, 'PoolG');
  assert.equal(g.facts.graduation.read, false);
  assert.equal(g.facts.graduation.error, 'daily-cap');
  assert.equal(g.status, 'unknown');
});

test('an answer from Solana that is too big to hold is a failed read, and is not read to the end', async () => {
  const big = JSON.stringify({ result: { value: 'x'.repeat(5000) } });
  let pulled = 0;
  const streamed = (text, headers = {}) => async () => new Response(new ReadableStream({ pull(c) { pulled++; const piece = text.slice((pulled - 1) * 100, pulled * 100); if (piece) c.enqueue(new TextEncoder().encode(piece)); else c.close(); } }), { status: 200, headers });
  // Within the limit: read whole, from the stream.
  const ok = await createSolana({ rpcUrl: 'http://x', fetchImpl: streamed(big), maxBytes: 10_000 }).rpc('getAccountInfo', ['A']);
  assert.deepEqual(ok, { ok: true, result: { value: 'x'.repeat(5000) } });
  // Past the limit: given up on part-way, whatever the answer said about its own size.
  pulled = 0;
  const cut = await createSolana({ rpcUrl: 'http://x', fetchImpl: streamed(big), maxBytes: 1000 }).rpc('getAccountInfo', ['A']);
  assert.equal(cut.ok, false);
  assert.equal(cut.error, 'too big');
  assert.ok(pulled <= 13, `read ${pulled} pieces of 51`);
  // An answer that says up front it is too big is not read at all.
  pulled = 0;
  const said = await createSolana({ rpcUrl: 'http://x', fetchImpl: streamed(big, { 'content-length': '999999' }), maxBytes: 1000 }).rpc('getAccountInfo', ['A']);
  assert.equal(said.error, 'too big');
  assert.ok(pulled <= 1, `read ${pulled} pieces`); // a stream readies its first piece by itself; none is asked for
  // One call can name a tighter limit than the client's own.
  pulled = 0;
  const tight = await createSolana({ rpcUrl: 'http://x', fetchImpl: streamed(big) }).rpc('getAccountInfo', ['A'], { maxBytes: 500 });
  assert.equal(tight.error, 'too big');
});

test('a pasted address is looked up by an index, as a pool or as a token', () => {
  const db = openDb(':memory:');
  const plan = db.raw.prepare('EXPLAIN QUERY PLAN SELECT pool FROM pools WHERE pool = ?1 OR mint = ?1').all('x').map((r) => r.detail).join(' | ');
  assert.ok(/pools_mint/.test(plan) && !/SCAN/.test(plan), plan);
});
