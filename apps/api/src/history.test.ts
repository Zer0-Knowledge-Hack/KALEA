import { describe, expect, it } from 'vitest';
import { buyBo, KEYS, setup } from './test-helpers.js';

const historyOf = async (
  call: ReturnType<typeof setup>['call'],
  id: string,
  key: string = KEYS.wallet,
) => call(`/v1/orders/${id}/history`, { key });

async function placed() {
  const app = setup();
  const { order } = await (await app.placeOrder(buyBo)).json();
  return { ...app, id: order.id as string };
}

describe('order history endpoint', () => {
  it('records the creation and every transition with its actor, time and reason', async () => {
    const { call, clock, id } = await placed();
    const created = new Date(clock.now).toISOString();
    clock.now += 1000;
    await call(`/v1/orders/${id}/cancel`, { key: KEYS.wallet, method: 'POST' });

    const response = await historyOf(call, id);
    expect(response.status).toBe(200);
    expect((await response.json()).history).toEqual([
      {
        orderId: id,
        outcome: 'applied',
        from: null,
        to: 'created',
        actor: 'integrator',
        reason: 'order_created',
        at: created,
        txHash: null,
        evidenceHash: null,
      },
      {
        orderId: id,
        outcome: 'applied',
        from: 'created',
        to: 'cancelled',
        actor: 'integrator',
        reason: 'requested',
        at: new Date(clock.now).toISOString(),
        txHash: null,
        evidenceHash: null,
      },
    ]);
  });

  it('records a rejected request with its reason and leaves the order unchanged', async () => {
    const { call, id } = await placed();
    const response = await call(`/v1/orders/${id}/events`, {
      key: KEYS.wallet,
      body: { type: 'released' },
    });
    expect(response.status).toBe(409);
    const { history } = await (await historyOf(call, id)).json();
    expect(history).toHaveLength(2);
    expect(history[1]).toMatchObject({
      outcome: 'rejected',
      from: 'created',
      to: 'released',
      actor: 'integrator',
      reason: 'invalid_transition',
    });
    const { order } = await (await call(`/v1/orders/${id}`, { key: KEYS.wallet })).json();
    expect(order.status).toBe('created');
  });

  it('adds nothing when a request is repeated', async () => {
    const { call, id } = await placed();
    for (let i = 0; i < 2; i++)
      await call(`/v1/orders/${id}/cancel`, { key: KEYS.wallet, method: 'POST' });
    expect((await (await historyOf(call, id)).json()).history).toHaveLength(2);
  });

  it('pages the history oldest first until nextCursor is null', async () => {
    const { call, id } = await placed();
    await call(`/v1/orders/${id}/cancel`, { key: KEYS.wallet, method: 'POST' });
    const page = async (query: string) =>
      (await call(`/v1/orders/${id}/history${query}`, { key: KEYS.wallet })).json();

    const first = await page('?limit=1');
    expect(first.history).toMatchObject([{ to: 'created' }]);
    const second = await page(`?limit=1&cursor=${first.nextCursor}`);
    expect(second.history).toMatchObject([{ to: 'cancelled' }]);
    expect(second.nextCursor).toBeNull();
    expect((await page('')).nextCursor).toBeNull();
  });

  it('returns 50 entries by default and at most 100', async () => {
    const { call, id } = await placed();
    for (let i = 0; i < 100; i++)
      await call(`/v1/orders/${id}/events`, { key: KEYS.wallet, body: { type: 'released' } });
    const size = async (query: string) =>
      (await (await call(`/v1/orders/${id}/history${query}`, { key: KEYS.wallet })).json()).history
        .length;
    expect(await size('')).toBe(50);
    expect(await size('?limit=100')).toBe(100);
  });

  it.each([
    'limit=0',
    'limit=101',
    'limit=1.5',
    'limit=abc',
    'limit=',
    'cursor=',
    'cursor=abc',
    'cursor=MA',
  ])('rejects %s as an invalid request', async (query) => {
    const { call, id } = await placed();
    const response = await call(`/v1/orders/${id}/history?${query}`, { key: KEYS.wallet });
    expect(response.status).toBe(400);
    const { error } = await response.json();
    expect(error.code).toBe('invalid_request');
    expect(error.message).toMatch(new RegExp(`^${query.split('=')[0]}: `));
  });

  it('hides the history of another integrator and keeps personal data out', async () => {
    const { call, id } = await placed();
    for (const query of ['', '?limit=1', '?cursor=MQ']) {
      const page = await call(`/v1/orders/${id}/history${query}`, { key: KEYS.payments });
      expect(page.status).toBe(404);
    }
    const other = await historyOf(call, id, KEYS.payments);
    expect(other.status).toBe(404);
    expect((await other.json()).error.code).toBe('order_not_found');
    const text = await (await historyOf(call, id)).text();
    expect(text).not.toContain('user-42');
    expect(text).not.toContain('GBDQ3');
  });
});
