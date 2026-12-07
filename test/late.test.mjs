// A late read: the same checks, made when someone asks about a token that never had a look.
// Made-up data throughout. No real token, wallet or price appears here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.mjs';
import { createLogger } from '../src/logger.mjs';
import { createLate, judgeLate, removalsCount, lateRules, lateDoc, graduationPool, LATE_NOTES, ADDRESS } from '../src/late.mjs';
import { deriveFacts } from '../src/features.mjs';
import { screen } from '../src/screener.mjs';
import { cfg, SOL, SUPPLY, CREATED, packet, crowd, buy, memoryDbClock } from './helpers.mjs';

const T = Date.parse('2026-12-10T12:00:00Z');
const WEEK_AGO = '2026-12-03T12:00:00Z';
const after = (iso, min) => new Date(Date.parse(iso) + min * 60_000).toISOString();
// Addresses in the shape of real ones: 40 letters from the base58 set.
const addr = (tag) => (tag + 'x'.repeat(40)).slice(0, 40);
const TOKEN = addr('TokenA'), PAIR = addr('PairA'), BIG = addr('PairBig'), ODD = addr('PairXdd'), CURVE = addr('Curve'), OTHER = addr('Xther');
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const rel = (mint, quote, dex) => ({ base_token: { data: { id: `solana_${mint}` } }, quote_token: { data: { id: `solana_${quote}` } }, dex: { data: { id: dex } } });
const poolRow = (address, mint, dex, created, reserve, quote = SOL) => ({ attributes: { address, name: 'TOK / SOL', pool_created_at: created, reserve_in_usd: String(reserve) }, relationships: rel(mint, quote, dex) });
const multiRow = (address, mint, dex, sol, created = WEEK_AGO, quote = SOL) => ({ attributes: { address, name: 'TOK / SOL', pool_created_at: created, reserve_in_usd: String(sol * 300),
  quote_token_balance: String(sol), quote_token_price_usd: '150', fdv_usd: '60000', base_token_price_usd: '0.00006' }, relationships: rel(mint, quote, dex) });
const trade = (w, base, quote, mint, t) => ({ block_timestamp: t, tx_from_address: w, kind: 'buy', from_token_address: SOL, to_token_address: mint,
  from_token_amount: String(quote), to_token_amount: String(base), volume_in_usd: '50', tx_hash: `${w}-${t}` });

