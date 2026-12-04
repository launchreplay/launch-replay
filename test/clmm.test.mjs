// Raydium concentrated liquidity: who can take the liquidity out of a pool whose providers hold positions over price ranges.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { deriveFacts } from '../src/features.mjs';
import { screen, reasonText } from '../src/screener.mjs';
import { createLogger } from '../src/logger.mjs';
import { createSolana, parseClmmPool, parseClmmPosition, clmmAmounts, RAYDIUM_CLMM_PROGRAM } from '../src/solana.mjs';
import { openDb } from '../src/db.mjs';
import { cfg, packet, crowd, SOL, SUPPLY, POOL, MINT, memoryDbClock } from './helpers.mjs';

const run = (p) => { const facts = deriveFacts(p, cfg); return { facts, result: screen(facts, cfg, 'test') }; };
const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
// Replays the saved answers in order, and fails the test if the reader asks for something else.
const replay = (f, change = (c) => c.body) => {
  let i = 0;
  const sol = createSolana({ rpcUrl: 'http://x', fetchImpl: async (_url, init) => {
    const req = JSON.parse(init.body), c = f.calls[i++];
    assert.equal(req.method, c?.method);
    return { status: 200, json: async () => change(c) };
  } });
  return { sol, asked: () => i };
};

// --- the reader, against real answers from Solana
test('a real pool with one position: the wallet that made the pool holds it, and the money in it is sized', async () => {
  const f = fixture('clmm-one-position');
  const { sol, asked } = replay(f);
  const r = await sol.clmmPool(f.pool, f.mint);
  // Figures read off the chain by hand on 2026-12-04, not produced by this code.
  assert.deepEqual([r.ok, r.liquidity, r.tick, r.tick_spacing, r.decimals], [true, '10361840948562885', -34704, 1, [6, 6]]);
  assert.deepEqual([r.mint0, r.creator_keypair], [f.mint, true]);
  assert.deepEqual([r.positions.count, r.positions.rows[0].tick_lower, r.positions.rows[0].tick_upper, r.positions.rows[0].liquidity, r.positions.sum_liquidity],
    [1, -34704, -30976, '10361840948562885', '10361840948562885']);
  // The pool's maker holds the position's NFT, in its own account.
  assert.deepEqual([r.positions.rows[0].holder, r.positions.rows[0].holder_keypair, r.positions.holders_error], [r.creator, true, null]);
  assert.equal(asked(), 3);
  // The pool's own accounts held 9,989,678,772 tokens and 10,014.40 USDC. The position's worked-out share of each is
  // within a fifth of a percent of that; the difference is fees the pool has collected and not yet paid out.
  const [tokens, usdc] = r.pool_balances.map((b) => b.amount);
  assert.deepEqual([Math.round(tokens), Math.round(usdc * 100) / 100], [9989678772, 10014.4]);
  assert.ok(Math.abs(r.positions.rows[0].money / 1e6 - usdc) / usdc < 0.002);
  assert.ok(Math.abs(r.positions.rows[0].token / 1e6 - tokens) / tokens < 0.002);
  assert.equal(r.positions.sum_money, r.positions.rows[0].money);
});

test('a real pool after its maker took everything out: no liquidity, no positions, and a little money left behind', async () => {
  const f = fixture('clmm-emptied');
  const { sol, asked } = replay(f);
  const r = await sol.clmmPool(f.pool, f.mint);
  assert.deepEqual([r.ok, r.liquidity, r.positions.ok, r.positions.count, r.positions.sum_liquidity, r.positions.sum_money, asked()], [true, '0', true, 0, '0', 0, 3]);
  assert.ok(r.pool_balances.every((b) => typeof b.amount === 'number'));
});

