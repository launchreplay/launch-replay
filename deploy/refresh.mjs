#!/usr/bin/env node
// Keeps the published site current with nobody at the keyboard. Meant to run on a schedule (twice a day, a little
// after the box's backups at 00:20 and 12:20 UTC) on the machine that holds the judge's cards.
//
//   node deploy/refresh.mjs --config path/to/refresh.json [--force] [--no-judge] [--no-deploy]
//
// One run:
//   1. finds the newest backup of the record in the bucket, and stops if it is the one already published;
//   2. downloads it;
//   3. has the judge read the launches that reached day three since the last run, under the caps given;
//   4. builds the site from that record and the judge's cards;
//   5. checks the build, and stops if it looks wrong;
//   6. publishes it to Cloudflare Pages.
// A run that stops leaves the published site as it was. Nothing secret passes through here: the AWS CLI and Wrangler
// read their own saved sign-ins, and the judge reads its key from the environment as it always does.
//
// The config file (JSON, kept out of the repo):
//   bucket, region        where the box puts its backups
//   awsProfile            optional: the AWS CLI profile to read the bucket with
//   pagesProject          the Cloudflare Pages project
//   wrangler              path to Wrangler's wrangler.js
//   wranglerProfile       optional: the Wrangler sign-in profile to publish with
//   workDir               where the downloaded record, the build and the log go
//   cards                 the judge's cards (default data/judge.db)
//   capSonnet, capHaiku   dollars each model may have cost in all, this run and every run before it. No cap, no judge.
//   maxCards              the most launches the judge reads in one run (default 60)
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync, rmSync, renameSync, statSync, readdirSync, cpSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

// How many files a built site holds.
export function countFiles(dir) {
  let n = 0;
  for (const e of readdirSync(dir, { withFileTypes: true })) n += e.isDirectory() ? countFiles(join(dir, e.name)) : 1;
  return n;
}

// Is this build fit to publish? Returns the reasons it is not; none means it is.
// `before`: how many files the last published build held. Most pages are launches from the last two days, so the
// count rises and falls with how many there were; only a build with under half as many is taken to have lost pages.
export function buildFaults(dir, before = null) {
  const faults = [];
  for (const f of ['index.html', '404.html', 'launch.html', 'report-card.html', 'feed.json', '_headers', '_routes.json', 'data/index.json']) if (!existsSync(join(dir, f))) faults.push(`no ${f}`);
  if (faults.length) return faults;
  const home = readFileSync(join(dir, 'index.html'), 'utf8');
  if (home.length < 5000 || !home.includes('Launch Replay')) faults.push('the home page is not the home page');
  // A token can be called anything, NaN included. Names are written inside <bdi>, so they are left out of this.
  if (/\b(NaN|undefined)\b/.test(home.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<bdi[\s\S]*?<\/bdi>/g, ''))) faults.push('the home page shows a missing number');
  if (/noindex/i.test(readFileSync(join(dir, '_headers'), 'utf8'))) faults.push('the build asks search engines to skip it');
  const n = countFiles(dir);
  if (Number.isFinite(before) && before > 0 && n < before * 0.5) faults.push(`${n} files, down from ${before}`);
  return faults;
}

// The newest backup among the bucket's listing (the Contents of list-objects-v2), or null.
export function newestBackup(contents) {
  const list = (contents ?? []).filter((o) => /(^|\/)longtail-[\d-]+\.db$/.test(o.Key) && o.Size > 0);
  list.sort((a, b) => (a.LastModified < b.LastModified ? -1 : a.LastModified > b.LastModified ? 1 : 0));
  return list.length ? list[list.length - 1] : null;
}

