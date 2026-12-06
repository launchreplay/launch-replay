// What happened to launches that got the same first reading: the figures on a launch's page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { kindOf, firstHour, cohortStats, EXIT_MINUTES } from '../site/cohort.mjs';

const T = 1_796_270_040; // the pool opens, on a whole minute
const candle = (min, close = 1, open = close) => [T + min * 60, open, close];
const LOOK = T + 150; // the first look, two and a half minutes in

test('the group comes from the first look alone', () => {
  assert.equal(kindOf({ liquidity_pullable: { state: 'fail' } }, { born: { route: 'curve' } }), 'pullable'); // pullable wins
  assert.equal(kindOf({ liquidity_pullable: { state: 'pass' } }, { born: { route: 'curve' } }), 'launchpad');
  assert.equal(kindOf({ liquidity_pullable: { state: 'unread' } }, { born: { route: 'no-curve-seen' } }), 'other');
  assert.equal(kindOf({}, {}), 'other');
  assert.equal(kindOf(null, null), 'other');
});

test('a launch\'s first hour: when trading stopped, and whether anyone could still sell', () => {
  // Trades every minute from minute 0 to 22, then nothing.
  const rows = Array.from({ length: 23 }, (_, i) => candle(i, 1 + i / 100));
  const h = firstHour(rows, T, LOOK);
  assert.equal(Math.round(h.stopped_min), 20); // minute 22, counted from the look
  assert.deepEqual(h.trading, { 5: true, 10: true, 30: false, 55: false });
  assert.equal(h.price[30], null); // no price where nothing traded: never a stale one carried forward
  assert.ok(Math.abs(h.price[10] - 1.12 / 1.02) < 1e-9); // minute 12's close over the close of the look's own minute
  assert.ok(Math.abs(h.last_price - 1.22 / 1.02) < 1e-9); // where it stopped, against the first look

  // A launch that traded for two minutes and died is in the figures as stopped at once. It is not left out.
  const dead = firstHour([candle(0), candle(1)], T, LOOK);
  assert.deepEqual([dead.stopped_min, Object.values(dead.trading), dead.last_price], [0, [false, false, false, false], null]);
  // A record that says nothing ever traded: the same.
  assert.deepEqual(firstHour([], T, LOOK).stopped_min, 0);
  // A trade after the first hour does not count toward the first hour.
  assert.equal(firstHour([candle(0), candle(1), candle(2), candle(90)], T, LOOK).trading[55], false);
  // Still trading as the record ends: it has not stopped, so it has no stopping time and no "last" price.
  const live = firstHour(Array.from({ length: 61 }, (_, i) => candle(i, 2)), T, LOOK);
  assert.deepEqual([live.stopped_min, live.last_price, live.trading[55]], [null, null, true]);

  // No trade in the minute of the look: the price at the look is the last one BEFORE it, never the next one after.
  const gap = firstHour([candle(0, 5), candle(20, 9), candle(21, 9)], T, LOOK);
  assert.equal(gap.price[30], null);
  assert.ok(Math.abs(gap.last_price - 9 / 5) < 1e-9);
  // Nothing traded before the look at all: there is no price to compare with, and that is said by leaving it out.
  const noEntry = firstHour([candle(10, 3), candle(11, 3)], T, LOOK);
  assert.deepEqual([noEntry.trading[5], noEntry.price[5], noEntry.last_price], [true, null, null]);

  // A first look taken late: a time that falls after the end of the recorded hour is not observed, never "stopped".
  const lateLook = firstHour(Array.from({ length: 62 }, (_, i) => candle(i, 2)), T, T + 8 * 60);
  assert.deepEqual(lateLook.trading, { 5: true, 10: true, 30: true, 55: null });
  // The money was taken out half-way through minute 12. That minute's last trade can come after the removal, and its
  // price means nothing, so the record is read up to minute 11: the last price is minute 11's, never the 1000.
  const cutRows = [...Array.from({ length: 12 }, (_, i) => candle(i, 1 + i / 100)), candle(12, 1000), candle(13, 0.000001)];
  const cutAt = firstHour(cutRows, T, LOOK, T + 12 * 60 + 30);
  assert.ok(Math.abs(cutAt.last_price - 1.11 / 1.02) < 1e-9);
  assert.equal(Math.round(cutAt.stopped_min), 9); // minute 11, counted from the look
  // taken out exactly as minute 12 ended: that minute had ended by then, and it is read
  assert.ok(Math.abs(firstHour(cutRows, T, LOOK, T + 13 * 60).last_price - 1000 / 1.02) < 1e-6);
  // a removal before the look cuts nothing
  assert.ok(Math.abs(firstHour(cutRows, T, LOOK, T + 60).last_price - 0.000001 / 1.02) < 1e-12);
  // No record is no answer.
  for (const bad of [null, undefined, 'x']) assert.equal(firstHour(bad, T, LOOK), null);
  assert.equal(firstHour(rows, T, NaN), null);
  assert.equal(firstHour(rows, T, T + 99_999), null); // a look after the recorded hour
});

