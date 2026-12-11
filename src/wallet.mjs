// A wallet's tokens, set against the record. Someone pastes a wallet address: the tokens it holds are read from
// Solana, and each one is matched to what the store already holds about it: a look made at its launch, or a late read.
// Nothing new is checked here. A token with no record can be read from its own page, one at a time.
//
// What is read:
//   Solana     what kind of account the address is, then its token accounts under both token programs
//   the store  the launch's look and its latest grade, or the newest late read
//   CoinGecko  one call for every 50 tokens: a name and a price, so worthless leftovers can be folded away
//
// The address is public and so is everything read here. It is kept in memory for a few minutes, so asking twice costs
// nothing, and it is never written to the store or to the log.
import { BudgetError } from './coingecko.mjs';
import { TOKEN_PROGRAM, TOKEN_2022_PROGRAM } from './ata.mjs';
import { ADDRESS } from './late.mjs';
import { tokenName } from './view.mjs';

const SYSTEM_PROGRAM = '11111111111111111111111111111111';
const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const clean = (s) => (typeof s === 'string' ? s.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 40) : '');

// The token accounts of one wallet, as Solana lists them, added up by token.
//   { tokens: [{ mint, raw, decimals }], nfts, money, unread }
// A one-of-one with no decimals is counted as an NFT and not listed. SOL and the dollar coins are the money side of
// pools, not launches, and are counted too. Empty accounts are left out.
export function holdingsFrom(rows, cfg) {
  const by = new Map();
  let unread = 0;
  for (const row of rows) {
    const info = row?.account?.data?.parsed?.info, amt = info?.tokenAmount;
    if (typeof info?.mint !== 'string' || !ADDRESS.test(info.mint) || typeof amt?.amount !== 'string' || !/^\d{1,40}$/.test(amt.amount) || !Number.isInteger(amt.decimals) || amt.decimals < 0 || amt.decimals > 18) { unread++; continue; }
    const have = by.get(info.mint);
    if (have) have.raw += BigInt(amt.amount); else by.set(info.mint, { mint: info.mint, raw: BigInt(amt.amount), decimals: amt.decimals });
  }
  const tokens = [];
  let nfts = 0, money = 0;
  for (const t of by.values()) {
    if (t.raw === 0n) continue;
    if (cfg.knownQuotes[t.mint]) { money++; continue; }
    if (t.decimals === 0 && t.raw === 1n) { nfts++; continue; }
    tokens.push(t);
  }
  return { tokens, nfts, money, unread };
}

// What a holding is worth, as far as one price can say. A price times a balance can be far more than anybody could
// sell for: a token sent to wallets unasked often carries a made-up price over a near-empty pool. So the figure is
// never more than what the token's pools hold of it. null when there is no price.
export function worth(amount, priceUsd, reserveUsd) {
  if (priceUsd === null || amount === null) return { usd: null, capped: false };
  const v = amount * priceUsd;
  if (reserveUsd !== null && v > reserveUsd) return { usd: Math.max(0, reserveUsd), capped: true };
  return { usd: v, capped: false };
}

const ORDER = { flagged: 0, unknown: 1, passed: 2 };
// Checked tokens first, flagged ones leading; then the rest, biggest holding first.
export function sortRows(rows) {
  return [...rows].sort((a, b) => (a.rec ? 0 : 1) - (b.rec ? 0 : 1)
    || (a.rec && b.rec ? (ORDER[a.rec.status] ?? 3) - (ORDER[b.rec.status] ?? 3) : 0)
    || (b.usd ?? -1) - (a.usd ?? -1) || String(a.name).localeCompare(String(b.name)));
}

