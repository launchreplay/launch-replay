import { test } from 'node:test';
import assert from 'node:assert/strict';
import { b58decode, b58encode, isOnCurve, tokenAccountAddress, TOKEN_PROGRAM, TOKEN_2022_PROGRAM, ASSOCIATED_TOKEN_PROGRAM } from '../src/ata.mjs';

const SYSTEM = '11111111111111111111111111111111';
const WSOL = 'So11111111111111111111111111111111111111112';

test('base58 round-trips, including leading zero bytes', () => {
  for (const a of [SYSTEM, WSOL, TOKEN_PROGRAM, TOKEN_2022_PROGRAM, ASSOCIATED_TOKEN_PROGRAM]) assert.equal(b58encode(b58decode(a)), a);
  assert.throws(() => b58decode('not base58 0OIl'));
});

test('a derived token account address is never a point on the curve', () => {
  for (const program of [TOKEN_PROGRAM, TOKEN_2022_PROGRAM]) {
    const addr = tokenAccountAddress(SYSTEM, WSOL, program);
    assert.equal(isOnCurve(b58decode(addr)), false);
    assert.equal(b58decode(addr).length, 32);
  }
  assert.notEqual(tokenAccountAddress(SYSTEM, WSOL, TOKEN_PROGRAM), tokenAccountAddress(SYSTEM, WSOL, TOKEN_2022_PROGRAM));
});

test('the curve test accepts a known point and rejects a non-point', () => {
  const basePoint = new Uint8Array(32).fill(0x66); basePoint[0] = 0x58; // the ed25519 base point, y = 4/5
  assert.equal(isOnCurve(basePoint), true);
  const two = new Uint8Array(32); two[0] = 2; // y = 2 has no matching x
  assert.equal(isOnCurve(two), false);
});
