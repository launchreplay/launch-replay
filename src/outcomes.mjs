// What became of each launch. Read at fixed times after the pool was created, and never rewritten.
// The rules are written out in OUTCOMES.md. Change a rule there and here together, under a new version.
import { BudgetError } from './coingecko.mjs';

const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const chunk = (arr, n) => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));

// A pool whose liquidity was taken out stays that way, so later readings carry it forward without another read.
// A pool that was only sold down is read again every time: buying can bring money back.
export const carries = (row) => row.cause === 'pulled' && (row.class === 'emptied' || row.class === 'pulled');

// One reading of a pool from CoinGecko's pool data, cut down to what the rules use.
// The price is in the pool's own money (SOL, USDC or USDT), so a move in the SOL price is not a move in the token.
export function readingFrom(attrs) {
  if (!attrs || typeof attrs !== 'object') return null;
  const h1 = attrs.transactions?.h1;
  const buys = num(h1?.buys), sells = num(h1?.sells);
  return {
    quote_units: num(attrs.quote_token_balance),
    price_quote: num(attrs.base_token_price_quote_token),
    quote_price_usd: num(attrs.quote_token_price_usd),
    trades_h1: buys !== null && sells !== null ? buys + sells : null,
  };
}

// The side of a liquidity event that is the pool's money, in units of that money. null when neither side is.
export const moneySide = (a, quoteMint) => (a?.quote_token_address === quoteMint ? a.quote_token_amount : a?.base_token_address === quoteMint ? a.base_token_amount : null);

// Liquidity events, cut down to how much money left the pool as liquidity after our first look, who took it and when.
// Only events after the first look count: the starting figure already reflects anything earlier.
// Money added back is taken off, so a wallet that adds 100 and removes 100 has taken nothing out.
// The share is of the money the pool held at our first look, or of what it held before the removals if it had grown.
export function pullsFrom(rows, { createdAt, firstLookAt, maker, startUnits, nowUnits, more = false }) {
  if (!Array.isArray(rows)) return null;
  const createdMs = Date.parse(createdAt), lookMs = Date.parse(firstLookAt);
  const events = rows.filter((r) => r && (r.kind === 'remove' || r.kind === 'add') && typeof r.w === 'string');
  const removes = events.filter((r) => r.kind === 'remove');
  // Every event must be placed in time and sized, or the totals cannot be trusted.
  const sized = Number.isFinite(lookMs) && events.every((r) => Number.isFinite(Date.parse(r.t)) && num(r.q) !== null);
  const after = events.filter((r) => Date.parse(r.t) >= lookMs);
  const removedAfter = after.filter((r) => r.kind === 'remove');
  const taken = removedAfter.reduce((s, r) => s + (num(r.q) ?? 0), 0);
  const added = after.filter((r) => r.kind === 'add').reduce((s, r) => s + (num(r.q) ?? 0), 0);
  const net = Math.max(0, taken - added);
  const by = new Map();
  for (const r of removedAfter) {
    const cur = by.get(r.w) ?? { w: r.w, units: 0, event_at: r.t };
    cur.units += num(r.q) ?? 0;
    if (r.t < cur.event_at) cur.event_at = r.t;
    by.set(r.w, cur);
  }
  const firstMs = removes.map((r) => Date.parse(r.t)).filter(Number.isFinite).sort((a, b) => a - b)[0];
  const whole = Math.max(startUnits ?? 0, net + (nowUnits ?? 0));
  return {
    more: more === true, removes: removes.length, removes_after_first_look: removedAfter.length,
    removed_units: sized ? taken : null, added_units: sized ? added : null, net_removed_units: sized ? net : null,
    removed_share: sized && startUnits !== null && nowUnits !== null && whole > 0 ? net / whole : null,
    first_remove_min: Number.isFinite(firstMs) && Number.isFinite(createdMs) ? (firstMs - createdMs) / 60_000 : null,
    removed_by_maker: maker ? by.has(maker) : null,
    removers: [...by.values()],
  };
}

