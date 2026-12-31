import { createHmac } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { DEMO_INTEGRATORS, DEMO_MERCHANTS, type Order, type Side } from '@kalea/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { hashApiKey } from './auth.js';
import { applyTransition } from './lifecycle.js';
import type { Database, Sql } from './persistence/database.js';
import { createMemoryPersistence } from './persistence/memory.js';
import type { OrderTransaction, Persistence, Seed } from './persistence/port.js';
import { createPostgresPersistence } from './persistence/postgres.js';
import { KEYS, SEEDED, T0, buyBo, setup } from './test-helpers.js';
import type { WebhookRequest } from './webhook-send.js';
import {
  RETRY_DELAYS_MS,
  actionRequiredBy,
  deliverWebhooks,
  deliverWebhooksDuring,
  newWebhookSecret,
} from './webhooks.js';

// Every pglite test starts its own PostgreSQL, which takes seconds on a slow or busy machine.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

const seed: Seed = {
  integrators: DEMO_INTEGRATORS,
  merchants: DEMO_MERCHANTS,
  integratorKeys: [{ integratorId: 'int_wallet', keyHash: hashApiKey(KEYS.wallet) }],
  merchantAccounts: [],
};

const databases: PGlite[] = [];
afterEach(async () => {
  for (const db of databases.splice(0)) await db.close();
});

const adapters: [string, () => Promise<Persistence>][] = [
  ['memory', async () => createMemoryPersistence(seed)],
  [
    'pglite',
    async () => {
      const db = new PGlite();
      databases.push(db);
      const sql = (client: Pick<PGlite, 'query'>): Sql => ({
        query: (text, params) => client.query<any>(text, params),
      });
      const database: Database = {
        ...sql(db),
        transaction: (work) => db.transaction((tx) => work(sql(tx as unknown as PGlite))) as any,
        close: async () => undefined,
      };
      const persistence = await createPostgresPersistence(database);
      await persistence.seed(seed);
      return persistence;
    },
  ],
];

const iso = (ms: number) => new Date(ms).toISOString();
const secret = newWebhookSecret();
const WALLET = { url: 'https://wallet.example/hook', secret };
const PAYMENTS = { url: 'https://payments.example/hook', secret: newWebhookSecret() };
/** The payment deadline of the orders locked at T0. */
const DEADLINE = T0 + 300_000;

const newOrder = (id: string, side: Side = 'buy', integratorId = 'int_wallet') =>
  ({
    id,
    quoteId: `q_${id}`,
    integratorId,
    endUserRef: 'juan.perez@example.com',
    endUserAccount: 'stellar:testnet:GUSER',
    merchantId: 'mer_andes',
    merchantAccount: 'stellar:testnet:GMERCHANT',
    payee: { qrPayload: 'qr-of-someone' },
    chain: 'stellar:testnet',
    side,
    breakdown: {
      integratorFeeUsdc: 0.3,
      merchantRewardUsdc: 1.5,
      insuranceUsdc: 0.1,
      escrowUsdc: 101.6,
    },
    paymentDeadline: null,
    escrowId: null,
    status: 'created',
    createdAt: iso(T0),
    updatedAt: iso(T0),
  }) as unknown as Order;

/** An order with its escrow locked at T0. */
async function lockedOrder(p: Persistence, id: string, side?: Side, integratorId?: string) {
  const order = newOrder(id, side, integratorId);
  await p.orders.save(order, SEEDED);
  return p.transaction((repos) =>
    applyTransition(repos, order, 'escrow_locked', T0, SEEDED, {
      escrowId: `CC:${id}`,
      paymentDeadline: iso(DEADLINE),
    }),
  );
}
const move = (p: Persistence, order: Order, to: Order['status'], at: number) =>
  p.transaction((repos) => applyTransition(repos, order, to, at, SEEDED));

/** An endpoint that records what it receives and answers with `status`. */
function endpoint(status: number | ((request: WebhookRequest) => number) = 200) {
  const received: (WebhookRequest & { json: any })[] = [];
  const send = async (request: WebhookRequest) => {
    received.push({ ...request, json: JSON.parse(request.body) });
    return typeof status === 'number' ? status : status(request);
  };
  return { received, send };
}

