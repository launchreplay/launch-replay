// The site, served, with two questions it can answer live.
//   GET /api/look?a=<token or pool address>     "what about this token?" for an address that has no page
//   GET /api/wallet?a=<wallet address>          "what is in this wallet?": its tokens, set against the record
// Everything else is a file from the built site. The CoinGecko key never leaves this process.
//
// A late read takes about half a minute, so the answer comes in two steps: the first request starts the read and
// says "reading", and the page asks again until the answer is there. Reads run one at a time.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';
import { ADDRESS } from './late.mjs';

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8' };

// callerHeader: behind a proxy every request comes from the proxy's address, so one visitor's share would be
// everybody's. Name the header the proxy writes the visitor's address into (its last entry is used).
// wallet: optional (src/wallet.mjs). With it, a pasted address is first asked of Solana. A wallet gets its own
// page, and so does an address with no account at it: that is an emptied wallet or a mistyped address, and the
// wallet's page tells which. Neither costs a CoinGecko call.
export function createSite({ dir, late, cfg, wallet = null, now = Date.now, log = () => {}, callerHeader = null }) {
  const L = cfg.late, W = cfg.wallet, root = resolve(dir);
  const jobs = new Map(); // address -> { reading: true } | { at, answer }
  const asks = new Map(); // caller -> times it started a read
  const walletAsks = new Map(); // caller -> times it asked for a wallet
  const walletJobs = new Map(); // wallet -> the read under way
  const sorting = new Set(); // addresses being asked of Solana, before any read
  const sortAsks = new Map(); // caller -> times an address of its was asked of Solana
  let sortDay = '', sortsToday = 0;
  let line = Promise.resolve(), waiting = 0;
  let walletLine = Promise.resolve(), walletWaiting = 0;

  // An error's words for the log, with the pasted address taken out: it may be somebody's wallet, and no log keeps one.
  const quiet = (e, address) => String(e?.message ?? e).replaceAll(address, '<address>');
  // What goes to the page: never the facts behind a read, only the page's own fields.
  const send = (r) => (r.state === 'done' ? { state: 'done', pool: r.pool, look: r.look } : r.state === 'page' ? page(r.pool) : { state: r.state, why: r.why ?? null, name: r.name ?? null });
  // A launch that had a look of its own. Its page may have been taken down since; then a few fields stand in for it.
  const page = (pool) => ({ state: 'page', pool, has_page: existsSync(join(root, 'data', 'launch', `${pool}.json`)), brief: late.brief(pool) });

  function allowed(caller, book = asks, max = L.perCallerPerHour) {
    const hourAgo = now() - 3_600_000;
    const times = (book.get(caller) ?? []).filter((t) => t > hourAgo);
    if (times.length >= max) { book.set(caller, times); return false; }
    times.push(now()); book.set(caller, times);
    return true;
  }
  // One caller's reads in a UTC day, beside the hourly share, so one caller cannot take the whole day's reads
  // an hour at a time: caller -> { day, n }.
  const dayAsks = new Map(), dayWallets = new Map();
  const today = () => new Date(now()).toISOString().slice(0, 10);
  const dayFull = (book, caller, max) => { const e = book.get(caller); return !!e && e.day === today() && e.n >= (max ?? Infinity); };
  function dayAdd(book, caller, by = 1) {
    const d = today();
    let e = book.get(caller);
    if (!e || e.day !== d) {
      book.delete(caller);
      e = { day: d, n: 0 };
      book.set(caller, e);
      if (book.size > (L.callersKept ?? Infinity)) book.delete(book.keys().next().value);
    }
    e.n = Math.max(0, e.n + by);
  }
  // What has been sent in answer to asks today, in bytes: by everybody, and to each caller. An answer already in
  // hand costs no read but still costs bytes, so one caller asking for it over and over is stopped at their own
  // share long before the day's allowance is touched. Past the day's allowance every ask is turned away.
  let bytesDay = '', bytesToday = 0;
  const dayBytes = new Map();
  const sent = (n, caller) => { const d = today(); if (d !== bytesDay) { bytesDay = d; bytesToday = 0; } bytesToday += n; if (caller) dayAdd(dayBytes, caller, n); };
  // Every ask over the wire counts here, the ones that only check on a read under way included: so many a minute
  // from one caller, and so many from everybody. Past either, the ask is turned away before anything is looked up.
  // This is the exact count. The Worker in front keeps a rougher one (deploy/cloudflare/api-worker.mjs).
  const hits = new Map(); // caller -> { from, n }, oldest first
  let allFrom = 0, allN = 0;
  function tooMany(caller) {
    const t = now();
    if (bytesDay === today() && bytesToday >= (L.bytesPerDay ?? Infinity)) return 'daily-limit';
    if (dayFull(dayBytes, caller, L.bytesPerCallerPerDay)) return 'daily-limit';
    if (t - allFrom >= 60_000) { allFrom = t; allN = 0; }
    if (++allN > (L.asksPerMin ?? Infinity)) return 'busy';
    let h = hits.get(caller);
    if (!h || t - h.from >= 60_000) {
      hits.delete(caller);
      h = { from: t, n: 0 };
      hits.set(caller, h);
      if (hits.size > (L.callersKept ?? Infinity)) hits.delete(hits.keys().next().value);
    }
    return ++h.n > (L.asksPerCallerPerMin ?? Infinity) ? 'too-fast' : null;
  }
  // An ask that turned out to cost no read is handed back.
  const refund = (caller) => { asks.get(caller)?.pop(); dayAdd(dayAsks, caller, -1); };
  function tidy() {
    const old = now() - L.noneKeepMin * 60_000, hourAgo = now() - 3_600_000;
    for (const [k, j] of jobs) if (!j.reading && j.at < old) jobs.delete(k);
    // Never more answers in memory than this, however many addresses are thrown at the site: the oldest go first.
    if (jobs.size > (L.answersKept ?? Infinity)) for (const [k, j] of jobs) { if (!j.reading) jobs.delete(k); if (jobs.size <= L.answersKept) break; }
    for (const book of [asks, walletAsks, sortAsks]) for (const [k, t] of book) if (!t.some((x) => x > hourAgo)) book.delete(k);
  }

  // Returns [http status, body].
  function look(address, caller = 'local') {
    if (typeof address !== 'string' || !ADDRESS.test(address)) return [400, { state: 'none', why: 'not-an-address' }];
    tidy();
    const have = late.find(address);
    if (have?.state === 'page') return [200, page(have.pool)];
    if (have?.state === 'none') return [200, send(have)];
    if (have?.fresh) return [200, send(have)];
    const job = jobs.get(address);
    if (job?.reading) return [202, { state: 'reading' }];
    // An answer that is not a read ("nothing there", "try later") is kept for a while, so it is not asked again at once.
    if (job) return [200, job.answer];
    if (waiting >= L.queueMax) return [429, { state: 'refused', why: 'busy' }];
    if (dayFull(dayAsks, caller, L.perCallerPerDay)) return [429, { state: 'refused', why: 'daily-limit' }];
    if (!allowed(caller)) return [429, { state: 'refused', why: 'slow-down' }];
    dayAdd(dayAsks, caller);
    jobs.set(address, { reading: true });
    waiting++;
    const queue = () => { line = line.then(() => late.read(address)).catch((e) => { log(`late read crashed: ${quiet(e, address)}`); return { state: 'failed', why: 'error' }; }).then((r) => {
      waiting--;
      // A new read that did not come off leaves the earlier one standing.
      const answer = r.state !== 'done' && r.state !== 'page' && have?.look ? send(have) : send(r);
      if (r.state === 'done' || r.state === 'page') jobs.delete(address); // from here on the store answers
      else jobs.set(address, { at: now(), answer });
    }).catch((e) => {
      // Whatever went wrong after the read, the line goes on and the address can be asked again.
      log(`late read could not be answered: ${quiet(e, address)}`);
      jobs.set(address, { at: now(), answer: { state: 'failed', why: 'error', name: null } });
    }); };
    // An address with a late read on file is a token: nothing to ask.
    if (!wallet || have) { queue(); return [202, { state: 'reading' }]; }
    // Asking has its own allowance: a few at once, so many an hour from one caller, so many a day in all. Past any
    // of them the address is read as a token, exactly as it was before wallets could be pasted, and nothing is
    // handed back. So pasting addresses that lead nowhere can never be free.
    const day = new Date(now()).toISOString().slice(0, 10);
    if (day !== sortDay) { sortDay = day; sortsToday = 0; }
    if (sorting.size >= L.sortMax || sortsToday >= L.sortsPerDay || !allowed(caller, sortAsks, L.sortsPerCallerPerHour)) { queue(); return [202, { state: 'reading' }]; }
    sortsToday++;
    // What is at the address? One Solana read, outside the line, so a wallet never waits behind a token's read.
    // A wallet costs no late read, so the place in line and the caller's ask are handed back. A token and a pool
    // always have an account, so an address with none is never one of those.
    const sort = wallet.kind(address).then((k) => {
      if (k?.ok && (k.kind === 'wallet' || k.kind === 'none')) { waiting--; refund(caller); jobs.set(address, { at: now(), answer: { state: 'wallet' } }); }
      else queue(); // a token, a pool, or no answer from Solana: read it as before
    }).catch(() => queue()).finally(() => sorting.delete(sort));
    sorting.add(sort);
    return [202, { state: 'reading' }];
  }

  // A wallet's tokens. Reads run one at a time; an answer is reused for a few minutes, whoever asks.
  // Returns [http status, body].
  async function walletLook(address, caller = 'local') {
    if (!wallet) return [404, { state: 'none', why: 'no-such-question' }];
    if (typeof address !== 'string' || !ADDRESS.test(address)) return [400, { state: 'none', why: 'not-an-address' }];
    tidy();
    const have = wallet.cached(address);
    if (have) return [200, have];
    let job = walletJobs.get(address);
    if (!job) {
      if (walletWaiting >= W.queueMax) return [429, { state: 'refused', why: 'busy' }];
      if (dayFull(dayWallets, caller, W.perCallerPerDay)) return [429, { state: 'refused', why: 'daily-limit' }];
      if (!allowed(caller, walletAsks, W.perCallerPerHour)) return [429, { state: 'refused', why: 'slow-down' }];
      dayAdd(dayWallets, caller);
      walletWaiting++;
      job = walletLine.then(() => wallet.read(address)).catch((e) => { log(`wallet read crashed: ${quiet(e, address)}`); return { state: 'failed', why: 'error' }; })
        .finally(() => { walletWaiting--; walletJobs.delete(address); });
      walletJobs.set(address, job);
      walletLine = job;
    }
    const r = await job;
    return [r.state === 'refused' ? 429 : 200, r];
  }

  async function file(pathname) {
    let rel;
    try { rel = decodeURIComponent(pathname); } catch { return null; }
    if (rel.includes('\0')) return null;
    if (rel.endsWith('/')) rel += 'index.html';
    const full = resolve(root, '.' + rel);
    if (full !== root && !full.startsWith(root + sep)) return null; // never outside the built site
    // Windows device names, with or without an ending: "nul", "NUL.json", "con .html", "com1.txt".
    if (full.slice(root.length).split(sep).some((part) => /^(con|prn|aux|nul|conin\$|conout\$|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])$/i.test(part.split('.')[0].trim()))) return null;
    const type = TYPES[extname(full).toLowerCase()];
    if (!type) return null;
    try { return { body: await readFile(full), type }; } catch { return null; }
  }

  async function handler(req, res) {
    const head = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
    let who = null; // the caller, once it is known: what is sent counts against their day
    const json = (status, body) => { const text = JSON.stringify(body); sent(Buffer.byteLength(text), who); res.writeHead(status, { ...head, 'Content-Type': TYPES['.json'], 'Cache-Control': 'no-store' }); res.end(text); };
    try {
      if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { ...head, Allow: 'GET, HEAD' }); res.end(); return; }
      const url = new URL(req.url, 'http://site');
      if (url.pathname === '/api/look') {
        // Asking whether the question exists must not start a read.
        if (req.method === 'HEAD') { res.writeHead(200, { ...head, 'Content-Type': TYPES['.json'], 'Cache-Control': 'no-store' }); res.end(); return; }
        const named = callerHeader ? String(req.headers[callerHeader.toLowerCase()] ?? '').split(',').pop().trim() : '';
        const caller = named || req.socket?.remoteAddress || 'unknown', no = tooMany(caller);
        who = caller;
        if (no) { json(429, { state: 'refused', why: no }); return; }
        const [status, body] = look(url.searchParams.get('a') ?? '', caller);
        json(status, body);
        return;
      }
      if (url.pathname === '/api/wallet') {
        if (req.method === 'HEAD') { res.writeHead(wallet ? 200 : 404, { ...head, 'Content-Type': TYPES['.json'], 'Cache-Control': 'no-store' }); res.end(); return; }
        const named = callerHeader ? String(req.headers[callerHeader.toLowerCase()] ?? '').split(',').pop().trim() : '';
        const caller = named || req.socket?.remoteAddress || 'unknown', no = tooMany(caller);
        who = caller;
        if (no) { json(429, { state: 'refused', why: no }); return; }
        const [status, body] = await walletLook(url.searchParams.get('a') ?? '', caller);
        json(status, body);
        return;
      }
      if (url.pathname.startsWith('/api/')) { json(404, { state: 'none', why: 'no-such-question' }); return; }
      const f = await file(url.pathname);
      if (!f) { res.writeHead(404, { ...head, 'Content-Type': TYPES['.txt'] }); res.end('Not found'); return; }
      res.writeHead(200, { ...head, 'Content-Type': f.type, 'Cache-Control': f.type.startsWith('text/html') || f.type.startsWith('application/json') ? 'no-cache' : 'max-age=300' });
      res.end(req.method === 'HEAD' ? undefined : f.body);
    } catch (e) {
      log(`request failed: ${e?.message ?? e}`);
      if (!res.headersSent) json(500, { state: 'failed', why: 'error' }); else res.end();
    }
  }

  // Everything under way has finished: addresses being sorted, the line of late reads, and the line of wallet reads.
  const idle = async () => { while (sorting.size) await Promise.all([...sorting]); await line; await walletLine; };
  return { look, walletLook, handler, idle, listen: (port, host = '127.0.0.1') => new Promise((ok, bad) => { const s = createServer(handler); s.once('error', bad); s.listen(port, host, () => ok(s)); }) };
}
