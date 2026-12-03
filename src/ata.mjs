// Works out the address of a wallet's token account for a given token (its "associated token account").
// With that address, one Solana read returns the real balances of up to 100 wallets at once.
// No dependencies: base58, SHA-256 and the ed25519 curve test are all done here.
import { createHash } from 'node:crypto';

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const INDEX = new Map([...ALPHABET].map((c, i) => [c, BigInt(i)]));

export const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const TOKEN_2022_PROGRAM = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
export const ASSOCIATED_TOKEN_PROGRAM = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';

export function b58decode(str, length = 32) {
  let n = 0n;
  for (const c of str) {
    const v = INDEX.get(c);
    if (v === undefined) throw new Error('not a base58 string');
    n = n * 58n + v;
  }
  const out = new Uint8Array(length);
  for (let i = length - 1; i >= 0; i--) { out[i] = Number(n & 0xffn); n >>= 8n; }
  if (n !== 0n) throw new Error('address is longer than expected');
  return out;
}

export function b58encode(bytes) {
  let n = 0n;
  for (const b of bytes) n = (n << 8n) | BigInt(b);
  let s = '';
  while (n > 0n) { s = ALPHABET[Number(n % 58n)] + s; n /= 58n; }
  for (const b of bytes) { if (b !== 0) break; s = '1' + s; }
  return s;
}

const P = 2n ** 255n - 19n;
const D = 37095705934669439343138083508754565189542113879843219016388785533085940283555n;
const mod = (a) => ((a % P) + P) % P;
function pow(base, exp) {
  let r = 1n, b = mod(base), e = exp;
  while (e > 0n) { if (e & 1n) r = (r * b) % P; b = (b * b) % P; e >>= 1n; }
  return r;
}

// True when the 32 bytes are a valid point on the ed25519 curve. A derived address must NOT be one.
export function isOnCurve(bytes) {
  let y = 0n;
  for (let i = 31; i >= 0; i--) y = (y << 8n) | BigInt(i === 31 ? bytes[i] & 0x7f : bytes[i]);
  const sign = (bytes[31] & 0x80) !== 0;
  if (y >= P) return false;
  const y2 = (y * y) % P;
  const u = mod(y2 - 1n), v = mod(D * y2 + 1n);
  const v3 = (((v * v) % P) * v) % P, v7 = (((v3 * v3) % P) * v) % P;
  const x = (((u * v3) % P) * pow((u * v7) % P, (P - 5n) / 8n)) % P;
  const vx2 = (((v * x) % P) * x) % P;
  if (vx2 !== u && vx2 !== mod(-u)) return false;
  if (u === 0n && sign) return false; // x would be zero, which has no negative
  return true;
}

export function findProgramAddress(seeds, programId) {
  for (let bump = 255; bump >= 0; bump--) {
    const h = createHash('sha256');
    for (const s of seeds) h.update(s);
    h.update(Uint8Array.of(bump)).update(programId).update('ProgramDerivedAddress');
    const out = new Uint8Array(h.digest());
    if (!isOnCurve(out)) return out;
  }
  throw new Error('no address found');
}

export function tokenAccountAddress(owner, mint, tokenProgram = TOKEN_PROGRAM) {
  return b58encode(findProgramAddress([b58decode(owner), b58decode(tokenProgram), b58decode(mint)], b58decode(ASSOCIATED_TOKEN_PROGRAM)));
}
