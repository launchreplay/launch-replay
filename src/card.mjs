// The report card: each check, and each standard figure other tools print, against what happened to the launches.
// Pure functions over rows from the store. Nothing here calls the network, and nothing is estimated:
// every number is a count of launches we looked at, or a share of such a count with its uncertainty.
// Whatever is left out of a share is counted and shown beside it.

const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const parse = (v) => { if (v && typeof v === 'object') return v; try { return JSON.parse(v); } catch { return null; } };

// A share with a 95% interval (Wilson). With few launches the interval is wide, and that is the point.
export function wilson(k, n, z = 1.96) {
  if (!n) return null;
  const p = k / n, d = 1 + (z * z) / n;
  const centre = (p + (z * z) / (2 * n)) / d;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return { k, n, rate: p, lo: Math.max(0, centre - half), hi: Math.min(1, centre + half) };
}

const quantile = (sorted, q) => {
  if (!sorted.length) return null;
  const i = (sorted.length - 1) * q, lo = Math.floor(i), hi = Math.ceil(i);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo);
};

// One group of launches: how many, how many have an outcome, how they ended, and how many are not in the shares and why.
//   waiting  the reading is not due yet, or has not been made yet
//   missed   the reading was due while we were not reading, so there is none
//   unknown  a reading was made and a figure it needs did not come back
// A launch CoinGecko no longer lists is counted as not standing. The count is shown so it can be taken out again.
function tally(rows) {
  const classes = {};
  let waiting = 0, unknown = 0, missed = 0;
  for (const r of rows) {
    if (!r.class) { waiting++; continue; }
    if (r.class === 'unknown') { unknown++; continue; }
    if (r.class === 'missed') { missed++; continue; }
    classes[r.class] = (classes[r.class] ?? 0) + 1;
  }
  const graded = Object.values(classes).reduce((s, n) => s + n, 0);
  const gone = (classes.emptied ?? 0) + (classes.pulled ?? 0);
  return {
    n: rows.length, graded, waiting, missed, unknown, classes,
    standing: wilson(classes.standing ?? 0, graded), // still there, still priced, still trading
    money_gone: wilson(gone, graded), // emptied, or half or more of the liquidity taken out
    dumped: wilson(classes.dumped ?? 0, graded),
    delisted: classes.delisted ?? 0,
  };
}

const groupBy = (rows, key) => {
  const out = {};
  for (const r of rows) { const k = key(r); if (k === null || k === undefined) continue; (out[k] ??= []).push(r); }
  return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, tally(v)]));
};

const FIRST_MINUTE_CHECKS = ['early_buyers', 'creator_bought', 'copy_paste_buyers'];

const bucket = (v, edges, labels) => { if (v === null) return 'not given'; for (let i = 0; i < edges.length; i++) if (v < edges[i]) return labels[i]; return labels[labels.length - 1]; };

