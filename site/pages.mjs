// The pages, as plain template strings. Everything shown comes in as data from build.mjs.
import { safeTokenImage } from '../src/view.mjs';
import { CONFIG } from '../src/config.mjs';
// a first look later than this, in minutes, isn't counted on the report card or in the landing's claims
const LATE_LOOK_MIN = Math.round(CONFIG.outcomes.maxFirstLookAgeSec / 60);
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
<meta name="description" content="Launch Replay checks new Solana tokens minutes after their pool opens, then follows each one to see how it ended.">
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
    <nav class="nav" aria-label="Pages">${nav('launches', 'launches.html', 'Launches')}${nav('report', 'report-card.html', 'Report card')}${nav('judge', 'judge.html', 'Judge')}${nav('agents', 'agents.html', 'Agents')}</nav>
    <form class="search" id="search"><input id="searchinput" type="text" aria-label="${ctx.api ? 'Find a token or a wallet' : 'Find a token'}" autocomplete="off" spellcheck="false" placeholder="${ctx.api ? 'Paste a token or wallet address' : 'Paste a token address'}"></form>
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
    // Where the record has both sides of the one check a pull depends on, that comparison is the figure, and the lead
    // time is a detail under it. Nearly every launch is flagged, so "a flag came first" is not a finding by itself.
    const sp = c.split && c.split.can_n >= 30 && c.split.cant_n >= 30 ? c.split : null;
    items.push([sp ? pct(sp.can_pulled / sp.can_n) : `${m}<small>minute${m === 1 ? '' : 's'}</small>`,
      sp ? 'of the launches one wallet could empty had the money taken out.' : 'is how far ahead the flag came, at the median, when the money was taken out.',
      `${sp ? `${n(sp.can_pulled)} of ${n(sp.can_n)}. Where no single wallet could take it out, it was taken out in ${n(sp.cant_pulled)} of ${n(sp.cant_n)}. When it was taken out after the first look, the flag came a median ${m} minute${m === 1 ? '' : 's'} before. ` : ''}A flag came first in ${n(c.flagged_first)} of ${n(c.timed)}. ${n(c.not_flagged_in_time)} ${c.not_flagged_in_time === 1 ? 'wasn\'t' : 'weren\'t'} flagged in time.${c.untimed ? ` In ${n(c.untimed)} more, money had started leaving before the first look, so ${c.untimed === 1 ? 'it isn\'t' : 'they aren\'t'} timed.` : ''}${c.clean_since ? ` Every miss was read by checks ${esc(c.clean_since.before)} or earlier; checks ${esc(c.clean_since.from)}${c.clean_since.to !== c.clean_since.from ? ` to ${esc(c.clean_since.to)}` : ''} flagged all ${n(c.clean_since.n)} of theirs first.` : ''}${c.late_looks ? ` ${n(c.late_looks)} more whose money was taken out ${c.late_looks === 1 ? 'was' : 'were'} first read more than ten minutes in, and ${c.late_looks === 1 ? 'is' : 'are'} left out.` : ''}${flaggedShare >= 0.5 ? ` ${flaggedShare >= 0.9 ? 'Nearly every launch gets' : 'Most launches get'} flagged (${n(c.flagged_any)} of ${n(c.launches)}), so read what a flag says: each launch's page gives the reason.` : ''}`]);
  }
  if (led && c.six_n >= 30) {
    const rest = [c.six_quiet ? `${n(c.six_quiet)} more had gone quiet (under five trades in the last hour) without being emptied` : '', c.six_dumped ? `${n(c.six_dumped)} had fallen 80% or more in price` : '', c.six_delisted ? `${n(c.six_delisted)} ${was(c.six_delisted)} no longer listed` : ''].filter(Boolean).join(', and ');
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

// The landing page: a short story told one scene at a time as the visitor scrolls, from what happens to new tokens to
// what the site can do about it, and at the end the paste box and a way into each page. Every scene is plain HTML and
// reads in full with no script or with motion turned off; app.js only adds the movement (class "in" on each scene as
// it comes into view). A scene whose figures the record can't carry yet (under 30 launches) is left out.
const scene = (id, head, sub, vis, tag = 'h2') => `<section class="scene" id="${id}">
      <div class="sc-text"><${tag}>${head}</${tag}>${sub ? `<p class="sc-sub">${sub}</p>` : ''}</div>
      ${vis ? `<div class="sc-vis">${vis}</div>` : ''}
    </section>`;
// With a server behind the site (ctx.api), the same box takes a wallet too: the server tells which it was given.
const pasteBox = (id, api = null) => `<form class="lookup" id="${id}"><input id="${id}input" type="text" aria-label="${api ? 'Token, pool or wallet address' : 'Token or pool address'}" autocomplete="off" spellcheck="false" placeholder="${api ? 'Paste a token or wallet address' : 'Paste a token address'}"><button class="btn" type="submit">Look it up</button></form>
        <p class="lookup-note" id="${id}-note" role="status">Not a buy signal. Most new tokens lose their money, flagged or not.</p>`;
export function landingPage({ board, hero = null, claims = null, gap = null, judge = null, ctx }) {
  const c = claims ?? {};
  const scenes = [];
  const mins = (m) => `${m} minute${m === 1 ? '' : 's'}`;
  const look = gap?.look_median != null ? Math.max(1, Math.round(gap.look_median)) : null;
  // With a day of outcomes on both sides, the story turns to the launches nobody can empty: what a person might still
  // care about. Then the two cards about how and how fast the money is pulled make way for them.
  const dayOn = c.day && c.day.can.n >= 30 && c.day.cant.n >= 30 && c.day.cant.k > 0 ? c.day : null;
  // 1. the hook: what the product is, in one line, then how much it has done today. "Checked" counts the launches with
  // real money in their pool, not every token that opened one, and the copy says so. Minutes count from the pool
  // opening, which for a token that came off a bonding curve is later than its launch.
  const outcomes = c.six_n >= 30;
  scenes.push(`<section class="scene hook" id="s-count">
      <div class="sc-text"><h1>Checks on new Solana tokens, minutes after their pool opens.</h1>
        <p class="sc-sub">Launches with real money in the pool get nine checks, ${look ? `about ${mins(look)}` : 'a few minutes'} in. A launch that fails one is flagged. Then each one checked, flagged or not, is followed to see how it ended.</p></div>
      <p class="hook-stat"><b class="count" data-count="${board.checked}">${n(board.checked)}</b> launches checked in the last 24 hours</p>
      <p class="hook-more" aria-hidden="true">${outcomes ? 'Scroll to see how they end' : 'Scroll'}</p>
    </section>`);
  // 2. how many had their money gone by six hours
  if (outcomes) {
    const red = Math.round((c.six_gone / c.six_n) * 100), tenths = Math.round((c.six_gone / c.six_n) * 10);
    const lead = tenths >= 1 && tenths <= 9 ? `In ${tenths} of every 10` : `In ${pct(c.six_gone / c.six_n)}`;
    scenes.push(scene('s-lost', `${lead}, the money was gone within six hours.`, `${n(c.six_gone)} of the ${n(c.six_n)} launches old enough to grade since ${day(ctx.record_since)}.`,
      `<div class="dots" role="img" aria-label="In ${red} of every 100, the money was gone within six hours">${Array.from({ length: 100 }, (_, i) => `<i class="${i < red ? 'lost' : 'kept'}" style="--i:${i}"></i>`).join('')}</div>`));
  }
  // 3. how it went. Each sentence is said only when the counts carry it.
  if (!dayOn && c.six_gone >= 30) {
    const other = Math.max(0, c.six_gone - c.six_taken - c.six_sold), taken = c.six_taken / c.six_gone;
    const part = (k, cls) => (k ? `<span class="hb ${cls}" style="--w:${((k / c.six_gone) * 100).toFixed(2)}%">${k / c.six_gone >= 0.12 ? `<b>${pct(k / c.six_gone)}</b>` : ''}</span>` : '');
    const key = (k, cls, label) => (k ? `<span><i class="${cls}"></i>${label} <b>${n(k)}</b></span>` : '');
    scenes.push(scene('s-how', taken >= 0.5 ? 'Usually, someone took it out.' : 'How the money went.', `In ${pct(taken)} of them the money was pulled out of the pool.${c.six_sold > other ? ' Most of the rest were sold down to nothing.' : ''}`,
      `<div class="hbar" role="img" aria-label="Pulled out: ${n(c.six_taken)}. Sold down: ${n(c.six_sold)}.${other ? ` Can't tell: ${n(other)}.` : ''}">${part(c.six_taken, 'out')}${part(c.six_sold, 'sold')}${part(other, 'unk')}</div>
        <div class="hkey" aria-hidden="true">${key(c.six_taken, 'out', 'Pulled out')}${key(c.six_sold, 'sold', 'Sold down')}${key(other, 'unk', "Can't tell")}</div>`));
  }
  // 4. how fast
  if (!dayOn && gap && gap.in_first_hour >= 30 && gap.start_median !== null) {
    const per = gap.per_minute, max = Math.max(...per, 1), half = Math.max(1, Math.ceil(gap.start_median));
    scenes.push(scene('s-fast', 'It happens fast.', `Half of all pulls started within ${mins(half)} of the pool opening.`,
      `<div class="mins" role="img" aria-label="Pulls by the minute the money started to leave, over the first hour. Half started within ${mins(half)}.">
          <div class="mbars">${per.map((v, m) => `<i class="${m < half ? 'early' : ''}" style="--h:${((v / max) * 100).toFixed(1)}%;--i:${m}"></i>`).join('')}</div>
          <div class="maxis" aria-hidden="true"><span>pool opens</span><span>30 min</span><span>60 min</span></div>
        </div>`));
  }
  // 5. which ones. Nearly every launch is flagged for something, so "the flag came first" would say little. What the
  // record can show is the one check a pull depends on, with both of its sides: where one wallet could take the money
  // out, and where none could. Shown only when both sides have 30 launches old enough to grade.
  const sp = c.split && c.split.can_n >= 30 && c.split.cant_n >= 30 ? c.split : null;
  if (sp) {
    // "Nobody can" is zero by construction, and the card says why instead of presenting it as a finding. The launches
    // where the check couldn't be read are shown too: most of them were pulled.
    const row = (cls, label, k, of, note = '') => `<div class="sp-row ${cls}"><span class="sp-lab">${label}</span><b>${n(k)} of ${n(of)}${note ? ` <small>${note}</small>` : ''}</b><span class="sp-t"><i style="--w:${((k / of) * 100).toFixed(1)}%"></i></span></div>`;
    const most = sp.n && sp.can_n / sp.n >= 0.5;
    scenes.push(scene('s-split', most ? 'Most can be emptied by one wallet, and are.' : 'Where one wallet can take the money out, it does.', `One wallet could take the money out of ${n(sp.can_n)} of ${sp.n ? `those ${n(sp.n)}` : 'these'} launches, and in ${n(sp.can_pulled)} of them it was taken out. In ${n(sp.cant_n)} the pool's liquidity was burned or locked, so nobody could.${sp.unread_n ? ` In ${n(sp.unread_n)} it couldn't be read.` : ''}`,
      `<div class="sp" role="img" aria-label="Money taken out: ${n(sp.can_pulled)} of ${n(sp.can_n)} launches where one wallet could, ${n(sp.cant_pulled)} of ${n(sp.cant_n)} where the liquidity was burned or locked${sp.unread_n ? `, ${n(sp.unread_pulled)} of ${n(sp.unread_n)} where it couldn't be read` : ''}.">
          <p class="sp-h">Launches where the money was taken out</p>
          ${row('can', 'One wallet could', sp.can_pulled, sp.can_n)}
          ${row('cant', 'Liquidity burned or locked: nobody can', sp.cant_pulled, sp.cant_n)}
          ${sp.unread_n >= 30 ? row('unread', 'Couldn\'t be read', sp.unread_pulled, sp.unread_n) : ''}
        </div>`));
  } else if (c.flagged_first >= 30 && c.timed && c.lead_median !== null) {
    const lead = Math.max(1, Math.round(c.lead_median)), first = c.flagged_first / c.timed >= 0.5;
    scenes.push(scene('s-warn', first ? 'The warning comes first.' : 'When the warning comes.', `A launch is flagged when one of its checks fails. The flag came first in ${n(c.flagged_first)} of the ${n(c.timed)} pulls that started after a first look made in the first ${mins(LATE_LOOK_MIN)}. The median gap was about ${mins(lead)}.`,
      `<div class="tl" role="img" aria-label="Flagged, then about ${mins(lead)} later at the median, the money leaves.">
          <span class="tl-line"></span>
          <span class="tl-pt flag" style="--x:12%"><b>Flagged</b><small>median</small></span>
          <span class="tl-gap" style="--x:50%">about ${mins(lead)}</span>
          <span class="tl-pt gone" style="--x:88%"><b>Money leaves</b><small>median</small></span>
        </div>`));
  }
  // 5b. the rest, a day on, and what the ones still trading had in common. Each row is one fact from the first look or
  // the 30-minute look, shown only with 30 launches behind it. The bars share one scale, so they can be compared.
  if (dayOn) {
    const share = (g) => g.k / g.n, few = (g) => (share(g) < 0.01 && g.k > 0 ? 'Under 1%' : pct(share(g)));
    const oneIn = Math.round(dayOn.cant.n / dayOn.cant.k), green = Math.round(share(dayOn.cant) * 100), red = Math.min(100 - green, Math.round((dayOn.cant_gone / dayOn.cant.n) * 100));
    // Nobody can pull these, which is not the same as safe: most are sold down by their own holders, and the card leads with that.
    scenes.push(scene('s-rest', 'The rest can\'t be pulled. Most are sold down anyway.', `Of the ${n(dayOn.cant.n)} that are a day old, ${n(dayOn.cant_gone)} had lost their money by then. ${n(dayOn.cant.k)} were still trading${oneIn >= 2 && oneIn <= 20 ? `: about 1 in ${oneIn}` : ''}. Of the launches one wallet could empty, ${n(dayOn.can.k)} of ${n(dayOn.can.n)} ${dayOn.can.k === 1 ? 'was' : 'were'}.`,
      `<div class="dots" role="img" aria-label="Of every 100 launches nobody could pull, ${green} were still trading a day later and ${red} had lost their money">${Array.from({ length: 100 }, (_, i) => `<i class="${i < green ? 'kept' : i < green + red ? 'lost' : 'rest'}" style="--i:${i}"></i>`).join('')}</div>`));
    const rows = [[dayOn.kept, 'Still had half its money at the second look'], [dayOn.lost, 'Had lost more than half by then'], [dayOn.other_held, 'One wallet, not the creator, left the launchpad sale with a big share'],
      [dayOn.never_flagged, 'Not flagged at either look, and still had half its money']].filter(([g]) => g && g.n >= 30);
    if (rows.length >= 3) {
      scenes.push(scene('s-last', 'The first half hour says a lot.', `Share still trading a day later, among the launches nobody can pull. ${pct(share(dayOn.cant))} of all of them were. The second look comes about half an hour in. Not a buy signal.`,
        `<div class="sp keep" role="img" aria-label="${rows.map(([g, label]) => `${label}: ${few(g)}, ${n(g.k)} of ${n(g.n)}`).join('. ')}.">
          ${rows.map(([g, label]) => `<div class="sp-row"><span class="sp-lab">${label}</span><b>${few(g)} <small>${n(g.k)} of ${n(g.n)}</small></b><span class="sp-t"><i style="--w:${(share(g) * 100).toFixed(1)}%"></i></span></div>`).join('\n          ')}
        </div>`));
    }
  }
  // 6. try it. The card's story comes wrapped in its own paragraph; here it is one sentence inside this one.
  scenes.push(scene('s-look', ctx.api ? 'Look up any token, or a whole wallet.' : 'Look up any token.', ctx.api ? 'See who made a token, who bought first, and how it ended. Paste a wallet to see that for every token in it.' : 'See who made it, who bought first, and how it ended.',
    `${pasteBox('lookup', ctx.api)}${hero ? `<p class="eg">For example, <a href="launch.html?p=${esc(hero.pool)}"><bdi>${esc(hero.name)}</bdi></a>: ${esc(CARD.story(hero).replace(/<[^>]+>/g, ''))}</p>` : ''}`));
  // 7. the judge
  if (judge?.n) {
    const k = judge.judge, total = KINDS.reduce((s, x) => s + k[x].n, 0) || 1;
    const of = judge.standing > judge.n ? ` (${n(judge.n)} of the ${n(judge.standing)} so far)` : '';
    scenes.push(scene('s-judge', 'The few that last are read again.', `${judge.models.map((m) => esc(MODEL_NAMES[m] ?? m)).join(' and ')} reads launches still standing at day 3${of} and says how each will stand at day 7. Each call is graded when its launch reaches day 7. Not a buy signal.`,
      `<div class="jbars">${KINDS.map((x) => `<span class="jbr ${x}"><span class="jbr-l">${JUDGE_WORDS[x]}</span><span class="jbr-t"><i style="--w:${((k[x].n / total) * 100).toFixed(1)}%"></i></span><b>${n(k[x].n)}</b></span>`).join('')}</div>`));
  }
  const pages = [['launches.html', 'Launches', board.cant?.n ? 'Today\'s launches nobody can pull the money out of.' : 'Today\'s launches that weren\'t flagged.'], ['report-card.html', 'Report card', dayOn ? 'Which launches were still trading a day later.' : 'How often a flag meant the launch died.'],
    ...(judge?.n ? [['judge.html', 'The judge', 'Its calls on launches that lasted, and how they turn out.']] : []), ['agents.html', 'For agents', 'Every call as a feed an agent can read.'],
    ...(ctx.api ? [['wallet.html', 'Check a wallet', 'Which of its tokens were flagged, and how they ended.']] : [])];
  // The deck: every scene is one screen, and the page snaps from one to the next (site.css). The bar of short lines is
  // the progress along the top, lit by app.js.
  return `  <main class="view story" id="home">
    <div class="deck"><div class="deck-stage">
    ${scenes.join('\n    ')}
    <section class="scene end" id="s-end">
      <div class="sc-text"><h2>See for yourself.</h2>
        ${pasteBox('lookup2', ctx.api)}
      </div>
      <nav class="ways" aria-label="Pages">${pages.map(([href, t, say]) => `<a class="way" href="${href}"><b>${t}</b><span>${say}</span></a>`).join('')}</nav>
    </section>
    <div class="deck-dots" aria-hidden="true">${'<i></i>'.repeat(scenes.length + 1)}</div></div></div>
  </main>`;
}

// The judge's own page: what it is, its calls so far, how they turned out once day 7 is in, and every call.
export function judgePage({ judge, ctx }) {
  if (!judge?.n) return `  <main class="view" id="judge-page"><div class="sec-head"><h2>The AI judge</h2><p class="what">No calls yet. The judge reads launches still standing at day 3.</p></div></main>`;
  const graded = KINDS.reduce((s, k) => s + judge.judge[k].graded, 0);
  const rows = Array.isArray(judge.rows) ? judge.rows : [];
  const FIRST = 12;
  const line = (g) => KINDS.map((k) => `<div class="std-row"><span>${JUDGE_WORDS[k]}</span><span class="r">${n(g[k].n)}</span><span class="r">${g[k].graded ? `${n(g[k].standing)} of ${n(g[k].graded)}` : 'none yet'}</span></div>`).join('');
  const total = KINDS.reduce((s, x) => s + judge.judge[x].n, 0) || 1;
  const jrow = (r) => `        <a class="jrow" href="launch.html?p=${esc(r.p)}"><span class="tok">${avatar(r.n, r.i)}<span class="nm"><bdi>${esc(r.n)}</bdi></span></span><span><small class="lbl">The judge</small>${JUDGE_WORDS[r.call] ?? ''}</span><span><small class="lbl">Money alone</small>${JUDGE_WORDS[r.rule] ?? 'Not read'}</span><span><small class="lbl">At day 7</small>${r.d7 ? esc(outcomeWords(r.d7).text) : 'Not yet'}</span></a>`;
  return `  <main class="view" id="judge-page">
    <div class="sec-head">
      <h2>The AI judge</h2>
      <p class="what">${judge.models.map((m) => esc(MODEL_NAMES[m] ?? m)).join(' and ')} reads launches still standing at day 3 and says how each will stand at day 7.${judge.standing > judge.n ? ` It has read ${n(judge.n)} of the ${n(judge.standing)} so far: a launch is read only once its day-3 look is in.` : ''}</p>
      <p class="fresh"><span class="live">Updated ${when(ctx.exported_at)}</span></p>
    </div>
    <section class="figure" id="judge">
      <h3>${n(judge.n)} calls so far</h3>
      <p class="fsub">${graded ? `${n(graded)} ${graded === 1 ? 'has' : 'have'} reached day 7.` : `None has reached day 7 yet${judge.due ? (Date.parse(judge.due) > Date.parse(ctx.exported_at) ? `. The first gets there ${day(judge.due)}` : '. The first day-7 readings are due') : ''}.`}</p>
      <div class="jbars">${KINDS.map((x) => `<span class="jbr ${x}"><span class="jbr-l">${JUDGE_WORDS[x]}</span><span class="jbr-t"><i style="--w:${((judge.judge[x].n / total) * 100).toFixed(1)}%"></i></span><b>${n(judge.judge[x].n)}</b></span>`).join('')}</div>
      ${graded ? `<div class="std-grid two">
        <div class="std"><h4>The judge</h4><div class="std-row hd"><span></span><span class="r">Calls</span><span class="r">Standing at day 7</span></div>${line(judge.judge)}</div>
        <div class="std"><h4>Money alone</h4><div class="std-row hd"><span></span><span class="r">Calls</span><span class="r">Standing at day 7</span></div>${line(judge.rule)}</div>
      </div>` : ''}
    </section>
    ${rows.length ? `<section class="figure" id="calls">
      <h3>Every call</h3>
      <p class="fsub">Newest first. "Money alone" is a plain rule the judge has to beat.</p>
      <div class="jlist">
        <div class="jrow hd"><span>Launch</span><span>The judge</span><span>Money alone</span><span>At day 7</span></div>
${rows.slice(0, FIRST).map(jrow).join('\n')}
      </div>
      ${rows.length > FIRST ? `<details class="more-rows"><summary>Show ${n(rows.length - FIRST)} more</summary><div class="jlist">
${rows.slice(FIRST).map(jrow).join('\n')}
      </div></details>` : ''}
    </section>` : ''}
    ${fold('How the judge works', `      <p>It reads the full record of a launch still standing at day 3, three separate times, and is shown numbers only: never a token's name or anything its maker wrote. "Holding up" needs two of the three reads and no "weak". Each call is graded at day 7 by the same rules as every other reading. "Money alone" calls a launch holding up when the pool holds at least what it held at the first look, and weak when it holds under half. The judge has to beat that rule to be worth anything. It counts launches from every version of the checks. Not financial advice.</p>`, 'judge-how', 'Read')}
  </main>`;
}

// Launches: the last 24 hours, only the launches no check flagged. Flagged ones are a count: there are hundreds a day,
// and their own pages and the report card say what happened to them.
const ago = (iso, nowIso) => { const m = (Date.parse(nowIso) - Date.parse(iso)) / 60_000; return !Number.isFinite(m) ? '' : m < 90 ? `${Math.max(1, Math.round(m))} min ago` : `${Math.round(m / 60)} h ago`; };
const STATUS = { through: null, wait: 'Second look soon', gone: 'Lost its money by minute 30', unjudged: 'Second look missed' };
const shortRow = (r, nowIso) => {
  const o = r.o ? outcomeWords(r.o) : null;
  const say = o ? o.text : STATUS[r.g] ?? 'Too new to tell';
  const cls = o ? o.cls : r.g === 'gone' ? 'dead' : 'wait';
  return `<a class="lr" href="launch.html?p=${esc(r.p)}"><span class="tok">${avatar(r.n, r.i)}<span><span class="nm"><bdi>${esc(r.n)}</bdi></span><br><span class="meta">${ago(r.c, nowIso)}, pool ${usd(r.m)}</span></span></span><span class="lr-o ${cls}">${esc(say)}${o?.small ? `<small>${esc(o.small.split(' · ')[0])}</small>` : ''}</span></a>`;
};
function boardPageFlags({ board, rows }) {
  const FIRST = 12;
  const list = rows.filter((r) => r.g !== 'flagged');
  const later = board.later?.n >= 30 ? `Before today, ${n(board.later.standing)} of ${n(board.later.n)} launches listed here were still trading six hours in.` : '';
  return `  <main class="view" id="board-page">
    <section id="board">
      <div class="sec-head">
        <h2>Launches</h2>
        <p class="what">${list.length ? `<b>${n(list.length)}</b> of the ${n(board.checked)} launches checked in the last 24 hours ${list.length === 1 ? "wasn't" : "weren't"} flagged. ${list.length === 1 ? 'Here it is.' : 'Here they are, newest first.'}` : `Every one of the ${n(board.checked)} launches checked in the last 24 hours was flagged.`}</p>
        <p class="fresh"><span class="live">Updated ${when(board.exported_at)}</span></p>
      </div>
      ${list.length ? `<div class="lrs">
${list.slice(0, FIRST).map((r) => `        ${shortRow(r, board.exported_at)}`).join('\n')}
      </div>
      ${list.length > FIRST ? `<details class="more-rows"><summary>Show ${n(list.length - FIRST)} more</summary><div class="lrs">
${list.slice(FIRST).map((r) => `        ${shortRow(r, board.exported_at)}`).join('\n')}
      </div></details>` : ''}` : '<p class="empty">No launch in the last 24 hours got through without a flag.</p>'}
      <p class="caveat">Not flagged isn't a pass. ${later || 'Most new tokens lose their money, flagged or not.'}</p>
      <p class="boardnote">${board.flagged ? `${n(board.flagged)} flagged launch${board.flagged === 1 ? " isn't" : "es aren't"} listed. ` : ''}Paste any token at the top to look one up. Pool data: ${CG}.</p>
    </section>
  </main>`;
}

// The Launches page. With launches nobody can empty in the day, it lists those: the ones that still had half their money
// at minute 30 or are too new to say, newest first, and the ones that had lost more than half folded under them. Each
// row says what the first look found. Launches one wallet can empty are nearly all gone within the day, so they are a
// count. With none to list, the page is the earlier one: the launches no check flagged.
export function boardPage({ board, rows, cant = [], ctx }) {
  if (!cant.length) return boardPageFlags({ board, rows, ctx });
  const FIRST = 12, keep = board.keep ?? 0.5;
  const lost = cant.filter((r) => r.k !== null && r.k !== undefined && r.k < keep), list = cant.filter((r) => !lost.includes(r));
  const tag = (r) => (!r.f?.length ? (r.s === 'unknown' ? 'Not everything could be read' : 'Passed every check') : `Flag: ${(CHECK_SHORT[r.f[0]] ?? r.f[0]).replace(/^./, (ch) => ch.toLowerCase())}${r.f.length > 1 ? `, and ${r.f.length - 1} more` : ''}`);
  const line = (r) => {
    const o = r.o ? outcomeWords(r.o) : null, k = r.k, hasK = k !== null && k !== undefined;
    // No later reading yet: what the 30-minute look found, or that it hasn't come. A flagged launch has no place of its
    // own for that, so its age says whether the second look is still due.
    const due = (Date.parse(board.exported_at) - Date.parse(r.c)) / 60_000 <= 65;
    const say = o ? o.text : hasK ? (k < keep ? STATUS.gone : k >= 1.05 ? `${k.toFixed(1)}x the money it started with` : `${Math.round(Math.min(1, k) * 100)}% of its money left`) : STATUS[r.g] ?? (due ? STATUS.wait : STATUS.unjudged);
    const small = o?.small ? o.small.split(' · ')[0] : !o && hasK && k >= keep ? 'at minute 30' : '';
    const cls = o ? o.cls : hasK && k < keep ? 'dead' : 'wait';
    return `<a class="lr" href="launch.html?p=${esc(r.p)}"><span class="tok">${avatar(r.n, r.i)}<span><span class="nm"><bdi>${esc(r.n)}</bdi></span><br><span class="meta">${ago(r.c, board.exported_at)}, pool ${usd(r.m)}</span><span class="lr-f${r.f?.length ? ' flag' : ''}">${esc(tag(r))}</span></span></span><span class="lr-o ${cls}">${esc(say)}${small ? `<small>${esc(small)}</small>` : ''}</span></a>`;
  };
  const rest = board.checked - cant.length, later = board.cant_later?.n >= 30 ? board.cant_later : null;
  return `  <main class="view" id="board-page">
    <section id="board">
      <div class="sec-head">
        <h2>Launches</h2>
        <p class="what"><b>${n(cant.length)}</b> of the ${n(board.checked)} launches checked in the last 24 hours are pools nobody can pull the money out of. ${list.length ? `${list.length === cant.length ? (list.length === 1 ? 'Here it is.' : 'Here they are, newest first.') : `${n(list.length)} still had at least half their money at the second look, or haven't had one. Here ${list.length === 1 ? 'it is' : 'they are, newest first'}.`}` : 'Every one of them had lost more than half its money by the second look.'}</p>
        <p class="fresh"><span class="live">Updated ${when(board.exported_at)}</span></p>
      </div>
      ${list.length ? `<div class="lrs">
${list.slice(0, FIRST).map((r) => `        ${line(r)}`).join('\n')}
      </div>
      ${list.length > FIRST ? `<details class="more-rows"><summary>Show ${n(list.length - FIRST)} more</summary><div class="lrs">
${list.slice(FIRST).map((r) => `        ${line(r)}`).join('\n')}
      </div></details>` : ''}` : ''}
      ${lost.length ? `<details class="more-rows"><summary>Show ${n(lost.length)} that had lost more than half by the second look</summary><div class="lrs">
${lost.map((r) => `        ${line(r)}`).join('\n')}
      </div></details>` : ''}
      <p class="caveat">Not a buy signal. Nobody can pull these pools, but most are sold down all the same. ${later ? `Before today, ${n(later.k)} of the ${n(later.n)} that still had half their money at the second look were trading a day later.` : 'Most new tokens lose their money, flagged or not.'}</p>
      <p class="boardnote">${rest > 0 ? `The other ${n(rest)} ${rest === 1 ? 'launch isn\'t' : 'launches aren\'t'} listed: one wallet could empty ${rest === 1 ? 'it' : 'them'}, or that couldn't be read. ` : ''}Paste any token at the top to look one up. Pool data: ${CG}.</p>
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

// ---------- an address on the site that names nothing. A file host with no such page answers with the landing
// page instead, for every path there is, the live server's included.
export function notFoundShell() {
  return `  <main class="view" id="notfound">
    <div class="sec-head">
      <h2>There's no page here.</h2>
      <p class="what">The address may be mistyped, or the page may have been taken down. A launch's page stays up for two days, or longer if the launch wasn't flagged.</p>
    </div>
    <p><a class="btn" href="index.html">Go to the front page</a></p>
  </main>`;
}

// ---------- a wallet (filled in by app.js from the site's own server). Only built when there is a server to ask.
export function walletShell() {
  return `  <main class="view" id="wallet">
    <div class="sec-head">
      <h2>Check a wallet</h2>
      <p class="what">Paste a Solana wallet address. You'll see which of its tokens were flagged at launch, and how they ended.</p>
    </div>
    <form class="lookup" id="walletform"><input id="walletinput" type="text" aria-label="Wallet address" autocomplete="off" spellcheck="false" placeholder="Paste a wallet address"><button class="btn" type="submit">Check it</button></form>
    <p class="lookup-note" id="wallet-note" role="status">Only public balances are read. Nothing is connected or signed.</p>
    <div id="wallet-out"></div>
    <noscript><p class="caveat">This page is drawn by a script, and scripts are off in this browser.</p></noscript>
  </main>`;
}

// ---------- page 3: the report card. A dashboard: a chart and a few big numbers say what the record shows, and
// each section has a short heading and at most one short line. Every definition, caveat and count behind a figure is
// in one folded panel at the end, with the full tables beside it.
const HORIZON_COL = { h1: '1 hour', h6: '6 hours', h24: '1 day', d3: '3 days', d7: '7 days' };
const HORIZON_AT = { h1: 'at one hour', h6: 'at six hours', h24: 'at a day', d3: 'at three days', d7: 'at seven days' };
const list = (xs) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}` : xs[0] ?? '');
const day = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`; };
const range = (s) => `likely ${(s.lo * 100).toFixed(0)}–${pct(s.hi)}`;

// One share in the full table: the share, a small bar, the range it likely lies in (the thin line), and its count.
const mxCell = (t, cls, col) => {
  const s = t?.standing;
  if (!t || !t.n) return `<td role="cell" data-h="${col}"><span class="mx-none">none</span></td>`;
  if (!s || !s.n) return `<td role="cell" data-h="${col}"><span class="mx-none">not graded yet</span></td>`;
  return `<td role="cell" data-h="${col}"><b class="mx-v">${pct(s.rate)}</b><span class="mx-bar" aria-hidden="true"><i class="${cls}" style="width:${Math.max(1.5, s.rate * 100).toFixed(1)}%"></i><u style="left:${(s.lo * 100).toFixed(1)}%; width:${Math.max(1, (s.hi - s.lo) * 100).toFixed(1)}%"></u></span><span class="mx-n">${n(s.k)} of ${n(s.n)}<span class="mx-r">${range(s)}</span></span></td>`;
};
// The roles are said outright: the phone layout turns the rows into grids, and some browsers then stop reading it as a table.
const mxTable = (cols, rows, foot = '') => `<table class="mx" role="table" style="--cols:${Math.max(1, cols.length)}">
        <thead role="rowgroup"><tr role="row"><td role="cell"></td>${cols.map((h) => `<th role="columnheader" scope="col">${HORIZON_COL[h]}</th>`).join('')}</tr></thead>
        <tbody role="rowgroup">
${rows.map(([label, cls, cell]) => `          <tr role="row"${cls === 'all' ? ' class="mx-all"' : ''}><th role="rowheader" scope="row">${label}</th>${cols.map((h) => mxCell(cell(h), cls, HORIZON_COL[h])).join('')}</tr>`).join('\n')}
        </tbody>${foot}
      </table>`;
// A section whose body is folded away. Its heading stays a heading, outside the control that opens it.
const fold = (title, body, id, open) => `<section class="figure fold" id="${id}">
      <div class="fold-head"><h3>${title}</h3>
      <details>
        <summary>${open}</summary>
        <div class="fold-body">
${body}
        </div>
      </details></div>
    </section>`;

const CHECK_SHORT = {
  liquidity_pullable: 'Money can be pulled out', curve_holders: 'One wallet bought the sale', linked_buyers: 'First buyers are one group', copy: 'Copies an earlier name',
  early_buyers: 'Early buyers hold too much', creator_bought: 'Creator bought in', copy_paste_buyers: 'Wallets bought identical amounts',
  mint_freeze: 'Can mint more or freeze wallets', real_money: 'Too little real money',
};
// Each check: still standing after failing it (square) and after passing it (dot), and the two shares. Counts are
// kept for screen readers and in the full tables.
function checkRows(card) {
  return Object.entries(CHECK_SHORT).map(([key, title]) => {
    const c = card.checks?.[key];
    const f = c?.fail?.standing, p = c?.pass?.standing;
    const both = !!(f?.n && p?.n);
    const dot = (s, cls) => (s?.n ? `<span class="rc-dot ${cls}" style="left:${(s.rate * 100).toFixed(1)}%"></span>` : '');
    const link = both ? `<span class="rc-link" style="left:${(Math.min(f.rate, p.rate) * 100).toFixed(1)}%; width:${(Math.abs(p.rate - f.rate) * 100).toFixed(1)}%"></span>` : '';
    // Said only when the two likely ranges don't overlap: launches that failed it lasted more often, beyond chance.
    const wrong = both && f.lo > p.hi;
    const val = (s, cls, word) => `<span class="cv ${cls}">${s?.n ? pct(s.rate) : '–'}<span class="vh"> ${word}${s?.n ? `, ${n(s.k)} of ${n(s.n)}` : ', none graded'}</span></span>`;
    return `<div class="ck"><span class="ck-name">${title}${wrong ? ' <span class="grade wrong">backwards so far</span>' : ''}</span>
          <span class="ck-track" aria-hidden="true">${link}${dot(f, 'fail')}${dot(p, 'pass')}</span>${val(f, 'fail', 'standing after failing it')}${val(p, 'pass', 'after passing it')}</div>`;
  }).join('\n');
}
// How they ended: one bar and its key.
const ENDS = [['emptied', 'Pool emptied', 'var(--stop)'], ['pulled', 'Half pulled out', 'var(--s-early)'], ['dumped', 'Price down 80%+', 'var(--s-pool)'], ['delisted', 'Dropped from CoinGecko', 'var(--muted)'],
  ['quiet', 'Gone quiet', 'var(--neutral-bar)'], ['unknown', 'Couldn\'t grade', 'var(--hair)'], ['standing', 'Still standing', 'var(--s-price)']];
function endings(card) {
  const cl = card.all.classes ?? {}, g = card.all.graded || 0;
  if (!g) return '';
  const parts = ENDS.map(([k, label, color]) => ({ label, color, v: k === 'delisted' ? card.all.delisted ?? cl[k] ?? 0 : cl[k] ?? 0 })).filter((x) => x.v > 0);
  return `<section id="ended">
      <div class="funnel" role="img" aria-label="${parts.map((x) => `${x.label}: ${x.v}`).join(', ')}">${parts.map((x) => `<i style="flex:${x.v}; background:${x.color}"></i>`).join('')}</div>
      <div class="funnel-key">${parts.map((x) => `<span><i style="background:${x.color}"></i>${x.label} <b>${n(x.v)}</b></span>`).join('')}</div>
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
  return blocks ? `      <h4 class="fold-h">Figures other tools show</h4>
      <div class="std-grid">${blocks}</div>
      <p class="fignote">Scores and holder figures: ${CG}. Grading by Launch Replay.</p>` : '';
}

// The judge: a language model's call on launches still standing at day three, set beside a plain rule on the money,
// and graded at day seven. Until a day-seven reading is in, it shows the calls and claims nothing.
const JUDGE_WORDS = { weak: 'Weak', unclear: 'Unclear', holding_up: 'Holding up' };
const MODEL_NAMES = { 'claude-sonnet-5-5': 'Claude Sonnet 5.5', 'claude-haiku-5-5': 'Claude Haiku 5.5', 'claude-opus-5-5': 'Claude Opus 5.5' };
const KINDS = ['weak', 'unclear', 'holding_up'];
export function reportPage({ card, newest, others, recent, ctx, judge = null, claims = null, gap = null, checks = [] }) {
  if (!card) return `  <main class="view"><div class="sec-head"><h2>Report card</h2><p class="what">Nothing graded yet. The first grades come an hour after a launch.</p></div></main>`;
  const limit = ctx.cfg.screener.earlyBuyersMaxShare;
  const hs = Object.keys(card.horizons), graded = hs.filter((h) => card.horizons[h].all.graded);
  const later = hs.filter((h) => !card.horizons[h].all.graded).map((h) => HORIZON_WORDS[h].replace(' later', ''));
  const main = card.horizons.h1?.all.graded ? card.horizons.h1 : card.horizons[graded[0] ?? hs[0]];
  const mainH = main.horizon;
  const firm = (s) => s?.n >= 30;
  // The page speaks of one reading: six hours when both groups have 30 or more graded there, else the first reading.
  const fl6 = card.horizons.h6?.by_result?.flagged?.standing, ps6 = card.horizons.h6?.by_result?.passed?.standing;
  const H = firm(fl6) && firm(ps6) ? 'h6' : mainH, hc = card.horizons[H];
  const within = { h1: 'within an hour', h6: 'within 6 hours', h24: 'within a day', d3: 'within 3 days', d7: 'within 7 days' }[H];
  const fl = hc.by_result?.flagged?.standing, ps = hc.by_result?.passed?.standing;
  const died = (s) => ({ k: s.n - s.k, n: s.n, rate: 1 - s.rate });

  // ---- three numbers
  const pulls = main.pulls, med = pulls?.minutes_to_first_pull?.median ?? pulls?.minutes_to_first_pull?.p50 ?? null;
  // Each tile carries a small picture of its number: twenty squares, one for every 5% (filled = died), or for the lead
  // time a flag mark, a gap and the pull. The number and its count stay in the text; the picture is hidden from readers.
  const tile = (label, value, sub, cls = '', pic = '') => `<div class="tile ${cls}"><span class="tlab">${label}</span><b>${value}</b><span class="ts">${sub}</span>${pic}</div>`;
  const squares = (rate) => { const k = rate >= 1 ? 20 : rate <= 0 ? 0 : Math.min(19, Math.max(1, Math.round(rate * 20))); return `<span class="tv sq" aria-hidden="true">${'<i class="on"></i>'.repeat(k)}${'<i></i>'.repeat(20 - k)}</span>`; };
  const leadPic = `<span class="tv lead" aria-hidden="true"><span class="lp-f">Flag</span><span class="lp-ln"></span><span class="lp-p">Money out</span></span>`;
  const split = claims?.split && claims.split.can_n >= 30 && claims.split.cant_n >= 30 ? claims.split : null;
  // A day on, the launches one wallet can empty are nearly all gone, so the card leads with the ones nobody can: how
  // many were still trading, and what those had in common. Without a day of outcomes on both sides it leads as before.
  const dayOn = claims?.day && claims.day.can.n >= 30 && claims.day.cant.n >= 30 ? claims.day : null;
  const share = (g) => (g.n ? g.k / g.n : 0), few = (g) => (share(g) < 0.01 && g.k > 0 ? 'Under 1%' : pct(share(g)));
  const dayTiles = dayOn ? [
    tile('Launches one wallet could empty, still trading a day later', few(dayOn.can), `${n(dayOn.can.k)} of ${n(dayOn.can.n)}`, 'stop', squares(share(dayOn.can))),
    tile('Launches nobody could pull, still trading a day later', few(dayOn.cant), `${n(dayOn.cant.k)} of ${n(dayOn.cant.n)}. ${n(dayOn.cant_gone)} had lost their money`, 'ok', squares(share(dayOn.cant))),
    dayOn.kept.n >= 30 && dayOn.lost.n >= 30 ? tile('Of those, the ones that still had half their money at the second look', few(dayOn.kept), `${n(dayOn.kept.k)} of ${n(dayOn.kept.n)}. Had lost more than half: ${n(dayOn.lost.k)} of ${n(dayOn.lost.n)}`, 'ok', squares(share(dayOn.kept))) : '',
  ].filter(Boolean) : null;
  const lastRows = dayOn ? [[dayOn.never_flagged, 'Not flagged at either look, and still had half its money at the second look'], [dayOn.kept, 'Still had half its money at the second look'], [dayOn.passed, 'Passed every check at the first look'],
    [dayOn.flagged, 'Flagged at the first look'], [dayOn.other_held, 'One wallet, not the creator, left the launchpad sale with a big share'], [dayOn.lost, 'Had lost more than half its money by the second look']].filter(([g]) => g && g.n >= 30).sort((a, b) => share(b[0]) - share(a[0])) : [];
  const lasts = lastRows.length >= 3 ? `<section class="figure" id="lasts">
      <h3>Launches nobody could pull, a day later</h3>
      <p class="fsub">How many of each kind were still trading a day after the pool opened. ${few(dayOn.cant)} of all of them were.</p>
      <div class="fg-list">${lastRows.map(([g, label]) => `<div class="fg ok"><span class="fg-name">${label}</span><span class="fg-bar" aria-hidden="true"><i style="width:${(share(g) * 100).toFixed(1)}%"></i></span><span class="fg-v"><b>${few(g)}</b><span class="fg-n">${n(g.k)} of ${n(g.n)}</span></span></div>`).join('')}</div>
      <p class="fignote">Nobody can pull these pools, because their liquidity is burned or locked for good. They can still be sold down, and most are. Each line is something read at the first look or the second look, about half an hour in; a launch can be on several lines. Losing half the money that early mostly is the ending, seen early. The lines were picked after looking at this record, so they describe it. Not a buy signal.</p>
    </section>` : '';
  const oldTiles = [
    fl?.n ? tile(`Flagged launches that died ${within}`, pct(died(fl).rate), `${n(died(fl).k)} of ${n(fl.n)}`, 'stop', squares(died(fl).rate)) : '',
    ps?.n ? tile(`Launches with no red flags that died ${within}`, pct(died(ps).rate), `${n(died(ps).k)} of ${n(ps.n)}${firm(ps) ? '' : ', too few to go on yet'}`, 'ok', squares(died(ps).rate)) : '',
    // the third number is the comparison the first two can't give: the one check a pull depends on, on the side that passed it
    split ? tile('Money taken out, where no single wallet could take it', pct(split.cant_pulled / split.cant_n), `${n(split.cant_pulled)} of ${n(split.cant_n)}. Where one wallet could: ${n(split.can_pulled)} of ${n(split.can_n)}`, '', squares(split.cant_pulled / split.cant_n))
      : claims?.flagged_first >= 30 && claims.lead_median !== null ? tile('How far ahead of a money pull the flag came', `${Math.max(1, Math.round(claims.lead_median))} min`, `median, over the ${n(claims.flagged_first)} pulls where the flag came first`, '', leadPic) : '',
  ].filter(Boolean);
  // With a day of outcomes the three tiles are about who is still trading; the flag figures move to the line under them.
  const tiles = dayTiles ?? oldTiles;
  const flagLine = dayTiles && fl?.n ? `<p class="define"><b>The flags, under checks ${esc(card.version)}, ${within}:</b> ${pct(died(fl).rate)} of flagged launches had died (${n(died(fl).k)} of ${n(fl.n)})${ps?.n ? `, and ${pct(died(ps).rate)} of launches with no red flags (${n(died(ps).k)} of ${n(ps.n)})` : ''}. Died includes gone quiet and a price down 80%.${split ? ` <b>Every version of the checks:</b> the money was taken out of ${n(split.can_pulled)} of the ${n(split.can_n)} launches one wallet could empty, and of ${n(split.cant_pulled)} of the ${n(split.cant_n)} whose liquidity was burned or locked, where nobody can.` : ''}</p>` : '';

  // ---- each flag: how many of the launches it caught died. Only flags with 30 or more caught and graded.
  const rows = Object.entries(CHECK_SHORT).map(([key, title]) => ({ title, s: hc.checks?.[key]?.fail?.standing })).filter((r) => firm(r.s))
    .map((r) => ({ ...r, d: died(r.s) })).sort((a, b) => b.d.rate - a.d.rate);
  const bar = (title, d, cls) => `<div class="fg ${cls}"><span class="fg-name">${title}</span><span class="fg-bar" aria-hidden="true"><i style="width:${(d.rate * 100).toFixed(1)}%"></i></span><span class="fg-v"><b>${pct(d.rate)}</b><span class="fg-n">${n(d.k)} of ${n(d.n)}</span></span></div>`;
  const flags = rows.length ? `<section class="figure" id="flags">
      <h3>When a flag shows up</h3>
      <p class="fsub">How many of those launches died ${within}.</p>
      <div class="fg-list">
${rows.map((r) => `        ${bar(r.title, r.d, 'stop')}`).join('\n')}
        ${ps?.n ? bar('No red flags at all', died(ps), 'ok') : ''}
      </div>
    </section>` : '';

  // ---- the judge, in a line; its calls folded
  const jGraded = judge ? KINDS.reduce((s, k) => s + judge.judge[k].graded, 0) : 0;
  const jRows = Array.isArray(judge?.rows) ? judge.rows : [];
  const jLine = (g) => KINDS.map((k) => `<div class="std-row"><span>${JUDGE_WORDS[k]}</span><span class="r">${n(g[k].n)}</span><span class="r">${g[k].graded ? `${n(g[k].standing)} of ${n(g[k].graded)}` : 'none yet'}</span></div>`).join('');
  const jTables = judge ? `<div class="std-grid two">
        <div class="std"><h4>The judge</h4><div class="std-row hd"><span></span><span class="r">Calls</span><span class="r">Standing at day 7</span></div>${jLine(judge.judge)}</div>
        <div class="std"><h4>Money alone</h4><div class="std-row hd"><span></span><span class="r">Calls</span><span class="r">Standing at day 7</span></div>${jLine(judge.rule)}</div>
      </div>` : '';
  const jList = jRows.length ? `<details class="sub-fold"><summary>${jRows.length < judge.n ? `The latest ${n(jRows.length)} calls` : `Every call so far (${n(jRows.length)})`}</summary>
      <div class="jlist">
        <div class="jrow hd"><span>Launch</span><span>The judge</span><span>Money alone</span><span>At day 7</span></div>
${jRows.map((r) => `        <a class="jrow" href="launch.html?p=${esc(r.p)}"><span class="tok">${avatar(r.n, r.i)}<span class="nm"><bdi>${esc(r.n)}</bdi></span></span><span><small class="lbl">The judge</small>${JUDGE_WORDS[r.call] ?? ''}</span><span><small class="lbl">Money alone</small>${JUDGE_WORDS[r.rule] ?? 'Not read'}</span><span><small class="lbl">At day 7</small>${r.d7 ? esc(outcomeWords(r.d7).text) : 'Not yet'}</span></a>`).join('\n')}
      </div></details>` : '';
  const judgeCard = judge ? `<section class="figure" id="judge">
      <h3>The AI judge</h3>
      <p class="fsub">${judge.models.map((m) => esc(MODEL_NAMES[m] ?? m)).join(' and ')} read ${n(judge.n)} launches that lasted 3 days and said how each will stand at day 7. ${jGraded ? `${n(jGraded)} ${jGraded === 1 ? "has" : "have"} reached day 7.` : 'None has reached day 7 yet.'}</p>
      ${jGraded ? jTables : `<div class="jcount">${KINDS.map((k) => `<span><b>${n(judge.judge[k].n)}</b> ${JUDGE_WORDS[k].toLowerCase()}</span>`).join('')}</div>`}
      ${jList}
    </section>` : '';

  // ---- everything said about the figures, and every figure, folded
  const noGrade = graded.filter((h) => card.horizons[h].all.unknown).map((h) => `${n(card.horizons[h].all.unknown)} ${HORIZON_AT[h]}`);
  const tooLate = graded.filter((h) => card.horizons[h].all.missed).map((h) => `${n(card.horizons[h].all.missed)} ${HORIZON_AT[h]}`);
  const lateN = Math.max(0, ...graded.map((h) => card.horizons[h].left_out?.late_first_looks?.n ?? 0));
  const right = graded.filter((h) => card.horizons[h].set_right), rightN = right.reduce((s, h) => s + card.horizons[h].set_right, 0);
  const maker = pulls?.by_the_pool_maker;
  const lp = hc.launchpad, lpF = lp?.flagged, lpP = lp?.passed;
  const notes = [
    noGrade.length ? `Couldn't be graded: ${list(noGrade)}.` : '',
    tooLate.length ? `Read too late to count: ${list(tooLate)}.` : '',
    lateN ? `${n(lateN)} launch${lateN === 1 ? ' reached late isn\'t' : 'es reached late aren\'t'} counted.` : '',
    later.length ? `No grades yet for ${later.length > 1 ? `${later.slice(0, -1).join(', ')} or ${later[later.length - 1]}` : later[0]}.` : '',
    rightN ? `${n(rightN)} grade${rightN === 1 ? ' was' : 's were'} set right from Launch Replay's own Solana reads: the money had already left the pool, and CoinGecko's figure for it hadn't moved.` : '',
  ].filter(Boolean);
  const how = `      <p><b>Flagged</b> means at least one check failed at the first look, a few minutes after the pool opened. <b>No red flags</b> means every check passed. A launch where a check couldn't be read is in neither group.</p>
      <p><b>Died</b> means it was no longer still standing. <b>Still standing:</b> kept over a tenth of its money, nobody pulled half, price above a fifth of the start, and at least five trades in the last hour. These thresholds were set before anything was graded and haven't changed.</p>
      ${claims?.quiet?.n >= 30 ? `<p><b>Gone quiet isn't always the end.</b> A launch with under five trades in the last hour counts as died at that reading. Of the ${n(claims.quiet.n)} that had gone quiet at six hours and have a reading a day on, ${n(claims.quiet.back)} were trading again by then.</p>` : ''}
      ${lpF?.n && lpP?.n ? `<p><b>Like for like.</b> Most flagged launches are pools one wallet can empty, and nearly all of those die. Every launch with no red flags came off a launchpad sale. Among launchpad launches only, ${pct(1 - lpF.rate)} of flagged ones died ${within} (${n(lpF.n - lpF.k)} of ${n(lpF.n)}), against ${pct(1 - lpP.rate)} with no red flags. ${lpP.lo > lpF.hi ? 'That gap is bigger than chance alone would give.' : 'That gap could still be chance.'}</p>` : ''}
      ${pulls?.n ? `<p><b>Money pulls.</b> Someone took out half or more of the money in ${n(pulls.n)} of the ${n(main.all.graded)} launches graded ${HORIZON_AT[mainH]}.${med !== null && pulls.timed ? ` Of the ${n(pulls.timed)} with a known time, half came within ${Math.ceil(med)} minutes.` : ''}${maker?.n ? (maker.k === maker.n ? ` The pool's creator did it in ${n(maker.k)}${pulls.n > maker.n ? `; for the other ${n(pulls.n - maker.n)} the record can't tell who` : ''}.` : ` The pool's creator did it in ${n(maker.k)} of the ${n(maker.n)} that could be traced.`) : ''}</p>` : ''}
      ${notes.length ? `<p>${notes.join(' ')}</p>` : ''}
      <p>Checks ${esc(card.version)}: ${n(card.looks)} launches, ${when(card.from)} to ${when(card.to)}.${newest && newest !== card ? ` Checks ${esc(newest.version)} are newer, but nothing they looked at is old enough to grade.` : ''}${others.length ? ` Other versions: ${others.map((o) => `<a href="${esc(o.file)}">${esc(o.version)}</a> (${n(o.graded)} graded)`).join(', ')}.` : ''}</p>`;
  const numbers = !graded.length ? '' : `      <h4 class="fold-h">Still standing, by first reading</h4>
      <div id="standing">
      ${mxTable(graded, [[CALLS.flagged, 'stop', (h) => card.horizons[h].by_result?.flagged], [CALLS.unknown, 'unk', (h) => card.horizons[h].by_result?.unknown],
    [CALLS.passed, 'ok', (h) => card.horizons[h].by_result?.passed], ['All launches', 'all', (h) => card.horizons[h].all]],
    `\n        <tfoot role="rowgroup"><tr role="row"><th role="rowheader" scope="row">Too new to grade yet</th>${graded.map((h) => `<td role="cell" data-h="${HORIZON_COL[h]}"><span class="mx-n">${n(card.horizons[h].all.waiting ?? 0)}</span></td>`).join('')}</tr></tfoot>`)}
      </div>
      <h4 class="fold-h">How they ended, ${HORIZON_WORDS[mainH]}</h4>
${endings(main)}
      <h4 class="fold-h">Each check, failed against passed, ${HORIZON_WORDS[mainH]}</h4>
      <div class="sv-key"><span><i class="stop sq"></i>failed it</span><span><i class="ok"></i>passed it</span><span class="sv-what">share still standing</span></div>
      <div class="ck-list">
${checkRows(main)}
      </div>
${standardRows(main)}`;
  return `  <main class="view report">
    <div class="sec-head">
      <h2>Report card</h2>
      <p class="what">What happened to new launches after their first check. ${n(card.looks)} had it under checks ${esc(card.version)}.${claims ? ' The three counts below take in every version of the checks.' : ''}</p>
      <p class="fresh"><span class="live">Updated ${when(ctx.exported_at)}</span></p>
    </div>
    ${tiles.length ? `<div class="tiles three">${tiles.join('')}</div>
    ${dayTiles ? `<p class="define">The three numbers count every launch on record that is a day old, whichever version of the checks looked at it. <b>Still trading:</b> kept over a tenth of its money, price above a fifth of the start, and at least five trades in the last hour. <b>Empty</b> or <b>pull:</b> take half or more of the money out of the pool.</p>
    ${flagLine}` : `<p class="define"><b>Flagged:</b> a check failed at launch. <b>Died:</b> most of the money left, the price fell 80% or more, or trading slowed to under five trades an hour.</p>`}` : '<p class="lede">Nothing these checks looked at is old enough to grade yet. The first grades come an hour after a launch.</p>'}
    ${lasts}
    ${flags}
    ${fold('How this is graded', how + (checks.length ? `
      <h4 class="fold-h">The nine checks</h4>
      <ol class="steps">
${checks.map(([q, a, src]) => `        <li><span class="dotk">?</span><span><b class="whatk">${esc(q)}</b><br>${esc(a)}<br><code>${esc(src)}</code></span></li>`).join('\n')}
      </ol>
      <p>A check that can't be read never counts as clean. Pools that open with ${usd(ctx.cfg.floorUsd)} or more are checked, and so are PumpSwap pools that come from a launchpad sale with ${usd(ctx.cfg.graduateFloorUsd ?? 1000).replace('.0k', 'k')} or more.</p>` : ''), 'how', 'Read')}
    ${numbers ? fold('All the numbers', numbers + (claims ? `
${claimsSection(claims, ctx)}` : '') + (gap ? `
${gapSection(gap)}` : ''), 'numbers', 'Show') : ''}
    ${recent.length ? fold('Latest graded launches', `      <div class="board flat"><div id="graded-rows">
${recent.map((r) => launchRow(r, limit)).join('\n')}
      </div></div>`, 'graded', `Show ${n(recent.length)}`) : ''}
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
    <p class="boardnote">Not financial advice.</p>
  </main>`;
}
