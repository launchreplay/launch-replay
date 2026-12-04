// Turns a stored snapshot packet into plain facts. Pure functions: no network, no clock.
import { TOKEN_PROGRAM, TOKEN_2022_PROGRAM } from './ata.mjs';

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

  // How the pool was born decides how it can die, so it is worked out first.
  const b = born(packet, cfg);

  // Early buyers: every wallet that bought in the pool's first minute, and, when the token came off a bonding
  // curve, every wallet that bought in the curve's first minute too.
  // An answer with no usable rows is treated as unread: we cannot tell an empty first minute from a late index.
  const usable = (rows) => rows.filter((r) => r && tradeSide(r, pool.mint)?.base > 0).length;
  const firstRows = Array.isArray(first?.rows) ? first.rows : [];
  const usableRows = usable(firstRows);
  const firstAnswered = !!first && !first.error;
  const firstRead = firstAnswered && usableRows > 0;
  const firstComplete = firstRead && !first.truncated;
  const poolBuyers = firstRead ? firstMinuteBuyers(firstRows, pool.mint) : [];
  const poolBought = new Map(poolBuyers.map((x) => [x.w, x.bought]));
  const poolBase = poolBuyers.reduce((s, x) => s + x.bought, 0);

  const curve = packet.trades?.curve_first ?? null;
  const curveRows = Array.isArray(curve?.rows) ? curve.rows : [];
  const curveRead = !!curve && !curve.error && usable(curveRows) > 0;
  // When the curve's first minute was cut out of the whole-curve read, it is only whole if that read added up.
  const whole = packet.curve_holders && !packet.curve_holders.error && !packet.curve_holders.truncated && curveSum(packet.curve_holders, cfg).addsUp === true;
  const curveComplete = curveRead && !curve.truncated && (!curve.from_full_read || whole);
  const curveBuyers = curveRead ? firstMinuteBuyers(curveRows, pool.mint) : [];
  const curveBase = curveBuyers.reduce((s, x) => s + x.bought, 0);

  const buyers = firstRead ? earlyBuyers(firstRows, curveRead ? curveRows : [], pool.mint) : [];
  const boughtBy = new Map(buyers.map((x) => [x.w, x.bought]));
  const firstBase = poolBase + (firstRead ? curveBase : 0);

  // What those wallets hold right now, read from their token accounts on Solana.
  // Trade arithmetic is not used for this: tokens get moved between wallets and sold from elsewhere.
  let heldOnchain = null, checked = 0, stillHolding = 0, checkedBought = 0, heldTokens = 0;
  const balanceOf = new Map();
  if (bal && supply) {
    for (const w of Array.isArray(bal.wallets) ? bal.wallets : []) {
      if (!w || !boughtBy.has(w.w) || typeof w.balance !== 'number' || !Number.isFinite(w.balance)) continue;
      checked++;
      checkedBought += boughtBy.get(w.w);
      balanceOf.set(w.w, w.balance);
      if (w.balance > 0) stillHolding++;
      heldTokens += w.balance;
    }
    heldOnchain = heldTokens / supply;
  }

  // Copy-paste buyers: several wallets buying exactly the same amount. Pool trades only.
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

  // The creator: CoinGecko's field first, then the coin's creator from the pool's own record, then the wallet that made the pool.
  let creator = null, creatorSource = null;
  if (typeof ti?.developer_address === 'string' && ti.developer_address) { creator = ti.developer_address; creatorSource = 'coingecko-token-info'; }
  else if (b.coin_creator) { creator = b.coin_creator; creatorSource = 'pool-record'; }
  else if (b.maker_is_wallet === true && b.maker) { creator = b.maker; creatorSource = 'pool-maker'; }
  // "Bought their own launch" means in the pool's first minute. A creator's buy on the curve is recorded with the curve.
  let creatorBought = null;
  if (creator && firstRead) creatorBought = poolBought.has(creator) ? true : (firstComplete ? false : null);

  const mintLive = ma ? ma.mint_authority !== null : authorityFromInfo(ti?.mint_authority);
  const freezeLive = ma ? ma.freeze_authority !== null : authorityFromInfo(ti?.freeze_authority);

  const createdMs = Date.parse(pool.created_at);
  const atMs = Date.parse(packet.at);
  const share = (x) => (supply && Number.isFinite(x) ? x / supply : null);
  const biggestCurve = curveBuyers[0] ?? null;
  const curveCreator = creator ? curveBuyers.find((x) => x.w === creator) ?? null : null;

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
    // Filled in by a later look, which reads the minute again once CoinGecko's list has settled:
    // how many trades the first look had, how many there are, and how many of those the first look never saw.
    first_minute_listing: first?.reread ? { reread: true, at_first_look: num(first.first_look_rows), now: firstRows.length, missing_at_first_look: num(first.missing_at_first_look), dropped_since_first_look: num(first.dropped_since_first_look) }
      : (first?.reread_error ? { reread: false, error: first.reread_error } : null),
    early_buyers: firstRead ? buyers.length : null,
    pool_first_minute_buyers: firstRead ? poolBuyers.length : null,
    first_minute_bought_share: firstRead && supply ? firstBase / supply : null, // gross: the same tokens can be bought twice
    early_buyers_checked: bal ? checked : null,
    early_buyers_still_holding: bal ? stillHolding : null,
    checked_bought_share: bal && firstBase > 0 ? checkedBought / firstBase : null,
    held_onchain: heldOnchain,
    lot: bestLot ? { size: bestLot.size, wallets: bestLot.wallets, volume_share: poolBase > 0 ? bestLot.base / poolBase : null } : null,
    creator, creator_source: creatorSource,
    creator_bought: creatorBought,
    creator_holding_pct: num(ti?.developer_holding_percentage),
    mint_live: mintLive,
    freeze_live: freezeLive,
    authority_source: ma ? 'solana-rpc' : (ti ? 'coingecko-token-info' : null),
    hostile_extensions: ma ? ma.hostile_extensions : null,

    // How the pool was born, the stage before it, and who can take the money out.
    born: b,
    curve: {
      expected: b.curve_expected, read: curveRead, complete: curveComplete, error: curve?.error ?? null,
      first_minute_buyers: curveRead ? curveBuyers.length : null,
      first_minute_bought_share: curveRead ? share(curveBase) : null,
      biggest_buyer: biggestCurve ? { w: biggestCurve.w, bought_share: share(biggestCurve.bought), holds_share: balanceOf.has(biggestCurve.w) ? share(balanceOf.get(biggestCurve.w)) : null } : null,
      creator_bought_share: curveRead && creator ? share(curveCreator?.bought ?? 0) : null,
      creator_holds_share: curveCreator && balanceOf.has(creator) ? share(balanceOf.get(creator)) : null,
    },
    graduation: graduation(packet, cfg, b, supply, creator),
    liquidity: liquidity(packet, b, num(pd?.quote_token_price_usd), cfg),
    maker_record: makerRecord(packet),
    copy: copyFacts(packet),
    listed_name: listedName(packet),
    links: links(packet, { boughtBy, supply, creator, maker: b.maker_is_wallet === true ? b.maker : null, topBuyers: buyers.slice(0, cfg.funding.buyers).map((x) => x.w) }),
    flow: {
      pool_supply_share: share(num(pd?.base_token_balance)), // how much of the supply sits in the pool; the rest is in somebody's hands
      early_buyers_out: checked > 0 ? (checked - stillHolding) / checked : null, // share of checked early buyers holding nothing now
      early_tokens_gone: checkedBought > 0 ? Math.max(0, 1 - heldTokens / checkedBought) : null, // share of what they bought that they no longer hold
      ...firstMinuteFlow(firstRead ? firstRows : null, pool.mint, poolBuyers, poolBase),
    },

    // Not checks of ours. Kept so the report card can grade the checks other tools print.
    baseline: {
      top10_pct: num(ti?.holders?.distribution_percentage?.top_10),
      holders: num(ti?.holders?.count),
      gt_score: num(ti?.gt_score),
      top_holders_listed: packet.top_holders?.holders?.length ?? null,
    },
    cohort: buyers.slice(0, 20).map((x) => ({ w: x.w, bought: x.bought, balance: balanceOf.has(x.w) ? balanceOf.get(x.w) : null })),
    // Recorded, not judged: none of this changes the result of a look.
    fingerprint: safeFingerprint(packet, cfg, { buyers, boughtBy, firstBase, balanceOf, supply, rows: firstRead ? firstRows : null, creator }),
  };
}

