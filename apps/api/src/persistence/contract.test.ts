import { PGlite } from '@electric-sql/pglite';
import { DEMO_INTEGRATORS, DEMO_MERCHANTS, type Order } from '@kalea/shared';
import pg from 'pg';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { END_USER, buyBo, KEYS, setup, SEEDED } from '../test-helpers.js';
import { seedOf, seedPersistence } from '../app.js';
import { hashApiKey } from '../auth.js';
import { escrowTermsOf, externalRefOf } from '../escrow-terms.js';
import { createPgDatabase, type Database, type Sql } from './database.js';
import { createMemoryPersistence } from './memory.js';
import { migrate } from './migrations.js';
import type { OrderEvidence, OrderTransaction, Persistence, Repositories, Seed } from './port.js';
import { createPostgresPersistence } from './postgres.js';

const seed: Seed = {
  integrators: DEMO_INTEGRATORS,
  merchants: DEMO_MERCHANTS,
  integratorKeys: [{ integratorId: 'int_wallet', keyHash: hashApiKey(KEYS.wallet) }],
  merchantAccounts: [{ merchantId: 'mer_andes', account: 'account-1' }],
};

/** An in-process PostgreSQL. It has one connection, so real concurrency is covered by the server run. */
function pgliteDatabase(db: PGlite): Database {
  const sql = (client: Pick<PGlite, 'query'>): Sql => ({
    query: (text, params) => client.query<any>(text, params),
  });
  return {
    ...sql(db),
    transaction: (work) => db.transaction((tx) => work(sql(tx as unknown as PGlite))) as any,
    close: async () => undefined,
  };
}

// Every pglite test starts its own PostgreSQL, which takes seconds on a slow or busy machine.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** A durable backend: `open` connects a new adapter to the same stored state, as a restart does. */
type Backend = { open: () => Promise<Persistence> };

async function pglite(): Promise<Backend> {
  const db = new PGlite();
  cleanups.push(() => db.close());
  return { open: () => createPostgresPersistence(pgliteDatabase(db)) };
}

async function server(url: string): Promise<Backend> {
  const schema = `test_${crypto.randomUUID().replaceAll('-', '')}`;
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  await admin.query(`CREATE SCHEMA ${schema}`);
  cleanups.push(async () => {
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.end();
  });
  return {
    async open() {
      const persistence = await createPostgresPersistence(
        createPgDatabase({ connectionString: url, options: `-c search_path=${schema}` }),
      );
      cleanups.push(() => persistence.close());
      return persistence;
    },
  };
}

const serverUrl = process.env.TEST_DATABASE_URL;
const durable: [string, () => Promise<Backend>][] = [
  ['pglite', pglite],
  ...(serverUrl ? [['postgres', () => server(serverUrl)] as [string, () => Promise<Backend>]] : []),
];
const adapters: [string, () => Promise<Persistence>][] = [
  ['memory', async () => createMemoryPersistence()],
  ...durable.map(
    ([name, backend]) =>
      [name, async () => (await backend()).open()] as [string, () => Promise<Persistence>],
  ),
];

const order = (id: string, status: Order['status']) =>
  ({
    id,
    integratorId: 'int_wallet',
    merchantId: 'mer_andes',
    chain: 'stellar:testnet',
    status,
    breakdown: { escrowUsdc: 0.1000002, integratorFeeUsdc: 0.2000001 },
  }) as Order;

/** Resolves to 'blocked' when `work` does not settle in time. */
const within = <T>(work: T | Promise<T>, ms = 2_000) =>
  Promise.race([
    Promise.resolve(work),
    new Promise<'blocked'>((resolve) => setTimeout(() => resolve('blocked'), ms)),
  ]);

/** Holds a unit of work open after `write`, until `finish` or `fail` is called. */
async function stalled(p: Persistence, write: (repos: Repositories) => Promise<void>) {
  let finish!: () => void;
  let fail!: (error: Error) => void;
  const gate = new Promise<void>((resolve, reject) => ([finish, fail] = [resolve, reject]));
  let started!: () => void;
  const running = new Promise<void>((resolve) => (started = resolve));
  const done = p.transaction(async (repos) => {
    await write(repos);
    started();
    await gate;
  });
  await Promise.race([running, done]);
  return { done, finish, fail };
}

