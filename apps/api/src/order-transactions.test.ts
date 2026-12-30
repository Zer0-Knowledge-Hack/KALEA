import { afterEach, describe, expect, it, vi } from 'vitest';
import { createStellarAdapter, createStellarKeypair } from '@kalea/chain-stellar';
import {
  ActionRefusedError,
  SponsorRejectedError,
  TransactionFailedError,
  TransactionUnknownError,
  createChainRegistry,
  type FeeSponsorPort,
  type SettlementPort,
} from '@kalea/settlement';
import type { Order } from '@kalea/shared';
import { seedPersistence, type AppConfig } from './app.js';
import { hashApiKey } from './auth.js';
import { applyTransition } from './lifecycle.js';
import { createMemoryPersistence } from './persistence/memory.js';
import { END_USER, KEYS, SEEDED, T0, buyBo, sellBo, setup } from './test-helpers.js';
import { runOrderTimeouts } from './timeouts.js';

const CHAIN = 'stellar:testnet';
const HASH = 'ab'.repeat(32);
const EVIDENCE = 'cd'.repeat(32);
const LOCK_TIMEOUT_SECS = 300;

afterEach(() => vi.restoreAllMocks());

/** An order on a network whose ports only record what they are asked. */
async function onChain(side: 'buy' | 'sell' = 'buy', overrides: Partial<AppConfig> = {}) {
  const merchantKp = createStellarKeypair();
  const merchant = `${CHAIN}:${merchantKp.publicKey}`;
  const build = (action: string) =>
    vi.fn(async (...args: unknown[]) => ({ chain: CHAIN, payload: `${action} ${args.length}` }));
  const settlement = {
    chain: CHAIN,
    canReceive: vi.fn(async () => true),
    findEscrow: vi.fn(async (): Promise<unknown> => null),
    buildLock: build('lock'),
    buildMarkFiatSent: build('mark_paid'),
    buildRelease: build('release'),
    buildCancel: build('cancel'),
    buildDispute: build('dispute'),
    submit: vi.fn(async () => ({ chain: CHAIN, txHash: HASH })),
  };
  const feeSponsor = {
    chain: CHAIN as typeof CHAIN,
    sponsor: vi.fn<FeeSponsorPort['sponsor']>(async ({ signedPayload }) => ({
      chain: CHAIN,
      signedPayload: `sponsored ${signedPayload}`,
    })),
  };
  const persistence = createMemoryPersistence();
  const merchantAccounts = [{ merchantId: 'mer_andes', account: merchantKp.publicKey }];
  const integratorKeys = (['wallet', 'payments'] as const).map((name) => ({
    integratorId: `int_${name}`,
    keyHash: hashApiKey(KEYS[name]),
  }));
  await seedPersistence(persistence, {
    integratorKeys,
    merchantAccounts,
    demoData: true,
    defaultChain: CHAIN,
  });
  const app = setup({
    persistence,
    integratorKeys,
    merchantAccounts,
    lockTimeoutSecs: LOCK_TIMEOUT_SECS,
    chainRegistry: createChainRegistry([
      {
        ...createStellarAdapter({ chain: CHAIN, homeDomain: 'localhost' }),
        settlement: settlement as unknown as SettlementPort,
        feeSponsor,
      },
    ]),
    ...overrides,
  });
  const { token } = await (await app.merchantLogin(merchantKp)).json();
  const placed = await (await app.placeOrder(side === 'buy' ? buyBo : sellBo)).json();
  const { id } = placed.order as Order;
  settlement.canReceive.mockClear();

  const as = {
    integrator: { key: KEYS.wallet },
    merchant: { token },
    other: { key: KEYS.payments },
  };
  const post = async (path: string, who: keyof typeof as, body: unknown) => {
    const res = await app.call(`/v1/orders/${id}${path}`, { ...as[who], body });
    return { status: res.status, ...(await res.json()) };
  };
  return {
    ...app,
    id,
    merchant,
    settlement,
    feeSponsor,
    persistence,
    post,
    merchantAuth: as.merchant,
    build: (who: keyof typeof as, action: string, more = {}) =>
      post('/transactions', who, { action, ...more }),
    submit: (who: keyof typeof as, transactionId: string, signedPayload = 'signed') =>
      post(`/transactions/${transactionId}/submit`, who, { signedPayload }),
    order: async () => (await persistence.orders.get(id))!,
    rejections: async () =>
      (await persistence.history.ofOrder(id)).filter((e) => e.outcome === 'rejected'),
    /** Moves the order as its events do. */
    reach: async (...path: Order['status'][]) => {
      for (const to of path)
        await persistence.transaction(async (repos) =>
          applyTransition(
            repos,
            (await repos.orders.get(id))!,
            to,
            T0,
            SEEDED,
            to === 'escrow_locked'
              ? { escrowId: 'CC:7', paymentDeadline: new Date(T0 + 300_000).toISOString() }
              : undefined,
          ),
        );
    },
  };
}

