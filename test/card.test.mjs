// A launch's file as a card: what it says, from what a launch file holds. Made-up data throughout.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import '../site/assets/card.js';

const CARD = globalThis.LR_CARD;
const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();
const CREATED = '2026-12-03T10:00:00Z', c0 = Date.parse(CREATED) / 1000;
const check = (state, over = {}) => ({ state, value: null, limit: null, note: null, reason: null, ...over });
const look = (over = {}) => ({ stage: 't0', at: '2026-12-03T10:03:00Z', min: 3, status: 'flagged', money: 15000, held: 0.021, early_buyers: 119, still_holding: 80,
  checks: { liquidity_pullable: check('fail', { value: 1, limit: 0.5, reason: 'liquidity-pullable' }), early_buyers: check('pass', { value: 0.021 }) }, ...over });
const doc = (over = {}) => ({ pool: 'PoolA', mint: 'MintA', name: 'SAMPLE', dex: 'pumpswap', created_at: CREATED, status: 'flagged', flagged_min: 3.4, looks: [look()],
  born: { route: 'direct', maker_is_wallet: true }, maker: { w: 'MakerWalletAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', pools_before: 22, pulls_before: 20 },
  buyers: { checked: 100, seen_before: 68, seen_5: 14, bought_share: 0.7, pools_in_record: 900 },
  like: { n: 770, hour_n: 728, stop: [4, 19, 50], six_gone: 0.984, six_n: 429 }, outcomes: [], candles: [], ...over });

test('a card is one link: a backdrop, where the launch stands, six figures, and how launches like it ended', () => {
  const html = CARD.card(doc(), { href: 'launch.html?p=PoolA', why: 'Its maker had the most earlier pools' }), t = text(html);
  // the whole card is the link, so there is exactly one, and nothing inside it is another link
  // The link is named by the launch and where it stands, so it is not read out as every figure on the card.
  assert.match(html, /^<a class="file tone-warn" href="launch\.html\?p=PoolA" aria-label="SAMPLE: Flagged at minute 3\. Open this launch">/);
  assert.equal(html.split('<a ').length - 1, 1);
  assert.ok(t.startsWith('S Its maker had the most earlier pools SAMPLE PumpSwap, Dec 3, 10:00 UTC Flagged at minute 3'));
  // six figures, each with what it is a figure of
  assert.equal(html.split('<div class="ft').length - 1, 6);
  for (const part of ['Pool at the first look $15k', 'Its first hour – no price on record', 'One wallet can take out 100% of the money', 'Maker\'s earlier pools 22 took money out of 20',
    'First-minute buyers 119 wallets, held 2% of the tokens', 'Repeat first buyers 14 of 100 biggest, first into 5 or more earlier launches']) assert.ok(t.includes(part), part);
  // launches read the same way: the share, and the count it was taken over
  assert.ok(t.includes('98% of 429 launches read the same way had lost their money by six hours.'));
  assert.ok(!t.includes('770'));
  assert.ok(t.endsWith('Open this launch'));
  // without a link it is an article, with no button to press
  const plain = CARD.card(doc());
  assert.match(plain, /^<article class="file tone-warn">/);
  assert.ok(!plain.includes('Open this launch') && !plain.includes('<a '));
});

