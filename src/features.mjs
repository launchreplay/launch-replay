// Turns a stored snapshot packet into plain facts. Pure functions: no network, no clock.
// A fact that could not be read is null. Nothing is ever filled in with a default.

const num = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

// Which way a trade went, read from the token addresses on the row.
export function tradeSide(row, mint) {
  if (row.to === mint) return { side: 'buy', base: num(row.ta), quote: num(row.fa) };
  if (row.from === mint) return { side: 'sell', base: num(row.fa), quote: num(row.ta) };
  return null;
}

// Everyone who bought in the first minute, biggest buyer first.
export function firstMinuteBuyers(rows, mint) {
  const bought = new Map();
  for (const r of Array.isArray(rows) ? rows : []) {
    const s = r ? tradeSide(r, mint) : null;
    if (s?.side === 'buy' && s.base > 0) bought.set(r.w, (bought.get(r.w) ?? 0) + s.base);
  }
  return [...bought.entries()].sort((a, b) => b[1] - a[1]).map(([w, amount]) => ({ w, bought: amount }));
}

function authorityFromInfo(v) {
  if (v === 'no') return false;
  if (v === 'yes') return true;
  return null;
}

export function deriveFacts(packet, cfg) {
  const { pool } = packet;
  const pd = packet.pool_data ?? null;
  const ti = packet.token_info ?? null;
  const ma = packet.mint_account?.ok ? packet.mint_account : null;
  const first = packet.trades?.first ?? null;
  const bal = packet.cohort_balances?.ok ? packet.cohort_balances : null;

  // Real money: what sits on the quote side, priced in dollars. CoinGecko's reserve figure is not used.
  const quoteSymbol = cfg.knownQuotes[pool.quote_mint] ?? null;
  let realMoneyUsd = null;
  if (pd) {
    const b = num(pd.quote_token_balance), px = num(pd.quote_token_price_usd);
    realMoneyUsd = b !== null && px !== null ? b * px : num(pd.quote_token_liquidity_usd);
  }

  // Supply: the chain's own figure first, CoinGecko's FDV over price as a fallback.
  let supply = ma && ma.supply > 0 ? ma.supply : null;
  let supplySource = supply ? 'solana-rpc' : null;
  if (!supply && pd) {
    const fdv = num(pd.fdv_usd), px = num(pd.base_token_price_usd);
    if (fdv > 0 && px > 0) { supply = fdv / px; supplySource = 'fdv-over-price'; }
  }

  // Early buyers: every wallet that bought in the pool's first minute.
  // An answer with no usable rows is treated as unread: we cannot tell an empty first minute from a late index.
  const firstRows = Array.isArray(first?.rows) ? first.rows : [];
  const usableRows = firstRows.filter((r) => r && tradeSide(r, pool.mint)?.base > 0).length;
  const firstAnswered = !!first && !first.error;
  const firstRead = firstAnswered && usableRows > 0;
  const firstComplete = firstRead && !first.truncated;
  const buyers = firstRead ? firstMinuteBuyers(firstRows, pool.mint) : [];
  const boughtBy = new Map(buyers.map((b) => [b.w, b.bought]));
  const firstBase = buyers.reduce((s, b) => s + b.bought, 0);

  // What those wallets hold right now, read from their token accounts on Solana.
  // Trade arithmetic is not used for this: tokens get moved between wallets and sold from elsewhere.
  let heldOnchain = null, checked = 0, stillHolding = 0, checkedBought = 0;
  const balanceOf = new Map();
  if (bal && supply) {
    let held = 0;
    for (const w of Array.isArray(bal.wallets) ? bal.wallets : []) {
      if (!w || !boughtBy.has(w.w) || typeof w.balance !== 'number' || !Number.isFinite(w.balance)) continue;
      checked++;
      checkedBought += boughtBy.get(w.w);
      balanceOf.set(w.w, w.balance);
      if (w.balance > 0) stillHolding++;
      held += w.balance;
    }
    heldOnchain = held / supply;
  }

  // Copy-paste buyers: several wallets buying exactly the same amount.
  const lots = new Map();
  for (const r of firstRead ? firstRows : []) {
    const s = r ? tradeSide(r, pool.mint) : null;
    if (s?.side !== 'buy' || !(s.quote > 0) || !(s.base > 0)) continue;
    const k = s.quote.toPrecision(3);
    const l = lots.get(k) ?? { wallets: new Set(), base: 0 };
    l.wallets.add(r.w); l.base += s.base;
    lots.set(k, l);
  }
  let bestLot = null;
  for (const [size, l] of lots) {
    if (!bestLot || l.wallets.size > bestLot.wallets || (l.wallets.size === bestLot.wallets && l.base > bestLot.base)) {
      bestLot = { size: Number(size), wallets: l.wallets.size, base: l.base };
    }
  }

  const creator = ti?.developer_address ?? null;
  let creatorBought = null;
  if (creator && firstRead) creatorBought = boughtBy.has(creator) ? true : (firstComplete ? false : null);

  const mintLive = ma ? ma.mint_authority !== null : authorityFromInfo(ti?.mint_authority);
  const freezeLive = ma ? ma.freeze_authority !== null : authorityFromInfo(ti?.freeze_authority);

  const createdMs = Date.parse(pool.created_at);
  const atMs = Date.parse(packet.at);

  return {
    stage: packet.stage,
    age_sec: Number.isFinite(createdMs) && Number.isFinite(atMs) ? Math.round((atMs - createdMs) / 1000) : null,
    quote: quoteSymbol,
    real_money_usd: realMoneyUsd,
    reserve_usd_coingecko: num(pd?.reserve_in_usd),
    supply, supply_source: supplySource,
    first_minute_read: firstRead,
    first_minute_empty: firstAnswered && usableRows === 0,
    first_minute_complete: firstComplete,
    first_minute_trades: firstRead ? usableRows : null,
    early_buyers: firstRead ? buyers.length : null,
    first_minute_bought_share: firstRead && supply ? firstBase / supply : null, // gross: the same tokens can be bought twice
    early_buyers_checked: bal ? checked : null,
    early_buyers_still_holding: bal ? stillHolding : null,
    checked_bought_share: bal && firstBase > 0 ? checkedBought / firstBase : null,
    held_onchain: heldOnchain,
    lot: bestLot ? { size: bestLot.size, wallets: bestLot.wallets, volume_share: firstBase > 0 ? bestLot.base / firstBase : null } : null,
    creator,
    creator_bought: creatorBought,
    creator_holding_pct: num(ti?.developer_holding_percentage),
    mint_live: mintLive,
    freeze_live: freezeLive,
    authority_source: ma ? 'solana-rpc' : (ti ? 'coingecko-token-info' : null),
    hostile_extensions: ma ? ma.hostile_extensions : null,
    // Not checks of ours. Kept so the report card can grade the checks other tools print.
    baseline: {
      top10_pct: num(ti?.holders?.distribution_percentage?.top_10),
      holders: num(ti?.holders?.count),
      gt_score: num(ti?.gt_score),
      top_holders_listed: packet.top_holders?.holders?.length ?? null,
    },
    cohort: buyers.slice(0, 20).map((b) => ({ w: b.w, bought: b.bought, balance: balanceOf.has(b.w) ? balanceOf.get(b.w) : null })),
  };
}
