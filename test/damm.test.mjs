// Meteora DAMM v2: who can take the liquidity out of a pool that has positions in place of a liquidity token.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { deriveFacts } from '../src/features.mjs';
import { screen, reasonText } from '../src/screener.mjs';
import { createLogger } from '../src/logger.mjs';
import { createSolana, parseDammV2Pool, parseDammV2Position, dammNftAccount, DAMM_V2_PROGRAM } from '../src/solana.mjs';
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
test('a real pool whose liquidity is all locked for good is read as such, in two reads', async () => {
  const f = fixture('damm-v2-locked');
  const { sol, asked } = replay(f);
  const r = await sol.dammV2Pool(f.pool, f.mint);
  // Figures read off the chain by hand on 2026-12-03, not produced by this code.
  assert.deepEqual([r.ok, r.liquidity, r.permanent_lock, r.total_position, r.fee_mode, r.unowned_liquidity],
    [true, '26711668517195314146860901744', '26711668517195314146860901744', '1', 1, '0']);
  // The pool names the same wallet as its creator that Solana's own parser names as the holder of the first position's NFT.
  assert.deepEqual([r.creator, r.creator_keypair], ['A239uqjSDPrCdPGYTNzewVSgFwqummoRR1omSCfKLiqD', true]);
  assert.deepEqual(r.amounts.map((x) => x.mint), ['AURA7HMWMRn7qrDYGPaN5LcQgXcpVV16ohCEnAebpURe', '3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh']);
  assert.ok(r.amounts.every((x) => /^\d+$/.test(x.raw) && BigInt(x.raw) > 0n));
  assert.deepEqual([r.positions.count, r.positions.sum_unlocked, r.positions.rows[0].permanent], [1, '0', r.liquidity]);
  assert.equal(asked(), 2); // nothing is free to take out, so nobody's holder is looked up
  // A position's address follows from its NFT; so does the account the NFT sits in.
  assert.equal(r.positions.rows[0].position, 'AscRTaP4ahZiikcrW9tddadDrWzEC38zrNUStmtVBXic');
  assert.equal(dammNftAccount('3dBKtA8ZcMyatRHdboejyQGt8PiQUX4PLLBut4LJ2Vk5'), '4KAHqNKsw3Q2rKPn3e9eSnQHeoR9tr6oJ5f2oFKFA5rG');
});

test('a real pool with free positions: the biggest come first and the holders of the top three are named', async () => {
  const f = fixture('damm-v2-free');
  const { sol, asked } = replay(f);
  const r = await sol.dammV2Pool(f.pool, f.mint);
  assert.deepEqual([r.ok, r.liquidity, r.permanent_lock, r.total_position, r.fee_mode], [true, '126868454980537548609061754707853', '24632261441830973163426669659', '249', 0]);
  assert.deepEqual([r.positions.count, r.positions.rows[0].position, r.positions.rows[0].unlocked, r.positions.sum_vested], [5, 'ry1HWCSRC44xGjV7UqmUisEEMVbFuupGb22gFGQL4wA', '124116807463172921765872847550779', '0']);
  assert.equal(asked(), 3);
  assert.deepEqual(r.positions.rows.map((p) => [p.holder, p.holder_keypair]).slice(0, 4), [
    ['Kewh32zffqXCaGufAQhag3BdamAS3FEsAyk9Yq3N2JK', true], ['iaTMcAGABrnBpDg3ebttaJmVCtGGRdB1Pix9SsihPGF', true],
    ['ASTuW2uf5U4b17ADFsKkym7ijVdPAQzoTFaMomHXcrjM', true], [null, null]]);
  const sizes = r.positions.rows.map((p) => BigInt(p.unlocked));
  assert.ok(sizes.every((x, i) => i === 0 || sizes[i - 1] >= x));
  assert.equal(r.amounts.find((x) => x.mint === SOL) !== undefined, true);
});