// Every wallet that traded on a bonding curve, with what it bought and sold there. Every token in circulation when a
// token graduates was bought from the curve, so bought minus sold is what the wallet left the curve with.
// (Tokens passed on to another wallet still count against the wallet that bought them.)
export function curveWallets(rows, mint) {
  const by = new Map();
  for (const r of Array.isArray(rows) ? rows : []) {
    const s = r ? tradeSide(r, mint) : null;
    if (!s || !(s.base > 0) || typeof r.w !== 'string') continue;
    const cur = by.get(r.w) ?? { w: r.w, bought: 0, sold: 0, buys: 0, sells: 0, first: r.t ?? null };
    if (s.side === 'buy') { cur.bought += s.base; cur.buys++; } else { cur.sold += s.base; cur.sells++; }
    if (r.t && (!cur.first || r.t < cur.first)) cur.first = r.t;
    by.set(r.w, cur);
  }
  return [...by.values()].map((x) => ({ ...x, net: x.bought - x.sold })).sort((p, q) => q.net - p.net);
}

// An answer can come back short without saying so. A whole-curve read only counts as whole when everything bought on
// the curve, less everything sold back to it, adds up to what that launchpad's curve sells before a token graduates.
export function curveSum(ch, cfg) {
  const wallets = Array.isArray(ch?.wallets) ? ch.wallets.filter((x) => x && Number.isFinite(x.net)) : [];
  const sold = num(ch?.net_all) ?? wallets.reduce((s, x) => s + x.net, 0);
  const expected = num(cfg.curve.soldByVenue?.[ch?.dex]);
  return { sold, expected, addsUp: expected !== null && expected > 0 ? Math.abs(sold - expected) / expected <= cfg.curve.soldTolerance : null };
}

