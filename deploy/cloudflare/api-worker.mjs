// The door between the site on Cloudflare and the live server that sits beside the store.
//
// The site's pages are plain files. Two questions need the store and the CoinGecko key, so they are answered by
// src/serve.mjs on the collector's box: /api/look and /api/wallet. That box takes no connections from outside. It
// keeps one tunnel open to Cloudflare, and this Worker is the only thing that can send a request down it (the BOX
// binding, a Workers VPC service). The Worker has no address of its own: the site's /api function calls it through
// a service binding.
//
// It lets through as little as it can: two paths, GET only, one address, nothing else from the visitor's request.
// A visitor gets so many asks a minute before any of them reach the box. The box keeps its own limits as well
// (src/config.mjs, late and wallet): so many reads an hour for one visitor, and so many a day in all, which is
// what bounds the CoinGecko calls a visitor can cause.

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

const HEAD = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
const json = (status, body, more = {}) => new Response(body === null ? null : JSON.stringify(body), { status, headers: { ...HEAD, ...more } });

// request: what the visitor sent. box: something with fetch() that reaches the live server. limiter: optional,
// something with limit({ key }) that says whether this visitor may ask again yet.
export async function answer(request, { box, limiter = null, log = () => {} } = {}) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return json(405, null, { Allow: 'GET, HEAD' });
  let url;
  try { url = new URL(request.url); } catch { return json(400, { state: 'none', why: 'not-an-address' }); }
  if (!QUESTIONS.has(url.pathname)) return json(404, { state: 'none', why: 'no-such-question' });
  // Asking whether the question exists starts nothing and reaches nothing.
  if (request.method === 'HEAD') return json(200, null);
  const address = url.searchParams.get('a') ?? '';
  if (!ADDRESS.test(address)) return json(400, { state: 'none', why: 'not-an-address' });
  if (!box) return json(503, { state: 'failed', why: 'error' });

  // Cloudflare writes the visitor's address into this header itself; a visitor cannot set it.
  const caller = callerKey(request.headers.get('cf-connecting-ip'));
  if (limiter) {
    let ok = true;
    try { ok = (await limiter.limit({ key: caller })).success !== false; } catch (e) { log(`limiter failed: ${e?.message ?? e}`); }
    if (!ok) return json(429, { state: 'refused', why: 'slow-down' }, { 'Retry-After': '60' });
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
export default {
  fetch: (request, env) => answer(request, { box: env.BOX, limiter: env.ASKS ?? null, log: (m) => console.log(m) }),
};