function world() {
  const db = openDb(':memory:');
  const clock = memoryDbClock(T);
  const calls = [];
  let n = 0;
  const state = { pools: new Map(), multi: new Map(), poolsStatus: null, multiStatus: null, snapshots: [], packets: [], traces: [], asked: [] };
  const hit = (name, ...a) => { n++; calls.push([name, ...a]); };
  const cg = {
    calls: () => state.used ?? n,
    tokenPools: async (_net, mint) => { hit('pools', mint); if (state.poolsStatus !== null) return { ok: false, status: state.poolsStatus, body: null }; const rows = state.pools.get(mint); return rows ? { ok: true, status: 200, body: { data: rows } } : { ok: false, status: 404, body: null }; },
    poolsMulti: async (_net, addrs) => { hit('multi', ...addrs); if (state.multiStatus !== null) return { ok: false, status: state.multiStatus, body: null }; return { ok: true, status: 200, body: { data: addrs.filter((a) => state.multi.has(a)).map((a) => state.multi.get(a)) } }; },
    tokenInfo: async () => { hit('info'); return { ok: true, status: 200, body: { data: { attributes: { name: 'Tok', symbol: 'TOK', coingecko_coin_id: null, mint_authority: 'no', freeze_authority: 'no', holders: { count: 321, distribution_percentage: { top_10: '45.0' } }, image_url: 'https://assets.geckoterminal.com/abc/tok.png' } } } }; },
    topHolders: async () => { hit('holders'); return { ok: true, status: 200, body: { data: { attributes: { holders: [] } } } }; },
    liquidityEvents: async () => { hit('events'); return { ok: true, status: 200, body: { data: [] } }; },
    walletPnl: async () => { hit('wallet_pnl'); return { ok: false, status: 500, body: null }; },
    ohlcv: async (_net, pool, tf, p) => { hit('ohlcv', pool, p.before_timestamp); const c = Math.floor(Date.parse(WEEK_AGO) / 1000); return { ok: true, status: 200, body: { data: { attributes: { ohlcv_list: [[c + 120, 1, 2, 1, 2, 50], [c + 60, 1, 1, 1, 1, 40], [c + 86_400, 9, 9, 9, 9, 1]] } } } }; },
    tradesRange: async (_net, pool, from, to, opts = {}) => {
      hit('trades', pool, from, to, opts.endpoint ?? 'trades_range', opts.maxPages ?? null);
      const rows = Array.from({ length: 9 }, (_, i) => trade(`W${i}`, 4_000_000, 0.3 + i * 0.11, TOKEN, new Date(from * 1000 + 30_000).toISOString()));
      return { rows, pages: 1, truncated: false, error: null };
    },
  };
  const sol = {
    mintAccount: async () => ({ ok: true, source: 'solana-rpc', program: 'token', supply: SUPPLY, decimals: 6, mint_authority: null, freeze_authority: null, extensions: [], hostile_extensions: [] }),
    firstFunder: async (w, limit, late) => { state.traces.push([w, limit, late ?? null]); return { ok: true, w, sigs: 12, long: false, funder: state.onePayer ?? `Payer-of-${w}`, first_at: '2026-11-01T00:00:00.000Z' }; },
    historyLength: async (w) => ({ ok: true, w, sigs: state.payerBusy ? 1000 : 12, long: !!state.payerBusy }),
    pumpswapPool: async () => ({ ok: true, index: 1, creator: 'Maker', creator_keypair: true, lp_mint: 'Lp', lp_supply: '1000', coin_creator: null }),
    lpState: async () => ({ ok: true, mint_supply: '0', holder_balance: '0', pool_balances: [{ mint: SOL, amount: 100 }] }),
    tokenBalances: async (_mint, _program, wallets) => ({ ok: true, wallets: wallets.map((w, i) => ({ w, balance: i < 2 ? 4_000_000 : 0 })) }),
    accountKinds: async () => ({ ok: true, accounts: [] }),
  };
  // What the record is asked, and as of when.
  for (const name of ['sameName', 'makerRecord', 'operatorsAmong']) { const real = db[name]; db[name] = (...a) => { state.asked.push([name, a[a.length - 1]]); return real(...a); }; }
  const version = { screener: 'test', packet: 1 };
  const real = createLogger({ cg, sol, db, cfg, version, now: clock.now });
  // The logger's own snapshot, with what it was asked for written down.
  const logger = { ...real, snapshot: async (...a) => { state.snapshots.push(a); const p = await real.snapshot(...a); state.packets.push(p); return p; } };
  const late = createLate({ cg, sol, db, cfg, version, logger, now: clock.now });
  // One token with three pools: its first, a later one that now holds more, and one priced in something else.
  state.pools.set(TOKEN, [poolRow(BIG, TOKEN, 'pumpswap', after(WEEK_AGO, 1440), 90_000), poolRow(PAIR, TOKEN, 'pumpswap', WEEK_AGO, 30_000), poolRow(ODD, TOKEN, 'pumpswap', after(WEEK_AGO, 120), 900_000, OTHER)]);
  state.multi.set(PAIR, multiRow(PAIR, TOKEN, 'pumpswap', 100)).set(BIG, multiRow(BIG, TOKEN, 'pumpswap', 300, after(WEEK_AGO, 1440)));
  return { db, clock, calls, state, late, cg, real };
}
const FIRST_BUYER_CHECKS = ['early_buyers', 'creator_bought', 'copy_paste_buyers', 'linked_buyers'];

test('the made-up addresses have the shape of real ones', () => {
  for (const a of [TOKEN, PAIR, BIG, ODD, CURVE, OTHER]) assert.match(a, ADDRESS);
});

test('a pasted token is read through the same checks, in its first pool', async () => {
  const { db, late, state, calls } = world();
  assert.equal(late.find(TOKEN), null);
  const r = await late.read(TOKEN);
  assert.equal(r.state, 'done');
  assert.equal(r.pool, PAIR); // the first pool priced in real money, not the one holding the most now
  const d = r.look;
  assert.equal(d.late, true);
  assert.equal(d.mint, TOKEN);
  assert.equal(d.name, 'TOK');
  assert.equal(d.pools_listed, 3);
  assert.equal(d.list_full, false);
  assert.equal(d.launch_pool, true);
  assert.equal(d.first_pool, 'yes');
  assert.equal(d.asked_pool, false);
  assert.equal(d.other_pool, BIG); // and the page can say a later pool holds more
  assert.deepEqual(d.outcomes, []);
  assert.equal(d.image, 'https://assets.geckoterminal.com/abc/tok.png');
  const l = d.looks[0];
  assert.equal(l.stage, 'late');
  assert.equal(l.money, 15_000);
  assert.equal(l.early_buyers, 9);
  assert.equal(l.still_holding, 2); // what the first-minute buyers hold today
  assert.equal(l.holders, 321);
  assert.equal(l.top10, 0.45);
  assert.equal(Math.round(l.min), 7 * 1440);
  assert.equal(Object.keys(l.checks).length, 9);
  assert.equal(l.checks.early_buyers.state, 'pass'); // in its first pool the first-buyer checks stand
  assert.equal(d.tape.length, 9);
  // The first hour's candles only: the row from a day later is left out. `to` is the second the candles were asked
  // up to, 62 minutes in: a minute with no candle before then had no trade.
  assert.deepEqual(d.candles, [{ series: 'm1', to: Date.parse(WEEK_AGO) / 1000 + 62 * 60, rows: [[Date.parse(WEEK_AGO) / 1000 + 60, 1, 1], [Date.parse(WEEK_AGO) / 1000 + 120, 1, 2]] }]);

  // It reads what a first look reads, with its differences.
  const [ref, stage, , , opts] = state.snapshots[0];
  assert.equal(stage, 'late');
  assert.equal(ref.pool, PAIR);
  assert.equal(opts.curvePages, cfg.late.curvePages);
  assert.equal(opts.traceBudgetMs, cfg.late.traceBudgetMs);
  assert.equal(calls.filter((c) => c[0] === 'wallet_pnl').length, 0); // no trading histories from after the launch
  assert.equal(calls.filter((c) => c[0] === 'pools').length, 1); // the list of pools is read once, not again by the snapshot
  const twoMinutesIn = Date.parse(WEEK_AGO) / 1000 + cfg.snapshot.firstWindowSec + 60;
  assert.ok(state.traces.length > 0);
  for (const [w, , lateOpt] of state.traces) {
    assert.equal(lateOpt.asOf, twoMinutesIn); // each wallet as it stood two minutes in
    assert.equal(db.funderGet(w), null); // and that answer is not kept for the first looks to use
  }
  // The record is asked what it knew two minutes in, never what it has learned since.
  assert.deepEqual(new Set(state.asked.map((a) => a[0])), new Set(['sameName', 'makerRecord', 'operatorsAmong']));
  for (const [name, at] of state.asked) assert.equal(at, new Date(twoMinutesIn * 1000).toISOString(), name);

  // Kept apart from the looks: nothing graded, nothing on the board.
  for (const table of ['screens', 'snapshots', 'pools', 'first_buyers', 'pool_makers', 'pulls', 'funders']) assert.equal(db.raw.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n, 0, table);

  // Found again by token or by pool, with no network.
  const before = calls.length;
  for (const a of [TOKEN, PAIR]) { const f = late.find(a); assert.equal(f.state, 'done'); assert.equal(f.fresh, true); assert.equal(f.look.pool, PAIR); assert.equal(f.look.facts, undefined); }
  assert.equal(calls.length, before);
});

