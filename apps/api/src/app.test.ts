import { describe, expect, it } from 'vitest';
import type { RateSource } from './rates/port';
import { KEYS, buyBo, sellBo, setup } from './test-helpers';

describe('GET /health', () => {
  it('returns ok with the network', async () => {
    const res = await setup().call('/health');
    expect(await res.json()).toEqual({ ok: true, network: 'testnet' });
  });
});

describe('integrator API key auth', () => {
  it('rejects a request without a key', async () => {
    const res = await setup().call('/v1/corridors');
    expect(res.status).toBe(401);
    expect((await res.json()).error.code).toBe('missing_api_key');
  });

  it('returns the same response for any invalid key', async () => {
    const { call } = setup();
    const short = await call('/v1/balance', { key: 'x' });
    const nearMiss = await call('/v1/balance', { key: KEYS.wallet.slice(0, -1) + '0' });
    expect(short.status).toBe(401);
    expect(nearMiss.status).toBe(401);
    expect(await short.json()).toEqual(await nearMiss.json());
  });

  it('accepts a valid key via X-API-Key or Bearer', async () => {
    const { app, call } = setup();
    expect((await call('/v1/balance', { key: KEYS.wallet })).status).toBe(200);
    const bearer = await app.request('/v1/balance', {
      headers: { Authorization: `Bearer ${KEYS.wallet}` },
    });
    expect((await bearer.json()).integratorId).toBe('int_wallet');
  });
});

describe('GET /v1/corridors', () => {
  it('lists configured countries with currency and rails, without internal pricing', async () => {
    const { corridors } = await (await setup().call('/v1/corridors', { key: KEYS.wallet })).json();
    expect(corridors.map((c: { country: string }) => c.country)).toEqual(['BO', 'BR', 'PE', 'MX']);
    expect(corridors[0]).toEqual({
      country: 'BO',
      currency: 'BOB',
      fiatDecimals: 2,
      rails: ['qr_simple', 'bank_transfer'],
      sides: ['buy', 'sell'],
      orderKinds: { buy: ['transfer'], sell: ['transfer', 'qr_payment'] },
      rateSource: 'demo',
      rateAsOf: '2026-11-08T12:00:00.000Z',
    });
  });
});

describe('POST /v1/quotes', () => {
  it('returns an end-user quote exposing only the integrator fee', async () => {
    const res = await setup().call('/v1/quotes', { key: KEYS.wallet, body: buyBo });
    const { quote } = await res.json();
    expect(res.status).toBe(200);
    expect(quote).toEqual({
      side: 'buy',
      country: 'BO',
      fiatCurrency: 'BOB',
      rail: 'qr_simple',
      kind: 'transfer',
      rate: 9.792,
      fiatAmount: 979.2,
      usdcAmount: 100,
      integratorFeeUsdc: 0.3,
      expiresAt: '2026-11-08T12:05:00.000Z',
      rateSource: 'demo',
      rateAsOf: '2026-11-08T12:00:00.000Z',
    });
  });

  it('maps QuoteError to a 400 with its code', async () => {
    const { call } = setup();
    const rail = await call('/v1/quotes', { key: KEYS.wallet, body: { ...buyBo, rail: 'pix' } });
    expect(rail.status).toBe(400);
    expect((await rail.json()).error).toEqual({
      code: 'unsupported_rail',
      message: 'Rail pix is not available in BO',
    });
    const amount = await call('/v1/quotes', { key: KEYS.wallet, body: { ...buyBo, amount: -5 } });
    expect((await amount.json()).error.code).toBe('invalid_amount');
  });

  it('rejects countries without pricing, invalid bodies and malformed JSON', async () => {
    const { app, call } = setup();
    const country = await call('/v1/quotes', {
      key: KEYS.wallet,
      body: { ...buyBo, country: 'CL' },
    });
    expect((await country.json()).error.code).toBe('unsupported_country');
    const invalid = await call('/v1/quotes', {
      key: KEYS.wallet,
      body: { ...buyBo, side: 'swap' },
    });
    expect(invalid.status).toBe(400);
    expect((await invalid.json()).error.code).toBe('invalid_request');
    const malformed = await app.request('/v1/quotes', {
      method: 'POST',
      headers: { 'X-API-Key': KEYS.wallet },
      body: '{',
    });
    expect((await malformed.json()).error.code).toBe('invalid_json');
  });
});

