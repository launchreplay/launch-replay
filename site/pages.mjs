// The pages, as plain template strings. Everything shown comes in as data from build.mjs.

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
  if (c === 'quiet') return { cls: 'quiet', text: kept ?? 'Gone quiet', small: `${at} · trading has stopped` };
  if (c === 'standing') return { cls: 'alive', text: kept ?? 'Still trading', small: `${at} · still trading` };
  if (c === 'unknown') return { cls: 'wait', text: 'Couldn\'t grade', small: at };
  return { cls: 'wait', text: 'Not graded', small: at };
}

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
<body${single ? ' data-single="1"' : ''}>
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
${single ? `<script>${single.js}</script>` : '<script src="assets/app.js" defer></script>'}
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
const outCell = (r) => { const o = outcomeWords(r.o); return `<span class="out ${o.cls}">${o.text}<small>${esc(o.small)}</small></span>`; };
// Token pictures are taken from the market-data provider's own image hosts and nowhere else. Anything that is not a
// plain https address on one of them is dropped, and the letter shows instead.
const IMAGE_HOSTS = new Set(['assets.geckoterminal.com', 'coin-images.coingecko.com']);
export function safeTokenImage(u) {
  if (typeof u !== 'string' || !u || u.length > 300) return null;
  let url;
  try { url = new URL(u); } catch { return null; }
  if (url.protocol !== 'https:' || !IMAGE_HOSTS.has(url.hostname) || url.username || url.password || url.port) return null;
  if (!/^\/[\w\-./~]+$/.test(url.pathname) || /missing/i.test(url.pathname)) return null;
  return `https://${url.hostname}${url.pathname}`;
}
// The round badge for a token: its first letter, with its picture over it when there is one.
export const avatar = (name, img) => `<span class="av">${esc(String(name || '?').trim().charAt(0).toUpperCase())}${img ? `<img class="ti" src="${esc(img)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer">` : ''}</span>`;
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
export const launchRow = (r, limit, hidden = false, brief = false) => `<a class="lrow${brief ? ' brief' : ''}" href="launch.html?p=${esc(r.p)}" data-s="${esc(r.g ?? r.s)}"${hidden ? ' hidden' : ''}>
  <span class="tok">${avatar(r.n, r.i)}<span><span class="nm">${esc(r.n)}</span><br><span class="meta">${when(r.c)}${r.x > 1 ? ` · 1 of ${r.x} with this name` : ''}</span></span></span>
  ${sparkCell(r.q)}${brief ? '' : `
  <span class="money"><small class="lbl">In the pool</small>${usd(r.m)}</span>
  ${ebCell(r, limit)}`}
  ${outCell(r)}
  <span class="call">${callCell(r)}</span>
  <span class="chev" aria-hidden="true">›</span>
</a>`;