it('refuses to update or delete the records of evidence in the database', async () => {
  const db = new PGlite();
  cleanups.push(() => db.close());
  const p = await createPostgresPersistence(pgliteDatabase(db));
  await p.seed(seed);
  await p.orders.save(order('a', 'disputed'), SEEDED);
  const record: OrderEvidence = {
    id: 'evd_1',
    orderId: 'a',
    actor: 'merchant',
    category: 'other',
    contentType: 'image/png',
    size: 1,
    hash: 'aa',
    at: '2026-11-08T12:00:00.000Z',
  };
  await p.evidence.add(record, new Uint8Array([1]));
  for (const statement of [
    "UPDATE order_evidence SET order_id = 'b'",
    'DELETE FROM order_evidence',
    'TRUNCATE order_evidence CASCADE',
    "UPDATE order_evidence_files SET content = ''",
  ])
    await expect(db.query(statement)).rejects.toThrow(/append-only/);
  expect(await p.evidence.byOrder('a')).toEqual([record]);
});

it('refuses to update or delete the history in the database', async () => {
  const db = new PGlite();
  cleanups.push(() => db.close());
  const p = await createPostgresPersistence(pgliteDatabase(db));
  await p.seed(seed);
  await p.orders.save(order('a', 'created'), SEEDED);
  for (const statement of [
    "UPDATE order_history SET order_id = 'b'",
    'DELETE FROM order_history',
    'TRUNCATE order_history',
  ])
    await expect(db.query(statement)).rejects.toThrow(/append-only/);
  expect(await p.history.ofOrder('a')).toHaveLength(1);
});

