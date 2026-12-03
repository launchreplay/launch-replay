// Launch Replay, in the browser: the theme switch, the board's filters, the address search, and one launch's page.
// Every figure comes from the files the build wrote. Nothing here calls CoinGecko or Solana.
(() => {
  const $ = (s, el = document) => el.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const usd = (v) => (v === null || v === undefined ? 'not read' : v >= 1e6 ? `$${(v / 1e6).toFixed(1)}m` : v >= 10000 ? `$${Math.round(v / 1000)}k` : v >= 1000 ? `$${(v / 1000).toFixed(1)}k` : `$${Math.round(v)}`);
  const pct = (v, d) => (v === null || v === undefined ? 'not read' : v > 0 && v < 0.0005 ? 'under 0.1%' : `${(v * 100).toFixed(d ?? (v < 0.1 && v > 0 ? 1 : 0))}%`);
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const when = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')} UTC`; };
  const minute = (m) => (m === null || m === undefined || !Number.isFinite(m) ? '?' : Math.max(1, Math.round(m)));
  const mins = (m) => { const k = minute(m); return `${k} minute${k === 1 ? '' : 's'}`; };
  const CW = window.innerWidth < 640 ? 340 : 560; // charts are drawn narrower on a phone so their labels stay readable
  const tidy = (s) => String(s ?? '').replace(/(\d)\.0%/g, '$1%');
  const VENUES = { pumpswap: 'PumpSwap', 'meteora-damm-v2': 'Meteora DAMM v2', meteora: 'Meteora', raydium: 'Raydium', 'raydium-clmm': 'Raydium CLMM', orca: 'Orca' };
  const CG = '<a href="https://www.coingecko.com/en/api" rel="noopener">Powered by CoinGecko API</a>';
  const H_MIN = { h1: 60, h6: 360, h24: 1440, d3: 4320, d7: 10080 };
  const H_AT = { h1: '1 hour in', h6: '6 hours in', h24: '1 day in', d3: '3 days in', d7: '7 days in' };
  const H_AFTER = { h1: 'an hour in', h6: 'six hours in', h24: 'a day in', d3: 'three days in', d7: 'a week in' };

  // ---- the opening sequence. It only starts once the page is really being drawn, and it is switched off again
  // afterwards, so a page loaded in a background tab or a slow one never sits there half drawn.
  const home = $('#home');
  if (home && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    requestAnimationFrame(() => {
      home.classList.add('go'); $('#frame')?.classList.add('play');
      setTimeout(() => home.classList.add('done'), 6500);
    });
  }

  // ---- theme
  $('#themebtn')?.addEventListener('click', () => {
    const root = document.documentElement;
    const dark = root.dataset.theme ? root.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
    root.dataset.theme = dark ? 'light' : 'dark';
    try { localStorage.setItem('lr-theme', root.dataset.theme); } catch {}
  });

  // ---- a one-page build holds every view. Links between pages become a change of the part after the #,
  // and every launch's data comes from one file.
  const SINGLE = document.body.dataset.single === '1';
  let bundle = null;
  const loadBundle = () => (bundle ??= fetch('launches.json').then((r) => (r.ok ? r.json() : Promise.reject(new Error('missing')))));
  const loadIndex = () => (SINGLE ? loadBundle().then((b) => b.index) : fetch('data/index.json').then((r) => r.json()));
  const loadLaunch = (pool) => (SINGLE ? loadBundle().then((b) => (Object.hasOwn(b.launches, pool) ? b.launches[pool] : Promise.reject(new Error('missing'))))
    : fetch(`data/launch/${pool}.json`).then((r) => (r.ok ? r.json() : Promise.reject(new Error('missing')))));
  const goLaunch = (pool) => { if (SINGLE) location.hash = `launch-${pool}`; else location.href = `launch.html?p=${encodeURIComponent(pool)}`; };

  // ---- search by token or pool address
  $('#search')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const v = $('#searchinput').value.trim(), note = $('#searchnote');
    if (!v) return;
    try {
      const index = await loadIndex();
      if (Object.hasOwn(index, v)) { note.hidden = true; goLaunch(index[v]); return; }
      note.textContent = 'We don\'t have a page for that address. We keep pages for launches from the last two days, and for older ones that weren\'t screened out.';
    } catch { note.textContent = 'The list of launches couldn\'t be loaded. Try again in a moment.'; }
    note.hidden = false;
  });

  // ---- the board's filters
  const filters = $('#filters');
  if (filters) {
    const rows = [...document.querySelectorAll('#rows .lrow')], empty = $('#empty'), note = $('#boardnote');
    const EMPTY = { through: 'Nothing from the last 24 hours has got through both looks.', wait: 'Nothing is waiting on its 30-minute look.', gone: 'Nothing lost its money by the 30-minute look without failing a check.', unjudged: 'Nothing is in this group.', flagged: 'Nothing was screened out in the last 24 hours.' };
    const show = (f) => {
      let shown = 0;
      for (const r of rows) { const on = r.dataset.s === f; r.hidden = !on; if (on) shown++; }
      if (empty) { empty.hidden = shown > 0; if (!shown) empty.textContent = EMPTY[f] ?? 'Nothing here.'; }
      if (note) note.hidden = !(f === 'flagged' && Number(note.dataset.flagged) > Number(note.dataset.shown));
      for (const b of filters.querySelectorAll('.chip')) b.setAttribute('aria-pressed', String(b.dataset.f === f));
    };
    filters.addEventListener('click', (e) => { const b = e.target.closest('.chip'); if (b) show(b.dataset.f); });
  }

  // ---- one launch
  const root = $('#launch');
  const POOL = /^[1-9A-HJ-NP-Za-km-z]{20,60}$/;
  function openLaunch(pool) {
    if (!root) return;
    root.innerHTML = `<a class="back" href="index.html">← Back to launches</a><p class="lede" id="launch-wait" role="status">Loading this launch…</p>`;
    const fail = (msg) => { $('#launch-wait').textContent = msg; };
    if (!pool || !POOL.test(pool)) { fail('No launch was named in the link.'); return; }
    loadLaunch(pool).then(render).catch(() => fail(SINGLE ? 'This preview doesn\'t carry a page for that launch.' : 'We don\'t have a page for this launch. Pages are kept for the last two days, and for anything that wasn\'t screened out.'));
  }
  if (SINGLE) {
    const views = { home: $('#home'), report: $('#report'), launch: root };
    const show = (name) => {
      for (const [k, el] of Object.entries(views)) if (el) el.hidden = k !== name;
      for (const a of document.querySelectorAll('.nav a')) { const on = (name === 'report') === /report/.test(a.getAttribute('href')) && name !== 'launch'; if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); }
    };
    const route = () => {
      const h = location.hash.slice(1);
      if (h.startsWith('launch-')) { show('launch'); openLaunch(h.slice(7)); window.scrollTo(0, 0); }
      else if (h === 'report-card') { show('report'); window.scrollTo(0, 0); }
      else { show('home'); if (h && h !== 'launches') document.getElementById(h)?.scrollIntoView(); else window.scrollTo(0, 0); }
    };
    // A link to another page of the site is turned into a view of this one.
    document.addEventListener('click', (e) => {
      const a = e.target.closest?.('a[href]');
      if (!a) return;
      const href = a.getAttribute('href');
      const m = /^launch\.html\?p=([1-9A-HJ-NP-Za-km-z]{20,60})$/.exec(href);
      const to = m ? `launch-${m[1]}` : href === 'index.html' ? 'launches' : /^report-card.*\.html$/.test(href) ? 'report-card' : null;
      if (to === null) return;
      e.preventDefault();
      if (location.hash.slice(1) === to) route(); else location.hash = to;
    });
    window.addEventListener('hashchange', route);
    route();
  } else if (root) openLaunch(new URLSearchParams(location.search).get('p'));

  const CHECKS = [
    ['liquidity_pullable', 'Nobody can pull the liquidity', (c) => (c.reason === 'liquidity-pulled' ? 'Liquidity has been taken out of the pool' : `One wallet holds ${pct(c.value)} of the pool's liquidity and can take it out`)],
    ['curve_holders', 'No one wallet bought up the bonding curve', (c) => `One wallet left the bonding curve with ${pct(c.value)} of the supply`],
    ['linked_buyers', 'The first buyers weren\'t paid for by one wallet', (c) => `${c.value ?? 'Several'} of the first buyers were paid for by the same wallet`],
    ['copy', 'No earlier launch under this name in our record', (c) => (c.value === 1 ? 'This name was launched once already in the day before' : `This name was launched ${c.value} times already in the day before`)],
    ['early_buyers', (c) => `Early buyers hold ${pct(c.value)} of the supply`, (c) => `Early buyers hold ${pct(c.value)} of the supply, over our ${pct(c.limit)} limit`],
    ['creator_bought', 'The creator didn\'t buy in the first minute', () => 'The creator bought their own launch'],
    ['copy_paste_buyers', 'No batch of same-size buys', (c) => `${c.value ?? 'Several'} wallets bought exactly the same amount`],
    ['mint_freeze', 'No new tokens can be minted, and no wallet can be frozen', () => 'More tokens can be minted, or wallets can be frozen'],
    ['real_money', (c) => `${usd(c.value)} of real money in the pool`, (c) => `Only ${usd(c.value)} of real money in the pool`],
  ];
  const UNREAD = { liquidity_pullable: 'Who can take the money out', curve_holders: 'Who held what when it left the bonding curve', linked_buyers: 'Whether the first buyers are one group', copy: 'Whether it copies an earlier name',
    early_buyers: 'What the early buyers hold', creator_bought: 'Whether the creator bought', copy_paste_buyers: 'Whether wallets bought the same amount', mint_freeze: 'Whether more can be minted', real_money: 'The money in the pool' };

  const DEAD = ['emptied', 'pulled', 'dumped'];
  function ending(o) {
    if (!o) return null;
    const c = o.class;
    if (c === 'emptied') return { cls: 'dead', head: o.cause === 'pulled' ? 'The liquidity was pulled.' : o.cause === 'sold-out' ? 'The pool was sold down to nothing.' : 'The pool was emptied.' };
    if (c === 'pulled') return { cls: 'dead', head: 'Half or more of the liquidity was taken out.' };
    if (c === 'dumped') return { cls: 'dead', head: 'The price fell by four fifths or more.' };
    if (c === 'delisted') return { cls: '', head: 'CoinGecko\'s answer didn\'t include the pool.' };
    if (c === 'quiet') return { cls: '', head: 'It had gone quiet.' };
    if (c === 'standing') return { cls: 'alive', head: 'It was still standing.' };
    if (c === 'missed') return { cls: 'pending', head: 'We missed this look.' };
    if (c === 'unknown') return { cls: 'pending', head: 'We couldn\'t grade this look.' };
    return { cls: '', head: 'Not graded.' };
  }

  // What happened, for the headline. Each ending gets its own words: losing the money is not the same as a fallen price.
  function after(last) {
    const at = H_AFTER[last.horizon];
    if (last.class === 'emptied') return last.cause === 'pulled' ? 'the liquidity was pulled' : 'the pool was emptied';
    if (last.class === 'pulled') return 'half or more of the liquidity was taken out';
    if (last.class === 'dumped') return 'the price fell by four fifths or more';
    if (last.class === 'delisted') return `CoinGecko's answer no longer had the pool ${at}`;
    if (last.class === 'standing') return `it was still standing ${at}`;
    if (last.class === 'quiet') return 'it has gone quiet';
    return `we couldn't grade it ${at}`;
  }
  function headline(d, last) {
    const said = d.status === 'flagged' ? 'We flagged it' : d.status === 'passed' ? 'It passed our checks' : 'We couldn\'t read everything';
    if (!last) return d.status === 'flagged' ? `We flagged it at minute ${minute(d.flagged_min)}. It's too new to grade.` : d.status === 'passed' ? 'It passed our checks. It\'s too new to grade.' : 'We couldn\'t read everything, so this isn\'t a pass.';
    return `${said}, and ${after(last)}.`;
  }

  // A small line chart over the times we looked. The points are evenly spaced: the gaps between looks are not to scale.
  function looksChart(points, { color, label }) {
    const W = CW, H = 150, padL = 14, padR = 14, top = 30, bottom = 26;
    const max = Math.max(...points.map((p) => p.v), 0) || 1;
    const x = (i) => (points.length === 1 ? W / 2 : padL + 20 + (i / (points.length - 1)) * (W - padL - padR - 40));
    const y = (v) => H - bottom - (v / max) * (H - top - bottom);
    const line = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(p.v).toFixed(1)}`).join(' ');
    return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(label)}: ${esc(points.map((p) => `${p.say} at ${p.at}`).join(', '))}">
      <line class="grid-l" x1="${padL}" x2="${W - padR}" y1="${H - bottom}" y2="${H - bottom}"></line>
      <path d="${line}" class="ln" style="stroke:${color}" stroke-dasharray="2 6"></path>
      ${points.map((p, i) => `<circle class="pt" cx="${x(i).toFixed(1)}" cy="${y(p.v).toFixed(1)}" r="5" style="fill:${p.bad ? 'var(--stop)' : color}"></circle>
      <text class="vlabel" x="${x(i).toFixed(1)}" y="${(y(p.v) - 10).toFixed(1)}" text-anchor="middle">${esc(p.short ?? p.say)}</text>
      <text class="xlabel" x="${x(i).toFixed(1)}" y="${H - 8}" text-anchor="middle">${esc(p.at)}</text>`).join('')}
    </svg>`;
  }

  // The first hour's price, when the logger has stored it. Each row is a minute that had a trade: [unix seconds, open, close].
  // 1x is the opening price of the first of those minutes. Between trades the price did not move, so the line steps.
  function priceChart(rows, created, looks) {
    const t0 = Date.parse(created) / 1000;
    const pts = rows.map((r) => ({ m: (r[0] - t0) / 60, o: Number(r[1]), c: Number(r[2]) })).filter((p) => Number.isFinite(p.m) && p.o > 0 && p.c > 0 && p.m >= -1 && p.m <= 61).sort((a, b) => a.m - b.m);
    if (pts.length < 3) return '';
    const W = CW, H = 170, padL = 14, padR = 14, top = 14, bottom = 24;
    const base = pts[0].o, max = Math.max(base, ...pts.map((p) => p.c)), x = (m) => padL + (Math.min(60, Math.max(0, m)) / 60) * (W - padL - padR), y = (c) => H - bottom - (c / max) * (H - top - bottom);
    let line = `M${x(pts[0].m).toFixed(1)} ${y(base).toFixed(1)} L${x(pts[0].m).toFixed(1)} ${y(pts[0].c).toFixed(1)}`;
    for (let i = 1; i < pts.length; i++) line += ` L${x(pts[i].m).toFixed(1)} ${y(pts[i - 1].c).toFixed(1)} L${x(pts[i].m).toFixed(1)} ${y(pts[i].c).toFixed(1)}`;
    const peak = pts.reduce((a, b) => (b.c > a.c ? b : a)), end = pts[pts.length - 1];
    const times = (v) => { const k = v / base; return k < 0.01 ? 'under 0.01x' : `${k.toFixed(k >= 10 ? 0 : k >= 1 ? 1 : 2)}x`; };
    const baseSay = pts[0].m <= 1.5 ? '1x is its first trade' : `1x is its price at minute ${Math.round(pts[0].m)}, the first we have`;
    const marks = looks.filter((l) => l.min !== null && l.min <= 60).map((l) => `<line class="head-l" x1="${x(l.min).toFixed(1)}" x2="${x(l.min).toFixed(1)}" y1="${top}" y2="${H - bottom}"></line>`).join('');
    return `<div><div class="strip-head"><span class="lab" style="--k: var(--s-price)">Price in its first hour <span class="hint">${baseSay}</span></span><span class="val">${times(end.c)}</span></div>
      <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Price over the first hour. It peaked at ${times(peak.c)} at minute ${Math.round(peak.m)} and was at ${times(end.c)} at minute ${Math.round(end.m)}. ${baseSay}.">
        <line class="grid-l" x1="${padL}" x2="${W - padR}" y1="${H - bottom}" y2="${H - bottom}"></line>${marks}
        <path d="${line} L${x(end.m).toFixed(1)} ${H - bottom} L${x(pts[0].m).toFixed(1)} ${H - bottom} Z" style="fill: var(--s-price); opacity: 0.12"></path>
        <path d="${line}" class="ln price"></path>
        <text class="vlabel" x="${Math.min(W - 60, Math.max(40, x(peak.m))).toFixed(1)}" y="${Math.max(11, y(peak.c) - 6).toFixed(1)}" text-anchor="middle">Peak, ${times(peak.c)}</text>
        ${[0, 15, 30, 45, 60].map((m) => `<text class="xlabel" x="${x(m).toFixed(1)}" y="${H - 6}" text-anchor="${m === 0 ? 'start' : m === 60 ? 'end' : 'middle'}">${m === 0 ? 'launch' : `${m} min`}</text>`).join('')}
      </svg><p class="strip-note">The line holds level between trades. The thin upright lines are the times we looked. Price data: ${CG}.</p></div>`;
  }

  function tapeChart(tape, whole) {
    if (!tape.length) return '';
    const W = CW, H = 142, padL = 14, padR = 14, mid = 62, N = 12;
    const buy = Array(N).fill(0), sell = Array(N).fill(0);
    let nb = 0, ns = 0;
    for (const t of tape) { const i = Math.min(N - 1, Math.max(0, Math.floor(t[0] / 5))); if (t[2] === 1) { buy[i] += t[1]; nb++; } else { sell[i] += t[1]; ns++; } }
    const max = Math.max(...buy, ...sell, 1), bw = (W - padL - padR) / N, h = (u) => (u / max) * 52;
    const sum = (a) => a.reduce((x, y) => x + y, 0);
    const bars = buy.map((u, i) => `${u > 0 ? `<rect class="tape-buy" x="${(padL + i * bw + 1).toFixed(1)}" y="${(mid - 1 - Math.max(2, h(u))).toFixed(1)}" width="${(bw - 2).toFixed(1)}" height="${Math.max(2, h(u)).toFixed(1)}" rx="3"></rect>` : ''}${sell[i] > 0 ? `<rect class="tape-sell" x="${(padL + i * bw + 1.75).toFixed(1)}" y="${(mid + 1.75).toFixed(1)}" width="${(bw - 3.5).toFixed(1)}" height="${Math.max(2, h(sell[i])).toFixed(1)}" rx="3"></rect>` : ''}`).join('');
    return `<div><div class="strip-head"><span class="lab" style="--k: var(--s-early)">The first minute's trading <span class="hint">dollars in each five seconds</span></span><span class="val">${nb} buys, ${ns} sells</span></div>
      <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${nb} buys worth ${usd(sum(buy))} and ${ns} sells worth ${usd(sum(sell))} in the first sixty seconds, in five-second steps">
        ${bars}
        <line class="grid-l" x1="${padL}" x2="${W - padR}" y1="${mid}" y2="${mid}"></line>
        ${[0, 20, 40, 60].map((sec) => `<text class="xlabel" x="${(padL + (sec / 60) * (W - padL - padR)).toFixed(1)}" y="${H - 2}" text-anchor="${sec === 0 ? 'start' : sec === 60 ? 'end' : 'middle'}">${sec === 0 ? 'pool opens' : `${sec} s`}</text>`).join('')}
      </svg><p class="strip-note">${usd(sum(buy))} was bought and ${usd(sum(sell))} sold in that minute. Filled bars above the line are buys, and outlined bars below it are sells. ${whole === false ? 'This minute was too busy to read in full, so some trades are missing. ' : ''}This is the list as it stood when we first looked. Trade data: ${CG}.</p></div>`;
  }

  const ebBar = (label, v, limit = 0.3) => (v === null || v === undefined ? '' : `<div class="ebrow"><span>${label}</span><span class="eb"><span class="track"><span class="fill" style="width:${Math.min(100, (v / (limit * 2)) * 100).toFixed(1)}%"></span><span class="limit"></span></span><span class="pc">${pct(v)}</span></span></div>`);

  function render(d) {
    const graded = d.outcomes.filter((o) => o.class !== 'missed');
    const last = graded[graded.length - 1] ?? null;
    const first = d.looks[0], latest = d.looks[d.looks.length - 1];
    const t30 = d.looks.find((l) => l.stage === 't30') ?? null;
    document.title = `${d.name} | Launch Replay`;

    const pill = d.status === 'flagged' ? `<span class="pill flag">Screened out at minute ${minute(d.flagged_min)}</span>` : d.status === 'passed' ? '<span class="pill solid">Passed the checks</span>' : '<span class="pill fence">Couldn\'t read everything</span>';
    const born = d.born?.route === 'curve' ? `It came off a bonding curve${d.born.minutes_on_curve !== null ? ` after ${d.born.minutes_on_curve >= 90 ? `${Math.round(d.born.minutes_on_curve / 60)} hours` : `${Math.round(d.born.minutes_on_curve)} minutes`} on it` : ''}.` : d.born?.route === 'direct' ? 'A wallet made this pool and put the money in itself.' : '';
    const lede = [d.why ? `${esc(tidy(d.why))}.` : '', first.money !== null ? `The pool had <b>${usd(first.money)}</b> of real money in it when we first looked, ${mins(first.min)} in.` : '', born].filter(Boolean).join(' ');

    // money in the pool at each time we looked
    const money = [];
    for (const l of d.looks) if (l.money !== null && l.min !== null) money.push({ v: l.money, say: usd(l.money), at: `${minute(l.min)} min` });
    for (const o of graded) if (o.money !== null) money.push({ v: o.money, say: `${usd(o.money)}${DEAD.includes(o.class) ? ' (' + ending(o).head.replace(/\.$/, '').toLowerCase() + ')' : ''}`, short: usd(o.money), at: H_AT[o.horizon].replace(' in', ''), bad: DEAD.includes(o.class) });
    // What the early buyers hold is a finding only when that check came back as a pass or a fail.
    const limit = d.limit_early ?? 0.3;
    const heldRead = (l) => l && ['pass', 'fail'].includes(l.checks?.early_buyers?.state);
    const candles = (d.candles ?? []).find((c) => c.series === 'm1');

    const proof = [];
    proof.push(`<li><p class="when">Minute ${minute(first.min)}</p><p class="head">We looked at it for the first time.</p><p class="body">${first.early_buyers !== null ? `${first.early_buyers} wallets had bought in the first minute${first.bought !== null ? `, ${pct(first.bought)} of the supply between them` : ''}.` : 'The first minute\'s trades couldn\'t be read.'}</p></li>`);
    for (const l of d.looks) {
      if (l.status === 'flagged') { proof.push(`<li class="flagged"><p class="when">Minute ${minute(l.min)}</p><p class="head">We flagged it.</p><p class="body">${esc(tidy(l.why ?? 'It failed a check'))}.</p></li>`); break; }
    }
    if (t30 && t30 !== first) proof.push(`<li><p class="when">Minute ${minute(t30.min)}</p><p class="head">We looked again.</p><p class="body">${t30.money !== null && first.money ? `The pool held ${usd(t30.money)}${t30.money < first.money * 0.5 ? ', less than half of what it had' : ''}.` : ''}${t30.held !== null && heldRead(t30) ? ` The early buyers held ${pct(t30.held)} of the supply.` : ''}</p></li>`);
    for (const o of d.outcomes) {
      const e = ending(o);
      const pull = o.pulls && o.pulls.first_remove_min !== null ? ` The first removal came at minute ${minute(o.pulls.first_remove_min)}${o.pulls.by_maker === true ? ', by the wallet that made the pool' : ''}.` : '';
      const left = o.money_ratio === null || o.class === 'missed' ? '' : o.money_ratio < 0.0005 ? 'None of the money we first saw was left in the pool.' : `${pct(Math.min(o.money_ratio, 9.99))} of the money we first saw was still in the pool.`;
      proof.push(`<li class="${e.cls}"><p class="when">${H_AT[o.horizon].replace(/^1 /, 'One ').replace(/^6 /, 'Six ').replace(/^3 /, 'Three ').replace(/^7 /, 'Seven ')}</p><p class="head">${e.head}</p><p class="body">${left}${pull}</p></li>`);
    }
    const due = ['h1', 'h6', 'h24', 'd3', 'd7'].find((h) => !d.outcomes.some((o) => o.horizon === h));
    const stillGoing = !last || !DEAD.includes(last.class);
    if (due && stillGoing) proof.push(`<li class="pending"><p class="when">${H_AT[due]}</p><p class="head">Not graded yet.</p><p class="body">We read the pool again then and add the result here.</p></li>`);

    const checks = CHECKS.map(([key, passText, failText]) => {
      const c = latest.checks[key];
      if (!c) return '';
      if (c.state === 'fail') return `<li class="bad"><span class="mkc">!</span><span>${esc(tidy(failText(c)))}</span></li>`;
      if (c.state === 'pass') return `<li><span class="mkc">✓</span><span>${esc(typeof passText === 'function' ? passText(c) : passText)}${c.note ? `<small>${esc(c.note)}</small>` : ''}</span></li>`;
      if (c.state === 'unread') return `<li class="unk"><span class="mkc">?</span><span>${esc(UNREAD[key])}: couldn't be read<small>${esc(c.note ?? 'A read failed or came back partial, so this is not a pass.')}</small></span></li>`;
      return `<li class="na"><span class="mkc">–</span><span>${esc(UNREAD[key])}: doesn't apply here${c.note ? `<small>${esc(c.note)}</small>` : ''}</span></li>`;
    }).join('');

    root.innerHTML = `<a class="back" href="index.html">← Back to launches</a>
      <div class="t-head"><span class="av">${esc(d.name.charAt(0).toUpperCase())}</span>
        <div><h2>${esc(d.name)}</h2><p class="meta">Trading on ${esc(VENUES[d.dex] ?? d.dex)} since ${when(d.created_at)}</p></div>${pill}</div>
      <div class="say-wrap"><p class="say">${esc(headline(d, last))}</p><p class="lede">${lede}</p></div>
      <div class="t-grid">
        <section class="stage">
          ${candles ? priceChart(candles.rows, d.created_at, d.looks) : ''}
          ${money.length ? `<div><div class="strip-head"><span class="lab" style="--k: var(--s-pool)">Money in the pool <span class="hint">each time we looked</span></span><span class="val">${money[money.length - 1].short ?? money[money.length - 1].say}</span></div>
            ${looksChart(money, { color: 'var(--s-pool)', label: 'Money in the pool each time we looked' })}
            <p class="strip-note">Only the SOL, USDC or USDT side is counted. We didn't see the pool between looks, so the line between the points is dotted, and the gaps aren't to scale. Figures after the first look use the SOL price from that first look. Pool data: ${CG}.</p></div>` : ''}
          ${first.bought !== null || first.held !== null ? `<div><div class="strip-head"><span class="lab" style="--k: var(--s-early)">Early buyers <span class="hint">share of the supply, limit ${pct(limit)}</span></span><span class="val">${first.early_buyers ?? ''}${first.early_buyers !== null ? ' wallets' : ''}</span></div>
            ${ebBar('Bought in the first minute', first.bought, limit)}${heldRead(first) ? ebBar(`Held at minute ${minute(first.min)}`, first.held, limit) : ''}${t30 && t30 !== first && heldRead(t30) ? ebBar(`Held at minute ${minute(t30.min)}`, t30.held, limit) : ''}
            <p class="strip-note">${heldRead(first) ? 'What they hold is read straight from Solana, wallet by wallet.' : 'We couldn\'t fully read what they still hold, so no figure is shown for it.'} The mark on each bar is our ${pct(limit)} limit.</p></div>` : ''}
          ${tapeChart(d.tape ?? [], d.tape_whole)}
        </section>
        <div class="side">
          <section class="card"><h3>Our call, and what happened</h3><ol class="proof">${proof.join('')}</ol></section>
          <section class="card"><h3>What we checked${latest !== first ? `, at minute ${minute(latest.min)}` : ''}</h3><ul class="checklist">${checks}</ul></section>
        </div>
      </div>
      <section class="about">
        <dl class="facts">
          <div><dt>Token address</dt><dd><span class="addr">${esc(d.mint ?? '')}</span></dd></div>
          <div><dt>Pool address</dt><dd><span class="addr">${esc(d.pool)}</span></dd></div>
          <div><dt>Checked with</dt><dd>Checks version ${esc(d.version)}<small>${d.looks.length} look${d.looks.length === 1 ? '' : 's'}, ${graded.length} grade${graded.length === 1 ? '' : 's'} so far</small></dd></div>
        </dl>
        <p class="claim">This page says what we read and when. It isn't advice, and a launch that passes our checks can still go to zero. Market data: ${CG}. Balances and token accounts are read from Solana. The call and the grades are ours.</p>
      </section>`;
  }
})();
