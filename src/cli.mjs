#!/usr/bin/env node
// Commands:
//   usage            CoinGecko's own call meter next to our local count
//   dexes            list Solana venue ids (needed to tune discovery)
//   tick [--max N]   one pass of the logger, at most N snapshots
//   run              the loop, every two minutes. Only starts when LONGTAIL_HOST=remote
//   report           what is in the local store. No network
//   card [--horizon h1] [--version v0.6] [--json]   each check against what happened to the launches. No network
//   late <address> [--json]   one late read of a token or pool that never had a look (see late.mjs)
//   judge --cap-sonnet <dollars> [--cap-haiku <dollars>] [--cards data/judge.db] [--max N] [--dry]   the judge's card for each launch with a day-three look and no card yet
//                    Each model spends against its own cap, counted over every run. A model given no cap is not used.
//                    --dry shows what would be read and sends nothing. With no cap nothing is sent: there is no default.
//   wallet <address> [--json]   the tokens in a wallet, set against the record
//   serve [--dir site/dist] [--port 8787] [--host 127.0.0.1] [--caller-header x-forwarded-for]   the built site, answering late reads for pasted addresses
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { CONFIG, VERSION } from './config.mjs';
import { openDb } from './db.mjs';
import { createCoinGecko, BudgetError, KeyError } from './coingecko.mjs';
import { createSolana } from './solana.mjs';
import { createLogger } from './logger.mjs';
import { createGrader } from './outcomes.mjs';
import { createCandles } from './candles.mjs';
import { buildCard, cardText } from './card.mjs';
import { createLate } from './late.mjs';
import { createSite } from './serve.mjs';
import { createWallet } from './wallet.mjs';
import { createWatch } from './watch.mjs';
import { createJudge, judgePacket, plainRule } from './judge.mjs';
import { createAnthropic } from './anthropic.mjs';
import { openCards } from './cards.mjs';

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
// forVisitors: the live server's reader. Its CoinGecko calls have a day's allowance of their own and are never
// tried again, so nothing asked of the site can bring the collector's own stop forward by more than that.
const lateReader = ({ forVisitors = false } = {}) => {
  const cg = createCoinGecko({ apiKey: process.env.COINGECKO_API_KEY, db, budget: forVisitors ? { ...CONFIG.budget, maxRetries: 0 } : CONFIG.budget, onWarn: (m) => log('WARNING', m),
    dayCap: forVisitors ? { name: 'visitor-calls', max: CONFIG.budget.visitorCallsPerDay } : null });
  const sol = createSolana({ rpcUrl: process.env.SOLANA_RPC_URL ?? 'https://api.mainnet-beta.solana.com', db, minIntervalMs: CONFIG.budget.rpcMinIntervalMs * 2 });
  const logger = createLogger({ cg, sol, db, cfg: CONFIG, version: VERSION, log });
  const late = createLate({ cg, sol, db, cfg: CONFIG, version: VERSION, logger, log });
  return { cg, late, wallet: createWallet({ sol, cg, db, cfg: CONFIG, late, log }) };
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
        // The same key may be used elsewhere. Our count only ever moves up to CoinGecko's. A failure here (the store
        // busy with the live server's write, say) must not end the collecting: the check comes round again.
        try {
          const m = await cg.usage();
          const n = Number(m.body?.api_key_current_total_monthly_calls ?? m.body?.current_total_monthly_calls);
          if (m.ok && Number.isFinite(n)) db.callsAtLeast('coingecko', n);
        } catch (e) { if (e instanceof BudgetError) throw e; log('meter check failed:', e.message); }
      }
      try { log('tick', JSON.stringify(await logger.tick())); }
      catch (e) { if (e instanceof BudgetError) throw e; log('tick failed:', e.message); }
      const wait = CONFIG.discovery.everyMs - (Date.now() - started);
      if (wait > 0 && !stop) await new Promise((r) => { const t = setTimeout(r, wait); wake = () => { clearTimeout(t); r(); }; });
    }
    log('stopped');
  } else if (cmd === 'report') {
    // Each count as a small table. A fresh store has nothing in it yet, and says so.
    const show = (label, sql) => { const rows = db.raw.prepare(sql).all().map((r) => ({ ...r })); console.log(label); if (rows.length) console.table(rows); else console.log('  nothing yet'); };
    show('calls by endpoint:', `SELECT vendor, endpoint, COUNT(*) n, SUM(status BETWEEN 200 AND 299) ok FROM api_calls GROUP BY 1, 2 ORDER BY n DESC`);
    show('pools:', `SELECT admitted, reason, COUNT(*) n FROM pools GROUP BY 1, 2 ORDER BY n DESC`);
    show('screens:', `SELECT stage, screener_version v, status, reason, COUNT(*) n FROM screens GROUP BY 1, 2, 3, 4 ORDER BY n DESC`);
    show('passes:', `SELECT COUNT(*) n, SUM(capped) capped, SUM(errors) errors, MIN(at) first, MAX(at) last FROM ticks`);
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
  } else if (cmd === 'wallet') {
    // The tokens in a wallet, set against the record. Reads Solana, and CoinGecko once for every 50 tokens.
    const address = args.find((a) => !a.startsWith('--'));
    if (!address) { console.error('wallet needs a wallet address'); process.exitCode = 2; }
    else {
      const { cg, wallet } = lateReader();
      if (!(await syncMeter(cg))) log('WARNING could not read the CoinGecko meter; relying on our own count of', cg.calls());
      const r = await wallet.read(address);
      if (args.includes('--json')) console.log(JSON.stringify(r, null, 2));
      else if (r.state !== 'done') console.log(r.state, r.why ?? '');
      else {
        const said = (t) => (t.rec ? `${t.rec.kind}: ${t.rec.status}${t.rec.outcome ? `, ${t.rec.outcome.class} at ${t.rec.outcome.horizon}` : ''}` : t.sale ? 'in its launchpad sale' : 'not checked');
        console.log(`${r.counts.held} tokens (${r.tokens.filter((t) => t.rec).length} on record, ${r.tokens.filter((t) => t.fold).length} folded away), ${r.counts.nfts} NFTs, ${r.counts.money} money coins, prices: ${r.priced}`);
        for (const t of r.tokens.filter((x) => !x.fold).slice(0, 40)) console.log(`  ${String(t.name ?? t.mint.slice(0, 8)).padEnd(16)} ${(t.usd === null ? 'no price' : `$${t.usd.toFixed(2)}`).padStart(12)}${t.capped ? ' (capped)' : ''}  ${said(t)}`);
      }
      console.log('CoinGecko calls so far:', cg.calls());
    }
  } else if (cmd === 'judge') {
    // Every launch with a day-three look, oldest look first, with the looks and grades the judge is shown. A launch
    // whose day-seven reading is due or in gets no card: it would not be a forecast.
    const rows = db.raw.prepare("SELECT p.pool, p.dex, p.created_at FROM snapshots s JOIN pools p ON p.pool = s.pool WHERE s.stage = ? ORDER BY s.at").all(CONFIG.judge.reading).map((p) => ({
      ...p,
      looks: db.raw.prepare('SELECT stage, at, status, checks, facts FROM screens WHERE pool = ? ORDER BY at').all(p.pool).map((l) => ({ ...l, checks: JSON.parse(l.checks), facts: JSON.parse(l.facts) })),
      outcomes: db.outcomesFor(p.pool, CONFIG.outcomes.version),
      hourly: db.snapshotGet(p.pool, CONFIG.judge.reading)?.packet?.hourly?.rows ?? null,
    }));
    const cards = openCards(flag('--cards', root + 'data/judge.db'));
    const lastReading = CONFIG.outcomes.horizons[CONFIG.outcomes.horizons.length - 1];
    const tooLate = (r) => r.outcomes.some((o) => o.horizon === lastReading.id) || !(Date.now() < Date.parse(r.created_at) + lastReading.min * 60_000);
    const open = rows.filter((r) => !cards.has(r.pool, CONFIG.judge.reading, CONFIG.judge.version)), todo = open.filter((r) => !tooLate(r));
    const spentLine = () => CONFIG.judge.models.map((m) => { const r = cards.byModel().find((x) => x.model === m.id); return `${m.name} $${(r?.usd ?? 0).toFixed(4)} over ${r?.n ?? 0} calls`; }).join(', ');
    console.log(`${rows.length} launches with a day-three look, ${rows.length - open.length} already have a card, ${open.length - todo.length} past day seven with none. Spent so far: ${spentLine()}${cards.held() ? `; ${cards.held()} calls counted at their worst because no cost came back` : ''}.`);
    if (args.includes('--dry')) {
      for (const r of todo.slice(0, Number(flag('--max', 5)))) { const p = judgePacket(r, CONFIG); console.log(r.pool, '| plain rule:', plainRule(p), '| characters shown to the model:', JSON.stringify(p).length); if (args.includes('--show')) console.log(JSON.stringify(p, null, 1)); }
    } else {
      // A cap for each model, in dollars: the most that model may have cost in all, this run and every run before it.
      const caps = Object.fromEntries(CONFIG.judge.models.map((m) => [m.id, Number(flag(`--cap-${m.name}`, NaN))]).filter(([, c]) => Number.isFinite(c) && c > 0));
      const badCap = CONFIG.judge.models.find((m) => args.includes(`--cap-${m.name}`) && !(Number.isFinite(Number(flag(`--cap-${m.name}`, NaN))) && Number(flag(`--cap-${m.name}`, NaN)) > 0));
      if (badCap) { console.error(`--cap-${badCap.name} needs a number of dollars above zero after it. Nothing was sent.`); process.exitCode = 2; }
      else if (args.includes('--cap')) { console.error(`--cap is gone: give each model its own, ${CONFIG.judge.models.map((m) => `--cap-${m.name} <dollars>`).join(' ')}`); process.exitCode = 2; }
      else if (!Object.keys(caps).length) { console.error(`judge needs a cap for at least one model: ${CONFIG.judge.models.map((m) => `--cap-${m.name} <dollars>`).join(' ')}. It is the most that model may have cost in all, this run and every run before it.`); process.exitCode = 2; }
      else {
        const llm = createAnthropic({ apiKey: process.env.ANTHROPIC_API_KEY, ledger: cards, cfg: CONFIG, caps, log });
        const judge = createJudge({ llm: llm.message, cards, cfg: CONFIG, log });
        const out = await judge.run(todo, { max: Number(flag('--max', Infinity)) });
        console.log(JSON.stringify(out));
        console.log(`Spent in all: ${CONFIG.judge.models.map((m) => `${m.name} $${cards.spent(m.id).toFixed(4)} of ${caps[m.id] ? `a $${caps[m.id]} cap` : 'no cap (not used)'}`).join(', ')}.`);
      }
    }
    cards.close();
  } else if (cmd === 'serve') {
    const dir = flag('--dir', root + 'site/dist') ?? root + 'site/dist', port = Number(flag('--port', 8787)), host = flag('--host', '127.0.0.1');
    // The site is built from the store, and a fresh copy has neither. Say what to run instead of serving nothing.
    if (!existsSync(`${dir.replace(/[\\/]+$/, '')}/index.html`)) {
      console.error(`There is no built site in ${dir}.\nRun "node src/cli.mjs tick" to fill the store, then "node site/build.mjs --api api" to build the site from it.`);
      process.exitCode = 2;
    } else {
    const { cg, late, wallet } = lateReader({ forVisitors: true });
    if (!(await syncMeter(cg))) log('WARNING could not read the CoinGecko meter; relying on our own count of', cg.calls());
    const site = createSite({ dir, late, wallet, cfg: CONFIG, log, callerHeader: flag('--caller-header', null) });
    const server = await site.listen(port, host);
    keepOpen = true;
    log(`serving ${dir} on http://${host}:${port}`);
    const stop = () => { server.close(); site.idle().finally(() => { db.close(); process.exit(0); }); };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    }
  } else {
    console.log('commands: usage | dexes | tick [--max N] | run | report | card [--horizon h1] [--version v0.6] [--json] | late <address> [--json] | wallet <address> [--json] | judge --cap-sonnet <dollars> [--dry] | serve [--dir site/dist] [--port 8787] [--host 127.0.0.1]');
  }
} catch (e) {
  if (e instanceof BudgetError) { console.error(e.message); process.exitCode = 3; }
  else if (e instanceof KeyError) { console.error('No CoinGecko API key. Copy .env.example to .env and put your key after COINGECKO_API_KEY=.'); process.exitCode = 2; }
  else throw e;
} finally {
  if (!keepOpen) db.close(); // the server closes the store itself, when it stops
}
