// A launch's file as a card: what it says, from what a launch file holds. Made-up data throughout.
import { test } from 'node:test';
import assert from 'node:assert/strict';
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

test('a file says who can take the money out, who made the pool, who bought first, and how launches like it ended', () => {
  const html = CARD.card(doc(), { href: 'launch.html?p=PoolA' }), t = text(html);
  assert.ok(t.includes('PumpSwap, opened Dec 3, 10:00 UTC with $15k in the pool'));
  assert.ok(t.includes('Who can take the money out One wallet, all of it'));
  // the maker's record: a mark for each earlier pool, red where the money was taken out
  assert.ok(t.includes('Who made it A wallet with 22 pools before this one. It took the money out of 20.'));
  assert.equal(html.split('<i class="x">').length - 1, 20);
  assert.equal(/<span class="marks"[^>]*>(.*?)<\/span>/.exec(html)[1].split('<i').length - 1, 22);
  // the first buyers: how many, how many of the biggest are regulars, and what they held
  assert.ok(t.includes('Who bought first 119 wallets in the first minute. 14 of the 100 biggest had been first into five or more earlier launches on record. They held 2% of all the tokens.'));
  assert.ok(html.includes('<i class="r5" style="width:14.0%"></i><i class="r1" style="width:54.0%"></i>'));
  // each figure about launches read the same way carries the count it was taken over
  assert.ok(t.includes('Launches read the same way 98% of the 429 graded at six hours had lost their money. Half of 728 had stopped trading within 19 minutes of the first look.'));
  assert.ok(!t.includes('770'));
  // with nothing graded at six hours yet there is nothing to say; with no stopping time, only the six-hour figure
  assert.ok(!text(CARD.answers(doc({ like: { n: 12, hour_n: 12, stop: [1, 2, 3], six_gone: null, six_n: 0 } }))).includes('read the same way'));
  assert.ok(text(CARD.answers(doc({ like: { n: 300, hour_n: 290, stop: [38, null, null], six_gone: 0.7, six_n: 165 } }))).endsWith('70% of the 165 graded at six hours had lost their money.'));
  assert.ok(t.includes('Too new to tell'));
  assert.ok(html.includes('<a href="launch.html?p=PoolA">Open its file</a>'));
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
  assert.ok(text(CARD.card({ name: 'BARE', dex: 'pumpswap', created_at: CREATED })).includes("Who can take the money out Couldn't be read"));
  assert.equal(stamp({ horizon: 'h1', class: 'emptied', cause: 'pulled', money_ratio: 0 }), 'Money taken out within an hour');
  assert.equal(stamp({ horizon: 'h1', class: 'dumped', cause: null, money_ratio: 0.9 }), 'Price down 80% or more within an hour');
  assert.equal(stamp({ horizon: 'h6', class: 'standing', cause: null, money_ratio: 1.2 }), 'Still trading after six hours');
  assert.equal(stamp({ horizon: 'h24', class: 'quiet', cause: null, money_ratio: 0.8 }), 'Trading had stopped after a day');
  // a reading that was missed is no reading: the one before it stands
  assert.equal(text(CARD.stamp(doc({ outcomes: [{ horizon: 'h1', class: 'standing', money_ratio: 1 }, { horizon: 'h6', class: 'missed', money_ratio: null }] }))), 'Still trading after an hour');
});

test('a token\'s name is text on the card, never markup, and a late read speaks in the present', () => {
  const hostile = CARD.card(doc({ name: '<img src=x onerror=alert(1)>', maker: { w: '"><script>x</script>AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', pools_before: 1, pulls_before: 0 } }), { href: 'launch.html?p="><b>' });
  assert.ok(!hostile.includes('<img src=x') && !hostile.includes('<script>') && !hostile.includes('"><b>'));
  assert.ok(hostile.includes('&lt;img src=x onerror=alert(1)&gt;'));
  // a late read has only its own look, made now: the first buyers "hold", and nothing is flagged on the chart
  const late = doc({ late: true, flagged_min: null, looks: [look({ stage: 'late', at: '2026-12-10T10:00:00Z', min: 10080 })], candles: [{ series: 'm1', rows: [[c0, 1, 2], [c0 + 60, 2, 3], [c0 + 120, 3, 4]] }] });
  assert.ok(text(CARD.answers(late)).includes('They hold 2% of all the tokens now.'));
  assert.ok(!CARD.hour(late).includes('flagged'));
  assert.equal(CARD.stamp(late), '');
});
