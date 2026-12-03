// Made-up data shaped like the API's answers. No real token, wallet or price appears here.
import { CONFIG } from '../src/config.mjs';

export const SOL = 'So11111111111111111111111111111111111111112';
export const MINT = 'MintAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
export const POOL = 'PoolAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
export const CREATED = '2026-12-03T10:00:00Z';
export const SUPPLY = 1_000_000_000;
export const cfg = structuredClone(CONFIG);

const wallet = (i) => `Wallet${String(i).padStart(2, '0')}`;
let txn = 0;

// base: token amount, sol: quote amount, atSec: seconds after the pool was created
export const buy = (i, base, sol, atSec = 10) => ({
  t: new Date(Date.parse(CREATED) + atSec * 1000).toISOString(), w: typeof i === 'string' ? i : wallet(i), kind: 'buy',
  from: SOL, to: MINT, fa: String(sol), ta: String(base), usd: String(sol * 150), tx: `tx${++txn}`,
});
export const sell = (i, base, sol, atSec = 120) => ({
  t: new Date(Date.parse(CREATED) + atSec * 1000).toISOString(), w: typeof i === 'string' ? i : wallet(i), kind: 'sell',
  from: MINT, to: SOL, fa: String(base), ta: String(sol), usd: String(sol * 150), tx: `tx${++txn}`,
});

// Balances for the wallets that bought in `rows`; `sold` lists wallets whose balance is now zero.
export function holding(rows, sold = []) {
  const m = new Map();
  for (const r of rows) if (r.to === MINT) m.set(r.w, (m.get(r.w) ?? 0) + Number(r.ta));
  return [...m.entries()].map(([w, amount]) => ({ w, balance: sold.includes(w) ? 0 : amount }));
}

export function packet({ first = [], sold = [], over = {} } = {}) {
  const base = {
    v: 1, stage: 't0', at: '2026-12-03T10:03:00Z',
    pool: { address: POOL, mint: MINT, quote_mint: SOL, dex: 'pumpswap', name: 'SAMPLE / SOL', created_at: CREATED },
    pool_data: { quote_token_balance: '100', quote_token_price_usd: '150', quote_token_liquidity_usd: '15000', fdv_usd: '60000',
      base_token_price_usd: '0.00006', reserve_in_usd: '30000' },
    token_info: { developer_address: 'CreatorWallet', developer_holding_percentage: '0', mint_authority: 'no', freeze_authority: 'no',
      gt_score: 40, holders: { count: 300, distribution_percentage: { top_10: '45.0' } } },
    top_holders: { holders: [] },
    // By default: a wallet made the pool, no bonding curve is listed, and every liquidity token is burned.
    token_pools: { ok: true, pools: [{ address: POOL, dex: 'pumpswap', created_at: CREATED }] },
    pumpswap: { ok: true, index: 1, creator: 'MakerWallet', creator_keypair: true, lp_mint: 'LpMint', lp_supply: '1000000', coin_creator: null },
    lp: { ok: true, mint_supply: '0', holder: 'MakerWallet', holder_balance: '0', pool_balances: [{ mint: SOL, amount: 100 }, { mint: MINT, amount: 900_000_000 }] },
    trades: { first: { from: 0, to: 60, pages: 1, truncated: false, error: null, rows: first } },
    // By default every early buyer still holds exactly what they bought.
    cohort_balances: { ok: true, wallets: holding(first, sold) },
    mint_account: { ok: true, source: 'solana-rpc', program: 'token', decimals: 6, supply: SUPPLY, mint_authority: null, freeze_authority: null,
      extensions: [], hostile_extensions: [] },
    // By default the creator and the six biggest early buyers were each paid for by a different wallet, and the name is new.
    funding: { skipped: null, maker: { w: 'MakerWallet', sigs: 30, long: false, funder: 'MakerPayer', funder_long: false },
      wallets: [...new Set(['CreatorWallet', ...holding(first).sort((a, b) => b.balance - a.balance).slice(0, 6).map((x) => x.w)])]
        .map((w) => ({ w, sigs: 12, long: false, funder: `Payer-of-${w}`, roles: [w === 'CreatorWallet' ? 'creator' : 'early-buyer'] })) },
    // The record goes back further than the day before this launch, so "none found" covers the whole window.
    name_record: { name: 'SAMPLE / SOL', key: 'sample', window_hours: 24, window_start: '2026-12-02T10:00:00Z', earlier: 0, recent: 0, first_at: null, record_since: '2026-12-01T00:00:00.000Z', pools_in_record: 400, passes_in_window: 720, longest_gap_min: 2, max_gap_min: 15 },
    errors: {},
  };
  return { ...base, ...over };
}

// Twelve ordinary buyers of different sizes who together take 6% of the supply.
export const crowd = () => Array.from({ length: 12 }, (_, i) => buy(i + 1, 5_000_000, 0.31 + i * 0.07, 5 + i * 4));

export function memoryDbClock(start = Date.parse('2026-12-03T10:03:00Z')) {
  let t = start;
  return { now: () => t, advance: (ms) => { t += ms; }, sleep: async (ms) => { t += ms; } };
}