// Who held what when the token left its bonding curve, and what those wallets hold now.
function graduation(packet, cfg, b, supply, creator) {
  const ch = packet.curve_holders;
  if (!ch || typeof ch !== 'object') return { read: false, complete: false, error: null };
  const wallets = Array.isArray(ch.wallets) ? ch.wallets.filter((x) => x && typeof x.w === 'string' && Number.isFinite(x.net)) : [];
  const read = !ch.error && wallets.length > 0;
  if (!read) return { read: false, complete: false, error: ch.error ?? null };
  const { sold, expected, addsUp } = curveSum(ch, cfg);
  const complete = !ch.truncated && addsUp === true;
  const share = (x) => (supply && Number.isFinite(x) ? x / supply : null);
  const holders = wallets.filter((x) => x.net > 0).sort((p, q) => q.net - p.net);
  const bal = packet.cohort_balances?.ok && Array.isArray(packet.cohort_balances.wallets)
    ? new Map(packet.cohort_balances.wallets.filter((x) => x && typeof x.balance === 'number' && Number.isFinite(x.balance)).map((x) => [x.w, x.balance])) : new Map();
  let checked = 0, leftWith = 0, heldNow = 0, gone = 0;
  for (const h of holders) {
    if (!bal.has(h.w)) continue;
    checked++; leftWith += h.net; heldNow += bal.get(h.w);
    if (bal.get(h.w) < h.net * 0.5) gone++;
  }
  const top = holders[0] ?? null;
  const mine = creator ? wallets.find((x) => x.w === creator) ?? null : null;
  return {
    read, complete, error: null, truncated: ch.truncated === true,
    sold_on_curve: sold, sold_expected: expected, adds_up: addsUp, // adds_up null: no figure for this launchpad, so never "complete"
    // Counts and the total cover every wallet on the curve. The list itself holds the biggest holders only.
    trades: num(ch.trades), traders: num(ch.traders) ?? wallets.length, holders: num(ch.holders) ?? holders.length,
    left_curve_share: share(num(ch.net_total) ?? holders.reduce((s, x) => s + x.net, 0)), // about 0.79 on pump.fun when the whole curve was read
    biggest: top ? { w: top.w, share: share(top.net), is_creator: creator ? top.w === creator : null, holds_now_share: bal.has(top.w) ? share(bal.get(top.w)) : null } : null,
    top10_share: share(holders.slice(0, 10).reduce((s, x) => s + x.net, 0)),
    // A creator missing from a list that was cut to the biggest holders left with less than any of them: unknown, and small.
    // On a partial read the oldest trades are missing, and the creator's first buy is the oldest of all: no figure then.
    creator_share: !creator ? null : mine && mine.net > 0 ? share(mine.net) : (complete && wallets.length >= (num(ch.traders) ?? 0) ? 0 : null),
    creator_holds_now_share: creator && bal.has(creator) ? share(bal.get(creator)) : null,
    // The biggest holders at graduation whose wallets we read: what they left the curve with, and what is still there.
    checked, checked_left_curve_share: share(leftWith), checked_hold_now_share: checked ? share(heldNow) : null, checked_mostly_gone: checked ? gone : null,
    minutes_on_curve: b.minutes_on_curve,
  };
}

// Pool buyers and curve buyers as one list, biggest first. A wallet in both is counted once, with both amounts.
export function earlyBuyers(poolRows, curveRows, mint) {
  const bought = new Map();
  for (const x of [...firstMinuteBuyers(poolRows, mint), ...firstMinuteBuyers(curveRows, mint)]) bought.set(x.w, (bought.get(x.w) ?? 0) + x.bought);
  return [...bought.entries()].sort((p, q) => q[1] - p[1]).map(([w, amount]) => ({ w, bought: amount }));
}

// How the pool was born.
//   direct   a wallet made the pool itself, so that wallet put the money in
//   curve    the token came off a launchpad's bonding curve
//   program  a program made the pool and we saw no curve
//   no-curve-seen / unread  we could not tell
export function born(packet, cfg) {
  const ps = packet.pumpswap?.ok ? packet.pumpswap : null;
  // The pool's own account, on the venues where it names a maker that had to sign for it: PumpSwap and Raydium's
  // concentrated-liquidity pools. Meteora DAMM v2 names a creator too, but that address did not have to sign.
  const made = ps ?? (packet.raydium_clmm?.ok ? packet.raydium_clmm : null);
  const tp = packet.token_pools?.ok && Array.isArray(packet.token_pools.pools) ? packet.token_pools : null;
  const lpd = packet.token_info?.launchpad_details ?? packet.pool_data?.launchpad_details ?? null;
  const curvePool = tp ? tp.pools.find((p) => p && p.address !== packet.pool.address && cfg.discovery.excludeDexes.includes(p.dex)) ?? null : null;
  const makerIsWallet = made ? (typeof made.creator_keypair === 'boolean' ? made.creator_keypair : null) : null;
  const curveEvidence = !!curvePool || (!!lpd && typeof lpd === 'object') || (makerIsWallet === false && !!ps?.coin_creator);
  let route = 'unread';
  if (makerIsWallet === true) route = 'direct';
  else if (curveEvidence) route = 'curve';
  else if (makerIsWallet === false) route = 'program';
  else if (tp) route = 'no-curve-seen';
  // Was there a curve stage to read? Yes with any sign of one. No only when the pool's own account was read and
  // shows none, and CoinGecko's list of the token's pools was read and has none. Either one missing: we cannot tell.
  const poolMs = Date.parse(packet.pool.created_at), curveMs = Date.parse(curvePool?.created_at);
  return {
    route, venue: packet.pool.dex ?? null,
    maker: made?.creator ?? null, maker_is_wallet: makerIsWallet, coin_creator: ps?.coin_creator ?? null, pool_index: ps?.index ?? null,
    // "No curve" needs both: the pool's own account read, and the token's list of pools read with no curve in it.
    curve_expected: curveEvidence ? true : (made && tp ? false : null),
    curve_pool: curvePool?.address ?? null, curve_venue: curvePool?.dex ?? null,
    minutes_on_curve: Number.isFinite(poolMs) && Number.isFinite(curveMs) ? (poolMs - curveMs) / 60_000 : null,
    curve_trades: curvePool?.tx_h24 ?? null, // CoinGecko's 24-hour counts for the curve: a floor when the curve ran longer
    graduated_at: lpd?.completed_at ?? null,
    pools_listed: tp ? tp.pools.length : null,
    sus_report: tp ? tp.pools.find((p) => p && p.address === packet.pool.address)?.sus_report ?? null : null,
  };
}

