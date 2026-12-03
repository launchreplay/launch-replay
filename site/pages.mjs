// The pages, as plain template strings. Everything shown comes in as data from build.mjs.

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const usd = (v) => (v === null || v === undefined ? 'not read' : v >= 1e6 ? `$${(v / 1e6).toFixed(1)}m` : v >= 10_000 ? `$${Math.round(v / 1000)}k` : v >= 1000 ? `$${(v / 1000).toFixed(1)}k` : `$${Math.round(v)}`);
const pct = (v, d = 0) => (v === null || v === undefined ? '' : `${(v * 100).toFixed(d)}%`);
const n = (v) => Number(v ?? 0).toLocaleString('en-US');
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const when = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')} UTC`; };
const VENUES = { pumpswap: 'PumpSwap', 'meteora-damm-v2': 'Meteora DAMM v2', meteora: 'Meteora', raydium: 'Raydium', 'raydium-clmm': 'Raydium CLMM', orca: 'Orca' };
const venue = (d) => VENUES[d] ?? d ?? 'unknown venue';
const tidy = (s) => String(s ?? '').replace(/(\d)\.0%/g, '$1%'); // "100.0%" reads better as "100%"
const CG = '<a href="https://www.coingecko.com/en/api" rel="noopener">Powered by CoinGecko API</a>';

export const CHECK_NAMES = {
  liquidity_pullable: 'who can take the money out', curve_holders: 'who held what when it left the bonding curve', linked_buyers: 'whether the first buyers are one group',
  copy: 'whether it copies an earlier name', early_buyers: 'what the early buyers hold', creator_bought: 'whether the creator bought', copy_paste_buyers: 'same-size buys',
  mint_freeze: 'whether more can be minted', real_money: 'the money in the pool',
};
const HORIZON_WORDS = { h1: 'an hour later', h6: 'six hours later', h24: 'a day later', d3: 'three days later', d7: 'a week later' };
const HORIZON_SHORT = { h1: '1 hour in', h6: '6 hours in', h24: '1 day in', d3: '3 days in', d7: '7 days in' };

export function outcomeWords(o) {
  if (!o) return { cls: 'wait', text: 'Too new to grade', small: 'we look again an hour in' };
  const [h, c, cause, ratio] = o;
  const at = HORIZON_SHORT[h] ?? h;
  if (c === 'emptied') return { cls: 'dead', text: cause === 'pulled' ? 'Liquidity pulled' : cause === 'sold-out' ? 'Sold down to nothing' : 'Pool emptied', small: at };
  if (c === 'dumped') return { cls: 'dead', text: 'Price fell by four fifths or more', small: at };
  if (c === 'delisted') return { cls: 'dead', text: 'No longer listed', small: at };
  if (c === 'quiet') return { cls: 'quiet', text: 'Gone quiet', small: `${at}${ratio !== null ? `, ${pct(Math.min(ratio, 9.99))} of the money left` : ''}` };
  if (c === 'standing') return { cls: 'alive', text: 'Still standing', small: `${at}${ratio !== null ? `, ${pct(Math.min(ratio, 9.99))} of the money left` : ''}` };
  return { cls: 'wait', text: 'Not graded', small: at };
}

