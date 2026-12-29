import { describe, expect, it, vi } from 'vitest';
import { createStellarAdapter, createStellarKeypair } from '@kalea/chain-stellar';
import { createChainRegistry, type FeeSponsorPort, type SettlementPort } from '@kalea/settlement';
import { seedPersistence } from './app.js';
import { hashApiKey } from './auth.js';
import { applyTransition } from './lifecycle.js';
import { createMemoryPersistence } from './persistence/memory.js';
import { END_USER, KEYS, T0, buyBo, sellBo, setup } from './test-helpers.js';

const CHAIN = 'stellar:testnet';
const HASH = 'ab'.repeat(32);

async function placed(side: 'buy' | 'sell' = 'buy') {
  const ctx = setup();
  const { token } = await (await ctx.merchantLogin()).json();
  const { order } = await (await ctx.placeOrder(side === 'buy' ? buyBo : sellBo)).json();
  const request = ctx.call;
  const call = (path: string, init: Parameters<typeof ctx.call>[1]) =>
    request(`/v1/orders/${order.id}${path}`, init);
  const as = {
    integrator: (path: string, body: object = {}) => call(path, { key: KEYS.wallet, body }),
    merchant: (path: string, body: object = {}) => call(path, { token, body }),
    order: async (who: 'integrator' | 'merchant') => {
      if (who === 'integrator') return (await call('', { key: KEYS.wallet })).json();
      const body = await (await request('/v1/merchants/me/orders', { token })).json();
      return { order: body.orders.find((o: { id: string }) => o.id === order.id) };
    },
  };
  const lock = async () => {
    const actor = side === 'buy' ? 'merchant' : 'integrator';
    const res = await as[actor]('/events', { type: 'escrow_locked' });
    expect(res.status).toBe(200);
  };
  return { ...ctx, token, order, request, call, as, lock };
}

describe('cancellation requests (simulation)', () => {
  it('lets either party cancel a created order directly', async () => {
    for (const side of ['buy', 'sell'] as const) {
      for (const actor of ['integrator', 'merchant'] as const) {
        for (const path of ['/cancel', '/cancel-request'] as const) {
          const t = await placed(side);
          const res = await t.as[actor](path);
          expect(res.status).toBe(200);
          const { order } = await res.json();
          expect(order).toMatchObject({ status: 'cancelled' });
          expect(order.cancellationRequest).toBeUndefined();
        }
      }
    }
  });

  it('stores a locked order request without changing status, funds or deadline, and shows it to both parties', async () => {
    for (const side of ['buy', 'sell'] as const) {
      const t = await placed(side);
      await t.lock();
      const requester = side === 'buy' ? 'merchant' : 'integrator';
      const before = await t.as.order('integrator');
      const balanceBefore = await (await t.request('/v1/balance', { key: KEYS.wallet })).json();
      const res = await t.as[requester]('/cancel-request');
      expect(res.status).toBe(200);
      const { order } = await res.json();
      expect(order).toMatchObject({
        status: 'escrow_locked',
        paymentDeadline: before.order.paymentDeadline,
        cancellationRequest: {
          requestedBy: requester,
          requestedAt: new Date(T0).toISOString(),
        },
      });
      expect((await t.as.order('integrator')).order).toMatchObject({
        status: 'escrow_locked',
        cancellationRequest: order.cancellationRequest,
      });
      expect((await t.as.order('merchant')).order).toMatchObject({
        status: 'escrow_locked',
        cancellationRequest: order.cancellationRequest,
      });
      expect(await (await t.request('/v1/balance', { key: KEYS.wallet })).json()).toEqual(
        balanceBefore,
      );
    }
  });

  it('only lets the fiat payer answer and confirm cancellation', async () => {
    for (const side of ['buy', 'sell'] as const) {
      const t = await placed(side);
      await t.lock();
      const requester = side === 'buy' ? 'merchant' : 'integrator';
      const fiatPayer = side === 'buy' ? 'integrator' : 'merchant';
      await t.as[requester]('/cancel-request');

      const wrong = await t.as[requester]('/cancel-request/answer', { confirm: true });
      expect(wrong.status).toBe(403);
      expect((await wrong.json()).error.code).toBe('forbidden_actor');
      expect((await t.as.order(fiatPayer)).order.status).toBe('escrow_locked');

      const res = await t.as[fiatPayer]('/cancel-request/answer', { confirm: true });
      expect(res.status).toBe(200);
      const { order } = await res.json();
      expect(order).toMatchObject({ status: 'cancelled' });
      expect(order.cancellationRequest).toBeUndefined();
    }
  });

  it('declines a request, closes it and lets the order continue', async () => {
    const t = await placed();
    await t.lock();
    await t.as.merchant('/cancel-request');
    const declined = await t.as.integrator('/cancel-request/answer', { confirm: false });
    expect(declined.status).toBe(200);
    const { order } = await declined.json();
    expect(order.status).toBe('escrow_locked');
    expect(order.cancellationRequest).toBeUndefined();

    expect((await t.as.integrator('/events', { type: 'fiat_sent' })).status).toBe(200);
    expect((await t.as.order('integrator')).order.status).toBe('fiat_sent');
  });

  it('rejects answering when there is no pending request', async () => {
    const t = await placed();
    await t.lock();
    const res = await t.as.integrator('/cancel-request/answer', { confirm: true });
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe('no_cancellation_request');
  });

  it('closes the request when the payment is marked sent, then rejects cancellation and allows dispute', async () => {
    const t = await placed();
    await t.lock();
    await t.as.merchant('/cancel-request');
    expect((await t.as.integrator('/events', { type: 'fiat_sent' })).status).toBe(200);
    const paid = (await t.as.order('integrator')).order;
    expect(paid.status).toBe('fiat_sent');
    expect(paid.cancellationRequest).toBeUndefined();

    expect((await t.as.merchant('/cancel-request')).status).toBe(409);
    expect((await t.as.integrator('/cancel-request/answer', { confirm: true })).status).toBe(409);
    expect((await t.as.integrator('/cancel')).status).toBe(409);

    const dispute = await t.as.merchant('/events', { type: 'disputed' });
    expect(dispute.status).toBe(200);
    expect((await dispute.json()).order.status).toBe('disputed');
  });

  it('does not extend the payment deadline and an unanswered request closes on expiry', async () => {
    const t = await placed();
    await t.lock();
    const before = (await t.as.order('integrator')).order;
    await t.as.merchant('/cancel-request');
    const requested = (await t.as.order('integrator')).order;
    expect(requested.paymentDeadline).toBe(before.paymentDeadline);

    t.clock.now = Date.parse(before.paymentDeadline) + 1;
    const expired = await t.as.integrator('/events', { type: 'expired' });
    expect(expired.status).toBe(200);
    const { order } = await expired.json();
    expect(order.status).toBe('expired');
    expect(order.cancellationRequest).toBeUndefined();
  });
});