test('the backdrop is the same for a launch every time, and its line is the launch\'s own first hour', () => {
  const rows = [[c0, 1, 2], [c0 + 180, 2, 2.5], [c0 + 300, 2.5, 3], [c0 + 720, 3, 0.1], [c0 + 3540, 0.1, 0.004]];
  const pulled = doc({ candles: [{ series: 'm1', rows }], outcomes: [{ horizon: 'h1', class: 'emptied', cause: 'pulled', money_ratio: 0, pulls: { first_remove_min: 12 } }] });
  const a = CARD.card(pulled), b = CARD.card(pulled), other = CARD.card({ ...pulled, pool: 'PoolB' });
  assert.equal(a, b);
  const vars = (html) => /class="fbanner" style="([^"]+)"/.exec(html)[1];
  assert.notEqual(vars(a), vars(other)); // another launch, another backdrop
  assert.match(vars(a), /^--x1:\d+%;--y1:\d+%;--x2:\d+%;--y2:\d+%;--ang:\d+deg;--gap:\d+px;--flip:-?1;--dur:\d+s;--ph:-\d+s$/); // numbers only: nothing from the launch's text reaches a style
  // the line is real and stops where the money was taken out: minutes 0, 3 and 5, never the trades in the emptied pool
  assert.equal(/<polyline class="fb-ln" points="([^"]+)"/.exec(a)[1].split(' ').length, 3);
  assert.ok(a.includes('class="fb-cut"'));
  // A removal on record does not make a pull. This one lost a little at minute 12 and was still trading an hour in:
  // its line runs the whole hour, with no mark where the money "was taken out", and its peak is the hour's.
  const trimmed = CARD.card(doc({ candles: [{ series: 'm1', rows: [[c0, 1, 2], [c0 + 180, 2, 2.5], [c0 + 300, 2.5, 3], [c0 + 720, 3, 5], [c0 + 3540, 5, 4]] }],
    outcomes: [{ horizon: 'h1', class: 'standing', cause: null, money_ratio: 2.2, pulls: { first_remove_min: 12 } }], liquidity: { first_remove_min: 12 } }));
  assert.equal(/<polyline class="fb-ln" points="([^"]+)"/.exec(trimmed)[1].split(' ').length, 5);
  assert.ok(!trimmed.includes('fb-cut') && text(trimmed).includes('First-hour peak 5.0x Who') === false && text(trimmed).includes('First-hour peak 5.0x'));
  assert.ok(!text(trimmed).includes('before minute'));
  assert.equal(CARD.pullMinute(doc({ outcomes: [{ horizon: 'h1', class: 'standing', pulls: { first_remove_min: 12 } }], liquidity: { first_remove_min: 12 } })), null);
  assert.equal(CARD.pullMinute(pulled), 12);
  // a late read has no grades: it keeps the minute only when its own removals amounted to a pull
  assert.equal(CARD.pullMinute(doc({ late: true, liquidity: { first_remove_min: 44 } })), 44);
  assert.equal(CARD.pullMinute(doc({ late: true, liquidity: { first_remove_min: null } })), null);
  // 1x is the first trade (the first minute opened at 1), so the peak is 3x, and it is said to be from before the removal
  const t = text(a);
  assert.ok(t.includes('First-hour peak 3.0x before minute 12'));
  // what happened takes the place of what was said, and colours the card
  assert.match(a, /^<article class="file tone-dead">/);
  // A flag is never hidden by what happened next: flagged and still trading is not a green card, and both are said.
  const flaggedAlive = CARD.card(doc({ outcomes: [{ horizon: 'h6', class: 'standing', money_ratio: 1.2 }] }));
  assert.match(flaggedAlive, /^<article class="file tone-warn">/);
  assert.ok(text(flaggedAlive).includes('Still trading after six hours Flagged at minute 3'));
  const cleanAlive = CARD.card(doc({ status: 'passed', flagged_min: null, outcomes: [{ horizon: 'h6', class: 'standing', money_ratio: 1.2 }] }));
  assert.match(cleanAlive, /^<article class="file tone-alive">/);
  assert.ok(text(cleanAlive).includes('Still trading after six hours No red flags'));
  assert.ok(t.includes('Money taken out at minute 12 Flagged at minute 3'));
  assert.match(CARD.card(doc({ status: 'passed', flagged_min: null })), /tone-ok">/);
  assert.ok(text(CARD.card(doc({ status: 'passed', flagged_min: null }))).includes('No red flags'));
  assert.ok(text(CARD.card(doc({ status: 'unknown', flagged_min: null }))).includes('Couldn\'t check everything'));
  // with no first hour on record there is no line, and the backdrop alone is drawn
  assert.ok(!CARD.card(doc()).includes('fb-ln'));
  // Nothing is filled in under the line: a flat price near the top of its range would draw a dark box.
  assert.ok(!a.includes('<polygon') && !trimmed.includes('<polygon'));
  // A quiet pool: trades at minutes 0, 5 and 24, then none. The candles were read after the hour, so the last price is
  // known to have held to minute 60, and that stretch is drawn as a broken line from the last trade to the hour's end.
  const quietRows = [[c0, 1, 1], [c0 + 300, 1, 1.01], [c0 + 1440, 1.01, 1]];
  const hold = (d) => { const m = /<line class="fb-hold" x1="([\d.]+)" x2="([\d.]+)" y1="([\d.]+)" y2="([\d.]+)"/.exec(CARD.card(d)); return m ? m.slice(1).map(Number) : null; };
  const quiet = hold(doc({ candles: [{ series: 'm1', to: c0 + 62 * 60, rows: quietRows }] }));
  assert.deepEqual([quiet[0], quiet[1]], [128, 320]); // minute 24 to minute 60, on a width of 320
  assert.equal(quiet[2], quiet[3]); // level: the price did not move
  // read ten minutes after the last trade (a pasted token 34 minutes old): held to then, never drawn into the future
  assert.equal(hold(doc({ candles: [{ series: 'm1', to: c0 + 34 * 60, rows: quietRows }] }))[1], 181.3);
  // a record read right at minute 62 is whole only to minute 59 (its newest minutes may not have been listed yet)
  assert.equal(hold(doc({ candles: [{ series: 'm1', to: c0 + 59 * 60, rows: quietRows }] }))[1], 314.7);
  // a record that does not say when it was read claims nothing about the quiet minutes
  assert.equal(hold(doc({ candles: [{ series: 'm1', rows: quietRows }] })), null);
  // trades up to the last minute, or money taken out inside the hour: no held stretch
  assert.equal(hold(doc({ candles: [{ series: 'm1', to: c0 + 62 * 60, rows: [[c0, 1, 1], [c0 + 1800, 1, 2], [c0 + 3540, 2, 2]] }] })), null);
  assert.equal(hold({ ...pulled, candles: [{ series: 'm1', to: c0 + 62 * 60, rows }] }), null);
  // a pool that opened far from its price: 1x is the price after the first minute, so the peak stays a usable number
  const far = doc({ candles: [{ series: 'm1', rows: [[c0, 0.001, 1], [c0 + 60, 1, 1.5], [c0 + 120, 1.5, 1.2]] }] });
  assert.ok(text(CARD.card(far)).includes('First-hour peak 1.5x 1x is the price after minute one'));
  // a first hour whose record starts late says where 1x is
  const lateStart = doc({ candles: [{ series: 'm1', rows: [[c0 + 600, 1, 1], [c0 + 660, 1, 2], [c0 + 720, 2, 1.5]] }] });
  assert.ok(text(CARD.card(lateStart)).includes('First-hour peak 2.0x from minute 10, the first on record'));
  // a first minute that fell is measured from where it opened, never from the fallen price
  const fell = doc({ candles: [{ series: 'm1', rows: [[c0, 100, 1], [c0 + 60, 1, 2], [c0 + 120, 2, 1.5]] }] });
  assert.ok(text(CARD.card(fell)).includes('First-hour peak 1.0x'));
  // a token picture is only taken from the market-data provider's hosts or the site's own copy
  assert.ok(CARD.card(doc({ image: 'https://assets.geckoterminal.com/abc/tok.png' })).includes('<img class="ti" src="https://assets.geckoterminal.com/abc/tok.png"'));
  assert.ok(!CARD.card(doc({ image: 'https://evil.example/x.png' })).includes('<img class="ti"'));
  assert.ok(!CARD.card(doc({ image: 'javascript:alert(1)' })).includes('<img class="ti"'));
  // the only other picture on a card is the site's own backdrop
  for (const bad of ['https://evil.example/x.png', 'javascript:alert(1)']) assert.deepEqual([...CARD.card(doc({ image: bad })).matchAll(/<img [^>]*src="([^"]+)"/g)].map((m) => m[1].replace(/[1-4]/, 'N')), ['assets/img/art-warn-N.webp']);
});