describe('POST /v1/orders', () => {
  const order = (body: object) => ({ key: KEYS.wallet, body: { endUserRef: 'user-42', ...body } });

  it('creates an order matched to the best merchant for the corridor', async () => {
    const { call } = setup();
    const res = await call('/v1/orders', order(buyBo));
    const body = await res.json();
    expect(res.status).toBe(201);
    expect(body.order).toMatchObject({
      status: 'created',
      merchantId: 'mer_andes',
      endUserRef: 'user-42',
      integratorFeeUsdc: 0.3,
    });
    expect(body.order.breakdown).toBeUndefined();
    const br = await (
      await call('/v1/orders', order({ ...buyBo, country: 'BR', rail: 'pix' }))
    ).json();
    expect(br.order.merchantId).toBe('mer_rio');
  });

  it('requires a QR payee only for sell qr_payment orders', async () => {
    const { call } = setup();
    const missing = await call('/v1/orders', order({ ...sellBo, kind: 'qr_payment' }));
    expect((await missing.json()).error.code).toBe('invalid_request');
    const ok = await call(
      '/v1/orders',
      order({ ...sellBo, kind: 'qr_payment', payee: { qrPayload: '000201...' } }),
    );
    expect((await ok.json()).order).toMatchObject({
      kind: 'qr_payment',
      payee: { qrPayload: '000201...' },
    });
    const buyQr = await call(
      '/v1/orders',
      order({ ...buyBo, kind: 'qr_payment', payee: { qrPayload: '000201...' } }),
    );
    expect((await buyQr.json()).error.code).toBe('unsupported_order_kind');
    const transferPayee = await call(
      '/v1/orders',
      order({ ...sellBo, payee: { qrPayload: '000201...' } }),
    );
    expect((await transferPayee.json()).error.code).toBe('invalid_request');
  });

  it('returns 409 no_merchant_capacity when no merchant can commit the amount', async () => {
    const { call } = setup();
    const res = await call('/v1/orders', order({ ...buyBo, amount: 50_000 }));
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe('no_merchant_capacity');
  });

  it('counts open orders against merchant capacity', async () => {
    const { call } = setup();
    expect((await call('/v1/orders', order({ ...buyBo, amount: 15_000 }))).status).toBe(201);
    expect((await call('/v1/orders', order({ ...buyBo, amount: 10_000 }))).status).toBe(409);
  });

  it('returns 402 insufficient_balance when the prefunded balance cannot cover the fee', async () => {
    const { call } = setup({
      integrators: [
        { id: 'int_wallet', name: 'Demo Wallet', feeBps: 30, prefundedBalanceUsdc: 0.2 },
      ],
    });
    const res = await call('/v1/orders', order(buyBo));
    expect(res.status).toBe(402);
    expect((await res.json()).error.code).toBe('insufficient_balance');
  });
});