test('figures per group count the dead, leave out what was not recorded, and say nothing on a thin group', () => {
  const live = firstHour(Array.from({ length: 61 }, (_, i) => candle(i, 2)), T, LOOK);
  const stopped = firstHour(Array.from({ length: 13 }, (_, i) => candle(i, i < 3 ? 1 : 1.5)), T, LOOK); // last trade at minute 12, above the look's price
  const rows = [
    ...Array.from({ length: 30 }, (_, i) => ({ kind: 'pullable', hour: stopped, kept: 0, six: 'gone', six_removed: true, maker: `M${i % 3}` })),
    ...Array.from({ length: 10 }, (_, i) => ({ kind: 'pullable', hour: live, kept: 1, six: i < 5 ? 'kept' : null, six_removed: false, maker: 'M9' })),
    ...Array.from({ length: 4 }, () => ({ kind: 'pullable', hour: null, kept: null, six: null, six_removed: false, maker: null })), // no minute record
    ...Array.from({ length: 5 }, () => ({ kind: 'launchpad', hour: live, kept: 1, six: 'dumped', six_removed: false, maker: null })),
  ];
  const c = cohortStats(rows, { minN: 30 });
  const p = c.pullable;
  assert.deepEqual([p.n, p.hour_n, p.no_hour_record], [44, 40, 4]);
  // The 30 that stopped at minute 12 still count at +10 (that time falls in a minute that had a trade), and not after.
  assert.deepEqual(p.trading, { 5: 1, 10: 1, 30: 0.25, 55: 0.25 });
  assert.deepEqual(p.seen, { 5: 40, 10: 40, 30: 40, 55: 40 });
  // A quarter and half had stopped by ten minutes after the look. The three-quarter point falls on a launch that
  // never stopped, so it is not given.
  assert.deepEqual(p.stop, [10, 10, null]);
  assert.deepEqual([p.stopped_n, p.stopped_share, p.stopped_priced, p.stopped_above], [30, 0.75, 30, 1]);
  assert.deepEqual([p.half_gone, p.half_n], [0.75, 40]);
  assert.deepEqual([p.six_n, p.six_gone, p.six_removed, p.six_dumped], [35, 0.857, 30, 0]);
  assert.deepEqual([p.with_maker, p.makers, p.top_maker], [40, 4, 10]);
  // A price is only given where enough of them were still trading; ten is too few.
  assert.deepEqual([p.price[5], p.price[30]], [1.5, null]);
  // Five launches is not a group anyone should read a figure from.
  assert.equal(c.launchpad, null);
  assert.equal(c.other, null);
  // Every launch is in "all". "Rest" is every launch outside the group, so a group is never compared with itself.
  assert.deepEqual([c.all.n, c.all.hour_n, c.rest.pullable, c.rest.launchpad.n], [49, 45, null, 44]);
  for (const m of EXIT_MINUTES) assert.ok(c.all.trading[m] >= p.trading[m]);
  // "Dumped" (price down 80%, money still there) is graded, and is not counted as having lost its money.
  const d = cohortStats([...rows, ...Array.from({ length: 30 }, () => ({ kind: 'launchpad', hour: live, kept: 1, six: 'dumped', six_removed: false, maker: null }))], { minN: 30 }).launchpad;
  assert.deepEqual([d.six_n, d.six_gone, d.six_dumped], [35, 0, 35]);
  // A group where most never stopped has no "half had stopped by" to give.
  assert.deepEqual([d.stop, d.stopped_share, d.stopped_above], [[null, null, null], 0, null]);
  // A figure needs minN launches behind it, each one on its own.
  const thin = cohortStats(rows.slice(0, 31), { minN: 30 }).pullable;
  assert.deepEqual([thin.trading[5], thin.six_gone, thin.half_gone], [1, 0.968, 0.968]); // 30 of 31
  assert.equal(cohortStats(rows.slice(0, 29), { minN: 30 }).pullable, null);
});

test('a time that was not observed for some launches is left out of that time\'s share only', () => {
  const full = firstHour(Array.from({ length: 62 }, (_, i) => candle(i, 2)), T, LOOK);
  const late = firstHour(Array.from({ length: 62 }, (_, i) => candle(i, 2)), T, T + 8 * 60); // +55 falls past the hour
  const rows = [...Array.from({ length: 30 }, () => ({ kind: 'other', hour: full, kept: 1, six: null, maker: null })), ...Array.from({ length: 30 }, () => ({ kind: 'other', hour: late, kept: 1, six: null, maker: null }))];
  const o = cohortStats(rows, { minN: 30 }).other;
  assert.deepEqual([o.seen[30], o.seen[55], o.trading[30], o.trading[55]], [60, 30, 1, 1]);
});

test('a pool whose money was taken out is read up to that moment: trades in the emptied pool are nobody selling', () => {
  const created = 1_000_000, look = created + 120;
  // It traded up for ten minutes, the money was taken out at minute 10, and dust trades went on printing junk prices.
  const candles = [[created + 60, 1, 1], [created + 300, 1, 1.5], [created + 540, 1.5, 2], [created + 660, 2, 0.001], [created + 3000, 0.001, 0.0001]];
  const whole = firstHour(candles, created, look);
  assert.equal(whole.trading[30], true); // read to the end, the dust looks like trading
  assert.ok(whole.last_price < 0.01);
  const cut = firstHour(candles, created, look, created + 600);
  assert.equal(cut.trading[5], true);
  assert.equal(cut.trading[10], false);
  assert.equal(cut.trading[30], false);
  assert.equal(cut.stopped_min, 7); // the last real trade, minute 9, seven minutes after the look
  assert.equal(cut.last_price, 2); // twice the price at the look: it had not fallen first
  // a removal recorded before the look cuts nothing: its minute is not the pull's
  assert.deepEqual(firstHour(candles, created, look, created + 60), whole);
});
