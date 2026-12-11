// The door between the site on Cloudflare and the live server that sits beside the store.
//
// The site's pages are plain files. Two questions need the store and the CoinGecko key, so they are answered by
// src/serve.mjs on the collector's box: /api/look and /api/wallet. That box takes no connections from outside. It
// keeps one tunnel open to Cloudflare, and this Worker is the only thing that can send a request down it (the BOX
// binding, a Workers VPC service). The Worker has no address of its own: the site's /api function calls it through
// a service binding.
//
// It lets through as little as it can: two paths, GET only, one address, nothing else from the visitor's request.
// A visitor gets so many asks a minute before any of them reach the box, and so does everybody together. Those two
// counts are a brake, kept in memory here (see localLimiter). The limits that are exact are the box's own
// (src/config.mjs, late and wallet): so many reads an hour for one visitor, and so many a day in all, counted in
// the store. Those are what bound the CoinGecko calls a visitor can cause.

export const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/; // the same test as src/late.mjs
const QUESTIONS = new Set(['/api/look', '/api/wallet']);
const PASSED_ON = new Set([200, 202, 400, 404, 429, 500]); // every status src/serve.mjs answers a question with
const WAIT_MS = 60_000; // a wallet read answers in one request and can take a while
const MAX_BYTES = 2_000_000;
export const CALLER_HEADER = 'x-lr-caller'; // the box is started with --caller-header x-lr-caller

// Whose share an ask counts against. An IPv4 visitor is the address. An IPv6 visitor is usually handed a whole
// /64 to pick addresses from, so the share belongs to the /64: otherwise one visitor is as many as they like.
// Anything that doesn't read as an address shares one allowance with everything else that doesn't.
export function callerKey(ip) {
  if (typeof ip !== 'string' || !ip) return 'unknown';
  const s = ip.trim().toLowerCase().split('%')[0];
  const v4 = /^(?:::ffff:)?(\d{1,3}(?:\.\d{1,3}){3})$/.exec(s);
  if (v4) return v4[1];
  if (!/^[0-9a-f:]+$/.test(s) || !s.includes(':')) return 'unknown';
  const halves = s.split('::');
  if (halves.length > 2) return 'unknown';
  const a = halves[0] ? halves[0].split(':') : [], b = halves[1] ? halves[1].split(':') : [];
  if (halves.length === 1 ? a.length !== 8 : a.length + b.length > 7) return 'unknown';
  const groups = halves.length === 2 ? [...a, ...Array(8 - a.length - b.length).fill('0'), ...b] : a;
  if (groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return 'unknown';
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}

// So many asks in a period for each key, counted in this one running copy of the Worker. Cloudflare runs several
// copies at once (seven answered 30 asks in a test on 2026-12-11) and starts fresh ones when it likes, so this
// only slows a source that hammers. The exact count is kept on the box, which is one process (src/serve.mjs,
// tooMany). Cloudflare's own rate-limit binding counts per copy in the same way: set to 90 a minute, it let 540
// asks in a row through from one address, so it is not used.
export function localLimiter({ limit, periodMs = 60_000, maxKeys = 5000, now = Date.now }) {
  const seen = new Map(); // key -> { from, n }, oldest first
  return { limit({ key }) {
    const t = now();
    let e = seen.get(key);
    if (!e || t - e.from >= periodMs) {
      seen.delete(key);
      e = { from: t, n: 0 };
      seen.set(key, e);
      for (const k of seen.keys()) { if (seen.size <= maxKeys) break; seen.delete(k); } // never more keys than this
    }
    if (e.n >= limit) return { success: false };
    e.n++;
    return { success: true };
  } };
}

const HEAD = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
const json = (status, body, more = {}) => new Response(body === null ? null : JSON.stringify(body), { status, headers: { ...HEAD, ...more } });

// request: what the visitor sent. box: something with fetch() that reaches the live server. limiter, everyone:
// optional, each something with limit({ key }) that says whether this visitor, and all visitors together, may ask
// again yet.
export async function answer(request, { box, limiter = null, everyone = null, log = () => {} } = {}) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return json(405, null, { Allow: 'GET, HEAD' });
  let url;
  try { url = new URL(request.url); } catch { return json(400, { state: 'none', why: 'not-an-address' }); }
  if (!QUESTIONS.has(url.pathname)) return json(404, { state: 'none', why: 'no-such-question' });
  // Asking whether the question exists starts nothing and reaches nothing.
  if (request.method === 'HEAD') return json(200, null);
  const address = url.searchParams.get('a') ?? '';
  if (!ADDRESS.test(address)) return json(400, { state: 'none', why: 'not-an-address' });
  // A browser says where a request was made from. One made by another site's page (an image tag there, say) is
  // turned away: otherwise any busy page could spend this site's allowance with its own visitors' browsers.
  // A request with no such word on it is not from a browser, and is counted like any other.
  const from = request.headers.get('sec-fetch-site');
  if (from && from !== 'same-origin' && from !== 'none') return json(403, { state: 'refused', why: 'elsewhere' });
  if (!box) return json(503, { state: 'failed', why: 'error' });

  // Cloudflare writes the visitor's address into this header itself; a visitor cannot set it.
  const caller = callerKey(request.headers.get('cf-connecting-ip'));
  if (limiter) {
    let ok = true;
    try { ok = (await limiter.limit({ key: caller })).success !== false; } catch (e) { log(`limiter failed: ${e?.message ?? e}`); }
    if (!ok) return json(429, { state: 'refused', why: 'too-fast' }, { 'Retry-After': '60' });
  }
  if (everyone) {
    let ok = true;
    try { ok = (await everyone.limit({ key: 'all' })).success !== false; } catch (e) { log(`limiter failed: ${e?.message ?? e}`); }
    if (!ok) return json(429, { state: 'refused', why: 'busy' }, { 'Retry-After': '60' });
  }

  let r;
  try {
    // The host named here is only a label: the binding always goes to the one service it was made for.
    r = await box.fetch(`http://box${url.pathname}?a=${address}`, { method: 'GET', headers: { [CALLER_HEADER]: caller, Accept: 'application/json' }, signal: AbortSignal.timeout(WAIT_MS) });
  } catch (e) {
    log(`the box did not answer: ${e?.message ?? e}`);
    return json(503, { state: 'failed', why: 'error' });
  }
  // Only the live server's own answers go back to the page: JSON, of a sane size, with a status it is known to use.
  if (!PASSED_ON.has(r.status) || !/json/i.test(r.headers.get('content-type') ?? '')) { log(`unexpected answer from the box: ${r.status}`); return json(503, { state: 'failed', why: 'error' }); }
  let text;
  try { text = await r.text(); JSON.parse(text); } catch { return json(503, { state: 'failed', why: 'error' }); }
  if (text.length > MAX_BYTES) return json(503, { state: 'failed', why: 'error' });
  return new Response(text, { status: r.status, headers: HEAD });
}

// Nothing is logged here that names an address: not the visitor's, and not the one they pasted.
// A page asks again every 2.5 seconds while a read runs, which is 24 asks a minute for each open page.
const ASKS = localLimiter({ limit: 60 }), EVERYONE = localLimiter({ limit: 600, maxKeys: 1 });
export default {
  fetch: (request, env) => answer(request, { box: env.BOX, limiter: ASKS, everyone: EVERYONE, log: (m) => console.log(m) }),
};
