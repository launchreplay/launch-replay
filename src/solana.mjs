// One read from Solana: the token's own account. It says whether more tokens can be minted,
// whether wallets can be frozen, the exact supply, and which Token-2022 extensions are switched on.

import { tokenAccountAddress, b58decode, isOnCurve, TOKEN_PROGRAM, TOKEN_2022_PROGRAM } from './ata.mjs';

// true: an ordinary keypair address. false: an address only a program can sign for. null: not a valid address.
export function onCurve(address) {
  try { return isOnCurve(b58decode(address)); } catch { return null; }
}

const TOKEN_2022 = TOKEN_2022_PROGRAM;

export function createSolana({ rpcUrl, db, fetchImpl = globalThis.fetch, timeoutMs = 12_000, now = Date.now }) {
  async function rpc(method, params) {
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
    if (status !== 200 || !body || body.error) return { ok: false, status, error: body?.error?.message ?? note ?? 'rpc error' };
    return { ok: true, result: body.result };
  }

  // Returns null when the read fails, so the screener can mark the check "unread" and never guess.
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

  return { mintAccount, tokenBalances, accountKinds, rpc };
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