export function layout({ page, title, body, ctx }) {
  const nav = (id, href, label) => `<a href="${href}"${page === id ? ' aria-current="page"' : ''}>${label}</a>`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${esc(title)}</title>
<meta name="description" content="Launch Replay looks at new Solana tokens a couple of minutes after they start trading, then goes back and writes down what happened to each one.">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:opsz,wght@12..96,500..700&family=Inter:wght@400;500;600;700&display=swap">
<link rel="stylesheet" href="assets/style.css">
<link rel="stylesheet" href="assets/site.css">
<script>try { const t = localStorage.getItem('lr-theme'); if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t; } catch {}</script>
</head>
<body>
<div class="page">
  <header class="mast">
    <a class="brand" href="index.html">Launch Replay</a>
    <nav class="nav" aria-label="Pages">${nav('launches', 'index.html', 'Launches')}${nav('report', 'report-card.html', 'Report card')}</nav>
    <form class="search" id="search"><input id="searchinput" type="text" aria-label="Find a token" autocomplete="off" spellcheck="false" placeholder="Paste a token address"></form>
    <button class="themebtn" type="button" id="themebtn" aria-label="Switch between light and dark">Light / dark</button>
  </header>
  <p class="searchnote" id="searchnote" hidden></p>
${body}
  <footer class="foot">
    <p>Updated ${when(ctx.exported_at)}. Checks version ${esc(ctx.current)}. Pool, trade and holder data: ${CG}. Token accounts and wallet balances are read from Solana.</p>
    <p>The flags, passes and grades on this site are ours. They don't come from CoinGecko.</p>
    <p>None of this is financial advice. A launch that passes our checks can still go to zero.</p>
    <p>Built for the Long Tail hackathon (CoinGecko API × Superteam).</p>
  </footer>
</div>
<script src="assets/app.js" defer></script>
</body>
</html>
`;
}

// ---------- small pieces
const callCell = (r) => {
  if (r.s === 'passed') return `<span class="pill solid">Passed the checks</span>`;
  if (r.s === 'unknown') return `<span class="pill fence">Couldn't read everything</span><span class="why">${r.u?.length ? `We couldn't read ${esc(CHECK_NAMES[r.u[0]] ?? r.u[0])}${r.u.length > 1 ? `, and ${r.u.length - 1} more` : ''}` : 'Something could not be read'}</span>`;
  return `<span class="pill flag">Screened out${r.fm !== null && r.fm !== undefined ? ` at minute ${Math.max(1, Math.round(r.fm))}` : ''}</span><span class="why">${esc(tidy(r.w ?? 'Failed a check'))}</span>`;
};
const ebCell = (r, limit) => (r.h === null || r.h === undefined
  ? `<span class="eb none">not read</span>`
  : `<span class="eb"><span class="track"><span class="fill" style="width:${Math.min(100, (r.h / (limit * 2)) * 100).toFixed(1)}%"></span><span class="limit"></span></span><span class="pc">${pct(r.h, r.h < 0.1 ? 1 : 0)}</span></span>`);
const outCell = (r) => { const o = outcomeWords(r.o); return `<span class="out ${o.cls}">${o.text}<small>${esc(o.small)}</small></span>`; };
export const launchRow = (r, limit, hidden = false) => `<a class="lrow" href="launch.html?p=${esc(r.p)}" data-s="${r.s}"${hidden ? ' hidden' : ''}>
  <span class="tok"><span class="av">${esc((r.n || '?').trim().charAt(0).toUpperCase())}</span><span><span class="nm">${esc(r.n)}</span><br><span class="meta">${when(r.c)} · ${esc(venue(r.d))}</span></span></span>
  <span class="money">${usd(r.m)}</span>
  ${ebCell(r, limit)}
  ${outCell(r)}
  <span class="call">${callCell(r)}</span>
  <span class="chev" aria-hidden="true">›</span>
</a>`;

