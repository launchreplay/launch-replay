// The site is built from the store alone. These tests build it from a small store and read what comes out.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../src/db.mjs';
import { deriveFacts } from '../src/features.mjs';
import { screen } from '../src/screener.mjs';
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
const build = (path, out) => spawnSync(process.execPath, [BUILD, path, '--out', out], { encoding: 'utf8' });
const pages = (out) => readdirSync(out).filter((f) => f.endsWith('.html')).map((f) => [f, readFileSync(join(out, f), 'utf8')]);

test('the site builds from a store, counts what is there, and never prints a hole as a number', () => {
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
    const rowOf = (html, pool) => html.split(`launch.html?p=${pool}`)[1]?.split('</a>')[0] ?? null;
    const placeOf = (pool) => new RegExp(`class="lrow" href="launch\\.html\\?p=${pool}[A]+" data-s="(\\w+)"( hidden)?>`).exec(board)?.slice(1) ?? null;

    // the landing page shows only launches that got through, never more than ten, and says how many there were
    assert.match(index, /<b>2<\/b> of <b>8<\/b> launches got through in the last 24 hours\./);
    assert.equal(index.split('class="lrow brief"').length - 1, 2); // the landing page's rows are the short kind
    assert.ok(!/class="lrow[^"]*"[^>]*data-s="(flagged|gone|wait|unjudged)"/.test(index));
    assert.ok(!/In the pool|First buyers hold/.test(index.split('id="latest-rows"')[1].split('</div>')[0])); // the short row leaves those to the launch's page
    assert.match(index, /href="launches\.html">See all 8 launches</);

    // the full list puts every checked launch in exactly one group
    assert.match(board, /<b>2<\/b> of <b>8<\/b> launches got through in the last 24 hours\./);
    for (const part of ['Flagged <b>2</b>', 'Lost its money <b>2</b>', 'Second look missed <b>1</b>', 'Too new <b>1</b>', 'Got through <b>2</b>']) assert.ok(board.includes(part), part);
    assert.match(board, /9 new pools with about \$5k or more in them, 8 checked\. Not checked: 1 too small\./);
    assert.match(board, / 1 had no red flags\. 1 couldn't be fully checked\./);
    assert.equal(board.split('class="lrow"').length - 1, 8);
    // only launches that got through both looks are shown to begin with; each of the others sits behind its own chip
    assert.deepEqual(placeOf('PoolPassed'), ['through', undefined]);
    assert.deepEqual(placeOf('PoolDrained'), ['gone', ' hidden']);
    assert.deepEqual(placeOf('PoolUnknown'), ['wait', ' hidden']);
    assert.deepEqual(placeOf('PoolFlagged'), ['flagged', ' hidden']);
    // two looks by different versions of the checks are still compared: a hair under half is gone, and reads "49%", never "50%"
    assert.deepEqual(placeOf('PoolMixed'), ['gone', ' hidden']);
    assert.ok(rowOf(board, 'PoolMixedAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA').includes('>49% left'));
    assert.ok(rowOf(board, 'PoolDrainedAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA').includes('>33% left'));
    // exactly half is through, and the unread check at its second look shows on its row
    assert.deepEqual(placeOf('PoolHalf'), ['through', undefined]);
    assert.ok(rowOf(board, 'PoolHalfAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA').includes('pill fence'));
    // flagged only at the second look: flagged, with the minute of that look
    assert.deepEqual(placeOf('PoolLateFlag'), ['flagged', ' hidden']);
    assert.ok(rowOf(board, 'PoolLateFlagAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA').includes('at minute 31'));
    // a second look that never came is its own group: not through, and not waiting
    assert.deepEqual(placeOf('PoolMissed'), ['unjudged', ' hidden']);
    // a launch that could not be fully read is never shown with the clean call
    assert.ok(!rowOf(board, 'PoolUnknownAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA').includes('pill solid'));
    // every number on a row carries its own label
    assert.ok(rowOf(board, 'PoolPassedAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA').includes('<small class="lbl">In the pool</small>$15k'));

    // with candles on record the example card draws the price: a peak of three times the first trade, a tenth at the end
    assert.match(index, /price in its first hour/);
    // 1x is the first trade (the first minute's opening price of 1), so the peak is 3x even though that minute closed at 2
    assert.match(index, />Peak, 3\.0x</);
    // The money was taken out at minute 12. Trades in the emptied pool printed prices that mean nothing, so the line
    // stops before the removal: the last figure shown is the one from minute 5, never the 0.004 from minute 59.
    assert.match(index, />Money taken out, minute 12</);
    assert.ok(!/at minute 59</.test(index) && !/0\.00x/.test(index));
    assert.ok(!index.includes('0.00x'));
    const pulled = JSON.parse(readFileSync(join(out, 'data', 'launch', 'PoolFlaggedAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA.json'), 'utf8'));
    assert.deepEqual([pulled.candles.length, pulled.candles[0].series, pulled.candles[0].rows.length], [1, 'm1', 5]);
    // only the minute, its opening price and its closing price are published
    assert.deepEqual(pulled.candles[0].rows[0], [c0site, 1, 2]);
    // a hostile token name is text on the page, never markup
    for (const [file, html] of pages(out)) {
      assert.ok(!html.includes('<img src=x'), `${file} carries the name as markup`);
      assert.ok(!/\bundefined\b|\bNaN\b|>null</.test(html), `${file} prints a hole`);
    }
    assert.ok(index.includes('&lt;img src=x onerror=alert(1)&gt;'));

    // the site speaks about the product, never as "we": no page and no script text says we, our or us
    const said = (html) => html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&#39;/g, "'");
    for (const [file, html] of pages(out)) assert.equal(/\b(we|our|ours|us)\b/i.exec(said(html))?.[0] ?? null, null, `${file} says "we"`);
    const script = readFileSync(new URL('../site/assets/app.js', import.meta.url), 'utf8').split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n').replace(/\/\/ [^\n]*/g, '');
    assert.equal(/\b(we|our|ours|us)\b/i.exec(script)?.[0] ?? null, null, 'the page script says "we"');

    // the report card counts the two graded launches and leaves the third as waiting
    const card = readFileSync(join(out, 'report-card.html'), 'utf8');
    assert.match(card, /0 of 1 still standing/); // screened out
    assert.match(card, /1 of 1 still standing/); // passed
    assert.match(card, /1 of 2 still standing · 6 too new/); // all of them

    // one file per launch, and the hostile name is plain data in it
    const one = JSON.parse(readFileSync(join(out, 'data', 'launch', 'PoolPassedAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA.json'), 'utf8'));
    assert.deepEqual([one.name, one.status, one.outcomes[0].class, one.tape.length > 0], [HOSTILE, 'passed', 'standing', true]);
    const blind = JSON.parse(readFileSync(join(out, 'data', 'launch', 'PoolUnknownAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA.json'), 'utf8'));
    assert.deepEqual([blind.status, blind.looks[0].checks.early_buyers.state, blind.outcomes.length, blind.tape.length], ['unknown', 'unread', 0, 0]);
    const index2 = JSON.parse(readFileSync(join(out, 'data', 'index.json'), 'utf8'));
    assert.equal(index2.MintPassedAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA, 'PoolPassedAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA');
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

test('a trace the first look ran out of time for, finished at the second look, counts as read on the board; nothing else does', () => {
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
    const board = readFileSync(join(out, 'launches.html'), 'utf8');
    const rowOf = (pool) => board.split(`launch.html?p=${pool}`)[1]?.split('</a>')[0] ?? '';
    assert.match(rowOf('PoolLate'), /No red flags/);
    assert.ok(!/Couldn't check everything/.test(rowOf('PoolLate')));
    assert.match(rowOf('PoolBlind'), /Couldn't check everything/);
    assert.match(rowOf('PoolName'), /Couldn't check everything/);
    assert.match(board, / 1 had no red flags\. 2 couldn't be fully checked\./);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
