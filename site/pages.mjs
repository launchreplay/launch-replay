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
  .replace(/A program made the pool and every liquidity token is burned\./, 'The launchpad made the pool, and nobody holds a key to take the money out.')
  .replace(/No liquidity tokens exist and the money is still in the pool\./, 'Nobody holds a key to take the money out, and it is still there.')
  .replace(/More than half of the pool's liquidity is locked for good, so nobody can take out half of it\./, 'More than half of the money is locked in for good.')
  .replace(/No bonding-curve stage\./, 'It was not sold on a launchpad first.');
const CG = '<a href="https://www.coingecko.com/en/api" rel="noopener">Powered by CoinGecko API</a>';

export const CHECK_NAMES = {
  liquidity_pullable: 'who can take the money out', curve_holders: 'who held what when it left the bonding curve', linked_buyers: 'whether the first buyers are one group',
  copy: 'whether it copies an earlier name', early_buyers: 'what the early buyers hold', creator_bought: 'whether the creator bought', copy_paste_buyers: 'same-size buys',
  mint_freeze: 'whether more can be minted', real_money: 'the money in the pool',
};
const HORIZON_WORDS = { h1: 'an hour later', h6: 'six hours later', h24: 'a day later', d3: 'three days later', d7: 'a week later' };
const HORIZON_SHORT = { h1: 'at 1 hour', h6: 'at 6 hours', h24: 'at 1 day', d3: 'at 3 days', d7: 'at 7 days' };

export function outcomeWords(o) {
  if (!o) return { cls: 'wait', text: 'Too new', small: 'graded at 1 hour' };
  const [h, c, cause, ratio] = o;
  const at = HORIZON_SHORT[h] ?? h;
  const left = ratio !== null && ratio !== undefined ? ` · ${pct(Math.min(ratio, 9.99))} of the money left` : '';
  if (c === 'emptied') return { cls: 'dead', text: cause === 'pulled' ? 'Liquidity pulled' : cause === 'sold-out' ? 'Sold to nothing' : 'Pool emptied', small: at };
  if (c === 'pulled') return { cls: 'dead', text: 'Half the liquidity pulled', small: `${at}${left}` };
  if (c === 'dumped') return { cls: 'dead', text: 'Price down 80% or more', small: at };
  if (c === 'delisted') return { cls: 'quiet', text: 'Dropped from CoinGecko', small: at };
  if (c === 'quiet') return { cls: 'quiet', text: 'Gone quiet', small: `${at}${left}` };
  if (c === 'standing') return { cls: 'alive', text: 'Still standing', small: `${at}${left}` };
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
<meta name="description" content="Launch Replay checks new Solana tokens two minutes after they start trading, then goes back to see what happened to each one.">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:opsz,wght@12..96,500..700&family=Inter:wght@400;500;600;700&display=swap">
${single ? `<style>${single.css}</style>` : '<link rel="stylesheet" href="assets/style.css">\n<link rel="stylesheet" href="assets/site.css">'}
<script>try { const t = localStorage.getItem('lr-theme'); if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t; } catch {}</script>
</head>
<body${single ? ' data-single="1"' : ''}>
<div class="page">
  <header class="mast">
    <a class="brand" href="index.html">Launch Replay</a>
    <nav class="nav" aria-label="Pages">${nav('launches', 'index.html', 'Launches')}${nav('report', 'report-card.html', 'Report card')}${nav('agents', 'agents.html', 'For agents')}</nav>
    <form class="search" id="search"><input id="searchinput" type="text" aria-label="Find a token" autocomplete="off" spellcheck="false" placeholder="Paste a token address"></form>
    <button class="themebtn" type="button" id="themebtn" aria-label="Switch between light and dark">Light / dark</button>
  </header>
  <p class="searchnote" id="searchnote" role="status" hidden></p>
${body}
  <footer class="foot">
    <p>Updated ${when(ctx.exported_at)} · checks ${esc(ctx.current)} · market data: ${CG} · balances read from Solana.</p>
    <p>The calls and grades are ours. Not financial advice: a launch that passes can still go to zero.</p>
    <p>Built for the Long Tail hackathon (CoinGecko API × Superteam).</p>
  </footer>
</div>
${single ? `<script>${single.js}</script>` : '<script src="assets/app.js" defer></script>'}
</body>
</html>
`;
}

// ---------- small pieces
// On the board (r.g is set) the cell also says why a launch that failed nothing is not listed as through.
const callCell = (r) => {
  const said = r.s === 'passed' ? '<span class="pill solid">Passed</span>'
    : `<span class="pill fence">Not fully read</span><span class="why">${r.u?.length ? `We couldn't read ${r.u.length} of the 9 checks` : 'A check came back unread'}</span>`;
  if (r.s === 'flagged') return `<span class="pill flag">Screened out${r.fm !== null && r.fm !== undefined ? ` at minute ${Math.max(1, Math.round(r.fm))}` : ''}</span><span class="why">${esc(tidy(r.w ?? 'Failed a check'))}</span>`;
  // Nothing failed a check, but the pool did not keep its money to the 30-minute look. The share is rounded down,
  // so a launch just under the line is never shown as on it.
  if (r.g === 'gone') return `<span class="pill plain">Lost its money</span><span class="why">${r.k < 0.01 ? 'Under 1%' : `${Math.floor(r.k * 100)}%`} left at our second look. No check failed.</span>`;
  if (r.g === 'wait') return `${said}<span class="why wait">Second look still to come.</span>`;
  if (r.g === 'unjudged') return `${said}<span class="why wait">${r.t ? 'Couldn\'t compare its money.' : 'We missed its second look.'}</span>`;
  return said;
};
const ebCell = (r, limit) => (r.h === null || r.h === undefined
  ? `<span class="eb none">not read</span>`
  : `<span class="eb"><span class="track"><span class="fill" style="width:${Math.min(100, (r.h / (limit * 2)) * 100).toFixed(1)}%"></span><span class="limit"></span></span><span class="pc">${pct(r.h, r.h < 0.1 ? 1 : 0)}</span></span>`);
const outCell = (r) => { const o = outcomeWords(r.o); return `<span class="out ${o.cls}">${o.text}<small>${esc(o.small)}</small></span>`; };
export const launchRow = (r, limit, hidden = false) => `<a class="lrow" href="launch.html?p=${esc(r.p)}" data-s="${esc(r.g ?? r.s)}"${hidden ? ' hidden' : ''}>
  <span class="tok"><span class="av">${esc((r.n || '?').trim().charAt(0).toUpperCase())}</span><span><span class="nm">${esc(r.n)}</span><br><span class="meta">${when(r.c)} · ${esc(venue(r.d))}</span></span></span>
  <span class="money">${usd(r.m)}</span>
  ${ebCell(r, limit)}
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
  const said = `Screened out at minute ${flagMin}: ${esc(tidy(h.why ?? '').replace(/^./, (c) => c.toLowerCase()))}.`
    + (pull ? ` Liquidity started leaving at minute ${Math.max(1, Math.round(pull.first_remove_min))}.` : '')
    + (lost !== null ? ` ${last.end?.horizon === 'h1' ? 'An hour in' : `By minute ${Math.round(last.min)}`}, ${lost > 0.995 ? 'all' : pct(lost)} of the money was gone.` : '');
  const W = 520, H = 170, x = (m) => 14 + (Math.min(60, Math.max(0, m)) / 60) * (W - 28);
  const frame = (sub, plot, note) => `<div class="frame" id="frame">
        <div class="f-head">
          <span class="av">${esc(h.name.charAt(0).toUpperCase())}</span>
          <span class="who"><b>${esc(h.name)}</b><small>${sub}</small></span>
          <span class="pill flag at" style="--at: 0.3s">Screened out at minute ${flagMin}</span>
        </div>
        <div class="f-plot">${plot}</div>
        <p class="f-say">${said} ${note}</p>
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
  const cs = ((h.candles ?? []).find((c) => c.series === 'm1')?.rows ?? []).map((r) => ({ m: (r[0] - createdSec) / 60, o: r[1], c: r[2] })).filter((p) => Number.isFinite(p.m) && p.o > 0 && p.c > 0 && p.m >= -1 && p.m <= 61);
  if (cs.length >= 3) {
    const base = cs[0].o, top = Math.max(base, ...cs.map((p) => p.c)) * 1.12, y = (c) => H - 12 - (c / top) * (H - 40);
    let line = `M${x(cs[0].m).toFixed(1)} ${y(base).toFixed(1)} L${x(cs[0].m).toFixed(1)} ${y(cs[0].c).toFixed(1)}`;
    for (let i = 1; i < cs.length; i++) line += ` L${x(cs[i].m).toFixed(1)} ${y(cs[i - 1].c).toFixed(1)} L${x(cs[i].m).toFixed(1)} ${y(cs[i].c).toFixed(1)}`;
    const peak = cs.reduce((a, b) => (b.c > a.c ? b : a)), end = cs[cs.length - 1];
    // The flag sits at the minute we flagged it, at the last price traded by then.
    const before = cs.filter((p) => p.m <= h.flagged_min);
    const flagY = y(before.length ? before[before.length - 1].c : base);
    const times = (v) => { const k = v / base; return k < 0.01 ? 'under 0.01x' : `${k.toFixed(k >= 10 ? 0 : k >= 1 ? 1 : 2)}x`; };
    const baseSay = cs[0].m <= 1.5 ? '1x is its first trade.' : `1x is its price at minute ${Math.round(cs[0].m)}.`;
    const plot = `
          <svg class="f-draw" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Price of ${esc(h.name)} over its first hour: a peak of ${times(peak.c)} at minute ${Math.round(peak.m)}, and ${times(end.c)} at minute ${Math.round(end.m)}. ${baseSay}">
            <defs><linearGradient id="f-grad" x1="0" y1="0" x2="0" y2="1"><stop offset="0" style="stop-color: var(--s-price); stop-opacity: 0.3"></stop><stop offset="1" style="stop-color: var(--s-price); stop-opacity: 0.02"></stop></linearGradient></defs>
            <path d="${line} L${x(end.m).toFixed(1)} ${H} L${x(cs[0].m).toFixed(1)} ${H} Z" fill="url(#f-grad)"></path><path d="${line}" class="f-line"></path>${pullTick}
          </svg>
          <span class="f-mark" style="left:${(x(h.flagged_min) / W * 100).toFixed(1)}%; top:${(flagY / H * 100).toFixed(1)}%; --at:${at(h.flagged_min)}s"></span>
          <span class="f-note" style="left:${Math.min(82, Math.max(18, x(peak.m) / W * 100)).toFixed(1)}%; top:${Math.max(16, y(peak.c) / H * 100 - 4).toFixed(1)}%; --at:${at(peak.m)}s">Peak, ${times(peak.c)}</span>
          <span class="f-note stop" style="left:${Math.min(86, Math.max(14, x(end.m) / W * 100 - 4)).toFixed(1)}%; top:${Math.max(18, y(end.c) / H * 100 - 6).toFixed(1)}%; --at: 3.4s">${times(end.c)} at minute ${Math.round(end.m)}</span>`;
    return frame('its price, first hour', plot, `Red dot: where we screened it out.${pullAt !== null ? ' Red tick: liquidity starts leaving.' : ''} ${baseSay}`);
  }

  // Without candles: the money in the pool at our looks.
  if (upTo.length < 2) return '';
  const top = Math.max(...upTo.map((p) => p.usd)) * 1.15, y = (u) => H - 12 - (u / top) * (H - 40);
  const line = upTo.map((p, i) => `${i ? 'L' : 'M'}${x(p.min).toFixed(1)} ${y(p.usd).toFixed(1)}`).join(' ');
  // Later readings are a share of the money we first saw. In dollars they would carry the SOL price of the first look.
  const lastSay = last.end ? `${pct(last.usd / first.usd)} of it left at minute ${Math.round(last.min)}` : `${usd(last.usd)} at minute ${Math.round(last.min)}`;
  const plot = `
          <svg class="f-draw" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Money in the pool of ${esc(h.name)} at the times we looked during its first hour: ${usd(first.usd)} at minute ${Math.round(first.min)}, then ${esc(lastSay)}">
            <defs><linearGradient id="f-grad" x1="0" y1="0" x2="0" y2="1"><stop offset="0" style="stop-color: var(--s-pool); stop-opacity: 0.3"></stop><stop offset="1" style="stop-color: var(--s-pool); stop-opacity: 0.02"></stop></linearGradient></defs>
            <path d="${line} L${x(last.min).toFixed(1)} ${H} L${x(first.min).toFixed(1)} ${H} Z" fill="url(#f-grad)"></path><path d="${line}" class="f-line pool" stroke-dasharray="5 6"></path>${pullTick}
          </svg>
          ${upTo.map((p, i) => `<span class="f-mark${i === 0 ? '' : ' plain'}" style="left:${(x(p.min) / W * 100).toFixed(1)}%; top:${(y(p.usd) / H * 100).toFixed(1)}%; --at:${at(p.min)}s"></span>`).join('')}
          <span class="f-note" style="left:${Math.min(80, Math.max(20, x(first.min) / W * 100 + 8)).toFixed(1)}%; top:${Math.max(16, y(first.usd) / H * 100 - 5).toFixed(1)}%; --at: 0.5s">${usd(first.usd)} at minute ${Math.round(first.min)}</span>
          <span class="f-note stop" style="left:${Math.min(84, x(last.min) / W * 100 - 6).toFixed(1)}%; top:${Math.max(18, y(last.usd) / H * 100 - 6).toFixed(1)}%; --at: 3.4s">${esc(lastSay)}</span>`;
  return frame('money in its pool, first hour', plot, `${pullAt !== null ? 'Red tick: that minute. ' : ''}Dashed where we didn't look.`);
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
      <svg viewBox="0 0 ${W} ${H + 4}" role="img" aria-label="${tail.length} new pools ranked by the money in them. ${c('passed')} passed our checks, ${c('unknown')} could not be fully read, ${c('flagged')} were screened out and ${c('small')} were not checked.">
        <line class="grid-l" x1="${pad}" x2="${W}" y1="${H}" y2="${H}"></line>
        ${bars}
        ${floor < max ? `<line class="floor-l" x1="${pad}" x2="${W}" y1="${fy.toFixed(1)}" y2="${fy.toFixed(1)}"></line>` : ''}
        <text x="0" y="12">${usd(max)}</text><text x="0" y="${H - 2}">$0</text>
      </svg>
      <div class="legend">
        <span><i class="dotkey"></i>Passed, dot above (${c('passed')})</span>
        <span><i class="outkey"></i>Not fully read, outlined (${c('unknown')})</span>
        <span><i style="background:var(--stop)"></i>Screened out (${c('flagged')})</span>
        <span><i style="background:var(--neutral-bar)"></i>Not checked (${c('small')})</span>
        ${floor < max ? `<span><i class="ln-key"></i>${usd(floor)}: where we start checking</span>` : ''}
      </div>
      <p class="fignote">Pools CoinGecko listed with about $5k or more.${unsized ? ` ${n(unsized)} with no money figure aren't drawn.` : ''} ${CG}.</p>
    </section>`;
}

export function aboutChecks(cfg) {
  const s = cfg.screener, p = (v) => `${Math.round(v * 100)}%`;
  return [
    ['Can someone take the money out of the pool?', `Fails if one wallet can take out ${p(s.lpHeldMaxShare)} or more of the pool's money, or already has.`, 'Solana: pool account, positions · CoinGecko: liquidity events'],
    ['Did one wallet buy up the launchpad sale?', `Some tokens are sold on a launchpad (a "bonding curve") before they trade freely. Fails if one wallet came out of that sale with ${p(s.curveWalletMaxShare)} or more of the supply.`, 'CoinGecko: trades on the curve pool'],
    ['Are the first buyers one group?', 'Fails if several of the first buyers were funded by the same wallet.', 'Solana: first transaction of each wallet'],
    ['Is it a copy?', 'Fails if another token launched under the same name in the last day.', 'CoinGecko: new pools list · our own record'],
    ['Do the early buyers hold too much?', `Fails if first-minute buyers still hold more than ${p(s.earlyBuyersMaxShare)} of the supply.`, 'CoinGecko: first-minute trades · Solana: balances'],
    ['Did the creator buy their own launch?', 'Fails if the creator bought in the first minute.', 'CoinGecko: token info, first-minute trades'],
    ['Did a batch of wallets buy the same amount?', 'Fails if five or more wallets bought the exact same amount.', 'CoinGecko: first-minute trades'],
    ['Can more tokens be minted, or wallets frozen?', 'Fails if either is still possible.', 'Solana: token account'],
    ['Is there real money in the pool?', `Fails under ${usd(cfg.floorUsd)} for a pool a wallet made, or ${usd(cfg.graduateFloorUsd ?? 1000)} for one off a bonding curve.`, 'CoinGecko: pool balances'],
  ];
}