test('the picture behind a card comes with the site: where the launch stands picks the four, its address picks the one', () => {
  const art = (d) => /<img class="fb-art" src="([^"]+)" alt="" loading="lazy" decoding="async">/.exec(CARD.card(d))[1];
  const standing = [{ horizon: 'h6', class: 'standing', money_ratio: 1.2 }];
  const by = {
    dead: doc({ outcomes: [{ horizon: 'h1', class: 'emptied', cause: 'pulled', money_ratio: 0, pulls: { first_remove_min: 12 } }] }),
    warn: doc(),
    alive: doc({ status: 'passed', flagged_min: null, outcomes: standing }),
    ok: doc({ status: 'passed', flagged_min: null }),
    unk: doc({ status: 'unknown', flagged_min: null }),
  };
  for (const [tone, d] of Object.entries(by)) assert.match(art(d), new RegExp(`^assets/img/art-${tone}-[1-4][.]webp$`), tone);
  // a card at the top of a page asks for its picture at once; every other card waits until it is scrolled to
  assert.match(CARD.card(doc(), { eager: true }), /<img class="fb-art" src="[^"]+" alt="" decoding="async">/);
  // the same launch, the same picture; and across many addresses all four turn up, nothing else
  assert.equal(art(by.warn), art(doc()));
  const seen = new Set(Array.from({ length: 200 }, (_, i) => art(doc({ pool: `Pool${i}x${i * 7919}` }))));
  assert.deepEqual([...seen].sort(), [1, 2, 3, 4].map((n) => `assets/img/art-warn-${n}.webp`));
  // a hostile name or address never reaches the picture's address
  assert.match(art(doc({ pool: '"><u>x', name: '"><u>x' })), /^assets[/]img[/]art-warn-[1-4][.]webp$/);
  // every picture a card can ask for is in the site's files
  for (const tone of Object.keys(by)) for (let n = 1; n <= 4; n++) assert.ok(existsSync(new URL(`../site/assets/img/art-${tone}-${n}.webp`, import.meta.url)), `art-${tone}-${n}.webp`);
});

