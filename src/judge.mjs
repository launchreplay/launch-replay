// The judge. A launch that is still standing at its day-three reading is read once more, in full (the day-three
// look, logger.mjs). The judge is a language model that reads that record and says how the launch is likely to stand
// at day seven: weak, unclear or holding up. Its call is kept with the model that made it, and graded at day seven
// like every other call on the site.
//
// What keeps it honest:
//   - It reads numbers and fixed words only. A token's name, its description and every address are left out, so
//     nothing a launch's maker wrote can speak to the model.
//   - Three separate reads, none shown the others. "Holding up" needs two of them and no "weak" among the three;
//     "weak" needs two; anything else is "unclear". A read that cannot be parsed is no read.
//   - A card's three reads are one model's. If that model fails, the whole card is read again by the next one.
//   - Every card keeps the model, the wording it was asked with, and a fingerprint of exactly what it was shown.
//   - It never says buy, sell, safe or risky. It says what the record shows.
import { createHash } from 'node:crypto';

export const CALLS = ['weak', 'unclear', 'holding_up'];
export const CALL_WORDS = { weak: 'Weak', unclear: 'Unclear', holding_up: 'Holding up' };
const sha = (s) => createHash('sha256').update(s).digest('hex').slice(0, 16);
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
// Three significant figures: enough to read, and fewer tokens.
const r3 = (v) => { const n = num(v); return n === null ? null : n === 0 ? 0 : Number(n.toPrecision(3)); };
const share = (k, n) => (num(k) !== null && num(n) !== null && n > 0 ? r3(k / n) : null);

// One look, cut down to what the judge reads. Numbers and fixed words only.
function lookFacts(l, createdAt) {
  if (!l) return null;
  const f = l.facts ?? {}, c = l.checks ?? {}, g = f.graduation ?? null, L = f.liquidity ?? {}, h = f.fingerprint?.history ?? null, rp = f.fingerprint?.repeat ?? null;
  const states = (want) => Object.entries(c).filter(([, v]) => v && v.state === want).map(([k]) => k);
  const min = (Date.parse(l.at) - Date.parse(createdAt)) / 60_000;
  return {
    minutes_after_open: Number.isFinite(min) ? Math.round(min) : null,
    checks_failed: states('fail'), checks_unread: states('unread'),
    money_in_pool_usd: r3(num(L.pool_money_onchain_usd) ?? f.real_money_usd), money_read_on_solana: num(L.pool_money_onchain_usd) !== null,
    holders: num(f.baseline?.holders), top10_holders_pct: r3(f.baseline?.top10_pct), coingecko_score: r3(f.baseline?.gt_score),
    first_minute_buyers: num(f.early_buyers), first_minute_buyers_hold_share: r3(f.held_onchain),
    first_minute_buyers_still_holding: share(f.early_buyers_still_holding, f.early_buyers_checked),
    first_minute_buyers_sold_out_share: r3(f.flow?.early_buyers_out), bought_then_sold_within_minute_share: r3(f.flow?.round_trip_share),
    biggest_first_minute_buyer_share: r3(f.flow?.top_buyer_share),
    creator_bought_in_first_minute: f.creator_bought ?? null, creator_holds_pct: r3(f.creator_holding_pct),
    more_can_be_minted: f.mint_live ?? null, wallets_can_be_frozen: f.freeze_live ?? null,
    same_name_launches_in_day_before: num(f.copy?.recent),
    first_buyers_paid_for_by_one_wallet: num(f.links?.linked),
    liquidity: { held_as: L.kind ?? null, one_wallet_can_take_share: r3(L.maker_lp_share ?? L.top_free_share), locked_for_good_share: r3(L.locked_share),
      nobody_can_take_it_out: L.lp_outstanding === false && f.born?.maker_is_wallet === false ? true : null, removals_seen: num(L.removes), removed_share: r3(L.removed_share) },
    maker: f.maker_record?.maker ? { earlier_pools: num(f.maker_record.pools_before), earlier_pools_it_took_money_out_of: num(f.maker_record.pulls_before) } : null,
    launchpad_sale: f.born?.route === 'curve' ? { minutes_on_sale: r3(f.born.minutes_on_curve), buyers: num(f.born.curve_trades?.buyers), sellers: num(f.born.curve_trades?.sellers),
      read_in_full: g?.complete ?? null, biggest_wallet_share_at_end: r3(g?.biggest?.share), biggest_wallet_holds_now: r3(g?.biggest?.holds_now_share), top10_share_at_end: r3(g?.top10_share),
      creator_holds_now: r3(g?.creator_holds_now_share), sale_buyers_checked_held_at_end: r3(g?.checked_left_curve_share), sale_buyers_checked_hold_now: r3(g?.checked_hold_now_share) } : null,
    biggest_buyers_history: h ? { read: num(h.read), with_long_trading_history: num(h.veterans), with_large_past_profit: num(h.big_winners) } : null,
    first_buyers_seen_first_into_5_or_more_earlier_launches: rp ? share(rp.seen_5_or_more, rp.buyers_checked) : null,
  };
}

