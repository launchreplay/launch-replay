#!/usr/bin/env node
// Commands:
//   usage            CoinGecko's own call meter next to our local count
//   dexes            list Solana venue ids (needed to tune discovery)
//   tick [--max N]   one pass of the logger, at most N snapshots
//   run              the loop, every two minutes. Only starts when LONGTAIL_HOST=remote
//   report           what is in the local store. No network
//   card [--horizon h1] [--version v0.6] [--json]   each check against what happened to the launches. No network
//   late <address> [--json]   one late read of a token or pool that never had a look (see late.mjs)
//   serve [--dir site/dist] [--port 8787] [--host 127.0.0.1] [--caller-header x-forwarded-for]   the built site, answering late reads for pasted addresses
import { fileURLToPath } from 'node:url';
import { CONFIG, VERSION } from './config.mjs';
import { openDb } from './db.mjs';
import { createCoinGecko, BudgetError } from './coingecko.mjs';
import { createSolana } from './solana.mjs';
import { createLogger } from './logger.mjs';
import { createGrader } from './outcomes.mjs';
import { createCandles } from './candles.mjs';
import { buildCard, cardText } from './card.mjs';
import { createLate } from './late.mjs';
import { createSite } from './serve.mjs';
import { createWatch } from './watch.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
try { process.loadEnvFile(root + '.env'); } catch { /* no .env: the environment must already hold the settings */ }

const [cmd = 'help', ...args] = process.argv.slice(2);
const flag = (name, dflt) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : dflt; };
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

const db = openDb(flag('--db', process.env.LONGTAIL_DB ?? root + 'data/longtail.db'));
const net = () => {
  const cg = createCoinGecko({ apiKey: process.env.COINGECKO_API_KEY, db, budget: CONFIG.budget, onWarn: (m) => log('WARNING', m) });
  const sol = createSolana({ rpcUrl: process.env.SOLANA_RPC_URL ?? 'https://api.mainnet-beta.solana.com', db, minIntervalMs: CONFIG.budget.rpcMinIntervalMs });
  const watcher = createWatch({ sol, db, cfg: CONFIG, log });
  const grader = createGrader({ cg, db, cfg: CONFIG, log, watcher });
  const candler = createCandles({ cg, db, cfg: CONFIG, log });
  return { cg, sol, grader, logger: createLogger({ cg, sol, db, cfg: CONFIG, version: VERSION, log, grader, candler, watcher }) };
};
// A late read uses the logger's own reads, and nothing of its loop: no grading and no candle passes.
// It runs beside the watching, from the same address, so it reads Solana at half the watching's pace.
const lateReader = () => {
  const cg = createCoinGecko({ apiKey: process.env.COINGECKO_API_KEY, db, budget: CONFIG.budget, onWarn: (m) => log('WARNING', m) });
  const sol = createSolana({ rpcUrl: process.env.SOLANA_RPC_URL ?? 'https://api.mainnet-beta.solana.com', db, minIntervalMs: CONFIG.budget.rpcMinIntervalMs * 2 });
  const logger = createLogger({ cg, sol, db, cfg: CONFIG, version: VERSION, log });
  return { cg, late: createLate({ cg, sol, db, cfg: CONFIG, version: VERSION, logger, log }) };
};
// Our own count starts at zero on a fresh store. CoinGecko's meter knows about calls made elsewhere with the same
// key, so the count is moved up to it. Returns false when the meter could not be read.
const syncMeter = async (cg) => {
  const m = await cg.usage();
  const theirs = Number(m.body?.api_key_current_total_monthly_calls ?? m.body?.current_total_monthly_calls);
  if (!m.ok || !Number.isFinite(theirs)) return false;
  db.callsAtLeast('coingecko', theirs);
  return true;
};
let keepOpen = false;