test('a second late read is added to the first, and an old one is no longer fresh', async () => {
  const { late, clock } = world();
  await late.read(TOKEN);
  clock.advance((cfg.late.refreshHours + 1) * 3_600_000);
  assert.equal(late.find(TOKEN).fresh, false);
  const r = await late.read(TOKEN);
  assert.equal(r.look.looks.length, 2);
  assert.ok(r.look.looks[0].at < r.look.looks[1].at);
  assert.equal(late.find(TOKEN).fresh, true);
});

test('a pasted pool is read as that pool, and its first buyers only count if it is the token\'s first', async () => {
  const { late } = world();
  // A later pool of the token: read, but whoever traded in its first minute did not buy the launch.
  const r = await late.read(BIG);
  assert.equal(r.state, 'done');
  assert.equal(r.pool, BIG);
  assert.equal(r.look.asked_pool, true);
  assert.equal(r.look.launch_pool, false);
  assert.equal(r.look.first_pool, 'no'); // an older pool of the token is on the list
  assert.equal(r.look.mint, TOKEN);
  assert.equal(r.look.other_pool, null);
  // The money shown is the look's own Solana read when it has one (this test's node answers 100 SOL at $150 for every
  // pool), ahead of CoinGecko's figure (300 SOL here), which only moves when a pool trades.
  assert.equal(r.look.looks[0].money, 15_000);
  for (const k of FIRST_BUYER_CHECKS) assert.deepEqual(r.look.looks[0].checks[k], { state: 'unread', value: null, limit: null, note: LATE_NOTES.notFirstPool, reason: null }, k);
  assert.notEqual(r.look.status, 'passed');
  // Found again by that pool's address. Pasting the token is a different question, and is not answered with this pool.
  assert.equal(late.find(BIG).pool, BIG);
  assert.equal(late.find(TOKEN), null);
  // The first pool, pasted by its own address: the same as pasting the token.
  const first = await late.read(PAIR);
  assert.equal(first.look.launch_pool, true);
  assert.equal(first.look.looks[0].checks.early_buyers.state, 'pass');
});

test('a pasted pool that is not on the token\'s list of pools is still read', async () => {
  const { late, state } = world();
  const far = addr('PairFar');
  state.multi.set(far, multiRow(far, TOKEN, 'pumpswap', 80, after(WEEK_AGO, 600)));
  const r = await late.read(far);
  assert.equal(r.state, 'done');
  assert.equal(r.pool, far);
  assert.equal(r.look.launch_pool, false);
  assert.equal(r.look.first_pool, 'no');
  // Older than every pool on the list, and not on it: the list cannot say it is the first, or that it is not.
  const old = addr('PairAged');
  state.multi.set(old, multiRow(old, TOKEN, 'pumpswap', 80, after(WEEK_AGO, -600)));
  const o = await late.read(old);
  assert.equal(o.look.launch_pool, false);
  assert.equal(o.look.first_pool, 'unknown');
  for (const k of FIRST_BUYER_CHECKS) assert.equal(o.look.looks[0].checks[k].note, LATE_NOTES.notFirstPool, k);
});