// Who can take the money out, and whether anyone has.
function liquidity(packet, b, quotePriceUsd, cfg) {
  const ps = packet.pumpswap?.ok ? packet.pumpswap : null;
  const lp = packet.lp?.ok ? packet.lp : null;
  const big = (v) => { try { return /^\d+$/.test(String(v)) ? BigInt(v) : null; } catch { return null; } };
  const ratio = (x, y) => (x !== null && y !== null && y > 0n ? Number(x) / Number(y) : null);
  const counted = ps ? big(ps.lp_supply) : null, minted = lp ? big(lp.mint_supply) : null, held = lp ? big(lp.holder_balance) : null;

  // A Meteora DAMM v2 pool: positions in place of liquidity tokens. Present (read or failed) only on that venue.
  const dvSeen = packet.damm_v2 !== null && packet.damm_v2 !== undefined;
  const dv = packet.damm_v2?.ok ? packet.damm_v2 : null;
  // A Raydium concentrated-liquidity pool: positions as well, each over its own price range.
  const clSeen = packet.raydium_clmm !== null && packet.raydium_clmm !== undefined;
  const cl = packet.raydium_clmm?.ok ? packet.raydium_clmm : null;
  let positions = dv ? dammPositions(dv, big) : cl ? clmmPositions(cl, big) : null;

  // The money in the pool, read from the pool's own token account at the same moment as the liquidity tokens.
  // On DAMM v2 it is the pool account's own count of what it holds.
  const poolBalances = lp && Array.isArray(lp.pool_balances) ? lp.pool_balances : cl && Array.isArray(cl.pool_balances) ? cl.pool_balances : null;
  const moneyRow = poolBalances ? poolBalances.find((x) => x && x.mint === packet.pool.quote_mint) ?? null : null;
  let units = moneyRow && typeof moneyRow.amount === 'number' && Number.isFinite(moneyRow.amount) ? moneyRow.amount : null;
  if (dv && Array.isArray(dv.amounts)) {
    const raw = big(dv.amounts.find((x) => x && x.mint === packet.pool.quote_mint)?.raw);
    const decimals = cfg?.quoteDecimals?.[cfg?.knownQuotes?.[packet.pool.quote_mint]];
    if (raw !== null && Number.isInteger(decimals)) units = Number(raw) / 10 ** decimals;
  }
  const money = units !== null && quotePriceUsd !== null ? units * quotePriceUsd : null;
  const maker = b.maker ?? dv?.creator ?? null;
  // Raydium: "no position holds anything" is only a pull when the pool's own token account agrees that the money has
  // gone. The pool's liquidity figure counts what is in range, so it can be zero with the money still there, and a
  // node that is behind answers with an empty list. Money still there, or unread: the list is one we cannot use.
  if (cl && positions?.pool_liquidity_zero === true && !(money !== null && Number.isFinite(cfg?.floorUsd) && money < cfg.floorUsd)) {
    positions = { ...positions, pool_liquidity_zero: money === null ? null : false, positions_read: false, positions_mismatch: money !== null };
  }

  // Liquidity taken out, in units of the pool's own money. CoinGecko's dollar figure counts both sides of the pool.
  let events = null;
  const ev = packet.liquidity_events;
  if (ev?.ok && Array.isArray(ev.rows)) {
    const createdMs = Date.parse(packet.pool.created_at);
    const removes = ev.rows.filter((r) => r && r.kind === 'remove' && typeof r.w === 'string');
    const by = new Map();
    for (const r of removes) {
      const cur = by.get(r.w) ?? { w: r.w, units: 0, event_at: r.t ?? null };
      cur.units += num(r.q) ?? 0;
      if (r.t && (!cur.event_at || r.t < cur.event_at)) cur.event_at = r.t;
      by.set(r.w, cur);
    }
    const firstMs = removes.map((r) => Date.parse(r.t)).filter(Number.isFinite).sort((x, y) => x - y)[0];
    const unitsRead = removes.every((r) => num(r.q) !== null);
    const removedUnits = removes.reduce((s, r) => s + (num(r.q) ?? 0), 0);
    events = {
      more: ev.more === true, removes: removes.length,
      removed_quote_units: unitsRead ? removedUnits : null,
      removed_usd: unitsRead && quotePriceUsd !== null ? removedUnits * quotePriceUsd : null, // the money side only, at today's price
      // How much of the money that was there has gone. Needs every amount and the money still in the pool.
      removed_share: removes.length && unitsRead && units !== null && removedUnits + units > 0 ? removedUnits / (removedUnits + units) : null,
      first_remove_min: Number.isFinite(firstMs) && Number.isFinite(createdMs) ? (firstMs - createdMs) / 60_000 : null,
      removed_by_maker: maker ? by.has(maker) : null,
      removers: [...by.values()].map((x) => ({ w: x.w, event_at: x.event_at, usd: unitsRead && quotePriceUsd !== null ? x.units * quotePriceUsd : null })),
    };
  }
  return {
    kind: dvSeen || clSeen ? 'positions' : 'tokens', // how this venue keeps track of who owns the liquidity
    maker, // the wallet whose removals count as the maker's: the pool's maker, or on DAMM v2 the address the pool names as its creator
    ...(positions ?? (dvSeen || clSeen ? { pool_read: false } : {})),
    read: !!(ps && lp && minted !== null), // do we know who holds the pool's liquidity tokens
    lp_outstanding: minted !== null ? minted > 0n : null, // false: no liquidity tokens exist, so nobody can redeem any
    lp_redeemable_share: ratio(minted, counted),
    maker_lp_share: minted !== null && minted > 0n && held !== null ? ratio(held, minted) : null,
    pool_money_onchain_usd: money,
    events_read: !!events, events_more: events?.more ?? null,
    removes: events?.removes ?? null, removed_usd: events?.removed_usd ?? null, removed_quote_units: events?.removed_quote_units ?? null,
    removed_share: events?.removed_share ?? null, first_remove_min: events?.first_remove_min ?? null,
    removed_by_maker: events?.removed_by_maker ?? null,
    removers: events?.removers ?? [],
  };
}

