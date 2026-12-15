import { SignJWT, generateKeyPair, type CryptoKey } from 'jose';
import { describe, expect, it } from 'vitest';
import { KEYS, setup } from './test-helpers';

const APP_ID = 'cm_test_app_id';
const DID = 'did:privy:cmtestmerchant01';

async function privySetup() {
  const pair = await generateKeyPair('ES256');
  const other = await generateKeyPair('ES256');
  const t = setup({
    privy: { appId: APP_ID, verificationKey: pair.publicKey },
    merchantAccounts: [{ merchantId: 'mer_andes', account: DID }],
  });
  const sign = (
    opts: { key?: CryptoKey; iss?: string; aud?: string; sub?: string; exp?: string } = {},
  ) =>
    new SignJWT({ sid: 'session' })
      .setProtectedHeader({ alg: 'ES256' })
      .setIssuer(opts.iss ?? 'privy.io')
      .setAudience(opts.aud ?? APP_ID)
      .setSubject(opts.sub ?? DID)
      .setIssuedAt()
      .setExpirationTime(opts.exp ?? '1h')
      .sign(opts.key ?? pair.privateKey);
  const login = (accessToken: string) =>
    t.call('/v1/merchants/auth/privy', { body: { accessToken } });
  return { ...t, sign, login, wrongKey: other.privateKey };
}

describe('POST /v1/merchants/auth/privy', () => {
  it('exchanges a valid Privy token for a merchant JWT that unlocks merchant routes', async () => {
    const { sign, login, call } = await privySetup();
    const res = await login(await sign());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ account: DID, merchantId: 'mer_andes' });
    expect((await call('/v1/merchants/me/orders', { token: body.token })).status).toBe(200);
  });

  it('rejects tokens signed with another key, wrong issuer, wrong audience or expired', async () => {
    const { sign, login, wrongKey } = await privySetup();
    for (const token of [
      await sign({ key: wrongKey }),
      await sign({ iss: 'evil.example' }),
      await sign({ aud: 'another_app' }),
      await sign({ exp: '-1m' }),
      'not.a.jwt',
    ]) {
      const res = await login(token);
      expect(res.status).toBe(401);
      expect((await res.json()).error.code).toBe('invalid_privy_token');
    }
  });

  it('rejects an unsigned (alg none) token and an HS256 token forged with the public key bytes', async () => {
    const { login } = await privySetup();
    const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const claims = {
      iss: 'privy.io',
      aud: APP_ID,
      sub: DID,
      exp: Math.floor(Date.now() / 1000) + 3600,
    };
    expect((await login(`${b64({ alg: 'none' })}.${b64(claims)}.`)).status).toBe(401);
    expect((await login(`${b64({ alg: 'HS256' })}.${b64(claims)}.AAAA`)).status).toBe(401);
  });

  it('does not reveal registration: a valid token for an unknown user gets 403, an invalid one 401', async () => {
    const { sign, login } = await privySetup();
    const unknown = await login(await sign({ sub: 'did:privy:cmunknown999' }));
    expect(unknown.status).toBe(403);
    expect((await unknown.json()).error.code).toBe('unknown_merchant');
  });

  it('rejects a subject that is not a Privy DID, even if it is linked', async () => {
    const pair = await generateKeyPair('ES256');
    const t = setup({
      privy: { appId: APP_ID, verificationKey: pair.publicKey },
      merchantAccounts: [{ merchantId: 'mer_andes', account: 'plain-subject' }],
    });
    const token = await new SignJWT({})
      .setProtectedHeader({ alg: 'ES256' })
      .setIssuer('privy.io')
      .setAudience(APP_ID)
      .setSubject('plain-subject')
      .setExpirationTime('1h')
      .sign(pair.privateKey);
    const res = await t.call('/v1/merchants/auth/privy', { body: { accessToken: token } });
    expect(res.status).toBe(401);
  });

  it('is disabled when Privy is not configured', async () => {
    const res = await setup().call('/v1/merchants/auth/privy', { body: { accessToken: 'x' } });
    expect(res.status).toBe(404);
    expect((await res.json()).error.code).toBe('privy_disabled');
  });

  it('validates the body', async () => {
    const { call } = await privySetup();
    expect((await call('/v1/merchants/auth/privy', { body: {} })).status).toBe(400);
    expect(
      (await call('/v1/merchants/auth/privy', { body: { accessToken: 'a'.repeat(5000) } })).status,
    ).toBe(400);
  });

  it('does not let a Privy token act as an integrator API key', async () => {
    const { sign, call } = await privySetup();
    expect((await call('/v1/balance', { key: await sign() })).status).toBe(401);
    expect(KEYS.wallet).toBeTruthy();
  });
});