// ---------- page 1: launches
export function launchesPage({ board, rows, hero, tail, tailUnsized = 0, shownFlagged, checks, ctx }) {
  const limit = ctx.cfg.screener.earlyBuyersMaxShare;
  const frame = heroFrame(hero);
  const notChecked = board.seen - board.checked;
  const share = (v) => (board.checked ? Math.max(v ? 0.6 : 0, (v / board.checked) * 100).toFixed(2) : '0');
  // The day in one bar: every checked launch is in exactly one of these.
  const groups = [['flagged', 'Screened out', 'var(--stop)', board.flagged], ['gone', 'Lost its money', 'var(--s-pool)', board.gone], ['unjudged', 'Second look missed', 'var(--muted)', board.unjudged],
    ['wait', 'Too new', 'var(--neutral-bar)', board.wait], ['through', 'Got through', 'var(--s-price)', board.through]].filter((g) => g[3] > 0);
  const skipped = [board.too_small ? `${n(board.too_small)} too small` : '', board.on_curve ? `${n(board.on_curve)} still on a bonding curve` : '', board.not_checked_other ? `${n(board.not_checked_other)} on a token or venue we don't read` : '', board.no_look ? `${n(board.no_look)} we didn't reach in time` : ''].filter(Boolean).join(', ');
  return `  <main class="view" id="home">
    <section class="hero${frame ? '' : ' solo'}">
      <div>
        <h1><span class="rl"><span>Who bought first,</span></span><span class="rl"><span>and are they still holding?</span></span></h1>
        <p class="sub fade" style="--d: 0.3s">We check new Solana tokens two minutes after they start trading, for the signs of a rug pull. Then we come back to see what happened.</p>
        <div class="cta fade" style="--d: 0.42s">
          <a class="btn" href="#board">See the launches</a>
          <a class="btn quiet" href="report-card.html">See our record</a>
        </div>
      </div>
      ${frame}
    </section>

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
        <button class="chip" type="button" data-f="flagged" aria-pressed="false">Screened out<span>${n(board.flagged)}</span></button>
      </div>
      <p class="keynote"><b>Got through</b> means no check failed and at least ${pct(board.keep)} of the money was still in the pool at our second look. It isn't a buy signal: most new tokens die anyway.${board.through ? ` ${n(board.through_passed)} of them passed all nine checks. ${n(board.through_unknown)} had checks we couldn't read.` : ''}</p>
      <div class="board">
        <div class="cols"><span>Token</span><span class="r">Money in the pool</span><span>First buyers still hold<i class="limitkey" style="margin-left: 10px"></i>our limit ${pct(limit)}</span><span>What happened</span><span>Our check</span><span></span></div>
        <div id="rows">
${rows.map((r) => launchRow(r, limit, r.g !== 'through')).join('\n')}
        </div>
        <p class="empty" id="empty" role="status"${board.through ? ' hidden' : ''}>Nothing got through in the last 24 hours.</p>
      </div>
      <p class="boardnote" id="boardnote" data-shown="${shownFlagged}" data-flagged="${board.flagged}" hidden>Showing the newest ${n(shownFlagged)} of ${n(board.flagged)}.</p>
      <p class="boardnote">We saw ${n(board.seen)} new pools with about $5k or more in them and checked ${n(board.checked)}.${notChecked > 0 && skipped ? ` Not checked: ${skipped}.` : ''} Pool data: ${CG}.</p>
    </section>

    <details class="how">
      <summary>How we check a launch <span>nine checks, at 2 minutes and again 30 to 60 minutes later</span></summary>
      <div class="inner">
        <ol class="steps">
${checks.map(([q, a, src]) => `          <li><span class="dotk">?</span><span><b class="whatk">${esc(q)}</b><br>${esc(a)}<br><code>${esc(src)}</code></span></li>`).join('\n')}
        </ol>
        <p class="credit">A check we can't read never counts as a pass. Market data: ${CG}.</p>
      </div>
    </details>

    ${tailFigure(tail, ctx.cfg.floorUsd, tailUnsized)}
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
const leftOut = (t) => [t.waiting ? `${n(t.waiting)} too new` : '', t.missed ? `${n(t.missed)} read too late` : '', t.unknown ? `${n(t.unknown)} not gradable` : ''].filter(Boolean).join(', ');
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
          <p class="rc-say"><span class="k fail"></span>${part(f, 'Failed')} <span class="k pass"></span>${part(p, 'Passed')}${other ? ` <span class="rc-other">${n(other)} unread or n/a</span>` : ''}</p></div>`;
  }).join('\n');
}
function endings(card) {
  const cl = card.all.classes ?? {}, g = card.all.graded || 0;
  if (!g) return '';
  const parts = [['emptied', 'Pool emptied', 'var(--stop)'], ['pulled', 'Half the liquidity pulled', 'var(--s-early)'], ['unknown', 'Couldn\'t grade', 'var(--hair)'], ['dumped', 'Price down 80% or more', 'var(--s-pool)'], ['delisted', 'Dropped from CoinGecko', 'var(--muted)'], ['quiet', 'Gone quiet', 'var(--neutral-bar)'], ['standing', 'Still standing', 'var(--s-price)']]
    .map(([k, label, color]) => ({ k, label, color, v: k === 'delisted' ? card.all.delisted ?? cl[k] ?? 0 : cl[k] ?? 0 })).filter((x) => x.v > 0);
  const pulls = card.pulls;
  const med = pulls?.minutes_to_first_pull?.median ?? pulls?.minutes_to_first_pull?.p50 ?? null;
  const maker = pulls?.by_the_pool_maker;
  return `<section class="figure">
      <h3>How they ended</h3>
      <p class="fsub">All ${n(g)} graded launches.</p>
      <div class="funnel">${parts.map((x) => `<i style="flex:${x.v}; background:${x.color}" title="${x.label}: ${x.v}"></i>`).join('')}</div>
      <div class="funnel-key">${parts.map((x) => `<span><i style="background:${x.color}"></i>${x.label} <b>${n(x.v)}</b></span>`).join('')}</div>
      ${pulls?.n ? `<p class="fignote big">In ${n(pulls.n)}, somebody took out half or more of the liquidity.${med !== null && pulls.timed ? ` Of the ${n(pulls.timed)} we could time, half came within ${Math.round(med)} minutes.` : ''}${maker?.n ? ` The pool's maker did it in ${n(maker.k)} of the ${n(maker.n)} we could trace.` : ''}</p>` : ''}
    </section>`;
}
function standardRows(card) {
  const st = card.standard;
  if (!st) return '';
  const titles = { coingecko_gt_score: 'CoinGecko\'s score for the pool', top10_holder_share: 'Share held by the ten biggest holders', money_in_pool: 'Money in the pool at our first look' };
  const blocks = Object.entries(titles).map(([key, title]) => {
    const groups = st[key];
    if (!groups || typeof groups !== 'object') return '';
    const order = (band) => (/^not|^none|unknown/.test(band) ? 1e12 : /^under/.test(band) ? -1 : Number((band.match(/\d+/) ?? [1e11])[0]));
    const rowsHtml = Object.entries(groups).filter(([, t]) => t && typeof t === 'object' && t.standing).sort((x, y) => order(x[0]) - order(y[0])).map(([band, t]) =>
      `<div class="std-row"><span>${esc(band.replace(/_/g, ' '))}</span><span class="r">${t.standing.n ? `${n(t.standing.k)} of ${n(t.standing.n)}` : 'none graded'}</span><span class="r">${t.standing.n ? pct(t.standing.rate) : ''}</span></div>`).join('');
    return rowsHtml ? `<div class="std"><h4>${title}</h4><div class="std-row hd"><span></span><span class="r">Still standing</span><span class="r"></span></div>${rowsHtml}</div>` : '';
  }).join('');
  return blocks ? `<section class="figure"><h3>Numbers other tools show</h3><p class="fsub">The same grading, for figures you'll see elsewhere.</p><div class="std-grid">${blocks}</div><p class="fignote">Scores and holder figures: ${CG}. The grading is ours.</p></section>` : '';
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
        ${rateBar('Screened out', c.by_result?.flagged, 'stop')}
        ${rateBar('Not fully read', c.by_result?.unknown, 'unk')}
        ${rateBar('Passed', c.by_result?.passed, 'ok')}
        ${rateBar('All launches', c.all, 'all')}
      </div>
      <p class="fignote"><b>Still standing:</b> kept over a tenth of its money, nobody pulled half, price above a fifth of the start, and at least five trades in the last hour. Rules written before any grading.${c.left_out?.late_first_looks?.n ? ` ${n(c.left_out.late_first_looks.n)} launch${c.left_out.late_first_looks.n === 1 ? ' we reached late isn\'t' : 'es we reached late aren\'t'} counted.` : ''} The line under each bar shows how far off the figure could be (the 95% range).</p>
    </section>`;
  }).join('\n');
  const later = hs.filter((h) => !card.horizons[h].all.graded).map((h) => HORIZON_WORDS[h].replace(' later', ''));
  const laterNote = later.length ? `<p class="boardnote">No grades yet for ${later.length > 1 ? `${later.slice(0, -1).join(', ')} or ${later[later.length - 1]}` : later[0]}.</p>` : '';
  const main = card.horizons.h1?.all.graded ? card.horizons.h1 : card.horizons[hs.find((h) => card.horizons[h].all.graded) ?? hs[0]];
  const mainH = main.horizon;
  // The answer first, in a sentence. "Yes" or "no" only when the two ranges don't overlap; otherwise it is too early.
  const fl = main.by_result?.flagged?.standing, ps = main.by_result?.passed?.standing;
  const answer = fl?.n && ps?.n ? `<div class="say-wrap"><p class="say">Does the screening work? ${ps.lo > fl.hi ? 'So far, yes.' : ps.hi < fl.lo ? 'So far, no.' : 'Too early to say.'}</p>
      <p class="lede">${HORIZON_WORDS[mainH].replace(/^./, (c) => c.toUpperCase())}, <b>${n(fl.k)} of ${n(fl.n)}</b> launches we screened out were still standing (${pct(fl.rate)}). Of the ones that passed every check, <b>${n(ps.k)} of ${n(ps.n)}</b> were (${pct(ps.rate)}).${ps.n < 30 ? ` ${n(ps.n)} is too few to trust yet.` : ''}</p></div>` : '';
  return `  <main class="view">
    <div class="sec-head">
      <h2>Report card</h2>
      <p class="what">We go back to every launch and check what happened. Dead ones count. So do our misses.</p>
      ${answer}
      <p class="fresh"><span class="live">Updated ${when(ctx.exported_at)}</span><span>Checks <b>${esc(card.version)}</b> · ${n(card.looks)} launches · ${when(card.from)} to ${when(card.to)}</span></p>
      ${newest && newest !== card ? `<p class="caveat">Checks ${esc(newest.version)} are newer, but nothing they looked at is old enough to grade.</p>` : ''}
      ${others.length ? `<p class="fresh">Other versions: ${others.map((o) => `<a href="${esc(o.file)}">${esc(o.version)}</a> (${n(o.graded)} graded)`).join(', ')}</p>` : ''}
    </div>
${sections}
    ${laterNote}
    <section class="figure">
      <h3>Check by check, ${HORIZON_WORDS[mainH]}</h3>
      <p class="fsub">For each check: how often launches were still standing after failing it (square) and after passing it (dot). If a check works, the square sits left of the dot.</p>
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
      <p class="fsub">What we said at the launch, and what happened.</p>
      <div class="board flat"><div id="rows">
${recent.map((r) => launchRow(r, limit)).join('\n')}
      </div></div>
    </section>` : ''}
  </main>`;
}

// ---------- page 4: for agents. Our calls as a file. It carries no price, pool or holder figure from CoinGecko.
const CALL_WORDS = { flagged: 'Screened out', unknown: 'Not fully read', passed: 'Passed' };
const PLACE_WORDS = { through: 'got through', wait: 'too new', gone: 'lost its money', unjudged: 'second look missed', flagged: 'screened out' };
export function agentsPage({ feed, ctx }) {
  const latest = feed.calls.slice(0, 15);
  const sample = feed.calls.find((c) => c.call === 'screened_out' && c.outcome) ?? feed.calls[0] ?? null;
  return `  <main class="view" id="agents">
    <div class="sec-head">
      <h2>For agents</h2>
      <p class="what">Every call we make, as one file your agent can read.</p>
      <p class="fresh"><span class="live">Updated ${when(ctx.exported_at)}</span><span>${n(feed.calls.length)} calls from the last 24 hours</span></p>
    </div>
    <div class="a-grid">
      <section class="figure">
        <h3>Latest calls</h3>
        <p class="fsub">Newest first. The file has all of them.</p>
        <div class="stream">
${latest.map((c) => `          <a class="srow" href="launch.html?p=${esc(c.pool)}"><span class="tm">${esc(String(c.launched_at).slice(11, 16))} UTC</span><span class="nm">${esc(c.name)}</span><span>${CALL_WORDS[{ screened_out: 'flagged', not_fully_read: 'unknown', passed: 'passed' }[c.call]]}</span><code>${esc(c.reason ?? PLACE_WORDS[{ got_through: 'through', too_new: 'wait', lost_its_money: 'gone', second_look_missed: 'unjudged', screened_out: 'flagged' }[c.place]] ?? '')}</code></a>`).join('\n')}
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
            <span><b>call</b>: screened_out, not_fully_read or passed</span>
            <span><b>reason</b>: the check that failed, if one did</span>
            <span><b>at_minute</b>: when we screened it out</span>
            <span><b>place</b>: got_through, too_new, lost_its_money, second_look_missed or screened_out</span>
            <span><b>outcome</b>: our latest grade, once there is one</span>
          </div>
          <p class="fignote">Our calls and grades only. No prices, pool sizes or holder figures: those are CoinGecko's, and you can get them from the CoinGecko API.</p>
        </section>
      </div>
    </div>
    ${sample ? `<section class="figure"><h3>One call</h3><pre class="codebox">${esc(JSON.stringify(sample, null, 2))}</pre></section>` : ''}
    <p class="boardnote">Posting each call on Solana isn't live yet. Not financial advice.</p>
  </main>`;
}
