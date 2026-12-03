// One read from Solana: the token's own account. It says whether more tokens can be minted,
// whether wallets can be frozen, the exact supply, and which Token-2022 extensions are switched on.

import { tokenAccountAddress, b58decode, b58encode, isOnCurve, TOKEN_PROGRAM, TOKEN_2022_PROGRAM } from './ata.mjs';

// true: an ordinary keypair address. false: an address only a program can sign for. null: not a valid address.
export function onCurve(address) {
  try { return isOnCurve(b58decode(address)); } catch { return null; }
}

const TOKEN_2022 = TOKEN_2022_PROGRAM;

export function createSolana({ rpcUrl, db, fetchImpl = globalThis.fetch, timeoutMs = 12_000, now = Date.now, minIntervalMs = 0,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  let lastAt = 0;

  // The public endpoint limits requests per 10 seconds. Calls are spaced out, and a "too many requests" answer
  // gets one more try after a pause. A second refusal is a failed read.
  async function rpc(method, params) {
    let r = await once(method, params);
    if (!r.ok && r.status === 429) { await sleep(2500); r = await once(method, params); }
    return r;
  }

  async function once(method, params) {
    const wait = lastAt + minIntervalMs - now();
    if (wait > 0) await sleep(wait);
    lastAt = now();
    const t0 = now();
    let status = 0, body = null, note = null;
    try {
      const res = await fetchImpl(rpcUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      status = res.status;
      body = await res.json();
    } catch (e) { note = e?.name === 'TimeoutError' ? 'timeout' : 'network error'; }
    db?.logCall({ at: new Date(t0).toISOString(), vendor: 'solana-rpc', endpoint: method, status, ms: now() - t0, note });
    if (status !== 200 || !body || body.error) return { ok: false, status: body?.error?.code === 429 ? 429 : status, error: body?.error?.message ?? note ?? 'rpc error' };
    return { ok: true, result: body.result };
  }

  // Returns { ok: false } when the read fails, so the screener can mark the check "unread" and never guess.
  async function mintAccount(mint) {
    const r = await rpc('getAccountInfo', [mint, { encoding: 'jsonParsed', commitment: 'confirmed' }]);
    if (!r.ok) return { ok: false, error: r.error };
    return parseMintAccount(r.result?.value);
  }

  // What each wallet holds of this token right now. 100 wallets per read.
  // A wallet with no token account holds nothing, so its balance is 0. A wallet we cannot address is null.
  async function tokenBalances(mint, program, wallets) {
    const programId = program === 'token-2022' ? TOKEN_2022_PROGRAM : TOKEN_PROGRAM;
    const out = [];
    for (let i = 0; i < wallets.length; i += 100) {
      const group = wallets.slice(i, i + 100).map((w) => {
        try { return { w, address: tokenAccountAddress(w, mint, programId) }; } catch { return { w, address: null }; }
      });
      const asked = group.filter((g) => g.address);
      const r = asked.length ? await rpc('getMultipleAccounts', [asked.map((g) => g.address), { encoding: 'jsonParsed', commitment: 'confirmed' }]) : { ok: true, result: { value: [] } };
      if (!r.ok) return { ok: false, error: r.error };
      const value = r.result?.value;
      if (!Array.isArray(value) || value.length !== asked.length) return { ok: false, error: 'balance answer did not match the request' };
      const byAddress = new Map(asked.map((g, k) => [g.address, value[k]]));
      for (const g of group) {
        if (!g.address) { out.push({ w: g.w, balance: null }); continue; }
        const account = byAddress.get(g.address);
        if (account === null) { out.push({ w: g.w, balance: 0 }); continue; } // no token account: holds nothing
        const info = account?.data?.parsed?.info;
        const amount = info && info.owner === g.w && info.mint === mint ? Number(info.tokenAmount?.uiAmountString) : NaN;
        out.push({ w: g.w, balance: Number.isFinite(amount) ? amount : null }); // an account we cannot parse is unread
      }
    }
    return { ok: true, wallets: out };
  }

  // What kind of account each address is. An ordinary wallet is a keypair owned by the System Program.
  // An address that is not on the curve has no private key: only a program can move what it holds
  // (a pool, a locker, a vesting contract). 100 addresses per read.
  async function accountKinds(addresses) {
    const out = [];
    for (let i = 0; i < addresses.length; i += 100) {
      const group = addresses.slice(i, i + 100);
      const r = await rpc('getMultipleAccounts', [group, { encoding: 'base64', commitment: 'confirmed', dataSlice: { offset: 0, length: 0 } }]);
      if (!r.ok) return { ok: false, error: r.error };
      const value = r.result?.value;
      if (!Array.isArray(value) || value.length !== group.length) return { ok: false, error: 'account answer did not match the request' };
      group.forEach((a, k) => {
        const v = value[k];
        // null means the address has no account. Anything else must be an account with an owner, or the row is unread.
        const bad = v !== null && (typeof v !== 'object' || typeof v.owner !== 'string');
        out.push({ a, keypair: onCurve(a), exists: bad ? null : v !== null, owner: bad ? null : v?.owner ?? null,
          executable: bad || v === null ? null : v.executable === true, space: bad ? null : v?.space ?? null });
      });
    }
    return { ok: true, accounts: out };
  }

  // The PumpSwap pool's own account: who made the pool, and which token stands for a share of its liquidity.
  async function pumpswapPool(pool, mint) {
    const r = await rpc('getAccountInfo', [pool, { encoding: 'base64', commitment: 'confirmed' }]);
    if (!r.ok) return { ok: false, error: r.error };
    return parsePumpswapPool(r.result?.value, mint);
  }

  // How many liquidity tokens exist, how many of them one wallet holds, and what the pool's own two token accounts
  // hold at that same moment. No liquidity tokens with the money still in the pool means nobody can take it out.
  // No liquidity tokens and no money means somebody already did. One read.
  async function lpState(lpMint, holder, poolAccounts = []) {
    let atas;
    try { atas = [TOKEN_PROGRAM, TOKEN_2022_PROGRAM].map((p) => tokenAccountAddress(holder, lpMint, p)); }
    catch { return { ok: false, error: 'could not address the liquidity token accounts' }; }
    const asked = [lpMint, ...atas, ...poolAccounts];
    const r = await rpc('getMultipleAccounts', [asked, { encoding: 'jsonParsed', commitment: 'confirmed' }]);
    if (!r.ok) return { ok: false, error: r.error };
    const value = r.result?.value;
    if (!Array.isArray(value) || value.length !== asked.length) return { ok: false, error: 'liquidity answer did not match the request' };
    const mintInfo = value[0]?.data?.parsed?.type === 'mint' ? value[0].data.parsed.info : null;
    if (!mintInfo || !/^\d+$/.test(String(mintInfo.supply))) return { ok: false, error: 'not a parsed liquidity token' };
    let held = 0n;
    for (const acc of value.slice(1, 3)) {
      if (acc === null) continue; // no token account: holds none
      const info = acc?.data?.parsed?.info;
      const amount = info && info.owner === holder && info.mint === lpMint ? String(info.tokenAmount?.amount) : '';
      if (!/^\d+$/.test(amount)) return { ok: false, error: 'a liquidity token account could not be read' };
      held += BigInt(amount);
    }
    // The pool's own token accounts. One we cannot parse is left empty, never read as zero.
    const poolBalances = value.slice(3).map((acc, i) => {
      const info = acc?.data?.parsed?.info;
      const amount = Number(info?.tokenAmount?.uiAmountString);
      return { address: poolAccounts[i], mint: typeof info?.mint === 'string' ? info.mint : null, amount: info && Number.isFinite(amount) ? amount : null };
    });
    return { ok: true, mint_supply: String(mintInfo.supply), holder, holder_balance: held.toString(), pool_balances: poolBalances };
  }

  // Who paid for a wallet's very first transaction, which is nearly always the transfer that funded it.
  // A wallet with a long history is not traced: finding its start would take many reads.
  async function firstFunder(wallet, longHistory = 1000) {
    const s = await rpc('getSignaturesForAddress', [wallet, { limit: longHistory, commitment: 'confirmed' }]);
    if (!s.ok) return { ok: false, error: s.error };
    if (!Array.isArray(s.result)) return { ok: false, error: 'signature answer was not a list' };
    const n = s.result.length;
    // Every wallet we ask about has signed at least one transaction, so an empty list is a lagging node, not an answer.
    if (n === 0) return { ok: false, error: 'no transactions listed' };
    if (n >= longHistory) return { ok: true, w: wallet, sigs: n, long: true, funder: null, first_at: null };
    const oldest = s.result[n - 1];
    if (typeof oldest?.signature !== 'string') return { ok: false, error: 'signature answer could not be read' };
    const t = await rpc('getTransaction', [oldest.signature, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0, commitment: 'confirmed' }]);
    if (!t.ok) return { ok: false, error: t.error };
    const payer = t.result?.transaction?.message?.accountKeys?.[0]?.pubkey;
    if (typeof payer !== 'string') return { ok: false, error: 'first transaction could not be read' };
    const at = Number.isFinite(oldest.blockTime) ? new Date(oldest.blockTime * 1000).toISOString() : null;
    // A wallet that paid for its own first transaction was funded some other way; we do not know by whom.
    return { ok: true, w: wallet, sigs: n, long: false, funder: payer === wallet ? null : payer, first_at: at };
  }

  // Does a wallet have a long history? An exchange or a service pays for thousands of wallets, and that links nobody.
  async function historyLength(wallet, longHistory = 1000) {
    const s = await rpc('getSignaturesForAddress', [wallet, { limit: longHistory, commitment: 'confirmed' }]);
    if (!s.ok) return { ok: false, error: s.error };
    if (!Array.isArray(s.result)) return { ok: false, error: 'signature answer was not a list' };
    return { ok: true, w: wallet, sigs: s.result.length, long: s.result.length >= longHistory };
  }

  return { mintAccount, tokenBalances, accountKinds, pumpswapPool, lpState, firstFunder, historyLength, rpc };
}

export function parseMintAccount(value) {
  const info = value?.data?.parsed?.info;
  if (!value || value.data?.parsed?.type !== 'mint' || !info) return { ok: false, error: 'not a parsed mint account' };
  const decimals = Number(info.decimals);
  const exts = Array.isArray(info.extensions) ? info.extensions : [];
  const hostile = [];
  for (const e of exts) {
    if (!e) continue;
    const s = e.state ?? {};
    if (e.extension === 'permanentDelegate' && s.delegate) hostile.push('permanent-delegate');
    if (e.extension === 'transferHook' && s.programId) hostile.push('transfer-hook');
    if (e.extension === 'transferFeeConfig') {
      const bps = Math.max(Number(s.newerTransferFee?.transferFeeBasisPoints ?? 0), Number(s.olderTransferFee?.transferFeeBasisPoints ?? 0));
      if (bps > 0) hostile.push(`transfer-fee-${bps}bps`);
    }
    if (e.extension === 'nonTransferable') hostile.push('non-transferable');
    if (e.extension === 'defaultAccountState' && s.accountState === 'frozen') hostile.push('default-frozen');
  }
  return {
    ok: true,
    source: 'solana-rpc',
    program: value.owner === TOKEN_2022 ? 'token-2022' : 'token',
    decimals,
    supply: Number(info.supply) / 10 ** decimals,
    mint_authority: info.mintAuthority ?? null,
    freeze_authority: info.freezeAuthority ?? null,
    extensions: exts.filter(Boolean).map((e) => e.extension),
    hostile_extensions: hostile,
  };
}

export const PUMPSWAP_PROGRAM = 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA';
const NO_ADDRESS = '11111111111111111111111111111111';

// Layout checked against live pools on 2026-12-03: 8 bytes of tag, 1 bump, 2 index, then six addresses
// (maker, the two tokens, the liquidity token, the pool's two token accounts), the liquidity count, and the coin's creator.
// The pool lists its two tokens in either order, so one of them must be the token we expect, or the layout is not trusted.
export function parsePumpswapPool(value, mint) {
  if (!value || typeof value !== 'object' || !Array.isArray(value.data) || typeof value.data[0] !== 'string') return { ok: false, error: 'no pool account' };
  if (value.owner !== PUMPSWAP_PROGRAM) return { ok: false, error: 'not a PumpSwap pool account' };
  const buf = Buffer.from(value.data[0], 'base64');
  if (buf.length < 243) return { ok: false, error: 'pool account is shorter than expected' };
  const at = (o) => b58encode(buf.subarray(o, o + 32));
  const creator = at(11), baseMint = at(43), quoteMint = at(75), coinCreator = at(211);
  if (baseMint !== mint && quoteMint !== mint) return { ok: false, error: 'pool layout did not match' };
  return {
    ok: true, source: 'solana-rpc', index: buf.readUInt16LE(9),
    creator, creator_keypair: onCurve(creator), // true: a wallet made this pool. false: a program did.
    lp_mint: at(107), pool_accounts: [at(139), at(171)], lp_supply: buf.readBigUInt64LE(203).toString(),
    coin_creator: coinCreator === NO_ADDRESS ? null : coinCreator,
  };
}
