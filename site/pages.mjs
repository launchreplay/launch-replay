// The pages, as plain template strings. Everything shown comes in as data from build.mjs.
import { safeTokenImage } from '../src/view.mjs';
// A launch's file as a card. The same script draws it in the browser, on a launch's own page.
import './assets/card.js';
const CARD = globalThis.LR_CARD;

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const usd = (v) => (v === null || v === undefined ? 'not read' : v >= 1e6 ? `$${(v / 1e6).toFixed(1)}m` : v >= 10_000 ? `$${Math.round(v / 1000)}k` : v >= 1000 ? `$${(v / 1000).toFixed(1)}k` : `$${Math.round(v)}`);
const pct = (v, d = 0) => (v === null || v === undefined ? '' : `${(v * 100).toFixed(d)}%`);
const n = (v) => Number(v ?? 0).toLocaleString('en-US');
const mins = (m) => { const k = Math.max(1, Math.round(m)); return `${k} minute${k === 1 ? '' : 's'}`; };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const when = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')} UTC`; };
const VENUES = { pumpswap: 'PumpSwap', 'meteora-damm-v2': 'Meteora DAMM v2', meteora: 'Meteora', raydium: 'Raydium', 'raydium-clmm': 'Raydium CLMM', orca: 'Orca' };
const venue = (d) => VENUES[d] ?? d ?? 'unknown venue';
const tidy = (s) => String(s ?? '').replace(/(\d)\.0%/g, '$1%')
  .replace(/One wallet holds (\S+) of the pool's liquidity and can take it out/, 'One wallet can take $1 of the money out of the pool')
  .replace(/\$([\d,]+) of liquidity was taken out/, '$$$1 was taken out of the pool')
  .replace(/The pool's liquidity has been taken out/, 'The money has been taken out of the pool')
  .replace(/left the bonding curve with/, 'came out of the launchpad sale holding')
  .replace(/A program made the pool and every liquidity token is burned\./, 'The launchpad made the pool, and no one can withdraw its money.')
  .replace(/No liquidity tokens exist and the money is still in the pool\./, 'No one can withdraw the pool\'s money, and it\'s still there.')
  .replace(/More than half of the pool's liquidity is locked for good, so nobody can take out half of it\./, 'More than half of the money is locked in for good.')
  .replace(/No bonding-curve stage\./, 'It wasn\'t sold on a launchpad first.');
const CG = '<a href="https://www.coingecko.com/en/api" rel="noopener">Powered by CoinGecko API</a>';

export const CHECK_NAMES = {
  liquidity_pullable: 'who can take the money out', curve_holders: 'who held what after the launchpad sale', linked_buyers: 'whether the first buyers are one group',
  copy: 'whether it copies an earlier name', early_buyers: 'what the early buyers hold', creator_bought: 'whether the creator bought', copy_paste_buyers: 'same-size buys',
  mint_freeze: 'whether more can be minted', real_money: 'the money in the pool',
};
const HORIZON_WORDS = { h1: 'an hour later', h6: 'six hours later', h24: 'a day later', d3: 'three days later', d7: 'a week later' };
const HORIZON_SHORT = { h1: 'after 1 hour', h6: 'after 6 hours', h24: 'after 1 day', d3: 'after 3 days', d7: 'after 7 days' };

export function outcomeWords(o) {
  if (!o) return { cls: 'wait', text: 'Too new to tell', small: 'checked again after 1 hour' };
  const [h, c, cause, ratio] = o;
  const at = HORIZON_SHORT[h] ?? h;
  const kept = ratio === null || ratio === undefined ? null : ratio > 1.05 ? `${ratio >= 10 ? Math.round(ratio) : ratio.toFixed(1)}x the money it started with` : `${pct(Math.min(ratio, 1))} of its money left`;
  if (c === 'emptied') return { cls: 'dead', text: cause === 'pulled' ? 'Money pulled out' : cause === 'sold-out' ? 'Sold down to nothing' : 'Pool emptied', small: at };
  if (c === 'pulled') return { cls: 'dead', text: 'Half the money pulled out', small: at };
  if (c === 'dumped') return { cls: 'dead', text: 'Price down 80% or more', small: at };
  if (c === 'delisted') return { cls: 'quiet', text: 'Dropped from CoinGecko', small: at };
  if (c === 'quiet') return { cls: 'quiet', text: kept ?? 'Gone quiet', small: `${at} · under five trades in the last hour` };
  if (c === 'standing') return { cls: 'alive', text: kept ?? 'Still trading', small: `${at} · still trading` };
  if (c === 'unknown') return { cls: 'wait', text: 'Couldn\'t grade', small: at };
  return { cls: 'wait', text: 'Not graded', small: at };
}

// The lines behind every page. They are decoration and the same on each page: three strips in the three colours the
// charts use. A strip holds two turns of one wave and slides by one turn, so the loop has no seam. They stand still
// when the reader has asked for less motion.
const wave = (mid, amp, shift) => {
  let d = `M${shift - 1200},${mid}`, up = -1;
  for (let x = shift - 1200; x < 3000; x += 600, up = -up) d += `C${x + 255},${Math.round(mid + up * amp * 1.333)} ${x + 345},${Math.round(mid + up * amp * 1.333)} ${x + 600},${mid}`;
  return d;
};
const strip = (cls, strands) => `<svg class="fl ${cls}" viewBox="0 0 2400 600" preserveAspectRatio="none" focusable="false"><filter id="fl-${cls}" filterUnits="userSpaceOnUse" x="-200" y="0" width="2800" height="600"><feGaussianBlur stdDeviation="26"></feGaussianBlur></filter><path d="${wave(...strands[0])}" stroke-width="70" opacity="0.4" filter="url(#fl-${cls})"></path>${strands.map(([mid, amp, shift, w, o]) => `<path d="${wave(mid, amp, shift)}" stroke-width="${w}" opacity="${o}" vector-effect="non-scaling-stroke"></path>`).join('')}</svg>`;
const FLOW = `<div class="flow" aria-hidden="true">${strip('a', [[300, 120, 0, 2.5, 0.9], [268, 150, 110, 1.5, 0.55], [336, 95, -160, 1.5, 0.45], [300, 170, 260, 1, 0.35]])}${strip('b', [[300, 135, 200, 2.5, 0.9], [330, 105, 40, 1.5, 0.55], [272, 160, -120, 1.5, 0.45], [305, 85, 300, 1, 0.35]])}${strip('c', [[300, 110, -220, 2.5, 0.9], [276, 140, 60, 1.5, 0.55], [330, 165, 180, 1.5, 0.45], [296, 80, -40, 1, 0.35]])}</div>`;

export function layout({ page, title, body, ctx, single = null }) {
  const nav = (id, href, label) => `<a href="${href}"${page === id ? ' aria-current="page"' : ''}>${label}</a>`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1${single ? '' : ', viewport-fit=cover'}">
<title>${esc(title)}</title>
<meta name="description" content="Launch Replay checks new Solana tokens two minutes into trading, then checks again to see what happened.">
<link rel="icon" type="image/png" href="assets/img/favicon.png">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:opsz,wght@12..96,500..700&family=Inter:wght@400;500;600;700&display=swap">
${single ? `<style>${single.css}</style>` : '<link rel="stylesheet" href="assets/style.css">\n<link rel="stylesheet" href="assets/site.css">'}
<script>try { const t = localStorage.getItem('lr-theme'); if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t; } catch {}</script>
</head>
<body${single ? ' data-single="1"' : ctx.api ? ` data-api="${esc(ctx.api)}"` : ''}>
${FLOW}
<div class="page">
  <header class="mast">
    <a class="brand" href="index.html"><span class="mk" aria-hidden="true" style="-webkit-mask-image: url(assets/img/mark.png); mask-image: url(assets/img/mark.png)"></span>Launch Replay</a>
    <nav class="nav" aria-label="Pages">${nav('launches', 'launches.html', 'Launches')}${nav('report', 'report-card.html', 'Report card')}${nav('agents', 'agents.html', 'For agents')}</nav>
    <form class="search" id="search"><input id="searchinput" type="text" aria-label="Find a token" autocomplete="off" spellcheck="false" placeholder="Paste a token address"></form>
    <button class="themebtn" type="button" id="themebtn" aria-label="Switch between light and dark" title="Light or dark">◐</button>
  </header>
  <p class="searchnote" id="searchnote" role="status" hidden></p>
${body}
  <footer class="foot">
    <p>Updated ${when(ctx.exported_at)} · checks ${esc(ctx.current)} · market data: ${CG} · balances from Solana.</p>
    <p>Not financial advice. Built for the Long Tail hackathon (CoinGecko API × Superteam).</p>
  </footer>
</div>
${single ? `<script>${single.js}</script>` : '<script src="assets/card.js" defer></script>\n<script src="assets/app.js" defer></script>'}
</body>
</html>
`;
}

// ---------- small pieces
// The three calls, in everyday words. On the board (r.g is set) the cell also says why a launch that failed
// nothing is not listed as through.
export const CALLS = { passed: 'No red flags', unknown: 'Couldn\'t check everything', flagged: 'Flagged' };
const callCell = (r) => {
  const said = r.s === 'passed' ? `<span class="pill solid">${CALLS.passed}</span>`
    : `<span class="pill fence">${CALLS.unknown}</span><span class="why">${r.u?.length ? `${r.u.length} of 9 checks missing` : 'A check missing'}</span>`;
  if (r.s === 'flagged') return `<span class="pill flag">${CALLS.flagged}${r.fm !== null && r.fm !== undefined ? ` at minute ${Math.max(1, Math.round(r.fm))}` : ''}</span><span class="why">${esc(tidy(r.w ?? 'Failed a check'))}</span>`;
  // Nothing failed a check, but the pool did not keep its money to the second look. The share is rounded down,
  // so a launch just under the line is never shown as on it.
  if (r.g === 'gone') return `<span class="pill plain">Lost its money</span><span class="why">${r.k < 0.01 ? 'Under 1%' : `${Math.floor(r.k * 100)}%`} left at the second look. No check failed.</span>`;
  if (r.g === 'wait') return `${said}<span class="why wait">Second look still to come.</span>`;
  if (r.g === 'unjudged') return `${said}<span class="why wait">${r.t ? 'The money couldn\'t be compared.' : 'Second look missed.'}</span>`;
  return said;
};
const ebCell = (r, limit) => `<span class="ebw"><small class="lbl">First buyers hold</small>${r.h === null || r.h === undefined
  ? '<span class="eb none">not read</span>'
  : `<span class="eb"><span class="track"><span class="fill" style="width:${Math.min(100, (r.h / (limit * 2)) * 100).toFixed(1)}%"></span><span class="limit"></span></span><span class="pc">${pct(r.h, r.h < 0.1 ? 1 : 0)}</span></span>`}</span>`;
// A launch the watch saw emptied before its first grade says so, in place of "too new to tell".
const outCell = (r) => { const o = !r.o && r.wg ? { cls: 'dead', text: r.wh ? 'Half the money taken out' : 'Money taken out', small: `by minute ${r.wg} · seen on Solana` } : outcomeWords(r.o); return `<span class="out ${o.cls}">${o.text}<small>${esc(o.small)}</small></span>`; };
// Which token pictures may be shown is decided in one place, for the build and for a late read alike.
export { safeTokenImage };
// The round badge for a token: its first letter, with its picture over it when there is one.
export const avatar = (name, img) => `<span class="av">${esc(CARD.initial(name))}${img ? `<img class="ti" src="${esc(img)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer">` : ''}</span>`;
// The first hour's price as a small line. The row carries heights and one ratio, never a price.
const timesX = (k) => (k < 0.01 ? 'under 0.01x' : `${k.toFixed(k >= 10 ? 0 : k >= 1 ? 1 : 2)}x`);
const sparkCell = (q) => {
  if (!q?.v || q.v.length < 3) return '<span class="spark none"></span>';
  const W = 120, H = 36, last = q.v.length - 1;
  const pts = q.v.map((y, i) => `${(1 + (i / last) * (W - 2)).toFixed(1)},${(H - 2 - (Math.min(100, Math.max(0, y)) / 100) * (H - 5)).toFixed(1)}`).join(' ');
  return `<span class="spark ${q.e >= 1 ? 'up' : 'down'}"><small class="lbl"><span class="lt">First hour</span><b>${timesX(q.e)}</b></small><svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Price in its first hour, ${timesX(q.e)}"><polygon class="sp-a" points="1,${H} ${pts} ${W - 1},${H}"></polygon><polyline class="sp-l" points="${pts}"></polyline></svg></span>`;
};
// `brief` is the landing page's row: the name, the first hour, what happened and the call. The money and the first
// buyers' share are one click away, on the launch's own page and on the full list.
export const launchRow = (r, limit, hidden = false) => `<${r.np ? 'div class="lrow nolink"' : `a class="lrow" href="launch.html?p=${esc(r.p)}"`} data-s="${esc(r.g ?? r.s)}"${hidden ? ' hidden' : ''}>
  <span class="tok">${avatar(r.n, r.i)}<span><span class="nm"><bdi>${esc(r.n)}</bdi></span><br><span class="meta">${when(r.c)}${r.x > 1 ? ` · 1 of ${r.x} with this name` : ''}${r.np ? ' · its page is no longer kept' : ''}</span></span></span>
  ${sparkCell(r.q)}
  <span class="money"><small class="lbl">In the pool</small>${usd(r.m)}</span>
  ${ebCell(r, limit)}
  ${outCell(r)}
  <span class="call">${callCell(r)}</span>
  ${r.np ? '' : '<span class="chev" aria-hidden="true">›</span>'}
</${r.np ? 'div' : 'a'}>`;

// Every pool CoinGecko listed in the last three hours, one square each, grouped by what became of it. The count is
// the point, so it is the heading. Colour is not the only thing telling the groups apart: a launch with no red
// flags is a round dot, one that couldn't be fully read is an outline, and each group is counted in words.
// The failed check said in a few words, for the checks whose wording has been settled. The commonest one is named
// under "Flagged" only when it is in this list.
const FLAG_WORDS = { 'liquidity-pullable': (cfg) => `one wallet could take out ${Math.round(cfg.screener.lpHeldMaxShare * 100)}% or more of the pool's money` };
export function tailFigure(tail, cfg) {
  if (tail.length < 5) return '';
  const c = (k) => tail.filter((t) => t.k === k).length;
  const passed = c('passed'), unknown = c('unknown'), flagged = c('flagged'), gone = c('gone'), small = c('small');
  const skipped = tail.length - passed - unknown - flagged - gone, other = skipped - small;
  const reasons = new Map();
  for (const t of tail) if (t.k === 'flagged' && t.r) reasons.set(t.r, (reasons.get(t.r) ?? 0) + 1);
  const [topReason, topCount] = [...reasons].sort((a, b) => b[1] - a[1])[0] ?? [null, 0];
  const failed = FLAG_WORDS[topReason] && topCount >= 2 ? `Failed a check. For ${n(topCount)} of them, ${FLAG_WORDS[topReason](cfg)}.` : 'Failed a check.';
  const notChecked = small && other ? `${n(small)} had under ${usd(cfg.floorUsd)} in the pool. ${n(other)} ${other === 1 ? 'wasn\'t' : 'weren\'t'} checked for another reason.`
    : other ? 'Not checked, for a reason other than size.'
      : `Under ${usd(cfg.floorUsd)} in the pool.`;
  const groups = [
    ['ok', passed, CALLS.passed, 'All nine checks clean so far. A launch under an hour old has had one look. Not a buy signal.'],
    ['unk', unknown, CALLS.unknown, 'Nothing failed, but some checks couldn\'t be read.'],
    ['gone', gone, 'Lost its money', 'No check failed, but under half the money was left at the second look.'],
    ['stop', flagged, CALLS.flagged, failed],
    ['skip', skipped, 'Not checked', notChecked],
  ].filter(([cls, k]) => k > 0 || ['ok', 'unk', 'stop'].includes(cls));
  // Smaller squares when there are many pools, so the picture stays about a screen tall on a phone.
  const sq = tail.length <= 600 ? [10, 3] : tail.length <= 1500 ? [7, 2] : [5, 2];
  const sized = tail.map((t) => t.usd).filter((u) => u !== null).sort((a, b) => a - b);
  // At least half the pools had this much or less: the lower of the two middle values when the count is even.
  // This is the money side of the pool alone. CoinGecko's listing figure counts both sides, so the two are said apart.
  const money = sized.length >= 5 ? ` On the money side alone (SOL or a dollar coin), half had about ${usd(sized[Math.ceil(sized.length / 2) - 1])} or less and the biggest had ${usd(sized[sized.length - 1])}.` : '';
  return `<section class="figure" id="tailfig">
      <h3>${n(tail.length)} new pools in the last three hours. ${passed ? `${n(passed)} ${passed === 1 ? 'has' : 'have'} no red flags so far.` : 'None has all nine checks clean so far.'}</h3>
      <p class="fsub">One square for each pool.</p>
      <div class="tailwrap">
        <div class="waffle" role="img" style="--sq:${sq[0]}px;--gap:${sq[1]}px" aria-label="${n(tail.length)} new pools: ${n(passed)} with no red flags, ${n(unknown)} that couldn't be fully checked, ${gone ? `${n(gone)} that lost ${gone === 1 ? 'its' : 'their'} money, ` : ''}${n(flagged)} flagged and ${n(skipped)} not checked.">${groups.map(([cls, k]) => `<i class="${cls}"></i>`.repeat(k)).join('')}</div>
        <ul class="tally">
${groups.map(([cls, k, label, why]) => `          <li><b>${n(k)}</b><i class="${cls}"></i><span>${label}<small>${why}</small></span></li>`).join('\n')}
        </ul>
      </div>
      <p class="fignote">New pools CoinGecko listed at about ${usd(cfg.discovery.reserveUsdMin).replace('.0k', 'k')} or more, counting both sides of the pool.${money} ${CG}.</p>
    </section>`;
}

// `bigCoin`: whether any launch on the site was read by a version of the checks that has the big-coin half of the
// copy check. The text says what was applied to what is shown, never more.
const NUM_WORDS = { 2: 'two', 3: 'three', 4: 'four', 5: 'five', 6: 'six', 7: 'seven', 8: 'eight', 9: 'nine', 10: 'ten' };
export function aboutChecks(cfg, { bigCoin = true } = {}) {
  const s = cfg.screener, p = (v) => `${Math.round(v * 100)}%`;
  return [
    ['Can someone take the money out of the pool?', `Fails if one wallet can take out ${p(s.lpHeldMaxShare)} or more of the pool's money. Also fails if the wallet that made the pool has already taken some out, or if ${p(s.lpHeldMaxShare)} or more is already gone.`, 'Solana: pool account, positions · CoinGecko: money in and out of the pool'],
    ['Did one wallet buy up the launchpad sale?', `Some tokens sell on a launchpad before they trade freely. Fails if one wallet came out of that sale with ${p(s.curveWalletMaxShare)} or more of all the tokens.`, 'CoinGecko: trades during the launchpad sale'],
    ['Are the first buyers one group?', 'Fails if several of the first buyers got their money from the same wallet.', 'Solana: first transaction of each wallet'],
    ['Is it a copy?', `Fails if another token launched under the same name in the day before.${bigCoin ? ` Also fails if it uses the name and ticker of one of the ${cfg.listedNames?.top ?? 250} biggest coins but CoinGecko doesn't list it as that coin.` : ` From checks ${cfg.listedNames?.since ?? 'v0.11'} on, it also fails a token that uses the name and ticker of one of the ${cfg.listedNames?.top ?? 250} biggest coins. No launch on this site was read with that rule yet.`}`, 'CoinGecko: new pools list, biggest coins by market value · Launch Replay\'s own record'],
    ['Do the early buyers hold too much?', `Fails if first-minute buyers still hold more than ${p(s.earlyBuyersMaxShare)} of all the tokens.`, 'CoinGecko: first-minute trades · Solana: balances'],
    ['Did the creator buy their own launch?', 'Fails if the creator bought in the first minute.', 'CoinGecko: token info, first-minute trades'],
    ['Did a batch of wallets buy the same amount?', `Fails if ${NUM_WORDS[s.lotMinWallets] ?? s.lotMinWallets} or more wallets bought the same amount, to three figures, and those buys were ${p(s.lotMinVolumeShare)} or more of the first minute's buying.`, 'CoinGecko: first-minute trades'],
    ['Can more tokens be minted, or wallets frozen?', 'Fails if either is still possible.', 'Solana: token account'],
    ['Is there real money in the pool?', `Fails under ${usd(cfg.floorUsd)} if a wallet made the pool, or ${usd(cfg.graduateFloorUsd ?? 1000).replace('.0k', 'k')} if it came from a launchpad sale.`, 'CoinGecko: pool balances'],
  ];
}

// ---------- page 1: launches
const callKey = () => `<div class="callkey">
        <p><span class="pill solid">${CALLS.passed}</span> All nine checks clean.</p>
        <p><span class="pill fence">${CALLS.unknown}</span> Nothing failed, but some checks couldn't be read.</p>
        <p><span class="pill flag">${CALLS.flagged}</span> Failed a check.</p>
      </div>
      ${CAVEAT}`;
const CAVEAT = '<p class="caveat">Not a buy signal. Most new tokens lose their money, flagged or not.</p>';

// What the whole record shows, as a few counted statements. A statement is only made on 30 launches or more, and
// each one carries its count. Misses are said beside the hits.
// led: the opening has already said the first one (how many had lost their money), so it is not said twice. Then
// the list ends with the ones still trading, and the count of what became of the rest.
function claimsSection(c, ctx, { led = false } = {}) {
  if (!c) return '';
  const inTen = (k, of) => { const t = Math.round((k / of) * 10); return t >= 1 && t <= 9 ? `${t}<small>in 10</small>` : `${pct(k / of)}`; };
  const was = (k) => (k === 1 ? 'was' : 'were');
  const items = [];
  // What the first look's reading of the pool means: launches one wallet could empty against launches off a launchpad
  // sale. Said only when both counts are 30 or more and their likely ranges do not overlap. (Flagged against not
  // flagged is not said here: nearly every unflagged launch is a launchpad one, so that would compare kinds of pool.)
  const f = c.kinds?.pullable, p = c.kinds?.launchpad;
  if (f && p && f.n >= 30 && p.n >= 30 && f.lo > p.hi) items.push([`${pct(f.rate)}`.replace('%', '<small>%</small>'), `of launches one wallet could empty had lost their money by six hours. Of those that came off a launchpad sale, ${pct(p.rate)} had.`,
    `${n(f.k)} of ${n(f.n)} against ${n(p.k)} of ${n(p.n)}. Which of the two a launch is gets read at the first look.`]);
  if (c.six_n >= 30 && !led) items.push([inTen(c.six_gone, c.six_n), 'had lost their money six hours after the pool opened.',
    `${n(c.six_gone)} of the ${n(c.six_n)} launches old enough to grade. ${n(c.six_standing)} ${was(c.six_standing)} still trading.`]);
  if (c.six_gone >= 30) {
    // What is left after the pulls: sold down, or emptied in a way the record cannot tell apart.
    const other = c.six_gone - c.six_taken - c.six_sold;
    items.push([`${Math.round((c.six_taken / c.six_gone) * 100)}<small>%</small>`, led ? 'of the launches that lost their money had it taken out by someone.' : 'of those had the money taken out by someone.',
      `${n(c.six_taken)} of ${n(c.six_gone)}. ${n(c.six_sold)} ${was(c.six_sold)} sold down${other > 0 ? `, and for ${n(other)} the record can't tell which` : ''}.`]);
  }
  if (c.flagged_first >= 30 && c.lead_median !== null) {
    const m = Math.max(1, Math.round(c.lead_median)), flaggedShare = c.launches ? c.flagged_any / c.launches : 0;
    items.push([`${m}<small>minute${m === 1 ? '' : 's'}</small>`, 'is how far ahead the flag came, at the median, when the money was taken out.',
      `A flag came first in ${n(c.flagged_first)} of ${n(c.timed)}. ${n(c.not_flagged_in_time)} ${c.not_flagged_in_time === 1 ? 'wasn\'t' : 'weren\'t'} flagged in time.${c.untimed ? ` In ${n(c.untimed)} more, money had started leaving before the first look, so ${c.untimed === 1 ? 'it isn\'t' : 'they aren\'t'} timed.` : ''}${c.clean_since ? ` Every miss was read by checks ${esc(c.clean_since.before)} or earlier; checks ${esc(c.clean_since.from)}${c.clean_since.to !== c.clean_since.from ? ` to ${esc(c.clean_since.to)}` : ''} flagged all ${n(c.clean_since.n)} of theirs first.` : ''}${c.late_looks ? ` ${n(c.late_looks)} more whose money was taken out ${c.late_looks === 1 ? 'was' : 'were'} first read more than ten minutes in, and ${c.late_looks === 1 ? 'is' : 'are'} left out.` : ''}${flaggedShare >= 0.5 ? ` ${flaggedShare >= 0.9 ? 'Nearly every launch gets' : 'Most launches get'} flagged (${n(c.flagged_any)} of ${n(c.launches)}), so read what a flag says: each launch's page gives the reason.` : ''}`]);
  }
  if (led && c.six_n >= 30) {
    const rest = [c.six_quiet ? `${n(c.six_quiet)} more had gone quiet (under five trades in the last hour) without being emptied` : '', c.six_dumped ? `${n(c.six_dumped)} had fallen 80% or more in price` : ''].filter(Boolean).join(', and ');
    items.push([`${n(c.six_standing)}`, `${was(c.six_standing)} still trading six hours after the pool opened.`, `${n(c.six_standing)} of ${n(c.six_n)}.${rest ? ` ${rest.replace(/^./, (ch) => ch.toUpperCase())}.` : ''}`]);
  }
  if (!items.length) return '';
  return `<section class="claims-sec" id="record">
      <h2>What the record shows</h2>
      <ol class="claims">
${items.map(([fig, say, count]) => `        <li><p class="fig">${fig}</p><p class="say">${say}</p><p class="count">${count}</p></li>`).join('\n')}
      </ol>
      <p class="fignote">Counted from every launch checked since ${when(ctx.record_since)}, dead ones included.${ctx.set_right?.h6 ? ` ${n(ctx.set_right.h6)} six-hour grade${ctx.set_right.h6 === 1 ? ' was' : 's were'} set right from Launch Replay's own Solana reads: the money had left the pool, and CoinGecko's figure for it hadn't moved.` : ''} <a href="report-card.html">See the report card</a></p>
    </section>`;
}

// When the first money left the pools that were pulled, minute by minute over the first hour, and where a first look falls.
function gapSection(g) {
  if (!g || g.in_first_hour < 30 || g.look_median === null || g.start_median === null) return '';
  const per = g.per_minute, max = Math.max(...per, 1), W = 610, H = 200;
  const bars = per.map((v, m) => `<rect class="gbar${m < Math.floor(g.look_median) ? ' before' : ''}" x="${(m * 10 + 1).toFixed(1)}" y="${(H - (v / max) * H).toFixed(1)}" width="8" height="${((v / max) * H).toFixed(1)}"><title>Minute ${m}: ${v} pool${v === 1 ? '' : 's'}</title></rect>`).join('');
  const lookAt = ((g.look_median * 10) / W) * 100, half = Math.max(1, Math.ceil(g.start_median));
  // The heading is a claim, so it is only made when the count carries it: most of the launches that stopped had not fallen first.
  // It is made on the lower of two counts: with the minute the money left in, and without it.
  const low = g.stopped_with_minute ?? null;
  const nowarn = g.stopped_n >= 30 && g.stopped_above !== null && g.stopped_above !== undefined && g.stopped_above >= 0.5 && (!low || low.share === null || low.share >= 0.5);
  return `<section class="gap-sec">
      <div>
        <h2>${nowarn ? 'The price doesn\'t warn you.' : 'When the money starts to leave'}</h2>
        <p class="lede">Who can take the money out of a pool is on Solana from its first minute. In half of the launches where it was taken out, the first of it left within ${half} minute${half === 1 ? '' : 's'}.</p>
        ${nowarn ? `<p class="pull">${n(g.stopped_n)} launches that one wallet could empty stopped trading inside their first hour.${g.stopped_pulled ? ` In at least ${n(g.stopped_pulled)} of them the money was taken out inside that hour.` : ''} In ${pct(g.stopped_above)} of the ${n(g.stopped_n)}, the last price was at or above the price at the first look.</p><p class="fignote">Where the money left after the first look, the last price is the last trade before the minute it left: a price in an emptied pool means nothing. Prices are by the minute, so a fall in the seconds before the money left wouldn't show.${low && low.share !== null ? ` With that minute counted as well, the share is ${pct(low.share)} (${n(low.k)} of ${n(low.n)}).` : ''}</p>` : ''}
      </div>
      <figure class="figure gapfig">
        <h3>When the money started to leave</h3>
        <p class="fsub">Pools per minute, over the first hour</p>
        <div class="gplot">
          <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Launches whose money was taken out, by the minute the first of it left. In half of them that was within ${half} minute${half === 1 ? '' : 's'}. The first look comes at about minute ${g.look_median.toFixed(1)}.">${bars}</svg>
          <span class="glook" style="left:${lookAt.toFixed(2)}%"><b>First look, minute ${g.look_median.toFixed(1)}</b></span>
        </div>
        <div class="gaxis" aria-hidden="true"><span>pool opens</span><span>15 min</span><span>30 min</span><span>45 min</span><span>60 min</span></div>
        <p class="fignote">${n(g.pulled)} launches whose money was taken out; in ${n(g.in_first_hour)} the first of it left inside the first hour. Grey bars: before the first look. Pool data: ${CG}.</p>
      </figure>
    </section>`;
}

// The landing page: what this is, one launch's file, what the record shows, and a few launches to start with.
export function landingPage({ board, picks = [], hero = null, tail, checks, claims = null, gap = null, read = null, ctx }) {
  // The opening line is a count from the record, and it is only made on 30 graded launches or more.
  const tenths = claims && claims.six_n >= 30 ? Math.round((claims.six_gone / claims.six_n) * 10) : null;
  const lead = tenths === null ? null : tenths >= 1 && tenths <= 9 ? `${tenths} in 10` : pct(claims.six_gone / claims.six_n);
  const floors = `Pools that open with ${usd(ctx.cfg.floorUsd)} or more are checked, and so are PumpSwap pools that come from a launchpad sale with ${usd(ctx.cfg.graduateFloorUsd ?? 1000).replace('.0k', 'k')} or more.`;
  return `  <main class="view" id="home">
    <section class="hero${hero ? '' : ' solo'}">
      <div class="hero-art" aria-hidden="true"><img class="art-d" src="assets/img/hero-dark.webp" alt="" loading="lazy" decoding="async"><img class="art-l" src="assets/img/hero-light.webp" alt="" loading="lazy" decoding="async"></div>
      <div>
        <h1><span class="rl"><span>The record on</span></span><span class="rl"><span>new Solana tokens.</span></span></h1>
        ${lead ? `<p class="sub fade" style="--d: 0.3s"><b>${lead} had lost their money</b> six hours after the pool opened. That's ${n(claims.six_gone)} of the ${n(claims.six_n)} launches old enough to grade.</p>` : '<p class="sub fade" style="--d: 0.3s">Pools that open with real money in them are read two minutes in, kept, and checked again.</p>'}
        <p class="ask fade" style="--d: 0.36s">Paste a token to see who made it, what that wallet made before, who bought first, and how it ended.</p>
        <form class="lookup fade" id="lookup" style="--d: 0.42s"><input id="lookupinput" type="text" aria-label="Token or pool address" autocomplete="off" spellcheck="false" placeholder="Paste a token address"><button class="btn" type="submit">Look it up</button></form>
        <p class="lookup-note fade" id="lookup-note" role="status" style="--d: 0.5s">Not a buy signal. Most new tokens lose their money, flagged or not.</p>
        <p class="or fade" style="--d: 0.56s">Or start with <a href="#latest">a launch from the last 24 hours</a>.</p>
      </div>
      ${hero ? `<div class="hero-file fade" style="--d: 0.5s">${CARD.card(hero, { href: `launch.html?p=${hero.pool}`, tag: 'h2', why: 'A clear case, picked as an example', eager: true })}</div>` : ''}
    </section>

    ${claimsSection(claims, ctx, { led: !!lead })}

    <section id="latest">
      <div class="picks-head">
        <h2>Start with one of these</h2>
      </div>
${picks.length ? `      <p class="what">${picks.length === 1 ? 'One launch' : `${NUM_WORDS[picks.length]?.replace(/^./, (c) => c.toUpperCase()) ?? picks.length} launches`} from the last 24 hours. Each card says why it was picked.${picks.length > 1 ? '<span class="swipe"> Swipe sideways for the next.</span>' : ''}</p>` : ''}
      ${picks.length ? `<div class="files" id="picks">
${picks.map((p) => CARD.card(p.doc, { href: `launch.html?p=${p.doc.pool}`, why: p.why })).join('\n')}
      </div>` : '<p class="empty">No launches in the last 24 hours.</p>'}
      <p class="more"><a class="btn quiet" href="launches.html">See all ${n(board.checked)} launches</a></p>
      <p class="what small"><b>${n(board.through)}</b> of <b>${n(board.checked)}</b> launches from the last 24 hours are listed as not flagged: no check failed, and at least half the money was still there at the second look. That isn't a pass.</p>
    </section>

    ${gapSection(gap)}

    <details class="how">
      <summary>The nine checks <span>at minute 2, and again 30 to 60 minutes later</span></summary>
      <div class="inner">
        <ol class="steps">
${checks.map(([q, a, src]) => `          <li><span class="dotk">?</span><span><b class="whatk">${esc(q)}</b><br>${esc(a)}<br><code>${esc(src)}</code></span></li>`).join('\n')}
        </ol>
        <p class="credit">A check that can't be read never counts as clean. ${floors}${read ? ` ${read}` : ''} Market data: ${CG}.</p>
      </div>
    </details>

    ${tailFigure(tail, ctx.cfg)}
  </main>`;
}

// The full list, with its filters.
export function boardPage({ board, rows, shownFlagged, ctx }) {
  const limit = ctx.cfg.screener.earlyBuyersMaxShare;
  const notChecked = board.seen - board.checked;
  const share = (v) => (board.checked ? Math.max(v ? 0.6 : 0, (v / board.checked) * 100).toFixed(2) : '0');
  // The day in one bar: every checked launch is in exactly one of these.
  const groups = [['flagged', CALLS.flagged, 'var(--stop)', board.flagged], ['gone', 'Lost its money', 'var(--s-pool)', board.gone], ['unjudged', 'Second look missed', 'var(--muted)', board.unjudged],
    ['wait', 'Too new', 'var(--neutral-bar)', board.wait], ['through', 'Not flagged', 'var(--s-price)', board.through]].filter((g) => g[3] > 0);
  const skipped = [board.too_small ? `${n(board.too_small)} too small` : '', board.on_curve ? `${n(board.on_curve)} still in a launchpad sale` : '', board.not_checked_other ? `${n(board.not_checked_other)} on a token or exchange that isn't covered` : '', board.no_look ? `${n(board.no_look)} not reached in time` : ''].filter(Boolean).join(', ');
  return `  <main class="view" id="board-page">
    <section id="board">
      <div class="sec-head">
        <h2>Launches</h2>
        <p class="what"><b>${n(board.through)}</b> of <b>${n(board.checked)}</b> launches from the last 24 hours are listed as not flagged.</p>
        <div class="funnel" role="img" aria-label="${groups.map((g) => `${g[1]}: ${g[3]}`).join(', ')}">${groups.map((g) => `<i style="flex: ${share(g[3])}; background: ${g[2]}"></i>`).join('')}</div>
        <div class="funnel-key">${groups.map((g) => `<span><i style="background: ${g[2]}"></i>${g[1]} <b>${n(g[3])}</b></span>`).join('')}</div>
        <p class="fresh"><span class="live">Updated ${when(board.exported_at)}</span>${board.record_since ? `<span>Watching since ${when(board.record_since)}</span>` : ''}</p>
      </div>
      <div class="filters" id="filters">
        <button class="chip" type="button" data-f="through" aria-pressed="true">Not flagged<span>${n(board.through)}</span></button>
        <button class="chip" type="button" data-f="wait" aria-pressed="false">Too new<span>${n(board.wait)}</span></button>
        <button class="chip" type="button" data-f="gone" aria-pressed="false">Lost its money<span>${n(board.gone)}</span></button>${board.unjudged ? `
        <button class="chip" type="button" data-f="unjudged" aria-pressed="false">Second look missed<span>${n(board.unjudged)}</span></button>` : ''}
        <button class="chip" type="button" data-f="flagged" aria-pressed="false">${CALLS.flagged}<span>${n(board.flagged)}</span></button>
      </div>
      <p class="keynote"><b>Not flagged</b> here means no check failed, and at least ${pct(board.keep)} of the money was left at the second look. A launch that failed nothing but kept less is under Lost its money.${board.through ? ` ${n(board.through_passed)} had no red flags. ${n(board.through_unknown)} couldn't be fully checked.` : ''}${board.later?.n >= 30 ? ` It isn't a pass: of the ${n(board.later.n)} on record listed this way and graded at six hours, ${n(board.later.standing)} ${board.later.standing === 1 ? 'was' : 'were'} still trading, ${n(board.later.lost)} had lost their money or 80% of their price, and ${n(board.later.quiet)} had gone quiet.` : ''}</p>
      ${callKey()}
      <div class="board">
        <div id="rows">
${rows.map((r) => launchRow(r, limit, r.g !== 'through')).join('\n')}
        </div>
        <p class="empty" id="empty" role="status"${board.through ? ' hidden' : ''}>Nothing from the last 24 hours is listed as not flagged.</p>
      </div>
      <p class="boardnote" id="boardnote" data-shown="${shownFlagged}" data-flagged="${board.flagged}" hidden>Showing the newest ${n(shownFlagged)} of ${n(board.flagged)}.</p>
      <p class="boardnote">${n(board.seen)} new pools with about $5k or more in them, ${n(board.checked)} checked.${notChecked > 0 && skipped ? ` Not checked: ${skipped}.` : ''} Pool data: ${CG}.</p>
    </section>
  </main>`;
}

// ---------- page 2: one launch (filled in by app.js from that launch's file)
export function launchShell() {
  return `  <main class="view" id="launch">
    <a class="back" href="index.html">← Back to launches</a>
    <p class="lede" id="launch-wait" role="status">Loading this launch…</p>
    <noscript><p class="caveat">A launch's page is drawn by a script, and scripts are off in this browser. The <a href="launches.html">list of launches</a> and the <a href="report-card.html">report card</a> work without one.</p></noscript>
  </main>`;
}

// ---------- page 3: the report card. Its parts first, the page after them.
const CHECK_TITLES = {
  liquidity_pullable: 'Someone can take the money out of the pool', curve_holders: 'One wallet bought up the launchpad sale', linked_buyers: 'The first buyers are one group', copy: 'It copies an earlier name',
  early_buyers: 'Early buyers hold too much', creator_bought: 'The creator bought their own launch', copy_paste_buyers: 'A batch of wallets bought the same amount',
  mint_freeze: 'More can be minted, or wallets frozen', real_money: 'Too little real money in the pool',
};
function checkRows(card) {
  return Object.entries(CHECK_TITLES).map(([key, title]) => {
    const c = card.checks?.[key];
    const f = c?.fail?.standing, p = c?.pass?.standing;
    const fn = f?.n ?? 0, pn = p?.n ?? 0;
    const dot = (s, cls) => (s && s.n ? `<span class="rc-dot ${cls}" style="left:${(s.rate * 100).toFixed(1)}%"></span>` : '');
    const both = fn > 0 && pn > 0;
    const link = both ? `<span class="rc-link" style="left:${(Math.min(f.rate, p.rate) * 100).toFixed(1)}%; width:${(Math.abs(p.rate - f.rate) * 100).toFixed(1)}%"></span>` : '';
    // Only said when the two likely ranges don't overlap: the ones that failed it lasted more often, beyond what chance explains.
    const wrong = both && f.lo > p.hi;
    const part = (s, word) => (s && s.n ? `${word}: ${n(s.k)} of ${n(s.n)} (${pct(s.rate)})` : `${word}: none graded`);
    const other = (c?.unread?.n ?? 0) + (c?.na?.n ?? 0);
    return `<div class="rc-row"><div class="rc-name">${title}${wrong ? '<span class="grade wrong">backwards so far</span>' : ''}</div>
          <div class="rc-track">${link}${dot(f, 'fail')}${dot(p, 'pass')}</div>
          <p class="rc-say"><span class="k fail"></span>${part(f, 'Failed')} <span class="k pass"></span>${part(p, 'Passed')}${other ? ` <span class="rc-other">${n(other)} not read or didn't apply</span>` : ''}</p></div>`;
  }).join('\n');
}
function endings(card) {
  const cl = card.all.classes ?? {}, g = card.all.graded || 0;
  if (!g) return '';
  const parts = [['emptied', 'Pool emptied', 'var(--stop)'], ['pulled', 'Half the money pulled out', 'var(--s-early)'], ['unknown', 'Couldn\'t grade', 'var(--hair)'], ['dumped', 'Price down 80% or more', 'var(--s-pool)'], ['delisted', 'Dropped from CoinGecko', 'var(--muted)'], ['quiet', 'Gone quiet', 'var(--neutral-bar)'], ['standing', 'Still standing', 'var(--s-price)']]
    .map(([k, label, color]) => ({ k, label, color, v: k === 'delisted' ? card.all.delisted ?? cl[k] ?? 0 : cl[k] ?? 0 })).filter((x) => x.v > 0);
  const pulls = card.pulls;
  const med = pulls?.minutes_to_first_pull?.median ?? pulls?.minutes_to_first_pull?.p50 ?? null;
  const maker = pulls?.by_the_pool_maker;
  return `<section class="figure">
      <h3>How they ended</h3>
      <p class="fsub">All ${n(g)} graded launches.</p>
      <div class="funnel">${parts.map((x) => `<i style="flex:${x.v}; background:${x.color}" title="${x.label}: ${x.v}"></i>`).join('')}</div>
      <div class="funnel-key">${parts.map((x) => `<span><i style="background:${x.color}"></i>${x.label} <b>${n(x.v)}</b></span>`).join('')}</div>
      ${pulls?.n ? `<p class="fignote big">In ${n(pulls.n)}, someone took out half or more of the money.${med !== null && pulls.timed ? ` Of the ${n(pulls.timed)} with a known time, half came within ${Math.ceil(med)} minutes.` : ''}${maker?.n ? (maker.k === maker.n ? ` The record shows the pool's creator did it in ${n(maker.k)}${pulls.n > maker.n ? `; for the other ${n(pulls.n - maker.n)} it can't tell who` : ''}.` : ` The pool's creator did it in ${n(maker.k)} of the ${n(maker.n)} that could be traced.`) : ''}</p>` : ''}
    </section>`;
}
function standardRows(card) {
  const st = card.standard;
  if (!st) return '';
  const titles = { coingecko_gt_score: 'CoinGecko\'s score for the pool', top10_holder_share: 'Share held by the ten biggest holders', money_in_pool: 'Money in the pool at the first look' };
  const blocks = Object.entries(titles).map(([key, title]) => {
    const groups = st[key];
    if (!groups || typeof groups !== 'object') return '';
    const order = (band) => (/^not|^none|unknown/.test(band) ? 1e12 : /^under/.test(band) ? -1 : Number((band.match(/\d+/) ?? [1e11])[0]));
    const rowsHtml = Object.entries(groups).filter(([, t]) => t && typeof t === 'object' && t.standing).sort((x, y) => order(x[0]) - order(y[0])).map(([band, t]) =>
      `<div class="std-row"><span>${esc(band.replace(/_/g, ' '))}</span><span class="r">${t.standing.n ? `${n(t.standing.k)} of ${n(t.standing.n)}` : 'none graded'}</span><span class="r">${t.standing.n ? pct(t.standing.rate) : ''}</span></div>`).join('');
    return rowsHtml ? `<div class="std"><h4>${title}</h4><div class="std-row hd"><span></span><span class="r">Still standing</span><span class="r"></span></div>${rowsHtml}</div>` : '';
  }).join('');
  return blocks ? `      <div class="std-grid">${blocks}</div>
      <p class="fignote">Scores and holder figures: ${CG}. Grading by Launch Replay.</p>` : '';
}
// The judge: a language model's call on launches still standing at day three, set beside a plain rule on the money,
// and graded at day seven. Until a day-seven reading is in, it says so and claims nothing.
const JUDGE_WORDS = { weak: 'Weak', unclear: 'Unclear', holding_up: 'Holding up' };
const MODEL_NAMES = { 'claude-sonnet-5-5': 'Claude Sonnet 5.5', 'claude-haiku-5-5': 'Claude Haiku 5.5', 'claude-opus-5-5': 'Claude Opus 5.5' };
function judgeSection(t) {
  if (!t) return '';
  const line = (g) => ['weak', 'unclear', 'holding_up'].map((k) => `<div class="std-row"><span>${JUDGE_WORDS[k]}</span><span class="r">${n(g[k].n)}</span><span class="r">${g[k].graded ? `${n(g[k].standing)} of ${n(g[k].graded)}` : 'none graded'}</span></div>`).join('');
  const graded = ['weak', 'unclear', 'holding_up'].reduce((s, k) => s + t.judge[k].graded, 0);
  const rows = Array.isArray(t.rows) ? t.rows : [];
  return `<section class="figure" id="judge">
      <h3>The judge, at day three</h3>
      <p class="fsub">A launch still standing at day three is read once more in full. A language model reads that record, three separate times, and says how it is likely to stand at day seven. ${n(t.n)} read so far, by ${t.models.map((m) => esc(MODEL_NAMES[m] ?? m)).join(' and ')}.</p>
      <div class="std-grid two">
        <div class="std"><h4>The judge</h4><div class="std-row hd"><span></span><span class="r">Calls</span><span class="r">Standing at day 7</span></div>${line(t.judge)}</div>
        <div class="std"><h4>A plain rule: the money alone</h4><div class="std-row hd"><span></span><span class="r">Calls</span><span class="r">Standing at day 7</span></div>${line(t.rule)}</div>
      </div>
      ${rows.length ? `<details class="sub-fold"><summary>${rows.length < t.n ? `The latest ${n(rows.length)} calls` : `Every call so far (${n(rows.length)})`}</summary>
      <div class="jlist">
        <div class="jrow hd"><span>Launch</span><span>The judge</span><span>Plain rule</span><span>At day 7</span></div>
${rows.map((r) => `        <a class="jrow" href="launch.html?p=${esc(r.p)}"><span class="tok">${avatar(r.n, r.i)}<span class="nm"><bdi>${esc(r.n)}</bdi></span></span><span><small class="lbl">The judge</small>${JUDGE_WORDS[r.call] ?? ''}</span><span><small class="lbl">Plain rule</small>${JUDGE_WORDS[r.rule] ?? 'Not read'}</span><span><small class="lbl">At day 7</small>${r.d7 ? esc(outcomeWords(r.d7).text) : 'Not yet'}</span></a>`).join('\n')}
      </div></details>` : ''}
      <p class="fignote">${graded ? `${n(graded)} of ${n(t.n)} have reached day seven. Read the counts before the shares.` : `None has reached day seven yet, so nothing here is graded. The first call was made ${when(t.first)}.`} The plain rule calls a launch holding up when the pool holds at least what it held at the first look, and weak when it holds under half. The judge has to beat it to be worth anything. "Holding up" needs two of the three reads and no "weak" among them. Not financial advice.</p>
    </section>`;
}
// ---------- page 3: the report card, as a summary. One screen says what the record shows: the answer, four figures,
// and every reading in one table. What used to be a section each (one per reading, the other tools' figures, the list
// of graded launches) is one table or sits folded under its heading. A definition is given once.
const HORIZON_COL = { h1: '1 hour', h6: '6 hours', h24: '1 day', d3: '3 days', d7: '7 days' };
const HORIZON_AT = { h1: 'at one hour', h6: 'at six hours', h24: 'at a day', d3: 'at three days', d7: 'at seven days' };
// One share in the table: the share, a small bar, the range it likely lies in (the thin line), and its count. With
// `ranges` the range is printed too; without, it is there for screen readers only.
const range = (s) => `likely ${(s.lo * 100).toFixed(0)}–${pct(s.hi)}`;
const mxCell = (t, cls, col, ranges = false) => {
  const s = t?.standing;
  if (!t || !t.n) return `<td role="cell" data-h="${col}"><span class="mx-none">none</span></td>`;
  if (!s || !s.n) return `<td role="cell" data-h="${col}"><span class="mx-none">not graded yet</span></td>`;
  return `<td role="cell" data-h="${col}"><b class="mx-v">${pct(s.rate)}</b><span class="mx-bar" aria-hidden="true"><i class="${cls}" style="width:${Math.max(1.5, s.rate * 100).toFixed(1)}%"></i><u style="left:${(s.lo * 100).toFixed(1)}%; width:${Math.max(1, (s.hi - s.lo) * 100).toFixed(1)}%"></u></span><span class="mx-n">${n(s.k)} of ${n(s.n)}${ranges ? `<span class="mx-r">${range(s)}</span>` : `<span class="vh">, ${range(s)}</span>`}</span></td>`;
};
// The roles are said outright: the phone layout turns the table's rows into grids, and some browsers then stop
// reading it as a table.
const mxTable = (cols, rows, foot = '', ranges = false) => `<table class="mx" role="table" style="--cols:${Math.max(1, cols.length)}">
        <thead role="rowgroup"><tr role="row"><td role="cell"></td>${cols.map((h) => `<th role="columnheader" scope="col">${HORIZON_COL[h]}</th>`).join('')}</tr></thead>
        <tbody role="rowgroup">
${rows.map(([label, cls, cell]) => `          <tr role="row"${cls === 'all' ? ' class="mx-all"' : ''}><th role="rowheader" scope="row">${label}</th>${cols.map((h) => mxCell(cell(h), cls, HORIZON_COL[h], ranges)).join('')}</tr>`).join('\n')}
        </tbody>${foot}
      </table>`;
// A section whose body is folded away. Its heading stays a heading, outside the control that opens it.
const fold = (title, sub, body, id = '', open = 'Show') => `<section class="figure fold"${id ? ` id="${id}"` : ''}>
      <div class="fold-head"><div><h3>${title}</h3><p class="fsub">${sub}</p></div></div>
      <details>
        <summary>${open}</summary>
        <div class="fold-body">
${body}
        </div>
      </details>
    </section>`;
const list = (xs) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}` : xs[0] ?? '');

export function reportPage({ card, newest, others, recent, ctx, judge = null }) {
  if (!card) return `  <main class="view"><div class="sec-head"><h2>Report card</h2><p class="what">Nothing graded yet. The first grades come an hour after a launch.</p></div></main>`;
  const limit = ctx.cfg.screener.earlyBuyersMaxShare;
  const hs = Object.keys(card.horizons), graded = hs.filter((h) => card.horizons[h].all.graded);
  const later = hs.filter((h) => !card.horizons[h].all.graded).map((h) => HORIZON_WORDS[h].replace(' later', ''));
  const main = card.horizons.h1?.all.graded ? card.horizons.h1 : card.horizons[graded[0] ?? hs[0]];
  const mainH = main.horizon;

  // ---- the answer. "Yes" or "no" only when the two ranges don't overlap at the first graded reading; otherwise it
  // is too early. When every launch that passed came off a launchpad sale, flagged against passed over all launches
  // compares two kinds of pool: most flagged launches are pools a wallet made itself. Then the answer is taken among
  // launchpad launches alone, and the page says so.
  const fl = main.by_result?.flagged?.standing, ps = main.by_result?.passed?.standing;
  const lp = main.launchpad, sameKind = !!(lp?.flagged?.n && lp?.passed?.n && main.by_result?.passed?.n === lp.passed_n);
  const [af, ap] = sameKind ? [lp.flagged, lp.passed] : [fl, ps];
  // The two sides at one reading. No reading is picked for looking best: every one with 30 or more on both sides is shown.
  const sides = (h) => { const c = card.horizons[h]; return sameKind ? [c.launchpad?.flagged ?? null, c.launchpad?.passed ?? null] : [c.by_result?.flagged?.standing ?? null, c.by_result?.passed?.standing ?? null]; };
  const cmpCols = graded.filter((h) => { const [a, b] = sides(h); return h === mainH || (a?.n >= 30 && b?.n >= 30); });
  // A gap is "beyond chance" when the two likely ranges don't overlap. That is a strict test: an overlap doesn't
  // mean there is no gap, only that this record can't show one yet.
  const gap = (h) => { const [a, b] = sides(h); return !a?.n || !b?.n ? null : b.lo > a.hi ? 'clear' : b.hi < a.lo ? 'backwards' : 'close'; };
  const GAP = { clear: 'Yes', close: 'Not yet', backwards: 'Yes, the wrong way' };
  const at = (hs2) => list(hs2.map((h) => HORIZON_AT[h]));
  const cap1 = (s) => s.replace(/^./, (c) => c.toUpperCase());
  const rate = (h, i) => sides(h)[i]?.rate ?? null;
  const ahead = cmpCols.filter((h) => gap(h) && rate(h, 1) > rate(h, 0)), behind = cmpCols.filter((h) => gap(h) && rate(h, 1) <= rate(h, 0));
  const clear = cmpCols.filter((h) => gap(h) === 'clear'), back = cmpCols.filter((h) => gap(h) === 'backwards'), close = cmpCols.filter((h) => gap(h) === 'close');
  // Each reading is said as it is: where launches that passed lasted more often, where less, and which gaps are beyond chance.
  const every = cmpCols.length > 1 ? 'at every reading shown' : 'at the one reading so far';
  const gist = !cmpCols.length ? '' : [
    ahead.length && behind.length ? `Launches that passed every check were still standing more often ${at(ahead)}, and less often ${at(behind)}.`
      : ahead.length ? `Launches that passed every check were still standing more often ${ahead.length === cmpCols.length ? every : at(ahead)}.`
      : behind.length ? `Launches that passed every check were still standing less often ${behind.length === cmpCols.length ? every : at(behind)}.` : '',
    clear.length || back.length ? `The gap ${at([...clear, ...back])} is bigger than chance alone would give${back.length ? `, and ${at(back)} it goes the wrong way` : ''}.${close.length ? ` ${cap1(at(close))} it isn't, yet.` : ''}`
      : close.length ? `${close.length > 1 ? 'None of the gaps is' : 'The gap isn\'t'} bigger than chance alone would give, yet.` : '',
  ].filter(Boolean).join(' ');
  const asStanding = (s) => (s ? { n: s.n, standing: s } : null);
  // The verdict is taken at the first reading, the one with the most launches graded, and it says so.
  const answer = fl?.n && ps?.n ? `<section class="figure answer">
      <p class="say">Does the screening work? ${cap1(HORIZON_AT[mainH])}, ${ap.lo > af.hi ? 'so far, yes.' : ap.hi < af.lo ? 'so far, no.' : 'too early to say.'}</p>
      <p class="lede">${gist}${ps.n < 30 ? ` Only ${n(ps.n)} launch${ps.n === 1 ? '' : 'es'} passed so far, too few to trust yet.` : ''}</p>
      <h4 class="mx-cap">Still standing${sameKind ? ', among launches that came off a launchpad sale' : ''}</h4>
      ${mxTable(cmpCols, [[CALLS.flagged, 'stop', (h) => asStanding(sides(h)[0])], [CALLS.passed, 'ok', (h) => asStanding(sides(h)[1])]],
    `\n        <tfoot role="rowgroup"><tr role="row"><th role="rowheader" scope="row">Gap beyond chance?</th>${cmpCols.map((h) => `<td role="cell" data-h="${HORIZON_COL[h]}"><span class="gap ${gap(h) ?? 'none'}">${GAP[gap(h)] ?? 'Can\'t tell'}</span></td>`).join('')}</tr></tfoot>`, true)}
      <p class="fignote">"Likely" is the range each share probably lies in, drawn as the thin line under its bar. When the two lines don't overlap, the gap is bigger than chance alone would give.</p>
      ${sameKind ? `<details class="why"><summary>Why launchpad launches only?</summary>
        <p>Every launch that passed every check came off a launchpad sale, so it's set against flagged launches that did too. Over all launches it's ${pct(fl.rate)} of flagged (${n(fl.k)} of ${n(fl.n)}) against ${pct(ps.rate)} of passed ${HORIZON_AT[mainH]}. Most of that gap is the kind of pool: most flagged launches are pools a wallet made itself, and nearly all of those die.</p>
      </details>` : ''}
    </section>` : '';

  // ---- four figures
  // A share on a tile needs 30 launches behind it, like every other comparison on the page.
  const all = (h) => card.horizons[h]?.all?.standing ?? null;
  const firm = (h) => all(h)?.n >= 30;
  const lastH = [...graded].reverse().find((h) => h !== 'h6' && h !== mainH && firm(h)) ?? null;
  const pulls = main.pulls, med = pulls?.minutes_to_first_pull?.median ?? pulls?.minutes_to_first_pull?.p50 ?? null;
  const tile = (label, value, sub) => `<div class="tile"><span class="tl">${label}</span><b>${value}</b><span class="ts">${sub}</span></div>`;
  const tiles = !graded.length ? [] : [
    tile('Launches graded', n(main.all.graded), `${HORIZON_SHORT[mainH]}, on checks ${esc(card.version)}`),
    firm('h6') && mainH !== 'h6' ? tile('Still standing after 6 hours', pct(all('h6').rate), `${n(all('h6').k)} of ${n(all('h6').n)}`) : '',
    lastH ? tile(`Still standing ${HORIZON_SHORT[lastH]}`, pct(all(lastH).rate), `${n(all(lastH).k)} of ${n(all(lastH).n)}`) : '',
    pulls?.n && med !== null && pulls.timed ? tile('Half of the money pulls came within', `${Math.ceil(med)} min`, `of the ${n(pulls.timed)} with a known time, ${HORIZON_SHORT[mainH]}`) : '',
  ].filter(Boolean);

  // ---- every reading in one table
  const noGrade = graded.filter((h) => card.horizons[h].all.unknown).map((h) => `${n(card.horizons[h].all.unknown)} ${HORIZON_AT[h]}`);
  const tooLate = graded.filter((h) => card.horizons[h].all.missed).map((h) => `${n(card.horizons[h].all.missed)} ${HORIZON_AT[h]}`);
  const lateN = Math.max(0, ...graded.map((h) => card.horizons[h].left_out?.late_first_looks?.n ?? 0));
  const right = graded.filter((h) => card.horizons[h].set_right), rightN = right.reduce((s, h) => s + card.horizons[h].set_right, 0);
  const notes = [
    noGrade.length ? `Couldn't be graded: ${list(noGrade)}.` : '',
    tooLate.length ? `Read too late to count: ${list(tooLate)}.` : '',
    lateN ? `${n(lateN)} launch${lateN === 1 ? ' reached late isn\'t' : 'es reached late aren\'t'} counted.` : '',
    later.length ? `No grades yet for ${later.length > 1 ? `${later.slice(0, -1).join(', ')} or ${later[later.length - 1]}` : later[0]}.` : '',
    rightN ? `${n(rightN)} grade${rightN === 1 ? ' was' : 's were'} set right from Launch Replay's own Solana reads${right.length > 1 ? ` (${list(right.map((h) => `${n(card.horizons[h].set_right)} ${HORIZON_AT[h]}`))})` : ''}: the money had already left the pool, and CoinGecko's figure for it hadn't moved.` : '',
  ].filter(Boolean);
  const standing = !graded.length ? '<p class="lede">Nothing these checks looked at is old enough to grade yet. The first grades come an hour after a launch.</p>' : `<section class="figure" id="standing">
      <h3>Still standing, reading by reading</h3>
      <p class="fsub">Every launch is read again after its pool opens. This is the share still standing at each reading, by what the first look said.</p>
      ${mxTable(graded, [[CALLS.flagged, 'stop', (h) => card.horizons[h].by_result?.flagged], [CALLS.unknown, 'unk', (h) => card.horizons[h].by_result?.unknown],
    [CALLS.passed, 'ok', (h) => card.horizons[h].by_result?.passed], ['All launches', 'all', (h) => card.horizons[h].all]],
    `
        <tfoot role="rowgroup"><tr role="row"><th role="rowheader" scope="row">Too new to grade yet</th>${graded.map((h) => `<td role="cell" data-h="${HORIZON_COL[h]}"><span class="mx-n">${n(card.horizons[h].all.waiting ?? 0)}</span></td>`).join('')}</tr></tfoot>`)}
      <p class="fignote"><b>Still standing:</b> kept over a tenth of its money, nobody pulled half, price above a fifth of the start, and at least five trades in the last hour. These thresholds were set before anything was graded and haven't changed.</p>
      ${notes.length ? `<p class="fignote">${notes.join(' ')}</p>` : ''}
    </section>`;

  const checks = !graded.length ? '' : `<section class="figure" id="checks">
      <h3>Check by check, ${HORIZON_WORDS[mainH]}</h3>
      <p class="fsub">Share still standing after failing each check (square) and after passing it (dot). If a check works, the square sits left of the dot.</p>
      <div class="rc">
${checkRows(main)}
        <div class="rc-axis"><span>0% standing</span><span style="left:50%">50%</span><span style="left:100%">100%</span></div>
      </div>
      <p class="fignote">A launch can fail several checks. Where counts are small, read the counts first.</p>
    </section>`;
  const tools = standardRows(main);
  return `  <main class="view">
    <div class="sec-head">
      <h2>Report card</h2>
      <p class="what">Every launch gets graded on what happened next. Dead ones count. So do the misses.</p>
      <p class="fresh"><span class="live">Updated ${when(ctx.exported_at)}</span><span>Checks <b>${esc(card.version)}</b> · ${n(card.looks)} launches · ${when(card.from)} to ${when(card.to)}</span></p>
      ${newest && newest !== card ? `<p class="caveat">Checks ${esc(newest.version)} are newer, but nothing they looked at is old enough to grade.</p>` : ''}
    </div>
    ${answer}
    ${tiles.length ? `<div class="tiles">${tiles.join('')}</div>` : ''}
    ${standing}
    <div class="duo">
    ${endings(main)}
    ${checks}
    </div>
    ${judgeSection(judge)}
    ${tools ? fold('Numbers other tools show', 'The same grading, for figures you\'ll see elsewhere.', tools, 'tools', 'Show the tables') : ''}
    ${recent.length ? fold('Latest graded launches', 'The call at launch, and what happened.', `      <div class="board flat"><div id="graded-rows">
${recent.map((r) => launchRow(r, limit)).join('\n')}
      </div></div>`, 'graded', `Show the newest ${n(recent.length)}`) : ''}
    ${others.length ? `<p class="fresh versions">Other versions of the checks: ${others.map((o) => `<a href="${esc(o.file)}">${esc(o.version)}</a> (${n(o.graded)} graded)`).join(', ')}</p>` : ''}
  </main>`;
}

// ---------- page 4: for agents. Our calls as a file. It carries no price, pool or holder figure from CoinGecko.
const CALL_WORDS = CALLS;
const PLACE_WORDS = { through: 'not flagged', wait: 'too new', gone: 'lost its money', unjudged: 'second look missed', flagged: 'flagged' };
export function agentsPage({ feed, ctx }) {
  const latest = feed.calls.slice(0, 15);
  const sample = feed.calls.find((c) => c.call === 'flagged' && c.outcome) ?? feed.calls[0] ?? null;
  return `  <main class="view" id="agents">
    <div class="sec-head">
      <h2>For agents</h2>
      <p class="what">Every call, in one file an agent can read.</p>
      <p class="fresh"><span class="live">Updated ${when(ctx.exported_at)}</span><span>${n(feed.calls.length)} calls from the last 24 hours</span></p>
    </div>
    <section class="figure build">
      <h3>Building something? Test it against the record.</h3>
      <p class="lede">Every call and its latest grade as JSON, dead launches included. Run a filter over a day of launches and see what it would have kept.</p>
    </section>
    <div class="a-grid">
      <section class="figure">
        <h3>Latest calls</h3>
        <p class="fsub">Newest first. The file has all of them.</p>
        <div class="stream">
${latest.map((c) => `          <a class="srow" href="launch.html?p=${esc(c.pool)}"><span class="tm">${esc(String(c.launched_at).slice(11, 16))} UTC</span><span class="nm"><bdi>${esc(c.name)}</bdi></span><span>${CALL_WORDS[{ flagged: 'flagged', could_not_check_everything: 'unknown', no_red_flags: 'passed' }[c.call]]}</span><code>${esc(c.reason ?? PLACE_WORDS[{ got_through: 'through', too_new: 'wait', lost_its_money: 'gone', second_look_missed: 'unjudged', flagged: 'flagged' }[c.place]] ?? '')}</code></a>`).join('\n')}
        </div>
      </section>
      <div class="side">
        <section class="figure">
          <h3>The file</h3>
          <p class="kv"><span><a href="feed.json"><b>feed.json</b></a> sits beside this page and is rebuilt with it.</span></p>
          <pre class="codebox">const feed = await (await fetch('feed.json')).json();
const through = feed.calls.filter((c) => c.place === 'got_through');</pre>
        </section>
        <section class="figure">
          <h3>What's in it</h3>
          <div class="kv">
            <span><b>token</b>, <b>pool</b>, <b>name</b>, <b>venue</b>, <b>launched_at</b></span>
            <span><b>call</b>: no_red_flags, could_not_check_everything or flagged</span>
            <span><b>reason</b>: the check that failed, if one did</span>
            <span><b>at_minute</b>: the minute it was flagged</span>
            <span><b>place</b>: got_through (shown on the site as Not flagged), too_new, lost_its_money, second_look_missed or flagged</span>
            <span><b>outcome</b>: the latest grade, once there is one</span>
            <span><b>money_taken_out_by_minute</b>: on a pool that is watched on Solana between looks, the minute by which half or more of its liquidity and money had gone; null while they are still there</span>
          </div>
          <p class="fignote">Launch Replay's calls and grades only. For prices, pool sizes or holder figures, use the CoinGecko API.</p>
        </section>
      </div>
    </div>
    ${sample ? `<section class="figure"><h3>One call</h3><pre class="codebox">${esc(JSON.stringify(sample, null, 2))}</pre></section>` : ''}
    <p class="boardnote">Posting each call on Solana isn't live yet. Not financial advice.</p>
  </main>`;
}