describe('POST /v1/orders idempotency', () => {
  const withKey = (key: string, body: object = buyBo, apiKey: string = KEYS.wallet) => ({
    key: apiKey,
    body: { endUserRef: 'user-42', ...body },
    headers: { 'Idempotency-Key': key },
  });

  it('returns the original order for the same key and body without pricing or creating again', async () => {
    let rateCalls = 0;
    const rates: RateSource = {
      get: async () => ({
        midRate: rateCalls++ === 0 ? 10 : 11,
        source: 'coingecko',
        asOf: '2026-11-08T12:00:00.000Z',
        degraded: false,
      }),
    };
    const { call } = setup({ rates });
    const first = await call('/v1/orders', withKey('order-1'));
    expect(first.status).toBe(201);
    const original = await first.json();
    const replay = await call('/v1/orders', withKey('order-1'));
    expect(replay.status).toBe(201);
    expect(await replay.json()).toEqual(original);
    expect(rateCalls).toBe(1);
    const { orders } = await (await call('/v1/orders', { key: KEYS.wallet })).json();
    expect(orders).toHaveLength(1);
    expect(orders[0].id).toBe(original.order.id);
  });

  it('rejects the same key with a different body and creates no second order', async () => {
    const { call } = setup();
    const first = await call('/v1/orders', withKey('order-body'));
    const created = (await first.json()).order;
    const conflict = await call('/v1/orders', withKey('order-body', { ...buyBo, amount: 101 }));
    expect(conflict.status).toBe(409);
    expect((await conflict.json()).error.code).toBe('idempotency_key_conflict');
    const { orders } = await (await call('/v1/orders', { key: KEYS.wallet })).json();
    expect(orders.map((o: { id: string }) => o.id)).toEqual([created.id]);
  });

  it('scopes keys to the integrator', async () => {
    const { call } = setup();
    const wallet = await call('/v1/orders', withKey('shared-key', buyBo, KEYS.wallet));
    const payments = await call('/v1/orders', withKey('shared-key', buyBo, KEYS.payments));
    expect(wallet.status).toBe(201);
    expect(payments.status).toBe(201);
    const walletOrder = (await wallet.json()).order;
    const paymentsOrder = (await payments.json()).order;
    expect(walletOrder.id).not.toBe(paymentsOrder.id);
    const replay = await call('/v1/orders', withKey('shared-key', buyBo, KEYS.wallet));
    expect((await replay.json()).order.id).toBe(walletOrder.id);
  });

  it('creates a single order for concurrent requests with the same key', async () => {
    let rateCalls = 0;
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const rates: RateSource = {
      get: async () => {
        rateCalls++;
        markStarted();
        await gate;
        return {
          midRate: 10,
          source: 'coingecko',
          asOf: '2026-11-08T12:00:00.000Z',
          degraded: false,
        };
      },
    };
    const { call } = setup({ rates });
    const request = () => call('/v1/orders', withKey('concurrent-key'));
    const first = request();
    const second = request();
    await started;
    await new Promise((resolve) => setTimeout(resolve, 0));
    release();
    const [r1, r2] = await Promise.all([first, second]);
    expect([r1.status, r2.status]).toEqual([201, 201]);
    const [o1, o2] = [(await r1.json()).order, (await r2.json()).order];
    expect(o1.id).toBe(o2.id);
    expect(rateCalls).toBe(1);
    const { orders } = await (await call('/v1/orders', { key: KEYS.wallet })).json();
    expect(orders).toHaveLength(1);
  });

  it('rejects an invalid key and does not consume it when creation fails', async () => {
    const { call } = setup();
    const invalid = await call('/v1/orders', {
      ...withKey('bad-key'),
      headers: { 'Idempotency-Key': '' },
    });
    expect(invalid.status).toBe(400);
    expect((await invalid.json()).error.code).toBe('invalid_idempotency_key');

    let degraded = true;
    const rates: RateSource = {
      get: async () => ({
        midRate: 10,
        source: 'demo',
        asOf: '2026-11-08T12:00:00.000Z',
        degraded,
      }),
    };
    const failing = setup({ rates });
    const failed = await failing.call('/v1/orders', withKey('retry-key'));
    expect(failed.status).toBe(503);
    degraded = false;
    const retried = await failing.call('/v1/orders', withKey('retry-key'));
    expect(retried.status).toBe(201);
  });
});

describe('integrator scoping', () => {
  it("lists and reads only the caller's orders", async () => {
    const { call } = setup();
    const { order } = await (
      await call('/v1/orders', { key: KEYS.wallet, body: { ...buyBo, endUserRef: 'u1' } })
    ).json();
    expect((await call(`/v1/orders/${order.id}`, { key: KEYS.wallet })).status).toBe(200);
    const other = await call(`/v1/orders/${order.id}`, { key: KEYS.payments });
    expect(other.status).toBe(404);
    expect((await other.json()).error.code).toBe('order_not_found');
    expect((await (await call('/v1/orders', { key: KEYS.payments })).json()).orders).toEqual([]);
    const mine = await (await call('/v1/orders', { key: KEYS.wallet })).json();
    expect(mine.orders.map((o: { id: string }) => o.id)).toEqual([order.id]);
  });

  it('returns a JSON 404 for unknown routes', async () => {
    const res = await setup().call('/quotes');
    expect(res.status).toBe(404);
    expect((await res.json()).error.code).toBe('not_found');
  });
});