test('the reader trusts nothing it cannot place: wrong program, wrong tag, wrong token, short account', () => {
  const f = fixture('damm-v2-locked');
  const value = f.calls[0].body.result.value;
  assert.equal(parseDammV2Pool(value, f.mint).ok, true);
  assert.equal(parseDammV2Pool(null, f.mint).error, 'no pool account');
  assert.equal(parseDammV2Pool({ ...value, owner: 'SomeOtherProgram' }, f.mint).error, 'not a Meteora DAMM v2 pool account');
  assert.equal(parseDammV2Pool(value, 'SomeOtherMint').error, 'pool layout did not match');
  const buf = Buffer.from(value.data[0], 'base64');
  const tagged = Buffer.from(buf); tagged[0] ^= 1;
  assert.equal(parseDammV2Pool({ ...value, data: [tagged.toString('base64'), 'base64'] }, f.mint).error, 'pool layout did not match');
  assert.equal(parseDammV2Pool({ ...value, data: [buf.subarray(0, 600).toString('base64'), 'base64'] }, f.mint).error, 'pool account is shorter than expected');
  // More locked than there is: the numbers are not where we think they are.
  const odd = Buffer.from(buf); odd.fill(0, 360, 376);
  assert.equal(parseDammV2Pool({ ...value, data: [odd.toString('base64'), 'base64'] }, f.mint).error, 'pool layout did not match');

  const row = f.calls[1].body.result[0];
  assert.equal(parseDammV2Position(row, f.pool).nft_mint, '3dBKtA8ZcMyatRHdboejyQGt8PiQUX4PLLBut4LJ2Vk5');
  assert.equal(parseDammV2Position(row, 'SomeOtherPool'), null);
  assert.equal(parseDammV2Position({ ...row, account: { ...row.account, owner: 'SomeOtherProgram' } }, f.pool), null);
  assert.equal(parseDammV2Position({ pubkey: row.pubkey, account: { owner: DAMM_V2_PROGRAM, data: ['AAAA', 'base64'] } }, f.pool), null);
});

test('a failed list of positions, or of holders, is reported and never read as "nobody"', async () => {
  const f = fixture('damm-v2-free');
  const noList = await replay(f, (c) => (c.method === 'getProgramAccounts' ? { error: { code: -32010, message: 'excluded from account secondary indexes' } } : c.body)).sol.dammV2Pool(f.pool, f.mint);
  assert.deepEqual([noList.ok, noList.positions.ok, noList.positions.error], [true, false, 'excluded from account secondary indexes']);
  const badRow = await replay(f, (c) => (c.method === 'getProgramAccounts' ? { result: [...c.body.result, { pubkey: 'X', account: { owner: DAMM_V2_PROGRAM, data: ['AAAA', 'base64'] } }] } : c.body)).sol.dammV2Pool(f.pool, f.mint);
  assert.deepEqual([badRow.positions.ok, badRow.positions.error], [false, 'a position could not be read']);
  const noHolders = await replay(f, (c) => (c.method === 'getMultipleAccounts' ? { error: { message: 'node is behind' } } : c.body)).sol.dammV2Pool(f.pool, f.mint);
  assert.deepEqual([noHolders.positions.ok, noHolders.positions.holders_error, noHolders.positions.rows[0].holder], [true, 'node is behind', null]);
  // An NFT that has been moved out of the account it was created in: the holder is unknown, not the old one.
  const moved = await replay(f, (c) => {
    if (c.method !== 'getMultipleAccounts') return c.body;
    const body = structuredClone(c.body);
    body.result.value[0].data.parsed.info.tokenAmount.amount = '0';
    body.result.value[1] = null;
    return body;
  }).sol.dammV2Pool(f.pool, f.mint);
  assert.deepEqual(moved.positions.rows.slice(0, 3).map((p) => p.holder), [null, null, 'ASTuW2uf5U4b17ADFsKkym7ijVdPAQzoTFaMomHXcrjM']);
  const down = await createSolana({ rpcUrl: 'http://x', fetchImpl: async () => ({ status: 500, json: async () => null }) }).dammV2Pool(f.pool, f.mint);
  assert.equal(down.ok, false);
});