test('the reader trusts nothing it cannot place: wrong program, wrong tag, wrong token, short account', () => {
  const f = fixture('clmm-one-position');
  const value = f.calls[0].body.result.value;
  assert.equal(parseClmmPool(value, f.mint).ok, true);
  assert.equal(parseClmmPool(null, f.mint).error, 'no pool account');
  assert.equal(parseClmmPool({ ...value, owner: 'SomeOtherProgram' }, f.mint).error, 'not a Raydium concentrated-liquidity pool account');
  assert.equal(parseClmmPool(value, 'SomeOtherMint').error, 'pool layout did not match');
  const buf = Buffer.from(value.data[0], 'base64');
  const tagged = Buffer.from(buf); tagged[0] ^= 1;
  assert.equal(parseClmmPool({ ...value, data: [tagged.toString('base64'), 'base64'] }, f.mint).error, 'pool layout did not match');
  assert.equal(parseClmmPool({ ...value, data: [buf.subarray(0, 200).toString('base64'), 'base64'] }, f.mint).error, 'pool account is shorter than expected');
  // A price of zero: the numbers are not where we think they are.
  const odd = Buffer.from(buf); odd.fill(0, 253, 269);
  assert.equal(parseClmmPool({ ...value, data: [odd.toString('base64'), 'base64'] }, f.mint).error, 'pool layout did not match');

  const row = f.calls[1].body.result[0];
  assert.equal(parseClmmPosition(row, f.pool).position, row.pubkey);
  assert.equal(parseClmmPosition(row, 'SomeOtherPool'), null);
  assert.equal(parseClmmPosition({ ...row, account: { ...row.account, owner: 'SomeOtherProgram' } }, f.pool), null);
  assert.equal(parseClmmPosition({ pubkey: row.pubkey, account: { owner: RAYDIUM_CLMM_PROGRAM, data: ['AAAA', 'base64'] } }, f.pool), null);
});

test('a failed list of positions, or a failed last read, is reported and never read as "nobody"', async () => {
  const f = fixture('clmm-one-position');
  // With no positions to ask about, the last read asks for the pool's two token accounts only.
  const vaultsOnly = (c) => ({ result: { ...c.body.result, value: c.body.result.value.slice(0, 2) } });
  const noList = await replay(f, (c) => (c.method === 'getProgramAccounts' ? { error: { code: -32010, message: 'excluded from account secondary indexes' } }
    : c.method === 'getMultipleAccounts' ? vaultsOnly(c) : c.body)).sol.clmmPool(f.pool, f.mint);
  assert.deepEqual([noList.ok, noList.positions.ok, noList.positions.error], [true, false, 'excluded from account secondary indexes']);
  assert.ok(noList.pool_balances.every((b) => typeof b.amount === 'number')); // the pool's money is still read
  const badRow = await replay(f, (c) => (c.method === 'getProgramAccounts' ? { result: [...c.body.result, { pubkey: 'X', account: { owner: RAYDIUM_CLMM_PROGRAM, data: ['AAAA', 'base64'] } }] }
    : c.method === 'getMultipleAccounts' ? vaultsOnly(c) : c.body)).sol.clmmPool(f.pool, f.mint);
  assert.deepEqual([badRow.positions.ok, badRow.positions.error], [false, 'a position could not be read']);
  const noLast = await replay(f, (c) => (c.method === 'getMultipleAccounts' ? { error: { message: 'node is behind' } } : c.body)).sol.clmmPool(f.pool, f.mint);
  assert.deepEqual([noLast.ok, noLast.pool_balances, noLast.balances_error, noLast.positions.holders_error, noLast.positions.rows[0].holder], [true, null, 'node is behind', 'node is behind', null]);
  // The NFT has left the maker's own account: the holder is unknown, never still the maker.
  const moved = await replay(f, (c) => {
    if (c.method !== 'getMultipleAccounts') return c.body;
    const body = structuredClone(c.body);
    for (const v of body.result.value.slice(2)) if (v) v.data.parsed.info.tokenAmount.amount = '0';
    return body;
  }).sol.clmmPool(f.pool, f.mint);
  assert.deepEqual([moved.positions.rows[0].holder, moved.positions.holders_error], [null, null]);
  const down = await createSolana({ rpcUrl: 'http://x', fetchImpl: async () => ({ status: 500, json: async () => null }) }).clmmPool(f.pool, f.mint);
  assert.equal(down.ok, false);
});