export function buildCard(rowIter, { horizon, screener, cfg, at = null, coverage = null }) {
  const rows = [], lateLooks = [];
  for (const raw of rowIter) {
    const facts = parse(raw.facts) ?? {}, checks = parse(raw.checks) ?? {}, detail = parse(raw.detail) ?? {};
    const row = { pool: raw.pool, status: raw.status, reason: raw.reason, checks, class: raw.class ?? null, cause: raw.cause ?? null,
      born: facts.born?.route ?? 'unread', age_sec: num(facts.age_sec), gt_score: num(facts.baseline?.gt_score), top10: num(facts.baseline?.top10_pct),
      money: num(facts.real_money_usd), detail,
      // Did the first look have the whole first minute? Only the 30-minute look can say, by reading it again.
      first_minute: !raw.fm_reread || num(raw.fm_missing) === null || num(raw.fm_dropped) === null ? 'not checked'
        : num(raw.fm_missing) > 0 || num(raw.fm_dropped) > 0 ? 'partial at the first look' : 'whole at the first look',
      copies: num(facts.copy?.recent), out: num(facts.flow?.early_buyers_out), round_trip: num(facts.flow?.round_trip_share),
      top_buyer: num(facts.flow?.top_buyer_share), seen_before: num(facts.fingerprint?.repeat?.bought_by_seen_before) };
    // A first look made long after the pool was created says nothing about what could be known at the launch.
    // Those launches are graded on their own, below, so nothing is hidden. A look with no age is treated the same way.
    if (row.age_sec === null || row.age_sec > cfg.outcomes.maxFirstLookAgeSec) lateLooks.push(row); else rows.push(row);
  }

  const checkIds = [...new Set(rows.flatMap((r) => Object.keys(r.checks)))];
  const pulled = rows.filter((r) => r.cause === 'pulled');
  const timed = pulled.filter((r) => num(r.detail.pulls?.first_remove_min) !== null);
  const mins = timed.map((r) => r.detail.pulls.first_remove_min).sort((a, b) => a - b);
  const makerKnown = pulled.filter((r) => typeof r.detail.pulls?.by_maker === 'boolean');

  return {
    horizon, screener, outcome_rules: cfg.outcomes.version, generated_at: at,
    note: 'Counts of launches we first looked at within ten minutes of the pool being created. Shares carry a 95% interval. Nothing is estimated.',
    all: tally(rows),
    by_result: groupBy(rows, (r) => r.status),
    by_first_reason: groupBy(rows.filter((r) => r.status === 'flagged'), (r) => r.reason),
    by_born: groupBy(rows, (r) => r.born),
    checks: Object.fromEntries(checkIds.map((id) => [id, groupBy(rows, (r) => r.checks[id]?.state ?? null)])),
    // CoinGecko's list of a pool's first minute is often still filling up at our first look. These three checks read
    // that list, so they are also graded on the first looks that turned out to have had the whole minute.
    first_minute_at_first_look: groupBy(rows, (r) => r.first_minute),
    checks_on_a_whole_first_minute: Object.fromEntries(FIRST_MINUTE_CHECKS.filter((id) => checkIds.includes(id))
      .map((id) => [id, groupBy(rows.filter((r) => r.first_minute === 'whole at the first look'), (r) => r.checks[id]?.state ?? null)])),
    // Figures other tools print. They are graded the same way, so the card can show whether they separate anything.
    standard: {
      coingecko_gt_score: groupBy(rows, (r) => bucket(r.gt_score, [30, 60], ['under 30', '30 to 60', '60 and over'])),
      top10_holder_share: groupBy(rows, (r) => bucket(r.top10, [30, 60], ['under 30%', '30% to 60%', '60% and over'])),
      money_in_pool: groupBy(rows, (r) => bucket(r.money, [10_000, 25_000, 50_000], ['under $10k', '$10k to $25k', '$25k to $50k', '$50k and over'])),
    },
    // Facts we record but do not yet judge. Graded the same way, so the record can show which of them separate anything.
    signals: {
      same_name_in_the_day_before: groupBy(rows, (r) => bucket(r.copies, [1, 3, 10], ['none', '1 or 2', '3 to 9', '10 or more'])),
      early_buyers_holding_nothing_at_first_look: groupBy(rows, (r) => bucket(r.out, [0.25, 0.5], ['under a quarter', 'a quarter to half', 'half or more'])),
      buyers_who_sold_straight_back: groupBy(rows, (r) => bucket(r.round_trip, [0.1, 0.3], ['under 10%', '10% to 30%', '30% or more'])),
      biggest_buyer_share_of_first_minute: groupBy(rows, (r) => bucket(r.top_buyer, [0.25, 0.5], ['under a quarter', 'a quarter to half', 'half or more'])),
      first_minute_buying_by_wallets_seen_before: groupBy(rows, (r) => bucket(r.seen_before, [0.25, 0.75], ['under a quarter', 'a quarter to three quarters', 'three quarters or more'])),
    },
    pulls: {
      n: pulled.length, // launches whose liquidity was taken out
      timed: timed.length, // of those, the ones where we have the minute of the first removal
      minutes_to_first_pull: mins.length ? { p25: quantile(mins, 0.25), median: quantile(mins, 0.5), p75: quantile(mins, 0.75) } : null,
      by_the_pool_maker: wilson(makerKnown.filter((r) => r.detail.pulls.by_maker === true).length, makerKnown.length),
    },
    // Not in any share above, and shown so that nothing drops out unseen.
    left_out: {
      late_first_looks: tally(lateLooks), // first look more than ten minutes after the pool was created
      coverage, // pools kept out and why, and admitted pools that never got a first look
    },
  };
}