test('with a full list of pools the first one cannot be told, so the biggest is read and first buyers are left unread', async () => {
  const { late, state } = world();
  // Twenty pools listed: older ones may be missing from the list.
  const many = Array.from({ length: 20 }, (_, i) => poolRow(addr(`Pair${'abcdefghijkmnpqrstuv'[i]}`), TOKEN, 'pumpswap', after(WEEK_AGO, i), 1_000 + i));
  many[7] = poolRow(BIG, TOKEN, 'pumpswap', after(WEEK_AGO, 7), 500_000);
  state.pools.set(TOKEN, many);
  const r = await late.read(TOKEN);
  assert.equal(r.pool, BIG);
  assert.equal(r.look.list_full, true);
  assert.equal(r.look.launch_pool, false);
  assert.equal(r.look.first_pool, 'no'); // seven older pools are on the list
  assert.equal(r.look.other_pool, null);
  for (const k of FIRST_BUYER_CHECKS) assert.equal(r.look.looks[0].checks[k].note, LATE_NOTES.notFirstPool, k);
});

test('a token that launched against another coin has a first pool that cannot be read, and its first buyers are there', async () => {
  const { late, state } = world();
  // Its first pool is priced in some other coin. The SOL pool came an hour later.
  state.pools.set(TOKEN, [poolRow(PAIR, TOKEN, 'pumpswap', WEEK_AGO, 30_000), poolRow(ODD, TOKEN, 'pumpswap', after(WEEK_AGO, -60), 900_000, OTHER)]);
  const r = await late.read(TOKEN);
  assert.equal(r.pool, PAIR); // the first pool there is real money in is still the one read
  assert.equal(r.look.launch_pool, false);
  assert.equal(r.look.first_pool, 'no');
  for (const k of FIRST_BUYER_CHECKS) assert.equal(r.look.looks[0].checks[k].note, LATE_NOTES.notFirstPool, k);
});

test('a payer that is busy today is not called a service at the launch', async () => {
  // One wallet paid for every traced wallet's first transaction, and today it has a long history.
  const w = world();
  w.state.onePayer = 'OnePayer'; w.state.payerBusy = true;
  const r = await w.late.read(TOKEN);
  const traced = w.state.packets[0].funding.wallets;
  assert.ok(traced.length >= 3);
  for (const x of traced) { assert.equal(x.funder, 'OnePayer'); assert.equal(x.funder_long, null); } // undecided, never "a service"
  assert.equal(r.look.looks[0].checks.linked_buyers.state, 'unread');
  // At a first look the same answer is taken as it stands: the payer's size today is its size at the launch.
  const w2 = world();
  w2.state.onePayer = 'OnePayer'; w2.state.payerBusy = true;
  const ref = { pool: PAIR, mint: TOKEN, quote_mint: SOL, dex: 'pumpswap', name: 'TOK / SOL', created_at: new Date(T - 120_000).toISOString() };
  const p = await w2.real.snapshot(ref, 't0', multiRow(PAIR, TOKEN, 'pumpswap', 100).attributes, new Date(T).toISOString());
  for (const x of p.funding.wallets) assert.equal(x.funder_long, true);
});

test('nothing to read is said plainly', async () => {
  const w = world();
  // Not a token and not a pool.
  assert.deepEqual(await w.late.read(addr('Nxbxdy')), { state: 'none', why: 'not-listed' });
  // Still in its launchpad sale: the only pool is the launchpad's.
  const onPad = addr('TokenPad');
  w.state.pools.set(onPad, [poolRow(CURVE, onPad, 'pump-fun', WEEK_AGO, 9_000)]);
  assert.deepEqual(await w.late.read(onPad), { state: 'none', why: 'on-launchpad', name: 'TOK' });
  // The sale is over (there is another pool), but nothing is priced in real money: that is not "still in its sale".
  const grad = addr('TokenGrad');
  w.state.pools.set(grad, [poolRow(CURVE, grad, 'pump-fun', WEEK_AGO, 9_000), poolRow(ODD, grad, 'pumpswap', WEEK_AGO, 9_000, OTHER)]);
  assert.deepEqual(await w.late.read(grad), { state: 'none', why: 'no-readable-pool', name: 'TOK' });
  // A launchpad sale pasted by its own address.
  w.state.multi.set(CURVE, multiRow(CURVE, onPad, 'pump-fun', 30));
  assert.deepEqual(await w.late.read(CURVE), { state: 'none', why: 'launchpad-pool', name: 'TOK' });
  // A pool of SOL against a dollar coin: SOL is not the token asked about.
  const solUsdc = addr('PairSxUsd');
  w.state.multi.set(solUsdc, multiRow(solUsdc, SOL, 'orca', 5_000, WEEK_AGO, USDC));
  assert.deepEqual(await w.late.read(solUsdc), { state: 'none', why: 'quote-coin' });
  // A token CoinGecko lists only as the money side of someone else's pools.
  const quoteOnly = addr('TokenQxte');
  w.state.pools.set(quoteOnly, [poolRow(ODD, addr('Sxmething'), 'pumpswap', WEEK_AGO, 9_000, quoteOnly)]);
  assert.deepEqual(await w.late.read(quoteOnly), { state: 'none', why: 'no-readable-pool', name: null });
  // Opened a minute ago.
  const fresh = addr('TokenNew'), pair = addr('PairNew');
  w.state.pools.set(fresh, [poolRow(pair, fresh, 'pumpswap', new Date(T - 60_000).toISOString(), 50_000)]);
  assert.deepEqual(await w.late.read(fresh), { state: 'none', why: 'too-new', name: 'TOK' });
  // SOL itself is never the token asked about, and costs no call to say so.
  const before = w.calls.length;
  assert.deepEqual(w.late.find(SOL), { state: 'none', why: 'quote-coin' });
  assert.deepEqual(await w.late.read(SOL), { state: 'none', why: 'quote-coin' });
  assert.deepEqual(await w.late.read('not an address'), { state: 'none', why: 'not-an-address' });
  assert.equal(w.calls.length, before);
  assert.equal(w.db.raw.prepare('SELECT COUNT(*) AS n FROM late_looks').get().n, 0);
});

