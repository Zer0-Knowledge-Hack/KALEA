import { describe, expect, it } from 'vitest';
import {
  STELLAR_NETWORK_PASSPHRASE,
  createStellarAdapter,
  createStellarKeypair,
} from '@kalea/chain-stellar';
import { createChainRegistry, type WalletAuthPort } from '@kalea/settlement';
import { formatAccountRef, type ChainId } from '@kalea/shared';
import { SignJWT, decodeJwt } from 'jose';
import { seedOf } from './app';
import { env } from './env';
import { createMemoryPersistence } from './persistence/memory.js';
import { KEYS, T0, buyBo, sellBo, setup } from './test-helpers';

const SOLANA_DEVNET: ChainId = 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1';

function mockSolanaAuth(): WalletAuthPort {
  return {
    chain: SOLANA_DEVNET,
    isValidAccount: (account) => account.startsWith(`${SOLANA_DEVNET}:`),
    createChallenge: async (account) => ({
      chain: SOLANA_DEVNET,
      account,
      message: `challenge:${account}`,
      expiresAt: '2026-11-08T12:05:00.000Z',
    }),
    verifyChallenge: async (signed) =>
      signed.account ?? formatAccountRef(SOLANA_DEVNET, signed.signedMessage),
  };
}

const DAY = 24 * 60 * 60_000;

async function withOrder(body: object = buyBo, ctx = setup()) {
  const { order } = await (await ctx.placeOrder({ ...body })).json();
  const { token } = await (await ctx.merchantLogin()).json();
  const asMerchant = (type: string) =>
    ctx.call(`/v1/orders/${order.id}/events`, { token, body: { type } });
  const asIntegrator = (type: string) =>
    ctx.call(`/v1/orders/${order.id}/events`, { key: KEYS.wallet, body: { type } });
  return { ...ctx, order, token, asMerchant, asIntegrator };
}

describe('merchant SEP-10 auth', () => {
  it('issues a merchant JWT whose subject is a CAIP-10 AccountRef', async () => {
    const { merchantLogin, merchantKp } = setup();
    const res = await merchantLogin();
    const body = await res.json();
    const expectedSub = `stellar:testnet:${merchantKp.publicKey}`;
    expect(res.status).toBe(200);
    expect(body).toMatchObject({ account: expectedSub, merchantId: 'mer_andes' });
    expect(decodeJwt(body.token)).toMatchObject({ sub: expectedSub, role: 'merchant' });
  });

  it('returns the network passphrase with the challenge so wallets sign on the right network', async () => {
    const { app, merchantKp } = setup();
    const res = await app.request(`/v1/merchants/auth/challenge?account=${merchantKp.publicKey}`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      networkPassphrase: STELLAR_NETWORK_PASSPHRASE['stellar:testnet'],
      chain: 'stellar:testnet',
    });
  });

  it('rejects a raw G... JWT subject like any other invalid subject', async () => {
    const { call, merchantKp } = setup();
    const rawToken = await new SignJWT({ role: 'merchant' })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(merchantKp.publicKey)
      .setIssuer(env.homeDomain)
      .setIssuedAt()
      .setExpirationTime('1h')
      .sign(env.jwtSecret);
    const res = await call('/v1/merchants/me/orders', { token: rawToken });
    expect(res.status).toBe(401);
    expect((await res.json()).error.code).toBe('invalid_token');
  });

  it('rejects invalid accounts, unknown merchants, wrong signers and missing transactions', async () => {
    const { app, merchantLogin } = setup();
    expect((await app.request('/v1/merchants/auth/challenge?account=nope')).status).toBe(400);
    const unknown = await merchantLogin(createStellarKeypair());
    expect(unknown.status).toBe(403);
    expect((await unknown.json()).error.code).toBe('unknown_merchant');
    const kp = createStellarKeypair();
    expect((await merchantLogin(undefined, kp)).status).toBe(401);
    const missing = await app.request('/v1/merchants/auth/token', {
      method: 'POST',
      body: JSON.stringify({}),
    });
    expect(missing.status).toBe(400);
  });

  it('keeps merchant and integrator credentials separate', async () => {
    const ctx = setup();
    const { token } = await (await ctx.merchantLogin()).json();
    expect((await ctx.call('/v1/balance', { token })).status).toBe(401);
    expect((await ctx.call('/v1/merchants/me/orders', { key: KEYS.wallet })).status).toBe(401);
  });

  it('links one CAIP-10 account per chain to the same merchantId via WalletAuthPort', async () => {
    const stellarKp = createStellarKeypair();
    const solAccount = formatAccountRef(
      SOLANA_DEVNET,
      'So1anaMerchant11111111111111111111111111111',
    );
    const chainRegistry = createChainRegistry([
      createStellarAdapter({ chain: 'stellar:testnet', homeDomain: 'localhost' }),
      { chain: SOLANA_DEVNET, walletAuth: mockSolanaAuth() },
    ]);
    const ctx = setup({
      chainRegistry,
      merchantAccounts: [
        {
          merchantId: 'mer_andes',
          account: formatAccountRef('stellar:testnet', stellarKp.publicKey),
        },
        { merchantId: 'mer_andes', account: solAccount },
      ],
    });

    const stellarRes = await (await ctx.merchantLogin(stellarKp)).json();
    expect(stellarRes.merchantId).toBe('mer_andes');

    const solChallenge = await ctx.app.request(
      `/v1/merchants/auth/challenge?account=${encodeURIComponent(solAccount)}`,
    );
    expect(solChallenge.status).toBe(200);
    const { transaction } = await solChallenge.json();
    const solTokenRes = await ctx.call('/v1/merchants/auth/token', {
      body: { chain: SOLANA_DEVNET, account: solAccount, transaction },
    });
    expect(solTokenRes.status).toBe(200);
    expect(await solTokenRes.json()).toMatchObject({
      account: solAccount,
      merchantId: 'mer_andes',
    });
  });

  it('rejects duplicate CAIP-10 accounts for the same merchant and chain', () => {
    const kp1 = createStellarKeypair();
    const kp2 = createStellarKeypair();
    expect(() =>
      setup({
        merchantAccounts: [
          { merchantId: 'mer_andes', account: formatAccountRef('stellar:testnet', kp1.publicKey) },
          { merchantId: 'mer_andes', account: formatAccountRef('stellar:testnet', kp2.publicKey) },
        ],
      }),
    ).toThrow(/Duplicate merchant account/);
  });

  it('starts with a Stellar, a Solana and a Privy entry for the same merchant', async () => {
    const stellarKp = createStellarKeypair();
    const ctx = setup({
      merchantAccounts: [
        { merchantId: 'mer_andes', account: stellarKp.publicKey },
        { merchantId: 'mer_andes', account: 'So11111111111111111111111111111111111111112' },
        { merchantId: 'mer_andes', account: 'did:privy:abc123' },
      ],
    });
    const res = await ctx.merchantLogin(stellarKp);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ merchantId: 'mer_andes' });
  });

  it('still rejects two raw Stellar accounts, or one Privy id linked twice', () => {
    expect(() =>
      setup({
        merchantAccounts: [
          { merchantId: 'mer_andes', account: createStellarKeypair().publicKey },
          { merchantId: 'mer_andes', account: createStellarKeypair().publicKey },
        ],
      }),
    ).toThrow(/Duplicate merchant account/);
    expect(() =>
      setup({
        merchantAccounts: [
          { merchantId: 'mer_andes', account: 'did:privy:abc123' },
          { merchantId: 'mer_other', account: 'did:privy:abc123' },
        ],
      }),
    ).toThrow(/Duplicate merchant link/);
  });
});