describe.each(adapters)('%s persistence', (name, create) => {
  // PGlite has a single connection, so nothing can run beside an open transaction.
  const concurrent = it.skipIf(name === 'pglite');

  const seeded = async () => {
    const persistence = await create();
    await persistence.seed(seed);
    return persistence;
  };

  it('keeps the transactions of an order, and deletes only the expired ones never submitted', async () => {
    const p = await seeded();
    await p.orders.save(order('a', 'created'), SEEDED);
    await p.orders.save(order('b', 'created'), SEEDED);
    const transaction = (id: string, more: Partial<OrderTransaction> = {}): OrderTransaction => ({
      id,
      orderId: 'a',
      action: 'lock',
      actor: 'merchant',
      built: { chain: 'stellar:testnet', payload: 'built' },
      expiresAt: '2026-12-28T12:00:00.000Z',
      submittedAt: null,
      txHash: null,
      confirmed: false,
      ...more,
    });
    const sent = transaction('sent', { submittedAt: '2026-12-28T11:59:30.000Z' });
    const valid = transaction('valid', { expiresAt: '2026-12-28T12:00:00.001Z' });
    const other = transaction('other', { orderId: 'b' });
    for (const t of [transaction('unsent'), { ...sent, submittedAt: null }, valid, other])
      await p.transactions.save(t);
    await p.transactions.save(sent);

    await p.transactions.deleteUnsent('a', '2026-12-28T12:00:00.000Z');

    expect(await p.transactions.get('unsent')).toBeUndefined();
    expect(await p.transactions.get('other')).toEqual(other);
    expect(await p.transactions.byOrder('a')).toEqual([sent, valid]);
  });

  it('stores an entry with every change of status, and none without one', async () => {
    const p = await seeded();
    await p.orders.save(order('a', 'created'), SEEDED);
    // The same status needs no entry and adds none.
    await p.orders.save({ ...order('a', 'created'), rejectedEscrowId: 'x' });
    await expect(p.orders.save(order('a', 'cancelled'))).rejects.toThrow(/history entry/);
    await expect(p.orders.save(order('b', 'created'))).rejects.toThrow(/history entry/);
    expect((await p.orders.get('a'))?.status).toBe('created');
    expect(await p.orders.get('b')).toBeUndefined();
    await p.orders.save(order('a', 'cancelled'), {
      actor: 'chain',
      reason: 'escrow_event',
      txHash: 'tx',
      evidenceHash: 'proof',
    });
    expect(await p.history.ofOrder('a')).toMatchObject([
      { from: null, to: 'created' },
      { from: 'created', to: 'cancelled', txHash: 'tx', evidenceHash: 'proof' },
    ]);
  });

  it('leaves no entry when a unit of work rolls back', async () => {
    const p = await seeded();
    await expect(
      p.transaction(async (repos) => {
        await repos.orders.save(order('a', 'created'), SEEDED);
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(await p.history.ofOrder('a')).toEqual([]);
  });

  it('reads a page of the history of one order', async () => {
    const p = await seeded();
    await p.orders.save(order('a', 'created'), SEEDED);
    await p.orders.save(order('b', 'created'), SEEDED);
    await p.orders.save(order('a', 'escrow_locked'), SEEDED);
    await p.orders.save(order('a', 'fiat_sent'), SEEDED);
    const page = async (offset: number, limit: number) =>
      (await p.history.ofOrder('a', { offset, limit, evidenceOf: 'merchant' })).map((e) => e.to);
    expect(await page(0, 2)).toEqual(['created', 'escrow_locked']);
    expect(await page(2, 2)).toEqual(['fiat_sent']);
    expect(await page(3, 2)).toEqual([]);
  });

  it('keeps the evidence of an order with its file and its history entry', async () => {
    const p = await seeded();
    await p.orders.save(order('ord_e', 'disputed'), SEEDED);
    const evidence = (id: string, actor: OrderEvidence['actor'], hash: string): OrderEvidence => ({
      id,
      orderId: 'ord_e',
      actor,
      category: 'payment_receipt',
      contentType: 'image/png',
      size: 3,
      hash,
      at: '2026-11-08T12:00:00.000Z',
    });
    const bytes = new Uint8Array([0, 255, 128]);
    const first = evidence('evd_1', 'merchant', 'aa');
    await p.evidence.add(first, bytes);
    await p.evidence.add(evidence('evd_2', 'integrator', 'aa'), bytes);

    expect((await p.evidence.byOrder('ord_e')).map((e) => e.id)).toEqual(['evd_1', 'evd_2']);
    expect((await p.evidence.byOrder('ord_e'))[0]).toEqual(first);
    expect(await p.evidence.byOrder('ord_other')).toEqual([]);
    expect(await p.evidence.file('evd_1')).toEqual(bytes);
    expect(await p.evidence.file('evd_9')).toBeUndefined();
    expect((await p.history.ofOrder('ord_e')).slice(1)).toMatchObject([
      { reason: 'evidence_added', actor: 'merchant', evidenceHash: 'aa', to: 'disputed' },
      { reason: 'evidence_added', actor: 'integrator', evidenceHash: 'aa', to: 'disputed' },
    ]);

    const page = (offset: number) =>
      p.history.ofOrder('ord_e', { offset, limit: 1, evidenceOf: 'integrator' });
    expect(await page(0)).toMatchObject([{ reason: 'order_created' }]);
    expect(await page(1)).toMatchObject([{ reason: 'evidence_added', actor: 'integrator' }]);
    expect(await page(2)).toEqual([]);

    await expect(
      p.transaction(async (repos) => {
        await repos.evidence.add(evidence('evd_3', 'merchant', 'bb'), bytes);
        throw new Error('rolled back');
      }),
    ).rejects.toThrow('rolled back');
    expect(await p.evidence.byOrder('ord_e')).toHaveLength(2);
    expect(await p.evidence.file('evd_3')).toBeUndefined();
    expect(await p.history.ofOrder('ord_e')).toHaveLength(3);
  });

  it('lists the open orders of a network, oldest first', async () => {
    const p = await seeded();
    for (const [id, status] of [
      ['b', 'fiat_sent'],
      ['a', 'created'],
      ['c', 'released'],
    ] as const)
      await p.orders.save(order(id, status), SEEDED);
    await p.orders.save(
      { ...order('d', 'created'), chain: 'solana:devnet' } as unknown as Order,
      SEEDED,
    );
    expect((await p.orders.open('stellar:testnet')).map((o) => o.id)).toEqual(['b', 'a']);
  });

  it('finds an order by its escrow reference', async () => {
    const p = await seeded();
    await p.orders.save(order('a', 'created'), SEEDED);
    await p.orders.save(order('b', 'created'), SEEDED);
    await p.orders.save(order('b', 'cancelled'), SEEDED);
    expect(await p.orders.byExternalRef(externalRefOf('b'))).toEqual(order('b', 'cancelled'));
    expect(await p.orders.byExternalRef(externalRefOf('c'))).toBeUndefined();
  });

  it('keeps balances on reseed and replaces keys and account links', async () => {
    const p = await seeded();
    await p.integrators.setBalance('int_wallet', 1.0000001);
    await p.seed({ ...seed, integratorKeys: [], merchantAccounts: [] });
    expect((await p.integrators.get('int_wallet'))?.prefundedBalanceUsdc).toBe(1.0000001);
    expect(await p.integrators.keys()).toEqual([]);
    expect(await p.merchants.accounts()).toEqual([]);
    expect(await p.merchants.list()).toEqual(DEMO_MERCHANTS);
  });

  it('sums only open orders, exactly', async () => {
    const p = await seeded();
    await p.orders.save(order('a', 'created'), SEEDED);
    await p.orders.save(order('b', 'escrow_locked'), SEEDED);
    await p.orders.save(order('c', 'released'), SEEDED);
    expect(await p.orders.reservedFeesUsdc('int_wallet')).toBe(0.4000002);
    expect(await p.orders.committedUsdc('mer_andes')).toBe(0.2000004);
    await p.orders.save(order('a', 'cancelled'), SEEDED);
    expect(await p.orders.committedUsdc('mer_andes')).toBe(0.1000002);
    expect((await p.orders.byIntegrator('int_wallet')).map((o) => o.id)).toEqual(['a', 'b', 'c']);
  });

  it('stores quotes and idempotency keys', async () => {
    const p = await seeded();
    const quote = { id: 'q1', integratorId: 'int_wallet', rate: 9.792 } as any;
    await p.quotes.save(quote);
    expect(await p.quotes.get('q1')).toEqual(quote);
    await p.quotes.delete('q1');
    expect(await p.quotes.get('q1')).toBeUndefined();
    const record = { integratorId: 'int_wallet', key: 'k', fingerprint: 'f', orderId: 'a' };
    await p.idempotencyKeys.insert(record);
    expect(await p.idempotencyKeys.get('int_wallet', 'k')).toEqual(record);
    expect(await p.idempotencyKeys.get('int_payments', 'k')).toBeUndefined();
    await expect(p.idempotencyKeys.insert(record)).rejects.toThrow();
  });

  it('finds the order of a quote, and lets a quote create only one order', async () => {
    const p = await seeded();
    const fromQuote = { ...order('a', 'created'), quoteId: 'q1' };
    await p.orders.save(fromQuote, SEEDED);
    await p.orders.save({ ...fromQuote, status: 'cancelled' }, SEEDED);
    expect(await p.orders.byQuote('q1')).toEqual({ ...fromQuote, status: 'cancelled' });
    expect(await p.orders.byQuote('q2')).toBeUndefined();
    await expect(
      p.orders.save({ ...order('b', 'created'), quoteId: 'q1' }, SEEDED),
    ).rejects.toThrow();
    expect(await p.orders.get('b')).toBeUndefined();
  });

  it('deletes the quotes that expired at or before the cutoff', async () => {
    const p = await seeded();
    for (const [id, expiresAt] of [
      ['old', '2026-11-08T11:59:59.999Z'],
      ['edge', '2026-11-08T12:00:00.000Z'],
      ['live', '2026-11-08T12:00:00.001Z'],
    ])
      await p.quotes.save({ id, expiresAt } as any);
    await p.quotes.deleteExpired('2026-11-08T12:00:00.000Z');
    expect(await p.quotes.get('old')).toBeUndefined();
    expect(await p.quotes.get('edge')).toBeUndefined();
    expect(await p.quotes.get('live')).toBeDefined();
  });

  it('applies an event key once and keeps one cursor per chain', async () => {
    const p = await seeded();
    const key = { chain: 'stellar:testnet', txHash: 'h', eventIndex: 0 } as const;
    expect(await p.chainEvents.markApplied(key)).toBe(true);
    expect(await p.chainEvents.markApplied(key)).toBe(false);
    expect(await p.chainEvents.isApplied(key)).toBe(true);
    expect(await p.chainEvents.isApplied({ ...key, eventIndex: 1 })).toBe(false);
    await p.chainEvents.setCursor('stellar:testnet', '1');
    await p.chainEvents.setCursor('stellar:testnet', '2');
    expect(await p.chainEvents.cursor('stellar:testnet')).toBe('2');
    expect(await p.chainEvents.cursor('stellar:pubnet')).toBeUndefined();
  });

  it('rolls a unit of work back when it throws', async () => {
    const p = await seeded();
    await expect(
      p.transaction(async (repos) => {
        await repos.orders.save(order('a', 'created'), SEEDED);
        await repos.integrators.setBalance('int_wallet', 0);
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(await p.orders.get('a')).toBeUndefined();
    expect((await p.integrators.get('int_wallet'))?.prefundedBalanceUsdc).toBe(
      DEMO_INTEGRATORS[0].prefundedBalanceUsdc,
    );
  });

  concurrent('keeps writes made outside a unit of work that rolls back', async () => {
    const p = await seeded();
    const unit = await stalled(p, (repos) => repos.orders.save(order('a', 'created'), SEEDED));
    const quote = { id: 'q1', integratorId: 'int_wallet' } as any;
    await p.quotes.save(quote);
    unit.fail(new Error('boom'));
    await expect(unit.done).rejects.toThrow('boom');
    expect(await p.quotes.get('q1')).toEqual(quote);
    expect(await p.orders.get('a')).toBeUndefined();
  });

  concurrent('reads a committed snapshot without waiting for a stalled write', async () => {
    const p = await seeded();
    const unit = await stalled(p, (repos) => repos.orders.save(order('a', 'created'), SEEDED));
    const seen = await within(
      p.snapshot(async (repos) => {
        const before = await repos.orders.get('a');
        unit.finish();
        await unit.done;
        return [before, await repos.orders.get('a')];
      }),
    );
    unit.finish();
    await unit.done;
    expect(seen).toEqual([undefined, undefined]);
    expect(await p.orders.get('a')).toEqual(order('a', 'created'));
  });

  it('refuses writes in a snapshot', async () => {
    const p = await seeded();
    await expect(
      p.snapshot((repos) => repos.orders.save(order('a', 'created'), SEEDED)),
    ).rejects.toThrow(/read-only/i);
    expect(await p.orders.get('a')).toBeUndefined();
  });

  concurrent('answers the balance while a write is stalled', async () => {
    const persistence = await create();
    await persistence.seed(seed);
    const ctx = setup({ persistence });
    const unit = await stalled(persistence, async () => undefined);
    const res = await within(ctx.call('/v1/balance', { key: KEYS.wallet }));
    unit.finish();
    await unit.done;
    expect(res === 'blocked' ? res : res.status).toBe(200);
  });

  it('stores nothing when the configured account links conflict', async () => {
    const p = await create();
    await expect(
      seedPersistence(p, {
        ...seed,
        defaultChain: 'stellar:testnet',
        merchantAccounts: [
          { merchantId: 'mer_andes', account: 'account-1' },
          { merchantId: 'mer_andes', account: 'account-2' },
        ],
      }),
    ).rejects.toThrow(/Duplicate merchant account/);
    expect(await p.merchants.list()).toEqual([]);
  });

  async function apiWith(overrides: Partial<Seed>) {
    const persistence = await create();
    const config = { ...seed, ...overrides };
    await persistence.seed(seedOf(config));
    return setup({ persistence });
  }

  const quoteOf = async (ctx: Awaited<ReturnType<typeof apiWith>>) =>
    (await (await ctx.call('/v1/quotes', { key: KEYS.wallet, body: buyBo })).json()).quote.id;

  const orderFrom = (
    ctx: Awaited<ReturnType<typeof apiWith>>,
    quoteId: string,
    idempotencyKey = `idem_${quoteId}`,
  ) =>
    ctx.call('/v1/orders', {
      key: KEYS.wallet,
      headers: { 'Idempotency-Key': idempotencyKey },
      body: { quoteId, endUserRef: 'u', endUserAccount: END_USER },
    });

  const race = async (ctx: Awaited<ReturnType<typeof apiWith>>) => {
    const quotes = [];
    for (let i = 0; i < 5; i++) quotes.push(await quoteOf(ctx));
    return (await Promise.all(quotes.map((id) => orderFrom(ctx, id)))).map((r) => r.status).sort();
  };

  it('creates a single order from concurrent requests for one quote', async () => {
    const ctx = await apiWith({});
    const id = await quoteOf(ctx);
    const results = await Promise.all(Array.from({ length: 5 }, () => orderFrom(ctx, id)));
    expect(results.map((r) => r.status).sort()).toEqual([200, 200, 200, 200, 201]);
    const ids = await Promise.all(results.map(async (r) => (await r.json()).order.id));
    expect(new Set(ids).size).toBe(1);
    const listed = await (await ctx.call('/v1/orders', { key: KEYS.wallet })).json();
    expect(listed.orders).toHaveLength(1);
  });

  it('does not over-commit merchant capacity under concurrent orders', async () => {
    const [merchant] = DEMO_MERCHANTS;
    const ctx = await apiWith({ merchants: [{ ...merchant, capacityUsdc: 150 }] });
    expect(await race(ctx)).toEqual([201, 409, 409, 409, 409]);
  });

  it('does not over-reserve the integrator balance under concurrent orders', async () => {
    const [integrator] = DEMO_INTEGRATORS;
    const ctx = await apiWith({
      integrators: [{ ...integrator, prefundedBalanceUsdc: integrator.feeBps * 0.015 }],
    });
    expect(await race(ctx)).toEqual([201, 402, 402, 402, 402]);
  });
});

describe('API reads against persistence', () => {
  it('reports a storage failure during merchant authentication as a server error', async () => {
    const memory = createMemoryPersistence(seed);
    let fail = false;
    const persistence: Persistence = {
      ...memory,
      merchants: {
        ...memory.merchants,
        accounts: async () => {
          if (fail) throw new Error('database down');
          return memory.merchants.accounts();
        },
      },
    };
    const ctx = setup({ persistence });
    await memory.seed({
      ...seed,
      merchantAccounts: [{ merchantId: 'mer_andes', account: ctx.merchantKp.publicKey }],
    });
    const { token } = await (await ctx.merchantLogin()).json();
    fail = true;
    const res = await ctx.call('/v1/merchants/me/orders', { token });
    expect(res.status).toBe(500);
  });

  it('reads the balance from one snapshot, so a release cannot slip in between', async () => {
    const memory = createMemoryPersistence(seed);
    await memory.orders.save(order('a', 'fiat_sent'), SEEDED);
    const persistence: Persistence = {
      ...memory,
      orders: {
        ...memory.orders,
        // A release landing between the balance reads of a request that has no unit of work.
        reservedFeesUsdc: async (id) => {
          await memory.orders.save(order('a', 'released'), SEEDED);
          return memory.orders.reservedFeesUsdc(id);
        },
      },
    };
    const ctx = setup({ persistence });
    const balance = await (await ctx.call('/v1/balance', { key: KEYS.wallet })).json();
    expect(balance.reservedUsdc).toBe(0.2000001);
  });
});

describe.runIf(serverUrl)('PostgreSQL connection failures', () => {
  const open = (config: pg.PoolConfig = {}) => {
    const database = createPgDatabase({ connectionString: serverUrl, ...config });
    cleanups.push(() => database.close());
    return database;
  };

  it('fails only the unit of work whose connection the server drops', async () => {
    const database = open();
    await expect(
      database.transaction(async (sql) => {
        const { rows } = await sql.query('SELECT pg_backend_pid() AS pid');
        await open().query('SELECT pg_terminate_backend($1)', [rows[0].pid]);
        await new Promise((resolve) => setTimeout(resolve, 200));
        await sql.query('SELECT 1');
      }),
    ).rejects.toThrow();
    expect((await database.query('SELECT 1 AS ok')).rows).toEqual([{ ok: 1 }]);
  });

  it('gives up on a lock another unit of work does not release', async () => {
    const holder = open();
    const waiter = open({ lock_timeout: 100 });
    await holder.transaction(async (sql) => {
      await sql.query('SELECT pg_advisory_xact_lock(9999)');
      await expect(
        waiter.transaction((other) => other.query('SELECT pg_advisory_xact_lock(9999)')),
      ).rejects.toThrow(/lock timeout/);
    });
  });

  it('sets default timeouts on every connection', async () => {
    const { rows } = await open().query(
      `SELECT current_setting('lock_timeout') AS lock, current_setting('statement_timeout') AS statement,
       current_setting('idle_in_transaction_session_timeout') AS idle`,
    );
    expect(rows).toEqual([{ lock: '10s', statement: '15s', idle: '15s' }]);
  });

  it('bounds every query on the client, beyond the server statement timeout', async () => {
    const limit = await open().transaction(
      async (sql) => (sql as any).connectionParameters.query_timeout,
    );
    expect(limit).toBe(20_000);
  });

  it('recovers after a query the client gave up on', async () => {
    const database = open({ query_timeout: 100, max: 1 });
    await expect(database.transaction((sql) => sql.query('SELECT pg_sleep(1)'))).rejects.toThrow(
      /timeout/i,
    );
    expect((await database.query('SELECT 1 AS ok')).rows).toEqual([{ ok: 1 }]);
  });
});

describe.each(durable)('%s restart', (_name, backend) => {
  it('keeps orders, balances, the ledger and chain progress', async () => {
    const { open } = await backend();
    const first = await open();
    await first.seed(seed);
    await first.orders.save({ ...order('a', 'created'), quoteId: 'q0' }, SEEDED);
    await first.integrators.setBalance('int_wallet', 5);
    await first.ledger.addFee({ integratorId: 'int_wallet', orderId: 'a', amountUsdc: 1, at: 't' });
    await first.ledger.addInsurance('a', 0.1);
    await first.chainEvents.setCursor('stellar:testnet', '7');
    const quote = { id: 'q1', integratorId: 'int_wallet' } as any;
    const record = { integratorId: 'int_wallet', key: 'k', fingerprint: 'f', orderId: 'a' };
    await first.quotes.save(quote);
    await first.idempotencyKeys.insert(record);

    const second = await open();
    await second.seed(seed);
    expect(await second.orders.byQuote('q0')).toEqual({ ...order('a', 'created'), quoteId: 'q0' });
    expect((await second.integrators.get('int_wallet'))?.prefundedBalanceUsdc).toBe(5);
    expect(await second.ledger.fees('int_wallet')).toHaveLength(1);
    expect(await second.ledger.insuranceUsdc()).toBe(0.1);
    expect(await second.chainEvents.cursor('stellar:testnet')).toBe('7');
    expect(await second.quotes.get('q1')).toEqual(quote);
    expect(await second.idempotencyKeys.get('int_wallet', 'k')).toEqual(record);
    expect(await second.merchants.list()).toEqual(DEMO_MERCHANTS);
    expect(await second.integrators.keys()).toEqual(seed.integratorKeys);
  });
});

it('gives stored orders their escrow reference and timeouts when upgrading', async () => {
  const db = new PGlite();
  cleanups.push(() => db.close());
  const database = pgliteDatabase(db);
  await migrate(database, 3);
  // The previous schema had neither the timeouts nor the accounts, and nothing can fill the accounts.
  const {
    paymentTimeoutSecs,
    confirmationTimeoutSecs,
    paymentDeadline,
    endUserAccount: _,
    merchantAccount: __,
    ...stored
  } = {
    ...order('ord_old', 'created'),
    paymentTimeoutSecs: 300,
    confirmationTimeoutSecs: 900,
    paymentDeadline: null,
  };
  await db.query(
    `INSERT INTO orders (id, integrator_id, merchant_id, status, escrow_usdc, fee_usdc, data)
     VALUES ($1, 'int_wallet', 'mer_andes', 'created', 1, 1, $2)`,
    [stored.id, JSON.stringify(stored)],
  );
  const p = await createPostgresPersistence(database);
  const upgraded = await p.orders.byExternalRef(externalRefOf(stored.id));
  expect(upgraded).toEqual({
    ...stored,
    paymentTimeoutSecs,
    confirmationTimeoutSecs,
    paymentDeadline,
  });
  expect(() => escrowTermsOf(upgraded!)).toThrow('ord_old has no');
});
