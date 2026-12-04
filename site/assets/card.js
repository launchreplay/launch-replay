// A launch's file, as a card: who can take the money out, who made the pool, who bought first, how launches read the
// same way ended, the first hour's price, and what happened. One renderer, used by the build for the pages it writes
// and by the browser for a launch's own page, so the two can never say different things.
// It takes a launch file (see site/build.mjs) and returns HTML. No network, no clock, no page.
(function (root) {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const N = (v) => Number(v).toLocaleString('en');
  const usd = (v) => (v === null || v === undefined ? 'not read' : v >= 1e6 ? `$${(v / 1e6).toFixed(1)}m` : v >= 10000 ? `$${Math.round(v / 1000)}k` : v >= 1000 ? `$${(v / 1000).toFixed(1)}k` : `$${Math.round(v)}`);
  const whole = (v) => `${Math.round(v * 100)}%`;
  const share = (v) => (v > 0 && v < 0.005 ? 'under 1%' : whole(v));
  const VENUES = { pumpswap: 'PumpSwap', 'meteora-damm-v2': 'Meteora DAMM v2', meteora: 'Meteora', raydium: 'Raydium', 'raydium-clmm': 'Raydium CLMM', orca: 'Orca' };
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const when = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')} UTC`; };
  // The record of first-minute buyers has to hold this many earlier launches before "seen before" says anything.
  const RECORD_MIN = 50;

  const row = (cls, glyph, q, a) => `<div class="fa"><span class="gl ${cls}" aria-hidden="true">${glyph}</span><dt>${q}</dt><dd>${a}</dd></div>`;

  // The look the card speaks from: the first one, which is what was known at the launch. A late read has only its own.
  const lookOf = (d) => { const looks = Array.isArray(d.looks) ? d.looks : []; return (d.late ? looks[looks.length - 1] : looks[0]) ?? null; };

  function whoCanPull(d) {
    const c = lookOf(d)?.checks?.liquidity_pullable ?? null, q = 'Who can take the money out';
    if (!c || c.state === 'unread' || c.state === 'na') return row('unk', '?', q, 'Couldn\'t be read');
    if (c.state === 'fail') {
      if (c.reason === 'liquidity-pulled') return row('bad', '!', q, 'It had already been taken out');
      return row('bad', '!', q, c.value !== null && c.value !== undefined ? (c.value >= 0.995 ? 'One wallet, all of it' : `One wallet, ${whole(c.value)} of it`) : 'One wallet');
    }
    const note = String(c.note ?? '');
    if (/A program made the pool/.test(note)) return row('ok', '✓', q, d.born?.route === 'curve' ? 'No one wallet. The launchpad made the pool.' : 'No one wallet. A program made the pool.');
    if (/locked for good/.test(note)) return row('ok', '✓', q, 'More than half is locked in for good');
    if (/No liquidity tokens exist/.test(note)) return row('ok', '✓', q, 'No one wallet, and the money was still there');
    return row('ok', '✓', q, 'No one wallet could take half of it');
  }

  // The wallet that made the pool, and what the record held about it at the look: a mark for each earlier pool,
  // red where the money was taken out of it.
  function whoMadeIt(d) {
    const q = 'Who made it', m = d.maker && typeof d.maker.w === 'string' ? d.maker : null;
    if (m) {
      const who = `<span class="addr">${esc(m.w.slice(0, 4))}…${esc(m.w.slice(-4))}</span>`;
      if (m.pools_before === null || m.pools_before === undefined) return row('unk', '·', q, `A wallet, ${who}`);
      if (m.pools_before === 0) return row('unk', '·', q, `A wallet, ${who}. Its first pool on record.`);
      const pulls = m.pulls_before ?? 0, shown = Math.min(40, m.pools_before);
      const marks = `<span class="marks" role="img" aria-label="${m.pools_before} earlier pools, ${pulls} with the money taken out">${Array.from({ length: shown }, (_, i) => `<i${i < pulls ? ' class="x"' : ''}></i>`).join('')}${m.pools_before > shown ? `<em>+${m.pools_before - shown}</em>` : ''}</span>`;
      return row(pulls ? 'bad' : 'unk', pulls ? '!' : '·', q, `A wallet with ${N(m.pools_before)} pool${m.pools_before === 1 ? '' : 's'} before this one${pulls ? `. It took the money out of ${N(pulls)}.` : '.'}${marks}`);
    }
    if (d.born?.route === 'curve') return row('ok', '·', q, 'A launchpad, after its sale ended');
    return row('unk', '?', q, 'Couldn\'t be read');
  }

  // Who bought in the first minute, and how many of them are regulars: wallets that had already been first-minute
  // buyers of earlier launches. Counted from the record as it stood at the look.
  function whoBoughtFirst(d) {
    const l = lookOf(d), q = 'Who bought first', b = d.buyers ?? null;
    if (!l || l.early_buyers === null || l.early_buyers === undefined) return row('unk', '?', q, 'The first minute couldn\'t be read');
    if (l.early_buyers === 0) return row('unk', '·', q, 'Nobody bought in the first minute');
    const held = l.held !== null && l.held !== undefined && ['pass', 'fail'].includes(l.checks?.early_buyers?.state) ? ` They ${d.late ? 'hold' : 'held'} ${share(l.held)} of all the tokens${d.late ? ' now' : ''}.` : '';
    const base = `${N(l.early_buyers)} wallet${l.early_buyers === 1 ? '' : 's'} in the first minute.`;
    const known = b && b.checked > 0 && b.pools_in_record >= RECORD_MIN && b.seen_before !== null && b.seen_5 !== null;
    if (!known) return row('unk', '·', q, `${base}${held}`);
    const of = b.checked === l.early_buyers ? `${N(b.checked)}` : `${N(b.checked)} biggest`;
    const reg = b.seen_5 === 0 ? `None of the ${of} had been first into five or more earlier launches on record.`
      : `${N(b.seen_5)} of the ${of} had been first into five or more earlier launches on record.`;
    const meter = `<span class="meter two" role="img" aria-label="${b.seen_5} of ${b.checked} were first into five or more earlier launches, ${b.seen_before - b.seen_5} more into one to four"><i class="r5" style="width:${((b.seen_5 / b.checked) * 100).toFixed(1)}%"></i><i class="r1" style="width:${(((b.seen_before - b.seen_5) / b.checked) * 100).toFixed(1)}%"></i></span>`;
    return row('unk', '·', q, `${base} ${reg}${held}${meter}`);
  }

  // How launches that got the same first reading ended. Counts from the record, dead ones included.
  function launchesLikeIt(d) {
    const k = d.like;
    if (!k || !k.six_n || k.six_gone === null || k.six_gone === undefined) return '';
    const half = k.stop?.[1], timed = half !== null && half !== undefined && k.hour_n;
    return row('unk', '≈', 'Launches read the same way', `${whole(k.six_gone)} of the ${N(k.six_n)} graded at six hours had lost their money.${timed ? ` Half of ${N(k.hour_n)} had stopped trading within ${half} minute${half === 1 ? '' : 's'} of the first look.` : ''}<span class="meter" aria-hidden="true"><i style="width:${Math.round(k.six_gone * 100)}%"></i></span>`);
  }

  function answers(d, { like = true } = {}) {
    return `<dl class="fas">${whoCanPull(d)}${whoMadeIt(d)}${whoBoughtFirst(d)}${like ? launchesLikeIt(d) : ''}</dl>`;
  }

  const pullMinute = (d) => (d.outcomes ?? []).map((o) => o.pulls?.first_remove_min).find((m) => typeof m === 'number' && m > 0) ?? (typeof d.liquidity?.first_remove_min === 'number' && d.liquidity.first_remove_min > 0 ? d.liquidity.first_remove_min : null);

  // The first hour's price as a small line, with the flag where it was raised and a red line where the money left.
  // Heights only: no price is printed. A trade in an emptied pool means nothing, so the line stops at the removal.
  function hour(d) {
    const rows = (d.candles ?? []).find((c) => c.series === 'm1')?.rows ?? [];
    const t0 = Date.parse(d.created_at) / 1000, pm = pullMinute(d), cut = pm !== null && pm <= 60 ? pm : null;
    const pts = rows.map((r) => [(r[0] - t0) / 60, Number(r[2])]).filter((p) => Number.isFinite(p[0]) && p[0] >= -1 && p[0] <= 61 && p[1] > 0 && (cut === null || p[0] < cut)).sort((a, b) => a[0] - b[0]);
    if (pts.length < 3) return '';
    const W = 320, H = 96, top = 18, bot = 18, max = Math.max(...pts.map((p) => p[1]));
    const x = (m) => 2 + (Math.min(60, Math.max(0, m)) / 60) * (W - 4), y = (v) => H - bot - (v / max) * (H - top - bot);
    const line = pts.map((p) => `${x(p[0]).toFixed(1)},${y(p[1]).toFixed(1)}`).join(' ');
    const end = cut !== null ? `<line class="end" x1="${x(cut).toFixed(1)}" x2="${x(cut).toFixed(1)}" y1="6" y2="${H - bot}"></line>` : '';
    const fm = !d.late && typeof d.flagged_min === 'number' && d.flagged_min <= 60 ? d.flagged_min : null;
    let flag = '';
    if (fm !== null) {
      const before = pts.filter((p) => p[0] <= fm), at = before.length ? before[before.length - 1] : pts[0];
      const fx = x(fm), right = fx > W - 110;
      flag = `<line class="flagline" x1="${fx.toFixed(1)}" x2="${fx.toFixed(1)}" y1="14" y2="${(y(at[1]) - 6).toFixed(1)}"></line><circle class="flagdot" cx="${fx.toFixed(1)}" cy="${y(at[1]).toFixed(1)}" r="4.5"></circle><text x="${(right ? fx + 4 : Math.max(2, fx - 4)).toFixed(1)}" y="10" text-anchor="${right ? 'end' : 'start'}">flagged, minute ${Math.max(1, Math.round(fm))}</text>`;
    }
    const say = `Price over the first hour${fm !== null ? `, flagged at minute ${Math.max(1, Math.round(fm))}` : ''}${cut !== null ? `, money taken out at minute ${Math.round(cut)}` : ''}`;
    return `<div class="fhour"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${say}"><polygon class="area" points="${x(pts[0][0]).toFixed(1)},${H - bot} ${line} ${x(pts[pts.length - 1][0]).toFixed(1)},${H - bot}"></polygon><polyline class="ln" points="${line}"></polyline>${end}${flag}<text x="2" y="${H - 4}">pool opens</text><text x="${W - 2}" y="${H - 4}" text-anchor="end">60 min</text></svg></div>`;
  }

  // What happened, as one line: the latest graded reading.
  const AT = { h1: 'an hour', h6: 'six hours', h24: 'a day', d3: 'three days', d7: 'a week' };
  function stamp(d) {
    const o = (d.outcomes ?? []).filter((x) => x.class !== 'missed').slice(-1)[0] ?? null;
    if (!o) return d.late ? '' : '<p class="fstamp"><i></i>Too new to tell</p>';
    const span = AT[o.horizon] ?? null, within = span ? ` within ${span}` : '', after = span ? ` after ${span}` : '', pm = pullMinute(d), left = o.money_ratio;
    if (o.class === 'emptied' || o.class === 'pulled') {
      if (o.cause === 'pulled' || o.class === 'pulled') return `<p class="fstamp dead"><i></i>Money taken out${pm !== null ? ` at minute ${Math.max(1, Math.round(pm))}` : within}</p>`;
      // Sold down is said only when the record says so. Otherwise the pool was emptied, and how is not known.
      if (o.cause === 'sold-out') return `<p class="fstamp dead"><i></i>${left !== null && left !== undefined && left >= 0.005 ? `Sold down to ${whole(left)} of its money` : 'Sold down to nothing'}${within}</p>`;
      return `<p class="fstamp dead"><i></i>The pool was emptied${within}</p>`;
    }
    if (o.class === 'dumped') return `<p class="fstamp dead"><i></i>Price down 80% or more${within}</p>`;
    if (o.class === 'standing') return `<p class="fstamp alive"><i></i>Still trading${after}</p>`;
    if (o.class === 'quiet') return `<p class="fstamp"><i></i>Trading had stopped${after}</p>`;
    return `<p class="fstamp"><i></i>Couldn't be graded${after}</p>`;
  }

  // The whole card, for a list of launches. `href` opens the launch's own page.
  function card(d, { href = null, tag = 'h3' } = {}) {
    const l = lookOf(d);
    const meta = `${esc(VENUES[d.dex] ?? d.dex ?? 'unknown venue')}, opened ${when(d.created_at)}${l && l.money !== null && l.money !== undefined ? ` with ${usd(l.money)} in the pool` : ''}`;
    return `<article class="file"><${tag} class="tab">${esc(d.name)}</${tag}><p class="fmeta">${meta}</p>${answers(d)}${hour(d)}${stamp(d)}${href ? `<p class="fopen"><a href="${esc(href)}">Open its file</a></p>` : ''}</article>`;
  }

  root.LR_CARD = { answers, hour, stamp, card };
})(typeof globalThis !== 'undefined' ? globalThis : this);