// The price by the hour since the pool opened, as a few figures.
// Multiples ("_x") are against the close of the first hour on record. The first hour's open is often a stray launch
// price thousands of times under where the pool settles, so it is never the base.
export function priceSummary(rows) {
  const good = (Array.isArray(rows) ? rows : []).filter((x) => Array.isArray(x) && x.length >= 6 && x[1] > 0 && x[4] > 0).sort((a, b) => a[0] - b[0]);
  if (good.length < 3) return null;
  const base = good[0][4], t0 = good[0][0], last = good[good.length - 1];
  const hour = (r) => Math.round((r[0] - t0) / 3600);
  const peak = good.reduce((a, b) => (b[2] > a[2] ? b : a)), low = good.filter((r) => r[0] > peak[0]).reduce((a, b) => (a === null || b[3] < a[3] ? b : a), null);
  const dayAgo = good.filter((r) => r[0] <= last[0] - 86_400).slice(-1)[0] ?? null;
  const vol = (list) => list.reduce((s, r) => s + (num(r[5]) ?? 0), 0);
  const lastDay = good.filter((r) => r[0] > last[0] - 86_400), dayBefore = good.filter((r) => r[0] > last[0] - 172_800 && r[0] <= last[0] - 86_400);
  return {
    hours_on_record: hour(last) + 1, hours_with_a_trade: good.length,
    now_x: r3(last[4] / base), peak_x: r3(peak[2] / base), peak_at_hour: hour(peak), lowest_since_peak_x: low ? r3(low[3] / base) : null,
    change_over_last_24h: dayAgo ? r3(last[4] / dayAgo[4] - 1) : null,
    traded_usd_total: r3(vol(good)), traded_usd_last_24h: r3(vol(lastDay)), traded_usd_24h_before_that: r3(vol(dayBefore)),
    hours_with_a_trade_in_last_24: lastDay.length,
  };
}

// What the judge is shown for one launch. `row`: { pool, dex, created_at, looks: [{ stage, at, status, checks, facts }],
// outcomes: [{ horizon, class, cause, money_ratio, price_ratio, detail }], hourly: rows or null, watch: row or null }.
// Returns null when there is no day-three look to read.
// Nothing made after the day-three look goes in: no later grade, and no hour of price past it. A grade for a reading
// later than the judge's own (day seven) is never shown, whenever it was written: it is what the judge is graded on.
export function judgePacket(row, cfg) {
  const look = (stage) => (row.looks ?? []).filter((l) => l.stage === stage).slice(-1)[0] ?? null;
  const d3 = look(cfg.judge.reading);
  if (!d3) return null;
  const t0 = look('t0'), t30 = look('t30');
  const born = (t0 ?? d3).facts?.born ?? {};
  const order = (cfg.outcomes?.horizons ?? []).map((h) => h.id), upTo = order.indexOf(cfg.judge.reading), seen = Date.parse(d3.at);
  const before = (o) => { const i = order.indexOf(o.horizon), t = Date.parse(o.at ?? ''); return i >= 0 && i <= upTo && Number.isFinite(t) && t <= seen; };
  const hourly = Array.isArray(row.hourly) && Number.isFinite(seen) ? row.hourly.filter((r) => Array.isArray(r) && r[0] * 1000 <= seen) : row.hourly;
  const packet = {
    reading: cfg.judge.reading,
    venue: row.dex ?? null,
    pool_made_by: born.route === 'curve' ? 'a launchpad, after its sale ended' : born.maker_is_wallet === true ? 'a wallet' : 'not known',
    first_look: lookFacts(t0, row.created_at), second_look: lookFacts(t30, row.created_at), day_three_look: lookFacts(d3, row.created_at),
    price_by_the_hour: priceSummary(hourly),
    graded_readings: (row.outcomes ?? []).filter((o) => o.class !== 'missed' && before(o)).map((o) => ({ at: o.horizon, result: o.class, how: o.cause ?? null, money_against_first_look: r3(o.money_ratio),
      price_against_first_look: r3(o.price_ratio), trades_in_last_hour: num(o.detail?.trades_h1), money_left_seen_on_solana: r3(o.detail?.onchain?.money) })),
  };
  return packet;
}