// Meteora DAMM v2. Every share is of the pool's liquidity figure. The list of positions is read a moment after the pool,
// so if the positions add up to more than the pool said, their own total is the one divided by.
function dammPositions(dv, big) {
  const liq = big(dv.liquidity), locked = big(dv.permanent_lock), unowned = big(dv.unowned_liquidity) ?? 0n;
  // Shares are rounded down, in whole numbers, so that a share just under a line can never be read as on it.
  const ratio = (x, y) => (x !== null && y !== null && y > 0n ? Number((x * 1_000_000_000n) / y) / 1e9 : null);
  const out = {
    pool_read: liq !== null && locked !== null, pool_creator: dv.creator ?? null, pool_creator_is_wallet: dv.creator_keypair ?? null,
    // Nothing left that anybody owns: the figure is zero, or only the sliver that belongs to no position.
    pool_liquidity_zero: liq !== null ? liq <= unowned : null,
    locked_share: liq !== null && liq > 0n ? ratio(locked, liq) : null, // locked for good: nobody can ever take this part out
    positions_read: false, positions: null, free_share: null, timed_share: null,
    top_free_share: null, top_free_holder: null, top_free_holder_is_wallet: null, top_free_positions: null, holders_read: null,
  };
  const p = dv.positions?.ok ? dv.positions : null;
  const rows = p && Array.isArray(p.rows) ? p.rows : null;
  const sums = p ? [big(p.sum_unlocked), big(p.sum_vested), big(p.sum_permanent)] : null;
  if (!rows || liq === null || sums.some((x) => x === null) || rows.some((r) => big(r?.unlocked) === null)) return out;
  const total = sums[0] + sums[1] + sums[2], of = total > liq ? total : liq;
  // The pool says it has liquidity and the list of positions holds none. A node that is behind, or one that does not
  // index this program fully, answers with an empty list. That is a list we cannot use, never proof of a pull.
  if (total === 0n) return { ...out, positions_mismatch: true };
  // Free liquidity, grouped by whoever holds the position. A position whose holder we do not know stands alone.
  const groups = new Map();
  for (const r of rows) {
    const key = typeof r.holder === 'string' ? `h:${r.holder}` : `p:${r.position}`;
    const g = groups.get(key) ?? { free: 0n, holder: typeof r.holder === 'string' ? r.holder : null, is_wallet: typeof r.holder === 'string' ? r.holder_keypair ?? null : null, n: 0 };
    g.free += big(r.unlocked); g.n++;
    groups.set(key, g);
  }
  const top = [...groups.values()].sort((x, y) => (y.free > x.free ? 1 : y.free < x.free ? -1 : 0))[0] ?? null;
  return { ...out, positions_read: true, positions: num(p.count),
    free_share: ratio(sums[0], of), timed_share: ratio(sums[1], of), // free to take out now; locked on a timer
    top_free_share: top ? ratio(top.free, of) : 0, top_free_holder: top?.holder ?? null, top_free_holder_is_wallet: top?.is_wallet ?? null,
    top_free_positions: top?.n ?? 0, holders_read: !p.holders_error };
}

// Raydium concentrated liquidity, in the same terms as DAMM v2 so one set of rules reads both. Nothing is locked inside
// the pool on this venue, so every position is free to take out. A share here is a share of the money the positions
// hold at the pool's current price: liquidity figures cannot be compared across different price ranges.
function clmmPositions(cl, big) {
  const out = {
    pool_read: true, pool_creator: cl.creator ?? null, pool_creator_is_wallet: cl.creator_keypair ?? null,
    pool_liquidity_zero: null, locked_share: 0,
    positions_read: false, positions: null, free_share: null, timed_share: null,
    top_free_share: null, top_free_holder: null, top_free_holder_is_wallet: null, top_free_positions: null, holders_read: null,
  };
  const p = cl.positions?.ok ? cl.positions : null;
  const rows = p && Array.isArray(p.rows) ? p.rows : null;
  const inRange = big(cl.liquidity), held = p ? big(p.sum_liquidity) : null, total = p ? num(p.sum_money) : null;
  if (!rows || inRange === null || held === null || total === null || rows.some((r) => num(r?.money) === null)) return out;
  if (held === 0n) {
    // No position holds anything. If the pool still says it has liquidity in range, the list is one we cannot use:
    // a node that is behind answers with an empty list. Otherwise whoever provided the liquidity has taken it all out.
    if (inRange > 0n) return { ...out, positions_mismatch: true };
    return { ...out, pool_liquidity_zero: true, positions_read: true, positions: num(p.count) };
  }
  const read = { ...out, pool_liquidity_zero: false, positions_read: true, positions: num(p.count), free_share: 1, timed_share: 0, holders_read: !p.holders_error };
  // Liquidity, but none of it is money at this price (every position sits wholly on the token's side). No share to give.
  if (!(total > 0)) return read;
  const groups = new Map();
  for (const r of rows) {
    const key = typeof r.holder === 'string' ? `h:${r.holder}` : `p:${r.position}`;
    const g = groups.get(key) ?? { money: 0, holder: typeof r.holder === 'string' ? r.holder : null, is_wallet: typeof r.holder === 'string' ? r.holder_keypair ?? null : null, n: 0 };
    g.money += num(r.money); g.n++;
    groups.set(key, g);
  }
  const top = [...groups.values()].sort((x, y) => y.money - x.money)[0] ?? null;
  // Rounded down, and never over 1, so a share just under a line cannot be read as on it.
  const share = (x) => Math.min(1, Math.floor((x / total) * 1e9) / 1e9);
  return { ...read, top_free_share: top ? share(top.money) : 0, top_free_holder: top?.holder ?? null, top_free_holder_is_wallet: top?.is_wallet ?? null, top_free_positions: top?.n ?? 0 };
}