// The card as plain text, for the terminal.
export function cardText(card) {
  const pct = (w) => (w ? `${(w.rate * 100).toFixed(0)}% (${(w.lo * 100).toFixed(0)}-${(w.hi * 100).toFixed(0)}%)` : 'n/a');
  const line = (label, t) => `  ${label.padEnd(26)} ${String(t.n).padStart(5)} looked at, ${String(t.graded).padStart(5)} with an outcome | still standing ${pct(t.standing).padEnd(14)} | money gone ${pct(t.money_gone).padEnd(14)} | dumped ${pct(t.dumped).padEnd(14)}${t.graded < 30 ? ' | too few to say' : ''}`;
  const rest = (t) => `waiting for this reading ${t.waiting}, reading missed ${t.missed}, could not tell ${t.unknown}, no longer listed ${t.delisted} (counted as not standing, and not as money gone)`;
  const block = (title, groups) => [`\n${title}`, ...Object.entries(groups).sort((a, b) => b[1].n - a[1].n).map(([k, t]) => line(k, t))];
  const out = [
    `Report card: screener ${card.screener}, outcomes ${card.outcome_rules}, reading ${card.horizon}${card.generated_at ? `, made ${card.generated_at}` : ''}`,
    card.note,
    line('all launches', card.all),
    `  endings: ${Object.entries(card.all.classes).map(([k, n]) => `${k} ${n}`).join(', ') || 'none yet'}`,
    `  not in the shares: ${rest(card.all)}`,
    ...block('By our result at the first look', card.by_result),
    ...block('Flagged launches, by the first reason', card.by_first_reason),
    ...block('By how the pool was born', card.by_born),
  ];
  for (const [id, groups] of Object.entries(card.checks)) out.push(...block(`Check: ${id}`, groups));
  out.push(...block('Did the first look have the whole first minute? (known once the 30-minute look reads it again)', card.first_minute_at_first_look));
  for (const [id, groups] of Object.entries(card.checks_on_a_whole_first_minute)) out.push(...block(`Check: ${id}, on first looks that had the whole first minute`, groups));
  for (const [id, groups] of Object.entries(card.standard)) out.push(...block(`Standard figure: ${id}`, groups));
  for (const [id, groups] of Object.entries(card.signals)) out.push(...block(`Recorded, not judged: ${id.replaceAll('_', ' ')}`, groups));
  const m = card.pulls.minutes_to_first_pull;
  out.push(`\nLiquidity taken out: ${card.pulls.n} launches. By the pool's maker in ${pct(card.pulls.by_the_pool_maker)} of those where we know who made the pool.`);
  if (m) out.push(`  First removal after ${m.median.toFixed(1)} minutes at the median (${m.p25.toFixed(1)} to ${m.p75.toFixed(1)} for the middle half), over the ${card.pulls.timed} where we have the minute.`);
  const late = card.left_out.late_first_looks;
  out.push('\nLeft out of everything above');
  out.push(line('first look came too late', late), `  not in the shares: ${rest(late)}`);
  const c = card.left_out.coverage;
  if (c) {
    out.push(`  admitted but never given a first look: ${c.admitted_without_first_look}`);
    out.push(`  pools kept out: ${c.pools.filter((p) => !p.admitted).map((p) => `${p.reason || 'no reason'} ${p.n}`).join(', ') || 'none'}`);
    out.push(`  first looks by version of the checks: ${c.first_looks.map((v) => `${v.v} ${v.n}`).join(', ') || 'none'} (each version is graded on its own)`);
    if (c.passes) out.push(`  our own watching: ${c.passes.n} passes from ${c.passes.first} to ${c.passes.last}, ${c.passes.looked ?? 0} of which read the list of new pools; ${c.passes.capped ?? 0} hit the page limit, ${c.passes.with_errors ?? 0} had an error, longest hole ${c.passes.longest_gap_min === null || c.passes.longest_gap_min === undefined ? 'n/a' : c.passes.longest_gap_min.toFixed(1) + ' minutes'}`);
  }
  return out.join('\n');
}
