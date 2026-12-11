// One read from Solana: the token's own account. It says whether more tokens can be minted,
// whether wallets can be frozen, the exact supply, and which Token-2022 extensions are switched on.

import { tokenAccountAddress, findProgramAddress, b58decode, b58encode, isOnCurve, TOKEN_PROGRAM, TOKEN_2022_PROGRAM } from './ata.mjs';

// true: an ordinary keypair address. false: an address only a program can sign for. null: not a valid address.
export function onCurve(address) {
  try { return isOnCurve(b58decode(address)); } catch { return null; }
}

const TOKEN_2022 = TOKEN_2022_PROGRAM;

// An answer's body as JSON, given up on once it is bigger than maxBytes. A wallet can be made with any number of
// token accounts and the whole list comes back as one answer, so a reader that takes whatever arrives can be made
// to run out of memory.
async function readJson(res, maxBytes) {
  const tooBig = () => Object.assign(new Error('answer too big'), { name: 'TooBig' });
  const said = Number(res.headers?.get?.('content-length'));
  if (Number.isFinite(said) && said > maxBytes) throw tooBig();
  const reader = res.body?.getReader?.();
  if (!reader) return res.json(); // a stand-in with no stream to count
  const parts = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > maxBytes) { await reader.cancel().catch(() => {}); throw tooBig(); }
    parts.push(value);
  }
  return JSON.parse(Buffer.concat(parts).toString('utf8'));
}