// A plain rule to set the judge against: the money in the pool, and nothing else. Holding up when the pool holds at
// least what it held at the first look; weak when it holds under half; unclear otherwise, when it was not read, or
// when the two figures were not read the same way (one on Solana, one from the market-data provider).
export function plainRule(packet) {
  const A = packet?.first_look, B = packet?.day_three_look, a = A?.money_in_pool_usd, b = B?.money_in_pool_usd;
  if (num(a) === null || num(b) === null || !(a > 0) || A.money_read_on_solana !== B.money_read_on_solana) return 'unclear';
  return b >= a ? 'holding_up' : b < a / 2 ? 'weak' : 'unclear';
}

export const SYSTEM = `You are reading the record of one new Solana token launch. Its pool opened three days ago and it is still trading. Say how it is likely to stand four days from now, at day seven.

"Standing" at day seven means all of these: the pool still holds more than a tenth of the money it held at the first look; nobody has taken half of the pool's money out as liquidity; the price is above a fifth of what it was at the first look; and there were at least five trades in the last hour.

You are given a JSON record: what was read about two minutes after the pool opened, about thirty minutes later, and at day three; the price by the hour since it opened; and how the launch was graded at each reading so far. In the price by the hour, a figure whose name ends in "_x" is a multiple of the price at the end of the first hour on record. A graded reading's "result" rests on a market-data figure that stops moving when a pool stops trading; "money_left_seen_on_solana", where it is given, is the share of the first look's money that was read on Solana at that reading, and it is the better figure. The record holds numbers and fixed words only. A share is a fraction from 0 to 1 unless its name ends in "pct". null means it could not be read: treat a missing reading as unknown, never as good news. Most launches like this one are no longer standing by day seven.

Answer with one of three calls:
- "weak": the record points to it not standing at day seven.
- "holding_up": nothing in the record points that way, and several things point the other way.
- "unclear": the signs are mixed, or too much could not be read.

Give up to three reasons. Each reason is one short sentence that states something the record shows, with its figure. Write each one for a reader who has never seen this record and does not know its field names. Say a share as a percentage ("87% of the money it started with", never "0.869" or "share 1"). Write dollar amounts with a $ sign and round them ("$20,700", "$1.2 million"). Say "the first look" and "day three" for the readings, and "the first hour's price" for what the price multiples are measured against. Do not put a bare figure in brackets, and do not mention how confident you are. Do not give advice. Do not use the words buy, sell, invest, safe, risky, scam or rug. Do not guess at anything the record does not hold.`;

export const SCHEMA = {
  type: 'object', additionalProperties: false, required: ['call', 'confidence', 'reasons'],
  properties: {
    call: { type: 'string', enum: CALLS },
    confidence: { type: 'string', enum: ['low', 'medium', 'high'] },
    reasons: { type: 'array', items: { type: 'string' } },
  },
};

// One read's answer, checked. Returns null when it is not an answer: not JSON, a call that is not one of the three,
// or no reasons. Reasons are cut to three, and to a length a card can show.
export function parseRead(text) {
  let o;
  try { o = JSON.parse(String(text ?? '').trim().replace(/^```(?:json)?\s*|\s*```$/g, '')); } catch { return null; }
  if (!o || typeof o !== 'object' || !CALLS.includes(o.call)) return null;
  const reasons = (Array.isArray(o.reasons) ? o.reasons : []).filter((r) => typeof r === 'string' && r.trim()).map((r) => r.trim().replace(/\s+/g, ' ').slice(0, 240)).slice(0, 3);
  if (!reasons.length) return null;
  return { call: o.call, confidence: ['low', 'medium', 'high'].includes(o.confidence) ? o.confidence : 'low', reasons };
}

// Three reads into one call. "Holding up" needs two of the three and no "weak" among them; "weak" needs two.
export function settle(reads) {
  const n = (c) => reads.filter((r) => r.call === c).length;
  if (n('weak') >= 2) return 'weak';
  if (n('holding_up') >= 2 && n('weak') === 0) return 'holding_up';
  return 'unclear';
}

