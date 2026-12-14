// The site is built from the store alone. These tests build it from a small store and read what comes out.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { openDb } from '../src/db.mjs';
import { deriveFacts } from '../src/features.mjs';
import { screen } from '../src/screener.mjs';
import { CONFIG } from '../src/config.mjs';
import { cfg, packet, crowd, SOL } from './helpers.mjs';

const BUILD = fileURLToPath(new URL('../site/build.mjs', import.meta.url));
const HOSTILE = '<img src=x onerror=alert(1)>';
const c0site = Math.floor(Date.parse('2026-12-03T10:00:00Z') / 1000);

function store(dir, fill) {
  const path = join(dir, 'store.db');
  const db = openDb(path);
  fill(db);
  db.close();
  return path;
}
// One launch: its pool, a first look made by the real checks, and (if given) what happened an hour later.
function launch(db, { pool, mint, name, createdAt, change = (p) => p, outcome = null, version = 'v9.9', version30 = version, sol0 = 100, sol30 = null, change30 = (p) => p }) {
  db.poolPut({ pool, mint, quote_mint: SOL, dex: 'pumpswap', name: `${name} / SOL`, created_at: createdAt, first_seen_at: createdAt, real_money_usd: 15000, reserve_usd: 30000, admitted: true, reason: null });
  const at = new Date(Date.parse(createdAt) + 180_000).toISOString();
  const look = (stage, when, sol, v, alter) => {
    const p = packet({ first: crowd() });
    p.pool = { ...p.pool, address: pool, name: `${name} / SOL`, created_at: createdAt }; p.at = when; p.stage = stage;
    p.pool_data = { ...p.pool_data, quote_token_balance: String(sol) };
    p.lp = { ...p.lp, pool_balances: [{ mint: SOL, amount: sol }] };
    const q = alter(change(p));
    const facts = deriveFacts(q, cfg), result = screen(facts, cfg, v);
    db.snapshotPut(pool, stage, when, q);
    db.screenPut({ pool, stage, at: when, version: v, status: result.status, reason: result.reason, checks: result.checks, facts, packet_hash: 'x' });
    return result;
  };
  const result = look('t0', at, sol0, version, (p) => p);
  if (sol30 !== null) look('t30', new Date(Date.parse(createdAt) + 1_860_000).toISOString(), sol30, version30, change30);
  if (outcome) db.outcomePut({ pool, horizon: 'h1', version: cfg.outcomes.version, at: new Date(Date.parse(createdAt) + 3_660_000).toISOString(), age_min: 61, late: false, ...outcome, detail: outcome.detail ?? {} });
  return result.status;
}
// A launch's own page is drawn in the browser by app.js, from the launch's file. This draws it here, with just enough
// of a page for the script to run: the address names the launch, and the file is what "fetch" answers with.
// Returns the page's text. If drawing throws, the page still says "Loading this launch", and a test sees that.
const SCRIPTS = ['card.js', 'app.js'].map((f) => readFileSync(new URL(`../site/assets/${f}`, import.meta.url), 'utf8'));
async function drawLaunch(doc, pool = 'So11111111111111111111111111111111111111112') {
  const el = () => ({ html: '', hidden: false, textContent: '', dataset: {}, classList: { add() {}, remove() {} }, addEventListener() {}, querySelector: () => null, querySelectorAll: () => [],
    get innerHTML() { return this.html; }, set innerHTML(v) { this.html = v; }, offsetWidth: 0 });
  const root = el(), wait = el();
  const page = { title: '', body: { dataset: {} }, documentElement: { dataset: {} }, addEventListener() {}, getElementById: () => null, querySelectorAll: () => [],
    querySelector: (q) => (q === '#launch' ? root : q === '#launch-wait' ? wait : null) };
  const world = { document: page, location: { search: `?p=${pool}`, hash: '', href: '' }, innerWidth: 390, matchMedia: () => ({ matches: true }), localStorage: { getItem: () => null, setItem() {} },
    URLSearchParams, setTimeout: () => 0, clearTimeout() {}, requestAnimationFrame() {}, console,
    fetch: async () => ({ ok: true, headers: { get: () => 'application/json' }, json: async () => structuredClone(doc) }) };
  world.window = world;
  vm.createContext(world);
  for (const src of SCRIPTS) vm.runInContext(src, world);
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
  return { text: root.html.replace(/<svg[\s\S]*?<\/svg>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim(), failed: wait.textContent };
}
// A page's text as it is seen, without its markup or the words kept for screen readers alone, for reading what a
// table says row by row.
const plain = (html) => html.replace(/<span class="vh">[^<]*<\/span>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();
const build = (path, out) => spawnSync(process.execPath, [BUILD, path, '--out', out], { encoding: 'utf8' });
const pages = (out) => readdirSync(out).filter((f) => f.endsWith('.html')).map((f) => [f, readFileSync(join(out, f), 'utf8')]);

// The feed says each launch's call and where it sits on the list, as the build worked them out. These turn its words
// back into the fields a row is drawn from.
const CALL_S = { no_red_flags: 'passed', could_not_check_everything: 'unknown', flagged: 'flagged' };
const PLACE_G = { got_through: 'through', lost_its_money: 'gone', too_new: 'wait', second_look_missed: 'unjudged', flagged: 'flagged' };

test('the site builds from a store, counts what is there, and never prints a hole as a number', async () => {
  const { launchRow } = await import('../site/pages.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'lr-site-'));
  try {
    const statuses = [];
    const path = store(dir, (db) => {
      db.tickPut({ at: '2026-12-03T12:00:00.000Z', pages: 2, seen: 40, fresh: 3, admitted: 3, snapshots: 3, errors: 0, capped: false, note: null });
      // a wallet-made pool whose maker holds the liquidity: flagged, and pulled within the hour
      statuses.push(launch(db, { pool: 'PoolFlaggedAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', mint: 'MintFlaggedAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', name: 'PULLED', createdAt: '2026-12-03T10:00:00Z',
        change: (p) => { p.lp = { ...p.lp, mint_supply: '1000', holder_balance: '1000' }; return p; },
        outcome: { class: 'emptied', cause: 'pulled', money_ratio: 0, price_ratio: 1, detail: { pulls: { removes: 1, removed_usd: 15000, first_remove_min: 12, by_maker: true } } } }));
      // a clean launch that is still there an hour later, with a name that is an attack
      statuses.push(launch(db, { pool: 'PoolPassedAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', mint: 'MintPassedAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', name: HOSTILE, createdAt: '2026-12-03T10:30:00Z', sol30: 110,
        outcome: { class: 'standing', cause: null, money_ratio: 1.1, price_ratio: 1.2 } }));
      // a launch whose first minute could not be read, with nothing graded yet
      statuses.push(launch(db, { pool: 'PoolUnknownAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', mint: 'MintUnknownAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', name: 'BLIND', createdAt: '2026-12-03T11:50:00Z',
        change: (p) => { p.trades.first = { from: 0, to: 60, pages: 0, truncated: true, error: 500, rows: [] }; p.pool_data = { ...p.pool_data, quote_token_balance: null }; return p; } }));
      // the flagged launch has its first hour's candles on record: up, then down to a tenth
      const c0 = Math.floor(Date.parse('2026-12-03T10:00:00Z') / 1000);
      db.candlePut({ pool: 'PoolFlaggedAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', series: 'm1', at: '2026-12-03T11:03:00.000Z', rows: [[c0, 1, 2, 1, 2, 100], [c0 + 180, 2, 2.5, 2, 2.5, 400], [c0 + 300, 2.5, 3, 2.5, 3, 900], [c0 + 720, 3, 3, 0.1, 0.1, 5000], [c0 + 3540, 0.1, 0.1, 0.004, 0.004, 3]] });
      // a launch that failed nothing but had a third of its money left at minute 30 (still over the floor, so no check fails)
      statuses.push(launch(db, { pool: 'PoolDrainedAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', mint: 'MintDrainedAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', name: 'DRAINED', createdAt: '2026-12-03T10:40:00Z', sol0: 300, sol30: 100 }));
      // its second look was taken by a newer version of the checks, and found half the money gone: the two looks are still compared
      launch(db, { pool: 'PoolMixedAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', mint: 'MintMixedAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', name: 'MIXED', createdAt: '2026-12-03T10:41:00Z', sol0: 300, sol30: 149.9, version30: 'v9.10' });
      // exactly half left is through; this one also had an unread check at its second look, so it is not "passed every check"
      launch(db, { pool: 'PoolHalfAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', mint: 'MintHalfAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', name: 'HALF', createdAt: '2026-12-03T10:42:00Z', sol0: 300, sol30: 150,
        change30: (p) => { p.trades.first = { from: 0, to: 60, pages: 0, truncated: true, error: 500, rows: [] }; return p; } });
      // passed at the first look and flagged only at the second
      launch(db, { pool: 'PoolLateFlagAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', mint: 'MintLateFlagAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', name: 'LATEFLAG', createdAt: '2026-12-03T10:43:00Z', sol30: 100,
        change30: (p) => { p.lp = { ...p.lp, mint_supply: '1000', holder_balance: '1000' }; return p; } });
      // passed at the first look, and its second look never happened: more than an hour has gone by
      launch(db, { pool: 'PoolMissedAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', mint: 'MintMissedAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', name: 'MISSED', createdAt: '2026-12-03T10:10:00Z' });
      // a pool that was seen and not checked
      db.poolPut({ pool: 'PoolSmallAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', mint: 'MintSmall', quote_mint: SOL, dex: 'pumpswap', name: 'TINY / SOL', created_at: '2026-12-03T11:00:00Z', first_seen_at: '2026-12-03T11:02:00Z', real_money_usd: 900, reserve_usd: 1800, admitted: false, reason: 'under-floor' });
    });
    assert.deepEqual(statuses, ['flagged', 'passed', 'unknown', 'passed']);
    const out = join(dir, 'dist');
    const r = build(path, out);
    assert.equal(r.status, 0, r.stderr);

    const index = readFileSync(join(out, 'index.html'), 'utf8');
    const board = readFileSync(join(out, 'launches.html'), 'utf8');
    const card = readFileSync(join(out, 'report-card.html'), 'utf8');
    const rowOf = (html, pool) => html.split(`launch.html?p=${pool}`)[1]?.split('</a>')[0] ?? null;
    const feed = JSON.parse(readFileSync(join(out, 'feed.json'), 'utf8')).calls;
    const callOf = (pool) => feed.find((c) => c.pool.startsWith(pool));

    // The landing page is a story told scene by scene. Eight launches are far too few for a counted claim, so the story
    // keeps only the scenes that need no record: how many opened, try it, and the way into each page.
    // the first card says what the product is before any figure, then how many launches it checked today
    // and doesn't claim every new token: only launches with real money in the pool are checked
    assert.ok(index.includes('<h1>See how a new Solana token was launched.</h1>'));
    assert.ok(/Launches with real money in the pool are read (about \d+ minutes?|a few minutes) in: who made the pool, who bought first, and which of nine checks failed\./.test(index));
    assert.ok(index.includes('<b class="count" data-count="8">8</b> launches read in the last 24 hours'));
    assert.ok(!/every (new )?(token|launch)/i.test(index.split('id="s-count"')[1].split('</section>')[0]));
    assert.ok(index.includes('>Scroll</p>'));
    assert.ok(index.indexOf('<h1>') < index.indexOf('data-count="8"'));
    assert.deepEqual([...index.matchAll(/<section class="scene[^"]*" id="([^"]+)"/g)].map((m) => m[1]), ['s-count', 's-look', 's-end']);
    assert.ok(!index.includes('lost their money within six hours') && !index.includes('had lost their money</b>'));
    assert.ok(!/Every (new )?pool|Each new pool/.test(index));
    // the paste box is in the story and again at its end, each with the same note
    for (const id of ['lookup', 'lookup2']) assert.ok(index.includes(`<input id="${id}input" type="text" aria-label="Token or pool address"`) && index.includes(`<p class="lookup-note" id="${id}-note" role="status">Most new tokens lose their money, flagged or not.</p>`), id);
    assert.equal(index.split('<button class="btn" type="submit">Look it up</button>').length - 1, 2);
    // a way into each page; with no judge on record, no way to a judge page
    assert.deepEqual([...index.matchAll(/<a class="way" href="([^"]+)"><b>([^<]+)<\/b>/g)].map((m) => [m[1], m[2]]), [['launches.html', 'Launches'], ['report-card.html', 'Report card'], ['agents.html', 'For agents']]);
    // what used to sit on the landing page now lives on Launches and the report card, and is not said twice
    for (const gone of ['id="picks"', 'id="latest"', 'id="record"', 'What the record shows', 'When the money', 'class="gbar', 'id="tailfig"', 'class="waffle"', 'class="how"', 'class="steps"', 'Pools that open with', 'class="lrow"', 'listed as not flagged']) assert.ok(!index.includes(gone), gone);
    // Which pools are read, as the rule is: the smaller floor is for PumpSwap pools a launchpad sale made. The rule sits
    // with the checks, in the report card's "How this is graded" fold.
    const how = card.split('id="how"')[1].split('id="numbers"')[0];
    assert.ok(how.includes('Pools that open with $10k or more are checked, and so are PumpSwap pools that come from a launchpad sale with $1k or more.'));
    assert.ok(how.includes('A check that can\'t be read never counts as clean.'));
    // the nine checks are said as the code applies them
    assert.equal(how.split('<li><span class="dotk">?</span>').length - 1, 9);
    assert.ok(how.includes('Also fails if the wallet that made the pool has already taken some out, or if 50% or more is already gone.'));
    assert.ok(how.includes('Fails if five or more wallets bought the same amount, to three figures, and those buys were 30% or more of the first minute&#39;s buying.'));
    assert.ok(!card.includes('exact same amount') && !index.includes('exact same amount'));
    // the report card's note says the same rule, with the same two floors the checks run on
    const appjs = readFileSync(new URL('../site/assets/app.js', import.meta.url), 'utf8');
    assert.equal(CONFIG.floorUsd, 10_000); assert.equal(CONFIG.graduateFloorUsd, 1_000);
    assert.ok(appjs.includes('Launches checked are pools that opened with $10k or more, and PumpSwap pools that came from a launchpad sale with $1k or more.'));
    assert.ok(!appjs.includes('or came off a launchpad sale') && !card.includes('$1.0k') && !index.includes('$1.0k'));
    // the lines behind the page are on every page, hidden from screen readers, and carry no text
    for (const html of [index, board, card]) {
      const flow = html.split('<div class="flow" aria-hidden="true">')[1]?.split('</div>')[0] ?? '';
      assert.equal(flow.split('<svg class="fl ').length - 1, 3);
      assert.ok(!/>[^<\s]/.test(flow) && html.indexOf('class="flow"') < html.indexOf('class="page"'));
    }
    // eight launches are far too few to make a statement about the record, so none is made on the report card either
    assert.ok(!card.includes('id="record"') && !card.includes('class="claims"') && !card.includes('When the money') && !card.includes('class="gbar'));
    assert.ok(!card.includes('How far ahead of a money pull'));

    // Launches is a screener: every launch read in the day is a row, flagged or not, and each row says what it was
    // flagged for. Every checked launch is still in exactly one place in the feed.
    const places = {};
    for (const c of feed) places[c.place] = (places[c.place] ?? 0) + 1;
    assert.deepEqual(places, { flagged: 2, lost_its_money: 2, second_look_missed: 1, too_new: 1, got_through: 2 });
    assert.equal(feed.length, 8);
    const listed = [...board.matchAll(/<a class="lr" href="launch\.html\?p=([A-Za-z0-9]+)"/g)].map((m) => m[1]);
    assert.deepEqual([...listed].sort(), feed.map((c) => c.pool).sort());
    assert.equal(listed.length, 8);
    // a flagged launch's row names the checks it failed, and the one a single wallet could empty is a row like the rest
    assert.ok(/class="lr-f flag">Flagged: [a-z]/.test(rowOf(board, 'PoolLateFlag')), rowOf(board, 'PoolLateFlag'));
    assert.ok(/class="lr-f flag">Flagged: [^<]*money can be pulled out/.test(rowOf(board, 'PoolFlagged')), rowOf(board, 'PoolFlagged'));
    assert.ok(/data-t="[^"]*f-liquidity_pullable/.test(rowOf(board, 'PoolFlagged')));
    assert.ok(rowOf(board, 'PoolPassed').includes('<span class="lr-f">Passed every check</span>') && /data-t="[^"]*clean/.test(rowOf(board, 'PoolPassed')));
    assert.ok(!board.includes('class="lrow"') && !board.includes('id="filters"') && !board.includes('class="funnel"'));
    assert.ok(board.includes('<p class="what"><b>8</b> launches read in the last 24 hours, newest first. Each row says who made the pool, who bought first and what it was flagged for.</p>'));
    // the chips count what the list holds, and the flag picker offers only flags that some launch got
    assert.ok(board.includes('<button type="button" class="chip" data-f="all" aria-pressed="true">All<span>8</span></button>'));
    assert.equal(Number(board.match(/data-f="clean" aria-pressed="false">Passed every check<span>(\d+)<\/span>/)[1]), board.split('data-t="clean').length - 1);
    assert.ok(/<option value="f-liquidity_pullable">money can be pulled out \(\d+\)<\/option>/.test(board) && !board.includes('<option value="f-mint_freeze">'));
    // with eight rows nothing is held back, and without a script the list still shows whole
    assert.ok(!/<a class="lr"[^>]* hidden>/.test(board) && board.includes('id="screen-more" hidden>') && board.includes('<noscript><style>#screen-rows .lr[hidden] { display: flex !important; }'));
    // being listed is never said as a pass, and with too few launches a day on there is no figure for how they went
    assert.ok(board.includes('Passing every check isn\'t a pass: most new tokens lose their money, flagged or not.</p>'));
    // nothing on any page says what the reader should do
    assert.ok(!/buy signal/i.test(index + board + card));
    // of the two listed as through, one had no red flags and one couldn't be fully checked (an unread check at its second look)
    assert.deepEqual(feed.filter((c) => c.place === 'got_through').map((c) => c.call).sort(), ['could_not_check_everything', 'no_red_flags']);
    // each row says where its launch sits
    assert.ok(rowOf(board, 'PoolPassed').includes('1.1x the money it started with<small>after 1 hour</small>'));
    assert.ok(rowOf(board, 'PoolPassed').includes('pool $15k'));
    // exactly half the money left at minute 30 is kept, and with no later reading yet the row says what that look found
    assert.ok(rowOf(board, 'PoolHalf').includes('50% of its money left<small>at minute 30</small>'), rowOf(board, 'PoolHalf'));
    // two looks by different versions of the checks are still compared: a hair under half is gone
    assert.ok(rowOf(board, 'PoolMixed').includes('Lost its money by minute 30') && callOf('PoolMixed').place === 'lost_its_money');
    assert.ok(rowOf(board, 'PoolDrained').includes('Lost its money by minute 30') && callOf('PoolDrained').place === 'lost_its_money');
    // a second look that never came is its own place: not through, and not waiting
    assert.ok(rowOf(board, 'PoolMissed').includes('Second look missed') && callOf('PoolMissed').place === 'second_look_missed');
    assert.ok(rowOf(board, 'PoolUnknown').includes('Second look soon') && callOf('PoolUnknown').place === 'too_new');
    // a launch that could not be fully read is never shown with the clean call
    assert.ok(!rowOf(board, 'PoolUnknown').includes('No red flags') && callOf('PoolUnknown').call === 'could_not_check_everything');
    // The full row, as the build would fill it from what the feed says, keeps its wording. Rows no longer on any page
    // (the board's flagged and lost-its-money rows) are drawn here from the same fields.
    const limit = CONFIG.screener.earlyBuyersMaxShare;
    const rowFor = (pool, more = {}) => { const c = callOf(pool); return launchRow({ p: c.pool, n: c.name, c: c.launched_at, m: 15000, h: null, s: CALL_S[c.call], g: PLACE_G[c.place], fm: c.at_minute, u: [], x: 1, o: null, ...more }, limit); };
    // a hair under half reads "49%", never "50%"
    assert.ok(rowFor('PoolMixed', { k: 149.9 / 300 }).includes('>49% left'));
    assert.ok(rowFor('PoolDrained', { k: 100 / 300 }).includes('>33% left'));
    // exactly half is through, and the unread check at its second look shows on its row
    assert.ok(rowFor('PoolHalf').includes('pill fence') && !rowFor('PoolHalf').includes('pill solid'));
    // flagged only at the second look: flagged, with the minute of that look
    assert.ok(rowFor('PoolLateFlag').includes('at minute 31'));
    assert.ok(!rowFor('PoolUnknown').includes('pill solid'));
    // every number on a graded row carries its own label
    const graded = card.split('id="graded-rows"')[1];
    assert.ok(rowOf(graded, 'PoolPassed').includes('<small class="lbl">In the pool</small>$15k'));

    // The landing's example is the flagged launch, in one line with a link: one wallet could take all the money out,
    // and at minute 12 it did.
    const egLine = index.split('<p class="eg">')[1].split('</p>')[0];
    assert.ok(egLine.includes('href="launch.html?p=PoolFlagged') && egLine.includes('taken out at minute 12'), egLine);
    assert.ok(!egLine.includes('&lt;') && !/<p\b/.test(egLine), 'the example reads as a sentence, with no markup showing: ' + egLine);
    // The same launch drawn as a card (card.js), from the file the build wrote for it.
    await import('../site/assets/card.js');
    const example = globalThis.LR_CARD.card(JSON.parse(readFileSync(join(out, 'data', 'launch', 'PoolFlaggedAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA.json'), 'utf8')), { href: 'launch.html?p=PoolFlagged' });
    assert.ok(example.includes('href="launch.html?p=PoolFlagged'));
    assert.ok(example.includes('<dt>One wallet can take out</dt><dd>100%<small>of the money</small></dd>'));
    assert.ok(example.includes('Money taken out at minute 12'));
    // With candles on record its backdrop carries the first hour. Trades in the emptied pool printed prices that mean
    // nothing, so the line stops before the removal: three points (minutes 0, 3 and 5), never the ones from minutes 12
    // and 59. 1x is the first trade, so the peak is 3x even though that minute closed at 2.
    assert.equal(/<polyline class="fb-ln" points="([^"]+)"/.exec(example)[1].split(' ').length, 3);
    assert.ok(example.includes('<dt>First-hour peak</dt><dd>3.0x<small>before minute 12</small></dd>'));
    assert.ok(!index.includes('0.00x'));
    const pulled = JSON.parse(readFileSync(join(out, 'data', 'launch', 'PoolFlaggedAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA.json'), 'utf8'));
    assert.deepEqual([pulled.candles.length, pulled.candles[0].series, pulled.candles[0].rows.length], [1, 'm1', 5]);
    // the file says up to when its candles are whole, so a card can tell a quiet pool from a record that stops
    assert.equal(pulled.candles[0].to - c0site, 3600); // read 63 minutes in, less the three-minute margin: whole to minute 60, never the hour the record was written
    // only the minute, its opening price and its closing price are published
    assert.deepEqual(pulled.candles[0].rows[0], [c0site, 1, 2]);
    // a hostile token name is text on the page, never markup
    for (const [file, html] of pages(out)) {
      assert.ok(!html.includes('<img src=x'), `${file} carries the name as markup`);
      assert.ok(!/\bundefined\b|\bNaN\b|>null</.test(html), `${file} prints a hole`);
    }
    assert.ok(rowOf(board, 'PoolPassed').includes('<bdi>&lt;img src=x onerror=alert(1)&gt;</bdi>'));
    assert.ok(rowOf(graded, 'PoolPassed').includes('<bdi>&lt;img src=x onerror=alert(1)&gt;</bdi>'));
    assert.ok(!rowFor('PoolPassed').includes('<img src=x'));

    // The one-page preview carries the data of every launch a link on it goes to, the example and the old picks included.
    const one1 = join(dir, 'single');
    assert.equal(spawnSync(process.execPath, [BUILD, path, '--out', one1, '--single'], { encoding: 'utf8' }).status, 0);
    const page = readFileSync(join(one1, 'index.html'), 'utf8'), carried = JSON.parse(readFileSync(join(one1, 'launches.json'), 'utf8')).launches;
    // (the landing page, Launches and the report card; the agents view is left out here)
    const views = page.split('<main class="view" id="agents"')[0];
    const linked = [...new Set([...views.matchAll(/href="launch\.html\?p=([A-Za-z0-9]+)"/g)].map((m) => m[1]))];
    assert.ok(linked.length >= 7 && linked.includes('PoolFlaggedAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'), linked.join(' '));
    for (const pool of linked) assert.ok(Object.hasOwn(carried, pool), `${pool} has a link and no data`);
    for (const pool of ['PoolPassedAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', 'PoolHalfAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA']) assert.ok(Object.hasOwn(carried, pool), `${pool} is not carried`);

    // the site speaks about the product, never as "we": no page and no script text says we, our or us
    const said = (html) => html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&#39;/g, "'");
    for (const [file, html] of pages(out)) assert.equal(/\b(we|our|ours|us)\b/i.exec(said(html))?.[0] ?? null, null, `${file} says "we"`);
    for (const name of ['app.js', 'card.js']) {
      const script = readFileSync(new URL(`../site/assets/${name}`, import.meta.url), 'utf8').split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n').replace(/\/\/ [^\n]*/g, '');
      assert.equal(/\b(we|our|ours|us)\b/i.exec(script)?.[0] ?? null, null, `${name} says "we"`);
    }
    // the builders' section sits on the agents page, with the feed it talks about
    assert.ok(readFileSync(join(out, 'agents.html'), 'utf8').includes('Test it against the record.'));
    assert.ok(!index.includes('Test it against the record.'));

    // the report card counts the two graded launches and leaves the third as waiting
    // the full table, folded under "All the numbers": every group at every reading, with its count and likely range
    const standing = plain(card.split('id="standing"')[1].split('</table>')[0]);
    assert.match(standing, /Flagged 0% 0 of 1 likely 0–\d+%/); // screened out
    assert.match(standing, /No red flags 100% 1 of 1 likely \d+–100%/); // passed
    assert.match(standing, /All launches 50% 1 of 2 likely \d+–\d+% Too new to grade yet 6/); // all of them, and the ones still waiting
    // Three numbers lead the page. Only the hour is graded, so they speak of the hour, and one launch is too few to go on.
    const tiles = plain(card.split('<div class="tiles three">')[1].split('</div>\n')[0]);
    assert.ok(tiles.startsWith('Flagged launches that died within an hour 100% 1 of 1 Launches with no red flags that died within an hour 0% 0 of 1, too few to go on yet'), tiles);
    // the two words the numbers rest on are said under them
    assert.ok(plain(card).includes('Flagged: a check failed at launch. Died: most of the money left'));
    // a flag with under 30 launches caught gets no bar
    assert.ok(!card.includes('id="flags"'));
    // the page is a dashboard: the main view has few words, every definition is said once, in the folded panel
    const shown = plain(card.split('<main')[1].split('id="how"')[0]);
    assert.ok(shown.split(' ').length < 260, `${shown.split(' ').length} words before the folds`);
    assert.equal(card.split('<b>Still standing:</b>').length, 2);
    assert.ok(card.split('id="how"')[1].includes('<b>Still standing:</b>'));

    // one file per launch, and the hostile name is plain data in it
    const one = JSON.parse(readFileSync(join(out, 'data', 'launch', 'PoolPassedAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA.json'), 'utf8'));
    assert.deepEqual([one.name, one.status, one.outcomes[0].class, one.tape.length > 0], [HOSTILE, 'passed', 'standing', true]);
    const blind = JSON.parse(readFileSync(join(out, 'data', 'launch', 'PoolUnknownAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA.json'), 'utf8'));
    assert.deepEqual([blind.status, blind.looks[0].checks.early_buyers.state, blind.outcomes.length, blind.tape.length], ['unknown', 'unread', 0, 0]);
    const index2 = JSON.parse(readFileSync(join(out, 'data', 'index.json'), 'utf8'));
    assert.equal(index2.MintPassedAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA, 'PoolPassedAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('with enough launches on record, the landing page leads with the record\'s count and the report card says what the record shows, counts and misses included', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lr-site-'));
  try {
    const A = (tag, i) => `${tag}${String(i).padStart(2, 'A')}`.padEnd(44, 'A');
    const path = store(dir, (db) => {
      db.tickPut({ at: '2026-12-03T20:00:00.000Z', pages: 2, seen: 40, fresh: 3, admitted: 3, snapshots: 3, errors: 0, capped: false, note: null });
      const six = (pool, createdAt, o) => db.outcomePut({ pool, horizon: 'h6', version: cfg.outcomes.version, at: new Date(Date.parse(createdAt) + 6 * 3_600_000).toISOString(), age_min: 360, late: false, ...o, detail: o.detail ?? {} });
      for (let i = 0; i < 40; i++) {
        const pool = A('Pool', i), createdAt = new Date(Date.parse('2026-12-03T08:00:00Z') + i * 60_000).toISOString();
        if (i < 34) {
          // one wallet could take the money out: flagged at minute 3, emptied at minute 10
          launch(db, { pool, mint: A('Mint', i), name: `T${i}`, createdAt, change: (p) => { p.lp = { ...p.lp, mint_supply: '1000', holder_balance: '1000' }; return p; } });
          // In one of them a little had already been taken out at minute 2, before the look at minute 3. The record
          // keeps only that first minute, so the pull that followed has no minute of its own.
          six(pool, createdAt, { class: 'emptied', cause: 'pulled', money_ratio: 0, price_ratio: 1, detail: { pulls: { removes: i === 0 ? 2 : 1, removes_after_first_look: 1, removed_usd: 15000, first_remove_min: i === 0 ? 2 : 10, by_maker: true } } });
        } else {
          // clean at the first look: three still trading, two sold down, and one emptied in a way the record cannot tell
          launch(db, { pool, mint: A('Mint', i), name: `T${i}`, createdAt });
          // One of the sold-down pools had a small removal at minute 5 along the way. It was not pulled, and is not counted as if it were.
          six(pool, createdAt, i < 37 ? { class: 'standing', cause: null, money_ratio: 1.1, price_ratio: 1 }
            : i === 37 ? { class: 'emptied', cause: 'sold-out', money_ratio: 0.02, price_ratio: 0.01, detail: { pulls: { removes: 1, removes_after_first_look: 1, removed_usd: 40, first_remove_min: 5, by_maker: false } } }
            : i === 38 ? { class: 'emptied', cause: 'sold-out', money_ratio: 0.02, price_ratio: 0.01 } : { class: 'emptied', cause: 'unread', money_ratio: 0.01, price_ratio: 0.01 });
        }
      }
    });
    const out = join(dir, 'dist');
    const r = build(path, out);
    assert.equal(r.status, 0, r.stderr);
    const index = readFileSync(join(out, 'index.html'), 'utf8');
    const card = readFileSync(join(out, 'report-card.html'), 'utf8');
    const said = (html) => html.replace(/<[^>]+>/g, ' ').replace(/&#39;/g, "'").replace(/\s+/g, ' ');
    const text = said(card);
    // 37 of 40 had lost their money at six hours; 34 of those 37 had it taken out.
    // The landing page opens with the first claim and its count, and nothing else from the record.
    assert.ok(index.includes('<h2>In 9 of every 10, the money was gone within six hours.</h2>'));
    assert.ok(index.includes('>Scroll to see what the reads show</p>'));
    assert.ok(said(index).includes('37 of the 40 launches old enough to grade since Dec 3.'));
    assert.equal(index.split('class="lost"').length - 1, 93); // 37 of 40, as dots out of 100
    // how the money went is the report card's to say; the landing page no longer tells it
    assert.ok(!said(index).includes('someone took it out') && !index.includes('id="s-how"'));
    for (const gone of ['id="record"', 'class="claims"', '<p class="fig">', 'When the money', 'class="gbar', 'id="latest"', 'id="picks"', 'id="tailfig"']) assert.ok(!index.includes(gone), gone);
    // The record is said in full on the report card, folded under "All the numbers", before the latest graded launches.
    const numbersAt = card.indexOf('id="numbers"'), recordAt = card.indexOf('id="record"'), gapAt = card.indexOf('class="gap-sec"'), gradedAt = card.indexOf('id="graded"');
    assert.ok(numbersAt > 0 && numbersAt < recordAt && recordAt < gapAt && gapAt < gradedAt, [numbersAt, recordAt, gapAt, gradedAt].join(' '));
    // the first claim with its count; the ones still trading are counted beside it
    const nineAt = card.indexOf('<p class="fig">9<small>in 10</small></p><p class="say">had lost their money six hours after the pool opened.</p>');
    assert.ok(nineAt > recordAt);
    assert.ok(text.includes('37 of the 40 launches old enough to grade. 3 were still trading.'));
    assert.ok(text.includes("34 of 37. 2 were sold down, and for 1 the record can't tell which."));
    assert.ok(!text.includes('The rest were sold down'));
    // the flag came at minute 3 and the first money left at minute 10: seven minutes. The one that had a removal
    // before the look is not timed, and is said so.
    assert.ok(card.includes('<p class="fig">7<small>minutes</small></p>'));
    assert.ok(text.includes("A flag came first in 33 of 33. 0 weren't flagged in time. In 1 more, money had started leaving before the first look, so it isn't timed."));
    // the same lead is the report card's third number, with what it is counted over
    assert.ok(text.includes('How far ahead of a money pull the flag came 7 min median, over the 33 pulls where the flag came first'));
    // 34 of 40 were flagged: most, and the page says a flag alone says little
    assert.ok(text.includes("Most launches get flagged (34 of 40), so read what a flag says: each launch's page gives the reason."));
    // the second claim is a share of the first one's launches, so it comes right after it and isn't read as the first one again
    const shareAt = card.indexOf('<p class="fig">92<small>%</small></p><p class="say">of those had the money taken out by someone.</p>');
    assert.ok(shareAt > nineAt && card.slice(nineAt, shareAt).split('<li>').length === 2);
    // six clean launches are far too few to set against the flagged ones, so that comparison is not made
    assert.ok(!text.includes('of flagged launches were still trading') && !said(index).includes('of flagged launches were still trading'));
    // when the money was taken out, with the first look marked; no claim about the price without the trades to count
    assert.ok(text.includes('When the money starts to leave'));
    assert.ok(!text.includes("The price doesn't warn you"));
    assert.ok(text.includes('First look, minute 3.0'));
    assert.ok(text.includes('In half of the launches where it was taken out, the first of it left within 10 minutes.'));
    // only launches whose money was taken out are on the chart: the sold-down pool's small removal at minute 5 is not
    assert.ok(text.includes('34 launches whose money was taken out; in 34 the first of it left inside the first hour.'));
    assert.equal(card.split('class="gbar').length - 1, 61);
    assert.ok(card.includes('<title>Minute 10: 33 pools</title>') && card.includes('<title>Minute 2: 1 pool</title>') && card.includes('<title>Minute 5: 0 pools</title>'));
    for (const html of [index, card]) assert.ok(!/\bundefined\b|\bNaN\b|>null</.test(html));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a token picture is only ever taken from the market-data provider\'s image hosts', async () => {
  const { safeTokenImage, avatar } = await import('../site/pages.mjs');
  assert.equal(safeTokenImage('https://assets.geckoterminal.com/79qorrn4qy185mzz8d839hd7b8c0'), 'https://assets.geckoterminal.com/79qorrn4qy185mzz8d839hd7b8c0');
  assert.equal(safeTokenImage('https://coin-images.coingecko.com/coins/images/1/large/x.png?1696501400'), 'https://coin-images.coingecko.com/coins/images/1/large/x.png');
  for (const bad of [null, undefined, 42, '', 'missing.png', 'https://assets.geckoterminal.com/missing.png', 'http://assets.geckoterminal.com/a', 'https://evil.example/a.png',
    'https://assets.geckoterminal.com.evil.example/a', 'https://user:pw@assets.geckoterminal.com/a', 'https://assets.geckoterminal.com:8443/a', 'javascript:alert(1)',
    'data:image/svg+xml,<svg onload=alert(1)>', 'https://assets.geckoterminal.com/a"onerror="alert(1)', 'https://assets.geckoterminal.com/a b', 'https://assets.geckoterminal.com/' + 'a'.repeat(400)]) {
    assert.equal(safeTokenImage(bad), null, `kept ${String(bad).slice(0, 60)}`);
  }
  assert.ok(!avatar('<img src=x onerror=alert(1)>', null).includes('<img'), 'a hostile name became markup');
  assert.ok(avatar('Fine', 'https://assets.geckoterminal.com/abc').includes('referrerpolicy="no-referrer"'));
});

test('a store with no looks in it does not build a site of zeros', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lr-site-'));
  try {
    const path = store(dir, () => {});
    const out = join(dir, 'dist');
    const r = build(path, out);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /no looks in it yet/);
    assert.equal(existsSync(join(out, 'index.html')), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a trace the first look ran out of time for, finished at the second look, counts as read on the board; nothing else does', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lr-site-'));
  try {
    const untraced = (p) => { p.funding.wallets[3] = { w: p.funding.wallets[3].w, error: 'out of time', roles: ['early-buyer'] }; return p; };
    const first = [];
    const path = store(dir, (db) => {
      db.tickPut({ at: '2026-12-03T12:00:00.000Z', pages: 2, seen: 40, fresh: 3, admitted: 3, snapshots: 3, errors: 0, capped: false, note: null });
      // The first look could not trace one wallet. The second look traced it, and everything else read clean both times.
      // (change runs at both looks, so the second look puts the traced wallet back.)
      first.push(launch(db, { pool: 'PoolLateAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', mint: 'MintLateAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', name: 'LATETRACE', createdAt: '2026-12-03T10:30:00Z', sol30: 100,
        change: untraced, change30: (p) => { p.funding.wallets[3] = { w: p.funding.wallets[3].w, sigs: 12, long: false, funder: 'SomeonesPayer', roles: ['early-buyer'], finished_at: 't30' }; return p; } }));
      // The second look could not trace it either.
      first.push(launch(db, { pool: 'PoolBlindAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', mint: 'MintBlindAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', name: 'STILLBLIND', createdAt: '2026-12-03T10:31:00Z', sol30: 100, change: untraced }));
      // The first look also could not look the name up. The second look read both, and the name check stays unread.
      first.push(launch(db, { pool: 'PoolNameAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', mint: 'MintNameAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', name: 'NONAME', createdAt: '2026-12-03T10:32:00Z', sol30: 100,
        change: (p) => { const keep = p.name_record; untraced(p); p.name_record = null; p.kept_name = keep; return p; },
        change30: (p) => { p.name_record = p.kept_name; p.funding.wallets[3] = { w: p.funding.wallets[3].w, sigs: 12, long: false, funder: 'SomeonesPayer', roles: ['early-buyer'] }; return p; } }));
    });
    assert.deepEqual(first, ['unknown', 'unknown', 'unknown']); // what each first look said, which is what the report card grades
    const out = join(dir, 'dist');
    const r = build(path, out);
    assert.equal(r.status, 0, r.stderr);
    // All three got through both looks, so all three are on the list. What the board's call is for each, the feed says,
    // and a full row drawn from that call says it in words.
    const { launchRow } = await import('../site/pages.mjs');
    const board = readFileSync(join(out, 'launches.html'), 'utf8');
    const feed = JSON.parse(readFileSync(join(out, 'feed.json'), 'utf8')).calls;
    const callOf = (pool) => feed.find((c) => c.pool.startsWith(pool));
    for (const pool of ['PoolLate', 'PoolBlind', 'PoolName']) assert.ok(board.includes(`<a class="lr" href="launch.html?p=${pool}`) && callOf(pool).place === 'got_through', pool);
    const rowOf = (pool) => { const c = callOf(pool); return launchRow({ p: c.pool, n: c.name, c: c.launched_at, m: 15000, h: null, s: CALL_S[c.call], g: PLACE_G[c.place], fm: c.at_minute, u: [], x: 1, o: null }, CONFIG.screener.earlyBuyersMaxShare); };
    assert.match(rowOf('PoolLate'), /No red flags/);
    assert.ok(!/Couldn't check everything/.test(rowOf('PoolLate')));
    assert.match(rowOf('PoolBlind'), /Couldn't check everything/);
    assert.match(rowOf('PoolName'), /Couldn't check everything/);
    // of the three listed as through, 1 had no red flags and 2 couldn't be fully checked
    assert.deepEqual(feed.filter((c) => c.place === 'got_through').map((c) => c.call).sort(), ['could_not_check_everything', 'could_not_check_everything', 'no_red_flags']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the new-pools card counts every pool once, and says only what the counts support', async () => {
  const { tailFigure } = await import('../site/pages.mjs');
  const conf = { floorUsd: 10_000, discovery: { reserveUsdMin: 5_000 }, screener: { lpHeldMaxShare: 0.5 } };
  const pools = (spec) => Object.entries(spec).flatMap(([k, count]) => Array.from({ length: count }, (_, i) => ({ k, usd: 1000 * (i + 1), ...(k === 'flagged' ? { r: i < 3 ? 'copy' : 'liquidity-pullable' } : {}) })));
  const squares = (html) => html.split('class="waffle"')[1].split('</div>')[0].split('<i class="').length - 1;

  // too few pools to be worth a picture
  assert.equal(tailFigure(pools({ flagged: 4 }), conf), '');

  // nothing clean: the heading says so, and no group is shown that has no name on the full list
  const none = tailFigure(pools({ flagged: 6, small: 4 }), conf);
  assert.match(none, /<h3>10 new pools in the last three hours\. None has all nine checks clean so far\.<\/h3>/);
  assert.equal(squares(none), 10);
  assert.ok(none.includes('<li><b>0</b><i class="ok"></i>') && !none.includes('Lost its money'));
  // the commonest failed check is named only when its wording is settled: here it is one that is not
  const copies = tailFigure(pools({ flagged: 5, passed: 1 }), conf);
  assert.ok(copies.includes('<small>Failed a check.</small>'));
  assert.match(copies, /1 has no red flags so far\./);
  // a group with nothing in it is not listed, apart from the three calls
  assert.ok(!copies.includes('Not checked') && copies.includes('<li><b>0</b><i class="unk"></i>'));
  // the commonest failed check, when its wording is settled, is said with the share the check uses
  const pulls = tailFigure([...pools({ flagged: 7, small: 2 }), { k: 'gone', usd: 20_000 }], conf);
  assert.ok(pulls.includes('For 4 of them, one wallet could take out 50% or more of the pool\'s money.'));
  assert.ok(pulls.includes('1 that lost its money, 7 flagged and 2 not checked.') && pulls.includes('<li><b>1</b><i class="gone"></i><span>Lost its money'));
  // one flagged launch is no pattern
  assert.ok(tailFigure([...pools({ passed: 5 }), { k: 'flagged', usd: 1, r: 'liquidity-pullable' }], conf).includes('<small>Failed a check.</small>'));

  // a pool not checked for a reason other than its size is counted apart, and one with no money figure is still a square
  const mixed = tailFigure([...pools({ small: 3, other: 1, passed: 2 }), { k: 'other', usd: null }], conf);
  assert.equal(squares(mixed), 7);
  assert.ok(mixed.includes('<b>5</b><i class="skip"></i><span>Not checked<small>3 had under $10k in the pool. 2 weren\'t checked for another reason.</small>'));
  assert.ok(tailFigure(pools({ small: 3, other: 1, passed: 2 }), conf).includes('1 wasn\'t checked for another reason.'));
  assert.ok(tailFigure(pools({ other: 3, passed: 2 }), conf).includes('<small>Not checked, for a reason other than size.</small>'));
  // the money line: at least half the pools had the middle figure or less. It can be under the listing figure, which
  // counts both sides of a pool, so the two are never said as one measure
  const low = tailFigure(pools({ flagged: 6 }), conf);
  assert.ok(low.includes('listed at about $5k or more, counting both sides of the pool. On the money side alone (SOL or a dollar coin), half had about $3.0k or less and the biggest had $6.0k.'));
  assert.ok(!low.includes('or more in them'));
  assert.ok(!tailFigure(Array.from({ length: 6 }, () => ({ k: 'other', usd: null })), conf).includes('Half had'));
  // many pools: smaller squares, still one each
  const many = tailFigure(pools({ flagged: 700, small: 900 }), conf);
  assert.ok(many.includes('--sq:5px') && squares(many) === 1600);
  assert.match(many, /<h3>1,600 new pools/);
});

test('a look on a page keeps the big coin a copied name was taken from, and nothing it was not given', async () => {
  const { lookView } = await import('../src/view.mjs');
  const stored = { stage: 't0', at: '2026-12-03T10:03:00Z', status: 'flagged', reason: 'borrowed-name', facts: {},
    checks: { copy: { state: 'fail', reason: 'borrowed-name', coin: 'Dogecoin', ticker: 'DOGE', top: 250, value: null, secret: 'x' },
      copy_paste_buyers: { state: 'fail', reason: 'copy-paste-buyers', value: 6, share: 0.42 }, real_money: { state: 'pass', value: 15000, limit: 10000 } } };
  const v = lookView(stored, '2026-12-03T10:00:00Z');
  assert.deepEqual([v.checks.copy.coin, v.checks.copy.top, v.checks.copy_paste_buyers.share], ['Dogecoin', 250, 0.42]);
  assert.ok(!('secret' in v.checks.copy) && !('ticker' in v.checks.copy) && !('coin' in v.checks.real_money) && !('share' in v.checks.real_money));
  // the page's script says the coin's name when it has it, and never prints a hole when it does not
  const appjs = readFileSync(new URL('../site/assets/app.js', import.meta.url), 'utf8');
  assert.ok(appjs.includes("c.coin ? `Uses the name and ticker of ${c.coin}") && appjs.includes('Uses the name and ticker of one of the biggest coins'));
});

test('the build reads the store it is given wherever the flags sit, shows a name once, and measures a row as a card does', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lr-site-'));
  try {
    const c0 = Date.parse('2026-12-03T10:00:00Z') / 1000;
    const path = store(dir, (db) => {
      db.tickPut({ at: '2026-12-03T12:00:00.000Z', pages: 2, seen: 40, fresh: 3, admitted: 3, snapshots: 3, errors: 0, capped: false, note: null });
      // two tokens under one name, both through both looks, and a third under its own
      // (the first is graded, so its row is on the report card's list of graded launches)
      launch(db, { pool: 'PoolTwinAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', mint: 'MintTwinAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', name: 'TWIN', createdAt: '2026-12-03T10:00:00Z', sol30: 100,
        outcome: { class: 'standing', cause: null, money_ratio: 1, price_ratio: 1.5 } });
      launch(db, { pool: 'PoolTwinBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB', mint: 'MintTwinBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB', name: 'TWIN', createdAt: '2026-12-03T10:05:00Z', sol30: 100 });
      launch(db, { pool: 'PoolSoloAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', mint: 'MintSoloAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', name: 'SOLO', createdAt: '2026-12-03T10:10:00Z', sol30: 100 });
      // The first pool opened far below its price: its first minute went from 0.001 to 1, then to 1.5.
      db.candlePut({ pool: 'PoolTwinAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', series: 'm1', at: '2026-12-03T11:05:00.000Z', note: null,
        rows: [[c0, 0.001, 1, 0.001, 1, 10], [c0 + 60, 1, 1.2, 1, 1.2, 10], [c0 + 120, 1.2, 1.4, 1.2, 1.4, 10], [c0 + 180, 1.4, 1.5, 1.4, 1.5, 10], [c0 + 240, 1.5, 1.5, 1.5, 1.5, 10]] });
    });
    // a flag that takes no value, written before the store's path, does not swallow the path
    const out = join(dir, 'one');
    const r = spawnSync(process.execPath, [BUILD, '--single', path, '--out', out], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(r.stdout.includes(`store ${path}`), r.stdout);
    assert.ok(existsSync(join(out, 'launches.json')));
    const full = join(dir, 'dist');
    assert.equal(build(path, full).status, 0);
    const index = readFileSync(join(full, 'index.html'), 'utf8'), board = readFileSync(join(full, 'launches.html'), 'utf8');
    const card = readFileSync(join(full, 'report-card.html'), 'utf8');
    // The landing page no longer offers launches to start with, so neither name is shown there, let alone twice. On
    // the list every launch is its own row, and each launch's file says how many share its name.
    assert.ok(!index.includes('<bdi>TWIN</bdi>') && !index.includes('<bdi>SOLO</bdi>'));
    assert.equal(board.split('<bdi>TWIN</bdi>').length - 1, 2);
    assert.equal(board.split('<bdi>SOLO</bdi>').length - 1, 1);
    const sameName = (pool) => JSON.parse(readFileSync(join(full, 'data', 'launch', `${pool}.json`), 'utf8')).same_name;
    assert.deepEqual([sameName('PoolTwinAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'), sameName('PoolTwinBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB'), sameName('PoolSoloAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA')], [2, 2, 1]);
    // 1x on the row is the price after the first minute, as on the card: 1.5x, never 1,500x
    const row = card.split('id="graded-rows"')[1].split('launch.html?p=PoolTwinAAAA')[1].split('</a>')[0];
    assert.ok(row.includes('<span class="lt">First hour</span><b>1.5x</b>'), row.slice(0, 600));
    assert.ok(row.includes(' · 1 of 2 with this name'));
    // A wallet can only be read by the site's own server. Without one there is no wallet page and no box offers it.
    assert.ok(!existsSync(join(full, 'wallet.html')) && !index.includes('wallet.html') && !/Check a wallet|wallet address/i.test(index));
    assert.ok(index.includes('placeholder="Paste a token address"'));
    const served = join(dir, 'served');
    assert.equal(spawnSync(process.execPath, [BUILD, path, '--out', served, '--api', 'api'], { encoding: 'utf8' }).status, 0);
    const home = readFileSync(join(served, 'index.html'), 'utf8'), wallet = readFileSync(join(served, 'wallet.html'), 'utf8');
    assert.ok(home.includes('<body data-api="api">') && !home.includes('placeholder="Paste a token address"'));
    assert.equal(home.split('placeholder="Paste a token or wallet address"').length - 1, 3); // the top bar and both boxes on the landing page
    assert.ok(home.includes('<a class="way" href="wallet.html"><b>Check a wallet</b>'));
    assert.ok(wallet.includes('id="walletform"') && wallet.includes('id="wallet-out"') && wallet.includes('Nothing is connected or signed.'));
    // For a file host: a page for an address that names nothing, whose links work at any depth of path, and the
    // headers every file goes out with. A test copy asks search engines to leave it out; the real one does not.
    const none = readFileSync(join(served, '404.html'), 'utf8'), headers = readFileSync(join(served, '_headers'), 'utf8');
    assert.ok(none.includes('<base href="/">') && none.includes('There&#39;s no page here.') === false && none.includes("There's no page here.") && none.includes('<meta name="robots" content="noindex">'));
    assert.ok(headers.startsWith('/*\n') && headers.includes('X-Content-Type-Options: nosniff') && headers.includes('X-Frame-Options: DENY') && !/robots/i.test(headers));
    // The policy names each page's own inline script by its hash, so that script runs and no other inline one can.
    const policy = /Content-Security-Policy: (.*)/.exec(headers)[1];
    const inlineScript = /<script>([\s\S]*?)<\/script>/.exec(home)[1];
    assert.ok(policy.includes(`'sha256-${createHash('sha256').update(inlineScript).digest('base64')}'`));
    assert.ok(policy.includes("default-src 'none'") && policy.includes("connect-src 'self'") && policy.includes("frame-ancestors 'none'") && !/script-src[^;]*unsafe/.test(policy));
    // Only the two live questions are handed to a function. A site with no server has no such file.
    assert.deepEqual(JSON.parse(readFileSync(join(served, '_routes.json'), 'utf8')), { version: 1, include: ['/api/look', '/api/wallet'], exclude: [] });
    assert.ok(!existsSync(join(full, '_routes.json')) && existsSync(join(full, '_headers')) && existsSync(join(full, '404.html')));
    assert.ok(!home.includes('<base ') && !home.includes('name="robots"'));
    const hidden = join(dir, 'hidden');
    assert.equal(spawnSync(process.execPath, [BUILD, path, '--out', hidden, '--api', 'api', '--noindex'], { encoding: 'utf8' }).status, 0);
    assert.ok(readFileSync(join(hidden, '_headers'), 'utf8').includes('X-Robots-Tag: noindex, nofollow'));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a grade that CoinGecko\'s stale pool figure got wrong is set right from the second look\'s Solana read, and the page says so', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lr-site-'));
  try {
    const held = (p) => { p.lp = { ...p.lp, mint_supply: '1000', holder_balance: '1000' }; return p; };
    const path = store(dir, (db) => {
      db.tickPut({ at: '2026-12-03T12:00:00.000Z', pages: 2, seen: 40, fresh: 3, admitted: 3, snapshots: 3, errors: 0, capped: false, note: null });
      // One wallet held the liquidity. By the second look the liquidity tokens were gone and so was the money (300 SOL
      // to 1). Nobody traded again, so CoinGecko's figure never moved and the hour's grade came out "standing".
      launch(db, { pool: 'PoolStaleAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', mint: 'MintStaleAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', name: 'STALE', createdAt: '2026-12-03T10:00:00Z', sol0: 300, sol30: 1,
        change: held, change30: (p) => { p.lp = { ...p.lp, mint_supply: '0', holder_balance: '0' }; return p; },
        outcome: { class: 'standing', cause: null, money_ratio: 1.02, price_ratio: 1 } });
      // The same grade, where the money really was still there: left alone.
      launch(db, { pool: 'PoolKeptAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', mint: 'MintKeptAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', name: 'KEPT', createdAt: '2026-12-03T10:05:00Z', sol0: 300, sol30: 290,
        change: held, outcome: { class: 'standing', cause: null, money_ratio: 0.97, price_ratio: 1 } });
      // Watched between its looks: the watch saw the money go at minute 12, and the hour's grade still says standing.
      launch(db, { pool: 'PoolWatchAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', mint: 'MintWatchAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', name: 'WATCHED', createdAt: '2026-12-03T10:20:00Z', sol0: 300,
        change: held, outcome: { class: 'standing', cause: null, money_ratio: 1.01, price_ratio: 1 } });
      db.watchStart({ pool: 'PoolWatchAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', dex: 'pumpswap', mint: 'MintWatchAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', quote_mint: SOL, vault: 'V', created_at: '2026-12-03T10:20:00.000Z', started_at: '2026-12-03T10:23:00.000Z', base_lp: '1000', base_money: 300 });
      db.watchRead('PoolWatchAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', '2026-12-03T10:30:00.000Z', 1, 0.98);
      db.watchGone('PoolWatchAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', '2026-12-03T10:32:00.000Z', 0, 0.0004);
      // Watched, the money gone at minute 9, and too new to have a grade at all.
      launch(db, { pool: 'PoolFreshAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', mint: 'MintFreshAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', name: 'FRESH', createdAt: '2026-12-03T11:40:00Z', sol0: 300, change: held });
      db.watchStart({ pool: 'PoolFreshAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', dex: 'pumpswap', mint: 'MintFreshAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', quote_mint: SOL, vault: 'V', created_at: '2026-12-03T11:40:00.000Z', started_at: '2026-12-03T11:43:00.000Z', base_lp: '1000', base_money: 300 });
      db.watchRead('PoolFreshAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', '2026-12-03T11:47:00.000Z', 1, 1);
      db.watchGone('PoolFreshAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', '2026-12-03T11:49:00.000Z', 0.4, 0.3);
      // Watched and still holding everything.
      launch(db, { pool: 'PoolHoldsAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', mint: 'MintHoldsAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', name: 'HOLDS', createdAt: '2026-12-03T11:42:00Z', sol0: 300, change: held });
      db.watchStart({ pool: 'PoolHoldsAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', dex: 'pumpswap', mint: 'MintHoldsAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', quote_mint: SOL, vault: 'V', created_at: '2026-12-03T11:42:00.000Z', started_at: '2026-12-03T11:45:00.000Z', base_lp: '1000', base_money: 300 });
      db.watchRead('PoolHoldsAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', '2026-12-03T11:55:00.000Z', 1, 1.1);
      // Sold down to a third: under half, but not a tenth, so the grade stands as it was stored.
      launch(db, { pool: 'PoolThirdAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', mint: 'MintThirdAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', name: 'THIRD', createdAt: '2026-12-03T10:10:00Z', sol0: 300, sol30: 100,
        change: held, outcome: { class: 'quiet', cause: null, money_ratio: 0.33, price_ratio: 1 } });
    });
    const out = join(dir, 'dist');
    assert.equal(build(path, out).status, 0);
    const file = (pool) => JSON.parse(readFileSync(join(out, 'data', 'launch', `${pool}.json`), 'utf8'));
    const stale = file('PoolStaleAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA').outcomes[0];
    assert.deepEqual([stale.class, stale.cause, stale.fixed], ['emptied', 'pulled', 'standing']);
    assert.ok(stale.money_ratio < 0.01);
    assert.deepEqual([file('PoolKeptAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA').outcomes[0].class, file('PoolKeptAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA').outcomes[0].fixed], ['standing', undefined]);
    assert.deepEqual([file('PoolThirdAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA').outcomes[0].class, file('PoolThirdAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA').outcomes[0].fixed], ['quiet', undefined]);
    // the watch's reading sets a grade right the same way, and the file says where the reading came from
    const watched = file('PoolWatchAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA');
    assert.deepEqual([watched.outcomes[0].class, watched.outcomes[0].cause, watched.outcomes[0].fixed, watched.outcomes[0].fixed_by], ['emptied', 'pulled', 'standing', 'watch']);
    assert.deepEqual([watched.watch.gone_min, watched.watch.prev_min, watched.watch.reads, watched.watch.ended], [12, 10, 2, 'gone']);
    // the pass that found it gone is not the minute the first of it left, so no first removal is claimed
    assert.equal(watched.outcomes[0].pulls, null);
    // half or more gone with some left is "half taken out", and with no grade yet it is the watch that speaks
    const fresh = file('PoolFreshAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA');
    assert.deepEqual([fresh.outcomes.length, fresh.watch.gone_min, fresh.watch.lp, fresh.watch.money], [0, 9, 0.4, 0.3]);
    assert.deepEqual([file('PoolHoldsAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA').watch.gone_min, file('PoolHoldsAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA').watch.reads], [null, 1]);
    assert.equal(file('PoolKeptAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA').watch, null); // never watched
    // the report card counts them as they are, and says two grades were set right
    const card = readFileSync(join(out, 'report-card.html'), 'utf8');
    assert.match(plain(card.split('id="standing"')[1].split('</table>')[0]), /All launches 25% 1 of 4/);
    assert.match(card, /2 grades were set right from Launch Replay.s own Solana reads: the money had already left the pool/);
    // the feed carries the watch's own reading: a minute, or null while the money is there, and nothing for a pool never watched
    const feed = JSON.parse(readFileSync(join(out, 'feed.json'), 'utf8')).calls;
    const call = (name) => feed.find((c) => c.name === name);
    assert.deepEqual([call('FRESH').money_taken_out_by_minute, call('HOLDS').money_taken_out_by_minute, 'money_taken_out_by_minute' in call('KEPT')], [9, null, false]);
    // All six were flagged, and Launches lists every one of them with what it was flagged for.
    const board = readFileSync(join(out, 'launches.html'), 'utf8');
    assert.equal(board.split('<a class="lr"').length - 1, 6);
    assert.equal(board.split('class="lr-f flag">Flagged').length - 1, 6);
    // the report card's list of graded launches shows what happened, not the stale grade
    const graded = card.split('id="graded-rows"')[1];
    const gradedRow = (pool) => graded.split(`launch.html?p=${pool}`)[1]?.split('</a>')[0] ?? '';
    assert.ok(gradedRow('PoolStale').includes('Money pulled out'));
    assert.ok(gradedRow('PoolWatch').includes('Money pulled out'));
    assert.ok(gradedRow('PoolKept').includes('97% of its money left'));
    // The two with no grade yet are on no list. Their rows are drawn here from the fields the build gives a row,
    // read off each launch's file: a launch the watch saw emptied says so, where it would have said "too new to tell".
    assert.ok(!graded.includes('PoolFresh') && !graded.includes('PoolHolds'));
    const { launchRow } = await import('../site/pages.mjs');
    const rowFor = (pool) => {
      const d = file(pool), w = d.watch, gone = !d.outcomes.length && w && w.gone_min !== null;
      return launchRow({ ...(gone ? { wg: Math.max(1, Math.round(w.gone_min)), ...((w.money ?? w.lp ?? 0) > CONFIG.outcomes.emptiedRatio ? { wh: 1 } : {}) } : {}),
        p: d.pool, n: d.name, c: d.created_at, m: 45000, h: null, s: d.status, w: d.why, u: [], fm: d.flagged_min, x: d.same_name, o: null }, CONFIG.screener.earlyBuyersMaxShare);
    };
    const freshRow = rowFor('PoolFreshAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA');
    // (30% of its money was left: half or more taken out, not all of it)
    assert.ok(freshRow.includes('Half the money taken out<small>by minute 9 · seen on Solana</small>') && !freshRow.includes('Too new to tell'));
    assert.ok(rowFor('PoolHoldsAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA').includes('Too new to tell'));
    // Each launch's own page draws, whatever its file holds: no grade yet, a grade set right, a watch reading or none.
    const drawn = {};
    for (const name of ['Stale', 'Kept', 'Third', 'Watch', 'Fresh', 'Holds']) {
      const d = file(`Pool${name}`.padEnd(44, 'A'));
      const page = await drawLaunch(d);
      assert.equal(page.failed, '', `${name}: ${page.failed}`);
      assert.ok(page.text.includes(d.name) && !page.text.includes('Loading this launch'), `${name} did not draw`);
      assert.ok(!/undefined|NaN/.test(page.text), `${name} prints a hole`);
      drawn[name] = page.text;
    }
    // no grade yet, and the watch saw half or more go: that is the headline, with the two passes it lies between
    assert.ok(drawn.Fresh.includes('Seen on Solana · minute 9') && drawn.Fresh.includes('Half or more of the money was taken out by minute 9.'));
    assert.ok(drawn.Fresh.includes('Seen on Solana, between minute 7 and minute 9. 40% of the liquidity and 30% of the money were left.'));
    // no grade yet and the money still there: the page says it was watched, and claims no more than the watch checks
    assert.ok(drawn.Holds.includes('Watched on Solana between looks: 1 reading up to minute 13. At each, at least half of the liquidity or of the money was still in.'));
    // a grade set right says where the reading came from
    assert.ok(drawn.Stale.includes("The money was pulled out.") && drawn.Stale.includes("Read on Solana at the second look. CoinGecko's figure for the pool hadn't moved, because nobody traded in it again."), drawn.Stale.slice(0, 1500));
    assert.ok(drawn.Watch.includes("Read on Solana by the watch. CoinGecko's figure for the pool hadn't moved."));
    assert.ok(drawn.Watch.includes('Seen on Solana, between minute 10 and minute 12.'));
    assert.ok(!/figure for the pool hadn/.test(drawn.Kept) && !drawn.Kept.includes('Watched on Solana'));
    // the stored grade itself is untouched
    const db = openDb(path);
    assert.equal(db.raw.prepare("SELECT class FROM outcomes WHERE pool = 'PoolStaleAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'").get().class, 'standing');
    db.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a judge card shows on its launch and on the report card, with the model\'s words as text and nothing graded early', async () => {
  const { openCards } = await import('../src/cards.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'lr-site-'));
  try {
    const A = 'PoolJudgedAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', B = 'PoolJudgedBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB', C = 'PoolJudgedCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC', D = 'PoolJudgedDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD';
    const grade = (db, pool, horizon, at, cls) => db.outcomePut({ pool, horizon, version: cfg.outcomes.version, at, age_min: 1, late: false, class: cls, cause: null, money_ratio: 0.9, price_ratio: 0.8, detail: {} });
    const path = store(dir, (db) => {
      db.tickPut({ at: '2026-12-03T12:00:00.000Z', pages: 2, seen: 40, fresh: 2, admitted: 2, snapshots: 2, errors: 0, capped: false, note: null });
      launch(db, { pool: A, mint: 'MintJudgedAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', name: 'JUDGED', createdAt: '2026-12-03T10:00:00Z', outcome: { class: 'standing', cause: null, money_ratio: 1.1, price_ratio: 1.2 } });
      launch(db, { pool: B, mint: 'MintJudgedBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB', name: 'LASTED', createdAt: '2026-12-03T10:05:00Z', outcome: { class: 'standing', cause: null, money_ratio: 1, price_ratio: 1 } });
      launch(db, { pool: C, mint: 'MintJudgedCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC', name: 'HINDSIGHT', createdAt: '2026-11-25T10:00:00Z', outcome: { class: 'standing', cause: null, money_ratio: 1, price_ratio: 1 } });
      launch(db, { pool: D, mint: 'MintJudgedDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD', name: 'UNREAD', createdAt: '2026-12-03T10:07:00Z', outcome: { class: 'standing', cause: null, money_ratio: 1, price_ratio: 1 } });
      for (const [pool, at] of [[A, '2026-12-06T10:01:00.000Z'], [B, '2026-12-06T10:06:00.000Z'], [C, '2026-11-28T10:01:00.000Z'], [D, '2026-12-06T10:08:00.000Z']]) grade(db, pool, 'd3', at, 'standing');
      // B has reached day seven and is still standing; A has not. C reached it long ago. D's day-seven reading could not be made.
      grade(db, B, 'd7', '2026-12-10T10:06:00.000Z', 'standing');
      grade(db, C, 'd7', '2026-12-02T10:01:00.000Z', 'emptied');
      grade(db, D, 'd7', '2026-12-10T10:08:00.000Z', 'unknown');
    });
    const cardsPath = join(dir, 'judge.db'), cards = openCards(cardsPath);
    const card = (pool, call, rule, reasons) => cards.put({ pool, reading: 'd3', version: CONFIG.judge.version, at: '2026-12-06T10:10:00.000Z', model: 'claude-sonnet-5-5', call, plain_rule: rule, confidence: 'medium',
      reasons, reads: [call, call, 'unclear'], packet_hash: 'p', prompt_hash: 'q', usage: null, cost_usd: 0.03 }, { reading: 'd3' });
    card(A, 'weak', 'holding_up', [`The pool holds 40% of what it held at the first look. ${HOSTILE}`, 'Second reason.', 'Third reason.', 'A fourth that is never shown.']);
    card(B, 'holding_up', 'unclear', ['The pool holds more than at the first look.']);
    // C's card was written days after its day-seven reading: made knowing the answer, so it is no forecast
    card(C, 'weak', 'weak', ['Written with the answer in hand.']);
    // D's three reads split, so its card has no reasons
    card(D, 'unclear', 'unclear', []);
    // a card from another judge version is not this judge's card
    cards.put({ pool: A, reading: 'd3', version: 'j0', at: '2026-12-05T10:10:00.000Z', model: 'claude-haiku-5-5', call: 'holding_up', plain_rule: 'weak', confidence: 'low', reasons: ['Old.'], reads: [], packet_hash: 'p', prompt_hash: 'q' }, {});
    cards.close();
    const out = join(dir, 'dist');
    const r = spawnSync(process.execPath, [BUILD, path, '--out', out, '--cards', cardsPath], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    const file = (pool) => JSON.parse(readFileSync(join(out, 'data', 'launch', `${pool}.json`), 'utf8'));
    const a = file(A);
    assert.deepEqual([a.judge.call, a.judge.plain_rule, a.judge.model, a.judge.version, a.judge.reads], ['weak', 'holding_up', 'claude-sonnet-5-5', CONFIG.judge.version, ['weak', 'weak', 'unclear']]);
    assert.ok(!('packet' in a.judge) && !('cost_usd' in a.judge));
    const page = await drawLaunch(a);
    assert.equal(page.failed, '');
    assert.ok(page.text.includes("Claude's grade at day three") && page.text.includes('Weak'), page.text.slice(0, 800));
    // the model's sentence is shown as text: its markup is spelled out, never run
    assert.ok(page.text.includes('&lt;img src=x onerror=alert(1)&gt;'));
    assert.ok(page.text.includes('Third reason.') && !page.text.includes('A fourth that is never shown.'));
    assert.ok(page.text.includes('by Claude Sonnet 5.5, three separate times: weak, weak, unclear. A plain rule on the money alone says holding up. Graded at day seven. Not financial advice.'));
    const b = await drawLaunch(file(B));
    assert.ok(b.text.includes('Holding up') && b.text.includes('At day seven:') && !b.text.includes('Graded at day seven.'));
    // a card written after day seven is on no page and in no count
    assert.equal(file(C).judge, null);
    assert.ok(!(await drawLaunch(file(C))).text.includes("Claude's grade at day three"));
    // a split card says so; a day-seven reading that could not be made is not a grade
    const dPage = await drawLaunch(file(D));
    assert.ok(dPage.text.includes("The three reads didn't agree, so there are no reasons to show.") && dPage.text.includes('Graded at day seven.') && !dPage.text.includes('At day seven:'), dPage.text.slice(0, 600));
    // the judge's own page counts the calls, grades only what has reached day seven, and sets the plain rule beside the judge
    const report = readFileSync(join(out, 'judge.html'), 'utf8').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    assert.ok(report.replace(/&#39;/g, "'").includes("Claude's grades Claude Sonnet 5.5 reads the record of each launch still standing at day 3: who made it, who bought first, the flags, and three days of money and trades. It grades the launch Weak, Unclear or Holding up. At day 7 the launch is graded again by fixed rules, and the call is checked against it.") && report.includes('3 grades so far 1 has reached day 7.'), report.slice(0, 900));
    // the report card leaves the judge to its page
    assert.ok(!readFileSync(join(out, 'report-card.html'), 'utf8').includes('id="judge"'));
    assert.match(report, /Claude Calls Standing at day 7 Weak 1 none yet Unclear 1 none yet Holding up 1 1 of 1/);
    assert.match(report, /Money alone Calls Standing at day 7 Weak 0 none yet Unclear 2 1 of 1 Holding up 1 none yet/);
    assert.ok(!report.includes('have reached day 7') && !report.includes('Nothing is graded yet'));
    // each call is listed with its launch, the plain rule beside it, and the day-seven reading once there is one
    assert.ok(report.includes('Every grade Newest first.'));
    const rawReport = readFileSync(join(out, 'judge.html'), 'utf8');
    const jrow = (pool) => rawReport.split(`<a class="jrow" href="launch.html?p=${pool}">`)[1].split('</a>')[0].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    assert.match(jrow(A), /JUDGED Claude Weak Money alone Holding up At day 7 Not yet/);
    assert.match(jrow(B), /LASTED Claude Holding up Money alone Unclear At day 7 90% of its money left/);
    assert.match(jrow(D), /UNREAD Claude Unclear Money alone Unclear At day 7 Not yet/);
    assert.ok(!rawReport.includes(`launch.html?p=${C}"><span class="tok"><span class="av">H</span><span class="nm"><bdi>HINDSIGHT`) && !rawReport.split('class="jlist"')[1].split('</section>')[0].includes('HINDSIGHT'));
    // without a cards store the site says nothing about a judge
    const bare = join(dir, 'bare');
    assert.equal(spawnSync(process.execPath, [BUILD, path, '--out', bare, '--cards', join(dir, 'none.db')], { encoding: 'utf8' }).status, 0);
    assert.ok(!readFileSync(join(bare, 'report-card.html'), 'utf8').includes('The judge'));
    assert.ok(readFileSync(join(bare, 'judge.html'), 'utf8').includes('No grades yet.') && !readFileSync(join(bare, 'index.html'), 'utf8').includes('href="judge.html"><b>'));
    assert.equal(JSON.parse(readFileSync(join(bare, 'data', 'launch', `${A}.json`), 'utf8')).judge, null);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// The landing's cards on how a launch was put together: who made the pool, and how many of its first buyers were
// regulars, each set against how those launches stood a day later. Each line carries its count, a line with under 30
// launches behind it is left out, and who can pull the pool is no longer a card of its own.
test('the landing says how launches stood a day later by who made the pool and who bought first', async () => {
  const { landingPage } = await import('../site/pages.mjs');
  const g = (k, n) => ({ n, k });
  const structure = { n: 14675, maker_pulled: g(0, 3990), maker_clean: g(14, 513), maker_first: g(27, 3892), pad: g(431, 3199), serial_most: g(325, 10673), serial_some: g(119, 3791), serial_none: g(29, 104), serial_n: 14568, maker_pulled_wallets: 250, passed: g(48, 228) };
  const day = { n: 5241, can: g(9, 3758), cant: g(153, 1163), cant_gone: 905, kept: g(150, 617), lost: g(3, 546), other_held: g(8, 188), passed: g(20, 96), flagged: g(114, 986), never_flagged: g(37, 92) };
  const claims = { six_n: 6366, six_gone: 5702, six_taken: 4593, six_sold: 1087, flagged_first: 40, timed: 41, lead_median: 9.6, split: { n: 6366, can_n: 4650, can_pulled: 4348, cant_n: 1395, cant_pulled: 0, unread_n: 321, unread_pulled: 258 }, day, structure };
  const gap = { in_first_hour: 4000, start_median: 12.4, per_minute: Array(61).fill(5), look_median: 3 };
  const args = { board: { checked: 8 }, gap, ctx: { api: null, record_since: '2026-12-03T00:00:00Z' } };
  const html = landingPage({ ...args, claims }), ids = (h) => [...h.matchAll(/<section class="scene[^"]*" id="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(ids(html), ['s-count', 's-lost', 's-maker', 's-first', 's-look', 's-end']);
  const raw = (id) => html.split(`id="${id}"`)[1].split('</section>')[0], text = (id) => raw(id).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  // none of 3,990 is the headline, and it is said as a count, never as "0%"
  assert.ok(text('s-maker').includes('3,990 launches came from a wallet that had pulled before. None was trading a day later.'), text('s-maker'));
  assert.ok(text('s-maker').includes('A wallet that had taken money out of an earlier pool None 0 of 3,990'), text('s-maker'));
  // many launches from far fewer wallets: the card says how many
  assert.ok(text('s-maker').includes('Those launches came from 250 wallets. Share still trading a day later, by who opened the pool.'), text('s-maker'));
  // a share under 1% is never printed as 0%, each line carries its count, and the bars are on one honest scale
  assert.ok(text('s-maker').includes('A wallet with no earlier pool or pull on record Under 1% 27 of 3,892') && text('s-maker').includes('A launchpad, once its sale ended 13% 431 of 3,199'), text('s-maker'));
  assert.ok(raw('s-maker').includes('style="--w:0.0%"') && raw('s-maker').includes('style="--w:13.5%"') && raw('s-maker').includes('style="--w:2.7%"'));
  assert.ok(text('s-first').includes('The first buyers are mostly regulars.') && text('s-first').includes('In 10,673 of 14,568 launches, regulars were half or more of the biggest first-minute buyers.'), text('s-first'));
  assert.ok(text('s-first').includes('None of them regulars 28% 29 of 104') && text('s-first').includes('Half or more 3% 325 of 10,673'), text('s-first'));
  // with one of them still trading the headline is a plain one
  const some = landingPage({ ...args, claims: { ...claims, structure: { ...structure, maker_pulled: g(1, 3990) } } });
  assert.ok(some.includes('<h2>Who made the pool.</h2>') && !some.includes('None was trading'));
  // a line with under 30 launches behind it is left out; with too few lines there is no such card
  const thin = landingPage({ ...args, claims: { ...claims, structure: { ...structure, maker_clean: g(0, 9), pad: g(1, 12), serial_none: g(3, 20) } } });
  assert.ok(!thin.includes('id="s-maker"') && !thin.includes('id="s-first"'));
  // who can pull the pool is one flag among the others now: its split, and the cards about pulls, are the report card's
  assert.ok(!/id="s-(split|rest|last|how|fast|warn)"/.test(html) && !/burned or locked|buy signal|nobody could empty/i.test(html));
  assert.deepEqual(ids(landingPage({ ...args, claims: { ...claims, structure: undefined } })), ['s-count', 's-lost', 's-look', 's-end']);
});

// Two more cards: what each flag has meant, as the report card counts it, and Claude's grades with how they stood at
// day seven. The plain rule's score is said beside Claude's, and before ten grades have a day-seven reading no score
// is shown at all.
test('the landing says what each flag has meant and how Claude\'s grades stood, with the plain rule beside them', async () => {
  const { landingPage } = await import('../site/pages.mjs');
  const st = (k, n) => ({ k, n, rate: k / n });
  const card = { version: 'v9.9', horizons: {
    h1: { horizon: 'h1', all: { graded: 500 }, by_result: { flagged: { standing: st(40, 450) }, passed: { standing: st(20, 50) } }, checks: {} },
    h6: { horizon: 'h6', all: { graded: 420 }, by_result: { flagged: { standing: st(12, 380) }, passed: { standing: st(14, 40) } },
      checks: { liquidity_pullable: { fail: { standing: st(3, 300) } }, copy: { fail: { standing: st(10, 200) } }, early_buyers: { fail: { standing: st(8, 100) } }, linked_buyers: { fail: { standing: st(5, 20) } } } } } };
  const kinds = (a, b, c) => ({ weak: a, unclear: b, holding_up: c }), t = (n, graded, standing) => ({ n, graded, standing });
  const judge = { n: 165, standing: 165, models: ['claude-sonnet-5-5'], judge: kinds(t(19, 13, 1), t(46, 25, 9), t(100, 47, 21)), rule: kinds(t(40, 22, 3), t(35, 20, 9), t(90, 43, 19)) };
  const args = { board: { checked: 8 }, claims: {}, card, ctx: { api: null, record_since: '2026-12-03T00:00:00Z' } };
  const html = landingPage({ ...args, judge }), ids = (h) => [...h.matchAll(/<section class="scene[^"]*" id="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(ids(html), ['s-count', 's-flags', 's-judge', 's-look', 's-end']);
  const raw = (id, h = html) => h.split(`id="${id}"`)[1].split('</section>')[0], text = (id, h = html) => raw(id, h).replace(/<[^>]+>/g, ' ').replace(/&#39;/g, "'").replace(/\s+/g, ' ');
  // the six-hour reading, as on the report card; the worst flag first; a flag with under 30 launches is left out
  assert.ok(text('s-flags').includes('by the flag they got at the first look. With no flag at all it was 65%.') && text('s-flags').includes('Share of launches read under checks v9.9 that had died'), text('s-flags'));
  assert.ok(text('s-flags').includes('Money can be pulled out 99% 297 of 300 Copies an earlier name 95% 190 of 200 Early buyers hold too much 92% 92 of 100 No flag at all 65% 26 of 40'), text('s-flags'));
  assert.ok(!text('s-flags').includes('First buyers are one group'));
  assert.ok(text('s-flags').includes('These lines were picked after looking at the record, so they describe it.'));
  // Claude's grades, as counts standing at day seven, with the plain rule's beside them
  assert.ok(text('s-judge').includes("Still standing at day 3? Claude grades it. Claude Sonnet 5.5 reads the launch's record: who made it, who bought first, the flags, and three days of money and trades. It grades the launch Weak, Unclear or Holding up. At day 7 the launch is graded again by fixed rules, and the call is checked against it."), text('s-judge'));
  assert.ok(text('s-judge').includes('Weak 1 of 13 Unclear 9 of 25 Holding up 21 of 47'), text('s-judge'));
  assert.ok(text('s-judge').includes('A plain rule on money alone, on the same launches: Weak 3 of 22, Unclear 9 of 20, Holding up 19 of 43.'), text('s-judge'));
  assert.ok(raw('s-judge').includes('style="--w:7.7%"') && raw('s-judge').includes('style="--w:44.7%"'));
  // the end of the page offers the grades by name
  assert.ok(html.includes('<a class="way" href="judge.html"><b>Claude\'s grades</b>'));
  // before ten grades have a day-seven reading the bars are the grades given, and there is no score to show
  const early = landingPage({ ...args, judge: { ...judge, judge: kinds(t(19, 2, 0), t(46, 3, 1), t(100, 4, 2)) } });
  assert.ok(text('s-judge', early).includes('Weak 19 Unclear 46 Holding up 100') && !raw('s-judge', early).includes('class="jnote"'));
  // with no card and no judge there is neither
  assert.deepEqual(ids(landingPage({ ...args, card: null })), ['s-count', 's-look', 's-end']);
});