// maxBytes: the biggest answer read, unless a call names its own (see wallet.mjs).
export function createSolana({ rpcUrl, db, fetchImpl = globalThis.fetch, timeoutMs = 12_000, now = Date.now, minIntervalMs = 0,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)), maxBytes = 64_000_000 }) {
  let lastAt = 0;

  // The public endpoint limits requests per 10 seconds. Calls are spaced out, and a "too many requests" answer
  // gets one more try after a pause. A second refusal is a failed read.
  async function rpc(method, params, { maxBytes: most = maxBytes } = {}) {
    let r = await once(method, params, most);
    if (!r.ok && r.status === 429) { await sleep(2500); r = await once(method, params, most); }
    return r;
  }

  async function once(method, params, most) {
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
      body = await readJson(res, most);
    } catch (e) { note = e?.name === 'TimeoutError' ? 'timeout' : e?.name === 'TooBig' ? 'too big' : 'network error'; }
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

  // A Meteora DAMM v2 pool has no liquidity token. Each provider holds a "position", and whoever holds the position's
  // NFT can take out the part of it that is not locked. So: the pool's own account (how much liquidity there is and how
  // much is locked for good), then every position on the pool, then who holds the NFTs of the biggest free ones.
  // Three reads. A failed second or third read is reported inside `positions`, and the pool read still stands.
  async function dammV2Pool(pool, mint, { holdersFor = 3, keep = 20 } = {}) {
    const r = await rpc('getAccountInfo', [pool, { encoding: 'base64', commitment: 'confirmed' }]);
    if (!r.ok) return { ok: false, error: r.error };
    const parsed = parseDammV2Pool(r.result?.value, mint);
    if (!parsed.ok) return parsed;
    if (BigInt(parsed.liquidity) <= BigInt(parsed.unowned_liquidity)) return { ...parsed, positions: null }; // nothing left to hold

    // Only the first 200 bytes of each position are asked for: the pool, the NFT and the three liquidity figures.
    const g = await rpc('getProgramAccounts', [DAMM_V2_PROGRAM, { encoding: 'base64', commitment: 'confirmed',
      dataSlice: { offset: 0, length: 200 }, filters: [{ dataSize: 408 }, { memcmp: { offset: 8, bytes: pool } }] }]);
    if (!g.ok) return { ...parsed, positions: { ok: false, error: g.error } };
    if (!Array.isArray(g.result)) return { ...parsed, positions: { ok: false, error: 'position answer was not a list' } };
    const all = [];
    for (const row of g.result) {
      const p = parseDammV2Position(row, pool);
      if (!p) return { ...parsed, positions: { ok: false, error: 'a position could not be read' } };
      all.push(p);
    }
    const sum = (k) => all.reduce((s, p) => s + BigInt(p[k]), 0n).toString();
    const free = (p) => BigInt(p.unlocked) + BigInt(p.vested);
    const cmp = (x, y) => (x > y ? -1 : x < y ? 1 : 0);
    all.sort((a, b) => cmp(BigInt(a.unlocked), BigInt(b.unlocked)) || cmp(BigInt(a.vested), BigInt(b.vested)));
    const rows = all.slice(0, keep).map((p) => ({ ...p, holder: null, holder_keypair: null }));
    const positions = { ok: true, count: all.length, sum_unlocked: sum('unlocked'), sum_vested: sum('vested'), sum_permanent: sum('permanent'), rows, holders_error: null };

    // Who holds the NFT of each of the biggest positions that are not locked for good. The NFT sits in an account whose
    // address follows from the NFT itself. If the NFT has been moved out of it, the holder is left unknown.
    const ask = rows.filter((p) => free(p) > 0n).slice(0, holdersFor);
    if (ask.length) {
      let addresses;
      try { addresses = ask.map((p) => dammNftAccount(p.nft_mint)); }
      catch { return { ...parsed, positions: { ...positions, holders_error: 'could not address the position accounts' } }; }
      const h = await rpc('getMultipleAccounts', [addresses, { encoding: 'jsonParsed', commitment: 'confirmed' }]);
      const value = h.ok ? h.result?.value : null;
      if (!h.ok || !Array.isArray(value) || value.length !== ask.length) positions.holders_error = h.ok ? 'holder answer did not match the request' : h.error;
      else ask.forEach((p, i) => {
        const info = value[i]?.data?.parsed?.info;
        if (info && info.mint === p.nft_mint && String(info.tokenAmount?.amount) === '1' && typeof info.owner === 'string') {
          p.holder = info.owner; p.holder_keypair = onCurve(info.owner);
        }
      });
    }
    return { ...parsed, positions };
  }

  // A Raydium concentrated-liquidity pool has no liquidity token either. Each provider holds a position over a price
  // range, and whoever holds the position's NFT can take it out. Nothing is locked inside the pool itself.
  // Three reads: the pool's own account; every position on it; then, in one read, what the pool's two token accounts
  // hold and whether the wallet that made the pool still holds the NFT of each of the biggest positions.
  // The public endpoint refuses the read that would find an NFT's holder from the NFT alone, so the pool's maker is
  // the only holder looked for. An NFT that is not in the maker's own account leaves the holder unknown.
  async function clmmPool(pool, mint, { holdersFor = 3, keep = 20 } = {}) {
    const r = await rpc('getAccountInfo', [pool, { encoding: 'base64', commitment: 'confirmed' }]);
    if (!r.ok) return { ok: false, error: r.error };
    const parsed = parseClmmPool(r.result?.value, mint);
    if (!parsed.ok) return parsed;

    // Only the first 97 bytes of each position are asked for: the NFT, the pool, the price range and the liquidity.
    let positions;
    const g = await rpc('getProgramAccounts', [RAYDIUM_CLMM_PROGRAM, { encoding: 'base64', commitment: 'confirmed',
      dataSlice: { offset: 0, length: 97 }, filters: [{ dataSize: 281 }, { memcmp: { offset: 41, bytes: pool } }] }]);
    if (!g.ok) positions = { ok: false, error: g.error };
    else if (!Array.isArray(g.result)) positions = { ok: false, error: 'position answer was not a list' };
    else {
      const moneyFirst = parsed.mint1 === mint; // the money is whichever of the pool's two tokens is not the one launched
      const all = [];
      for (const row of g.result) {
        const p = parseClmmPosition(row, pool);
        const a = p ? clmmAmounts(p.liquidity, p.tick_lower, p.tick_upper, parsed.sqrt_price_x64) : null;
        if (!a) { positions = { ok: false, error: p ? 'a position could not be sized' : 'a position could not be read' }; break; }
        all.push({ ...p, money: moneyFirst ? a.amount0 : a.amount1, token: moneyFirst ? a.amount1 : a.amount0 });
      }
      if (!positions) {
        all.sort((a, b) => b.money - a.money || (BigInt(b.liquidity) > BigInt(a.liquidity) ? 1 : BigInt(b.liquidity) < BigInt(a.liquidity) ? -1 : 0));
        positions = { ok: true, count: all.length, sum_money: all.reduce((s, p) => s + p.money, 0),
          sum_liquidity: all.reduce((s, p) => s + BigInt(p.liquidity), 0n).toString(),
          rows: all.slice(0, keep).map((p) => ({ ...p, holder: null, holder_keypair: null })), holders_error: null };
      }
    }

    const ask = positions.ok ? positions.rows.filter((p) => BigInt(p.liquidity) > 0n).slice(0, holdersFor) : [];
    let nftAccounts = [];
    try { nftAccounts = ask.flatMap((p) => [TOKEN_PROGRAM, TOKEN_2022_PROGRAM].map((program) => tokenAccountAddress(parsed.creator, p.nft_mint, program))); }
    catch { nftAccounts = null; }
    const asked = [...parsed.vaults, ...(nftAccounts ?? [])];
    const m = await rpc('getMultipleAccounts', [asked, { encoding: 'jsonParsed', commitment: 'confirmed' }]);
    const value = m.ok ? m.result?.value : null;
    if (!m.ok || !Array.isArray(value) || value.length !== asked.length) {
      const error = m.ok ? 'balance answer did not match the request' : m.error;
      if (positions.ok && ask.length) positions.holders_error = error;
      return { ...parsed, pool_balances: null, balances_error: error, positions };
    }
    // The pool's own token accounts. One we cannot parse is left empty, never read as zero.
    const balances = parsed.vaults.map((address, i) => {
      const info = value[i]?.data?.parsed?.info;
      const amount = Number(info?.tokenAmount?.uiAmountString);
      return { address, mint: typeof info?.mint === 'string' ? info.mint : null, amount: info && Number.isFinite(amount) ? amount : null };
    });
    if (nftAccounts === null) positions.holders_error = 'could not address the position accounts';
    else ask.forEach((p, i) => {
      for (const account of value.slice(2 + i * 2, 4 + i * 2)) {
        const info = account?.data?.parsed?.info;
        if (info && info.mint === p.nft_mint && info.owner === parsed.creator && String(info.tokenAmount?.amount) === '1') {
          p.holder = parsed.creator; p.holder_keypair = parsed.creator_keypair;
        }
      }
    });
    return { ...parsed, pool_balances: balances, balances_error: null, positions };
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
  //
  // `asOf` (seconds) is for a trace made some time after the launch: only transactions up to that moment count toward
  // the wallet's history, so it is judged as it stood then. `fetch` is how many transactions such a late trace lists,
  // since the wallet may have kept trading in between.
  async function firstFunder(wallet, longHistory = 1000, { asOf = null, fetch = longHistory } = {}) {
    const limit = Math.max(longHistory, fetch);
    const s = await rpc('getSignaturesForAddress', [wallet, { limit, commitment: 'confirmed' }]);
    if (!s.ok) return { ok: false, error: s.error };
    if (!Array.isArray(s.result)) return { ok: false, error: 'signature answer was not a list' };
    const n = s.result.length;
    // Every wallet we ask about has signed at least one transaction, so an empty list is a lagging node, not an answer.
    if (n === 0) return { ok: false, error: 'no transactions listed' };
    // A row with no time on it is counted: leaving it out could make a long history look short.
    const counted = asOf === null ? n : s.result.filter((x) => !Number.isFinite(x?.blockTime) || x.blockTime <= asOf).length;
    if (counted >= longHistory) return { ok: true, w: wallet, sigs: counted, long: true, funder: null, first_at: null };
    // The list came back full, so the wallet's first transaction is further back than we read.
    if (n >= limit) return { ok: false, error: 'history too long for a late trace' };
    const oldest = s.result[n - 1];
    if (typeof oldest?.signature !== 'string') return { ok: false, error: 'signature answer could not be read' };
    const read = (v) => rpc('getTransaction', [oldest.signature, { encoding: 'jsonParsed', maxSupportedTransactionVersion: v, commitment: 'confirmed' }]);
    let t = await read(TX_VERSION);
    // A newer transaction format than we asked for: the node's refusal names the version it wants. Ask once more with it.
    const wants = t.ok ? null : Number(/Transaction version \((\d+)\) is not supported/.exec(String(t.error))?.[1]);
    if (Number.isInteger(wants) && wants > TX_VERSION && wants <= 16) t = await read(wants);
    // A node that does not know the version we ask for refuses the request itself. Ask the old way once.
    else if (!t.ok && !Number.isInteger(wants) && /invalid param|maxSupportedTransactionVersion/i.test(String(t.error))) t = await read(0);
    if (!t.ok) return { ok: false, error: t.error };
    const payer = t.result?.transaction?.message?.accountKeys?.[0]?.pubkey;
    if (typeof payer !== 'string') return { ok: false, error: 'first transaction could not be read' };
    const at = Number.isFinite(oldest.blockTime) ? new Date(oldest.blockTime * 1000).toISOString() : null;
    // A wallet that paid for its own first transaction was funded some other way; we do not know by whom.
    return { ok: true, w: wallet, sigs: counted, long: false, funder: payer === wallet ? null : payer, first_at: at };
  }

  // Does a wallet have a long history? An exchange or a service pays for thousands of wallets, and that links nobody.
  async function historyLength(wallet, longHistory = 1000) {
    const s = await rpc('getSignaturesForAddress', [wallet, { limit: longHistory, commitment: 'confirmed' }]);
    if (!s.ok) return { ok: false, error: s.error };
    if (!Array.isArray(s.result)) return { ok: false, error: 'signature answer was not a list' };
    return { ok: true, w: wallet, sigs: s.result.length, long: s.result.length >= longHistory };
  }

  // What a pool holds now, for the watch: the pool's own count of its liquidity and the money on its money side.
  // One read for up to a hundred accounts. A PumpSwap pool needs two (the pool, and the token account that holds its
  // money); a Meteora DAMM v2 pool keeps both figures in its own account.
  //   items: [{ pool, dex, mint, quote_mint, vault }]   ->   Map pool -> { ok, lp, unowned, money_raw } or { ok: false, error }
  async function poolStates(items) {
    const out = new Map(), asked = [];
    for (const it of items) {
      if (typeof it?.pool !== 'string') continue;
      asked.push({ it, kind: 'pool', address: it.pool });
      if (it.dex === 'pumpswap' && typeof it.vault === 'string') asked.push({ it, kind: 'vault', address: it.vault });
    }
    const fail = (pool, error) => out.set(pool, { ok: false, error });
    for (let i = 0; i < asked.length; i += 100) {
      const group = asked.slice(i, i + 100);
      const r = await rpc('getMultipleAccounts', [group.map((g) => g.address), { encoding: 'base64', commitment: 'confirmed' }]);
      const value = r.ok ? r.result?.value : null;
      // The read itself failed: that is the node's trouble, and says nothing about any one pool.
      if (!r.ok || !Array.isArray(value) || value.length !== group.length) { for (const g of group) out.set(g.it.pool, { ok: false, error: r.ok ? 'pool answer did not match the request' : r.error, node: true }); continue; }
      group.forEach((g, k) => {
        const have = out.get(g.it.pool);
        if (have && have.ok === false) return; // one half already failed
        if (g.kind === 'vault') {
          const t = parseTokenAccount(value[k]);
          if (!t.ok || t.mint !== g.it.quote_mint) return fail(g.it.pool, t.ok ? 'the pool\'s money account holds another token' : t.error);
          out.set(g.it.pool, { ...(have ?? { ok: true }), money_raw: t.amount });
          return;
        }
        const p = g.it.dex === 'pumpswap' ? parsePumpswapPool(value[k], g.it.mint) : g.it.dex === 'meteora-damm-v2' ? parseDammV2Pool(value[k], g.it.mint) : { ok: false, error: 'not a venue the watch reads' };
        if (!p.ok) return fail(g.it.pool, p.error);
        if (g.it.dex === 'pumpswap') out.set(g.it.pool, { ...(have ?? { ok: true }), lp: p.lp_supply, unowned: '0' });
        else out.set(g.it.pool, { ok: true, lp: p.liquidity, unowned: p.unowned_liquidity, money_raw: p.amounts?.find((x) => x.mint === g.it.quote_mint)?.raw ?? null });
      });
    }
    // A PumpSwap pool read without its money account has only half an answer.
    for (const [pool, s] of out) if (s.ok && s.lp === undefined) fail(pool, 'the pool account was not in the answer');
    return out;
  }

  return { mintAccount, tokenBalances, accountKinds, pumpswapPool, dammV2Pool, clmmPool, lpState, firstFunder, historyLength, poolStates, rpc };
}

// The newest transaction format asked for by default. Version 1 transactions were on mainnet by 2026-12-03, and a read
// that asks for less is refused when a wallet's first transaction is one of them.
const TX_VERSION = 1;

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

// A token account, read raw: which token it holds, who owns it and how much. The first 72 bytes are the same for
// both token programs.
export function parseTokenAccount(value) {
  if (!value || typeof value !== 'object' || !Array.isArray(value.data) || typeof value.data[0] !== 'string') return { ok: false, error: 'no token account' };
  if (value.owner !== TOKEN_PROGRAM && value.owner !== TOKEN_2022_PROGRAM) return { ok: false, error: 'not a token account' };
  const buf = Buffer.from(value.data[0], 'base64');
  if (buf.length < 72) return { ok: false, error: 'token account is shorter than expected' };
  return { ok: true, mint: b58encode(buf.subarray(0, 32)), owner: b58encode(buf.subarray(32, 64)), amount: buf.readBigUInt64LE(64).toString() };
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

export const DAMM_V2_PROGRAM = 'cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG';
const DAMM_POOL_TAG = 'f19a6d0411b16dbc', DAMM_POSITION_TAG = 'aabc8fe47a40f7d0';
const DAMM_DEAD_LIQUIDITY = 100n << 64n;
const u128 = (buf, o) => buf.readBigUInt64LE(o) + (buf.readBigUInt64LE(o + 8) << 64n);

// Layout taken from the program's published source and checked against live pools on 2026-12-03: 8 bytes of tag,
// 160 of fee settings, the two tokens and the pool's two token accounts, then the liquidity figure at 360,
// the part of it locked for good at 552, the number of positions at 632, who made the pool at 648, and what the pool
// holds of each token at 680 and 688. The tag and one of the two tokens must match, or the layout is not trusted.
export function parseDammV2Pool(value, mint) {
  if (!value || typeof value !== 'object' || !Array.isArray(value.data) || typeof value.data[0] !== 'string') return { ok: false, error: 'no pool account' };
  if (value.owner !== DAMM_V2_PROGRAM) return { ok: false, error: 'not a Meteora DAMM v2 pool account' };
  const buf = Buffer.from(value.data[0], 'base64');
  if (buf.length < 704) return { ok: false, error: 'pool account is shorter than expected' };
  if (buf.subarray(0, 8).toString('hex') !== DAMM_POOL_TAG) return { ok: false, error: 'pool layout did not match' };
  const at = (o) => b58encode(buf.subarray(o, o + 32));
  const mintA = at(168), mintB = at(200), creator = at(648);
  if (mintA !== mint && mintB !== mint) return { ok: false, error: 'pool layout did not match' };
  const liquidity = u128(buf, 360), locked = u128(buf, 552);
  if (locked > liquidity) return { ok: false, error: 'pool layout did not match' };
  const tracked = buf[696] >= 1; // older pools do not keep their own count of what they hold
  return {
    ok: true, source: 'solana-rpc',
    // The address the pool names as its creator, which owns the first position. Whoever paid to open the pool chose it;
    // it did not have to sign. true: an ordinary wallet address. false: an address only a program can sign for.
    creator, creator_keypair: onCurve(creator),
    liquidity: liquidity.toString(), permanent_lock: locked.toString(), total_position: buf.readBigUInt64LE(632).toString(),
    // A pool that folds its fees back in (fee mode 2) keeps a fixed sliver of liquidity that belongs to no position
    // and can never be taken out. With everything else removed, that sliver is all the pool's figure shows.
    fee_mode: buf[484], unowned_liquidity: (buf[484] === 2 ? DAMM_DEAD_LIQUIDITY : 0n).toString(),
    amounts: tracked ? [{ mint: mintA, raw: buf.readBigUInt64LE(680).toString() }, { mint: mintB, raw: buf.readBigUInt64LE(688).toString() }] : null,
  };
}

// One row of the list of positions: the first 200 bytes of a position account.
// 8 bytes of tag, the pool, the NFT, 80 bytes of fee bookkeeping, then liquidity free to take out, on a timer, and locked for good.
export function parseDammV2Position(row, pool) {
  const data = row?.account?.data;
  if (typeof row?.pubkey !== 'string' || !Array.isArray(data) || typeof data[0] !== 'string' || row.account.owner !== DAMM_V2_PROGRAM) return null;
  const buf = Buffer.from(data[0], 'base64');
  if (buf.length < 200 || buf.subarray(0, 8).toString('hex') !== DAMM_POSITION_TAG) return null;
  if (b58encode(buf.subarray(8, 40)) !== pool) return null;
  return { position: row.pubkey, nft_mint: b58encode(buf.subarray(40, 72)),
    unlocked: u128(buf, 152).toString(), vested: u128(buf, 168).toString(), permanent: u128(buf, 184).toString() };
}

// The account a position's NFT is created in. Its address follows from the NFT.
export function dammNftAccount(nftMint) {
  return b58encode(findProgramAddress([Buffer.from('position_nft_account'), b58decode(nftMint)], b58decode(DAMM_V2_PROGRAM)));
}

export const RAYDIUM_CLMM_PROGRAM = 'CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK';
const CLMM_POOL_TAG = 'f7ede3f5d7c3de46', CLMM_POSITION_TAG = '466f967ee60f1975';

// Layout checked against five live pools on 2026-12-04: 8 bytes of tag, 1 bump, the fee settings' address, then the
// wallet that made the pool at 41 (it signed the creation of the one pool whose first transaction was read), the two
// tokens at 73 and 105, the pool's two token accounts at 137 and 169, both tokens' decimals at 233, the liquidity in
// range at 237, the square root of the price at 253 and the current tick at 269.
// The tag and one of the two tokens must match, or the layout is not trusted.
export function parseClmmPool(value, mint) {
  if (!value || typeof value !== 'object' || !Array.isArray(value.data) || typeof value.data[0] !== 'string') return { ok: false, error: 'no pool account' };
  if (value.owner !== RAYDIUM_CLMM_PROGRAM) return { ok: false, error: 'not a Raydium concentrated-liquidity pool account' };
  const buf = Buffer.from(value.data[0], 'base64');
  if (buf.length < 273) return { ok: false, error: 'pool account is shorter than expected' };
  if (buf.subarray(0, 8).toString('hex') !== CLMM_POOL_TAG) return { ok: false, error: 'pool layout did not match' };
  const at = (o) => b58encode(buf.subarray(o, o + 32));
  const creator = at(41), mint0 = at(73), mint1 = at(105);
  if ((mint0 !== mint && mint1 !== mint) || mint0 === mint1) return { ok: false, error: 'pool layout did not match' };
  const sqrtPrice = u128(buf, 253);
  if (sqrtPrice === 0n) return { ok: false, error: 'pool layout did not match' };
  return {
    ok: true, source: 'solana-rpc',
    creator, creator_keypair: onCurve(creator), // true: a wallet made this pool. false: a program did.
    mint0, mint1, vaults: [at(137), at(169)], decimals: [buf[233], buf[234]], tick_spacing: buf.readUInt16LE(235),
    liquidity: u128(buf, 237).toString(), // only what is in range at the current price, so zero does not mean empty
    sqrt_price_x64: sqrtPrice.toString(), tick: buf.readInt32LE(269),
  };
}

// One row of the list of positions: the first 97 bytes of a position account.
// 8 bytes of tag, 1 bump, the NFT, the pool, the two ends of the price range, then the liquidity.
export function parseClmmPosition(row, pool) {
  const data = row?.account?.data;
  if (typeof row?.pubkey !== 'string' || !Array.isArray(data) || typeof data[0] !== 'string' || row.account.owner !== RAYDIUM_CLMM_PROGRAM) return null;
  const buf = Buffer.from(data[0], 'base64');
  if (buf.length < 97 || buf.subarray(0, 8).toString('hex') !== CLMM_POSITION_TAG) return null;
  if (b58encode(buf.subarray(41, 73)) !== pool) return null;
  return { position: row.pubkey, nft_mint: b58encode(buf.subarray(9, 41)),
    tick_lower: buf.readInt32LE(73), tick_upper: buf.readInt32LE(77), liquidity: u128(buf, 81).toString() };
}

// What a position holds of each of the pool's two tokens at the pool's current price, in the tokens' smallest units.
// Below its range a position is all in the first token, above it all in the second, and inside it a mix.
// Ordinary floating-point numbers: good to about one part in a billion, which is plenty for a share of a pool.
export function clmmAmounts(liquidity, tickLower, tickUpper, sqrtPriceX64) {
  let L, p;
  try { L = Number(BigInt(liquidity)); p = Number(BigInt(sqrtPriceX64)) / 2 ** 64; } catch { return null; }
  if (!Number.isInteger(tickLower) || !Number.isInteger(tickUpper) || tickUpper <= tickLower) return null;
  const a = 1.0001 ** (tickLower / 2), b = 1.0001 ** (tickUpper / 2);
  if (!(L >= 0) || !(p > 0) || !Number.isFinite(a) || !Number.isFinite(b) || !(a > 0)) return null;
  if (p <= a) return { amount0: L * (1 / a - 1 / b), amount1: 0 };
  if (p >= b) return { amount0: 0, amount1: L * (b - a) };
  return { amount0: L * (1 / p - 1 / b), amount1: L * (p - a) };
}