// Does the token carry the name and the ticker of one of the biggest coins? Both of the token's two fields have to
// land on the same coin, each on that coin's name or its ticker. One field alone is not enough: plenty of ordinary
// words are some coin's ticker. Letters and digits only, and nothing shorter than minLength.
// `coins` is the list biggest first, so the biggest coin that fits is the one named.
export function borrowedName(name, symbol, coins, minLength = 3) {
  const norm = (s) => (typeof s === 'string' ? s.toLowerCase().replace(/[^a-z0-9]/g, '') : '');
  const n = norm(name), s = norm(symbol);
  if (n.length < minLength || s.length < minLength || !Array.isArray(coins)) return null;
  for (const c of coins) {
    const cn = norm(c?.name), cs = norm(c?.symbol);
    const lands = (v) => (cn.length >= minLength && v === cn) || (cs.length >= minLength && v === cs);
    if (lands(n) && lands(s)) return { id: c.id ?? null, name: c.name ?? null, symbol: c.symbol ?? null, rank: num(c.rank) };
  }
  return null;
}

// What the look recorded about the token's name against CoinGecko's list of the biggest coins.
function listedName(packet) {
  const l = packet.listed_name;
  if (!l || typeof l !== 'object' || l.error || !l.list_at) return null; // no list to look in
  return { list_at: l.list_at, top: num(l.top), is_listed: l.is_listed === true, match: l.match && typeof l.match === 'object' && typeof l.match.name === 'string' ? l.match : null };
}

// How the pool's first minute traded: wallets that bought and sold straight back, and how concentrated the buying was.
function firstMinuteFlow(rows, mint, poolBuyers, poolBase) {
  if (!rows) return { round_trip_wallets: null, round_trip_share: null, round_trip_bought: null, buys_per_buyer: null, top_buyer_share: null, sell_share_of_trades: null };
  let buys = 0, sells = 0;
  const sellers = new Set();
  for (const r of rows) {
    const s = r ? tradeSide(r, mint) : null;
    if (!s || !(s.base > 0)) continue;
    if (s.side === 'buy') buys++; else { sells++; sellers.add(r.w); }
  }
  const back = poolBuyers.filter((x) => sellers.has(x.w));
  const n = poolBuyers.length;
  return {
    round_trip_wallets: back.length, // bought and sold inside the same minute
    round_trip_share: n ? back.length / n : null,
    round_trip_bought: poolBase > 0 ? back.reduce((s, x) => s + x.bought, 0) / poolBase : null,
    buys_per_buyer: n ? buys / n : null,
    top_buyer_share: poolBase > 0 && n ? poolBuyers[0].bought / poolBase : null, // the biggest buyer's part of first-minute buying
    sell_share_of_trades: buys + sells > 0 ? sells / (buys + sells) : null,
  };
}

// Was this name launched before? From our own record of every pool we have seen.
function copyFacts(packet) {
  const n = packet.name_record;
  if (!n || typeof n !== 'object' || num(n.earlier) === null || num(n.recent) === null) return null;
  const createdMs = Date.parse(packet.pool.created_at), firstMs = Date.parse(n.first_at);
  const sinceMs = Date.parse(n.record_since), windowMs = Date.parse(n.window_start);
  return {
    name: n.key ?? n.name ?? null, earlier: num(n.earlier), recent: num(n.recent), window_hours: num(n.window_hours),
    minutes_since_first: Number.isFinite(createdMs) && Number.isFinite(firstMs) ? (createdMs - firstMs) / 60_000 : null,
    record_since: n.record_since ?? null, pools_in_record: num(n.pools_in_record), longest_gap_min: num(n.longest_gap_min),
    // Does our record go back as far as the window? Until it does, "none found" does not apply: there was no record to look in.
    covered: Number.isFinite(sinceMs) && Number.isFinite(windowMs) && sinceMs <= windowMs,
    // Were we watching all through it? A long hole, or no passes on record at all, means "none found" was not fully read.
    capped_in_window: num(n.capped_in_window),
    watched: num(n.longest_gap_min) !== null && num(n.longest_gap_min) <= num(n.max_gap_min ?? 15) && !(num(n.capped_in_window) > 0),
  };
}