// The rules. anchor: the pool at our first look. reading: the pool now, or null when CoinGecko no longer lists it.
// pulls: what the liquidity events say, or null when they were not read (the venue has none, or the money has not halved).
export function classify({ anchor, reading, pulls, cfg }) {
  const o = cfg.outcomes;
  if (!reading) return { class: 'delisted', cause: null, money_ratio: null, price_ratio: null, trades_h1: null };
  const ratio = (now, then) => (now !== null && then !== null && then > 0 ? now / then : null);
  const money = ratio(reading.quote_units, anchor?.quote_units ?? null);
  const price = ratio(reading.price_quote, anchor?.price_quote ?? null);
  const base = { money_ratio: money, price_ratio: price, trades_h1: reading.trades_h1 };
  if (money === null) return { class: 'unknown', cause: null, ...base };

  // A pull: half or more of the pool's money left as liquidity. Who did it is recorded beside it and decides nothing.
  const share = pulls?.removed_share ?? null;
  const pulled = share !== null && share >= o.pulledShare;
  // Can we say it was NOT pulled? Only when every event was read and sized.
  const notPulled = !!pulls && !pulls.more && share !== null && share < o.pulledShare;
  if (money <= o.emptiedRatio) {
    // The money is gone. It was taken out as liquidity, or sold down to nothing, or we cannot tell which.
    return { class: 'emptied', cause: pulled ? 'pulled' : notPulled ? 'sold-out' : 'unread', ...base };
  }
  if (pulled) return { class: 'pulled', cause: 'pulled', ...base }; // half or more was taken out, some is left
  // Liquidity events were read but not in full, and what we saw is short of a pull: the rest could tip it. No call.
  if (pulls && !notPulled) return { class: 'unknown', cause: null, ...base };
  if (price === null) return { class: 'unknown', cause: null, ...base };
  if (price <= o.dumpedPriceRatio) return { class: 'dumped', cause: 'sold', ...base };
  // No count of trades in the last hour: the pool cannot be told from a quiet one, so it is not called standing.
  if (reading.trades_h1 === null) return { class: 'unknown', cause: null, ...base };
  if (reading.trades_h1 < o.quietTrades) return { class: 'quiet', cause: null, ...base };
  return { class: 'standing', cause: null, ...base };
}

// Who was holding and who had sold, as far as our own looks saw. Kept beside the outcome, never part of the rule.
function holdersNote(facts) {
  const g = facts?.graduation;
  return {
    look: facts?.stage ?? null,
    creator_share_at_graduation: g?.creator_share ?? null, creator_holds: g?.creator_holds_now_share ?? null,
    biggest_share_at_graduation: g?.biggest?.share ?? null, biggest_holds: g?.biggest?.holds_now_share ?? null,
    curve_holders_left_with: g?.checked_left_curve_share ?? null, curve_holders_hold: g?.checked_hold_now_share ?? null,
    early_buyers_hold: facts?.held_onchain ?? null, early_tokens_gone: facts?.flow?.early_tokens_gone ?? null,
  };
}