// The opening frame shows one real launch. With the first hour's candles it draws the price; without them it draws
// the money in the pool at the times we looked, dashed, because we did not see the pool in between.
function heroFrame(h) {
  if (!h) return '';
  const HMIN = { h1: 60, h6: 360, h24: 1440, d3: 4320, d7: 10080 };
  const looks = [];
  for (const l of h.looks) if (l.money !== null && l.min !== null) looks.push({ min: l.min, usd: l.money });
  for (const o of h.outcomes) if (o.money !== null && o.class !== 'missed') looks.push({ min: HMIN[o.horizon], usd: o.money, end: o });
  const upTo = looks.filter((p) => p.min <= 61);
  const first = upTo[0] ?? null, last = upTo[upTo.length - 1] ?? null;
  const lost = first && last && last !== first && last.usd < first.usd ? 1 - last.usd / first.usd : null;
  const pull = h.outcomes.find((o) => o.pulls?.first_remove_min !== null && o.pulls?.first_remove_min !== undefined)?.pulls ?? null;
  const pullAt = pull && pull.first_remove_min > 0 && pull.first_remove_min < 60 ? pull.first_remove_min : null;
  const flagMin = Math.max(1, Math.round(h.flagged_min));
  const said = `${esc(tidy(h.why ?? 'It failed a check'))}.`
    + (pull ? ` Money started leaving the pool at minute ${Math.max(1, Math.round(pull.first_remove_min))}.` : '')
    + (lost !== null ? ` ${last.end?.horizon === 'h1' ? 'An hour in' : `By minute ${Math.round(last.min)}`}, ${lost > 0.995 ? 'all' : pct(lost)} of the money was gone.` : '');
  const W = 520, H = 170, x = (m) => 14 + (Math.min(60, Math.max(0, m)) / 60) * (W - 28);
  const frame = (sub, plot, note) => `<div class="frame" id="frame">
        <div class="f-head">
          ${avatar(h.name, h.image)}
          <span class="who"><b>Example: ${esc(h.name)}</b><small>${sub}</small></span>
          <span class="pill flag at" style="--at: 0.3s">Flagged at minute ${flagMin}</span>
        </div>
        <p class="f-say">${said}</p>
        <div class="f-plot">${plot}</div>
        <p class="f-key">${note}</p>
        <div class="f-foot">
          <a class="btn quiet" href="launch.html?p=${esc(h.pool)}">Open this launch</a>
          <span class="credit">Pool data: ${CG}</span>
        </div>
      </div>`;
  const at = (m) => (0.3 + (Math.min(60, Math.max(0, m)) / 60) * 3.1).toFixed(2);
  const pullTick = pullAt !== null ? `<line x1="${x(pullAt).toFixed(1)}" x2="${x(pullAt).toFixed(1)}" y1="${H - 22}" y2="${H}" style="stroke: var(--stop); stroke-width: 2" vector-effect="non-scaling-stroke"></line>` : '';

  // With candles: the closing price of each minute that had a trade, against the opening price of the first of them.
  // Between two trades the price did not move, so the line holds level and then steps.
  const createdSec = Date.parse(h.created_at) / 1000;
  // A trade in a pool that has already been emptied prints a price that means nothing, so the line stops at the removal.
  const cs = ((h.candles ?? []).find((c) => c.series === 'm1')?.rows ?? []).map((r) => ({ m: (r[0] - createdSec) / 60, o: r[1], c: r[2] })).filter((p) => Number.isFinite(p.m) && p.o > 0 && p.c > 0 && p.m >= -1 && p.m <= 61 && (pullAt === null || p.m < pullAt));
  if (cs.length >= 3) {
    // 1x is the first trade. When the first minute's own move is huge (a pool that opens far from its price), 1x is the
    // price after that minute, so the multiples on the chart stay ones a reader can use.
    const jump = cs[0].c / cs[0].o, late = jump > 20 || jump < 0.05;
    const base = late ? cs[0].c : cs[0].o, top = Math.max(base, ...cs.map((p) => p.c)) * 1.12, y = (c) => H - 12 - (c / top) * (H - 40);
    let line = `M${x(cs[0].m).toFixed(1)} ${y(base).toFixed(1)} L${x(cs[0].m).toFixed(1)} ${y(cs[0].c).toFixed(1)}`;
    for (let i = 1; i < cs.length; i++) line += ` L${x(cs[i].m).toFixed(1)} ${y(cs[i - 1].c).toFixed(1)} L${x(cs[i].m).toFixed(1)} ${y(cs[i].c).toFixed(1)}`;
    const peak = cs.reduce((a, b) => (b.c > a.c ? b : a)), end = cs[cs.length - 1];
    // The flag sits at the minute we flagged it, at the last price traded by then.
    const before = cs.filter((p) => p.m <= h.flagged_min);
    const flagY = y(before.length ? before[before.length - 1].c : base);
    const times = (v) => { const k = v / base; return k < 0.01 ? 'under 0.01x' : `${k.toFixed(k >= 10 ? 0 : k >= 1 ? 1 : 2)}x`; };
    const baseSay = late ? '1x is its price after the first minute.' : cs[0].m <= 1.5 ? '1x is its first trade.' : `1x is its price at minute ${Math.round(cs[0].m)}.`;
    const plot = `
          <svg class="f-draw" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Price of ${esc(h.name)} over its first hour: a peak of ${times(peak.c)} at minute ${Math.round(peak.m)}, and ${times(end.c)} at minute ${Math.round(end.m)}. ${baseSay}">
            <defs><linearGradient id="f-grad" x1="0" y1="0" x2="0" y2="1"><stop offset="0" style="stop-color: var(--s-price); stop-opacity: 0.3"></stop><stop offset="1" style="stop-color: var(--s-price); stop-opacity: 0.02"></stop></linearGradient></defs>
            <path d="${line} L${x(end.m).toFixed(1)} ${H} L${x(cs[0].m).toFixed(1)} ${H} Z" fill="url(#f-grad)"></path><path d="${line}" class="f-line"></path>${pullTick}
          </svg>
          <span class="f-mark" style="left:${(x(h.flagged_min) / W * 100).toFixed(1)}%; top:${(flagY / H * 100).toFixed(1)}%; --at:${at(h.flagged_min)}s"></span>
          <span class="f-note" style="left:${Math.min(82, Math.max(18, x(peak.m) / W * 100)).toFixed(1)}%; top:${Math.max(16, y(peak.c) / H * 100 - 4).toFixed(1)}%; --at:${at(peak.m)}s"${pullAt !== null ? ' hidden' : ''}>Peak, ${times(peak.c)}</span>
          <span class="f-note stop" style="left:${Math.min(86, Math.max(14, x(end.m) / W * 100 - 4)).toFixed(1)}%; top:${Math.max(18, y(end.c) / H * 100 - 6).toFixed(1)}%; --at: 3.4s">${pullAt !== null ? `Money taken out, minute ${Math.round(pullAt)}` : `${times(end.c)} at minute ${Math.round(end.m)}`}</span>`;
    // When the money was taken out, the chart says so where it happened, and needs no key for multiples.
    return frame('price in its first hour', plot, pullAt !== null ? 'Red dot: flagged.' : `Red dot: flagged. ${baseSay}`);
  }

  // Without candles: the money in the pool at our looks.
  if (upTo.length < 2) return '';
  const top = Math.max(...upTo.map((p) => p.usd)) * 1.15, y = (u) => H - 12 - (u / top) * (H - 40);
  const line = upTo.map((p, i) => `${i ? 'L' : 'M'}${x(p.min).toFixed(1)} ${y(p.usd).toFixed(1)}`).join(' ');
  // Later readings are a share of the money we first saw. In dollars they would carry the SOL price of the first look.
  const lastSay = last.end ? `${pct(last.usd / first.usd)} of it left at minute ${Math.round(last.min)}` : `${usd(last.usd)} at minute ${Math.round(last.min)}`;
  const plot = `
          <svg class="f-draw" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Money in the pool of ${esc(h.name)} at each look in its first hour: ${usd(first.usd)} at minute ${Math.round(first.min)}, then ${esc(lastSay)}">
            <defs><linearGradient id="f-grad" x1="0" y1="0" x2="0" y2="1"><stop offset="0" style="stop-color: var(--s-pool); stop-opacity: 0.3"></stop><stop offset="1" style="stop-color: var(--s-pool); stop-opacity: 0.02"></stop></linearGradient></defs>
            <path d="${line} L${x(last.min).toFixed(1)} ${H} L${x(first.min).toFixed(1)} ${H} Z" fill="url(#f-grad)"></path><path d="${line}" class="f-line pool" stroke-dasharray="5 6"></path>${pullTick}
          </svg>
          ${upTo.map((p, i) => `<span class="f-mark${i === 0 ? '' : ' plain'}" style="left:${(x(p.min) / W * 100).toFixed(1)}%; top:${(y(p.usd) / H * 100).toFixed(1)}%; --at:${at(p.min)}s"></span>`).join('')}
          <span class="f-note" style="left:${Math.min(80, Math.max(20, x(first.min) / W * 100 + 8)).toFixed(1)}%; top:${Math.max(16, y(first.usd) / H * 100 - 5).toFixed(1)}%; --at: 0.5s">${usd(first.usd)} at minute ${Math.round(first.min)}</span>
          <span class="f-note stop" style="left:${Math.min(84, x(last.min) / W * 100 - 6).toFixed(1)}%; top:${Math.max(18, y(last.usd) / H * 100 - 6).toFixed(1)}%; --at: 3.4s">${esc(lastSay)}</span>`;
  return frame('money in its pool, first hour', plot, `${pullAt !== null ? 'Red tick: money leaves the pool. ' : ''}Dashed between looks.`);
}