// Money in the pool at each time we looked, drawn as a line across a small frame.
function heroFrame(h) {
  if (!h) return '';
  const pts = [];
  for (const l of h.looks) if (l.money !== null && l.min !== null) pts.push({ min: l.min, usd: l.money });
  for (const o of h.outcomes) if (o.money !== null && o.class !== 'missed') pts.push({ min: { h1: 60, h6: 360, h24: 1440, d3: 4320, d7: 10080 }[o.horizon], usd: o.money, end: o });
  const upTo = pts.filter((p) => p.min <= 61);
  if (upTo.length < 2) return '';
  const W = 520, H = 170, top = Math.max(...upTo.map((p) => p.usd)) * 1.15, x = (m) => 14 + (m / 60) * (W - 28), y = (u) => H - 12 - (u / top) * (H - 40);
  const first = upTo[0], last = upTo[upTo.length - 1];
  const lost = last.usd < first.usd ? 1 - last.usd / first.usd : null;
  const pull = h.outcomes.find((o) => o.pulls?.first_remove_min !== null && o.pulls?.first_remove_min !== undefined)?.pulls ?? null;
  // Between two looks we did not see the pool. If we know the minute the liquidity started coming out, the line holds
  // level until then. If we do not, it is drawn dashed.
  const drawn = [];
  upTo.forEach((p, i) => {
    const prev = upTo[i - 1];
    if (prev && pull && pull.first_remove_min > prev.min && pull.first_remove_min < p.min && p.usd < prev.usd) drawn.push({ min: pull.first_remove_min, usd: prev.usd });
    drawn.push(p);
  });
  const known = drawn.length > upTo.length || upTo.length > 2;
  const line = drawn.map((p, i) => `${i ? 'L' : 'M'}${x(p.min).toFixed(1)} ${y(p.usd).toFixed(1)}`).join(' ');
  const area = `${line} L${x(last.min).toFixed(1)} ${H} L${x(first.min).toFixed(1)} ${H} Z`;
  const said = `We flagged it ${Math.max(1, Math.round(h.flagged_min))} minutes in: ${esc(tidy(h.why ?? '').replace(/^./, (c) => c.toLowerCase()))}.`
    + (pull ? ` The liquidity started coming out at minute ${Math.max(1, Math.round(pull.first_remove_min))}.` : '')
    + (lost !== null ? ` An hour after launch, ${pct(lost)} of the money in the pool was gone.` : '');
  return `<div class="frame" id="frame">
        <div class="f-head">
          <span class="av">${esc(h.name.charAt(0).toUpperCase())}</span>
          <span class="who"><b>${esc(h.name)}</b><small>money in its pool, first hour</small></span>
          <span class="pill flag at" style="--at: 0.3s">Flagged at minute ${Math.max(1, Math.round(h.flagged_min))}</span>
        </div>
        <div class="f-plot">
          <svg class="f-draw" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Money in the pool of ${esc(h.name)} at each time we looked during its first hour: ${upTo.map((p) => `${usd(p.usd)} at minute ${Math.round(p.min)}`).join(', ')}">
            <defs><linearGradient id="f-grad" x1="0" y1="0" x2="0" y2="1"><stop offset="0" style="stop-color: var(--s-pool); stop-opacity: 0.3"></stop><stop offset="1" style="stop-color: var(--s-pool); stop-opacity: 0.02"></stop></linearGradient></defs>
            <path d="${area}" fill="url(#f-grad)"></path><path d="${line}" class="f-line pool"${known ? '' : ' stroke-dasharray="5 5"'}></path>
          </svg>
          ${upTo.map((p, i) => `<span class="f-mark${i === 0 ? '' : ' plain'}" style="left:${(x(p.min) / W * 100).toFixed(1)}%; top:${(y(p.usd) / H * 100).toFixed(1)}%; --at:${(0.3 + (p.min / 60) * 3.1).toFixed(2)}s"></span>`).join('')}
          <span class="f-note" style="left:${Math.min(80, Math.max(20, x(first.min) / W * 100 + 8)).toFixed(1)}%; top:${Math.max(16, y(first.usd) / H * 100 - 5).toFixed(1)}%; --at: 0.5s">${usd(first.usd)} at minute ${Math.round(first.min)}</span>
          <span class="f-note stop" style="left:${Math.min(84, x(last.min) / W * 100 - 6).toFixed(1)}%; top:${Math.max(18, y(last.usd) / H * 100 - 6).toFixed(1)}%; --at: 3.4s">${usd(last.usd)} at minute ${Math.round(last.min)}</span>
        </div>
        <p class="f-say">${said}</p>
        <div class="f-foot">
          <a class="btn quiet" href="launch.html?p=${esc(h.pool)}">Open this launch</a>
          <span class="credit">Pool data: ${CG}</span>
        </div>
      </div>`;
}