test('each figure says so when it could not be read', () => {
  const tiles = (over) => text(CARD.tiles(doc(over)));
  assert.ok(tiles({ looks: [look({ money: null })] }).includes('In the pool ? not read'));
  assert.ok(tiles({ looks: [look({ checks: { liquidity_pullable: check('unread') } })] }).includes('Who can take the money out ? couldn\'t be read'));
  // money already taken out at the look: how much, never "gone" (the maker taking any of it out raises this)
  assert.ok(tiles({ looks: [look({ checks: { liquidity_pullable: check('fail', { reason: 'liquidity-pulled' }) } })] }).includes('Taken out by this look Some of the pool\'s money'));
  assert.ok(tiles({ looks: [look({ checks: { liquidity_pullable: check('fail', { value: 13851, reason: 'liquidity-pulled' }) } })] }).includes('Taken out by this look $14k of the pool\'s money'));
  // "None" only where no wallet holds any of it; a pass on liquidity locked for good still leaves under half
  assert.ok(tiles({ looks: [look({ checks: { liquidity_pullable: check('pass', { note: 'More than half of the pool\'s liquidity is locked for good, so nobody can take out half of it.' }) } })] }).includes('One wallet can take out Under half the rest is locked for good'));
  assert.ok(tiles({ looks: [look({ checks: { liquidity_pullable: check('pass', { note: 'No liquidity tokens exist and the money is still in the pool.' }) } })] }).includes('One wallet can take out None no liquidity tokens exist'));
  assert.ok(tiles({ looks: [look({ checks: { liquidity_pullable: check('pass') } })] }).includes('One wallet can take out Under half of the money'));
  assert.ok(tiles({ looks: [look({ checks: { liquidity_pullable: check('fail', { value: 0.62, reason: 'liquidity-pullable' }) } })] }).includes('One wallet can take out 62% of the money'));
  assert.ok(tiles({ maker: null, born: { route: 'curve' }, looks: [look({ checks: { liquidity_pullable: check('pass', { note: 'A program made the pool and every liquidity token is burned.' }) } })] }).includes('One wallet can take out None the launchpad made the pool Made by Launchpad after its sale ended First-minute buyers, sale and pool 119'));
  assert.ok(tiles({ looks: [look({ checks: { liquidity_pullable: check('pass', { note: 'A program made the pool and every liquidity token is burned.' }) } })] }).includes('None a program made the pool'));
  assert.ok(tiles({ maker: { w: 'MakerWalletAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', pools_before: 0, pulls_before: 0 } }).includes('Maker New first pool on record'));
  // two counts, never one as a part of the other: the wallet may have taken money out of pools it did not make
  assert.ok(tiles({ maker: { w: 'MakerWalletAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', pools_before: 3, pulls_before: 0 } }).includes('Maker\'s earlier pools 3 took money out of none'));
  assert.ok(tiles({ maker: { w: 'MakerWalletAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', pools_before: 3, pulls_before: 5 } }).includes('Maker\'s earlier pools 3 took money out of 5'));
  assert.ok(tiles({ maker: { w: 'MakerWalletAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', pools_before: 3, pulls_before: null } }).includes('Maker\'s earlier pools 3 on record'));
  assert.ok(!CARD.answers(doc({ maker: { w: 'MakerWalletAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', pools_before: 3, pulls_before: 5 } })).includes('class="marks"'));
  assert.ok(text(CARD.answers(doc())).includes('A wallet with 22 pools before this one. It\'s on record taking money out of 20 pools.'));
  assert.ok(tiles({ maker: null, born: null }).includes('Maker ? couldn\'t be read'));
  assert.ok(tiles({ looks: [look({ early_buyers: null })] }).includes('First-minute buyers ? couldn\'t be read Repeat first buyers – not read'));
  assert.ok(tiles({ looks: [look({ early_buyers: 0 })] }).includes('First-minute buyers 0 nobody'));
  // the share the first buyers held is only said when that check was read
  assert.ok(tiles({ looks: [look({ checks: { liquidity_pullable: check('unread'), early_buyers: check('unread') } })] }).includes('First-minute buyers 119 wallets Repeat'));
  // a record too short to say who is a repeat buyer says so, and gives no count
  assert.ok(tiles({ buyers: { checked: 100, seen_before: 3, seen_5: 2, bought_share: 0.1, pools_in_record: 12 } }).includes('Repeat first buyers – record too short to say'));
  // a late read speaks of now
  assert.ok(tiles({ buyers: null }).includes('Repeat first buyers – not read'));
  // every buyer was checked: they are not called "the biggest"
  assert.ok(tiles({ looks: [look({ early_buyers: 20 })], buyers: { checked: 20, seen_before: 18, seen_5: 16, bought_share: 0.9, pools_in_record: 900 } }).includes('Repeat first buyers 16 of 20 first into 5 or more earlier launches'));
  // a figure that failed its check is red whatever happened afterwards
  assert.ok(CARD.tiles(doc({ looks: [look({ held: 0.997, checks: { liquidity_pullable: check('pass'), early_buyers: check('fail', { value: 0.997 }) } })] })).includes('<div class="ft bad"><dt>First-minute buyers</dt>'));
  assert.ok(tiles({ late: true, looks: [look({ stage: 'late' })] }).includes('In the pool at this read $15k'));
  assert.ok(tiles({ late: true, looks: [look({ stage: 'late' })] }).includes('119 wallets, hold 2% of the tokens'));
});

