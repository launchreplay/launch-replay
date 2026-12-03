#!/usr/bin/env node
// Commands:
//   usage            CoinGecko's own call meter next to our local count
//   dexes            list Solana venue ids (needed to tune discovery)
//   tick [--max N]   one pass of the logger, at most N snapshots
//   run              the loop, every two minutes. Only starts when LONGTAIL_HOST=remote
//   report           what is in the local store. No network
import { fileURLToPath } from 'node:url';
import { CONFIG, VERSION } from './config.mjs';
import { openDb } from './db.mjs';
import { createCoinGecko, BudgetError } from './coingecko.mjs';
import { createSolana } from './solana.mjs';
import { createLogger } from './logger.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
try { process.loadEnvFile(root + '.env'); } catch { /* no .env: the environment must already hold the settings */ }

const [cmd = 'help', ...args] = process.argv.slice(2);
const flag = (name, dflt) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : dflt; };
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

const db = openDb(process.env.LONGTAIL_DB ?? root + 'data/longtail.db');
const net = () => {
  const cg = createCoinGecko({ apiKey: process.env.COINGECKO_API_KEY, db, budget: CONFIG.budget, onWarn: (m) => log('WARNING', m) });
  const sol = createSolana({ rpcUrl: process.env.SOLANA_RPC_URL ?? 'https://api.mainnet-beta.solana.com', db });
  return { cg, sol, logger: createLogger({ cg, sol, db, cfg: CONFIG, version: VERSION, log }) };
};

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
    const { logger } = net();
    let stop = false;
    process.on('SIGINT', () => { stop = true; });
    process.on('SIGTERM', () => { stop = true; });
    while (!stop) {
      const started = Date.now();
      try { log('tick', JSON.stringify(await logger.tick())); }
      catch (e) { if (e instanceof BudgetError) throw e; log('tick failed:', e.message); }
      const wait = CONFIG.discovery.everyMs - (Date.now() - started);
      if (wait > 0 && !stop) await new Promise((r) => setTimeout(r, wait));
    }
  } else if (cmd === 'report') {
    const q = (sql) => db.raw.prepare(sql).all();
    console.log('calls by endpoint:', q(`SELECT vendor, endpoint, COUNT(*) n, SUM(status BETWEEN 200 AND 299) ok FROM api_calls GROUP BY 1, 2 ORDER BY n DESC`));
    console.log('pools:', q(`SELECT admitted, reason, COUNT(*) n FROM pools GROUP BY 1, 2 ORDER BY n DESC`));
    console.log('screens:', q(`SELECT stage, screener_version v, status, reason, COUNT(*) n FROM screens GROUP BY 1, 2, 3, 4 ORDER BY n DESC`));
    console.log('ticks:', q(`SELECT COUNT(*) n, SUM(capped) capped, SUM(errors) errors, MIN(at) first, MAX(at) last FROM ticks`));
  } else {
    console.log('commands: usage | dexes | tick [--max N] | run | report');
  }
} catch (e) {
  if (e instanceof BudgetError) { console.error(e.message); process.exitCode = 3; }
  else throw e;
} finally {
  db.close();
}