test('a pool with no liquidity left is read in one go', async () => {
  const f = fixture('damm-v2-locked');
  const { sol, asked } = replay(f, (c) => {
    const body = structuredClone(c.body);
    const buf = Buffer.from(body.result.value.data[0], 'base64');
    buf.fill(0, 360, 376); buf.fill(0, 552, 568);
    body.result.value.data[0] = buf.toString('base64');
    return body;
  });
  const r = await sol.dammV2Pool(f.pool, f.mint);
  assert.deepEqual([r.ok, r.liquidity, r.positions, asked()], [true, '0', null, 1]);
});

// --- the check
const L = 1_000_000n;
const row = (i, unlocked, { vested = 0n, permanent = 0n, holder = null, wallet = true } = {}) => ({ position: `Pos${i}`, nft_mint: `Nft${i}`,
  unlocked: String(unlocked), vested: String(vested), permanent: String(permanent), holder, holder_keypair: holder === null ? null : wallet });
function meteora(rows, { liquidity = L, locked = rows ? rows.reduce((s, r) => s + BigInt(r.permanent), 0n) : 0n, quoteRaw = '100000000000', positions } = {}) {
  const p = packet({ first: crowd() });
  p.pool.dex = 'meteora-damm-v2'; p.pumpswap = null; p.lp = null;
  const sum = (k) => rows.reduce((s, r) => s + BigInt(r[k]), 0n).toString();
  p.damm_v2 = { ok: true, source: 'solana-rpc', creator: 'PoolMaker', creator_keypair: true, liquidity: String(liquidity), permanent_lock: String(locked), total_position: String(rows?.length ?? 0),
    amounts: [{ mint: SOL, raw: quoteRaw }, { mint: MINT, raw: '900000000000000' }],
    positions: positions !== undefined ? positions : { ok: true, count: rows.length, sum_unlocked: sum('unlocked'), sum_vested: sum('vested'), sum_permanent: sum('permanent'), rows, holders_error: null } };
  return p;
}
const check = (p) => run(p).result.checks.liquidity_pullable;