// Wallets joined by who paid for their first transaction. Two kinds of link: one of them (or the creator, or the
// pool's maker) paid for another's first transaction, or one outside wallet paid for two or more of them.
// An outside payer with a long history of its own (an exchange, a service) joins nobody. When we could not tell
// whether it is one, the group is left undecided, and the check must not pass.
function links(packet, { boughtBy, supply, creator, maker, topBuyers = [] }) {
  const F = packet.funding;
  if (!F || typeof F !== 'object') return null;
  const share = (x) => (supply && Number.isFinite(x) ? x / supply : null);
  const asked = Array.isArray(F.wallets) ? F.wallets.filter((r) => r && typeof r.w === 'string') : [];
  const traced = asked.filter((r) => !r.error);
  const isCreator = new Set(asked.filter((r) => Array.isArray(r.roles) && r.roles.includes('creator')).map((r) => r.w));
  if (creator) isCreator.add(creator);
  const special = (w) => isCreator.has(w) || (!!maker && w === maker);
  // The creator and the maker are known addresses whether or not their own first transaction could be traced.
  const known = new Set([...asked.map((r) => r.w), ...isCreator, maker].filter(Boolean));
  const linked = new Set(), groups = new Map();
  let paidEachOther = 0;
  const inside = new Map(); // a payer that is itself one of the known wallets -> the wallets it paid for
  for (const r of traced) {
    if (!r.funder) continue;
    if (known.has(r.funder)) { linked.add(r.w); linked.add(r.funder); paidEachOther++; inside.set(r.funder, [...(inside.get(r.funder) ?? []), r.w]); continue; } // one of them paid for another
    groups.set(r.funder, [...(groups.get(r.funder) ?? []), r]);
  }
  const shared = [], undecided = [];
  // One of them paying for others makes a group of the payer and everyone it paid for. No service to rule out here.
  for (const [funder, ws] of inside) shared.push({ funder, wallets: [funder, ...ws], payer_is_one_of_them: true });
  for (const [funder, rows] of groups) {
    if (rows.length < 2) continue;
    if (rows.every((r) => r.funder_long === false)) shared.push({ funder, wallets: rows.map((r) => r.w) });
    else if (!rows.some((r) => r.funder_long === true)) undecided.push({ funder, wallets: rows.map((r) => r.w) }); // asked, and could not tell
  }
  for (const g of shared) for (const w of g.wallets) linked.add(w);
  const m = F.maker && typeof F.maker === 'object' ? F.maker : null;
  const mr = m?.funder_record ?? null;
  return {
    skipped: F.skipped ?? null, asked: asked.length, traced: traced.length,
    throwaway: traced.filter((r) => r.long === false).length, // wallets new enough to be traced back to their first transaction
    // Biggest early buyers, as the list stands at this look, that were never asked about. At a later look the first
    // minute has been read again and may hold bigger buyers than the first look knew of.
    top_buyers_not_asked: topBuyers.filter((w) => !asked.some((r) => r.w === w)).length,
    linked: linked.size, paid_each_other: paidEachOther,
    largest_group: shared.reduce((n, g) => Math.max(n, g.wallets.length), 0),
    undecided_groups: undecided.length, // one wallet paid for several, and we could not tell whether it is a service
    creator_linked: [...linked].some(special),
    linked_bought_share: share([...linked].reduce((s, w) => s + (boughtBy.get(w) ?? 0), 0)), // of the supply, bought in the first minute by linked wallets
    groups: shared.slice(0, 5),
    // The wallet that paid for the pool maker's first transaction, and what our own record says about it.
    maker_funder: m ? { read: !m.error, funder: m.funder ?? null, maker_transactions: m.sigs ?? null, maker_first_at: m.first_at ?? null,
      made_pools_before: num(mr?.pools_before), pulls_before: num(mr?.pulls_before), paid_for_other_makers: num(m.funder_paid_for_makers) } : null,
  };
}

// What our own record already said about the wallet that made this pool, at the moment we looked.
function makerRecord(packet) {
  const m = packet.maker_record;
  if (!m || typeof m !== 'object') return null;
  return {
    maker: m.maker ?? null, pools_before: num(m.pools_before), pulls_before: num(m.pulls_before), pulled_usd_before: num(m.pulled_usd_before),
    buyers_checked: num(m.buyers_checked), operators_among_buyers: Array.isArray(m.operators_among_buyers) ? m.operators_among_buyers.length : null,
  };
}

// The fingerprint is recorded, never judged, so a surprise in its inputs must not cost the checks.
function safeFingerprint(packet, cfg, parts) {
  try { return fingerprint(packet, cfg, parts); }
  catch (e) { return { error: String(e?.message ?? e) }; }
}

const SYSTEM_PROGRAM = '11111111111111111111111111111111';