test('a read that fails is a failure, never "nothing there"', async () => {
  // Only a 404 means CoinGecko knows no such thing. Anything else is not an answer.
  for (const status of [0, 401, 403, 429, 500]) {
    const w = world();
    w.state.poolsStatus = status;
    assert.deepEqual(await w.late.read(TOKEN), { state: 'failed', why: 'coingecko' }, `token pools ${status}`);
    const w2 = world();
    w2.state.multiStatus = status;
    assert.deepEqual(await w2.late.read(addr('PairGxne')), { state: 'failed', why: 'coingecko' }, `pool read ${status}`);
    assert.deepEqual(await w2.late.read(TOKEN), { state: 'failed', why: 'coingecko' }, `picked pool ${status}`);
    assert.equal(w2.db.raw.prepare('SELECT COUNT(*) AS n FROM late_looks').get().n, 0);
  }
  const w = world();
  w.state.multiStatus = 404;
  assert.deepEqual(await w.late.read(addr('PairGxne')), { state: 'none', why: 'not-listed' });
});

test('asking and reading are counted apart, and both before the calls they allow', async () => {
  const w = world();
  const day = new Date(T).toISOString().slice(0, 10);
  const count = (name) => Number(w.db.kvGet(`day:${name}:${day}`) ?? 0);
  // Addresses that lead nowhere use up asks, never reads.
  for (let i = 0; i < 5; i++) await w.late.read(addr(`Nxwhere${'abcde'[i]}`));
  assert.equal(count('late-ask'), 5);
  assert.equal(count('late'), 0);
  await w.late.read(TOKEN);
  assert.equal(count('late-ask'), 6);
  assert.equal(count('late'), 1);
  // The day's reads used up: the address is still looked up, the read is refused, and nothing a read costs is spent.
  for (let i = 1; i < cfg.late.perDay; i++) w.db.bumpDay('late', day, cfg.late.perDay);
  const before = w.calls.filter((c) => c[0] === 'trades').length;
  w.clock.advance((cfg.late.refreshHours + 1) * 3_600_000);
  assert.deepEqual(await w.late.read(TOKEN), { state: 'refused', why: 'daily-limit' });
  assert.equal(w.calls.filter((c) => c[0] === 'trades').length, before);
  // The day's asks used up: no call at all.
  const w2 = world();
  for (let i = 0; i < cfg.late.asksPerDay; i++) w2.db.bumpDay('late-ask', day, cfg.late.asksPerDay);
  assert.deepEqual(await w2.late.read(TOKEN), { state: 'refused', why: 'daily-limit' });
  assert.equal(w2.calls.length, 0);
  // The next day starts new counts.
  w2.clock.advance(86_400_000);
  assert.equal((await w2.late.read(TOKEN)).state, 'done');
  // Past the line where new looks stop, late reads stop too.
  const w3 = world();
  w3.state.used = cfg.budget.looksStop;
  assert.deepEqual(await w3.late.read(TOKEN), { state: 'refused', why: 'budget' });
  assert.equal(w3.calls.length, 0);
});

test('a launch that had a look of its own is sent to its page, with a few fields for when the page is gone', async () => {
  const { db, late, calls } = world();
  db.poolPut({ pool: PAIR, mint: TOKEN, quote_mint: SOL, dex: 'pumpswap', name: 'TOK / SOL', created_at: WEEK_AGO, first_seen_at: WEEK_AGO, admitted: true });
  const p = packet({ first: crowd(), over: { lp: { ok: true, mint_supply: '1000', holder: 'MakerWallet', holder_balance: '1000', pool_balances: [{ mint: SOL, amount: 100 }] } } });
  const facts = deriveFacts(p, cfg), res = screen(facts, cfg, 'test');
  assert.equal(res.status, 'flagged');
  db.screenPut({ pool: PAIR, stage: 't0', at: '2026-12-03T12:02:00Z', version: 'test', status: res.status, reason: res.reason, checks: res.checks, facts, packet_hash: 'h' });
  db.outcomePut({ pool: PAIR, horizon: 'h6', version: cfg.outcomes.version, at: '2026-12-03T18:00:00Z', class: 'emptied', cause: 'pulled', money_ratio: 0, detail: {} });
  for (const a of [TOKEN, PAIR]) assert.deepEqual(late.find(a), { state: 'page', pool: PAIR });
  assert.deepEqual(late.brief(PAIR), { pool: PAIR, mint: TOKEN, name: 'TOK', dex: 'pumpswap', created_at: WEEK_AGO, status: 'flagged',
    why: 'One wallet holds 100.0% of the pool\'s liquidity and can take it out', flagged_min: 2, outcome: { horizon: 'h6', class: 'emptied', cause: 'pulled' } });
  assert.equal(late.brief(BIG), null);
  // Read anyway (the server asks the store first), it still ends at the page and reads no trades.
  assert.deepEqual(await late.read(PAIR), { state: 'page', pool: PAIR });
  assert.equal(calls.filter((c) => c[0] === 'trades').length, 0);
});