test('what could not be read is said, and nothing is made of a record that is too short', () => {
  // the record held too few earlier launches for "seen before" to mean anything
  const young = text(CARD.answers(doc({ buyers: { checked: 100, seen_before: 3, seen_5: 0, bought_share: 0.1, pools_in_record: 12 } })));
  assert.ok(young.includes('Who bought first 119 wallets in the first minute. They held 2% of all the tokens.'));
  assert.ok(!young.includes('earlier launches'));
  // no repeat-buyer facts at all, a first minute that could not be read, and nobody in it
  assert.ok(!text(CARD.answers(doc({ buyers: null }))).includes('earlier launches'));
  assert.ok(text(CARD.answers(doc({ looks: [look({ early_buyers: null })] }))).includes("Who bought first The first minute couldn't be read"));
  assert.ok(text(CARD.answers(doc({ looks: [look({ early_buyers: 0 })] }))).includes('Nobody bought in the first minute'));
  // none of the biggest were regulars; and when every buyer was checked, they are not called "the biggest"
  assert.ok(text(CARD.answers(doc({ buyers: { checked: 100, seen_before: 0, seen_5: 0, bought_share: 0, pools_in_record: 900 } }))).includes('None of the 100 biggest had been first into five or more earlier launches on record.'));
  const few = text(CARD.answers(doc({ looks: [look({ early_buyers: 20 })], buyers: { checked: 20, seen_before: 18, seen_5: 16, bought_share: 0.9, pools_in_record: 900 } })));
  assert.ok(few.includes('20 wallets in the first minute. 16 of the 20 had been first into five or more earlier launches on record.'));
  // the share the first buyers hold is only said when that check was read
  assert.ok(!text(CARD.answers(doc({ looks: [look({ checks: { liquidity_pullable: check('unread'), early_buyers: check('unread') } })] }))).includes('They held'));
  // who can take the money out, in each state
  const lp = (c) => text(CARD.answers(doc({ looks: [look({ checks: { liquidity_pullable: c } })] }))).split('Who made it')[0];
  assert.ok(lp(check('unread')).includes("Couldn't be read"));
  assert.ok(lp(null).includes("Couldn't be read"));
  assert.ok(lp(check('fail', { value: 0.62, reason: 'liquidity-pullable' })).includes('One wallet, 62% of it'));
  assert.ok(lp(check('fail', { reason: 'liquidity-pulled' })).includes('It had already been taken out'));
  // "the launchpad" is only said when the launch is known to have come off one
  assert.ok(lp(check('pass', { note: 'A program made the pool and every liquidity token is burned.' })).includes('No one wallet. A program made the pool.'));
  assert.ok(text(CARD.answers(doc({ maker: null, born: { route: 'curve' }, looks: [look({ checks: { liquidity_pullable: check('pass', { note: 'A program made the pool and every liquidity token is burned.' }) } })] }))).includes('No one wallet. The launchpad made the pool.'));
  assert.ok(lp(check('pass', { note: 'No liquidity tokens exist and the money is still in the pool.' })).includes('No one wallet, and the money was still there'));
  assert.ok(lp(check('pass')).includes('No one wallet could take half of it'));
  assert.ok(lp(check('pass', { note: 'More than half of the pool\'s liquidity is locked for good, so nobody can take out half of it.' })).includes('More than half is locked in for good'));
  // who made it, in each state
  const made = (over) => text(CARD.answers(doc(over))).split('Who made it')[1].split('Who bought first')[0];
  assert.ok(made({ maker: { w: 'MakerWalletAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', pools_before: 0, pulls_before: 0 } }).includes('A wallet, Make…AAAA . Its first pool on record.'));
  assert.ok(made({ maker: { w: 'MakerWalletAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', pools_before: 3, pulls_before: 0 } }).includes('A wallet with 3 pools before this one.'));
  assert.ok(made({ maker: null, born: { route: 'curve' } }).includes('A launchpad, after its sale ended'));
  assert.ok(made({ maker: null, born: null }).includes("Couldn't be read"));
  // a wallet with more earlier pools than there is room to mark says how many more
  assert.ok(CARD.answers(doc({ maker: { w: 'MakerWalletAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', pools_before: 55, pulls_before: 50 } })).includes('<em>+15</em>'));
});