test('one wallet holding a free position worth half the pool or more is flagged', () => {
  const p = meteora([row(1, L, { holder: 'PoolMaker' })]);
  const { facts, result } = run(p);
  assert.deepEqual([facts.liquidity.kind, facts.liquidity.locked_share, facts.liquidity.top_free_share, facts.liquidity.top_free_holder], ['positions', 0, 1, 'PoolMaker']);
  assert.deepEqual(result.checks.liquidity_pullable, { state: 'fail', reason: 'liquidity-pullable', value: 1, limit: 0.5, holder: 'PoolMaker' });
  assert.equal(result.status, 'flagged');
  assert.match(reasonText(result), /One wallet holds 100.0% of the pool's liquidity and can take it out/);
  // Exactly half free in one wallet's hands is at the line, so it fails; the other half being locked does not save it.
  assert.equal(check(meteora([row(1, L / 2n, { holder: 'PoolMaker' }), row(2, 0n, { permanent: L / 2n })])).state, 'fail');
});

test('more than half locked for good passes, because nobody can take out half', () => {
  const locked = check(meteora([row(1, 0n, { permanent: L })]));
  assert.deepEqual([locked.state, locked.value], ['pass', 1]);
  assert.equal(check(meteora([row(1, 400_000n, { holder: 'PoolMaker' }), row(2, 0n, { permanent: 600_000n })])).state, 'pass');
  // The pool account alone settles it, so a failed list of positions does not take the pass away.
  assert.equal(check(meteora([row(1, 0n, { permanent: L })], { positions: { ok: false, error: 'timeout' } })).state, 'pass');
});

test('two free positions held by one wallet are added up', () => {
  const p = meteora([row(1, 300_000n, { holder: 'PoolMaker' }), row(2, 300_000n, { holder: 'PoolMaker' }), row(3, 0n, { permanent: 400_000n })]);
  assert.deepEqual([run(p).facts.liquidity.top_free_share, run(p).facts.liquidity.top_free_positions], [0.6, 2]);
  assert.equal(check(p).state, 'fail');
  // Held by two different wallets, neither can take out half. That is not a pass: the two can be one person.
  const two = meteora([row(1, 300_000n, { holder: 'A' }), row(2, 300_000n, { holder: 'B' }), row(3, 0n, { permanent: 400_000n })]);
  assert.deepEqual([check(two).state, run(two).facts.liquidity.top_free_share], ['unread', 0.3]);
});

test('what we cannot see is unread: a failed read, an unlisted pool, a holder we do not know, a program, a timer', () => {
  const failed = packet({ first: crowd() });
  failed.pool.dex = 'meteora-damm-v2'; failed.pumpswap = null; failed.lp = null; failed.damm_v2 = { ok: false, error: 'timeout' };
  assert.deepEqual([check(failed).state, check(failed).note, run(failed).result.status], ['unread', 'The pool\'s own account could not be read.', 'unknown']);
  const unlisted = check(meteora([row(1, L)], { positions: { ok: false, error: 'timeout' } }));
  assert.deepEqual([unlisted.state, unlisted.note], ['unread', 'Who holds the pool\'s liquidity could not be listed.']);
  assert.deepEqual([check(meteora([row(1, L)])).state, /could not see who holds it/.test(check(meteora([row(1, L)])).note)], ['unread', true]);
  const locker = check(meteora([row(1, L, { holder: 'LockerProgram', wallet: false })]));
  assert.deepEqual([locker.state, /a program, not a wallet/.test(locker.note)], ['unread', true]);
  // Locked on a timer: it cannot be taken out today, and it is not locked for good either.
  const timer = meteora([row(1, 0n, { vested: L, holder: 'PoolMaker' })]);
  assert.deepEqual([check(timer).state, run(timer).facts.liquidity.timed_share, run(timer).facts.liquidity.top_free_share], ['unread', 1, 0]);
  assert.equal(run(timer).result.status, 'unknown');
  // A packet from before this read existed has no DAMM v2 part at all, and says so the old way.
  const old = packet({ first: crowd() });
  old.pool.dex = 'meteora-damm-v2'; old.pumpswap = null; old.lp = null;
  assert.equal(check(old).note, 'Not read on this venue yet.');
  assert.equal(run(old).facts.liquidity.kind, 'tokens');
});

test('a pool with no liquidity left is flagged as pulled', () => {
  const p = meteora([], { liquidity: 0n, positions: null, quoteRaw: '1456' });
  const c = check(p);
  assert.deepEqual([c.state, c.reason], ['fail', 'liquidity-pulled']);
  assert.ok(c.left_usd < 0.01);
  assert.match(reasonText(run(p).result), /liquidity has been taken out/);
});

test('positions that add up to more than the pool said are divided by their own total', () => {
  // Somebody added liquidity between our two reads. The wallet that had all of it now has two thirds.
  const p = meteora([row(1, L, { holder: 'PoolMaker' }), row(2, 500_000n, { holder: 'Other' })]);
  assert.equal(Math.round(run(p).facts.liquidity.top_free_share * 1000), 667);
});

test('the pool maker taking liquidity out is a pull, and the money left comes from the pool account', () => {
  const p = meteora([row(1, 0n, { permanent: L })]); // 100 SOL left, at $150
  p.stage = 't30';
  p.liquidity_events = { ok: true, more: false, rows: [{ t: '2026-12-03T10:07:00Z', w: 'PoolMaker', kind: 'remove', q: '400', usd: '120000' }] };
  const { facts, result } = run(p);
  assert.deepEqual([facts.liquidity.maker, facts.liquidity.removed_by_maker, facts.liquidity.removed_share, facts.liquidity.pool_money_onchain_usd], ['PoolMaker', true, 0.8, 15000]);
  assert.deepEqual([result.checks.liquidity_pullable.state, result.checks.liquidity_pullable.reason, result.checks.liquidity_pullable.by_maker], ['fail', 'liquidity-pulled', true]);
  // Somebody else taking out most of it counts too.
  p.liquidity_events.rows[0].w = 'SomeoneElse';
  assert.equal(check(p).reason, 'liquidity-pulled');
  p.liquidity_events.rows[0].q = '5';
  assert.equal(check(p).state, 'pass');
});

test('locked for good is only a pass while the money is still there', () => {
  // The maker locked a tenth, took the rest out before we looked, and what is left reads as "all locked".
  const drained = check(meteora([row(1, 0n, { permanent: L })], { quoteRaw: '2000000000' })); // 2 SOL, $300
  assert.deepEqual([drained.state, drained.left_usd], ['unread', 300]);
  assert.match(drained.note, /little money/);
  // An older pool that keeps no count of what it holds: locked, but the money is unread, so no pass.
  const blind = meteora([row(1, 0n, { permanent: L })]);
  blind.damm_v2.amounts = null;
  assert.deepEqual([check(blind).state, run(blind).facts.liquidity.pool_money_onchain_usd], ['unread', null]);
  // Exactly half locked is not "more than half".
  const half = meteora([row(1, 250_000n, { holder: 'A' }), row(2, 250_000n, { holder: 'B' }), row(3, 0n, { permanent: 500_000n })]);
  assert.deepEqual([run(half).facts.liquidity.locked_share, check(half).state], [0.5, 'unread']);
  assert.equal(check(half).note, 'Half or more of the liquidity is not locked for good, and we could not tie half of it to one wallet.');
});

test('a share just under half is never rounded up to half', () => {
  const big = 2n ** 80n + 2n;
  const p = meteora([row(1, 2n ** 79n, { holder: 'PoolMaker' }), row(2, big - 2n ** 79n, { holder: 'Other', wallet: false })], { liquidity: big });
  // The other holder, a program, has a hair more than half; the wallet has a hair less.
  assert.ok(run(p).facts.liquidity.top_free_share >= 0.5);
  assert.equal(run(p).facts.liquidity.top_free_holder, 'Other');
  const alone = meteora([row(1, 2n ** 79n, { holder: 'PoolMaker' }), row(2, 0n, { vested: big - 2n ** 79n })], { liquidity: big });
  assert.ok(run(alone).facts.liquidity.top_free_share < 0.5);
  assert.equal(check(alone).state, 'unread');
});

test('a pool that folds its fees back in is empty once only the unowned sliver is left', () => {
  const dead = (100n << 64n);
  const p = meteora([], { liquidity: dead, positions: null, quoteRaw: '900' });
  p.damm_v2.fee_mode = 2; p.damm_v2.unowned_liquidity = dead.toString();
  assert.deepEqual([run(p).facts.liquidity.pool_liquidity_zero, check(p).state, check(p).reason], [true, 'fail', 'liquidity-pulled']);
  // The pool says it has liquidity and the list of positions is empty: a list we cannot use, never a pull.
  for (const rows of [[], [row(1, 0n)]]) {
    const odd = meteora(rows, { liquidity: L });
    assert.deepEqual([run(odd).facts.liquidity.pool_liquidity_zero, run(odd).facts.liquidity.positions_read, check(odd).state], [false, false, 'unread']);
    assert.match(check(odd).note, /came back empty/);
  }
});

test('the money side is found whichever slot it sits in, with its own decimals', () => {
  const p = meteora([row(1, 0n, { permanent: L })]);
  const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
  p.pool.quote_mint = USDC; p.pool_data.quote_token_price_usd = '1';
  p.damm_v2.amounts = [{ mint: MINT, raw: '900000000000000' }, { mint: USDC, raw: '25000000000' }]; // 25,000 USDC, six decimals
  assert.equal(run(p).facts.liquidity.pool_money_onchain_usd, 25000);
});

// --- through the logger
test('the logger reads a Meteora DAMM v2 pool at every look and stores what it read', async () => {
  const T = Date.parse('2026-12-03T10:05:00Z');
  const db = openDb(':memory:');
  const clock = memoryDbClock(T);
  const state = { reads: 0, positions: { ok: true, count: 1, sum_unlocked: '1000', sum_vested: '0', sum_permanent: '0', holders_error: null,
    rows: [{ position: 'Pos1', nft_mint: 'Nft1', unlocked: '1000', vested: '0', permanent: '0', holder: 'PoolMaker', holder_keypair: true }] } };
  const row = { attributes: { address: 'PoolM', name: 'MintM / SOL', pool_created_at: new Date(T - 200_000).toISOString(), reserve_in_usd: '40000' },
    relationships: { base_token: { data: { id: 'solana_MintM' } }, quote_token: { data: { id: `solana_${SOL}` } }, dex: { data: { id: 'meteora-damm-v2' } } } };
  const trade = (w, i) => ({ block_timestamp: new Date(T - 170_000).toISOString(), tx_from_address: w, kind: 'buy', from_token_address: SOL, to_token_address: 'MintM',
    from_token_amount: String(0.3 + i * 0.11), to_token_amount: '4000000', volume_in_usd: '50', tx_hash: `${w}-tx` });
  const cg = {
    calls: () => 0,
    megafilter: async (p) => ({ ok: true, status: 200, body: { data: p.page === 1 ? state.megafilter ?? [row] : [] } }),
    poolsMulti: async (_n, addrs) => ({ ok: true, status: 200, body: { data: addrs.map((a) => ({ attributes: { address: a, quote_token_balance: '100', quote_token_price_usd: '150', fdv_usd: '60000', base_token_price_usd: '0.00006' } })) } }),
    tokenInfo: async () => ({ ok: true, status: 200, body: { data: { attributes: { developer_address: 'Creator', mint_authority: 'no', freeze_authority: 'no' } } } }),
    topHolders: async () => ({ ok: true, status: 200, body: { data: { attributes: { holders: [] } } } }),
    tokenPools: async () => ({ ok: true, status: 200, body: { data: [] } }),
    liquidityEvents: async () => ({ ok: true, status: 200, body: { data: [] } }),
    tradesRange: async () => ({ rows: Array.from({ length: 9 }, (_, i) => trade(`W${i}`, i)), pages: 1, truncated: false, error: null }),
  };
  const sol = {
    mintAccount: async () => ({ ok: true, source: 'solana-rpc', program: 'token', supply: SUPPLY, decimals: 6, mint_authority: null, freeze_authority: null, extensions: [], hostile_extensions: [] }),
    firstFunder: async (w) => ({ ok: true, w, sigs: 12, long: false, funder: `Payer-of-${w}`, first_at: '2026-11-01T00:00:00.000Z' }),
    historyLength: async (w) => ({ ok: true, w, sigs: 12, long: false }),
    pumpswapPool: async () => { throw new Error('not a PumpSwap pool'); },
    dammV2Pool: async (pool, mint, opts) => {
      state.reads++; state.asked = [pool, mint, opts];
      if (state.fail) throw new Error('rpc down');
      return { ok: true, source: 'solana-rpc', creator: 'PoolMaker', creator_keypair: true, liquidity: '1000', permanent_lock: '0', total_position: '1',
        amounts: [{ mint: SOL, raw: '100000000000' }, { mint: 'MintM', raw: '1' }], positions: state.positions };
    },
    tokenBalances: async (_mint, _program, wallets) => ({ ok: true, wallets: wallets.map((w) => ({ w, balance: 4_000_000 })) }),
  };
  const logger = createLogger({ cg, sol, db, cfg, version: { screener: 'test', packet: 1 }, now: clock.now });
  await logger.tick();
  assert.deepEqual(state.asked, ['PoolM', 'MintM', { holdersFor: cfg.dammV2.holdersFor, keep: cfg.dammV2.positionsKept }]);
  const t0 = db.snapshotGet('PoolM', 't0').packet;
  assert.equal(t0.damm_v2.positions.rows[0].holder, 'PoolMaker');
  const s0 = db.raw.prepare("SELECT status, checks FROM screens WHERE pool = 'PoolM' AND stage = 't0'").get();
  assert.deepEqual([s0.status, JSON.parse(s0.checks).liquidity_pullable.reason], ['flagged', 'liquidity-pullable']);

  // At the 30-minute look the read fails. The look is stored with the failure, and the check is unread.
  state.megafilter = []; state.fail = true;
  clock.advance(31 * 60_000);
  await logger.tick();
  const t30 = db.snapshotGet('PoolM', 't30').packet;
  assert.deepEqual([state.reads, t30.damm_v2.ok, t30.errors.damm_v2], [2, false, 'rpc down']);
  const s30 = db.raw.prepare("SELECT checks FROM screens WHERE pool = 'PoolM' AND stage = 't30'").get();
  assert.equal(JSON.parse(s30.checks).liquidity_pullable.state, 'unread');
});