describe('reference rates', () => {
  const rates: RateSource = {
    get: async (country) => ({
      midRate: country === 'BO' ? 10 : 1,
      source: 'coingecko',
      asOf: '2026-11-08T12:00:00.000Z',
      degraded: false,
    }),
  };

  it('prices integrator quotes, orders and the public demo from the injected rate source', async () => {
    const { call } = setup({ rates });
    const { quote } = await (await call('/v1/quotes', { key: KEYS.wallet, body: buyBo })).json();
    const { quote: demo } = await (await call('/v1/demo/quote', { body: buyBo })).json();
    const order = await call('/v1/orders', {
      key: KEYS.wallet,
      body: { ...buyBo, endUserRef: 'user-rate' },
    });
    expect(quote.rate).toBe(10.2);
    expect(demo.rate).toBe(10.2);
    expect(order.status).toBe(201);
    expect((await order.json()).order.rate).toBe(10.2);
  });

  it('returns the rate source and time on quotes, orders and corridors', async () => {
    const { call } = setup({ rates });
    const { quote } = await (await call('/v1/quotes', { key: KEYS.wallet, body: buyBo })).json();
    expect(quote).toMatchObject({ rateSource: 'coingecko', rateAsOf: '2026-11-08T12:00:00.000Z' });
    const created = await call('/v1/orders', {
      key: KEYS.wallet,
      body: { ...buyBo, endUserRef: 'user-source' },
    });
    const { order } = await created.json();
    expect(order).toMatchObject({ rateSource: 'coingecko', rateAsOf: '2026-11-08T12:00:00.000Z' });
    const fetched = await (await call(`/v1/orders/${order.id}`, { key: KEYS.wallet })).json();
    expect(fetched.order.rateSource).toBe('coingecko');
    const { corridors } = await (await call('/v1/corridors', { key: KEYS.wallet })).json();
    expect(corridors[0]).toMatchObject({ country: 'BO', rateSource: 'coingecko' });
  });

  it('answers 503 on quotes and orders when the rate is degraded, while corridors and the demo still answer', async () => {
    const degraded: RateSource = {
      get: async () => ({
        midRate: 9.6,
        source: 'demo',
        asOf: '2026-11-08T12:00:00.000Z',
        degraded: true,
      }),
    };
    const { call } = setup({ rates: degraded });
    const q = await call('/v1/quotes', { key: KEYS.wallet, body: buyBo });
    expect(q.status).toBe(503);
    expect((await q.json()).error.code).toBe('reference_rate_unavailable');
    const o = await call('/v1/orders', {
      key: KEYS.wallet,
      body: { ...buyBo, endUserRef: 'user-degraded' },
    });
    expect(o.status).toBe(503);
    expect((await o.json()).error.code).toBe('reference_rate_unavailable');
    const { orders } = await (await call('/v1/orders', { key: KEYS.wallet })).json();
    expect(orders).toEqual([]);
    const corridors = await call('/v1/corridors', { key: KEYS.wallet });
    expect(corridors.status).toBe(200);
    expect((await corridors.json()).corridors[0].rateSource).toBe('demo');
    const demo = await call('/v1/demo/quote', { body: buyBo });
    expect(demo.status).toBe(200);
    expect((await demo.json()).quote).toMatchObject({ rate: 9.792, rateSource: 'demo' });
    expect((await call('/v1/demo/corridors')).status).toBe(200);
  });

  it('rejects unsupported countries and order kinds before looking up a rate', async () => {
    let calls = 0;
    const { call } = setup({
      rates: {
        get: async () => {
          calls++;
          throw new Error('unexpected rate lookup');
        },
      },
    });
    const country = await call('/v1/quotes', {
      key: KEYS.wallet,
      body: { ...buyBo, country: 'CL' },
    });
    expect((await country.json()).error.code).toBe('unsupported_country');
    const kind = await call('/v1/quotes', {
      key: KEYS.wallet,
      body: { ...buyBo, kind: 'qr_payment' },
    });
    expect((await kind.json()).error.code).toBe('unsupported_order_kind');
    expect(calls).toBe(0);
  });
});
