import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { base58Decode, isSolanaAccount } from './auth';
import { setup } from './test-helpers';

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

function base58Encode(bytes: Uint8Array): string {
  let n = BigInt('0x' + Buffer.from(bytes).toString('hex'));
  let out = '';
  while (n > 0n) {
    out = B58[Number(n % 58n)] + out;
    n /= 58n;
  }
  const zeros = bytes.findIndex((b) => b !== 0);
  return '1'.repeat(zeros < 0 ? bytes.length : zeros) + out;
}

function newWallet() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
  return { account: base58Encode(raw), privateKey };
}

const signMessage = (message: string, key: KeyObject) =>
  sign(null, Buffer.from(message, 'utf8'), key).toString('base64');

function solanaSetup(overrides: Parameters<typeof setup>[0] = {}) {
  const wallet = newWallet();
  const t = setup({
    ...overrides,
    merchantAccounts: [{ merchantId: 'mer_andes', account: wallet.account }],
  });
  const challenge = async (account = wallet.account) =>
    (await t.call(`/v1/merchants/auth/solana/challenge?account=${account}`)).json();
  const exchange = (challenge: string, signature: string) =>
    t.call('/v1/merchants/auth/solana/token', { body: { challenge, signature } });
  return { ...t, wallet, challenge, exchange };
}

describe('base58 helpers', () => {
  it('round-trips a 32-byte key and rejects bad input', () => {
    const { account } = newWallet();
    expect(isSolanaAccount(account)).toBe(true);
    expect(base58Decode(account)).toHaveLength(32);
    expect(isSolanaAccount('0OIl' + account.slice(4))).toBe(false); // not in the alphabet
    expect(isSolanaAccount('short')).toBe(false);
    expect(isSolanaAccount('G'.repeat(56))).toBe(false); // Stellar-length string
  });
});

describe('Solana message sign-in', () => {
  it('exchanges a valid signature for a merchant JWT that unlocks merchant routes', async () => {
    const { wallet, challenge, exchange, call } = solanaSetup();
    const { message, challenge: ch } = await challenge();
    expect(message).toContain(wallet.account);
    expect(message).toContain(`Nonce: ${ch.split('.')[2]}`);
    const res = await exchange(ch, signMessage(message, wallet.privateKey));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ account: wallet.account, merchantId: 'mer_andes' });
    expect((await call('/v1/merchants/me/orders', { token: body.token })).status).toBe(200);
  });

  it('rejects a signature from another key', async () => {
    const { challenge, exchange } = solanaSetup();
    const { message, challenge: ch } = await challenge();
    const res = await exchange(ch, signMessage(message, newWallet().privateKey));
    expect(res.status).toBe(401);
    expect((await res.json()).error.code).toBe('invalid_signature');
  });

  it('rejects a signature over different text than the stored challenge', async () => {
    const { wallet, challenge, exchange } = solanaSetup();
    const { challenge: ch } = await challenge();
    const res = await exchange(ch, signMessage('transfer all funds', wallet.privateKey));
    expect(res.status).toBe(401);
  });

  it('gives one session when the same challenge is exchanged concurrently', async () => {
    const { wallet, challenge, exchange } = solanaSetup();
    const { message, challenge: ch } = await challenge();
    const signature = signMessage(message, wallet.privateKey);
    const results = await Promise.all(Array.from({ length: 3 }, () => exchange(ch, signature)));
    expect(results.map((r) => r.status).sort()).toEqual([200, 401, 401]);
  });

  it('makes a challenge single use once it produced a session', async () => {
    const { wallet, challenge, exchange } = solanaSetup();
    const first = await challenge();
    const sig = signMessage(first.message, wallet.privateKey);
    expect((await exchange(first.challenge, 'AAAA')).status).toBe(401); // bad signature does not burn it
    expect((await exchange(first.challenge, sig)).status).toBe(200);
    expect((await exchange(first.challenge, sig)).status).toBe(401); // replay
  });

  it('rejects a tampered challenge (account, time or nonce changed)', async () => {
    const { wallet, challenge, exchange, clock } = solanaSetup();
    const { message, challenge: ch } = await challenge();
    const sig = signMessage(message, wallet.privateKey);
    const [account, issuedAt, nonce, mac] = ch.split('.');
    const other = newWallet().account;
    clock.now += 60_000;
    for (const forged of [
      [other, issuedAt, nonce, mac],
      [account, String(Number(issuedAt) + 60_000), nonce, mac],
      [account, issuedAt, 'f'.repeat(32), mac],
      [account, issuedAt, nonce, '0'.repeat(64)],
    ])
      expect((await exchange(forged.join('.'), sig)).status).toBe(401);
  });

  it('cannot be locked out by a flood of challenges for unregistered accounts', async () => {
    // Rate limit lifted so the flood reaches the challenge route: the old global cap was 10,000 pending challenges.
    const { wallet, challenge, exchange, app } = solanaSetup({
      authRateLimit: { limit: Number.MAX_SAFE_INTEGER, windowMs: 60_000 },
    });
    const attacker = newWallet().account;
    for (let i = 0; i < 10_001; i++) {
      const res = await app.request(`/v1/merchants/auth/solana/challenge?account=${attacker}`);
      expect(res.status).toBe(200);
    }
    const { message, challenge: ch } = await challenge();
    expect((await exchange(ch, signMessage(message, wallet.privateKey))).status).toBe(200);
  }, 60_000);

  it('rate limits the public sign-in routes per client', async () => {
    const t = setup({ authRateLimit: { limit: 3, windowMs: 60_000 } });
    const account = newWallet().account;
    const hit = () => t.call(`/v1/merchants/auth/solana/challenge?account=${account}`);
    for (let i = 0; i < 3; i++) expect((await hit()).status).toBe(200);
    const limited = await hit();
    expect(limited.status).toBe(429);
    expect((await limited.json()).error.code).toBe('rate_limited');
  });

  it('rejects an expired challenge', async () => {
    const { wallet, challenge, exchange, clock } = solanaSetup();
    const { message, challenge: ch } = await challenge();
    clock.now += 5 * 60_000;
    expect((await exchange(ch, signMessage(message, wallet.privateKey))).status).toBe(401);
  });

  it('does not reveal registration: a valid signature from an unknown wallet gets 403', async () => {
    const { challenge, exchange } = solanaSetup();
    const stranger = newWallet();
    const { message, challenge: ch } = await challenge(stranger.account);
    const res = await exchange(ch, signMessage(message, stranger.privateKey));
    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe('unknown_merchant');
  });

  it('validates the account and the body', async () => {
    const { call, exchange } = solanaSetup();
    expect((await call('/v1/merchants/auth/solana/challenge?account=nope')).status).toBe(400);
    expect((await exchange('not-a-challenge', 'AAAA')).status).toBe(400);
    expect((await call('/v1/merchants/auth/solana/token', { body: {} })).status).toBe(400);
  });
});
