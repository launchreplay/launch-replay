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
    // Recorded, not judged: none of this changes the result of a look.
    fingerprint: safeFingerprint(packet, cfg, { buyers, boughtBy, firstBase, balanceOf, supply, rows: firstRead ? firstRows : null, creator }),
  };
}

// The fingerprint is recorded, never judged, so a surprise in its inputs must not cost the five checks.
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
  if (bp && Array.isArray(bp.wallets)) {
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
