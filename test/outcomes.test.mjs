import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classify, readingFrom, pullsFrom, moneySide, createGrader } from '../src/outcomes.mjs';
import { buildCard, cardText, wilson } from '../src/card.mjs';
import { openDb } from '../src/db.mjs';
import { cfg, memoryDbClock } from './helpers.mjs';

const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} is not ${b}`);
const anchor = { quote_units: 100, price_quote: 0.0001 };
const reading = (units, price, trades = 50) => ({ quote_units: units, price_quote: price, quote_price_usd: 150, trades_h1: trades });
const cls = (r, pulls = null) => classify({ anchor, reading: r, pulls, cfg });
const pull = (over) => ({ more: false, removes: 1, removed_share: 0.5, removed_by_maker: false, ...over });

test('the rules, in order: delisted, unknown, emptied, pulled, dumped, quiet, standing', () => {
  assert.equal(cls(null).class, 'delisted');
  assert.equal(classify({ anchor: null, reading: reading(50, 0.0001), pulls: null, cfg }).class, 'unknown');
  assert.equal(cls(reading(null, 0.0001)).class, 'unknown');

  assert.deepEqual([cls(reading(10, 0.00001)).class, cls(reading(10, 0.00001)).cause], ['emptied', 'unread']); // a tenth is emptied
  assert.equal(cls(reading(10.1, 0.0001)).class, 'standing');
  assert.equal(cls(reading(60, 0.00002)).class, 'dumped'); // a fifth of the price
  assert.equal(cls(reading(60, 0.000021)).class, 'standing');
  assert.equal(cls(reading(60, 0.0001, 4)).class, 'quiet');
  assert.equal(cls(reading(60, 0.0001, 5)).class, 'standing');
  assert.equal(cls(reading(60, 0.0001, null)).class, 'unknown'); // trade count missing: not called quiet on a guess, and not called standing on one either
  assert.equal(cls(reading(60, null)).class, 'unknown'); // money is there, the price did not come back
});

test('why a pool was emptied: pulled, sold out, or unread', () => {
  const gone = reading(0.01, 0.0000001);
  assert.equal(cls(gone, pull({ removed_share: 0.99, removed_by_maker: true })).cause, 'pulled');
  assert.equal(cls(gone, pull({ removed_share: 0.99 })).cause, 'pulled'); // whoever did it, it was most of the money
  assert.equal(cls(gone, pull({ removed_share: 0.01, removed_by_maker: true })).cause, 'sold-out'); // the maker took a crumb; the rest was sold
  assert.equal(cls(gone, pull({ removes: 0, removed_share: 0 })).cause, 'sold-out');
  assert.equal(cls(gone, pull({ removed_share: null })).cause, 'unread'); // a removal we could not size
  assert.equal(cls(gone, pull({ removes: 0, removed_share: 0, more: true })).cause, 'unread'); // more events than we read
  assert.equal(cls(gone, null).cause, 'unread');
});

test('half or more taken out with some left is "pulled"; less is not; an incomplete read is no call', () => {
  assert.equal(cls(reading(40, 0.00009), pull({ removed_share: 0.6, removed_by_maker: true })).class, 'pulled');
  assert.equal(cls(reading(40, 0.00009), pull({ removed_share: 0.5 })).class, 'pulled');
  assert.equal(cls(reading(40, 0.00009), pull({ removed_share: 0.6, more: true })).class, 'pulled'); // already over the line; more could only add
  assert.equal(cls(reading(40, 0.00009), pull({ removed_share: 0.05, removed_by_maker: true })).class, 'standing');
  assert.equal(cls(reading(40, 0.00001), pull({ removed_share: 0.05 })).class, 'dumped');
  assert.equal(cls(reading(40, 0.00009), pull({ removed_share: null })).class, 'unknown'); // read, but not sized
  assert.equal(cls(reading(40, 0.00009), pull({ removed_share: 0.05, more: true })).class, 'unknown'); // the pages we did not read could tip it
});

test('readings and liquidity events are cut down without guessing, and removals are counted in the pool\'s own money', () => {
  assert.equal(readingFrom(null), null);
  const r = readingFrom({ quote_token_balance: '12.5', base_token_price_quote_token: '0.0002', base_token_price_native_currency: '9', quote_token_price_usd: '150', transactions: { h1: { buys: 3, sells: 1 } } });
  assert.deepEqual(r, { quote_units: 12.5, price_quote: 0.0002, quote_price_usd: 150, trades_h1: 4 });
  assert.equal(readingFrom({ quote_token_balance: '1' }).trades_h1, null);

  // The pool lists its two tokens either way round. The money side is whichever one is the pool's money.
  assert.equal(moneySide({ base_token_address: 'SOL', base_token_amount: '7', quote_token_address: 'TOK', quote_token_amount: '900' }, 'SOL'), '7');
  assert.equal(moneySide({ base_token_address: 'TOK', base_token_amount: '900', quote_token_address: 'SOL', quote_token_amount: '7' }, 'SOL'), '7');
  assert.equal(moneySide({ base_token_address: 'A', quote_token_address: 'B' }, 'SOL'), null);

  const created = '2026-12-03T10:00:00Z', look = '2026-12-03T10:02:00Z';
  const at = (min) => `2026-12-03T10:${String(min).padStart(2, '0')}:00Z`;
  const from = (rows, startUnits, nowUnits, more = false) => pullsFrom(rows, { createdAt: created, firstLookAt: look, maker: 'Maker', startUnits, nowUnits, more });

  const p = from([{ t: at(7), w: 'Maker', kind: 'remove', q: '60' }, { t: at(1), w: 'X', kind: 'add', q: '5' }, null], 100, 40);
  assert.deepEqual([p.removes, p.removes_after_first_look, p.net_removed_units, p.removed_share, p.removed_by_maker, p.more], [1, 1, 60, 0.6, true, false]);
  near(p.first_remove_min, 7);
  // The pool grew to 300 before 290 was taken out: the share is of what was there, not of the smaller starting figure.
  near(from([{ t: at(9), w: 'Maker', kind: 'remove', q: '290' }], 100, 10).removed_share, 290 / 300);
  // A stranger takes a crumb out of a pool that was sold down to nothing: a crumb of what the pool started with.
  near(from([{ t: at(9), w: 'S', kind: 'remove', q: '0.05' }], 100, 0.001).removed_share, 0.0005);
  // Liquidity taken out BEFORE our first look is not a pull: the 40 we started from already reflects it.
  const before = from([{ t: at(1), w: 'Maker', kind: 'remove', q: '60' }], 40, 19);
  assert.deepEqual([before.removes, before.removes_after_first_look, before.removed_share, before.removed_by_maker], [1, 0, 0, false]);
  near(before.first_remove_min, 1); // still recorded as when the first removal happened
  // Someone adds 100 and takes the same 100 out again; the pool was sold down from 100 to 40. Nothing was pulled.
  assert.equal(from([{ t: at(5), w: 'L', kind: 'add', q: '100' }, { t: at(6), w: 'L', kind: 'remove', q: '100' }], 100, 40).removed_share, 0);
  assert.equal(from([], 100, 40).removed_share, 0); // read in full, and there were none
  // An event we cannot size or cannot date means the totals cannot be trusted.
  assert.equal(from([{ t: at(9), w: 'S', kind: 'remove', q: null }], 100, 1).removed_share, null);
  assert.equal(from([{ t: 'whenever', w: 'S', kind: 'remove', q: '5' }], 100, 1).removed_share, null);
  assert.equal(pullsFrom('junk', {}), null);
});

// --- the grader
const T = Date.parse('2026-12-03T12:00:00Z');
function world() {
  const db = openDb(':memory:');
  const clock = memoryDbClock(T);
  const state = { multi: new Map(), events: new Map(), multiCalls: 0, eventCalls: 0, failMulti: false, emptyMulti: false };
  const cg = {
    poolsMulti: async (_n, addrs) => {
      state.multiCalls++;
      if (state.failMulti) return { ok: false, status: 500, body: null };
      if (state.emptyMulti) return { ok: true, status: 200, body: { data: [] } };
      return { ok: true, status: 200, body: { data: addrs.filter((a) => state.multi.has(a)).map((a) => ({ attributes: { address: a, ...state.multi.get(a) } })) } };
    },
    liquidityEvents: async (_n, pool) => { state.eventCalls++; const rows = state.events.get(pool); return rows ? { ok: true, status: 200, body: { data: rows.map((attributes) => ({ attributes })), ...(state.noMeta ? {} : { meta: { next_cursor: null } }) } } : { ok: false, status: 500, body: null }; },
  };
  const grader = createGrader({ cg, db, cfg, now: clock.now });
  // A launch as the logger would have left it: a stored first look with the pool's starting money and price.
  const launch = (pool, { ageMin, dex = 'pumpswap', maker = 'MakerW', facts = {} }) => {
    const created = new Date(clock.now() - ageMin * 60_000).toISOString();
    db.poolPut({ pool, mint: `Mint-${pool}`, quote_mint: 'SOL', dex, name: `${pool} / SOL`, created_at: created, first_seen_at: created, real_money_usd: 15_000, admitted: true, reason: null });
    const at = new Date(Date.parse(created) + 120_000).toISOString();
    // The pool's money was read a minute before the look itself, as happens when a first look is retried.
    const stored = db.snapshotPut(pool, 't0', at, { at, pool_data_at: new Date(Date.parse(at) - 60_000).toISOString(), pool_data: { quote_token_balance: '100', base_token_price_quote_token: '0.0001' } });
    db.screenPut({ pool, stage: 't0', at, version: 'vT', status: 'flagged', reason: 'liquidity-pullable', checks: { liquidity_pullable: { state: 'fail' } },
      facts: { stage: 't0', age_sec: 120, born: { route: 'direct', maker, maker_is_wallet: true }, ...facts }, packet_hash: stored.hash });
  };
  const now = (units, price, trades = 40) => ({ quote_token_balance: String(units), base_token_price_quote_token: String(price), quote_token_price_usd: '150', transactions: { h1: { buys: trades, sells: 0 } } });
  const removal = (w, units, minsAgo) => ({ block_timestamp: new Date(clock.now() - minsAgo * 60_000).toISOString(), tx_from_address: w, kind: 'remove', tx_hash: `${w}-${units}`,
    base_token_address: 'SOL', base_token_amount: String(units), quote_token_address: 'TOK', quote_token_amount: '1' }); // the pool lists SOL first
  const outcome = (pool, h) => { const r = db.raw.prepare('SELECT * FROM outcomes WHERE pool = ? AND horizon = ?').get(pool, h); return r ? { ...r, detail: JSON.parse(r.detail) } : null; };
  return { db, clock, state, grader, launch, now, removal, outcome };
}

test('a launch is read when its hour is up, not before, and a pull is recorded with who, how much and when', async () => {
  const { db, state, grader, launch, now, removal, outcome } = world();
  launch('Young', { ageMin: 40 });
  launch('Pulled', { ageMin: 65 });
  launch('Fine', { ageMin: 70 });
  state.multi.set('Pulled', now(0.001, 0.0000001)).set('Fine', now(120, 0.00015));
  state.events.set('Pulled', [removal('MakerW', 99.3, 58)]);
  const r = await grader.run();
  assert.deepEqual([r.done, r.errors, r.counts], [2, 0, { emptied: 1, standing: 1 }]);
  assert.equal(outcome('Young', 'h1'), null);
  assert.equal(state.multiCalls, 1); // both pools in one batch

  const p = outcome('Pulled', 'h1');
  assert.deepEqual([p.class, p.cause, p.late, p.detail.pulls_source, p.detail.pulls.by_maker, p.detail.pulls.net_removed_units], ['emptied', 'pulled', 0, 'read', true, 99.3]);
  near(p.detail.pulls.first_remove_min, 7);
  near(p.detail.pulls.removed_usd, 99.3 * 150);
  near(p.detail.pulls.removed_share, 0.993);
  assert.equal(db.raw.prepare('SELECT wallet FROM pulls WHERE pool = ?').get('Pulled').wallet, 'MakerW'); // into our own record too
  assert.deepEqual([outcome('Fine', 'h1').class, state.eventCalls], ['standing', 1]); // no events read for a pool that still has its money

  assert.equal((await grader.run()).done, 0); // written once
});

test('a pulled pool is carried forward with its details, and never back to an earlier reading', async () => {
  const { state, clock, grader, launch, now, removal, outcome } = world();
  launch('Seen', { ageMin: 65 });
  state.multi.set('Seen', now(0.0002, 0.0000001));
  state.events.set('Seen', [removal('MakerW', 99, 59)]);
  await grader.run();
  const a = outcome('Seen', 'h1');
  assert.deepEqual([a.class, a.cause, a.detail.pulls_source, state.eventCalls], ['emptied', 'pulled', 'read', 1]);
  near(a.detail.pulls.first_remove_min, 6);

  clock.advance(5 * 60 * 60_000); // six hours after creation
  const calls = [state.multiCalls, state.eventCalls];
  await grader.run();
  const b = outcome('Seen', 'h6');
  assert.deepEqual([b.class, b.cause, b.detail.carried_from, [state.multiCalls, state.eventCalls]], ['emptied', 'pulled', 'h1', calls]);
  near(b.detail.pulls.first_remove_min, 6);

  // The one-hour reading failed and its time went by. At six hours the pool is emptied. The one-hour reading stays missed.
  const w2 = world();
  w2.launch('Slow', { ageMin: 65 });
  w2.state.failMulti = true;
  assert.equal((await w2.grader.run()).done, 0);
  w2.state.failMulti = false;
  w2.clock.advance(5 * 60 * 60_000);
  w2.state.multi.set('Slow', w2.now(0.001, 0.0000001));
  w2.state.events.set('Slow', [w2.removal('MakerW', 99, 300)]);
  await w2.grader.run();
  assert.deepEqual([w2.outcome('Slow', 'h1').class, w2.outcome('Slow', 'h1').late, w2.outcome('Slow', 'h6').class], ['missed', 1, 'emptied']);
  await w2.grader.run();
  assert.equal(w2.outcome('Slow', 'h1').class, 'missed'); // still
});

test('a pool sold down to nothing is not carried: it is read again, because buying can bring money back', async () => {
  const { state, clock, grader, launch, now, outcome } = world();
  launch('Sold', { ageMin: 65 });
  state.multi.set('Sold', now(2, 0.000001));
  state.events.set('Sold', []); // read in full: nobody took liquidity out
  await grader.run();
  assert.deepEqual([outcome('Sold', 'h1').class, outcome('Sold', 'h1').cause], ['emptied', 'sold-out']);
  clock.advance(5 * 60 * 60_000);
  state.multi.set('Sold', now(70, 0.00006));
  await grader.run();
  assert.deepEqual([outcome('Sold', 'h6').class, outcome('Sold', 'h6').detail.carried_from], ['standing', undefined]);
});

test('when the liquidity events cannot be read, no outcome is written; it is tried again, then recorded as missed', async () => {
  const { state, clock, grader, launch, now, removal, outcome } = world();
  launch('Flaky', { ageMin: 65 });
  state.multi.set('Flaky', now(30, 0.00008)); // 30% of the money left: the events decide between pulled and not
  const r1 = await grader.run(); // no events set: the read fails
  assert.deepEqual([r1.done, r1.errors, outcome('Flaky', 'h1')], [0, 1, null]);
  state.events.set('Flaky', [removal('MakerW', 70, 20)]);
  await grader.run();
  assert.equal(outcome('Flaky', 'h1').class, 'pulled');

  const w2 = world();
  w2.launch('Down', { ageMin: 65 });
  w2.state.multi.set('Down', w2.now(30, 0.00008));
  await w2.grader.run();
  w2.clock.advance(40 * 60_000); // still failing when its time runs out
  await w2.grader.run();
  assert.deepEqual([w2.outcome('Down', 'h1').class, w2.outcome('Down', 'h1').late], ['missed', 1]);
});

test('a full page of events with nothing saying it was the last is not a full read', async () => {
  const { state, grader, launch, now, removal, outcome } = world();
  launch('Busy', { ageMin: 65 });
  state.multi.set('Busy', now(1, 0.000001));
  state.events.set('Busy', Array.from({ length: 50 }, (_, i) => ({ ...removal(`LP${i}`, 0.001, 30), kind: 'add' })));
  state.noMeta = true;
  await grader.run();
  const o = outcome('Busy', 'h1');
  assert.deepEqual([o.class, o.cause, o.detail.pulls.more], ['emptied', 'unread', true]); // not "sold out": there may be removals we did not see
});

test('a small early removal and a big later one: the amounts after our first look decide', async () => {
  const { state, grader, launch, now, removal, outcome } = world();
  launch('Partial', { ageMin: 65, facts: { liquidity: { events_read: true, removes: 1, removed_quote_units: 5, first_remove_min: 9, removed_by_maker: true } } });
  state.multi.set('Partial', now(30, 0.00008)); // 30% of the money left: not emptied, so the amounts decide
  state.events.set('Partial', [removal('MakerW', 5, 56), removal('MakerW', 65, 10)]);
  await grader.run();
  const o = outcome('Partial', 'h1');
  assert.deepEqual([o.class, o.detail.pulls_source, state.eventCalls], ['pulled', 'read', 1]);
  near(o.detail.pulls.removed_share, 0.7);
});

test('a pool is only called delisted when it is left out on two passes; an answer with nothing in it is a failed read', async () => {
  const { state, clock, grader, launch, now, outcome } = world();
  launch('Gone', { ageMin: 65 });
  launch('Dumped', { ageMin: 65, dex: 'raydium' });
  state.multi.set('Dumped', now(30, 0.00001));
  state.emptyMulti = true; // a 200 with no pools in it
  assert.deepEqual([(await grader.run()).errors > 0, outcome('Gone', 'h1'), outcome('Dumped', 'h1')], [true, null, null]);
  state.emptyMulti = false;
  await grader.run();
  assert.equal(outcome('Gone', 'h1'), null); // left out once: not yet
  assert.deepEqual([outcome('Dumped', 'h1').class, outcome('Dumped', 'h1').detail.pulls_source, state.eventCalls], ['dumped', null, 0]); // no liquidity events on this venue
  clock.advance(120_000);
  await grader.run(); // alone in its batch now, and left out again
  assert.equal(outcome('Gone', 'h1').class, 'delisted');

  clock.advance(5 * 60 * 60_000);
  state.multi.set('Gone', now(90, 0.0001)).set('Dumped', now(80, 0.00009)); // listed again; and the price came back
  await grader.run();
  assert.deepEqual([outcome('Gone', 'h6').class, outcome('Dumped', 'h6').class], ['standing', 'standing']); // neither was carried

  // Left out once, then back: it was a glitch, and the pool is read as it stands.
  const w2 = world();
  w2.launch('Blip', { ageMin: 65 });
  await w2.grader.run();
  assert.equal(w2.outcome('Blip', 'h1'), null);
  w2.state.multi.set('Blip', w2.now(110, 0.0001));
  w2.clock.advance(120_000);
  await w2.grader.run();
  assert.equal(w2.outcome('Blip', 'h1').class, 'standing');
});

test('a reading whose time has gone by is recorded as missed, without a read', async () => {
  const { state, grader, launch, now, outcome } = world();
  launch('Late', { ageMin: 200, dex: 'orca' });
  launch('OnTime', { ageMin: 70, dex: 'orca' });
  state.multi.set('Late', now(1, 0.000001)).set('OnTime', now(1, 0.000001));
  const r = await grader.run();
  assert.deepEqual([outcome('Late', 'h1').class, outcome('Late', 'h1').late, r.counts.missed], ['missed', 1, 1]);
  assert.deepEqual([outcome('OnTime', 'h1').class, outcome('OnTime', 'h1').cause], ['emptied', 'unread']); // no events on this venue, so no cause
});

// --- the report card
test('a share comes with its interval, and the interval is wide when the count is small', () => {
  const w = wilson(1, 4);
  assert.equal(w.rate, 0.25);
  assert.ok(w.lo < 0.05 && w.hi > 0.69);
  assert.equal(wilson(0, 0), null);
  const big = wilson(250, 1000);
  assert.ok(big.hi - big.lo < 0.06);
});

test('the card counts launches by result, by check and by standard figure, and shows everything it leaves out', () => {
  const row = (pool, status, reason, state, cls, extra = {}) => ({ pool, v: 'vT', status, reason, dex: 'pumpswap',
    checks: JSON.stringify({ liquidity_pullable: { state }, mint_freeze: { state: 'pass' } }),
    facts: JSON.stringify({ age_sec: 130, born: { route: state === 'fail' ? 'direct' : 'curve' }, baseline: { gt_score: extra.gt ?? null }, real_money_usd: 15_000 }),
    class: cls, cause: extra.cause ?? null, money_ratio: null, price_ratio: null, late: 0, detail: JSON.stringify(extra.detail ?? {}) });
  const pulled = (min, byMaker = true) => ({ cause: 'pulled', detail: { pulls: { first_remove_min: min, by_maker: byMaker } } });
  const rows = [
    row('a', 'flagged', 'liquidity-pullable', 'fail', 'emptied', pulled(3)),
    row('b', 'flagged', 'liquidity-pullable', 'fail', 'emptied', pulled(7)),
    row('c', 'flagged', 'liquidity-pullable', 'fail', 'emptied', pulled(20)),
    row('c2', 'flagged', 'liquidity-pullable', 'fail', 'emptied', pulled(null, null)), // pulled, but no minute and no maker on record
    row('d', 'flagged', 'liquidity-pullable', 'fail', 'standing'),
    row('e', 'passed', null, 'pass', 'standing', { gt: 70 }),
    row('f', 'passed', null, 'pass', 'dumped'),
    row('f2', 'passed', null, 'pass', 'delisted'),
    row('g', 'passed', null, 'pass', null), // no outcome yet
    row('h', 'passed', null, 'pass', 'unknown'),
    row('i', 'passed', null, 'pass', 'missed'),
    { ...row('late', 'passed', null, 'pass', 'standing'), facts: JSON.stringify({ age_sec: 2600, born: { route: 'curve' } }) },
    { ...row('noage', 'passed', null, 'pass', 'standing'), facts: JSON.stringify({ born: { route: 'curve' } }) },
  ];
  const coverage = { pools: [{ admitted: 0, reason: 'under-floor', n: 40 }, { admitted: 1, reason: '', n: 13 }], admitted_without_first_look: 2, first_looks: [{ v: 'vT', n: 13 }] };
  const card = buildCard(rows, { horizon: 'h1', screener: 'vT', cfg, coverage });
  assert.deepEqual([card.all.n, card.all.graded, card.all.waiting, card.all.unknown, card.all.missed, card.all.delisted], [11, 8, 1, 1, 1, 1]);
  assert.deepEqual(card.all.classes, { emptied: 4, standing: 2, dumped: 1, delisted: 1 });
  near(card.all.standing.rate, 2 / 8); // the delisted launch is in the count, as not standing
  near(card.by_result.flagged.standing.rate, 0.2);
  near(card.by_result.passed.standing.rate, 1 / 3);
  assert.deepEqual([card.by_result.passed.n, card.by_result.passed.graded], [6, 3]);
  near(card.checks.liquidity_pullable.fail.money_gone.rate, 0.8);
  assert.equal(card.checks.liquidity_pullable.pass.money_gone.rate, 0);
  assert.equal(card.checks.mint_freeze.pass.n, 11); // a check everyone passes separates nothing, and the card shows that
  assert.equal(card.by_born.direct.n, 5);
  assert.deepEqual([card.standard.coingecko_gt_score['not given'].n, card.standard.coingecko_gt_score['60 and over'].n], [10, 1]);
  assert.deepEqual([card.pulls.n, card.pulls.timed, card.pulls.minutes_to_first_pull.median, card.pulls.by_the_pool_maker.n], [4, 3, 7, 3]);
  assert.deepEqual([card.left_out.late_first_looks.n, card.left_out.late_first_looks.classes], [2, { standing: 2 }]); // graded apart, not hidden
  // None of these rows has had its first minute read again, and the card says so in place of grading them as whole.
  assert.deepEqual([card.first_minute_at_first_look['not checked'].n, Object.keys(card.checks_on_a_whole_first_minute)], [11, []]);
  const eb = { checks: JSON.stringify({ early_buyers: { state: 'pass' } }) };
  const reread = buildCard([{ ...row('w', 'passed', null, 'pass', 'standing'), fm_reread: 1, fm_missing: 0, fm_dropped: 0, ...eb },
    { ...row('p', 'passed', null, 'pass', 'emptied'), fm_reread: 1, fm_missing: 40, fm_dropped: 0, ...eb },
    { ...row('q', 'passed', null, 'pass', 'emptied'), fm_reread: 1, fm_missing: 0, fm_dropped: 2, ...eb }, // trades the first look had are gone from the list
    { ...row('r', 'passed', null, 'pass', 'emptied'), fm_reread: 1, fm_missing: null, fm_dropped: null, ...eb }, // the two reads could not be compared
    { ...row('s', 'passed', null, 'pass', 'emptied'), fm_reread: 1, fm_missing: 0, ...eb }], { horizon: 'h1', screener: 'vT', cfg }); // an older look, with only one of the two counts
  const fm = reread.first_minute_at_first_look;
  assert.deepEqual([fm['whole at the first look'].n, fm['partial at the first look'].n, fm['not checked'].n], [1, 2, 2]);
  assert.deepEqual([reread.checks.early_buyers.pass.n, reread.checks_on_a_whole_first_minute.early_buyers.pass.n, reread.checks_on_a_whole_first_minute.early_buyers.pass.standing.rate], [5, 1, 1]);
  assert.equal(card.signals.same_name_in_the_day_before['not given'].n, 11); // these test rows carry no such fact, and the card says so
  const text = cardText(card);
  for (const part of ['too few to say', 'First removal after 7.0 minutes', 'over the 3 where we have the minute', 'reading missed 1', 'no longer listed 1', 'under-floor 40', 'never given a first look: 2'])
    assert.ok(text.includes(part), `missing: ${part}`);

  const empty = buildCard([], { horizon: 'h1', screener: 'vT', cfg });
  assert.deepEqual([empty.all.n, empty.all.standing, empty.pulls.minutes_to_first_pull], [0, null, null]);
  assert.ok(cardText(empty).includes('none yet'));
});

test('liquidity taken out between reading the pool\'s money and the look itself still counts as a pull', async () => {
  const { state, grader, launch, now, removal, outcome } = world();
  launch('Gap', { ageMin: 65 }); // money read at minute 1, look stored at minute 2
  state.multi.set('Gap', now(0.001, 0.0000001));
  state.events.set('Gap', [removal('MakerW', 99, 63.5)]); // pulled at minute 1.5: after the money was read, before the look
  await grader.run();
  const o = outcome('Gap', 'h1');
  assert.deepEqual([o.class, o.cause, o.detail.pulls.removes_after_first_look], ['emptied', 'pulled', 1]);
});