test('what a position holds depends on where the price sits against its range', () => {
  const one = (2n ** 64n).toString(); // a price of exactly 1, which is tick 0
  const L = '1000000000000';
  const below = clmmAmounts(L, 100, 200, one), inside = clmmAmounts(L, -100, 100, one), above = clmmAmounts(L, -200, -100, one);
  assert.deepEqual([below.amount1, above.amount0], [0, 0]); // below its range: all the first token. Above it: all the second.
  assert.ok(below.amount0 > 0 && above.amount1 > 0 && inside.amount0 > 0 && inside.amount1 > 0);
  // Symmetric around the price, a position holds the same of each. Worked by hand: L * (1 - 1.0001^-50) = 4,987,272,...
  assert.ok(Math.abs(inside.amount0 - inside.amount1) < 1);
  assert.equal(Math.round(inside.amount0 / 1000), 4_987_272);
  for (const bad of [[L, 100, 100, one], [L, 200, 100, one], ['x', 0, 10, one], [L, 0.5, 10, one], [L, 0, 10, '0']]) assert.equal(clmmAmounts(...bad), null);
});

// --- the check
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const row = (i, money, { holder = null, wallet = true, liquidity = 1000n } = {}) => ({ position: `Pos${i}`, nft_mint: `Nft${i}`, tick_lower: -10, tick_upper: 10,
  liquidity: String(liquidity), money, token: 5, holder, holder_keypair: holder === null ? null : wallet });
function raydium(rows, { inRange = 1000n, quote = 20_000, positions, makerIsWallet = true } = {}) {
  const p = packet({ first: crowd() });
  p.pool.dex = 'raydium-clmm'; p.pool.quote_mint = USDC; p.pool_data.quote_token_price_usd = '1'; p.pool_data.quote_token_balance = String(quote);
  p.pumpswap = null; p.lp = null;
  p.token_pools = { ok: true, pools: [{ address: POOL, dex: 'raydium-clmm', created_at: p.pool.created_at }] };
  p.raydium_clmm = { ok: true, source: 'solana-rpc', creator: 'PoolMaker', creator_keypair: makerIsWallet, mint0: MINT, mint1: USDC, vaults: ['V0', 'V1'], decimals: [6, 6], tick_spacing: 1,
    liquidity: String(inRange), sqrt_price_x64: (2n ** 64n).toString(), tick: 0,
    pool_balances: [{ address: 'V0', mint: MINT, amount: 900_000_000 }, { address: 'V1', mint: USDC, amount: quote }], balances_error: null,
    positions: positions !== undefined ? positions : { ok: true, count: rows.length, sum_money: rows.reduce((s, r) => s + r.money, 0),
      sum_liquidity: rows.reduce((s, r) => s + BigInt(r.liquidity), 0n).toString(), rows, holders_error: null } };
  return p;
}
const check = (p) => run(p).result.checks.liquidity_pullable;

