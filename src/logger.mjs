// The logger: find new pools, drop the ones with too little real money, take a snapshot of the rest,
// run the five checks, and store everything. One pass is a "tick".
import { BudgetError } from './coingecko.mjs';
import { deriveFacts, firstMinuteBuyers } from './features.mjs';
import { screen, reasonText } from './screener.mjs';

const stripNet = (id, network) => (typeof id === 'string' && id.startsWith(network + '_') ? id.slice(network.length + 1) : id ?? null);
const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const chunk = (arr, n) => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));
const sec = (ms) => Math.floor(ms / 1000);
const list = (v) => (Array.isArray(v) ? v.filter(Boolean) : []); // a malformed answer becomes an empty list, never a crash
const byAddress = (body) => new Map(list(body?.data).map((d) => [d.attributes?.address, d.attributes ?? null]));

export function compactTrade(a) {
  return { t: a.block_timestamp, w: a.tx_from_address, kind: a.kind, from: a.from_token_address, to: a.to_token_address,
    fa: a.from_token_amount, ta: a.to_token_amount, usd: a.volume_in_usd, tx: a.tx_hash, b: num(a.block_number) };
}

// One wallet's trading history, cut down to what the fingerprint uses.
export function compactProfile(w, at, body, knownQuotes) {
  const a = body?.data?.attributes;
  if (!a || typeof a !== 'object') return null;
  const stats = list(a.token_stats);
  // CoinGecko lists SOL and stablecoins as traded tokens. Their profit is kept apart so it can be taken out.
  const quoteRows = stats.filter((s) => knownQuotes[s.address]);
  return {
    w, at, realized_usd: num(a.total_realized_pnl_usd), unrealized_usd: num(a.total_unrealized_pnl_usd), tokens: num(a.total_tokens),
    quote_realized_usd: quoteRows.length ? quoteRows.reduce((s, r) => s + (num(r.realized_pnl_usd) ?? 0), 0) : null,
    top: stats.slice(0, 5).map((s) => ({ address: s.address ?? null, symbol: s.symbol ?? null, realized_usd: num(s.realized_pnl_usd),
      buys: s.total_buy_count ?? null, sells: s.total_sell_count ?? null, buy_usd: num(s.total_buy_usd), sell_usd: num(s.total_sell_usd) })),
  };
}

export function poolRefFromMegafilter(row, network) {
  const a = row?.attributes ?? {};
  return {
    pool: a.address,
    name: a.name ?? null,
    created_at: a.pool_created_at ?? null,
    reserve_usd: num(a.reserve_in_usd),
    mint: stripNet(row.relationships?.base_token?.data?.id, network),
    quote_mint: stripNet(row.relationships?.quote_token?.data?.id, network),
    dex: row.relationships?.dex?.data?.id ?? null,
  };
}

export function realMoneyUsd(attrs) {
  const bal = num(attrs?.quote_token_balance), px = num(attrs?.quote_token_price_usd);
  return bal !== null && px !== null ? bal * px : num(attrs?.quote_token_liquidity_usd);
}