// llm: async ({ model, system, user, schema }) -> { ok, text, usage, cost_usd } or { ok: false, error, fatal }.
//      It refuses to spend past its cap by answering { ok: false, error: 'cap', fatal: true } (anthropic.mjs).
// cards: where cards are kept (cards.mjs): has(pool, reading, version), put(card).
export function createJudge({ llm, cards, cfg, now = Date.now, log = () => {} }) {
  const j = cfg.judge;
  const promptHash = sha(JSON.stringify([SYSTEM, SCHEMA]));
  // A card is a forecast of the day-seven reading. Once that reading is due, or is in, no card is written: it would
  // be made knowing the answer, or able to.
  const last = (cfg.outcomes?.horizons ?? []).slice(-1)[0] ?? null;
  const pastGrading = (row) => (row.outcomes ?? []).some((o) => o.horizon === last?.id) || !last || !(now() < Date.parse(row.created_at) + last.min * 60_000);

  // One card: the packet, three reads by one model, and what they settle on. The first model in the list that gives
  // three readable answers writes the card. Returns the card, or { failed } when no model did.
  async function read(row) {
    const packet = judgePacket(row, cfg);
    if (!packet) return { failed: 'no day-three look' };
    if (pastGrading(row)) return { failed: 'past day seven', skipped: true };
    const user = JSON.stringify(packet), packetHash = sha(user);
    let spent = 0, lastError = null;
    for (const model of j.models) {
      const reads = [], usage = { input_tokens: 0, output_tokens: 0 };
      let failed = null;
      for (let i = 0; i < j.runs && !failed; i++) {
        const a = await llm({ model: model.id, system: SYSTEM, user, schema: SCHEMA });
        spent += a.cost_usd ?? 0;
        if (!a.ok) { failed = a.error ?? 'error'; if (a.fatal) return { failed, fatal: true, cost_usd: spent }; break; }
        usage.input_tokens += a.usage?.input_tokens ?? 0; usage.output_tokens += a.usage?.output_tokens ?? 0;
        const parsed = parseRead(a.text);
        if (!parsed) { failed = 'an answer that could not be read'; break; }
        reads.push(parsed);
      }
      if (failed) { lastError = `${model.id}: ${failed}`; log(`judge ${row.pool}: ${lastError}`); continue; }
      const call = settle(reads);
      // The reasons shown are those of a read that made the settled call. When none did (the reads split between weak
      // and holding up), the card carries no reasons: none of the three argued for "unclear".
      const speaks = reads.find((r) => r.call === call) ?? { confidence: 'low', reasons: [] };
      const card = { pool: row.pool, reading: j.reading, version: j.version, at: new Date(now()).toISOString(), model: model.id, call, plain_rule: plainRule(packet),
        confidence: speaks.confidence, reasons: speaks.reasons, reads: reads.map((r) => r.call), packet_hash: packetHash, prompt_hash: promptHash, usage, cost_usd: Number(spent.toFixed(6)) };
      cards.put(card, packet);
      return card;
    }
    return { failed: lastError ?? 'no model answered', cost_usd: spent };
  }

  // Every launch with a day-three look and no card yet, in the order given, up to `max`. Stops at the first fatal
  // failure (the cap, no key, a key that is refused, no network): nothing after it could do better. A launch past its
  // day-seven mark is skipped and counted. A run also stops after a few launches in a row with no card: every failed
  // read is paid for, and a model that fails on each launch would spend its whole cap for nothing.
  async function run(rows, { max = Infinity } = {}) {
    const out = { cards: 0, failed: 0, skipped: 0, cost_usd: 0, calls: { weak: 0, unclear: 0, holding_up: 0 }, stopped: null };
    let streak = 0;
    for (const row of rows) {
      if (out.cards + out.failed >= max) break;
      if (cards.has(row.pool, j.reading, j.version)) continue;
      const c = await read(row);
      out.cost_usd += c.cost_usd ?? 0;
      if (c.skipped) { out.skipped++; continue; }
      if (c.failed) {
        out.failed++; streak++;
        if (c.fatal) { out.stopped = c.failed; break; }
        if (streak >= (j.stopAfterFailed ?? 3)) { out.stopped = `${streak} launches in a row could not be read (the last: ${c.failed})`; break; }
        continue;
      }
      streak = 0; out.cards++; out.calls[c.call]++;
    }
    out.cost_usd = Number(out.cost_usd.toFixed(4));
    return out;
  }

  return { read, run, promptHash };
}