describe('building an order transaction', () => {
  const evidence = { evidence: EVIDENCE };
  it.each([
    ['buy', 'lock', [], 'merchant', {}],
    ['buy', 'mark_paid', ['escrow_locked'], 'integrator', evidence],
    ['buy', 'cancel', ['escrow_locked'], 'integrator', {}],
    ['buy', 'release', ['escrow_locked', 'fiat_sent'], 'merchant', {}],
    ['sell', 'lock', [], 'integrator', {}],
    ['sell', 'mark_paid', ['escrow_locked'], 'merchant', evidence],
    ['sell', 'cancel', ['escrow_locked'], 'merchant', {}],
    ['sell', 'release', ['escrow_locked', 'fiat_sent'], 'integrator', {}],
  ] as const)('on a %s, only the owner of %s gets it', async (side, action, path, owner, more) => {
    const t = await onChain(side);
    await t.reach(...path);
    const other = owner === 'merchant' ? 'integrator' : 'merchant';
    expect(await t.build(other, action, more)).toMatchObject({
      status: 403,
      error: { code: 'forbidden_actor' },
    });
    const before = await t.order();
    expect(await t.build(owner, action, more)).toMatchObject({
      status: 201,
      transaction: {
        action,
        chain: CHAIN,
        payload: expect.stringContaining(action),
        signer: owner === 'merchant' ? t.merchant : END_USER,
        expiresAt: new Date(T0 + 60_000).toISOString(),
      },
    });
    expect(await t.order()).toEqual(before);
  });

  it('lets either party dispute, each with their own account', async () => {
    const t = await onChain();
    await t.reach('escrow_locked', 'fiat_sent');
    const ref = { chain: CHAIN, escrowId: 'CC:7' };
    expect((await t.build('merchant', 'dispute')).status).toBe(201);
    expect(t.settlement.buildDispute).toHaveBeenLastCalledWith(ref, t.merchant);
    expect((await t.build('integrator', 'dispute')).status).toBe(201);
    expect(t.settlement.buildDispute).toHaveBeenLastCalledWith(ref, END_USER);
  });

  it('hides the order of another integrator, and rejects an action its status does not allow', async () => {
    const t = await onChain();
    expect(await t.build('other', 'lock')).toMatchObject({ status: 404 });
    expect(await t.build('merchant', 'release')).toMatchObject({
      status: 409,
      error: { code: 'invalid_transition' },
    });
    expect(t.settlement.buildRelease).not.toHaveBeenCalled();
  });

  it('needs the evidence hash to mark the payment, and only there', async () => {
    const t = await onChain();
    await t.reach('escrow_locked');
    for (const more of [{}, { evidence: 'nope' }])
      expect(await t.build('integrator', 'mark_paid', more)).toMatchObject({ status: 400 });
    expect(await t.build('integrator', 'cancel', evidence)).toMatchObject({ status: 400 });
  });

  it('builds no lock when the recipient cannot receive the USDC, or that cannot be checked', async () => {
    const t = await onChain('sell');
    t.settlement.canReceive.mockResolvedValueOnce(false);
    expect(await t.build('integrator', 'lock')).toMatchObject({
      status: 409,
      error: { code: 'account_cannot_receive_usdc' },
    });
    expect(t.settlement.canReceive).toHaveBeenCalledWith(
      t.merchant,
      expect.objectContaining({ decimals: 7 }),
    );
    vi.spyOn(console, 'error').mockImplementation(() => {});
    t.settlement.canReceive.mockRejectedValueOnce(new Error('RPC down'));
    expect(await t.build('integrator', 'lock')).toMatchObject({ status: 503 });
    expect(t.settlement.buildLock).not.toHaveBeenCalled();
  });

  it('builds no lock that could still be signed when the order expires', async () => {
    const t = await onChain();
    t.clock.now = T0 + (LOCK_TIMEOUT_SECS - 60) * 1000;
    expect((await t.build('merchant', 'lock')).status).toBe(201);
    t.clock.now += 1;
    expect(await t.build('merchant', 'lock')).toMatchObject({
      status: 409,
      error: { code: 'lock_window_closed' },
    });
  });

  it('tells a refusal of the network from an outage', async () => {
    const t = await onChain();
    t.settlement.buildLock.mockRejectedValueOnce(new ActionRefusedError('lock', 'Error #9'));
    expect(await t.build('merchant', 'lock')).toMatchObject({
      status: 409,
      error: { code: 'action_refused' },
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    t.settlement.buildLock.mockRejectedValueOnce(new Error('timeout'));
    expect(await t.build('merchant', 'lock')).toMatchObject({
      status: 503,
      error: { code: 'network_unavailable' },
    });
  });

  it('is not available where nothing settles on-chain', async () => {
    const { call, placeOrder } = setup();
    const { order } = await (await placeOrder(sellBo)).json();
    const res = await call(`/v1/orders/${order.id}/transactions`, {
      key: KEYS.wallet,
      body: { action: 'lock' },
    });
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe('settlement_unavailable');
  });
});

describe('submitting an order transaction', () => {
  const locking = async () => {
    const t = await onChain();
    const { transaction } = await t.build('merchant', 'lock');
    return { ...t, tx: transaction.id as string, built: transaction.payload as string };
  };

  it('sponsors it against what the API built, submits it and leaves the order as it is', async () => {
    const t = await locking();
    const before = await t.order();
    expect(await t.submit('merchant', t.tx)).toEqual({
      status: 202,
      txHash: HASH,
      confirmed: true,
    });
    expect(t.feeSponsor.sponsor).toHaveBeenCalledWith(
      { chain: CHAIN, signedPayload: 'signed' },
      { chain: CHAIN, payload: t.built },
    );
    expect(t.settlement.submit).toHaveBeenCalledWith({
      chain: CHAIN,
      signedPayload: 'sponsored signed',
    });
    expect(await t.order()).toEqual(before);
  });

  it('is sent once: a repeated or concurrent request sends nothing', async () => {
    const t = await locking();
    let land!: () => void;
    t.settlement.submit.mockImplementationOnce(
      () => new Promise((resolve) => (land = () => resolve({ chain: CHAIN, txHash: HASH }))),
    );
    const first = t.submit('merchant', t.tx);
    await vi.waitFor(() => expect(t.settlement.submit).toHaveBeenCalled());
    expect(await t.submit('merchant', t.tx)).toMatchObject({
      status: 409,
      error: { code: 'transaction_in_progress' },
    });
    land();
    expect((await first).status).toBe(202);
    expect(await t.submit('merchant', t.tx)).toMatchObject({ status: 202, txHash: HASH });
    expect(t.settlement.submit).toHaveBeenCalledOnce();
  });

  it('is found only by who asked for it, on its own order', async () => {
    const t = await locking();
    for (const [who, id] of [
      ['integrator', t.tx],
      ['other', t.tx],
      ['merchant', 'tx_unknown'],
    ] as const)
      expect(await t.submit(who, id)).toMatchObject({ status: 404 });
    expect(t.feeSponsor.sponsor).not.toHaveBeenCalled();
  });

  it('expires after a minute, and does nothing once the order moved', async () => {
    const t = await locking();
    t.clock.now = T0 + 60_000;
    expect(await t.submit('merchant', t.tx)).toMatchObject({
      status: 409,
      error: { code: 'transaction_expired' },
    });
    t.clock.now = T0;
    await t.reach('expired');
    expect(await t.submit('merchant', t.tx)).toMatchObject({
      status: 409,
      error: { code: 'invalid_transition' },
    });
    expect(t.feeSponsor.sponsor).not.toHaveBeenCalled();
  });

  it('reports what the sponsor rejects, and accepts the right signature after it', async () => {
    const t = await locking();
    t.feeSponsor.sponsor.mockRejectedValueOnce(new SponsorRejectedError('it differs'));
    expect(await t.submit('merchant', t.tx, 'forged')).toMatchObject({
      status: 409,
      error: { code: 'transaction_rejected' },
    });
    expect(t.settlement.submit).not.toHaveBeenCalled();
    expect((await t.submit('merchant', t.tx)).status).toBe(202);
  });

  it('sponsors a failed one again only while its signature is still valid', async () => {
    const t = await locking();
    t.settlement.submit.mockRejectedValueOnce(new TransactionFailedError(HASH));
    expect((await t.submit('merchant', t.tx)).status).toBe(202);
    expect(t.feeSponsor.sponsor).toHaveBeenCalledTimes(2);

    const u = await locking();
    u.settlement.submit.mockRejectedValue(new TransactionFailedError(HASH, false));
    expect(await u.submit('merchant', u.tx)).toMatchObject({
      status: 409,
      error: { code: 'transaction_failed' },
    });
    expect(u.feeSponsor.sponsor).toHaveBeenCalledOnce();
  });

  it('stops after three failures, and accepts the transaction again', async () => {
    const t = await locking();
    t.settlement.submit.mockRejectedValue(new TransactionFailedError(HASH));
    expect(await t.submit('merchant', t.tx)).toMatchObject({
      status: 409,
      error: { code: 'transaction_failed' },
    });
    expect(t.feeSponsor.sponsor).toHaveBeenCalledTimes(3);
    expect(t.settlement.submit).toHaveBeenCalledTimes(3);

    t.settlement.submit.mockResolvedValue({ chain: CHAIN, txHash: HASH });
    expect(await t.submit('merchant', t.tx)).toEqual({
      status: 202,
      txHash: HASH,
      confirmed: true,
    });
  });

  it('sends nothing more after an unexpected error, because it may have been sent', async () => {
    const t = await locking();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    t.settlement.submit.mockRejectedValueOnce(new Error('connection reset'));
    expect(await t.submit('merchant', t.tx)).toMatchObject({ status: 500 });
    expect(await t.submit('merchant', t.tx)).toMatchObject({
      status: 409,
      error: { code: 'transaction_in_progress' },
    });
    expect(t.feeSponsor.sponsor).toHaveBeenCalledOnce();
    expect(t.settlement.submit).toHaveBeenCalledOnce();
  });

  it('never sends again one that may have run', async () => {
    const t = await locking();
    t.settlement.submit.mockRejectedValueOnce(new TransactionUnknownError(HASH));
    const unknown = { status: 202, txHash: HASH, confirmed: false };
    expect(await t.submit('merchant', t.tx)).toEqual(unknown);
    expect(await t.submit('merchant', t.tx)).toEqual(unknown);
    expect(t.settlement.submit).toHaveBeenCalledOnce();
  });

  it('keeps a created order while its lock can still land', async () => {
    const t = await locking();
    t.settlement.submit.mockRejectedValueOnce(new TransactionUnknownError(HASH));
    t.clock.now = T0 + 50_000;
    await t.submit('merchant', t.tx);
    const pass = (now: number) =>
      runOrderTimeouts({
        persistence: t.persistence,
        lockTimeoutSecs: 60,
        now: () => now,
        escrows: {
          eventsRead: true,
          lookup: { chain: CHAIN, findEscrow: async () => null },
        },
      });
    await pass(T0 + 70_000);
    expect((await t.order()).status).toBe('created');
    await pass(T0 + 50_000 + 5 * 60_000);
    expect((await t.order()).status).toBe('expired');
  });
});

describe('where the network settles', () => {
  it('no request sets the status of an order', async () => {
    const t = await onChain();
    for (const [path, who, body] of [
      ['/events', 'merchant', { type: 'escrow_locked' }],
      ['/events', 'merchant', { type: 'expired' }],
    ] as const)
      expect(await t.post(path, who, body)).toMatchObject({
        status: 409,
        error: { code: 'settled_on_chain' },
      });
    expect((await t.order()).status).toBe('created');
    await t.reach('escrow_locked');
    expect(await t.post('/cancel', 'integrator', {})).toMatchObject({
      status: 409,
      error: { code: 'settled_on_chain' },
    });
    expect((await t.order()).status).toBe('escrow_locked');
  });

  it('rejects a cancellation by the wrong party before it reads the network', async () => {
    const t = await onChain();
    const { transaction } = await t.build('merchant', 'lock');
    const cancel = () => t.post('/events', 'merchant', { type: 'cancelled' });
    const forbidden = { status: 403, error: { code: 'forbidden_actor' } };
    expect(await cancel()).toMatchObject(forbidden);
    // It does not learn from the answer that a lock was sent either.
    await t.submit('merchant', transaction.id);
    expect(await cancel()).toMatchObject(forbidden);
    expect(t.settlement.findEscrow).not.toHaveBeenCalled();
    expect(await t.rejections()).toMatchObject([
      { to: 'cancelled', actor: 'merchant', reason: 'forbidden_actor' },
      { to: 'cancelled', actor: 'merchant', reason: 'forbidden_actor' },
    ]);
  });

  it('records the requests it rejects in the history', async () => {
    const t = await onChain();
    await t.post('/events', 'merchant', { type: 'escrow_locked' });
    t.settlement.findEscrow.mockResolvedValueOnce({
      ref: { chain: CHAIN, escrowId: 'CC:7' },
      status: 'escrow_locked',
    });
    await t.post('/cancel', 'integrator', {});
    const { transaction } = await t.build('merchant', 'lock');
    await t.submit('merchant', transaction.id);
    await t.post('/cancel', 'integrator', {});
    expect(await t.rejections()).toMatchObject([
      { from: 'created', to: 'escrow_locked', actor: 'merchant', reason: 'settled_on_chain' },
      { from: 'created', to: 'cancelled', actor: 'integrator', reason: 'lock_in_flight' },
      { from: 'created', to: 'cancelled', actor: 'integrator', reason: 'lock_in_flight' },
    ]);
  });

  describe('an order locked in the simulation before the network settled', () => {
    async function simulated() {
      const t = await onChain();
      await t.persistence.orders.save(
        {
          ...(await t.order()),
          status: 'escrow_locked',
          escrowId: 'sim_escrow_1',
          paymentDeadline: new Date(T0 + 300_000).toISOString(),
        },
        SEEDED,
      );
      return t;
    }

    it('still reaches its end by request, and has no transactions', async () => {
      const t = await simulated();
      expect(await t.build('integrator', 'mark_paid', { evidence: EVIDENCE })).toMatchObject({
        status: 409,
        error: { code: 'settlement_unavailable' },
      });
      expect(await t.post('/events', 'integrator', { type: 'fiat_sent' })).toMatchObject({
        status: 200,
        order: { status: 'fiat_sent' },
      });
      expect(await t.post('/events', 'merchant', { type: 'released' })).toMatchObject({
        status: 200,
        order: { status: 'released', settlesOnChain: false },
      });
      expect((await t.order()).status).toBe('released');
    });

    it('can still be cancelled by request', async () => {
      const t = await simulated();
      expect(await t.post('/cancel', 'integrator', {})).toMatchObject({
        status: 200,
        order: { status: 'cancelled' },
      });
      expect((await t.order()).status).toBe('cancelled');
    });
  });

  it('tells the merchant which orders settle on-chain', async () => {
    const t = await onChain();
    const listed = async () =>
      (await (await t.call('/v1/merchants/me/orders', t.merchantAuth)).json()).orders[0];
    expect(await listed()).toMatchObject({ id: t.id, settlesOnChain: true });
    await t.persistence.orders.save({ ...(await t.order()), escrowId: 'sim_escrow_1' });
    expect(await listed()).toMatchObject({ id: t.id, settlesOnChain: false });
  });

  it('an order without an escrow can be cancelled, and its lock is not sent after it', async () => {
    const t = await onChain();
    const { transaction } = await t.build('merchant', 'lock');
    const cancelled = { status: 200, order: { status: 'cancelled' } };
    expect(await t.post('/cancel', 'integrator', {})).toMatchObject(cancelled);
    // A retry returns it unchanged.
    expect(await t.post('/cancel', 'integrator', {})).toMatchObject(cancelled);
    expect(await t.submit('merchant', transaction.id)).toMatchObject({
      status: 409,
      error: { code: 'invalid_transition' },
    });
    expect(t.feeSponsor.sponsor).not.toHaveBeenCalled();
  });

  it('an order whose lock was sent cannot be cancelled by request', async () => {
    const t = await onChain();
    const { transaction } = await t.build('merchant', 'lock');
    expect((await t.submit('merchant', transaction.id)).status).toBe(202);
    expect(await t.post('/cancel', 'integrator', {})).toMatchObject({
      status: 409,
      error: { code: 'lock_in_flight' },
    });
    expect((await t.order()).status).toBe('created');
  });

  it.each([
    ['escrow_locked', 409],
    ['disputed', 409],
    ['released', 409],
    ['expired', 200],
    ['cancelled', 200],
  ])(
    'long after the lock, an escrow that is %s answers %i to a cancellation',
    async (status, code) => {
      const t = await onChain();
      const { transaction } = await t.build('merchant', 'lock');
      await t.submit('merchant', transaction.id);
      t.clock.now = T0 + 60 * 60_000;
      t.settlement.findEscrow.mockResolvedValue({
        ref: { chain: CHAIN, escrowId: 'CC:7' },
        status,
      });
      expect((await t.post('/cancel', 'integrator', {})).status).toBe(code);
      expect(t.settlement.findEscrow).toHaveBeenCalledWith(
        t.merchant,
        expect.stringMatching(/^[0-9a-f]{64}$/),
      );
      expect((await t.order()).status).toBe(code === 200 ? 'cancelled' : 'created');
    },
  );

  it('cancels beside an escrow with other terms, and not while the network cannot be read', async () => {
    const t = await onChain();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    t.settlement.findEscrow.mockRejectedValueOnce(new Error('RPC down'));
    expect(await t.post('/cancel', 'integrator', {})).toMatchObject({
      status: 503,
      error: { code: 'network_unavailable' },
    });
    await t.persistence.orders.save({ ...(await t.order()), rejectedEscrowId: 'CC:7' });
    t.settlement.findEscrow.mockResolvedValue({
      ref: { chain: CHAIN, escrowId: 'CC:7' },
      status: 'escrow_locked',
    });
    expect((await t.post('/cancel', 'integrator', {})).status).toBe(200);
  });

  it('a cancellation repeated after the escrow was cancelled returns the order', async () => {
    const t = await onChain();
    const { transaction } = await t.build('merchant', 'lock');
    await t.submit('merchant', transaction.id);
    await t.reach('escrow_locked', 'cancelled');
    expect(await t.post('/cancel', 'integrator', {})).toMatchObject({
      status: 200,
      order: { status: 'cancelled' },
    });
  });
});

describe('the limit of the transaction routes', () => {
  const limited = { status: 429, error: { code: 'rate_limited' } };

  it('is shared by build and submit, per authenticated party and not per address', async () => {
    const t = await onChain('buy', { transactionRateLimit: { limit: 2, windowMs: 60_000 } });
    const { transaction } = await t.build('merchant', 'lock');
    expect((await t.submit('merchant', transaction.id)).status).toBe(202);
    expect(await t.build('merchant', 'lock')).toMatchObject(limited);
    expect(await t.submit('merchant', transaction.id)).toMatchObject(limited);
    const moved = await t.call(`/v1/orders/${t.id}/transactions`, {
      ...t.merchantAuth,
      body: { action: 'lock' },
      headers: { 'X-Forwarded-For': '203.0.113.7, 10.0.0.1' },
    });
    expect(moved.status).toBe(429);
    expect(moved.headers.get('Retry-After')).toBe('60');
    expect(t.settlement.buildLock).toHaveBeenCalledOnce();
    expect(t.settlement.submit).toHaveBeenCalledOnce();

    // The others keep their own, from the same address.
    expect((await t.build('integrator', 'lock')).status).toBe(403);
    expect((await t.build('other', 'lock')).status).toBe(404);
    // Reading the order is not limited.
    expect((await t.call('/v1/merchants/me/orders', t.merchantAuth)).status).toBe(200);

    t.clock.now += 60_000;
    expect((await t.build('merchant', 'lock')).status).toBe(201);
  });

  it('does not count requests without valid credentials', async () => {
    const t = await onChain('buy', { transactionRateLimit: { limit: 1, windowMs: 60_000 } });
    for (let i = 0; i < 3; i++) {
      const res = await t.call(`/v1/orders/${t.id}/transactions`, {
        key: 'wrong',
        body: { action: 'lock' },
      });
      expect(res.status).toBe(401);
    }
    expect((await t.build('merchant', 'lock')).status).toBe(201);
  });

  it('is on by default', async () => {
    const t = await onChain();
    for (let i = 0; i < 60; i++) expect((await t.build('merchant', 'release')).status).toBe(409);
    expect(await t.build('merchant', 'release')).toMatchObject(limited);
  });
});