test('a launchpad sale is read on a late read\'s own allowance, and only one that came before the pool', async () => {
  const { late, state, calls } = world();
  const later = after(WEEK_AGO, 1440), earlier = after(WEEK_AGO, -60);
  // A launchpad pool that opened after the pool being read is some later listing, not its sale.
  state.pools.set(TOKEN, [poolRow(PAIR, TOKEN, 'pumpswap', WEEK_AGO, 90_000), poolRow(CURVE, TOKEN, 'pump-fun', later, 1_000)]);
  await late.read(TOKEN);
  assert.deepEqual(state.snapshots[0][4].pools.pools.map((p) => p.address), [PAIR]);
  assert.equal(calls.filter((c) => c[0] === 'trades' && c[1] === CURVE).length, 0);
  // One that opened before it is the sale the token came from. It is read, counted apart from the watching's reads.
  const w2 = world();
  w2.state.pools.set(TOKEN, [poolRow(PAIR, TOKEN, 'pumpswap', WEEK_AGO, 90_000), poolRow(CURVE, TOKEN, 'pump-fun', earlier, 1_000)]);
  await w2.late.read(TOKEN);
  assert.deepEqual(w2.state.snapshots[0][4].pools.pools.map((p) => p.address), [PAIR, CURVE]);
  const whole = w2.calls.filter((c) => c[0] === 'trades' && c[1] === CURVE && c[4] !== 'trades_range');
  assert.ok(whole.length >= 1);
  for (const c of whole) { assert.equal(c[4], 'late_curve_trades'); assert.ok(c[5] <= cfg.late.curvePages); }
  assert.equal(w2.calls.filter((c) => c[4] === 'curve_trades').length, 0);
});

// ---------- what a late read takes back from the checks' answers

const events = (rows, more = false) => ({ ok: true, more, rows });
const ev = (kind, w, q, minAfter = 30) => ({ t: after(CREATED, minAfter), w, kind, q, usd: String(q * 300), tx: `${kind}-${w}-${q}` });
const latePacket = (over = {}) => packet({ first: crowd(), over: { stage: 'late', at: '2026-12-10T10:00:00Z', ...over } });
// The default pool: a wallet made it, no liquidity tokens exist, and 100 SOL ($15,000) is in it. This one has `sol` left.
const drained = (sol) => ({ lp: { ok: true, mint_supply: '0', holder: 'MakerWallet', holder_balance: '0', pool_balances: [{ mint: SOL, amount: sol }] },
  pool_data: { quote_token_balance: String(sol), quote_token_price_usd: '150', fdv_usd: '60000', base_token_price_usd: '0.00006' } });

test('removals count only when the list is whole and what was taken, less what was added, is half the pool', () => {
  const judge = (over) => judgeLate(latePacket(over), cfg, 'test');
  // Someone taking out a tenth, weeks ago, with the money still there.
  const ordinary = judge({ liquidity_events: events([ev('remove', 'SomeProvider', 10)]) });
  assert.equal(ordinary.result.checks.liquidity_pullable.state, 'pass');
  assert.deepEqual(ordinary.removals, { removes: 1, whole: true, counted: false });
  assert.equal(ordinary.facts.liquidity.first_remove_min, null); // a removal that does not count draws no line on the chart
  // The maker doing the same is still not "the money was taken out". But a first look would have failed the launch on
  // it, so it is no pass either.
  const maker = judge({ liquidity_events: events([ev('remove', 'MakerWallet', 10)]) });
  assert.equal(maker.removals.counted, false);
  assert.deepEqual(maker.result.checks.liquidity_pullable, { state: 'unread', note: LATE_NOTES.removalsUncounted });
  assert.equal(maker.result.status, 'unknown');

  // Half or more of what was there, in a whole list: it counts.
  const half = judge({ liquidity_events: events([ev('remove', 'SomeProvider', 150)]) });
  assert.equal(half.result.checks.liquidity_pullable.reason, 'liquidity-pulled');
  assert.deepEqual(half.removals, { removes: 1, whole: true, counted: true });
  assert.equal(half.result.status, 'flagged');
  // The same removal by someone who had put that money in first: not "the money was taken out", and not a pass.
  const ownMoney = judge({ liquidity_events: events([ev('add', 'SomeProvider', 145, 10), ev('remove', 'SomeProvider', 150)]) });
  assert.equal(ownMoney.removals.counted, false);
  assert.equal(ownMoney.result.checks.liquidity_pullable.note, LATE_NOTES.removalsUncounted);
  // In a list that is only the latest events: not counted, and again no pass.
  const partial = judge({ liquidity_events: events([ev('remove', 'SomeProvider', 150)], true) });
  assert.equal(partial.result.checks.liquidity_pullable.note, LATE_NOTES.removalsUncounted);
  assert.deepEqual(partial.removals, { removes: 1, whole: false, counted: false });
  // An amount that could not be read: the sums cannot be trusted.
  assert.equal(judge({ liquidity_events: events([ev('remove', 'SomeProvider', 150), ev('remove', 'SomeProvider', null)]) }).removals.counted, false);

  // The maker took nearly all of it: counted, with who and when.
  const pulled = judge({ ...drained(1), liquidity_events: events([ev('remove', 'MakerWallet', 99)]) });
  assert.equal(pulled.result.checks.liquidity_pullable.reason, 'liquidity-pulled');
  assert.equal(pulled.facts.liquidity.removed_by_maker, true);
  assert.equal(pulled.facts.liquidity.first_remove_min, 30);

  // No list at all: nothing to count, and nothing said about removals.
  assert.equal(judge({}).removals, null);
  assert.equal(removalsCount(null, null, cfg), false);
});