async function main() {
  const args = process.argv.slice(2);
  const flag = (name, dflt = null) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : dflt; };
  const cfgPath = flag('--config');
  if (!cfgPath || !existsSync(cfgPath)) { console.error('refresh needs --config <file>. See the top of deploy/refresh.mjs for what goes in it.'); return 2; }
  const cfg = JSON.parse(readFileSync(cfgPath, 'utf8'));
  for (const k of ['bucket', 'region', 'pagesProject', 'wrangler', 'workDir']) if (!cfg[k]) { console.error(`the config has no ${k}`); return 2; }
  const maxCards = cfg.maxCards ?? 60;
  if (!(Number.isInteger(maxCards) && maxCards > 0)) { console.error('maxCards must be a whole number above zero'); return 2; }
  const work = resolve(root, cfg.workDir), cards = resolve(root, cfg.cards ?? 'data/judge.db');
  mkdirSync(work, { recursive: true });
  const logFile = join(work, 'refresh.log');
  const log = (...a) => { const line = `${new Date().toISOString()} ${a.join(' ')}`; console.log(line); appendFileSync(logFile, line + '\n'); };
  // Runs one program, with no shell. Its output goes to the log, last lines only. Every program has a time limit, so
  // a stalled connection ends the run, and the limits together come to less than the age at which a lock is taken to be dead.
  const MIN = 60_000;
  const read = (file) => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return {}; } };
  const write = (file, value) => { writeFileSync(`${file}.tmp`, JSON.stringify(value, null, 2)); renameSync(`${file}.tmp`, file); };
  const run = (what, cmd, argv, { quiet = false, timeout = 10 * MIN, ...opts } = {}) => {
    const r = spawnSync(cmd, argv, { encoding: 'utf8', cwd: root, maxBuffer: 64 * 1024 * 1024, timeout, killSignal: 'SIGKILL', ...opts, env: { ...process.env, PYTHONUTF8: '1', WRANGLER_SEND_METRICS: 'false', CI: '1', ...(opts.env ?? {}) } });
    const text = `${r.stdout ?? ''}${r.stderr ?? ''}`.replace(/\x1b\[[0-9;]*m/g, '');
    const ok = r.status === 0;
    log(`${what}: ${ok ? 'ok' : `FAILED (${r.error?.message ?? `exit ${r.status}`})`}`);
    if (!(ok && quiet)) for (const l of text.split(/\r?\n/).filter((x) => x.trim()).slice(ok ? -4 : -12)) log(`  ${l.slice(0, 300)}`);
    return { ok, text, stdout: r.stdout ?? '' };
  };
  const aws = (argv) => ['--region', cfg.region, ...(cfg.awsProfile ? ['--profile', cfg.awsProfile] : []), ...argv];

  // One run at a time. A lock older than three hours was left by a run that died: every step has a time limit, and
  // together they come to under two hours. The lock is made in one step, so two runs started together can't both get it.
  const lock = join(work, 'refresh.lock'), mine = `${process.pid} ${Date.now()}`;
  try { if (Date.now() - statSync(lock).mtimeMs >= 3 * 3600_000) rmSync(lock, { force: true }); } catch { /* no lock */ }
  try { writeFileSync(lock, mine, { flag: 'wx' }); } catch { log('another run holds the lock; nothing done'); return 0; }
  try {
    const statePath = join(work, 'state.json');
    const state = read(statePath);

    const listed = run('list backups', 'aws', aws(['s3api', 'list-objects-v2', '--bucket', cfg.bucket, '--prefix', 'backups/', '--output', 'json']), { quiet: true });
    if (!listed.ok) return 1;
    let listing = {};
    try { listing = JSON.parse(listed.stdout || '{}'); } catch { log('the bucket listing could not be read'); return 1; }
    const newest = newestBackup(listing.Contents);
    if (!newest) { log('no backup in the bucket'); return 1; }
    if (newest.Key === state.key && newest.LastModified === state.modified && !args.includes('--force')) { log(`${newest.Key} is already published; nothing done`); return 0; }

    // A run that stopped after its download (a failed build, a failed publish) does not fetch the same backup again.
    const store = join(work, 'store.db'), part = join(work, 'store.part'), gotPath = join(work, 'download.json');
    const got = read(gotPath);
    if (existsSync(store) && got.key === newest.Key && got.modified === newest.LastModified) log(`${newest.Key} is already here; not downloaded again`);
    else {
      rmSync(part, { force: true });
      rmSync(gotPath, { force: true });
      if (!run(`download ${newest.Key} (${(newest.Size / 1e9).toFixed(2)} GB)`, 'aws', aws(['s3', 'cp', `s3://${cfg.bucket}/${newest.Key}`, part, '--only-show-errors']), { timeout: 30 * MIN }).ok) return 1;
      if (!existsSync(part) || statSync(part).size !== newest.Size) { log('the download is not the size the bucket gave; stopped'); return 1; }
      for (const f of [store, `${store}-wal`, `${store}-shm`]) rmSync(f, { force: true });
      renameSync(part, store);
      write(gotPath, { key: newest.Key, modified: newest.LastModified });
    }

    // The judge. Its failure does not hold the site back: the cards it already wrote are still there.
    const caps = [['--cap-sonnet', cfg.capSonnet], ['--cap-haiku', cfg.capHaiku]].filter(([, c]) => Number.isFinite(Number(c)) && Number(c) > 0).flatMap(([f, c]) => [f, String(c)]);
    if (args.includes('--no-judge') || !caps.length) log('judge: skipped');
    else run('judge', process.execPath, ['src/cli.mjs', 'judge', '--db', store, '--cards', cards, ...caps, '--max', String(maxCards)], { timeout: 40 * MIN });

    const dist = join(work, 'dist');
    if (!run('build', process.execPath, ['site/build.mjs', store, '--out', dist, '--api', 'api', ...(existsSync(cards) ? ['--cards', cards] : [])], { timeout: 20 * MIN }).ok) return 1;
    // --force is someone at the keyboard saying this build is the one to publish, whatever its size
    const faults = buildFaults(dist, args.includes('--force') ? null : state.files ?? null);
    if (faults.length) { log(`the build was NOT published: ${faults.join('; ')}`); return 1; }
    const files = countFiles(dist);

    if (args.includes('--no-deploy')) { log(`built ${files} files in ${dist}; not published (--no-deploy)`); return 0; }
    // Wrangler is run from a folder of its own, set up as deploy/cloudflare/wrangler.pages.example.toml says.
    const stage = join(work, 'pages');
    rmSync(stage, { recursive: true, force: true });
    mkdirSync(stage, { recursive: true });
    cpSync(join(root, 'deploy', 'cloudflare', 'functions'), join(stage, 'functions'), { recursive: true });
    writeFileSync(join(stage, 'wrangler.toml'), readFileSync(join(root, 'deploy', 'cloudflare', 'wrangler.pages.example.toml'), 'utf8')
      .replace('<PAGES_PROJECT>', () => cfg.pagesProject).replace('<PATH_TO>/site/dist', () => dist.replaceAll('\\', '/')));
    const published = run('publish', process.execPath, [resolve(root, cfg.wrangler), 'pages', 'deploy', '--branch', 'main', '--commit-dirty=true', ...(cfg.wranglerProfile ? ['--profile', cfg.wranglerProfile] : [])], { cwd: stage, timeout: 15 * MIN });
    if (!published.ok) return 1;

    write(statePath, { key: newest.Key, modified: newest.LastModified, files, at: new Date().toISOString() });
    log(`published ${newest.Key}: ${files} files`);
    return 0;
  } catch (e) {
    // Task Scheduler keeps nothing a program prints, so anything unforeseen goes in the log too.
    log(`stopped by an error: ${e?.stack ?? e}`);
    return 1;
  } finally {
    // only our own lock: a run that outlived its lock must not take away the next run's
    try { if (readFileSync(lock, 'utf8') === mine) rmSync(lock, { force: true }); } catch { /* already gone */ }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main();