export function createLogger({ cg, sol, db, cfg, version, now = Date.now, log = () => {} }) {
  const network = cfg.network;
  const iso = () => new Date(now()).toISOString();

  // 1. Find pools we have not seen. Newest first, page until a whole page is already known.
  async function discover() {
    const d = cfg.discovery;
    const fresh = [];
    let pages = 0, seen = 0, waiting = 0, capped = false, error = null;
    for (let page = 1; page <= d.maxPages; page++) {
      const r = await cg.megafilter({
        networks: network, dexes: d.dexes.length ? d.dexes.join(',') : undefined,
        pool_created_hour_max: d.poolMaxAgeHours, reserve_in_usd_min: d.reserveUsdMin,
        sort: 'pool_created_at_desc', page,
      });
      if (!r.ok) { error = r.status; break; }
      pages++;
      const rows = list(r.body?.data);
      let unknownOnPage = 0;
      for (const row of rows) {
        const ref = poolRefFromMegafilter(row, network);
        if (!ref.pool) continue;
        seen++;
        if (db.poolGet(ref.pool) || fresh.some((f) => f.pool === ref.pool)) continue;
        const ageSec = (now() - Date.parse(ref.created_at)) / 1000;
        if (!Number.isFinite(ageSec)) { // no usable creation time: stored with the reason, never left to hang
          db.poolPut({ ...ref, first_seen_at: iso(), admitted: false, reason: 'created-at-unread' });
          continue;
        }
        // Too young: picked up on a later tick, once its first minute is over. These sit at the top of the
        // newest-first list, so they are no reason to read another page.
        if (ageSec < d.minAgeSec) { waiting++; continue; }
        unknownOnPage++;
        fresh.push(ref);
      }
      if (rows.length < 20 || unknownOnPage === 0) break;
      if (page === d.maxPages) capped = true;
    }
    return { fresh, pages, seen, waiting, capped, error };
  }

  // 2. Read the real balance of each new pool and decide whether it is in the universe.
  async function admit(fresh) {
    const admitted = [];
    let errors = 0;
    const dayStart = new Date(now()); dayStart.setUTCHours(0, 0, 0, 0);
    let room = cfg.snapshot.maxPerDay - db.snapshotsSince(dayStart.toISOString());

    const direct = [];
    for (const ref of fresh) {
      if (cfg.discovery.excludeDexes.includes(ref.dex)) {
        db.poolPut({ ...ref, first_seen_at: iso(), admitted: false, reason: 'excluded-venue' });
      } else direct.push(ref);
    }
    for (const group of chunk(direct, 50)) {
      const r = await cg.poolsMulti(network, group.map((g) => g.pool));
      if (!r.ok) { errors++; continue; } // not stored, so the next tick tries again
      const byAddr = byAddress(r.body);
      for (const ref of group) {
        const attrs = byAddr.get(ref.pool) ?? null;
        const money = attrs ? realMoneyUsd(attrs) : null;
        let reason = null;
        if (!attrs) reason = 'not-found';
        else if (attrs.launchpad_details && attrs.launchpad_details.completed === false) reason = 'bonding-curve';
        else if (!cfg.knownQuotes[ref.quote_mint]) reason = 'unknown-quote';
        else if (money === null) reason = 'balance-unread';
        else if (money < cfg.floorUsd) reason = 'under-floor';
        else if (room <= 0) reason = 'daily-cap';
        const ok = reason === null;
        const stored = db.poolPut({ ...ref, first_seen_at: iso(), real_money_usd: money, admitted: ok, reason });
        if (ok && stored) { room--; admitted.push({ ref, attrs }); }
      }
    }
    return { admitted, errors };
  }

  // What the biggest first-minute buyers have done before. A wallet read in the last day is not read again.
  async function buyerProfiles(buyers) {
    const f = cfg.fingerprint;
    const dayStart = new Date(now()); dayStart.setUTCHours(0, 0, 0, 0);
    const fresh = new Date(now() - f.profileMaxAgeHours * 3_600_000).toISOString();
    const wallets = [];
    let capped = false;
    for (const b of buyers.slice(0, f.profileTop)) {
      const have = db.walletGet(b.w);
      if (have && have.at >= fresh) { wallets.push({ ...have.profile, cached: true }); continue; }
      // Counted from the call log, so retries inside the client are included.
      if (db.callsSince('coingecko', 'wallet_pnl', dayStart.toISOString()) >= f.profilesPerDay) { capped = true; wallets.push({ w: b.w, error: 'daily-cap' }); continue; }
      const r = await cg.walletPnl(b.w, network, f.profilePerPage);
      const at = iso();
      let profile = r.ok ? compactProfile(b.w, at, r.body, cfg.knownQuotes) : null;
      if (profile) db.walletPut(b.w, at, profile);
      else {
        profile = { w: b.w, at, error: r.ok ? 'malformed' : (r.status || 'network') };
        // A definite "nothing here" is kept like any other answer, so the same wallet is not asked about again today.
        if ([400, 404, 422].includes(r.status)) db.walletPut(b.w, at, profile);
      }
      wallets.push(profile);
    }
    return { wallets, capped };
  }

  // 3. Everything we know about one pool at one moment, stored exactly as read.
  async function snapshot(ref, stage, attrs) {
    const w = cfg.snapshot;
    const at = iso();
    const created = sec(Date.parse(ref.created_at));
    const until = sec(now()) - 5; // the API rejects a window that ends in the future
    const errors = {};

    const [info, holders] = [await cg.tokenInfo(network, ref.mint), await cg.topHolders(network, ref.mint, w.holders)];
    if (!info.ok) errors.token_info = info.status;
    if (!holders.ok) errors.top_holders = holders.status;

    // The first minute of trading never changes, so a later look reuses what the first look read.
    let first;
    const t0row = stage === 't0' ? null : db.snapshotGet(ref.pool, 't0');
    const t0 = t0row?.packet ?? null;
    if (t0?.trades?.first && !t0.trades.first.error) first = { ...t0.trades.first, reused_from: 't0', t0_hash: t0row?.packet_hash ?? null };
    else {
      const to = Math.min(created + w.firstWindowSec, until);
      const a = await cg.tradesRange(network, ref.pool, created, to, { perPage: w.perPage, maxPages: w.tradePagesFirst });
      first = { from: created, to, pages: a.pages, truncated: a.truncated, error: a.error, rows: a.rows.map(compactTrade) };
    }
    if (first.error) errors.trades_first = first.error;

    const mint = await sol.mintAccount(ref.mint);
    if (!mint.ok) errors.mint_account = mint.error;

    // What the biggest first-minute buyers hold right now, straight from Solana.
    let balances = { ok: false, error: 'not read' };
    if (!first.error && mint.ok) {
      const wallets = firstMinuteBuyers(first.rows, ref.mint).slice(0, w.cohortMax).map((b) => b.w);
      balances = wallets.length ? await sol.tokenBalances(ref.mint, mint.program, wallets) : { ok: true, wallets: [] };
    }
    if (!balances.ok) errors.cohort_balances = balances.error;

    // The wider fingerprint. Who the early buyers are is read once, with the first look, so that nothing
    // a wallet does after the launch can leak into what we say about it at the launch.
    let profiles = null, repeat = null;
    if (t0 && stage !== 't0') {
      profiles = t0.buyer_profiles ? { ...t0.buyer_profiles, reused_from: 't0' } : null;
      repeat = t0.repeat_buyers ? { ...t0.repeat_buyers, reused_from: 't0' } : null;
    } else if (!first.error) {
      const buyers = firstMinuteBuyers(first.rows, ref.mint);
      const checked = buyers.slice(0, cfg.fingerprint.recordBuyers).map((b) => b.w);
      const rec = db.buyersSeenBefore(checked, ref.pool, new Date(created * 1000).toISOString());
      repeat = { pools: rec.pools, since: rec.since, checked: checked.length, wallets: checked.filter((x) => rec.seen.has(x)).map((x) => ({ w: x, n: rec.seen.get(x) })) };
      try { profiles = await buyerProfiles(buyers); }
      catch (e) { if (e instanceof BudgetError) throw e; errors.buyer_profiles = e.message; }
    }

    const ti = info.ok ? { ...info.body.data?.attributes } : null;
    if (ti) { delete ti.image; delete ti.banner_image_url; }
    const th = holders.ok ? holders.body.data?.attributes : null;

    // What kind of account each listed holder is: somebody's wallet, or something only a program can move.
    const holderList = list(th?.holders).filter((h) => typeof h.address === 'string').slice(0, cfg.fingerprint.holderKindsMax);
    let kinds = { ok: true, accounts: [] };
    if (holderList.length) {
      try { kinds = await sol.accountKinds(holderList.map((h) => h.address)); }
      catch (e) { kinds = { ok: false, error: e.message }; }
      if (!kinds.ok) errors.holder_kinds = kinds.error;
    }

    return {
      v: version.packet, stage, at,
      pool: { address: ref.pool, mint: ref.mint, quote_mint: ref.quote_mint, dex: ref.dex, name: ref.name, created_at: ref.created_at },
      pool_data: attrs ?? null,
      token_info: ti,
      top_holders: th ? { last_updated_at: th.last_updated_at ?? null,
        holders: list(th.holders).map((h) => ({ rank: h.rank, address: h.address, label: h.label ?? null, amount: h.amount, percentage: h.percentage })) } : null,
      trades: { first },
      mint_account: mint,
      cohort_balances: balances,
      buyer_profiles: profiles,
      repeat_buyers: repeat,
      holder_kinds: kinds,
      errors,
    };
  }

  function judge(ref, packet) {
    // Work out the result first, then store the snapshot and the result together or not at all.
    const facts = deriveFacts(packet, cfg);
    const result = screen(facts, cfg, version.screener);
    // The first minute of trading is stored once, with the first look. Later looks point back to it.
    let toStore = packet;
    if (packet.stage !== 't0' && packet.trades?.first?.reused_from) {
      toStore = { ...packet, trades: { first: { ...packet.trades.first, rows: [] } } };
      if (packet.buyer_profiles?.reused_from) toStore.buyer_profiles = { ...packet.buyer_profiles, wallets: [] };
      if (packet.repeat_buyers?.reused_from) toStore.repeat_buyers = { ...packet.repeat_buyers, wallets: [] };
    }
    // The repeat-buyer record: this pool's biggest first-minute buyers, written with the first look only.
    const record = packet.stage === 't0' && facts.first_minute_read
      ? firstMinuteBuyers(packet.trades.first.rows, ref.mint).slice(0, cfg.fingerprint.recordBuyers).map((b) => ({ w: b.w, share: facts.supply ? b.bought / facts.supply : null }))
      : [];
    db.tx(() => {
      const stored = db.snapshotPut(ref.pool, packet.stage, packet.at, toStore);
      const createdMs = Date.parse(ref.created_at);
      if (stored.stored && record.length && Number.isFinite(createdMs)) db.buyersPut(ref.pool, new Date(createdMs).toISOString(), packet.at, record);
      db.screenPut({ pool: ref.pool, stage: packet.stage, at: packet.at, version: result.version, status: result.status,
        reason: result.reason, checks: result.checks, facts, packet_hash: stored.hash });
    });
    log(`${packet.stage} ${ref.name ?? ref.pool} -> ${result.status}: ${reasonText(result)}`);
    return result;
  }

  // 4. Later looks at pools that were admitted earlier.
  async function laterLooks(limit) {
    let done = 0, errors = 0;
    for (const { stage, afterMin } of cfg.snapshot.laterStages) {
      const notAfter = new Date(now() - afterMin * 60_000).toISOString();
      const notBefore = new Date(now() - (afterMin + 30) * 60_000).toISOString(); // too late is recorded as missed, never back-filled
      const due = db.dueForStage(stage, notAfter, notBefore, Math.max(0, Math.min(500, limit - done)));
      for (const group of chunk(due, 50)) {
        const r = await cg.poolsMulti(network, group.map((g) => g.pool));
        if (!r.ok) { errors++; continue; }
        const byAddr = byAddress(r.body);
        for (const ref of group) {
          try { judge(ref, await snapshot(ref, stage, byAddr.get(ref.pool) ?? null)); done++; }
          catch (e) { if (e instanceof BudgetError) throw e; errors++; log(`error ${stage} ${ref.pool}: ${e.message}`); }
        }
      }
    }
    return { done, errors };
  }

  async function tick({ maxSnapshots = Infinity } = {}) {
    const at = iso();
    // Each step is fenced off: one bad answer must not cost the steps after it.
    const step = async (name, fn, fallback) => {
      try { return await fn(); }
      catch (e) { if (e instanceof BudgetError) throw e; log(`error in ${name}: ${e.message}`); return { ...fallback, errors: (fallback.errors ?? 0) + 1 }; }
    };
    const d = await step('discover', discover, { fresh: [], pages: 0, seen: 0, waiting: 0, capped: false, error: 'crashed' });
    const a = await step('admit', () => admit(d.fresh), { admitted: [], errors: 0 });
    let snapshots = 0, errors = a.errors + (d.error ? 1 : 0);
    const counts = { flagged: 0, passed: 0, unknown: 0 };

    // Pools admitted on an earlier tick whose first look failed get another try, for a few minutes only.
    const todo = [...a.admitted];
    const fresh = new Set(todo.map((x) => x.ref.pool));
    const pending = db.pendingT0(new Date(now() - cfg.snapshot.retryT0Min * 60_000).toISOString()).filter((p) => !fresh.has(p.pool));
    const retry = await step('retry', async () => {
      const out = [];
      let failed = 0;
      for (const group of chunk(pending, 50)) {
        const r = await cg.poolsMulti(network, group.map((g) => g.pool));
        if (!r.ok) { failed++; continue; }
        const byAddr = byAddress(r.body);
        for (const ref of group) out.push({ ref, attrs: byAddr.get(ref.pool) ?? null });
      }
      return { out, errors: failed };
    }, { out: [], errors: 0 });
    todo.push(...retry.out);
    errors += retry.errors;

    for (const { ref, attrs } of todo) {
      if (snapshots >= maxSnapshots) break;
      try { counts[judge(ref, await snapshot(ref, 't0', attrs)).status]++; snapshots++; }
      catch (e) { if (e instanceof BudgetError) throw e; errors++; log(`error t0 ${ref.pool}: ${e.message}`); }
    }
    const later = await step('later looks', () => laterLooks(maxSnapshots - snapshots), { done: 0, errors: 0 });
    errors += later.errors;
    const summary = { at, pages: d.pages, seen: d.seen, fresh: d.fresh.length, waiting: d.waiting, admitted: a.admitted.length,
      snapshots: snapshots + later.done, later: later.done, errors, capped: d.capped, ...counts, calls: cg.calls() };
    db.tickPut({ ...summary, note: d.error ? `megafilter ${d.error}` : null });
    return summary;
  }

  return { discover, admit, snapshot, tick, laterLooks };
}
