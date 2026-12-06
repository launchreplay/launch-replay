// The site, served, with one question it can answer live: "what about this token?" for an address that has no page.
//   GET /api/look?a=<token or pool address>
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
export function createSite({ dir, late, cfg, now = Date.now, log = () => {}, callerHeader = null }) {
  const L = cfg.late, root = resolve(dir);
  const jobs = new Map(); // address -> { reading: true } | { at, answer }
  const asks = new Map(); // caller -> times it started a read
  let line = Promise.resolve(), waiting = 0;

  // What goes to the page: never the facts behind a read, only the page's own fields.
  const send = (r) => (r.state === 'done' ? { state: 'done', pool: r.pool, look: r.look } : r.state === 'page' ? page(r.pool) : { state: r.state, why: r.why ?? null, name: r.name ?? null });
  // A launch that had a look of its own. Its page may have been taken down since; then a few fields stand in for it.
  const page = (pool) => ({ state: 'page', pool, has_page: existsSync(join(root, 'data', 'launch', `${pool}.json`)), brief: late.brief(pool) });

  function allowed(caller) {
    const hourAgo = now() - 3_600_000;
    const times = (asks.get(caller) ?? []).filter((t) => t > hourAgo);
    if (times.length >= L.perCallerPerHour) { asks.set(caller, times); return false; }
    times.push(now()); asks.set(caller, times);
    return true;
  }
  function tidy() {
    const old = now() - L.noneKeepMin * 60_000, hourAgo = now() - 3_600_000;
    for (const [k, j] of jobs) if (!j.reading && j.at < old) jobs.delete(k);
    for (const [k, t] of asks) if (!t.some((x) => x > hourAgo)) asks.delete(k);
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
    if (!allowed(caller)) return [429, { state: 'refused', why: 'slow-down' }];
    jobs.set(address, { reading: true });
    waiting++;
    line = line.then(() => late.read(address)).catch((e) => { log(`late read crashed: ${e?.message ?? e}`); return { state: 'failed', why: 'error' }; }).then((r) => {
      waiting--;
      // A new read that did not come off leaves the earlier one standing.
      const answer = r.state !== 'done' && r.state !== 'page' && have?.look ? send(have) : send(r);
      if (r.state === 'done' || r.state === 'page') jobs.delete(address); // from here on the store answers
      else jobs.set(address, { at: now(), answer });
    }).catch((e) => {
      // Whatever went wrong after the read, the line goes on and the address can be asked again.
      log(`late read could not be answered: ${e?.message ?? e}`);
      jobs.set(address, { at: now(), answer: { state: 'failed', why: 'error', name: null } });
    });
    return [202, { state: 'reading' }];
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
    const json = (status, body) => { res.writeHead(status, { ...head, 'Content-Type': TYPES['.json'], 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body)); };
    try {
      if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { ...head, Allow: 'GET, HEAD' }); res.end(); return; }
      const url = new URL(req.url, 'http://site');
      if (url.pathname === '/api/look') {
        // Asking whether the question exists must not start a read.
        if (req.method === 'HEAD') { res.writeHead(200, { ...head, 'Content-Type': TYPES['.json'], 'Cache-Control': 'no-store' }); res.end(); return; }
        const named = callerHeader ? String(req.headers[callerHeader.toLowerCase()] ?? '').split(',').pop().trim() : '';
        const [status, body] = look(url.searchParams.get('a') ?? '', named || req.socket?.remoteAddress || 'unknown');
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

  return { look, handler, idle: () => line, listen: (port, host = '127.0.0.1') => new Promise((ok, bad) => { const s = createServer(handler); s.once('error', bad); s.listen(port, host, () => ok(s)); }) };
}