// watcher: the watch (watch.mjs), when there is one. It adds what Solana says the pool holds at the moment of a grade.
// That is kept beside the grade and decides nothing here: the rules below are unchanged.
export function createGrader({ cg, db, cfg, now = Date.now, log = () => {}, watcher = null }) {
  const o = cfg.outcomes;
  const network = cfg.network;
  const iso = () => new Date(now()).toISOString();
  const order = new Map(o.horizons.map((h, i) => [h.id, i]));
  const ageMinOf = (p) => (now() - Date.parse(p.created_at)) / 60_000;
  const pastItsTime = (p, h) => ageMinOf(p) > h.min + Math.max(o.graceMin, h.min * o.graceShare);
  const absent = new Map(); // pool|reading -> how many passes in a row CoinGecko left the pool out

  // Every liquidity event of a pool, a few pages at most. "more" means there may be further events we did not read.
  async function readEvents(p) {
    const perPage = cfg.liquidity.eventsPerPage;
    const rows = [], seen = new Set();
    let cursor, more = false;
    for (let page = 0; page < o.eventPages; page++) {
      const r = await cg.liquidityEvents(network, p.pool, { per_page: perPage, cursor });
      if (!r.ok || !Array.isArray(r.body?.data)) return { ok: false, error: r.ok ? 'malformed' : (r.status || 'network') };
      let fresh = 0;
      for (const d of r.body.data) {
        const a = d?.attributes;
        if (!a) continue;
        const key = `${a.tx_hash}|${a.kind}|${a.tx_from_address}|${a.base_token_amount}|${a.quote_token_amount}`;
        if (seen.has(key)) continue;
        seen.add(key); fresh++;
        rows.push({ t: a.block_timestamp, w: a.tx_from_address, kind: a.kind, q: moneySide(a, p.quote_mint) });
      }
      const meta = r.body.meta;
      cursor = meta?.next_cursor ?? null;
      if (!cursor) {
        // A full page with nothing saying it was the last one may not be the last one.
        if (r.body.data.length >= perPage && (!meta || !('next_cursor' in meta))) more = true;
        break;
      }
      if (page === o.eventPages - 1 || fresh === 0) { more = true; break; } // out of pages, or the same page came back
    }
    return { ok: true, rows, more };
  }

  // Returns the result, or null when nothing was written because a read it needs failed. That reading is tried
  // again on the next pass, and recorded as missed if its time goes by first.
  async function gradeOne(p, h, attrs) {
    const t0 = db.snapshotGet(p.pool, 't0');
    const pd = t0?.packet?.pool_data ?? null;
    // The starting money was read a little before the look itself. Liquidity taken out after THAT moment is what counts.
    const anchor = pd ? { quote_units: num(pd.quote_token_balance), price_quote: num(pd.base_token_price_quote_token), at: t0.packet.pool_data_at ?? t0.packet.at } : null;
    const looks = db.looksFor(p.pool).filter((l) => l.stage === 't0' || l.stage === 't30'); // our own looks at the launch, oldest first
    const last = looks[looks.length - 1]?.facts ?? null;
    const maker = last?.born?.maker_is_wallet === true ? last.born.maker : null;
    const reading = readingFrom(attrs);
    const moneyRatio = reading && anchor && reading.quote_units !== null && anchor.quote_units > 0 ? reading.quote_units / anchor.quote_units : null;

    // Who took liquidity out. Read once the money has at least halved, on the venues that list these events.
    let pulls = null, pullsSource = null;
    if (cfg.liquidity.eventDexes.includes(p.dex) && moneyRatio !== null && moneyRatio <= o.eventsBelowRatio) {
      const ev = await readEvents(p);
      if (!ev.ok) { log(`outcome ${h.id} ${p.pool}: liquidity events unread (${ev.error}), will try again`); return null; }
      pulls = pullsFrom(ev.rows, { createdAt: p.created_at, firstLookAt: anchor.at, maker, startUnits: anchor.quote_units, nowUnits: reading.quote_units, more: ev.more });
      pullsSource = 'read';
    }

    const result = classify({ anchor, reading, pulls, cfg });
    let onchain = null;
    if (watcher) { try { const c = await watcher.readOne(p.pool); onchain = c?.ok ? { at: c.at, lp: c.lp, money: c.money } : null; } catch { onchain = null; } }
    const at = iso();
    const price = reading?.quote_price_usd ?? null;
    const usd = (units) => (units !== null && units !== undefined && price !== null ? units * price : null);
    db.tx(() => {
      db.outcomePut({ pool: p.pool, horizon: h.id, version: o.version, at, age_min: ageMinOf(p), late: false, class: result.class, cause: result.cause,
        money_ratio: result.money_ratio, price_ratio: result.price_ratio,
        detail: { trades_h1: result.trades_h1, anchor, money_now_units: reading?.quote_units ?? null, pulls_source: pullsSource,
          pulls: pulls ? { removes: pulls.removes, removes_after_first_look: pulls.removes_after_first_look, net_removed_units: pulls.net_removed_units, removed_usd: usd(pulls.net_removed_units),
            removed_share: pulls.removed_share, first_remove_min: pulls.first_remove_min, by_maker: pulls.removed_by_maker, more: pulls.more } : null,
          holders: holdersNote(last), onchain } });
      // A pull seen here goes into our own record, on the same terms as one seen at a look:
      // the maker, or a wallet that took out at least the floor.
      if (pulls) {
        const keep = pulls.removers.map((x) => ({ w: x.w, event_at: x.event_at, usd: usd(x.units) })).filter((x) => x.w === maker || (x.usd !== null && x.usd >= cfg.floorUsd));
        if (keep.length) db.pullsPut(p.pool, at, keep);
      }
    });
    return result;
  }

  // One pass: every reading that has come due.
  async function run({ max = o.perTick } = {}) {
    let done = 0, errors = 0;
    const counts = {};
    const bump = (c) => { counts[c] = (counts[c] ?? 0) + 1; done++; };
    const toRead = [], queued = new Set();

    for (let i = 0; i < o.horizons.length; i++) {
      const h = o.horizons[i];
      const room = max - done - toRead.length;
      if (room <= 0) break;
      const cutoff = new Date(now() - h.min * 60_000).toISOString();
      for (const p of db.outcomesDue(h.id, o.version, cutoff, room)) {
        // A pool that an EARLIER reading found pulled stays pulled. It is carried forward, marked as carried, without a read.
        const prev = db.outcomesFor(p.pool, o.version).filter((r) => carries(r) && order.get(r.horizon) < i).sort((a, b) => order.get(a.horizon) - order.get(b.horizon))[0];
        if (prev) {
          db.outcomePut({ pool: p.pool, horizon: h.id, version: o.version, at: iso(), age_min: ageMinOf(p), late: false, class: prev.class, cause: prev.cause,
            money_ratio: prev.money_ratio, price_ratio: prev.price_ratio, detail: { carried_from: prev.detail?.carried_from ?? prev.horizon, pulls: prev.detail?.pulls ?? null } });
          bump(prev.class);
        } else if (pastItsTime(p, h)) {
          // Too late to read. A pool's state today says nothing about its state then, so this reading is recorded as missed.
          db.outcomePut({ pool: p.pool, horizon: h.id, version: o.version, at: iso(), age_min: ageMinOf(p), late: true, class: 'missed', cause: null, detail: {} });
          bump('missed');
        } else if (!queued.has(p.pool)) { queued.add(p.pool); toRead.push({ p, h }); }
      }
    }

    for (const group of chunk(toRead, 50)) {
      const r = await cg.poolsMulti(network, group.map((g) => g.p.pool));
      if (!r.ok || !Array.isArray(r.body?.data)) { errors++; continue; } // nothing stored: tried again next pass, until its time is past
      const byAddr = new Map(r.body.data.filter((d) => d?.attributes?.address).map((d) => [d.attributes.address, d.attributes]));
      // A whole batch coming back with nothing in it is a bad answer, not a batch of dead pools.
      if (group.length > 1 && byAddr.size === 0) { errors++; continue; }
      for (const { p, h } of group) {
        const key = `${p.pool}|${h.id}`;
        try {
          const attrs = byAddr.get(p.pool) ?? null;
          if (!attrs) {
            // Left out of the answer. Only a second absence, on the next pass, makes it "delisted".
            const strikes = (absent.get(key) ?? 0) + 1;
            if (strikes < 2) { absent.set(key, strikes); continue; }
          }
          absent.delete(key);
          const res = await gradeOne(p, h, attrs);
          if (res) bump(res.class); else errors++;
        } catch (e) { if (e instanceof BudgetError) throw e; errors++; log(`error outcome ${h.id} ${p.pool}: ${e.message}`); }
      }
    }
    return { done, errors, counts };
  }

  return { run, gradeOne };
}
