// A launch's file, as a card: what the first look found in a sentence, three figures, how launches like it ended,
// the first hour's price, and what happened. One renderer, used by the build for the pages it writes
// and by the browser for a launch's own page, so the two can never say different things.
// It takes a launch file (see site/build.mjs) and returns HTML. No network, no clock, no page.
(function (root) {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const N = (v) => Number(v).toLocaleString('en');
  const usd = (v) => (v === null || v === undefined ? 'not read' : v >= 1e6 ? `$${(v / 1e6).toFixed(1)}m` : v >= 10000 ? `$${Math.round(v / 1000)}k` : v >= 1000 ? `$${(v / 1000).toFixed(1)}k` : `$${Math.round(v)}`);
  const whole = (v) => `${Math.round(v * 100)}%`;
  const share = (v) => (v > 0 && v < 0.005 ? 'under 1%' : v >= 0.995 && v < 1 ? 'over 99%' : whole(v));
  const VENUES = { pumpswap: 'PumpSwap', 'meteora-damm-v2': 'Meteora DAMM v2', meteora: 'Meteora', raydium: 'Raydium', 'raydium-clmm': 'Raydium CLMM', orca: 'Orca' };
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const when = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')} UTC`; };
  // The record of first-minute buyers has to hold this many earlier launches before "seen before" says anything.
  const RECORD_MIN = 50;
  // The letter on a token's badge: the name's first whole character. An emoji is several code units, and half of one is a broken box.
  const initial = (name) => {
    const t = String(name || '?').trim() || '?';
    try { if (typeof Intl !== 'undefined' && Intl.Segmenter) { for (const g of new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(t)) return g.segment.toUpperCase(); } } catch { /* fall through */ }
    return (Array.from(t)[0] ?? '?').toUpperCase();
  };
  const DEAD = ['emptied', 'pulled', 'dumped'];
  const PULLS_READ = ['pumpswap', 'meteora-damm-v2'];
  // The reading a card speaks from: the latest one that was graded. A later reading that says nothing about the pool
  // (CoinGecko dropped it, or it could not be graded) does not undo an earlier one that found the money gone.
  const lastGraded = (d) => {
    const g = (d.outcomes ?? []).filter((x) => x && x.class !== 'missed'), last = g[g.length - 1] ?? null;
    if (last && ['delisted', 'unknown'].includes(last.class)) return [...g].reverse().find((x) => DEAD.includes(x.class)) ?? last;
    return last;
  };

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
      if (m.pools_before === 0 && !(m.pulls_before > 0)) return row('unk', '·', q, `A wallet, ${who}. Its first pool on record.`);
      if (m.pools_before === 0) return row('bad', '!', q, `A wallet, ${who}. Its first pool on record, but it's on record taking money out of ${N(m.pulls_before)} pool${m.pulls_before === 1 ? '' : 's'}.`);
      // Two counts from the record: pools it made before this one, and pools it is on record taking money out of. The
      // second is not a part of the first (it can have taken money out of a pool someone else made), so the marks are
      // only drawn when it fits inside it.
      const pulls = m.pulls_before ?? 0, shown = Math.min(40, m.pools_before);
      const marks = pulls <= m.pools_before ? `<span class="marks" role="img" aria-label="${m.pools_before} earlier pools, money taken out of ${pulls}">${Array.from({ length: shown }, (_, i) => `<i${i < pulls ? ' class="x"' : ''}></i>`).join('')}${m.pools_before > shown ? `<em>+${m.pools_before - shown}</em>` : ''}</span>` : '';
      return row(pulls ? 'bad' : 'unk', pulls ? '!' : '·', q, `A wallet with ${N(m.pools_before)} earlier pool${m.pools_before === 1 ? '' : 's'} on record${pulls ? `. It's on record taking money out of ${N(pulls)} pool${pulls === 1 ? '' : 's'}.` : '.'}${marks}`);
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
  const KIND = { pullable: 'where one wallet could take the money out', launchpad: 'that came off a launchpad sale', other: 'read the same way' };
  function launchesLikeIt(d) {
    const k = d.like;
    if (!k || !k.six_n || k.six_gone === null || k.six_gone === undefined) return '';
    const half = k.stop?.[1], timed = half !== null && half !== undefined && k.hour_n;
    return row('unk', '≈', `Launches ${KIND[d.kind] ?? KIND.other}`, `${whole(k.six_gone)} of the ${N(k.six_n)} graded at six hours had lost their money.${timed ? ` Half of ${N(k.hour_n)} had stopped trading within ${half} minute${half === 1 ? '' : 's'} of the first look.` : ''}<span class="meter" aria-hidden="true"><i style="width:${Math.round(k.six_gone * 100)}%"></i></span>`);
  }

  function answers(d, { like = true } = {}) {
    return `<dl class="fas">${whoCanPull(d)}${whoMadeIt(d)}${whoBoughtFirst(d)}${like ? launchesLikeIt(d) : ''}</dl>`;
  }

  // The minute the money started to leave, for a launch whose money was taken out. A removal on record does not make
  // a pull: liquidity is added and taken out for ordinary reasons, and a pool can lose a little and trade on. So this
  // is null unless a graded reading says the money was taken out. A late read has no grades: there it is the minute
  // of the removals the read itself counted, which it only keeps when they amounted to a pull.
  const wasPulled = (d) => (d.outcomes ?? []).some((o) => o && (o.cause === 'pulled' || o.class === 'pulled'));
  // What the watch saw between the looks: the minute by which half or more of the liquidity and the money had gone.
  const watchGone = (d) => (!d.late && d.watch && typeof d.watch.gone_min === 'number' ? Math.max(1, Math.round(d.watch.gone_min)) : null);
  // The watch looks for half or more gone. "Taken out" on its own is only said when a tenth or less of the money is left.
  const watchAll = (d) => (typeof d.watch?.money === 'number' ? d.watch.money : d.watch?.lp ?? 0) <= 0.1;
  const watchWords = (d) => (watchAll(d) ? 'Money taken out' : 'Half or more of the money taken out');
  const pullMinute = (d) => {
    if (d.late) { const m = d.liquidity?.first_remove_min; return typeof m === 'number' && m > 0 ? m : null; }
    // Not graded as taken out, but the watch saw it go: the money left after the pass before the one that found it
    // gone, so the price is trusted up to that earlier pass.
    if (!wasPulled(d)) { const w = d.watch; return w && typeof w.gone_min === 'number' ? (typeof w.prev_min === 'number' && w.prev_min > 0 ? w.prev_min : w.gone_min) : null; }
    return (d.outcomes ?? []).map((o) => o?.pulls?.first_remove_min).find((m) => typeof m === 'number' && m > 0) ?? null;
  };

  // The first hour's price as a small line, with the flag where it was raised and a red line where the money left.
  // Heights only: no price is printed. A trade in an emptied pool means nothing, so the line stops at the removal.
  function hour(d) {
    const rows = (d.candles ?? []).find((c) => c.series === 'm1')?.rows ?? [];
    const t0 = Date.parse(d.created_at) / 1000, pm = pullMinute(d), cut = pm !== null && pm <= 60 ? pm : null;
    const pts = rows.map((r) => [(r[0] - t0) / 60, Number(r[2])]).filter((p) => Number.isFinite(p[0]) && p[0] >= -1 && p[0] <= 61 && p[1] > 0 && (cut === null || p[0] + 1 <= cut)).sort((a, b) => a[0] - b[0]);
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
    const o = lastGraded(d);
    if (!o && watchGone(d) !== null) return `<p class="fstamp dead"><i></i>${watchWords(d)} by minute ${watchGone(d)}</p>`;
    if (!o) return d.late ? '' : '<p class="fstamp"><i></i>Too new to tell</p>';
    const span = AT[o.horizon] ?? null, within = span ? ` within ${span}` : '', after = span ? ` after ${span}` : '', pm = pullMinute(d), left = o.money_ratio;
    if (o.class === 'emptied' || o.class === 'pulled') {
      if (o.class === 'pulled') return `<p class="fstamp dead"><i></i>Half or more of the money taken out${within}</p>`;
      if (o.cause === 'pulled') return `<p class="fstamp dead"><i></i>Money taken out${pm !== null ? ` at minute ${Math.max(1, Math.round(pm))}` : within}</p>`;
      // Sold down is said only when the record says so. Otherwise the pool was emptied, and how is not known.
      if (o.cause === 'sold-out') return `<p class="fstamp dead"><i></i>${left !== null && left !== undefined && left >= 0.005 ? `Sold down to ${whole(left)} of its money` : 'Sold down to nothing'}${within}</p>`;
      return `<p class="fstamp dead"><i></i>The pool was emptied${within}</p>`;
    }
    if (o.class === 'dumped') return `<p class="fstamp dead"><i></i>Price down 80% or more${within}</p>`;
    if (o.class === 'standing') return `<p class="fstamp alive"><i></i>Still trading${after}</p>`;
    if (o.class === 'quiet') return `<p class="fstamp"><i></i>Gone quiet${after}</p>`;
    if (o.class === 'delisted') return `<p class="fstamp"><i></i>Dropped from CoinGecko${after}</p>`;
    return `<p class="fstamp"><i></i>Couldn't be graded${after}</p>`;
  }

  // ---------- the card for a list of launches: a picture with the launch's first hour drawn on it, and the figures a trader
  // looks for, each one a tile.

  // Where the card stands: what happened if it has been graded, otherwise what the looks said. When it has been
  // graded, what the looks said is kept beside it, so a flag is never hidden by "still trading".
  //   dead: the money is gone or the price fell 80%   alive: still trading, and nothing was flagged
  //   warn: flagged   ok: no red flags   unk: not known
  function standing(d) {
    const l = lookOf(d), status = d.late ? l?.status : d.status;
    const call = status === 'flagged' ? (!d.late && typeof d.flagged_min === 'number' ? `Flagged at minute ${Math.max(1, Math.round(d.flagged_min))}` : 'Flagged')
      : status === 'passed' ? 'No red flags' : 'Couldn\'t check everything';
    const o = lastGraded(d);
    // Not graded yet, but the watch has already seen the money go: that is where the card stands.
    if (!o && watchGone(d) !== null) return { tone: 'dead', text: `${watchWords(d)} by minute ${watchGone(d)}`, call };
    if (!o) return { tone: status === 'flagged' ? 'warn' : status === 'passed' ? 'ok' : 'unk', text: call, call: null };
    const text = stamp(d).replace(/<[^>]+>/g, '');
    const tone = DEAD.includes(o.class) ? 'dead' : status === 'flagged' ? 'warn' : o.class === 'standing' ? 'alive' : 'unk';
    return { tone, text, call };
  }

  // The first hour's prices, cut where the money was taken out: the minute, its opening price and its close.
  // 1x is the first trade. A pool that opens far below its price prints a first minute of thousands of times; then 1x is
  // the price after that minute, so the multiples stay ones a reader can use. A launch's own page uses the same rule.
  // The minute the money was taken out in is left out too: its last trade can come after the removal.
  // A minute with no trade has no candle, and the price stays where the last trade left it. `held` is the minute that
  // last price is known to have held to: the end of the hour, or the moment the candles were read if that came first.
  // It is null when the record does not say when it was read, and when the money was taken out inside the hour.
  function firstHour(d) {
    const series = (d.candles ?? []).find((c) => c.series === 'm1'), rows = series?.rows ?? [];
    const t0 = Date.parse(d.created_at) / 1000, pm = pullMinute(d), cut = pm !== null && pm <= 60 ? pm : null;
    const pts = rows.map((r) => ({ m: (r[0] - t0) / 60, o: Number(r[1]), c: Number(r[2]) })).filter((p) => Number.isFinite(p.m) && p.m >= -1 && p.m <= 61 && p.o > 0 && p.c > 0 && (cut === null || p.m + 1 <= cut)).sort((a, b) => a.m - b.m);
    if (pts.length < 3) return null;
    const late = pts[0].c / pts[0].o > 20, base = late ? pts[0].c : pts[0].o;
    const read = Number.isFinite(series?.to) ? Math.min(60, (series.to - t0) / 60) : null, last = pts[pts.length - 1].m;
    const held = cut === null && read !== null && read > last + 1.5 ? read : null;
    return { pts, cut, base, late, held, from: pts[0].m, peak: Math.max(base, ...pts.map((p) => p.c)) / base };
  }
  const times = (k) => (k < 0.01 ? 'under 0.01x' : `${k.toFixed(k >= 10 ? 0 : k >= 1 ? 1 : 2)}x`);

  // A number from a launch's address, the same every time. It only picks which of four pictures a card gets, so a
  // launch always looks like itself. It says nothing about the launch.
  const seedOf = (s) => { let h = 2166136261; for (const ch of String(s ?? '')) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619); } return h >>> 0; };

  // The top of the card: a picture, with the launch's first hour drawn across it when that is on record.
  // The line is real: this pool's price, minute by minute, stopping where the money was taken out. The picture behind
  // it is decoration: generated art, four pictures for each place a launch can stand. Where the launch stands picks
  // the four and its address picks the one. The glows under the picture show only if the picture does not load.
  const ART = 4;
  function banner(d, st, tag, why, eager = false) {
    const h = seedOf(d.pool ?? d.mint ?? d.name), at = (shift, span, from = 0) => from + ((h >>> shift) % span);
    const vars = `--x1:${at(0, 70, 10)}%;--y1:${at(6, 80, 0)}%;--x2:${at(12, 70, 20)}%;--y2:${at(18, 70, 30)}%;--ang:${at(24, 120, 20)}deg;--gap:${at(9, 10, 9)}px;--flip:${(h >>> 5) & 1 ? -1 : 1};--dur:${at(15, 13, 24)}s;--ph:-${at(21, 24)}s`; // --flip mirrors the picture for half the launches, so four pictures look like eight
    const fh = firstHour(d);
    let line = '';
    if (fh) {
      const W = 320, H = 120, top = 58, max = Math.max(...fh.pts.map((p) => p.c));
      const x = (m) => (Math.min(60, Math.max(0, m)) / 60) * W, y = (v) => H - 6 - (v / max) * (H - top - 6);
      const pts = fh.pts.map((p) => `${x(p.m).toFixed(1)},${y(p.c).toFixed(1)}`).join(' '), last = fh.pts[fh.pts.length - 1];
      // minutes with no trade after the last one: the price held, drawn as a broken line so it is not read as trading
      const hold = fh.held !== null ? `<line class="fb-hold" x1="${x(last.m).toFixed(1)}" x2="${x(fh.held).toFixed(1)}" y1="${y(last.c).toFixed(1)}" y2="${y(last.c).toFixed(1)}" vector-effect="non-scaling-stroke"></line>` : '';
      const end = fh.cut !== null ? `<line class="fb-cut" x1="${x(fh.cut).toFixed(1)}" x2="${x(fh.cut).toFixed(1)}" y1="${top - 8}" y2="${H}" vector-effect="non-scaling-stroke"></line>` : '';
      line = `<svg class="fb-line" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true"><polyline class="fb-ln" points="${pts}" vector-effect="non-scaling-stroke"></polyline>${hold}${end}</svg>`;
    }
    const img = typeof d.image === 'string' && /^(https:\/\/(assets\.geckoterminal\.com|coin-images\.coingecko\.com)\/[\w\-./~]+|assets\/tok\/[\w.]+)$/.test(d.image) ? `<img class="ti" src="${esc(d.image)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer">` : '';
    const art = `<img class="fb-art" src="assets/img/art-${st.tone}-${1 + ((h >>> 3) % ART)}.webp" alt=""${eager ? '' : ' loading="lazy"'} decoding="async">`;
    return `<div class="fbanner" style="${vars}">${art}${line}
      <div class="fb-top"><span class="av" aria-hidden="true">${esc(initial(d.name))}${img}</span><div class="fb-who">${why ? `<p class="fwhy">${esc(why)}</p>` : ''}<${tag} class="fname"><bdi>${esc(d.name)}</bdi></${tag}><p class="fwhen">${esc(VENUES[d.dex] ?? d.dex ?? 'unknown venue')}, ${when(d.created_at)}</p></div></div>
      <div class="fb-bot"><p class="fchip"><i></i>${esc(st.text)}</p>${st.call ? `<p class="fcall">${esc(st.call)}</p>` : ''}</div></div>`;
  }

  const tile = (cls, label, value, sub = '') => `<div class="ft${cls ? ` ${cls}` : ''}"><dt>${label}</dt><dd>${value}${sub ? `<small>${sub}</small>` : ''}</dd></div>`;

  // What the first look found and what became of the launch, in a sentence or two of plain words. Every clause is a
  // reading from the launch's file, and a clause whose reading is missing is left out. Nothing here is a judgement.
  // A late read speaks of now; a launch read at the time speaks of then.
  function story(d) {
    const l = lookOf(d), c = l?.checks?.liquidity_pullable ?? null, note = String(c?.note ?? ''), late = !!d.late;
    const o = late ? null : lastGraded(d), pm = pullMinute(d), dead = !!o && DEAD.includes(o.class);
    const can = late ? 'can' : 'could', span = o ? AT[o.horizon] ?? null : null, within = span ? ` within ${span}` : '';
    // what became of it, as the tail of a sentence
    const ended = !dead ? (!o && watchGone(d) !== null ? `${watchAll(d) ? 'it was taken out' : 'half or more of it was taken out'} by minute ${watchGone(d)}` : '') : o.class === 'pulled' ? `half or more of it was taken out${within}`
      : o.class === 'dumped' ? `the price fell 80% or more${within}`
      : o.cause === 'pulled' ? `it was taken out${pm !== null ? ` at minute ${Math.max(1, Math.round(pm))}` : within}`
      : o.cause === 'sold-out' ? `it was sold down to ${o.money_ratio !== null && o.money_ratio !== undefined && o.money_ratio >= 0.005 ? `${whole(o.money_ratio)} of its money` : 'nothing'}${within}` : `the pool was emptied${within}`;
    const out = [];
    if (!c || c.state === 'unread' || c.state === 'na') out.push(`Who ${can} take the money out couldn't be read${ended ? `, and ${ended}` : ''}.`);
    else if (c.state === 'fail' && c.reason === 'liquidity-pulled') out.push(late ? 'Money has been taken out of this pool.' : `Money had already been taken out by the first look${ended && o.cause !== 'pulled' && o.class !== 'pulled' ? `, and ${ended}` : ''}.`);
    else if (c.state === 'fail') {
      const much = c.value === null || c.value === undefined ? 'most of the money' : c.value >= 0.995 ? 'all the money' : `${whole(c.value)} of the money`;
      out.push(`One wallet ${can} take ${much} out${ended ? `, and ${ended}` : late ? ' of the pool' : ''}.`);
    } else {
      const why = /locked for good/.test(note) ? 'More than half of the money was locked in for good' : `No single wallet ${can} take the money out`;
      out.push(`${why}${ended ? `, but ${ended}` : ''}.`);
    }
    // one more thing, the most telling the file holds: the maker's record, then the first buyers
    const m = d.maker && typeof d.maker.w === 'string' ? d.maker : null, pools = m?.pools_before ?? null, pulls = m?.pulls_before ?? 0;
    const eb = l?.checks?.early_buyers?.state, b = d.buyers ?? null;
    const regulars = b && b.checked >= 4 && b.pools_in_record >= RECORD_MIN && b.seen_5 !== null && b.seen_5 !== undefined && b.seen_5 / b.checked >= 0.5;
    const pl = (k, w) => `${N(k)} ${w}${k === 1 ? '' : 's'}`;
    if (m && pulls > 0) out.push(pools >= pulls ? `The wallet that made it had ${pl(pools, 'earlier pool')} on record, and is on record taking money out of ${N(pulls)}.` : `The wallet that made it is on record taking money out of ${pl(pulls, 'earlier pool')}.`);
    else if (eb === 'fail' && l.held !== null && l.held !== undefined) out.push(`First-minute buyers ${late ? 'hold' : 'held'} ${share(l.held)} of all the tokens.`);
    else if (regulars) out.push(`${N(b.seen_5)} of its ${N(b.checked)} ${l && b.checked < l.early_buyers ? 'biggest ' : ''}first buyers had been first into five or more earlier launches.`);
    // "Isn't on record taking money out" is only said where the record could have seen it: who takes money out is
    // read on these venues and no others.
    else if (m && pools > 0) out.push(`The wallet that made it had ${pl(pools, 'earlier pool')} on record${m.pulls_before === 0 && PULLS_READ.includes(d.dex) ? ', and isn\'t on record taking money out of any pool' : ''}.`);
    else if (m && pools === 0) out.push('It\'s the first pool on record from the wallet that made it.');
    else if (!m && d.born?.route === 'curve') out.push('It came off a launchpad sale.');
    // nothing on the maker: say who bought, when that was read
    else if (l && l.early_buyers > 0) out.push(`${pl(l.early_buyers, 'wallet')} bought in the first minute${l.held !== null && l.held !== undefined && eb === 'pass' ? ` and ${late ? 'hold' : 'held'} ${share(l.held)} of all the tokens` : ''}.`);
    return `<p class="fsay">${out.join(' ')}</p>`;
  }

  // Three figures from the first look: how much one wallet can take out, the money, and the first hour's move.
  // A figure that failed its check is drawn in red. One that passed is drawn in green only while the launch has not
  // lost its money: a green "None" beside an emptied pool reads as a clean bill, and it is not one.
  function tiles(d) {
    const l = lookOf(d), out = [], o = d.late ? null : lastGraded(d), ok = o && DEAD.includes(o.class) ? '' : 'ok';
    // How much one wallet can take out. "None" is only said where the check says so: no wallet holds any of it.
    const c = l?.checks?.liquidity_pullable ?? null, note = String(c?.note ?? '');
    if (!c || c.state === 'unread' || c.state === 'na') out.push(tile('unk', 'One wallet can take out', '?', 'couldn\'t be read'));
    else if (c.state === 'fail' && c.reason === 'liquidity-pulled') out.push(tile('bad', 'Taken out by this look', c.value > 0 ? usd(c.value) : 'Some', 'of the pool\'s money'));
    else if (c.state === 'fail') out.push(tile('bad', 'One wallet can take out', c.value !== null && c.value !== undefined ? whole(c.value) : 'Most', 'of the money'));
    else if (/A program made the pool/.test(note)) out.push(tile(ok, 'One wallet can take out', 'None', d.born?.route === 'curve' ? 'a launchpad made the pool' : 'a program made the pool'));
    else if (/No liquidity tokens exist/.test(note)) out.push(tile(ok, 'One wallet can take out', 'None', 'no liquidity tokens exist'));
    else out.push(tile(ok, 'One wallet can take out', 'Under half', /locked for good/.test(note) ? 'the rest is locked for good' : 'of the money'));
    out.push(l && l.money !== null && l.money !== undefined ? tile('', 'In the pool', usd(l.money), d.late ? 'at this read' : 'at the first look') : tile('unk', 'In the pool', '?', 'not read'));

    const fh = firstHour(d);
    if (fh) {
      const where = [fh.late ? '1x is the price after minute 1' : fh.from > 1.5 ? `from minute ${Math.round(fh.from)}, the first on record` : '', fh.cut !== null ? `before minute ${Math.round(fh.cut)}` : ''].filter(Boolean).join(', ');
      out.push(tile('', 'First-hour peak', times(fh.peak), where));
    } else out.push(tile('unk', 'First-hour peak', '–', 'no price on record'));

    return `<dl class="ftiles">${out.join('')}</dl>`;
  }

  // How the launches that got the same first reading ended, in one line under the figures. The share is of the ones
  // old enough to have been graded at six hours, and the line says so.
  function likeLine(d) {
    const k = d.like;
    if (!k || !k.six_n || k.six_gone === null || k.six_gone === undefined) return '';
    return `<p class="flike">Of the ${N(k.six_n)} graded launches ${KIND[d.kind] ?? KIND.other}, <b>${whole(k.six_gone)}</b> had lost their money by six hours.</p>`;
  }

  // The whole card. With `href` the card opens the launch's own page: one link, named for the launch, that covers
  // the card, so the sentence and the figures stay text a screen reader reads. `why` says why this launch is shown.
  // eager: for a card at the top of a page, whose picture should not wait to be scrolled to.
  function card(d, { href = null, tag = 'h3', why = null, eager = false } = {}) {
    const st = standing(d), inner = `${banner(d, st, tag, why, eager)}${story(d)}${tiles(d)}${likeLine(d)}`;
    const go = href ? `<p class="fgo"><a href="${esc(href)}">Open this launch<span class="vh">: ${esc(d.name ?? 'unnamed')}</span></a></p>` : '';
    return `<article class="file tone-${st.tone}${href ? ' linked' : ''}">${inner}${go}</article>`;
  }

  root.LR_CARD = { answers, hour, stamp, card, tiles, story, firstHour, pullMinute, times, initial };
})(typeof globalThis !== 'undefined' ? globalThis : this);