test('a pool that was sold down is not called a pull', () => {
  // Sells drained it to 0.2 SOL. Someone took 1 SOL out along the way: $150, which is not "the money".
  const sold = judgeLate(latePacket({ ...drained(0.2), liquidity_events: events([ev('remove', 'SomeProvider', 1)]) }), cfg, 'test');
  assert.equal(sold.removals.counted, false);
  assert.deepEqual(sold.result.checks.liquidity_pullable, { state: 'unread', left_usd: 30, note: LATE_NOTES.soldOrPulled });
  // What is true either way is still said: there is no money in it.
  assert.equal(sold.result.status, 'flagged');
  assert.equal(sold.result.reason, 'thin-pool');
  assert.deepEqual(sold.result.failed, ['real_money']);
  // The same with no removals listed at all, and with no list.
  for (const over of [{ liquidity_events: events([]) }, {}]) {
    const r = judgeLate(latePacket({ ...drained(0.2), ...over }), cfg, 'test');
    assert.equal(r.result.checks.liquidity_pullable.state, 'unread');
    assert.equal(r.result.checks.liquidity_pullable.note, LATE_NOTES.soldOrPulled);
  }
  // At a first look the same facts are a pull: the money was there minutes ago. The rule is the late read's alone.
  const firstLook = screen(deriveFacts(packet({ first: crowd(), over: drained(0.2) }), cfg), cfg, 'test');
  assert.equal(firstLook.checks.liquidity_pullable.reason, 'liquidity-pulled');
});

test('first buyers of a pool that is not the token\'s first say nothing about the launch, good or bad', () => {
  // One wallet bought 40% in this pool's first minute and still holds it: a fail at a launch.
  const whale = latePacket({});
  whale.trades.first.rows = [buy('Whale', 0.4 * SUPPLY, 50), ...crowd()];
  whale.cohort_balances = { ok: true, wallets: [{ w: 'Whale', balance: 0.4 * SUPPLY }] };
  const atLaunch = judgeLate(whale, cfg, 'test', { launchPool: true });
  assert.equal(atLaunch.result.checks.early_buyers.state, 'fail');
  assert.equal(atLaunch.result.status, 'flagged');
  const later = judgeLate(whale, cfg, 'test', { launchPool: false });
  for (const k of FIRST_BUYER_CHECKS) assert.deepEqual(later.result.checks[k], { state: 'unread', note: LATE_NOTES.notFirstPool }, k);
  assert.equal(later.result.status, 'unknown');
  assert.ok(!later.result.failed.includes('early_buyers'));
  // And a clean first minute there is no pass either.
  const clean = judgeLate(latePacket({}), cfg, 'test', { launchPool: false });
  assert.equal(clean.result.status, 'unknown');
});

test('the pool a launchpad made when the sale ended is the first pool, whatever the list shows', () => {
  // On PumpSwap: made by the program, and naming the coin's creator. The list of pools was full, so it could not say.
  const grad = latePacket({ pumpswap: { ok: true, index: 0, creator: 'ProgramAddress', creator_keypair: false, lp_mint: 'LpMint', lp_supply: '1000000', coin_creator: 'CreatorWallet' } });
  const r = judgeLate(grad, cfg, 'test', { launchPool: false });
  assert.equal(graduationPool(r.facts), true);
  assert.equal(r.launchPool, true);
  for (const k of FIRST_BUYER_CHECKS) assert.notEqual(r.result.checks[k].note, LATE_NOTES.notFirstPool, k);
  // A pool a wallet made, a program-made pool that names no coin creator, or one that is not the program's pool
  // number 0 for the token, gets no such benefit.
  const made = { ok: true, index: 0, creator: 'ProgramAddress', creator_keypair: false, lp_mint: 'LpMint', lp_supply: '1000000', coin_creator: 'CreatorWallet' };
  for (const over of [{}, { pumpswap: { ...made, coin_creator: null } }, { pumpswap: { ...made, index: 3 } }]) {
    const other = judgeLate(latePacket(over), cfg, 'test', { launchPool: false });
    assert.equal(other.launchPool, false);
    assert.equal(other.result.checks.early_buyers.note, LATE_NOTES.notFirstPool);
  }
  assert.equal(graduationPool(null), false);
});