describe.each(adapters)('webhooks with %s persistence', (_name, create) => {
  const deliver = (
    persistence: Persistence,
    send: (r: WebhookRequest) => Promise<number>,
    at = T0,
  ) => deliverWebhooks({ persistence, send, limit: 20, now: () => at, report: () => {} });

  it('stores a change with its order and sends it once', async () => {
    const p = await create();
    await p.webhooks.setEndpoint('int_wallet', WALLET);
    const { received, send } = endpoint();
    const order = await lockedOrder(p, 'ord_a');

    expect(await deliver(p, send)).toBe(1);
    expect(await deliver(p, send)).toBe(0);
    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({ url: WALLET.url });
    // Exactly these fields: nothing of the end user, the merchant or the amounts.
    expect(received[0]!.json).toEqual({
      type: 'order.status_changed',
      timestamp: iso(T0),
      data: {
        orderId: 'ord_a',
        status: 'escrow_locked',
        previousStatus: 'created',
        side: 'buy',
        actionRequiredBy: 'end_user',
        paymentDeadline: iso(DEADLINE),
      },
    });

    await move(p, order, 'fiat_sent', T0 + 1_000);
    await deliver(p, send, T0 + 1_000);
    expect(received[1]!.json.data).toMatchObject({
      status: 'fiat_sent',
      previousStatus: 'escrow_locked',
      actionRequiredBy: 'merchant',
    });
  });

  it('sends nothing for a change that is rolled back', async () => {
    const p = await create();
    await p.webhooks.setEndpoint('int_wallet', WALLET);
    const order = newOrder('ord_a');
    await p.orders.save(order, SEEDED);
    await expect(
      p.transaction(async (repos) => {
        await applyTransition(repos, order, 'cancelled', T0, SEEDED);
        throw new Error('rolled back');
      }),
    ).rejects.toThrow('rolled back');
    expect(await p.webhooks.nextAttemptAt()).toBeUndefined();
  });

  it('sends each integrator only its own orders, and nothing without an endpoint', async () => {
    const p = await create();
    await lockedOrder(p, 'ord_before');
    expect(await p.webhooks.nextAttemptAt()).toBeUndefined();

    await p.webhooks.setEndpoint('int_wallet', WALLET);
    await p.webhooks.setEndpoint('int_payments', PAYMENTS);
    await lockedOrder(p, 'ord_w');
    await lockedOrder(p, 'ord_p', 'buy', 'int_payments');
    const { received, send } = endpoint();
    await deliver(p, send);
    expect(received.map((r) => [r.url, r.json.data.orderId]).sort()).toEqual([
      [PAYMENTS.url, 'ord_p'],
      [WALLET.url, 'ord_w'],
    ]);
  });

  it.each([
    ['buy', 'end_user'],
    ['sell', 'merchant'],
  ] as const)('reminds the fiat payer of a %s once, 90 seconds before', async (side, party) => {
    const p = await create();
    await p.webhooks.setEndpoint('int_wallet', WALLET);
    const { received, send } = endpoint();
    await lockedOrder(p, 'ord_a', side);
    await deliver(p, send);
    received.length = 0;

    expect(await deliver(p, send, DEADLINE - 90_001)).toBe(0);
    await deliver(p, send, DEADLINE - 90_000);
    await deliver(p, send, DEADLINE - 1);
    expect(received.map((r) => r.json)).toEqual([
      {
        type: 'order.payment_reminder',
        timestamp: iso(DEADLINE - 90_000),
        data: {
          orderId: 'ord_a',
          status: 'escrow_locked',
          side,
          actionRequiredBy: party,
          paymentDeadline: iso(DEADLINE),
        },
      },
    ]);
  });

  it.each(['fiat_sent', 'cancelled', 'expired'] as const)(
    'sends no reminder for an order in %s',
    async (status) => {
      const p = await create();
      await p.webhooks.setEndpoint('int_wallet', WALLET);
      const { received, send } = endpoint();
      await move(p, await lockedOrder(p, 'ord_a'), status, T0 + 1);
      await deliver(p, send, DEADLINE - 90_000);
      expect(received.map((r) => r.json.type)).toEqual([
        'order.status_changed',
        'order.status_changed',
      ]);
      expect(await p.webhooks.nextAttemptAt()).toBeUndefined();
    },
  );

  it('sends no reminder once the payment is marked on-chain, nor after the deadline', async () => {
    const p = await create();
    await p.webhooks.setEndpoint('int_wallet', WALLET);
    const { received, send } = endpoint();
    await lockedOrder(p, 'ord_marked');
    await lockedOrder(p, 'ord_failed');
    await lockedOrder(p, 'ord_unmarked');
    await deliver(p, send);
    received.length = 0;
    const markPaid = (id: string, confirmed: boolean) =>
      p.transactions.save({
        id: `tx_${id}`,
        orderId: id,
        action: 'mark_paid',
        confirmed,
      } as OrderTransaction);
    await markPaid('ord_marked', true);
    // Sent, but it is not known whether it ran.
    await markPaid('ord_unmarked', false);

    await deliver(
      p,
      async (r) => {
        await send(r);
        return r.body.includes('ord_failed') ? 500 : 200;
      },
      DEADLINE - 90_000,
    );
    expect(received.map((r) => r.json.data.orderId).sort()).toEqual(['ord_failed', 'ord_unmarked']);
    await deliver(p, send, DEADLINE);
    expect(received).toHaveLength(2);
  });

  it('retries with increasing delays and the same id, then gives up, without touching the order', async () => {
    const p = await create();
    await p.webhooks.setEndpoint('int_wallet', WALLET);
    const order = newOrder('ord_a');
    await p.orders.save(order, SEEDED);
    const cancelled = await move(p, order, 'cancelled', T0);
    const { received, send } = endpoint((r) => {
      if (r.headers['webhook-timestamp'] === String(T0 / 1000)) throw new Error('refused');
      return 500;
    });

    let at = T0;
    for (const delay of RETRY_DELAYS_MS) {
      expect(await deliver(p, send, at)).toBe(1);
      expect(await p.webhooks.nextAttemptAt()).toBe(iso(at + delay));
      expect(await deliver(p, send, at + delay - 1)).toBe(0);
      at += delay;
    }
    expect(await deliver(p, send, at)).toBe(1);
    expect(await p.webhooks.nextAttemptAt()).toBeUndefined();

    expect([...RETRY_DELAYS_MS].sort((a, b) => a - b)).toEqual(RETRY_DELAYS_MS);
    expect(received).toHaveLength(RETRY_DELAYS_MS.length + 1);
    expect(new Set(received.map((r) => r.headers['webhook-id'])).size).toBe(1);
    expect(new Set(received.map((r) => r.body)).size).toBe(1);
    // The timestamp is the one of the attempt.
    expect(new Set(received.map((r) => r.headers['webhook-timestamp'])).size).toBe(received.length);
    expect(await p.orders.get('ord_a')).toEqual(cancelled);
  });

  it('two passes at once do not send the same attempt twice', async () => {
    const p = await create();
    await p.webhooks.setEndpoint('int_wallet', WALLET);
    await lockedOrder(p, 'ord_a');
    const { received, send } = endpoint();
    await Promise.all([deliver(p, send), deliver(p, send)]);
    expect(received).toHaveLength(1);
  });

  it('an integrator with many failed deliveries does not hold back another', async () => {
    const p = await create();
    await p.webhooks.setEndpoint('int_wallet', WALLET);
    await p.webhooks.setEndpoint('int_payments', PAYMENTS);
    for (const n of [1, 2, 3, 4]) await lockedOrder(p, `ord_${n}`);
    await lockedOrder(p, 'ord_p', 'buy', 'int_payments');
    const { received, send } = endpoint();
    await deliverWebhooks({ persistence: p, send, limit: 2, now: () => T0 });
    expect(received.map((r) => r.url).sort()).toEqual([PAYMENTS.url, WALLET.url]);
  });

  it('sends a reminder before the changes that wait, and reports one that is too late', async () => {
    const p = await create();
    await p.webhooks.setEndpoint('int_wallet', WALLET);
    const { received, send } = endpoint();
    for (const id of ['ord_a', 'ord_b']) await lockedOrder(p, id);
    const report = vi.fn();
    const deliverOne = (at: number) =>
      deliverWebhooks({ persistence: p, send, limit: 1, now: () => at, report });

    await deliverOne(DEADLINE - 90_000);
    expect(received.map((r) => r.json.type)).toEqual(['order.payment_reminder']);
    expect(report).not.toHaveBeenCalled();

    await deliverOne(DEADLINE);
    expect(received).toHaveLength(1);
    expect(report).toHaveBeenCalledOnce();
    expect(report.mock.calls[0]![0]).toMatchObject({ integratorId: 'int_wallet', last: true });
    await deliverOne(DEADLINE);
    expect(received[1]!.json.type).toBe('order.status_changed');
  });

  it('waits for what becomes due within its window, up to its maximum', async () => {
    const p = await create();
    await p.webhooks.setEndpoint('int_wallet', WALLET);
    await lockedOrder(p, 'ord_a');
    const { received, send } = endpoint();
    const run = async (start: number, max: number) => {
      const clock = { now: start };
      await deliverWebhooksDuring({
        persistence: p,
        send,
        limit: 5,
        max,
        windowMs: 60_000,
        now: () => clock.now,
        sleep: async (ms) => void (clock.now += ms),
      });
      return clock.now;
    };

    expect(await run(T0, 15)).toBe(T0);
    expect(received).toHaveLength(1);
    // The reminder is due 40 seconds into this run.
    expect(await run(DEADLINE - 130_000, 15)).toBe(DEADLINE - 90_000);
    expect(received[1]!.json.type).toBe('order.payment_reminder');

    for (const n of [1, 2, 3]) await lockedOrder(p, `ord_${n}`);
    await run(T0, 2);
    expect(received).toHaveLength(4);
  });
});