// The wider picture of a launch: who the biggest early buyers are, whether we have seen them before,
// whether buys landed in the same block, and what kind of account each top holder is.
// Every part is null when its source was not read.
export function fingerprint(packet, cfg, { buyers, boughtBy, firstBase, balanceOf, supply, rows, creator }) {
  const f = cfg.fingerprint;
  const share = (x) => (supply && Number.isFinite(x) ? x / supply : null);
  const ofBuying = (x) => (firstBase > 0 ? x / firstBase : null);

  // 1. What the biggest early buyers have done before, from CoinGecko's wallet history.
  let history = null;
  const bp = packet.buyer_profiles;
  if (bp?.skipped) history = { skipped: bp.skipped }; // not read on purpose: no counts, and never zeros
  else if (bp && Array.isArray(bp.wallets)) {
    const wallets = bp.wallets.filter((p) => p && boughtBy.has(p.w)).map((p) => {
      const read = !p.error && num(p.tokens) !== null;
      // CoinGecko counts SOL and stablecoins as traded tokens too. The figure we use has that profit taken out.
      // When their rows were not among the ones we read, we cannot take it out, so the figure is left empty.
      const total = read ? num(p.realized_usd) : null, quote = num(p.quote_realized_usd);
      return { w: p.w, read, bought_share: share(boughtBy.get(p.w)), holds_share: balanceOf.has(p.w) ? share(balanceOf.get(p.w)) : null,
        tokens_traded: read ? num(p.tokens) : null, realized_usd: total !== null && quote !== null ? total - quote : null,
        realized_with_sol_usd: total, read_at: p.at ?? null };
    });
    const read = wallets.filter((w) => w.read);
    const veterans = read.filter((w) => w.tokens_traded >= f.veteranTokens);
    const winners = read.filter((w) => w.realized_usd !== null && w.realized_usd >= f.bigWinnerUsd);
    history = {
      asked: wallets.length, read: read.length, profit_known: read.filter((w) => w.realized_usd !== null).length, capped: bp.capped === true,
      veterans: veterans.length, veterans_bought: ofBuying(veterans.reduce((s, w) => s + boughtBy.get(w.w), 0)),
      big_winners: winners.length, big_winners_bought: ofBuying(winners.reduce((s, w) => s + boughtBy.get(w.w), 0)),
      wallets,
    };
  }

  // 2. Wallets that also bought in the first minute of earlier launches in our own record.
  let repeat = null;
  const rb = packet.repeat_buyers;
  if (rb && Array.isArray(rb.wallets)) {
    const seen = rb.wallets.filter((r) => r && boughtBy.has(r.w) && r.n > 0);
    repeat = {
      pools_in_record: rb.pools ?? null, record_since: rb.since ?? null, buyers_checked: rb.checked ?? null,
      seen_before: seen.length, seen_5_or_more: seen.filter((r) => r.n >= 5).length,
      bought_by_seen_before: ofBuying(seen.reduce((s, r) => s + boughtBy.get(r.w), 0)),
      top: [...seen].sort((a, b) => b.n - a.n).slice(0, 5),
    };
  }

  // 3. Buys that landed in the same block (about 0.4 seconds on Solana). Several wallets in one block can be
  //    one sender, or several bots racing each other; this records the fact and does not say which.
  let sameBlock = null;
  if (rows) {
    const blocks = new Map();
    let withBlock = 0, buys = 0;
    for (const r of rows) {
      const s = r ? tradeSide(r, packet.pool.mint) : null;
      if (s?.side !== 'buy' || !(s.base > 0)) continue;
      buys++;
      const blk = num(r.b);
      if (blk === null) continue;
      withBlock++;
      const g = blocks.get(blk) ?? { wallets: new Set(), base: 0 };
      g.wallets.add(r.w); g.base += s.base;
      blocks.set(blk, g);
    }
    if (buys > 0 && withBlock === buys) {
      let firstBlock = null;
      for (const k of blocks.keys()) if (firstBlock === null || k < firstBlock) firstBlock = k;
      let big = null;
      for (const g of blocks.values()) if (!big || g.wallets.size > big.wallets.size || (g.wallets.size === big.wallets.size && g.base > big.base)) big = g;
      sameBlock = {
        blocks: blocks.size,
        first_block_buyers: blocks.get(firstBlock).wallets.size, first_block_bought: ofBuying(blocks.get(firstBlock).base),
        largest_group: big.wallets.size, largest_group_bought: ofBuying(big.base),
      };
    }
  }

  // 4. What kind of account each top holder is.
  let holders = null;
  const listed = Array.isArray(packet.top_holders?.holders) ? packet.top_holders.holders.filter(Boolean).slice(0, f.holderKindsMax) : null;
  const kinds = packet.holder_kinds?.ok && Array.isArray(packet.holder_kinds.accounts) ? new Map(packet.holder_kinds.accounts.map((a) => [a.a, a])) : null;
  if (listed && listed.length && kinds) {
    const sum = { program: { n: 0, share: 0 }, wallet: { n: 0, share: 0 }, unread: { n: 0, share: 0 } };
    const top = listed.map((h) => {
      const k = kinds.get(h.address);
      const amount = num(h.amount);
      const s = amount !== null ? share(amount) : null;
      // No private key, or data owned by a program: only code can move it (a pool, a locker, a vesting contract,
      // and also a team multisig). Otherwise it is somebody's wallet. A row we could not read stays unread.
      let kind = 'unread';
      if (h.address === packet.pool.address) kind = 'program';
      else if (!k || typeof k !== 'object' || typeof k.exists !== 'boolean' || (k.exists && typeof k.owner !== 'string')) kind = 'unread';
      else if (k.exists && (k.owner === TOKEN_PROGRAM || k.owner === TOKEN_2022_PROGRAM)) kind = 'unread'; // a token account, not its owner
      else if (k.keypair === false) kind = 'program';
      else if (k.keypair === true) kind = k.exists && k.owner !== SYSTEM_PROGRAM ? 'program' : 'wallet';
      sum[kind].n++; sum[kind].share += s ?? 0;
      return { address: h.address, share: s, kind, owner: k?.owner ?? null, label: h.label ?? null,
        creator: creator ? h.address === creator : null, early_buyer: boughtBy.has(h.address) };
    });
    const people = top.filter((t) => t.kind === 'wallet' && t.share !== null);
    holders = {
      listed: top.length, shares_read: supply ? top.every((t) => t.share !== null) : false,
      program_held: { n: sum.program.n, share: supply ? sum.program.share : null },
      wallet_held: { n: sum.wallet.n, share: supply ? sum.wallet.share : null },
      unread: sum.unread.n,
      biggest_wallet_share: people.length ? Math.max(...people.map((t) => t.share)) : null,
      early_buyers_among_them: top.filter((t) => t.early_buyer).length,
      top: top.slice(0, 10),
    };
  }

  return { history, repeat, same_block: sameBlock, holders, liquidity_locked_pct: num(packet.pool_data?.locked_liquidity_percentage) };
}