test('a late read can lose a pass and never gains one', () => {
  // A launch from before the record of names began: "does not apply" would let it through with no copy check, for good.
  const old = latePacket({});
  old.name_record = { ...old.name_record, record_since: '2026-12-09T00:00:00.000Z' }; // the record starts after the launch
  const before = screen(deriveFacts(old, cfg), cfg, 'test');
  assert.equal(before.checks.copy.state, 'na');
  assert.equal(before.status, 'passed');
  const r = judgeLate(old, cfg, 'test');
  assert.deepEqual(r.result.checks.copy, { state: 'unread', record_since: '2026-12-09T00:00:00.000Z', note: LATE_NOTES.recordStartsLater });
  assert.equal(r.result.status, 'unknown');
  assert.equal(r.result.reason, 'unread:copy');

  // With the record covering the launch, a clean packet passes, exactly as the checks alone would say.
  const covered = judgeLate(latePacket({}), cfg, 'test');
  assert.equal(covered.result.status, 'passed');
  // Whatever a late read is given, no check ends up a pass that a first look at the same packet would not have passed.
  // That holds with removals listed too, whether they count or not.
  const removalCases = [[ev('remove', 'MakerWallet', 10)], [ev('remove', 'SomeProvider', 10)], [ev('remove', 'SomeProvider', 150)], [ev('add', 'SomeProvider', 145, 10), ev('remove', 'SomeProvider', 150)], [ev('remove', 'MakerWallet', 99)]]
    .flatMap((rows) => [false, true].flatMap((more) => [latePacket({ liquidity_events: events(rows, more) }), latePacket({ ...drained(1), liquidity_events: events(rows, more) })]));
  const plainCases = [old, latePacket(drained(0.2)), latePacket({ first: [] })];
  for (const p of [...plainCases, ...removalCases]) for (const launchPool of [true, false]) {
    const plain = screen(deriveFacts(p, cfg), cfg, 'test'), ruled = judgeLate(p, cfg, 'test', { launchPool }).result;
    for (const k of Object.keys(ruled.checks)) if (ruled.checks[k].state === 'pass') assert.equal(plain.checks[k].state, 'pass', `${k} ${JSON.stringify(p.liquidity_events ?? null)}`);
  }
  for (const p of plainCases) for (const launchPool of [true, false]) {
    const facts = deriveFacts(p, cfg);
    assert.deepEqual(lateRules(screen(facts, cfg, 'test'), facts, { counted: false, launchPool }, cfg).checks, judgeLate(p, cfg, 'test', { launchPool }).result.checks);
  }

  // A big coin's name. The list of big coins is today's: within a week of the launch it is used, after that it is not.
  const named = (at) => latePacket({ at, listed_name: { list_at: at, top: 250, name: 'Bitcoin', symbol: 'BTC', is_listed: false, match: { id: 'bitcoin', name: 'Bitcoin', symbol: 'btc', rank: 1 } } });
  const soon = judgeLate(named('2026-12-09T10:00:00Z'), cfg, 'test');
  assert.equal(soon.result.checks.copy.reason, 'borrowed-name');
  assert.equal(soon.result.status, 'flagged');
  const muchLater = judgeLate(named('2027-03-01T10:00:00Z'), cfg, 'test');
  assert.deepEqual(muchLater.result.checks.copy, { state: 'unread', note: LATE_NOTES.listIsTodays });
  assert.equal(muchLater.result.status, 'unknown');
  // An empty first minute stays unread, however old the pool: buyers may have come in minute two.
  const empty = judgeLate(packet({ first: [], over: { stage: 'late', at: '2026-12-10T10:00:00Z' } }), cfg, 'test');
  assert.equal(empty.result.checks.early_buyers.state, 'unread');
  assert.notEqual(empty.result.status, 'passed');
});

test('a pool\'s page is its newest late read with every reading in order', () => {
  const doc = (at, status) => ({ at, doc: { late: true, pool: PAIR, status, looks: [{ at, status }] } });
  const d = lateDoc([doc('2026-12-09T00:00:00Z', 'unknown'), doc('2026-12-10T00:00:00Z', 'flagged')]);
  assert.equal(d.status, 'flagged');
  assert.equal(d.pool, PAIR);
  assert.deepEqual(d.looks, [{ at: '2026-12-09T00:00:00Z', status: 'unknown' }, { at: '2026-12-10T00:00:00Z', status: 'flagged' }]);
});