try {
  if (cmd === 'usage') {
    const { cg } = net();
    const r = await cg.usage();
    if (!r.ok) console.log('usage read failed, status', r.status);
    else console.log(JSON.stringify(r.body, null, 2));
    console.log('our own count:', cg.calls(), 'of a hard stop at', CONFIG.budget.coingeckoHardStop);
  } else if (cmd === 'dexes') {
    const { cg } = net();
    for (let page = 1; page <= Number(flag('--pages', 3)); page++) {
      const r = await cg.dexes(CONFIG.network, page);
      if (!r.ok) { console.log('read failed, status', r.status); break; }
      for (const d of r.body.data ?? []) console.log(d.id, '|', d.attributes?.name);
      if ((r.body.data ?? []).length < 100) break;
    }
  } else if (cmd === 'tick') {
    const { logger } = net();
    console.log(JSON.stringify(await logger.tick({ maxSnapshots: Number(flag('--max', Infinity)) })));
  } else if (cmd === 'run') {
    if (process.env.LONGTAIL_HOST !== 'remote') {
      console.error('The loop only runs on the remote box. Set LONGTAIL_HOST=remote there. Use "tick" for a single pass.');
      process.exit(2);
    }
    const { cg, logger } = net();
    // Our own count starts at zero on a fresh store. CoinGecko's meter knows about calls made elsewhere
    // with the same key, so start from whichever is higher.
    const meter = await cg.usage();
    const theirs = Number(meter.body?.api_key_current_total_monthly_calls ?? meter.body?.current_total_monthly_calls);
    if (meter.ok && Number.isFinite(theirs)) log('call count: ours', db.callsAtLeast('coingecko', theirs), '| CoinGecko says', theirs);
    else log('WARNING could not read the CoinGecko meter; relying on our own count of', cg.calls());

    let stop = false, wake = () => {};
    const halt = () => { stop = true; wake(); };
    process.on('SIGINT', halt);
    process.on('SIGTERM', halt);
    let passes = 0;
    while (!stop) {
      const started = Date.now();
      if (++passes % CONFIG.budget.meterEveryTicks === 0) {
        // The same key may be used elsewhere. Our count only ever moves up to CoinGecko's.
        const m = await cg.usage();
        const n = Number(m.body?.api_key_current_total_monthly_calls ?? m.body?.current_total_monthly_calls);
        if (m.ok && Number.isFinite(n)) db.callsAtLeast('coingecko', n);
      }
      try { log('tick', JSON.stringify(await logger.tick())); }
      catch (e) { if (e instanceof BudgetError) throw e; log('tick failed:', e.message); }
      const wait = CONFIG.discovery.everyMs - (Date.now() - started);
      if (wait > 0 && !stop) await new Promise((r) => { const t = setTimeout(r, wait); wake = () => { clearTimeout(t); r(); }; });
    }
    log('stopped');
  } else if (cmd === 'report') {
    const q = (sql) => db.raw.prepare(sql).all();
    console.log('calls by endpoint:', q(`SELECT vendor, endpoint, COUNT(*) n, SUM(status BETWEEN 200 AND 299) ok FROM api_calls GROUP BY 1, 2 ORDER BY n DESC`));
    console.log('pools:', q(`SELECT admitted, reason, COUNT(*) n FROM pools GROUP BY 1, 2 ORDER BY n DESC`));
    console.log('screens:', q(`SELECT stage, screener_version v, status, reason, COUNT(*) n FROM screens GROUP BY 1, 2, 3, 4 ORDER BY n DESC`));
    console.log('ticks:', q(`SELECT COUNT(*) n, SUM(capped) capped, SUM(errors) errors, MIN(at) first, MAX(at) last FROM ticks`));
    // Looks that never happened. They are gaps in coverage and are reported as such, never filled in later.
    const late = new Date(Date.now() - 60 * 60_000).toISOString();
    console.log('missed first looks:', db.raw.prepare(`SELECT COUNT(*) n FROM pools p WHERE admitted = 1 AND first_seen_at < ?
      AND NOT EXISTS (SELECT 1 FROM snapshots s WHERE s.pool = p.pool AND s.stage = 't0')`).get(late).n);
    console.log('missed 30-minute looks:', db.raw.prepare(`SELECT COUNT(*) n FROM snapshots s WHERE s.stage = 't0' AND s.at < ?
      AND NOT EXISTS (SELECT 1 FROM snapshots x WHERE x.pool = s.pool AND x.stage = 't30')`).get(late).n);
  } else if (cmd === 'card') {
    const card = buildCard(db.cardRows(flag('--horizon', 'h1'), CONFIG.outcomes.version, flag('--version', VERSION.screener)),
      { horizon: flag('--horizon', 'h1'), screener: flag('--version', VERSION.screener), cfg: CONFIG, at: new Date().toISOString(),
        coverage: db.coverage(new Date(Date.now() - 15 * 60_000).toISOString()) });
    console.log(args.includes('--json') ? JSON.stringify(card, null, 2) : cardText(card));
  } else if (cmd === 'late') {
    const address = args.find((a) => !a.startsWith('--'));
    if (!address) { console.error('late needs a token or pool address'); process.exitCode = 2; }
    else {
      const { cg, late } = lateReader();
      if (!(await syncMeter(cg))) log('WARNING could not read the CoinGecko meter; relying on our own count of', cg.calls());
      const have = late.find(address);
      const r = have?.state === 'page' || have?.state === 'none' ? have : await late.read(address);
      if (args.includes('--json')) console.log(JSON.stringify(r, null, 2));
      else if (r.state !== 'done') console.log(r.state, r.why ?? r.pool ?? '', r.name ?? '');
      else {
        const d = r.look, l = d.looks[d.looks.length - 1];
        console.log(`${d.name} on ${d.dex}, pool ${d.pool}, opened ${d.created_at}`);
        console.log(`late read at ${l.at}: ${d.status}${d.why ? ` (${d.why})` : ''}`);
        for (const [k, c] of Object.entries(l.checks)) console.log(`  ${k.padEnd(20)} ${c ? c.state : 'none'}${c?.value !== null && c?.value !== undefined ? `  ${c.value}` : ''}${c?.note ? `  ${c.note}` : ''}`);
        console.log(`  money ${l.money}, first-minute buyers ${l.early_buyers}, still holding ${l.still_holding}, they hold ${l.held}; candles ${d.candles[0]?.rows.length ?? 0}, tape ${d.tape.length}`);
      }
      console.log('CoinGecko calls so far:', cg.calls());
    }
  } else if (cmd === 'serve') {
    const dir = flag('--dir', root + 'site/dist'), port = Number(flag('--port', 8787)), host = flag('--host', '127.0.0.1');
    const { cg, late } = lateReader();
    if (!(await syncMeter(cg))) log('WARNING could not read the CoinGecko meter; relying on our own count of', cg.calls());
    const site = createSite({ dir, late, cfg: CONFIG, log, callerHeader: flag('--caller-header', null) });
    const server = await site.listen(port, host);
    keepOpen = true;
    log(`serving ${dir} on http://${host}:${port}`);
    const stop = () => { server.close(); site.idle().finally(() => { db.close(); process.exit(0); }); };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
  } else {
    console.log('commands: usage | dexes | tick [--max N] | run | report | card [--horizon h1] [--version v0.6] [--json] | late <address> [--json] | serve [--dir site/dist] [--port 8787] [--host 127.0.0.1]');
  }
} catch (e) {
  if (e instanceof BudgetError) { console.error(e.message); process.exitCode = 3; }
  else throw e;
} finally {
  if (!keepOpen) db.close(); // the server closes the store itself, when it stops
}