test('the maker holding the pool\'s one position is flagged, and a wallet-made pool has no bonding-curve stage', () => {
  const p = raydium([row(1, 20_000, { holder: 'PoolMaker' })]);
  const { facts, result } = run(p);
  assert.deepEqual([facts.liquidity.kind, facts.liquidity.top_free_share, facts.liquidity.top_free_holder, facts.liquidity.pool_money_onchain_usd], ['positions', 1, 'PoolMaker', 20_000]);
  assert.deepEqual(result.checks.liquidity_pullable, { state: 'fail', reason: 'liquidity-pullable', value: 1, limit: 0.5, holder: 'PoolMaker' });
  assert.match(reasonText(result), /One wallet holds 100.0% of the pool's liquidity and can take it out/);
  // The pool's own account names a wallet that signed for it, and the token's list of pools has no launchpad in it.
  assert.deepEqual([facts.born.route, facts.born.maker, facts.born.maker_is_wallet, facts.curve.expected], ['direct', 'PoolMaker', true, false]);
  assert.equal(result.checks.curve_holders.state, 'na');
  assert.equal(facts.liquidity.maker, 'PoolMaker');
});

test('shares are of the money in the positions, added up per holder, and rounded down', () => {
  const two = raydium([row(1, 6_000, { holder: 'PoolMaker' }), row(2, 5_000, { holder: 'PoolMaker' }), row(3, 9_000)]);
  assert.deepEqual([run(two).facts.liquidity.top_free_share, run(two).facts.liquidity.top_free_positions, check(two).state], [0.55, 2, 'fail']);
  // A big liquidity figure in a range that holds no money counts for nothing.
  const dust = raydium([row(1, 0, { holder: 'PoolMaker', liquidity: 10n ** 20n }), row(2, 20_000)]);
  assert.deepEqual([run(dust).facts.liquidity.top_free_share, run(dust).facts.liquidity.top_free_holder], [1, null]);
  const third = raydium([row(1, 1, { holder: 'PoolMaker' }), row(2, 1), row(3, 1)]);
  assert.ok(run(third).facts.liquidity.top_free_share < 1 / 3 + 1e-9 && run(third).facts.liquidity.top_free_share <= 0.333333333);
  // Positions past the ones kept still count toward the total they are a share of.
  const many = raydium([row(1, 4_000, { holder: 'PoolMaker' })]);
  many.raydium_clmm.positions.count = 30; many.raydium_clmm.positions.sum_money = 10_000;
  assert.equal(run(many).facts.liquidity.top_free_share, 0.4);
});

test('nothing is locked inside the pool on this venue, so the check can fail or stay unread, and cannot pass', () => {
  const spread = check(raydium([row(1, 4_000, { holder: 'PoolMaker' }), row(2, 3_000), row(3, 3_000)]));
  assert.deepEqual([spread.state, spread.note], ['unread', 'Half or more of the liquidity is not locked for good, and we could not tie half of it to one wallet.']);
  const unseen = check(raydium([row(1, 20_000)]));
  assert.deepEqual([unseen.state, /could not see who holds it/.test(unseen.note)], ['unread', true]);
  const program = raydium([row(1, 20_000, { holder: 'PoolMaker', wallet: false })], { makerIsWallet: false });
  assert.deepEqual([check(program).state, /a program, not a wallet/.test(check(program).note)], ['unread', true]);
  assert.deepEqual([run(program).facts.born.route, run(program).facts.curve.expected], ['program', false]);
  const unlisted = check(raydium([row(1, 20_000)], { positions: { ok: false, error: 'timeout' } }));
  assert.deepEqual([unlisted.state, unlisted.note], ['unread', 'Who holds the pool\'s liquidity could not be listed.']);
  // Liquidity, but none of it is money at this price: no share to give.
  const noMoney = raydium([row(1, 0, { holder: 'PoolMaker' })]);
  assert.deepEqual([run(noMoney).facts.liquidity.top_free_share, check(noMoney).state], [null, 'unread']);

  const failed = packet({ first: crowd() });
  failed.pool.dex = 'raydium-clmm'; failed.pumpswap = null; failed.lp = null; failed.raydium_clmm = { ok: false, error: 'timeout' };
  assert.deepEqual([check(failed).state, check(failed).note, run(failed).facts.liquidity.kind], ['unread', 'The pool\'s own account could not be read.', 'positions']);
  // With the pool's own account unread, nobody is named as its maker and the curve question stays open.
  assert.deepEqual([run(failed).facts.born.maker, run(failed).facts.curve.expected], [null, null]);
  // A packet from before this read existed says so the old way.
  const old = packet({ first: crowd() });
  old.pool.dex = 'raydium-clmm'; old.pumpswap = null; old.lp = null;
  assert.deepEqual([check(old).note, run(old).facts.liquidity.kind], ['Not read on this venue yet.', 'tokens']);
});

test('no position holding anything is a pull, unless the pool itself still says it has liquidity', () => {
  const gone = raydium([], { inRange: 0n, quote: 216 });
  const c = check(gone);
  assert.deepEqual([c.state, c.reason, c.left_usd], ['fail', 'liquidity-pulled', 216]);
  assert.match(reasonText(run(gone).result), /liquidity has been taken out/);
  // Positions that are still open but hold nothing say the same.
  assert.equal(check(raydium([row(1, 0, { liquidity: 0n })], { inRange: 0n, quote: 216 })).reason, 'liquidity-pulled');
  // The same empty list with the money still in the pool's own account: the price can sit outside every range, which
  // leaves nothing "in range", and a node that is behind lists no positions. That is not a pull. Nor is unread money.
  const there = raydium([], { inRange: 0n, quote: 20_000 });
  assert.deepEqual([check(there).state, run(there).facts.liquidity.pool_liquidity_zero, run(there).facts.liquidity.positions_read], ['unread', false, false]);
  assert.match(check(there).note, /came back empty/);
  const blind = raydium([], { inRange: 0n, quote: 216 });
  blind.raydium_clmm.pool_balances = null;
  assert.deepEqual([check(blind).state, check(blind).note, run(blind).facts.liquidity.pool_money_onchain_usd], ['unread', 'Who holds the pool\'s liquidity could not be listed.', null]);
  // An empty list from a node that is behind, while the pool says it has liquidity in range: unread, never a pull.
  const odd = raydium([], { inRange: 1000n });
  assert.deepEqual([run(odd).facts.liquidity.positions_read, check(odd).state], [false, 'unread']);
  assert.match(check(odd).note, /came back empty/);
});

// --- through the logger
test('the logger reads a Raydium concentrated-liquidity pool at every look, and puts its maker on record', async () => {
  const T = Date.parse('2026-12-03T10:05:00Z');
  const db = openDb(':memory:');
  const clock = memoryDbClock(T);
  const state = { reads: 0 };
  const mfRow = { attributes: { address: 'PoolR', name: 'MintR / USDC', pool_created_at: new Date(T - 200_000).toISOString(), reserve_in_usd: '40000' },
    relationships: { base_token: { data: { id: 'solana_MintR' } }, quote_token: { data: { id: `solana_${USDC}` } }, dex: { data: { id: 'raydium-clmm' } } } };
  const trade = (w, i) => ({ block_timestamp: new Date(T - 170_000).toISOString(), tx_from_address: w, kind: 'buy', from_token_address: USDC, to_token_address: 'MintR',
    from_token_amount: String(30 + i * 11), to_token_amount: '4000000', volume_in_usd: '50', tx_hash: `${w}-tx` });
  const cg = {
    calls: () => 0,
    megafilter: async (p) => ({ ok: true, status: 200, body: { data: p.page === 1 ? state.megafilter ?? [mfRow] : [] } }),
    poolsMulti: async (_n, addrs) => ({ ok: true, status: 200, body: { data: addrs.map((a) => ({ attributes: { address: a, quote_token_balance: '20000', quote_token_price_usd: '1', fdv_usd: '60000', base_token_price_usd: '0.00006' } })) } }),
    tokenInfo: async () => ({ ok: true, status: 200, body: { data: { attributes: { developer_address: null, mint_authority: 'no', freeze_authority: 'no' } } } }),
    topHolders: async () => ({ ok: true, status: 200, body: { data: { attributes: { holders: [] } } } }),
    tokenPools: async () => ({ ok: true, status: 200, body: { data: [] } }),
    liquidityEvents: async () => { throw new Error('not listed for this venue'); },
    tradesRange: async () => ({ rows: Array.from({ length: 9 }, (_, i) => trade(`W${i}`, i)), pages: 1, truncated: false, error: null }),
  };
  const sol = {
    mintAccount: async () => ({ ok: true, source: 'solana-rpc', program: 'token', supply: SUPPLY, decimals: 6, mint_authority: null, freeze_authority: null, extensions: [], hostile_extensions: [] }),
    firstFunder: async (w) => ({ ok: true, w, sigs: 12, long: false, funder: `Payer-of-${w}`, first_at: '2026-11-01T00:00:00.000Z' }),
    historyLength: async (w) => ({ ok: true, w, sigs: 12, long: false }),
    pumpswapPool: async () => { throw new Error('not a PumpSwap pool'); },
    clmmPool: async (pool, mint, opts) => {
      state.reads++; state.asked = [pool, mint, opts];
      if (state.fail) throw new Error('rpc down');
      return { ok: true, source: 'solana-rpc', creator: 'PoolMaker', creator_keypair: true, mint0: 'MintR', mint1: USDC, vaults: ['V0', 'V1'], decimals: [6, 6], tick_spacing: 1,
        liquidity: '1000', sqrt_price_x64: (2n ** 64n).toString(), tick: 0, pool_balances: [{ address: 'V0', mint: 'MintR', amount: 1 }, { address: 'V1', mint: USDC, amount: 20_000 }], balances_error: null,
        positions: { ok: true, count: 1, sum_money: 2e10, sum_liquidity: '1000', holders_error: null,
          rows: [{ position: 'Pos1', nft_mint: 'Nft1', tick_lower: -10, tick_upper: 10, liquidity: '1000', money: 2e10, token: 1, holder: 'PoolMaker', holder_keypair: true }] } };
    },
    tokenBalances: async (_mint, _program, wallets) => ({ ok: true, wallets: wallets.map((w) => ({ w, balance: 4_000_000 })) }),
  };
  const logger = createLogger({ cg, sol, db, cfg, version: { screener: 'test', packet: 1 }, now: clock.now });
  await logger.tick();
  assert.deepEqual(state.asked, ['PoolR', 'MintR', { holdersFor: cfg.clmm.holdersFor, keep: cfg.clmm.positionsKept }]);
  const t0 = db.snapshotGet('PoolR', 't0').packet;
  assert.equal(t0.raydium_clmm.positions.rows[0].holder, 'PoolMaker');
  const s0 = db.raw.prepare("SELECT status, checks, facts FROM screens WHERE pool = 'PoolR' AND stage = 't0'").get();
  assert.deepEqual([s0.status, JSON.parse(s0.checks).liquidity_pullable.reason, JSON.parse(s0.checks).curve_holders.state], ['flagged', 'liquidity-pullable', 'na']);
  // The maker goes on our own record of who made which pool, as a PumpSwap maker does.
  assert.deepEqual(db.raw.prepare('SELECT pool, maker FROM pool_makers').all().map((r) => ({ ...r })), [{ pool: 'PoolR', maker: 'PoolMaker' }]);
  assert.equal(t0.maker_record.maker, 'PoolMaker');

  // At the 30-minute look the read fails. The look is stored with the failure, and the check is unread.
  state.megafilter = []; state.fail = true;
  clock.advance(31 * 60_000);
  await logger.tick();
  const t30 = db.snapshotGet('PoolR', 't30').packet;
  assert.deepEqual([state.reads, t30.raydium_clmm.ok, t30.errors.raydium_clmm], [2, false, 'rpc down']);
  const s30 = db.raw.prepare("SELECT checks FROM screens WHERE pool = 'PoolR' AND stage = 't30'").get();
  assert.equal(JSON.parse(s30.checks).liquidity_pullable.state, 'unread');
});
