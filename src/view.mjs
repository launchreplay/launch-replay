// The shape a look takes on a page. The site's build and the late read both write launch files, and both use these,
// so a late read's page and a launch's page are filled from the same fields. Pure functions: no network, no store.
import { CHECK_ORDER, reasonText } from './screener.mjs';

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

// The token's own part of a pool's name: "Buffett / SOL" is Buffett.
export const tokenName = (name) => (typeof name === 'string' && name.includes(' / ') ? name.split(' / ')[0].trim() : name ?? 'unnamed');

// Why a look flagged a launch, as one sentence. null when it did not, or when the sentence cannot be built.
export function whyOf(l) {
  if (l?.status !== 'flagged') return null;
  try { return reasonText({ status: l.status, reason: l.reason, checks: l.checks }); } catch { return null; }
}

export const minutesIn = (createdAt, at) => { const a = Date.parse(at), c = Date.parse(createdAt); return Number.isFinite(a) && Number.isFinite(c) ? (a - c) / 60_000 : null; };

// One look: { stage, at, status, reason, checks, facts } as stored, cut down to what a page shows.
export function lookView(l, createdAt) {
  return { stage: l.stage, at: l.at, min: minutesIn(createdAt, l.at), status: l.status, why: whyOf(l),
    checks: Object.fromEntries(CHECK_ORDER.map((c) => [c, l.checks[c] ? { state: l.checks[c].state, value: num(l.checks[c].value), limit: num(l.checks[c].limit), note: l.checks[c].note ?? null, reason: l.checks[c].reason ?? null,
      // the copy check names the big coin a token borrows its name from, and the same-amount check carries its share of the buying
      ...(typeof l.checks[c].coin === 'string' ? { coin: l.checks[c].coin.slice(0, 60), top: num(l.checks[c].top) } : {}), ...(num(l.checks[c].share) !== null ? { share: num(l.checks[c].share) } : {}) } : null])),
    // The pool's money as the look read it on Solana, when it did. CoinGecko's figure only moves when the pool trades,
    // so after the liquidity is taken out it can still show money that is no longer there.
    money: num(l.facts?.liquidity?.pool_money_onchain_usd) ?? num(l.facts?.real_money_usd), held: num(l.facts?.held_onchain), bought: num(l.facts?.first_minute_bought_share),
    early_buyers: num(l.facts?.early_buyers), still_holding: num(l.facts?.early_buyers_still_holding) };
}

export function bornView(facts) {
  const b = facts?.born;
  return b ? { route: b.route, maker_is_wallet: b.maker_is_wallet ?? null, minutes_on_curve: num(b.minutes_on_curve) } : null;
}

export function liquidityView(facts) {
  const L = facts?.liquidity;
  return L ? { kind: L.kind ?? 'tokens', maker_lp_share: num(L.maker_lp_share), locked_share: num(L.locked_share), top_free_share: num(L.top_free_share),
    removes: num(L.removes), removed_usd: num(L.removed_usd), first_remove_min: num(L.first_remove_min), removed_by_maker: L.removed_by_maker ?? null } : null;
}

// The wallet that made the pool, and what the record already held about it when the look was taken.
export function makerView(facts) {
  const b = facts?.born;
  return b?.maker_is_wallet === true && b.maker ? { w: b.maker, pools_before: num(facts.maker_record?.pools_before), pulls_before: num(facts.maker_record?.pulls_before) } : null;
}

// The biggest first-minute buyers against the record of earlier launches, as it stood at the look: how many of them
// had been first-minute buyers before, and how many of five or more launches.
export function buyersView(facts) {
  const r = facts?.fingerprint?.repeat;
  return r ? { checked: num(r.buyers_checked), seen_before: num(r.seen_before), seen_5: num(r.seen_5_or_more), bought_share: num(r.bought_by_seen_before), pools_in_record: num(r.pools_in_record) } : null;
}

// First-minute trades for the page: [seconds in, dollars, 1 for a buy and 0 for a sell].
export function tapeOf(rows, createdMs, mint) {
  const tape = [];
  for (const r of Array.isArray(rows) ? rows : []) {
    const sec = (Date.parse(r?.t) - createdMs) / 1000, usd = Number(r?.usd);
    if (Number.isFinite(sec) && Number.isFinite(usd)) tape.push([Math.round(sec * 10) / 10, Math.round(usd * 100) / 100, r.to === mint ? 1 : 0]);
  }
  return tape;
}

// Token pictures are taken from the market-data provider's own image hosts and nowhere else. Anything that is not a
// plain https address on one of them is dropped, and the letter shows instead.
const IMAGE_HOSTS = new Set(['assets.geckoterminal.com', 'coin-images.coingecko.com']);
export function safeTokenImage(u) {
  if (typeof u !== 'string' || !u || u.length > 300) return null;
  let url;
  try { url = new URL(u); } catch { return null; }
  if (url.protocol !== 'https:' || !IMAGE_HOSTS.has(url.hostname) || url.username || url.password || url.port) return null;
  if (!/^\/[\w\-./~]+$/.test(url.pathname) || /missing/i.test(url.pathname)) return null;
  return `https://${url.hostname}${url.pathname}`;
}