describe('buy lifecycle simulation', () => {
  it('runs created -> escrow_locked -> fiat_sent -> released with the right actors', async () => {
    const { asMerchant, asIntegrator } = await withOrder();
    const locked = await (await asMerchant('escrow_locked')).json();
    expect(locked.order).toMatchObject({
      status: 'escrow_locked',
      escrowId: expect.stringMatching(/^sim_/),
      paymentDeadline: new Date(T0 + 300_000).toISOString(),
    });
    expect((await (await asIntegrator('fiat_sent')).json()).order.status).toBe('fiat_sent');
    const released = await (await asMerchant('released')).json();
    expect(released.order.status).toBe('released');
    expect(released.order.chain).toBe('stellar:testnet');
  });

  it('forbids the wrong actor and invalid transitions', async () => {
    const { asMerchant, asIntegrator } = await withOrder();
    const wrongActor = await asIntegrator('escrow_locked');
    expect(wrongActor.status).toBe(403);
    expect((await wrongActor.json()).error.code).toBe('forbidden_actor');
    const skip = await asMerchant('released');
    expect(skip.status).toBe(409);
    expect((await skip.json()).error.code).toBe('invalid_transition');
  });

  it('treats a repeated transition as an idempotent retry', async () => {
    const { asMerchant } = await withOrder();
    const first = await (await asMerchant('escrow_locked')).json();
    const retry = await asMerchant('escrow_locked');
    expect(retry.status).toBe(200);
    expect((await retry.json()).order).toEqual(first.order);
  });

  it('debits the integrator fee and credits a 7-day locked merchant reward on release', async () => {
    const { call, clock, token, asMerchant, asIntegrator } = await withOrder();
    await asMerchant('escrow_locked');
    await asIntegrator('fiat_sent');
    await asMerchant('released');

    const balance = await (await call('/v1/balance', { key: KEYS.wallet })).json();
    expect(balance).toMatchObject({
      balanceUsdc: 4999.7,
      reservedUsdc: 0,
      availableUsdc: 4999.7,
      feesPaidUsdc: 0.3,
      releasedOrders: 1,
    });

    const vault = await (await call('/v1/merchants/me/rewards', { token })).json();
    expect(vault.rewards).toEqual([
      expect.objectContaining({
        amountUsdc: 1.5,
        releasedAt: new Date(T0).toISOString(),
        unlockAt: new Date(T0 + 7 * DAY).toISOString(),
      }),
    ]);
    expect(vault).toMatchObject({ lockedUsdc: 1.5, unlockedUsdc: 0, pendingUsdc: 0 });
    clock.now = T0 + 7 * DAY;
    expect(await (await call('/v1/merchants/me/rewards', { token })).json()).toMatchObject({
      lockedUsdc: 0,
      unlockedUsdc: 1.5,
    });
  });

  it('shows a deferred reward separately as pending, not locked or unlocked', async () => {
    const persistence = createMemoryPersistence();
    const ctx = setup({ persistence });
    await persistence.seed(
      seedOf({
        integratorKeys: [],
        merchantAccounts: [{ merchantId: 'mer_andes', account: ctx.merchantKp.publicKey }],
      }),
    );
    const { token } = await (await ctx.merchantLogin()).json();
    await persistence.ledger.addDeferredPayout({
      orderId: 'ord_pending',
      merchantId: 'mer_andes',
      kind: 'reward',
      amountUsdc: 1.5,
      deferredAt: new Date(T0).toISOString(),
    });
    await persistence.ledger.addReward({
      merchantId: 'mer_andes',
      orderId: 'ord_credited',
      amountUsdc: 2,
      releasedAt: new Date(T0).toISOString(),
      unlockAt: new Date(T0 + 7 * DAY).toISOString(),
    });
    const vault = await (await ctx.call('/v1/merchants/me/rewards', { token })).json();
    expect(vault).toMatchObject({ lockedUsdc: 2, unlockedUsdc: 0, pendingUsdc: 1.5 });
    expect(vault.rewards).toHaveLength(1);
    expect(vault.rewards[0].orderId).toBe('ord_credited');
  });

  it('reserves the fee of open orders without debiting it', async () => {
    const { call } = await withOrder();
    const balance = await (await call('/v1/balance', { key: KEYS.wallet })).json();
    expect(balance).toMatchObject({
      balanceUsdc: 5000,
      reservedUsdc: 0.3,
      availableUsdc: 4999.7,
      feesPaidUsdc: 0,
    });
  });
});