function tailFigure(tail, floor) {
  if (tail.length < 5) return '';
  const W = 1000, H = 220, pad = 30, max = tail[0].usd, bw = (W - pad) / tail.length;
  const y = (u) => (u / max) * (H - 24);
  const cls = { passed: 'bar-pass', flagged: 'bar-stop', unknown: 'bar-unk', small: 'bar-small' };
  // Colour is not the only thing telling the groups apart: a launch that passed carries a dot above its bar,
  // and one we could not fully read is drawn as an outline.
  const bars = tail.map((t, i) => `<rect class="${cls[t.k] ?? 'bar-small'}" x="${(pad + i * bw).toFixed(2)}" y="${(H - Math.max(1, y(t.usd))).toFixed(1)}" width="${Math.max(0.6, bw - (bw > 3 ? 1 : 0.2)).toFixed(2)}" height="${Math.max(1, y(t.usd)).toFixed(1)}"></rect>${t.k === 'passed' ? `<circle class="bar-pass" cx="${(pad + i * bw + bw / 2).toFixed(2)}" cy="${Math.max(5, H - Math.max(1, y(t.usd)) - 7).toFixed(1)}" r="3.2"></circle>` : ''}`).join('');
  const c = (k) => tail.filter((t) => t.k === k).length;
  const fy = H - y(floor);
  return `<section class="figure" id="tailfig">
      <h3>Every new pool from the last three hours, biggest first</h3>
      <p class="fsub">One bar per pool, sized by the SOL or dollars in it.</p>
      <svg viewBox="0 0 ${W} ${H + 4}" role="img" aria-label="${tail.length} new pools ranked by the money in them. ${c('passed')} passed our checks, ${c('unknown')} could not be fully read, ${c('flagged')} were screened out and ${c('small')} were not checked.">
        <line class="grid-l" x1="${pad}" x2="${W}" y1="${H}" y2="${H}"></line>
        ${bars}
        ${floor < max ? `<line class="floor-l" x1="${pad}" x2="${W}" y1="${fy.toFixed(1)}" y2="${fy.toFixed(1)}"></line>` : ''}
        <text x="0" y="12">${usd(max)}</text><text x="0" y="${H - 2}">$0</text>
      </svg>
      <div class="legend">
        <span><i class="dotkey"></i>Passed, with a dot above (${c('passed')})</span>
        <span><i class="outkey"></i>Couldn't read everything, outlined (${c('unknown')})</span>
        <span><i style="background:var(--stop)"></i>Screened out (${c('flagged')})</span>
        <span><i style="background:var(--neutral-bar)"></i>Not checked (${c('small')})</span>
        ${floor < max ? `<span><i class="ln-key"></i>${usd(floor)}, where we start checking a wallet-made pool</span>` : ''}
      </div>
      <p class="fignote">Pools CoinGecko listed in those three hours on the venues we watch. ${CG}.</p>
    </section>`;
}

export function aboutChecks(cfg) {
  const s = cfg.screener, p = (v) => `${Math.round(v * 100)}%`;
  return [
    ['Can someone pull the liquidity?', `We read the pool's own account on Solana. On PumpSwap that shows who made the pool and how much of its liquidity they still hold. On Meteora DAMM v2 we read every position on the pool. It fails if one wallet can take out ${p(s.lpHeldMaxShare)} or more, or if liquidity has already been taken out.`, 'Solana: pool account, positions · CoinGecko: liquidity events'],
    ['Did one wallet buy up the bonding curve?', `If the token was sold on a launchpad first, we read every trade on that curve and add up what each wallet left with. It fails if one wallet left with ${p(s.curveWalletMaxShare)} or more of the supply.`, 'CoinGecko: trades on the curve pool'],
    ['Are the first buyers one group?', 'We look up who paid for the first transaction of the creator and the biggest early buyers. It fails if several of them were paid for by the same wallet.', 'Solana: first transaction of each wallet'],
    ['Is it a copy?', 'We keep every pool name we have seen. It fails if a different token launched under the same name in the day before.', 'CoinGecko: new pools list · our own record'],
    ['Do the early buyers hold too much?', `We take every wallet that bought in the first minute and read what each one holds right now. It fails if together they hold more than ${p(s.earlyHoldMaxShare ?? 0.3)} of the supply.`, 'CoinGecko: first-minute trades · Solana: balances'],
    ['Did the creator buy their own launch?', 'It fails if the creator wallet is one of the first-minute buyers.', 'CoinGecko: token info, first-minute trades'],
    ['Did a batch of wallets buy the same amount?', 'It fails if five or more wallets bought exactly the same amount and that made up a big part of the first minute. So far this one points the wrong way on our report card, and we show that there.', 'CoinGecko: first-minute trades'],
    ['Can more tokens be minted, or wallets frozen?', 'We read the token\'s own account. It fails if a mint or freeze authority is still live.', 'Solana: token account'],
    ['Is there real money in the pool?', `We count only the SOL, USDC or USDT side. It fails under ${usd(cfg.floorUsd)} for a pool a wallet made, or under ${usd(cfg.graduateFloorUsd ?? 1000)} for a pool that came off a bonding curve.`, 'CoinGecko: pool balances'],
  ];
}