export function createWallet({ sol, cg, db, cfg, late, now = Date.now, log = () => {} }) {
  const W = cfg.wallet, network = cfg.network;
  const kinds = new Map(); // address -> { at, kind }
  const cache = new Map(); // wallet -> { at, answer }
  const fresh = (e) => e && now() - e.at < W.keepMin * 60_000;
  const keep = (map, key, value) => {
    map.delete(key); // so a key set again goes to the back, and the oldest is the first to go
    map.set(key, { at: now(), ...value });
    if (map.size > W.keepMax) for (const k of map.keys()) { map.delete(k); if (map.size <= W.keepMax) break; }
  };

  // What the address is: 'wallet' (an ordinary account, owned by the system program), 'none' (no account there), or
  // 'other' (a token, a pool, a program: anything a program owns). { ok: false } when Solana gave no answer.
  // 'none' can still be a wallet: one with no SOL left has no account of its own, and its token accounts live on.
  async function kind(address) {
    if (typeof address !== 'string' || !ADDRESS.test(address)) return { ok: true, kind: 'none' };
    const have = kinds.get(address);
    if (fresh(have)) return { ok: true, kind: have.kind };
    // Every one of these reads is counted against the day, whoever asked and whatever the answer: an address that
    // turns out not to be a wallet costs a read all the same, and would otherwise be free to ask without end.
    if (!db.bumpDay('wallet-kind', new Date(now()).toISOString().slice(0, 10), W.kindsPerDay).allowed) return { ok: false, why: 'daily-limit' };
    // Only who owns the account is wanted, so none of its data is asked for: an account can hold megabytes.
    const r = await sol.rpc('getAccountInfo', [address, { encoding: 'base64', dataSlice: { offset: 0, length: 0 }, commitment: 'confirmed' }], { maxBytes: 16_384 });
    if (!r.ok || r.result === null || typeof r.result !== 'object' || !('value' in r.result)) return { ok: false };
    const v = r.result.value;
    const k = v === null ? 'none' : v?.owner === SYSTEM_PROGRAM && v.executable !== true ? 'wallet' : 'other';
    keep(kinds, address, { kind: k });
    return { ok: true, kind: k };
  }

  // What the store holds about a token. No network.
  function record(mint) {
    const f = late.find(mint);
    if (f?.state === 'page') {
      const b = late.brief(f.pool);
      if (!b) return null;
      return { name: b.name, image: null, rec: { kind: 'look', status: b.status, why: b.why ?? null, flagged_min: b.flagged_min ?? null, outcome: b.outcome ?? null, at: b.created_at ?? null } };
    }
    if (f?.state === 'done' && f.look) {
      const d = f.look;
      return { name: d.name, image: d.image ?? null, rec: { kind: 'late', status: d.status, why: d.why ?? null, flagged_min: null, outcome: null, at: f.at ?? null } };
    }
    return null;
  }

  // Names and prices for up to W.maxPriced tokens. Map mint -> { name, price, reserve, sale }.
  // `whole` is false when a call failed or was not made, so a missing price is "not read", never "no pool".
  async function prices(mints) {
    const out = new Map();
    if (!mints.length) return { out, whole: true };
    if (cg.calls() >= (cfg.budget.looksStop ?? Infinity)) return { out, whole: false };
    let whole = true;
    try {
      for (let i = 0; i < mints.length; i += W.perCall) {
        const r = await cg.tokensMulti(network, mints.slice(i, i + W.perCall));
        if (!r.ok || !Array.isArray(r.body?.data)) { whole = false; continue; }
        for (const d of r.body.data) {
          const a = d?.attributes;
          if (typeof a?.address !== 'string') continue;
          out.set(a.address, { name: clean(a.symbol) || clean(a.name), price: num(a.price_usd), reserve: num(a.total_reserve_in_usd), sale: a.launchpad_details?.completed === false });
        }
      }
    } catch (e) { if (!(e instanceof BudgetError)) throw e; whole = false; }
    return { out, whole };
  }

  // Every answer is one of:
  //   { state: 'done', wallet, at, tokens, counts, priced }
  //   { state: 'none', why }      nothing at the address, or it is not a wallet
  //   { state: 'refused', why }   the day's allowance is used up
  //   { state: 'failed', why }    Solana gave no answer; asking again later may work
  async function read(address) {
    if (typeof address !== 'string' || !ADDRESS.test(address)) return { state: 'none', why: 'not-an-address' };
    const have = cache.get(address);
    if (fresh(have)) return have.answer;
    const k = await kind(address);
    if (!k.ok) return k.why === 'daily-limit' ? { state: 'refused', why: 'daily-limit' } : { state: 'failed', why: 'solana' };
    if (k.kind === 'other') return { state: 'none', why: 'not-a-wallet' };
    const at = new Date(now()).toISOString();
    if (!db.bumpDay('wallet', at.slice(0, 10), W.perDay).allowed) return { state: 'refused', why: 'daily-limit' };

    const rows = [];
    for (const programId of [TOKEN_PROGRAM, TOKEN_2022_PROGRAM]) {
      const r = await sol.rpc('getTokenAccountsByOwner', [address, { programId }, { encoding: 'jsonParsed', commitment: 'confirmed' }], { maxBytes: W.maxAnswerBytes });
      // More token accounts than are read here. The answer is kept like any other, so asking again costs nothing.
      if (!r.ok && r.error === 'too big') { const answer = { state: 'none', why: 'too-many' }; keep(cache, address, { answer }); return answer; }
      if (!r.ok || !Array.isArray(r.result?.value)) return { state: 'failed', why: 'solana' };
      rows.push(...r.result.value);
    }
    // No account and no token accounts: there is nothing at the address at all.
    if (k.kind === 'none' && !rows.length) return { state: 'none', why: 'nothing-there' };
    const h = holdingsFrom(rows, cfg);
    // Tokens the store knows come first, so they are the ones priced and listed when a wallet holds a great many.
    const withRec = h.tokens.map((t) => ({ t, known: record(t.mint) })).sort((a, b) => (a.known ? 0 : 1) - (b.known ? 0 : 1));
    const listed = withRec.slice(0, W.maxListed), toPrice = listed.slice(0, W.maxPriced).map((x) => x.t.mint);
    const { out: priced, whole } = await prices(toPrice);
    const asked = new Set(toPrice);

    const tokens = listed.map(({ t, known }) => {
      const p = priced.get(t.mint) ?? null;
      const amount = Number(t.raw) / 10 ** t.decimals;
      const w = worth(amount, p?.price ?? null, p?.reserve ?? null);
      // "No pool": CoinGecko was asked about the token and gave no price for it. Never said when the call failed.
      const noPool = asked.has(t.mint) && whole && (p === null || p.price === null);
      const rec = known?.rec ?? null;
      const recName = known ? tokenName(known.name) : null;
      return {
        mint: t.mint, name: clean(recName && recName !== 'unnamed' ? recName : '') || p?.name || null, image: known?.image ?? null,
        amount, usd: w.usd === null ? null : Math.round(w.usd * 100) / 100, capped: w.capped, no_pool: noPool, sale: !rec && p?.sale === true, rec,
        // Folded away: no record of it, and either no pool or worth under the floor. A checked token is always shown.
        fold: !rec && (noPool || (w.usd !== null && w.usd < W.foldUnderUsd)),
      };
    });
    const answer = { state: 'done', wallet: address, at, tokens: sortRows(tokens),
      counts: { held: h.tokens.length, not_listed: h.tokens.length - listed.length, nfts: h.nfts, money: h.money, unread: h.unread },
      // 'all': every listed token was asked about and every call worked. 'none': no call gave an answer.
      priced: !toPrice.length || (whole && toPrice.length === listed.length) ? 'all' : whole || priced.size ? 'some' : 'none' };
    keep(cache, address, { answer });
    log(`wallet read: ${h.tokens.length} tokens, ${tokens.filter((x) => x.rec).length} on record, ${Math.ceil(toPrice.length / W.perCall)} CoinGecko calls`);
    return answer;
  }

  // An answer already in hand, if it is new enough. No network.
  const cached = (address) => { const e = cache.get(address); return fresh(e) ? e.answer : null; };

  return { kind, read, cached };
}
