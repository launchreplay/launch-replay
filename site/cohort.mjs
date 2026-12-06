// What happened to launches that got the same first reading. Worked out from the store alone, for a launch's page.
//
// The reading is fixed at the first look, about two minutes in, so nothing that happened later can decide which group
// a launch is in. Three groups:
//   pullable   one wallet could take the money out of the pool (or already had)
//   launchpad  the token came off a launchpad sale, and the pool could not be pulled that way
//   other      everything else, mostly pools whose origin could not be read
//
// Honest by construction:
//   - "Still trading" means a trade in that minute or later within the pool's first hour. It stands in for "a holder
//     could still sell". A price is never turned into a return: a price with nobody left to sell to is not an exit.
//   - A launch that traded for two minutes and died is in the figures as stopped. Only a launch with no minute-by-minute
//     record at all (too young, or the read failed) is left out, and it is counted in `no_hour_record`.
//   - A time that falls after the end of the recorded hour is not observed, and is left out of that time's share.
//   - A launch still trading at the end of its hour has not "stopped": it is never given a stopping time.
//   - A figure with fewer than `minN` launches behind it is not given.

export const KINDS = ['pullable', 'launchpad', 'other'];
export const EXIT_MINUTES = [5, 10, 30, 55];
const HOUR = 3660; // the recorded hour runs to a minute past the hour after the pool opened
const OPEN_AT_END = 300; // a trade in the last five minutes of the hour: still trading when the record ends

export function kindOf(checks, facts) {
  if (checks?.liquidity_pullable?.state === 'fail') return 'pullable';
  if (facts?.born?.route === 'curve') return 'launchpad';
  return 'other';
}

const quantile = (sorted, p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] : null);
const round = (x, d = 3) => (x === null || !Number.isFinite(x) ? null : Number(x.toFixed(d)));

// One launch's first hour, from its minute candles: [unix seconds of the minute, open, close], one per minute that had
// a trade. `candles` is null when there is no record; an empty list is a record that says nothing traded.
//   created, look: unix seconds. Returns null when there is no record to read.
//   until: unix seconds of the moment the money was taken out, when that is known and came after the look. A trade
//   in an emptied pool is not a holder selling: nobody can sell into it. So the record is read up to that moment only.
export function firstHour(candles, created, look, until = null) {
  if (!Array.isArray(candles) || !Number.isFinite(created) || !Number.isFinite(look)) return null;
  const stop = Number.isFinite(until) && until > look ? until : Infinity;
  // A minute's row closes at its last trade, and in the minute the money left that trade can come after the removal.
  // So only minutes that had ended by then are read.
  const rows = candles.filter((r) => Array.isArray(r) && Number.isFinite(r[0]) && r[2] > 0 && r[0] + 60 <= stop).sort((a, b) => a[0] - b[0]);
  const end = created + HOUR;
  if (look > end) return null; // a first look after the recorded hour: nothing here is about what came after it
  // The price at the first look: the close of the last minute that began at or before it. Never a later one.
  const before = rows.filter((r) => r[0] <= look);
  const entry = before.length ? before[before.length - 1][2] : null;
  const after = rows.filter((r) => r[0] > look && r[0] <= end);
  const trading = {}, price = {};
  for (const m of EXIT_MINUTES) {
    const from = look + m * 60 - 60; // the minute that time falls in
    if (from > end) { trading[m] = null; price[m] = null; continue; } // past the end of the record: not observed
    const later = after.filter((r) => r[0] >= from);
    trading[m] = later.length > 0;
    price[m] = later.length && entry ? later[0][2] / entry : null; // the first price at or after that time
  }
  const last = after.length ? after[after.length - 1] : null;
  const open = !!last && last[0] >= end - OPEN_AT_END;
  return {
    trading, price,
    // Minutes from the first look to the last trade. null when it was still trading as the record ended.
    stopped_min: open ? null : last ? (last[0] - look) / 60 : 0,
    // Where it stopped: the last traded price against the price at the first look. Only for a launch that stopped.
    last_price: !open && last && entry ? last[2] / entry : null,
  };
}

// rows: one per launch with a first look:
//   { kind, hour: firstHour() or null, kept: money at the second look over money at the first (or null),
//     six: 'gone' (emptied, or half taken out) | 'dumped' (price down 80%) | 'kept' | null (not graded at six hours),
//     six_removed: true when the money left by a removal, maker: a wallet's address or null }
export function cohortStats(rows, { minN = 30 } = {}) {
  const stats = (list) => {
    const hours = list.filter((r) => r.hour);
    const share = (k, n) => (n >= minN ? round(k / n) : null);
    const trading = {}, price = {}, seen = {};
    for (const m of EXIT_MINUTES) {
      const observed = hours.filter((r) => r.hour.trading[m] !== null);
      const still = observed.filter((r) => r.hour.trading[m]);
      seen[m] = observed.length;
      trading[m] = share(still.length, observed.length);
      const px = still.map((r) => r.hour.price[m]).filter(Number.isFinite).sort((a, b) => a - b);
      price[m] = px.length >= minN ? round(quantile(px, 0.5), 2) : null;
    }
    // When trading stopped, with launches still trading at the end of the hour sorted last. A quarter point is only
    // given when that many launches really had stopped by then.
    const stops = hours.map((r) => (r.hour.stopped_min === null ? Infinity : r.hour.stopped_min)).sort((a, b) => a - b);
    const point = (p) => { const v = quantile(stops, p); return hours.length >= minN && Number.isFinite(v) ? Math.round(v) : null; };
    const stopped = hours.filter((r) => r.hour.stopped_min !== null);
    const lastPx = stopped.map((r) => r.hour.last_price).filter(Number.isFinite);
    const kept = list.map((r) => r.kept).filter((x) => typeof x === 'number' && Number.isFinite(x));
    const six = list.filter((r) => ['gone', 'dumped', 'kept'].includes(r.six));
    const makers = new Map();
    for (const r of list) if (r.maker) makers.set(r.maker, (makers.get(r.maker) ?? 0) + 1);
    return {
      n: list.length, hour_n: hours.length, no_hour_record: list.length - hours.length,
      trading, price, seen,
      stop: [point(0.25), point(0.5), point(0.75)],
      stopped_n: stopped.length, stopped_share: share(stopped.length, hours.length),
      // Of those that stopped and had a price on both sides: how many last traded at or above the first look's price.
      stopped_priced: lastPx.length, stopped_above: share(lastPx.filter((x) => x >= 1).length, lastPx.length),
      half_gone: share(kept.filter((x) => x < 0.5).length, kept.length), half_n: kept.length,
      six_n: six.length, six_gone: share(six.filter((r) => r.six === 'gone').length, six.length),
      six_removed: six.length >= minN ? six.filter((r) => r.six === 'gone' && r.six_removed).length : null,
      six_dumped: six.length >= minN ? six.filter((r) => r.six === 'dumped').length : null,
      with_maker: [...makers.values()].reduce((s, v) => s + v, 0), makers: makers.size, top_maker: makers.size ? Math.max(...makers.values()) : 0,
    };
  };
  const out = { all: stats(rows), rest: {} };
  for (const k of KINDS) {
    const list = rows.filter((r) => r.kind === k);
    out[k] = list.length >= minN ? stats(list) : null;
    // Every other launch, for a comparison that does not count the group against itself.
    const rest = rows.filter((r) => r.kind !== k);
    out.rest[k] = rest.length >= minN ? stats(rest) : null;
  }
  return out;
}