// ---------- page 1: launches
export function launchesPage({ board, rows, hero, tail, shownFlagged, checks, ctx }) {
  const limit = ctx.cfg.screener.earlyHoldMaxShare ?? 0.3;
  const open = board.passed + board.unknown;
  const frame = heroFrame(hero);
  const notChecked = board.seen - board.checked;
  return `  <main class="view" id="home">
    <section class="hero${frame ? '' : ' solo'}">
      <div>
        <h1><span class="rl"><span>Who bought first,</span></span><span class="rl"><span>and are they still holding?</span></span></h1>
        <p class="sub fade" style="--d: 0.3s">We look at each new Solana token a couple of minutes after it starts trading. We check who bought first and who can take the money out of the pool. Then we come back an hour later, and again a day later, and write down what happened to it.</p>
        <div class="cta fade" style="--d: 0.42s">
          <a class="btn" href="#board">See the latest launches</a>
          <a class="btn quiet" href="report-card.html">See how our checks have done</a>
        </div>
      </div>
      ${frame}
    </section>

    <section id="board">
      <div class="sec-head">
        <h2>Launches</h2>
        <p class="what">In the 24 hours before this update we saw <b>${n(board.seen)}</b> new pools. <b>${n(board.checked)}</b> had enough real money in them to check. We screened out <b>${n(board.flagged)}</b> of those. <b>${n(board.passed)}</b> passed every check${board.unknown ? `, and <b>${n(board.unknown)}</b> had something we couldn't read` : ''}.</p>
        <p class="fresh"><span class="live">Updated ${when(board.exported_at)}</span>${board.record_since ? `<span>We started watching on ${when(board.record_since)}</span>` : ''}</p>
      </div>
      <div class="filters" id="filters">
        <button class="chip" type="button" data-f="open" aria-pressed="true">Not screened out<span>${n(open)}</span></button>
        <button class="chip" type="button" data-f="passed" aria-pressed="false">Passed<span>${n(board.passed)}</span></button>
        <button class="chip" type="button" data-f="unknown" aria-pressed="false">Couldn't read everything<span>${n(board.unknown)}</span></button>
        <button class="chip" type="button" data-f="flagged" aria-pressed="false">Screened out<span>${n(board.flagged)}</span></button>
      </div>
      <p class="key"><span><span class="pill flag">Screened out</span>failed at least one of our nine checks</span><span><span class="pill fence">Couldn't read everything</span>nothing failed, but a check came back unread, so it isn't a pass</span></p>
      <div class="board">
        <div class="cols"><span>Token</span><span class="r">Money in pool</span><span>Early buyers hold<i class="limitkey" style="margin-left: 10px"></i>${pct(limit)} limit</span><span>What happened</span><span>Our call</span><span></span></div>
        <div id="rows">
${rows.map((r) => launchRow(r, limit, r.s === 'flagged')).join('\n')}
        </div>
        <p class="empty" id="empty"${open ? ' hidden' : ''}>Nothing from the last 24 hours got through without a flag. That's how most days look so far: most new pools are made by a wallet that keeps the liquidity and can take it back out.</p>
      </div>
      <p class="boardnote" id="boardnote" data-shown="${shownFlagged}" data-flagged="${board.flagged}"${board.flagged > shownFlagged ? '' : ' hidden'}>The screened-out list shows the newest ${n(shownFlagged)} of ${n(board.flagged)}. Every one of them is counted on the report card.</p>
      <p class="boardnote">${n(notChecked)} of the pools we saw weren't checked. ${[board.too_small ? `${n(board.too_small)} had too little real money` : '', board.on_curve ? `${n(board.on_curve)} were still on a bonding curve` : '', board.not_checked_other ? `${n(board.not_checked_other)} were priced in a token we don't count, or sat on a venue we don't read` : '', board.no_look ? `${n(board.no_look)} had enough money but never got a first look from us` : ''].filter(Boolean).join('; ')}. Pool data: ${CG}.</p>
    </section>

    <details class="how">
      <summary>How we check a launch <span>nine checks, about two minutes in and again at thirty</span></summary>
      <div class="inner">
        <ol class="steps">
${checks.map(([q, a, src]) => `          <li><span class="dotk">?</span><span><b class="whatk">${esc(q)}</b><br>${esc(a)}<br><code>${esc(src)}</code></span></li>`).join('\n')}
        </ol>
        <p class="credit">A check we can't read comes back "unread". It never counts as a pass. On-chain market data: ${CG}.</p>
      </div>
    </details>

    ${tailFigure(tail, ctx.cfg.floorUsd)}
  </main>`;
}

// ---------- page 2: one launch (filled in by app.js from that launch's file)
export function launchShell() {
  return `  <main class="view" id="launch" aria-live="polite">
    <a class="back" href="index.html">← Back to launches</a>
    <p class="lede" id="launch-wait">Loading this launch…</p>
  </main>`;
}

// ---------- page 3: the report card
const rateBar = (label, t, cls) => {
  const s = t?.standing;
  if (!t || !t.n) return '';
  if (!s || !s.n) return `<div class="cmp-row"><div class="cmp-name"><b>${label}</b><span>${n(t.n)} launches, none graded yet</span></div><div class="cmp-track"></div></div>`;
  const w = Math.max(0.6, s.rate * 100);
  return `<div class="cmp-row"><div class="cmp-name"><b>${label}</b><span>${n(s.k)} of ${n(s.n)} still standing${t.waiting ? `, ${n(t.waiting)} more waiting for a grade` : ''}</span></div>
          <div class="cmp-track"><div class="cmp-fill ${cls}" style="width:${w.toFixed(1)}%"></div><div class="cmp-ci" style="left:${(s.lo * 100).toFixed(1)}%; width:${((s.hi - s.lo) * 100).toFixed(1)}%"></div><div class="cmp-val" style="left:${Math.min(78, Math.max(w, s.hi * 100)).toFixed(1)}%">${pct(s.rate)}</div></div>
          <p class="cmp-note">The line under the bar is the likely range, ${pct(s.lo)} to ${pct(s.hi)}</p></div>`;
};
const CHECK_TITLES = {
  liquidity_pullable: 'Someone can pull the liquidity', curve_holders: 'One wallet bought up the bonding curve', linked_buyers: 'The first buyers are one group', copy: 'It copies an earlier name',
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
    const wrong = both && fn >= 5 && pn >= 5 && f.rate > p.rate;
    const part = (s, word) => (s && s.n ? `${word}: ${n(s.k)} of ${n(s.n)} still standing (${pct(s.rate)})` : `${word}: none graded yet`);
    const other = (c?.unread?.n ?? 0) + (c?.na?.n ?? 0);
    return `<div class="rc-row"><div class="rc-name">${title}${wrong ? '<span class="grade wrong">points the wrong way so far</span>' : ''}</div>
          <div class="rc-track">${link}${dot(f, 'fail')}${dot(p, 'pass')}</div>
          <p class="rc-say"><span class="k fail"></span>${part(f, 'Failed it')} <span class="k pass"></span>${part(p, 'Passed it')}${other ? ` <span class="rc-other">${n(other)} unread or not applicable</span>` : ''}</p></div>`;
  }).join('\n');
}
function endings(card) {
  const cl = card.all.classes ?? {}, g = card.all.graded || 0;
  if (!g) return '';
  const parts = [['emptied', 'Pool emptied', 'var(--stop)'], ['dumped', 'Price fell by four fifths', 'var(--s-pool)'], ['delisted', 'No longer listed', 'var(--muted)'], ['quiet', 'Gone quiet', 'var(--neutral-bar)'], ['standing', 'Still standing', 'var(--s-price)']]
    .map(([k, label, color]) => ({ k, label, color, v: k === 'delisted' ? card.all.delisted ?? cl[k] ?? 0 : cl[k] ?? 0 })).filter((x) => x.v > 0);
  const pulls = card.pulls;
  const med = pulls?.minutes_to_first_pull?.median ?? pulls?.minutes_to_first_pull?.p50 ?? null;
  const maker = pulls?.by_the_pool_maker;
  return `<section class="figure">
      <h3>How they ended</h3>
      <p class="fsub">All ${n(g)} graded launches, whatever we said about them.</p>
      <div class="funnel">${parts.map((x) => `<i style="flex:${x.v}; background:${x.color}" title="${x.label}: ${x.v}"></i>`).join('')}</div>
      <div class="funnel-key">${parts.map((x) => `<span><i style="background:${x.color}"></i>${x.label} <b>${n(x.v)}</b></span>`).join('')}</div>
      ${pulls?.n ? `<p class="fignote big">${n(pulls.n)} of them were emptied by somebody taking the liquidity out.${med !== null ? ` Half of those first removals came within ${Math.round(med)} minutes of the pool opening.` : ''}${maker?.n ? ` Where we could tell who did it, it was the wallet that made the pool in ${n(maker.k)} of ${n(maker.n)}.` : ''}</p>` : ''}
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
  return blocks ? `<section class="figure"><h3>Numbers other tools show</h3><p class="fsub">The same grading, for figures you'll see elsewhere. This is how we find out whether any of them tells the launches that last from the ones that don't.</p><div class="std-grid">${blocks}</div><p class="fignote">Scores and holder figures: ${CG}. The grading is ours.</p></section>` : '';
}
export function reportPage({ card, others, recent, ctx }) {
  if (!card) return `  <main class="view"><div class="sec-head"><h2>Report card</h2><p class="what">Nothing has been graded yet. We grade each launch an hour after its pool opened, so the first results show up about an hour after the logger starts.</p></div></main>`;
  const limit = ctx.cfg.screener.earlyHoldMaxShare ?? 0.3;
  const hs = Object.keys(card.horizons);
  const sections = hs.map((h) => {
    const c = card.horizons[h];
    if (!c.all.graded) return '';
    return `<section class="figure">
      <h3>Still standing ${HORIZON_WORDS[h]}</h3>
      <p class="fsub">If screening out means anything, the launches we screened out should last less often than the ones we didn't. ${n(c.all.graded)} graded${c.all.waiting ? `, ${n(c.all.waiting)} still waiting` : ''}.</p>
      <div class="cmp">
        ${rateBar('Launches we screened out', c.by_result?.flagged, 'stop')}
        ${rateBar('Launches we couldn\'t fully read', c.by_result?.unknown, 'unk')}
        ${rateBar('Launches that passed', c.by_result?.passed, 'ok')}
        ${rateBar('All of them', c.all, 'all')}
      </div>
      <p class="fignote">"Still standing" means the pool still has most of its money, the price hasn't collapsed and people are still trading. The rules were written down before anything was graded. The line under each bar is the 95% interval. With few launches it's wide, and the true rate could be anywhere along it.</p>
    </section>`;
  }).join('\n');
  const later = hs.filter((h) => !card.horizons[h].all.graded).map((h) => HORIZON_WORDS[h].replace(' later', ''));
  const laterNote = later.length ? `<p class="boardnote">No launch on this version has reached its grade for ${later.length > 1 ? `${later.slice(0, -1).join(', ')} or ${later[later.length - 1]}` : later[0]} later yet. Those show up here as they come in.</p>` : '';
  const main = card.horizons.h1?.all.graded ? card.horizons.h1 : card.horizons[hs.find((h) => card.horizons[h].all.graded) ?? hs[0]];
  const mainH = main.horizon;
  return `  <main class="view">
    <div class="sec-head">
      <h2>Report card</h2>
      <p class="what">Every launch we checked gets graded later against what really happened to it. Dead ones are counted, and so are the ones we got wrong.</p>
      <p class="fresh"><span class="live">Updated ${when(ctx.exported_at)}</span><span>Checks version <b>${esc(card.version)}</b>, ${n(card.looks)} launches from ${when(card.from)} to ${when(card.to)}</span></p>
      ${others.length ? `<p class="fresh">Each version of the checks is graded on its own. Earlier and later versions: ${others.map((o) => `<a href="${o.file}">${esc(o.version)}</a>`).join(', ')}</p>` : ''}
    </div>
${sections}
    ${laterNote}
    <section class="figure">
      <h3>Check by check, ${HORIZON_WORDS[mainH]}</h3>
      <p class="fsub">For each check: how often a launch was still standing when it failed the check, next to when it passed. A check that's doing its job has the red dot to the left of the green one.</p>
      <div class="rc">
${checkRows(main)}
        <div class="rc-axis"><span>0% standing</span><span style="left:50%">50%</span><span style="left:100%">100%</span></div>
      </div>
      <p class="fignote">A launch can fail more than one check. Small counts move a lot, so read the counts before the dots.</p>
    </section>
    ${endings(main)}
    ${standardRows(main)}
    ${recent.length ? `<section class="figure">
      <h3>The latest graded launches</h3>
      <p class="fsub">What we said at the launch, and what happened.</p>
      <div class="board flat"><div id="rows">
${recent.map((r) => launchRow(r, limit)).join('\n')}
      </div></div>
    </section>` : ''}
  </main>`;
}