function tailFigure(tail, floor, unsized = 0) {
  if (tail.length < 5) return '';
  const W = 1000, H = 220, pad = 30, max = tail[0].usd, bw = (W - pad) / tail.length;
  const y = (u) => (u / max) * (H - 24);
  const cls = { passed: 'bar-pass', flagged: 'bar-stop', unknown: 'bar-unk', small: 'bar-small' };
  // Colour is not the only thing telling the groups apart: a launch that passed carries a dot above its bar,
  // and one we could not fully read is drawn as an outline.
  const bars = tail.map((t, i) => `<rect class="tailbar ${cls[t.k] ?? 'bar-small'}" style="transition-delay: ${Math.min(900, i * 3)}ms" x="${(pad + i * bw).toFixed(2)}" y="${(H - Math.max(1, y(t.usd))).toFixed(1)}" width="${Math.max(0.6, bw - (bw > 3 ? 1 : 0.2)).toFixed(2)}" height="${Math.max(1, y(t.usd)).toFixed(1)}"></rect>${t.k === 'passed' ? `<circle class="bar-pass" cx="${(pad + i * bw + bw / 2).toFixed(2)}" cy="${Math.max(5, H - Math.max(1, y(t.usd)) - 7).toFixed(1)}" r="3.2"></circle>` : ''}`).join('');
  const c = (k) => tail.filter((t) => t.k === k).length;
  const fy = H - y(floor);
  return `<section class="figure" id="tailfig">
      <h3>Every new pool, last three hours, biggest first</h3>
      <p class="fsub">One bar per pool. Height is the money in it.</p>
      <svg viewBox="0 0 ${W} ${H + 4}" role="img" aria-label="${tail.length} new pools ranked by the money in them. ${c('passed')} passed every check, ${c('unknown')} couldn't be fully read, ${c('flagged')} were flagged and ${c('small')} weren't checked.">
        <line class="grid-l" x1="${pad}" x2="${W}" y1="${H}" y2="${H}"></line>
        ${bars}
        ${floor < max ? `<line class="floor-l" x1="${pad}" x2="${W}" y1="${fy.toFixed(1)}" y2="${fy.toFixed(1)}"></line>` : ''}
        <text x="0" y="12">${usd(max)}</text><text x="0" y="${H - 2}">$0</text>
      </svg>
      <div class="legend">
        <span><i class="dotkey"></i>No red flags, dot above (${c('passed')})</span>
        <span><i class="outkey"></i>Couldn't check everything, outlined (${c('unknown')})</span>
        <span><i style="background:var(--stop)"></i>Flagged (${c('flagged')})</span>
        <span><i style="background:var(--neutral-bar)"></i>Not checked (${c('small')})</span>
        ${floor < max ? `<span><i class="ln-key"></i>${usd(floor)}: checks start here</span>` : ''}
      </div>
      <p class="fignote">Pools CoinGecko listed with about $5k or more.${unsized ? ` ${n(unsized)} with no money figure aren't drawn.` : ''} ${CG}.</p>
    </section>`;
}

export function aboutChecks(cfg) {
  const s = cfg.screener, p = (v) => `${Math.round(v * 100)}%`;
  return [
    ['Can someone take the money out of the pool?', `Fails if one wallet can take out ${p(s.lpHeldMaxShare)} or more of the pool's money, or already has.`, 'Solana: pool account, positions · CoinGecko: money in and out of the pool'],
    ['Did one wallet buy up the launchpad sale?', `Some tokens sell on a launchpad before they trade freely. Fails if one wallet came out of that sale with ${p(s.curveWalletMaxShare)} or more of all the tokens.`, 'CoinGecko: trades during the launchpad sale'],
    ['Are the first buyers one group?', 'Fails if several of the first buyers got their money from the same wallet.', 'Solana: first transaction of each wallet'],
    ['Is it a copy?', `Fails if another token launched under the same name in the last day, or uses the name and ticker of one of the ${cfg.listedNames?.top ?? 250} biggest coins but CoinGecko doesn't list it as that coin.`, 'CoinGecko: new pools list, biggest coins by market value · Launch Replay\'s own record'],
    ['Do the early buyers hold too much?', `Fails if first-minute buyers still hold more than ${p(s.earlyBuyersMaxShare)} of all the tokens.`, 'CoinGecko: first-minute trades · Solana: balances'],
    ['Did the creator buy their own launch?', 'Fails if the creator bought in the first minute.', 'CoinGecko: token info, first-minute trades'],
    ['Did a batch of wallets buy the same amount?', 'Fails if five or more wallets bought the exact same amount.', 'CoinGecko: first-minute trades'],
    ['Can more tokens be minted, or wallets frozen?', 'Fails if either is still possible.', 'Solana: token account'],
    ['Is there real money in the pool?', `Fails under ${usd(cfg.floorUsd)} if a wallet made the pool, or ${usd(cfg.graduateFloorUsd ?? 1000)} if it came from a launchpad sale.`, 'CoinGecko: pool balances'],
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

// The landing page: what this is, one real example, ten launches, and whether the screening works.
export function landingPage({ board, rows, hero, tail, tailUnsized = 0, checks, teaser, proof = null, ctx }) {
  const limit = ctx.cfg.screener.earlyBuyersMaxShare;
  const frame = heroFrame(hero);
  return `  <main class="view" id="home">
    <section class="hero${frame ? '' : ' solo'}">
      <div class="hero-art" aria-hidden="true"><img class="art-d" src="assets/img/hero-dark.webp" alt="" loading="lazy" decoding="async"><img class="art-l" src="assets/img/hero-light.webp" alt="" loading="lazy" decoding="async"></div>
      <div>
        <h1><span class="rl"><span>Who bought first,</span></span><span class="rl"><span>and are they still holding?</span></span></h1>
        <p class="sub fade" style="--d: 0.3s">Every new Solana token, checked for rug-pull signs two minutes in, then again to see what happened.</p>
        <div class="cta fade" style="--d: 0.42s">
          <a class="btn" href="#latest">See the latest launches</a>
          <a class="btn quiet" href="report-card.html">Does it work?</a>
        </div>
      </div>
      ${frame}
    </section>

    <section id="latest">
      <div class="sec-head">
        <h2>Newest launches that got through</h2>
        <p class="what"><b>${n(board.through)}</b> of <b>${n(board.checked)}</b> launches got through in the last 24 hours. Nothing failed, and at least half the money was still there at the second look.</p>
        <p class="fresh"><span class="live">Updated ${when(board.exported_at)}</span></p>
      </div>
      ${CAVEAT}
      <div class="board">
        <div id="latest-rows">
${rows.map((r) => launchRow(r, limit, false, true)).join('\n')}
        </div>
        ${rows.length ? '' : '<p class="empty">Nothing got through in the last 24 hours.</p>'}
      </div>
      <p class="more"><a class="btn quiet" href="launches.html">See all ${n(board.checked)} launches</a></p>
    </section>

    ${proof && proof.six_gone !== null && proof.six_gone !== undefined ? `<section class="figure teaser">
      <h3>When one wallet could empty the pool, ${pct(proof.six_gone)} of launches had lost their money six hours later.</h3>
      <p class="lede">${n(proof.six_n)} launches so far.</p>
      <p class="more"><a class="btn quiet" href="report-card.html">See the report card</a></p>
    </section>` : teaser ? `<section class="figure teaser">
      <h3>Does the screening work? ${teaser.verdict}</h3>
      <p class="lede">An hour later, <b>${n(teaser.fl.k)} of ${n(teaser.fl.n)}</b> flagged launches were still standing (${pct(teaser.fl.rate)}). Of the ones with no red flags, <b>${n(teaser.ps.k)} of ${n(teaser.ps.n)}</b> were (${pct(teaser.ps.rate)}).${teaser.ps.n < 30 ? ` ${n(teaser.ps.n)} is too few to trust yet.` : ''}</p>
      <p class="more"><a class="btn quiet" href="report-card.html">See the report card</a></p>
    </section>` : ''}

    <details class="how">
      <summary>The nine checks <span>at minute 2, and again 30 to 60 minutes later</span></summary>
      <div class="inner">
        <ol class="steps">
${checks.map(([q, a, src]) => `          <li><span class="dotk">?</span><span><b class="whatk">${esc(q)}</b><br>${esc(a)}<br><code>${esc(src)}</code></span></li>`).join('\n')}
        </ol>
        <p class="credit">A check that can't be read never counts as clean. Market data: ${CG}.</p>
      </div>
    </details>

    ${tailFigure(tail, ctx.cfg.floorUsd, tailUnsized)}
  </main>`;
}

// The full list, with its filters.
export function boardPage({ board, rows, shownFlagged, ctx }) {
  const limit = ctx.cfg.screener.earlyBuyersMaxShare;
  const notChecked = board.seen - board.checked;
  const share = (v) => (board.checked ? Math.max(v ? 0.6 : 0, (v / board.checked) * 100).toFixed(2) : '0');
  // The day in one bar: every checked launch is in exactly one of these.
  const groups = [['flagged', CALLS.flagged, 'var(--stop)', board.flagged], ['gone', 'Lost its money', 'var(--s-pool)', board.gone], ['unjudged', 'Second look missed', 'var(--muted)', board.unjudged],
    ['wait', 'Too new', 'var(--neutral-bar)', board.wait], ['through', 'Got through', 'var(--s-price)', board.through]].filter((g) => g[3] > 0);
  const skipped = [board.too_small ? `${n(board.too_small)} too small` : '', board.on_curve ? `${n(board.on_curve)} still in a launchpad sale` : '', board.not_checked_other ? `${n(board.not_checked_other)} on a token or exchange that isn't covered` : '', board.no_look ? `${n(board.no_look)} not reached in time` : ''].filter(Boolean).join(', ');
  return `  <main class="view" id="board-page">
    <section id="board">
      <div class="sec-head">
        <h2>Launches</h2>
        <p class="what"><b>${n(board.through)}</b> of <b>${n(board.checked)}</b> launches got through in the last 24 hours.</p>
        <div class="funnel" role="img" aria-label="${groups.map((g) => `${g[1]}: ${g[3]}`).join(', ')}">${groups.map((g) => `<i style="flex: ${share(g[3])}; background: ${g[2]}"></i>`).join('')}</div>
        <div class="funnel-key">${groups.map((g) => `<span><i style="background: ${g[2]}"></i>${g[1]} <b>${n(g[3])}</b></span>`).join('')}</div>
        <p class="fresh"><span class="live">Updated ${when(board.exported_at)}</span>${board.record_since ? `<span>Watching since ${when(board.record_since)}</span>` : ''}</p>
      </div>
      <div class="filters" id="filters">
        <button class="chip" type="button" data-f="through" aria-pressed="true">Got through<span>${n(board.through)}</span></button>
        <button class="chip" type="button" data-f="wait" aria-pressed="false">Too new<span>${n(board.wait)}</span></button>
        <button class="chip" type="button" data-f="gone" aria-pressed="false">Lost its money<span>${n(board.gone)}</span></button>${board.unjudged ? `
        <button class="chip" type="button" data-f="unjudged" aria-pressed="false">Second look missed<span>${n(board.unjudged)}</span></button>` : ''}
        <button class="chip" type="button" data-f="flagged" aria-pressed="false">${CALLS.flagged}<span>${n(board.flagged)}</span></button>
      </div>
      <p class="keynote"><b>Got through</b> means no check failed, and at least ${pct(board.keep)} of the money was left at the second look.${board.through ? ` ${n(board.through_passed)} had no red flags. ${n(board.through_unknown)} couldn't be fully checked.` : ''}</p>
      ${callKey()}
      <div class="board">
        <div id="rows">
${rows.map((r) => launchRow(r, limit, r.g !== 'through')).join('\n')}
        </div>
        <p class="empty" id="empty" role="status"${board.through ? ' hidden' : ''}>Nothing got through in the last 24 hours.</p>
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
  </main>`;
}

// ---------- page 3: the report card
// Launches left out of a share are said beside it: still waiting, read too late, or not gradable.
const leftOut = (t) => [t.waiting ? `${n(t.waiting)} too new` : '', t.missed ? `${n(t.missed)} read too late` : '', t.unknown ? `${n(t.unknown)} couldn't be graded` : ''].filter(Boolean).join(', ');
const rateBar = (label, t, cls) => {
  const s = t?.standing;
  if (!t || !t.n) return '';
  const rest = leftOut(t);
  if (!s || !s.n) return `<div class="cmp-row"><div class="cmp-name"><b>${label}</b><span>${n(t.n)} launches, none graded yet${rest ? ` · ${rest}` : ''}</span></div><div class="cmp-track"></div></div>`;
  const w = Math.max(0.6, s.rate * 100);
  return `<div class="cmp-row"><div class="cmp-name"><b>${label}</b><span>${n(s.k)} of ${n(s.n)} still standing${rest ? ` · ${rest}` : ''}</span></div>
          <div class="cmp-track"><div class="cmp-fill ${cls}" style="width:${w.toFixed(1)}%"></div><div class="cmp-ci" style="left:${(s.lo * 100).toFixed(1)}%; width:${((s.hi - s.lo) * 100).toFixed(1)}%"></div><div class="cmp-val" style="left:${Math.min(78, Math.max(w, s.hi * 100)).toFixed(1)}%">${pct(s.rate)}</div></div>
          <p class="cmp-note">Could be anywhere from ${pct(s.lo)} to ${pct(s.hi)}</p></div>`;
};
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
      ${pulls?.n ? `<p class="fignote big">In ${n(pulls.n)}, someone took out half or more of the money.${med !== null && pulls.timed ? ` Of the ${n(pulls.timed)} with a known time, half came within ${Math.round(med)} minutes.` : ''}${maker?.n ? ` The pool's creator did it in ${n(maker.k)} of the ${n(maker.n)} that could be traced.` : ''}</p>` : ''}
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
  return blocks ? `<section class="figure"><h3>Numbers other tools show</h3><p class="fsub">The same grading, for figures you'll see elsewhere.</p><div class="std-grid">${blocks}</div><p class="fignote">Scores and holder figures: ${CG}. Grading by Launch Replay.</p></section>` : '';
}
export function reportPage({ card, newest, others, recent, ctx }) {
  if (!card) return `  <main class="view"><div class="sec-head"><h2>Report card</h2><p class="what">Nothing graded yet. The first grades come an hour after a launch.</p></div></main>`;
  const limit = ctx.cfg.screener.earlyBuyersMaxShare;
  const hs = Object.keys(card.horizons);
  const sections = hs.map((h) => {
    const c = card.horizons[h];
    if (!c.all.graded) return '';
    return `<section class="figure">
      <h3>Still standing ${HORIZON_WORDS[h]}</h3>
      <p class="fsub">${n(c.all.graded)} graded${c.all.waiting ? `, ${n(c.all.waiting)} too new` : ''}.</p>
      <div class="cmp">
        ${rateBar(CALLS.flagged, c.by_result?.flagged, 'stop')}
        ${rateBar(CALLS.unknown, c.by_result?.unknown, 'unk')}
        ${rateBar(CALLS.passed, c.by_result?.passed, 'ok')}
        ${rateBar('All launches', c.all, 'all')}
      </div>
      <p class="fignote"><b>Still standing:</b> kept over a tenth of its money, nobody pulled half, price above a fifth of the start, and at least five trades in the last hour. These rules were set before anything was graded.${c.left_out?.late_first_looks?.n ? ` ${n(c.left_out.late_first_looks.n)} launch${c.left_out.late_first_looks.n === 1 ? ' reached late isn\'t' : 'es reached late aren\'t'} counted.` : ''}</p>
    </section>`;
  }).join('\n');
  const later = hs.filter((h) => !card.horizons[h].all.graded).map((h) => HORIZON_WORDS[h].replace(' later', ''));
  const laterNote = later.length ? `<p class="boardnote">No grades yet for ${later.length > 1 ? `${later.slice(0, -1).join(', ')} or ${later[later.length - 1]}` : later[0]}.</p>` : '';
  const main = card.horizons.h1?.all.graded ? card.horizons.h1 : card.horizons[hs.find((h) => card.horizons[h].all.graded) ?? hs[0]];
  const mainH = main.horizon;
  // The answer first, in a sentence. "Yes" or "no" only when the two ranges don't overlap; otherwise it is too early.
  const fl = main.by_result?.flagged?.standing, ps = main.by_result?.passed?.standing;
  const answer = fl?.n && ps?.n ? `<div class="say-wrap"><p class="say">Does the screening work? ${ps.lo > fl.hi ? 'So far, yes.' : ps.hi < fl.lo ? 'So far, no.' : 'Too early to say.'}</p>
      <p class="lede">${HORIZON_WORDS[mainH].replace(/^./, (c) => c.toUpperCase())}, <b>${n(fl.k)} of ${n(fl.n)}</b> flagged launches were still standing (${pct(fl.rate)}). Of those that passed every check, <b>${n(ps.k)} of ${n(ps.n)}</b> were (${pct(ps.rate)}).${ps.n < 30 ? ` ${n(ps.n)} is too few to trust yet.` : ''}</p></div>` : '';
  return `  <main class="view">
    <div class="sec-head">
      <h2>Report card</h2>
      <p class="what">Every launch gets graded on what happened next. Dead ones count. So do the misses.</p>
      ${answer}
      <p class="fresh"><span class="live">Updated ${when(ctx.exported_at)}</span><span>Checks <b>${esc(card.version)}</b> · ${n(card.looks)} launches · ${when(card.from)} to ${when(card.to)}</span></p>
      ${newest && newest !== card ? `<p class="caveat">Checks ${esc(newest.version)} are newer, but nothing they looked at is old enough to grade.</p>` : ''}
      ${others.length ? `<p class="fresh">Other versions: ${others.map((o) => `<a href="${esc(o.file)}">${esc(o.version)}</a> (${n(o.graded)} graded)`).join(', ')}</p>` : ''}
    </div>
${sections}
    ${laterNote}
    <section class="figure">
      <h3>Check by check, ${HORIZON_WORDS[mainH]}</h3>
      <p class="fsub">Share still standing after failing each check (square) and after passing it (dot). If a check works, the square sits left of the dot.</p>
      <div class="rc">
${checkRows(main)}
        <div class="rc-axis"><span>0% standing</span><span style="left:50%">50%</span><span style="left:100%">100%</span></div>
      </div>
      <p class="fignote">A launch can fail several checks. Where counts are small, read the counts first.</p>
    </section>
    ${endings(main)}
    ${standardRows(main)}
    ${recent.length ? `<section class="figure">
      <h3>Latest graded launches</h3>
      <p class="fsub">The call at launch, and what happened.</p>
      <div class="board flat"><div id="graded-rows">
${recent.map((r) => launchRow(r, limit)).join('\n')}
      </div></div>
    </section>` : ''}
  </main>`;
}

// ---------- page 4: for agents. Our calls as a file. It carries no price, pool or holder figure from CoinGecko.
const CALL_WORDS = CALLS;
const PLACE_WORDS = { through: 'got through', wait: 'too new', gone: 'lost its money', unjudged: 'second look missed', flagged: 'flagged' };
export function agentsPage({ feed, ctx }) {
  const latest = feed.calls.slice(0, 15);
  const sample = feed.calls.find((c) => c.call === 'flagged' && c.outcome) ?? feed.calls[0] ?? null;
  return `  <main class="view" id="agents">
    <div class="sec-head">
      <h2>For agents</h2>
      <p class="what">Every call, in one file an agent can read.</p>
      <p class="fresh"><span class="live">Updated ${when(ctx.exported_at)}</span><span>${n(feed.calls.length)} calls from the last 24 hours</span></p>
    </div>
    <div class="a-grid">
      <section class="figure">
        <h3>Latest calls</h3>
        <p class="fsub">Newest first. The file has all of them.</p>
        <div class="stream">
${latest.map((c) => `          <a class="srow" href="launch.html?p=${esc(c.pool)}"><span class="tm">${esc(String(c.launched_at).slice(11, 16))} UTC</span><span class="nm">${esc(c.name)}</span><span>${CALL_WORDS[{ flagged: 'flagged', could_not_check_everything: 'unknown', no_red_flags: 'passed' }[c.call]]}</span><code>${esc(c.reason ?? PLACE_WORDS[{ got_through: 'through', too_new: 'wait', lost_its_money: 'gone', second_look_missed: 'unjudged', flagged: 'flagged' }[c.place]] ?? '')}</code></a>`).join('\n')}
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
            <span><b>place</b>: got_through, too_new, lost_its_money, second_look_missed or flagged</span>
            <span><b>outcome</b>: the latest grade, once there is one</span>
          </div>
          <p class="fignote">Launch Replay's calls and grades only. For prices, pool sizes or holder figures, use the CoinGecko API.</p>
        </section>
      </div>
    </div>
    ${sample ? `<section class="figure"><h3>One call</h3><pre class="codebox">${esc(JSON.stringify(sample, null, 2))}</pre></section>` : ''}
    <p class="boardnote">Posting each call on Solana isn't live yet. Not financial advice.</p>
  </main>`;
}