it('signs the id, the timestamp and the body with the secret of the integrator', async () => {
  const p = createMemoryPersistence(seed);
  await p.webhooks.setEndpoint('int_wallet', WALLET);
  await lockedOrder(p, 'ord_a');
  const { received, send } = endpoint();
  await deliverWebhooks({ persistence: p, send, limit: 1, now: () => T0 + 1_999 });

  const { headers, body } = received[0]!;
  expect(secret).toMatch(/^whsec_[A-Za-z0-9+/]{43}=$/);
  expect(headers['webhook-timestamp']).toBe(String(T0 / 1000 + 1));
  const expected = createHmac('sha256', Buffer.from(secret.replace('whsec_', ''), 'base64'))
    .update(`${headers['webhook-id']}.${headers['webhook-timestamp']}.${body}`)
    .digest('base64');
  expect(headers['webhook-signature']).toBe(`v1,${expected}`);
});

it('nobody has to act on a closed or disputed order', () => {
  for (const status of ['released', 'cancelled', 'expired', 'disputed'] as const)
    expect(actionRequiredBy({ side: 'buy', status })).toBeNull();
  expect(actionRequiredBy({ side: 'sell', status: 'fiat_sent' })).toBe('end_user');
});

it('a change made through the API is delivered, and its creation is not', async () => {
  const persistence = createMemoryPersistence(seed);
  await persistence.webhooks.setEndpoint('int_wallet', WALLET);
  const { call, placeOrder } = setup({ persistence });
  const { order } = await (await placeOrder(buyBo)).json();
  expect(await persistence.webhooks.nextAttemptAt()).toBeUndefined();

  const res = await call(`/v1/orders/${order.id}/events`, {
    key: KEYS.wallet,
    body: { type: 'cancelled' },
  });
  expect(res.status).toBe(200);
  const { received, send } = endpoint();
  await deliverWebhooks({ persistence, send, limit: 1, now: () => T0 });
  expect(received[0]!.json.data).toMatchObject({ orderId: order.id, status: 'cancelled' });
});