test('the first hour stops where the money was taken out, and what happened is one line', () => {
  const rows = [[c0, 1, 2], [c0 + 180, 2, 2.5], [c0 + 300, 2.5, 3], [c0 + 720, 3, 0.1], [c0 + 3540, 0.1, 0.004]];
  const pulled = doc({ candles: [{ series: 'm1', rows }], outcomes: [{ horizon: 'h1', class: 'emptied', cause: 'pulled', money_ratio: 0, pulls: { first_remove_min: 12 } }] });
  const hour = CARD.hour(pulled);
  assert.equal(/<polyline class="ln" points="([^"]+)"/.exec(hour)[1].split(' ').length, 3); // minutes 0, 3 and 5: nothing from the emptied pool
  assert.ok(hour.includes('class="end"') && hour.includes('flagged, minute 3'));
  assert.ok(hour.includes('aria-label="Price over the first hour, flagged at minute 3, money taken out at minute 12"'));
  assert.ok(!/\d\.\d+x|\$/.test(text(hour))); // heights only: no price and no multiple is printed
  assert.equal(text(CARD.stamp(pulled)), 'Money taken out at minute 12');
  // too few minutes on record: no chart, and no broken one
  assert.equal(CARD.hour(doc({ candles: [{ series: 'm1', rows: rows.slice(0, 2) }] })), '');
  assert.equal(CARD.hour(doc()), '');
  const stamp = (o) => text(CARD.stamp(doc({ outcomes: [o] })));
  assert.equal(stamp({ horizon: 'h6', class: 'emptied', cause: 'sold-out', money_ratio: 0.09 }), 'Sold down to 9% of its money within six hours');
  assert.equal(stamp({ horizon: 'h6', class: 'emptied', cause: 'sold-out', money_ratio: 0 }), 'Sold down to nothing within six hours');
  // emptied, and the record cannot tell how: it is not called sold down
  assert.equal(stamp({ horizon: 'h6', class: 'emptied', cause: 'unread', money_ratio: 0 }), 'The pool was emptied within six hours');
  assert.equal(stamp({ horizon: 'h6', class: 'emptied', cause: null, money_ratio: 0.03 }), 'The pool was emptied within six hours');
  // a reading at a time the card has no words for says what happened and leaves the time out
  assert.equal(stamp({ horizon: 'h99', class: 'standing', cause: null, money_ratio: 1 }), 'Still trading');
  // a file with no looks at all still draws
  assert.ok(text(CARD.card({ name: 'BARE', dex: 'pumpswap', created_at: CREATED })).includes("Who can take the money out ? couldn't be read"));
  assert.equal(stamp({ horizon: 'h1', class: 'emptied', cause: 'pulled', money_ratio: 0 }), 'Money taken out within an hour');
  assert.equal(stamp({ horizon: 'h1', class: 'dumped', cause: null, money_ratio: 0.9 }), 'Price down 80% or more within an hour');
  assert.equal(stamp({ horizon: 'h6', class: 'standing', cause: null, money_ratio: 1.2 }), 'Still trading after six hours');
  assert.equal(stamp({ horizon: 'h24', class: 'quiet', cause: null, money_ratio: 0.8 }), 'Trading had stopped after a day');
  // a reading that was missed is no reading: the one before it stands
  assert.equal(text(CARD.stamp(doc({ outcomes: [{ horizon: 'h1', class: 'standing', money_ratio: 1 }, { horizon: 'h6', class: 'missed', money_ratio: null }] }))), 'Still trading after an hour');
});

test('a token\'s name is text on the card, never markup, and a late read speaks in the present', () => {
  const hostile = CARD.card(doc({ name: '<img src=x onerror=alert(1)>', maker: { w: '"><script>x</script>AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', pools_before: 1, pulls_before: 0 } }), { href: 'launch.html?p="><u>', why: '<u>why</u>' });
  assert.ok(!hostile.includes('<img src=x') && !hostile.includes('<script>') && !hostile.includes('<u>'));
  assert.ok(hostile.includes('&lt;img src=x onerror=alert(1)&gt;'));
  // a late read has only its own look, made now: the first buyers "hold", and nothing is flagged on the chart
  const late = doc({ late: true, flagged_min: null, looks: [look({ stage: 'late', at: '2026-12-10T10:00:00Z', min: 10080 })], candles: [{ series: 'm1', rows: [[c0, 1, 2], [c0 + 60, 2, 3], [c0 + 120, 3, 4]] }] });
  assert.ok(text(CARD.answers(late)).includes('They hold 2% of all the tokens now.'));
  assert.ok(!CARD.hour(late).includes('flagged'));
  assert.equal(CARD.stamp(late), '');
});