describe('sell lifecycle simulation', () => {
  it('lets the integrator lock and confirm and the merchant mark fiat sent', async () => {
    const { asMerchant, asIntegrator } = await withOrder(sellBo);
    expect((await asMerchant('escrow_locked')).status).toBe(403);
    expect((await asIntegrator('escrow_locked')).status).toBe(200);
    expect((await asIntegrator('fiat_sent')).status).toBe(403);
    expect((await asMerchant('fiat_sent')).status).toBe(200);
    expect((await (await asIntegrator('released')).json()).order.status).toBe('released');
  });

  it('allows either party to dispute after fiat is sent but not to resolve the dispute', async () => {
    const { asMerchant, asIntegrator } = await withOrder(sellBo);
    await asIntegrator('escrow_locked');
    await asMerchant('fiat_sent');
    expect((await (await asMerchant('disputed')).json()).order.status).toBe('disputed');
    expect((await asIntegrator('released')).status).toBe(403);
  });
});

describe('cancellation and scoping', () => {
  it('cancels before fiat is sent and refuses afterwards', async () => {
    const first = await withOrder();
    const cancelled = await first.call(`/v1/orders/${first.order.id}/cancel`, {
      key: KEYS.wallet,
      body: {},
    });
    expect((await cancelled.json()).order.status).toBe('cancelled');

    const second = await withOrder();
    await second.asMerchant('escrow_locked');
    await second.asIntegrator('fiat_sent');
    const late = await second.call(`/v1/orders/${second.order.id}/cancel`, {
      key: KEYS.wallet,
      body: {},
    });
    expect(late.status).toBe(409);
    expect((await late.json()).error.code).toBe('invalid_transition');
  });

  it('hides orders from other integrators and other merchants', async () => {
    const ctx = setup();
    const { order, token } = await withOrder({ ...buyBo, country: 'BR', rail: 'pix' }, ctx);
    expect(
      (await ctx.call(`/v1/orders/${order.id}/events`, { token, body: { type: 'escrow_locked' } }))
        .status,
    ).toBe(404);
    expect(
      (await ctx.call(`/v1/orders/${order.id}/cancel`, { key: KEYS.payments, body: {} })).status,
    ).toBe(404);
    expect((await (await ctx.call('/v1/merchants/me/orders', { token })).json()).orders).toEqual(
      [],
    );
  });

  it('shows merchants their orders with the reward but never the Kalea fee', async () => {
    const { call, token } = await withOrder();
    const { orders } = await (await call('/v1/merchants/me/orders', { token })).json();
    expect(orders[0]).toMatchObject({
      status: 'created',
      usdcAmount: 100,
      merchantRewardUsdc: 1.5,
      escrowUsdc: 101.6,
    });
    expect(orders[0].integratorFeeUsdc).toBeUndefined();
    expect(orders[0].integratorId).toBeUndefined();
    expect(orders[0].quoteId).toBeUndefined();
  });
});
