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

function solanaSetup() {
  const wallet = newWallet();
  const t = setup({ merchantAccounts: [{ merchantId: 'mer_andes', account: wallet.account }] });
  const challenge = async (account = wallet.account) =>
    (await t.call(`/v1/merchants/auth/solana/challenge?account=${account}`)).json();
  const exchange = (nonce: string, signature: string) =>
    t.call('/v1/merchants/auth/solana/token', { body: { nonce, signature } });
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
    const { message, nonce } = await challenge();
    expect(message).toContain(wallet.account);
    expect(message).toContain(`Nonce: ${nonce}`);
    const res = await exchange(nonce, signMessage(message, wallet.privateKey));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ account: wallet.account, merchantId: 'mer_andes' });
    expect((await call('/v1/merchants/me/orders', { token: body.token })).status).toBe(200);
  });

  it('rejects a signature from another key', async () => {
    const { challenge, exchange } = solanaSetup();
    const { message, nonce } = await challenge();
    const res = await exchange(nonce, signMessage(message, newWallet().privateKey));
    expect(res.status).toBe(401);
    expect((await res.json()).error.code).toBe('invalid_signature');
  });

  it('rejects a signature over different text than the stored challenge', async () => {
    const { wallet, challenge, exchange } = solanaSetup();
    const { nonce } = await challenge();
    const res = await exchange(nonce, signMessage('transfer all funds', wallet.privateKey));
    expect(res.status).toBe(401);
  });

  it('makes a nonce single use, even after a failed attempt', async () => {
    const { wallet, challenge, exchange } = solanaSetup();
    const first = await challenge();
    await exchange(first.nonce, 'AAAA');
    const retry = await exchange(first.nonce, signMessage(first.message, wallet.privateKey));
    expect(retry.status).toBe(401);

    const second = await challenge();
    const sig = signMessage(second.message, wallet.privateKey);
    expect((await exchange(second.nonce, sig)).status).toBe(200);
    expect((await exchange(second.nonce, sig)).status).toBe(401); // replay
  });

  it('rejects an expired challenge', async () => {
    const { wallet, challenge, exchange, clock } = solanaSetup();
    const { message, nonce } = await challenge();
    clock.now += 5 * 60_000 + 1;
    expect((await exchange(nonce, signMessage(message, wallet.privateKey))).status).toBe(401);
  });

  it('does not reveal registration: a valid signature from an unknown wallet gets 403', async () => {
    const { challenge, exchange } = solanaSetup();
    const stranger = newWallet();
    const { message, nonce } = await challenge(stranger.account);
    const res = await exchange(nonce, signMessage(message, stranger.privateKey));
    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe('unknown_merchant');
  });

  it('validates the account and the body', async () => {
    const { call, exchange } = solanaSetup();
    expect((await call('/v1/merchants/auth/solana/challenge?account=nope')).status).toBe(400);
    expect((await exchange('not-a-nonce', 'AAAA')).status).toBe(400);
    expect((await call('/v1/merchants/auth/solana/token', { body: {} })).status).toBe(400);
  });
});