describe('cancellation requests where the network settles', () => {
  async function onChain(side: 'buy' | 'sell' = 'buy', locked = true) {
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
    } as unknown as SettlementPort;
    const feeSponsor: FeeSponsorPort = {
      chain: CHAIN,
      sponsor: vi.fn<FeeSponsorPort['sponsor']>(async ({ signedPayload }) => ({
        chain: CHAIN,
        signedPayload: `sponsored ${signedPayload}`,
      })),
    };
    const persistence = createMemoryPersistence();
    const merchantAccounts = [{ merchantId: 'mer_andes', account: merchantKp.publicKey }];
    const integratorKeys = (
      [
        ['wallet', KEYS.wallet],
        ['payments', KEYS.payments],
      ] as const
    ).map(([name, key]) => ({ integratorId: `int_${name}`, keyHash: hashApiKey(key) }));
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
      lockTimeoutSecs: 300,
      chainRegistry: createChainRegistry([
        {
          ...createStellarAdapter({ chain: CHAIN, homeDomain: 'localhost' }),
          settlement,
          feeSponsor,
        },
      ]),
    });
    const { token } = await (await app.merchantLogin(merchantKp)).json();
    const { order } = await (await app.placeOrder(side === 'buy' ? buyBo : sellBo)).json();
    if (locked)
      await persistence.transaction(async (repos) => {
        const current = (await repos.orders.get(order.id))!;
        await applyTransition(repos, current, 'escrow_locked', T0, {
          escrowId: 'CC:7',
          paymentDeadline: new Date(T0 + 300_000).toISOString(),
        });
      });
    const call = (path: string, init: Parameters<typeof app.call>[1]) =>
      app.call(`/v1/orders/${order.id}${path}`, init);
    const as = {
      integrator: (path: string, body: object = {}) => call(path, { key: KEYS.wallet, body }),
      merchant: (path: string, body: object = {}) => call(path, { token, body }),
    };
    return {
      ...app,
      order: (await persistence.orders.get(order.id))!,
      persistence,
      token,
      call,
      as,
      settlement,
      feeSponsor,
      merchant,
    };
  }

  it('lets either party cancel a created order directly', async () => {
    const t = await onChain('buy', false);
    const res = await t.as.merchant('/cancel-request');
    expect(res.status).toBe(200);
    expect((await res.json()).order.status).toBe('cancelled');
    expect(t.settlement.findEscrow).toHaveBeenCalledWith(
      t.merchant,
      expect.stringMatching(/^[0-9a-f]{64}$/),
    );
  });

  it('builds the recipient cancel transaction on confirmation and leaves status unchanged until its event', async () => {
    for (const side of ['buy', 'sell'] as const) {
      const t = await onChain(side);
      const requester = side === 'buy' ? 'merchant' : 'integrator';
      const fiatPayer = side === 'buy' ? 'integrator' : 'merchant';
      const signer = side === 'buy' ? END_USER : t.merchant;
      await t.as[requester]('/cancel-request');

      const wrong = await t.as[requester]('/cancel-request/answer', { confirm: true });
      expect(wrong.status).toBe(403);
      expect(t.settlement.buildCancel).not.toHaveBeenCalled();

      const res = await t.as[fiatPayer]('/cancel-request/answer', { confirm: true });
      expect(res.status).toBe(201);
      const { transaction } = await res.json();
      expect(transaction).toMatchObject({
        action: 'cancel',
        chain: CHAIN,
        signer,
      });
      expect(t.settlement.buildCancel).toHaveBeenCalledWith(
        { chain: CHAIN, escrowId: 'CC:7' },
        signer,
      );
      const current = await t.persistence.orders.get(t.order.id);
      expect(current).toMatchObject({
        status: 'escrow_locked',
        cancellationRequest: { requestedBy: requester },
      });

      const submitted = await t.as[fiatPayer](`/transactions/${transaction.id}/submit`, {
        signedPayload: 'signed',
      });
      expect(submitted.status).toBe(202);
      expect((await t.persistence.orders.get(t.order.id))?.status).toBe('escrow_locked');
    }
  });

  it('a declined request clears without building a transaction', async () => {
    const t = await onChain();
    await t.as.merchant('/cancel-request');
    const res = await t.as.integrator('/cancel-request/answer', { confirm: false });
    expect(res.status).toBe(200);
    expect((await res.json()).order.cancellationRequest).toBeUndefined();
    expect(t.settlement.buildCancel).not.toHaveBeenCalled();
  });
});
