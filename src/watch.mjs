// The watch. Between its looks a pool is not read at all, and the money usually leaves in that gap: about ten
// minutes after the first look, at the median. So every pool a wallet can take the money out of is read on Solana on
// every pass of the logger: the pool's own count of its liquidity, and the money on its money side, each as a share
// of what the first look found. The first pass that finds half or more of both gone is recorded, with the pass
// before it, so the moment the money left is known to within one pass.
//
// It reads Solana only. No CoinGecko call is made here, and CoinGecko's figure for a pool is not used: that figure
// moves when the pool trades, and a pool emptied of its liquidity often never trades again.
//
// A reading says what the pool held. It does not say who took the money or why; a later look reads that.

const big = (v) => { try { return v === null || v === undefined || v === '' ? null : BigInt(v); } catch { return null; } };

// What the first look found, as the figures every later reading is set against. null when there is nothing to watch:
// the venue is not one the watch reads, or the look did not read the pool.
export function baselineFrom(packet, cfg) {
  const dex = packet?.pool?.dex, quote = packet?.pool?.quote_mint;
  const decimals = cfg?.quoteDecimals?.[cfg?.knownQuotes?.[quote]];
  if (dex === 'pumpswap') {
    const ps = packet.pumpswap?.ok ? packet.pumpswap : null, lp = big(ps?.lp_supply);
    if (!ps || lp === null || lp <= 0n) return null;
    // The pool's money account: the one of its two token accounts that holds the money side.
    const row = (packet.lp?.ok && Array.isArray(packet.lp.pool_balances) ? packet.lp.pool_balances : []).find((x) => x && x.mint === quote && typeof x.address === 'string');
    const units = row && typeof row.amount === 'number' && Number.isFinite(row.amount) && row.amount > 0 ? row.amount : null;
    return { dex, vault: row?.address ?? null, base_lp: lp.toString(), base_unowned: '0', base_money: units };
  }
  if (dex === 'meteora-damm-v2') {
    const dv = packet.damm_v2?.ok ? packet.damm_v2 : null, liq = big(dv?.liquidity), unowned = big(dv?.unowned_liquidity) ?? 0n;
    if (!dv || liq === null || liq <= unowned) return null;
    const raw = big(Array.isArray(dv.amounts) ? dv.amounts.find((x) => x && x.mint === quote)?.raw : null);
    const units = raw !== null && raw > 0n && Number.isInteger(decimals) ? Number(raw) / 10 ** decimals : null;
    return { dex, vault: null, base_lp: liq.toString(), base_unowned: unowned.toString(), base_money: units };
  }
  return null;
}

// One reading against the first look: how much of the liquidity is left, and how much of the money. Each is a share
// from 0 up; money is null when either figure for it is missing. A sliver of liquidity that belongs to nobody
// (base_unowned) is taken off both sides, so a pool with only that left reads as 0.
export function sharesOf(row, state, cfg) {
  const base = big(row.base_lp), unowned = big(row.base_unowned) ?? 0n, now = big(state.lp);
  if (base === null || now === null || base <= unowned) return null;
  const left = now > unowned ? now - unowned : 0n;
  const lp = Number((left * 1_000_000n) / (base - unowned)) / 1_000_000;
  const decimals = cfg?.quoteDecimals?.[cfg?.knownQuotes?.[row.quote_mint]];
  const raw = big(state.money_raw);
  const money = raw !== null && Number.isInteger(decimals) && typeof row.base_money === 'number' && row.base_money > 0 ? Number(raw) / 10 ** decimals / row.base_money : null;
  return { lp, money };
}

export function createWatch({ sol, db, cfg, now = Date.now, log = () => {} }) {
  const w = cfg.watch;
  const iso = () => new Date(now()).toISOString();
  const gone = (s) => s.lp <= w.goneShare && (s.money === null || s.money <= w.goneShare);

  // Called with a first look and what the checks made of it. A pool is watched when someone can take its liquidity
  // out (the check failed for that, or could not be read), and not when the check passed or the money had already gone.
  function start(ref, packet, result) {
    if (!w || !w.dexes.includes(ref?.dex) || packet?.stage !== 't0') return false;
    const c = result?.checks?.liquidity_pullable;
    if (!c || c.state === 'pass' || c.state === 'na' || c.reason === 'liquidity-pulled') return false;
    const b = baselineFrom(packet, cfg);
    const createdMs = Date.parse(ref.created_at);
    if (!b || !Number.isFinite(createdMs)) return false;
    return db.watchStart({ pool: ref.pool, mint: ref.mint, quote_mint: ref.quote_mint, created_at: new Date(createdMs).toISOString(), started_at: packet.at, ...b });
  }

  // One pass: every watched pool is read once. Returns what it did, for the logger's own line.
  async function run() {
    const out = { read: 0, gone: 0, ended: 0, errors: 0 };
    if (!w) return out;
    const at = iso(), live = [];
    for (const row of db.watchOpen()) {
      if ((now() - Date.parse(row.created_at)) / 60_000 > w.minutes) { db.watchEnd(row.pool, at, 'time'); out.ended++; } else live.push(row);
    }
    if (!live.length) return out;
    const states = await sol.poolStates(live);
    for (const row of live) {
      const st = states.get(row.pool);
      const s = st?.ok ? sharesOf(row, st, cfg) : null;
      if (!s) {
        // A read that fails says nothing about the pool. When the node itself failed, the pool is simply read again
        // next pass. When this pool's own account could not be read, a few in a row and the watch gives up on it.
        out.errors++;
        if (!st?.node && db.watchFail(row.pool) >= w.giveUpAfter) { db.watchEnd(row.pool, at, 'unread'); out.ended++; }
        continue;
      }
      out.read++;
      if (gone(s)) {
        if (db.watchGone(row.pool, at, s.lp, s.money)) {
          out.gone++; out.ended++;
          const min = (now() - Date.parse(row.created_at)) / 60_000;
          log(`watch ${row.pool}: liquidity at ${(s.lp * 100).toFixed(0)}%${s.money === null ? '' : `, money at ${(s.money * 100).toFixed(0)}%`} of the first look, seen at minute ${min.toFixed(1)}`);
        }
      } else db.watchRead(row.pool, at, s.lp, s.money);
    }
    return out;
  }

  // One pool, read now, for a grade: what Solana says the pool holds at the moment the grade is read. null when the
  // pool was never watched; { ok: false } when the read failed.
  async function readOne(pool) {
    const row = db.watchFor(pool);
    if (!row) return null;
    // A pool the watch saw emptied is not read again: what it found stands.
    if (row.gone_at) return { ok: true, at: row.gone_at, lp: row.gone_lp, money: row.gone_money, seen: 'watch' };
    const st = (await sol.poolStates([row])).get(pool);
    const s = st?.ok ? sharesOf(row, st, cfg) : null;
    return s ? { ok: true, at: iso(), lp: s.lp, money: s.money } : { ok: false, error: st?.error ?? 'unread' };
  }

  return { start, run, readOne };
}
