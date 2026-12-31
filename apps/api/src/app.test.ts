import { describe, expect, it } from 'vitest';
import type { RateSource } from './rates/port';
import { createStellarAdapter, createStellarKeypair } from '@kalea/chain-stellar';
import { createChainRegistry, type SettlementPort, type WalletAuthPort } from '@kalea/settlement';
import { DEMO_MERCHANTS, formatAccountRef, type ChainId } from '@kalea/shared';
import { END_USER, KEYS, buyBo, sellBo, setup } from './test-helpers';

const SOLANA_DEVNET: ChainId = 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1';

function mockSolanaAuth(): WalletAuthPort {
  return {
    chain: SOLANA_DEVNET,
    isValidAccount: (account) => account.startsWith(`${SOLANA_DEVNET}:`),
    createChallenge: async (account) => ({
      chain: SOLANA_DEVNET,
      account,
      message: `sign-in:${account}`,
      expiresAt: '2026-11-08T12:05:00.000Z',
    }),
    verifyChallenge: async (signed) =>
      signed.account ?? formatAccountRef(SOLANA_DEVNET, signed.signedMessage),
  };
}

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
      chains: ['stellar:testnet'],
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
      id: expect.stringMatching(/^qte_[0-9a-f-]{36}$/),
      chain: 'stellar:testnet',
      side: 'buy',
      country: 'BO',
      fiatCurrency: 'BOB',
      rail: 'qr_simple',
      kind: 'transfer',
      rate: 12.1074,
      fiatAmount: 1210.74,
      usdcAmount: 100,
      integratorFeeUsdc: 0.3,
      expiresAt: '2026-11-08T12:05:00.000Z',
      rateSource: 'demo',
      rateAsOf: '2026-11-08T12:00:00.000Z',
      rateCheckedBy: null,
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

  it('rejects quotes below the escrow minimum', async () => {
    const { call } = setup();
    // A sell of 1 USDC leaves the merchant 0.984 after the reward and the insurance.
    const body = { ...buyBo, side: 'sell', amount: 1, amountIn: 'usdc' };
    for (const res of [
      await call('/v1/demo/quote', { body }),
      await call('/v1/quotes', { key: KEYS.wallet, body }),
    ]) {
      expect(res.status).toBe(400);
      expect((await res.json()).error).toEqual({
        code: 'invalid_amount',
        message: 'Amount is too small: the recipient must get at least 1 USDC',
      });
    }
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

  it('computes quotes in the decimals of the requested chain and rejects disabled chains', async () => {
    const chainRegistry = createChainRegistry([
      createStellarAdapter({ chain: 'stellar:testnet', homeDomain: 'localhost' }),
      { chain: SOLANA_DEVNET, walletAuth: mockSolanaAuth() },
    ]);
    const { call } = setup({ chainRegistry });

    const corridorsRes = await call('/v1/corridors', { key: KEYS.wallet });
    const { corridors } = await corridorsRes.json();
    expect(corridors[0].chains).toEqual(['stellar:testnet', SOLANA_DEVNET]);

    const solRes = await call('/v1/quotes', {
      key: KEYS.wallet,
      body: { ...buyBo, chain: SOLANA_DEVNET, amount: 1000, amountIn: 'fiat' },
    });
    expect(solRes.status).toBe(200);
    const { quote } = await solRes.json();
    expect(quote.chain).toBe(SOLANA_DEVNET);
    expect(quote.usdcAmount).toBe(82.594115);

    const bad = await call('/v1/quotes', {
      key: KEYS.wallet,
      body: { ...buyBo, chain: 'stellar:pubnet' },
    });
    expect(bad.status).toBe(400);
    expect((await bad.json()).error.code).toBe('unsupported_chain');
  });
});

describe('POST /v1/orders', () => {
  const setupQuoted = async (input: object = buyBo, overrides = {}) => {
    const ctx = setup(overrides);
    const { quote } = await (
      await ctx.call('/v1/quotes', { key: KEYS.wallet, body: input })
    ).json();
    const order = (
      body: object = {},
      key: string = KEYS.wallet,
      idempotencyKey: string = `idem_${quote.id}`,
    ) =>
      ctx.call('/v1/orders', {
        key,
        headers: { 'Idempotency-Key': idempotencyKey },
        body: { quoteId: quote.id, endUserRef: 'user-42', endUserAccount: END_USER, ...body },
      });
    const orders = async () =>
      (await (await ctx.call('/v1/orders', { key: KEYS.wallet })).json()).orders;
    return { ...ctx, quote, order, orders };
  };
  const codeOf = async (res: Response) => [res.status, (await res.json()).error?.code];

  it('creates an order matched to the best merchant for the corridor', async () => {
    const { placeOrder } = setup();
    const res = await placeOrder(buyBo);
    const body = await res.json();
    expect(res.status).toBe(201);
    expect(body.order).toMatchObject({
      status: 'created',
      merchantId: 'mer_andes',
      endUserRef: 'user-42',
      integratorFeeUsdc: 0.3,
    });
    expect(body.order.breakdown).toBeUndefined();
    const br = await (await placeOrder({ ...buyBo, country: 'BR', rail: 'pix' })).json();
    expect(br.order.merchantId).toBe('mer_rio');
    expect(body.order.chain).toBe('stellar:testnet');
  });

  it('answers 400 for text the database cannot store', async () => {
    const { call, placeOrder } = setup();
    const valid = { quoteId: 'qte_a', endUserRef: 'user-42', endUserAccount: END_USER };
    const order = (body: object) =>
      call('/v1/orders', {
        key: KEYS.wallet,
        headers: { 'Idempotency-Key': 'idem_bad_text' },
        body: { ...valid, ...body },
      });
    for (const bad of ['user\u0000', 'user\ud800']) {
      for (const body of [
        { quoteId: bad },
        { endUserRef: bad },
        { endUserAccount: bad },
        { payee: { qrPayload: bad } },
      ]) {
        const res = await order(body);
        expect(res.status).toBe(400);
        expect((await res.json()).error.code).toBe('invalid_request');
      }
    }
    expect((await placeOrder(buyBo, { endUserRef: 'ok \u{1F600}' })).status).toBe(201);
  });

  it('copies the chain and amounts of the quote into the order and filters merchants by that chain', async () => {
    const chainRegistry = createChainRegistry([
      createStellarAdapter({ chain: 'stellar:testnet', homeDomain: 'localhost' }),
      { chain: SOLANA_DEVNET, walletAuth: mockSolanaAuth() },
    ]);
    const { call, placeOrder } = setup({
      chainRegistry,
      merchants: [
        ...DEMO_MERCHANTS,
        {
          id: 'mer_sol',
          alias: 'Solana Liquidity',
          countries: ['BO'],
          rails: ['qr_simple'],
          chains: [SOLANA_DEVNET],
          rating: 4.5,
          capacityUsdc: 10_000,
        },
      ],
    });

    const input = { ...buyBo, chain: SOLANA_DEVNET, amount: 1000, amountIn: 'fiat' };
    const { quote } = await (await call('/v1/quotes', { key: KEYS.wallet, body: input })).json();
    const endUserAccount = `${SOLANA_DEVNET}:EndUser111`;
    const order = {
      key: KEYS.wallet,
      headers: { 'Idempotency-Key': `idem_${quote.id}` },
      body: { quoteId: quote.id, endUserRef: 'user-42', endUserAccount },
    };
    const created = await call('/v1/orders', order);
    expect(created.status).toBe(201);
    const { order: solOrder } = await created.json();
    expect(solOrder).toMatchObject({
      chain: SOLANA_DEVNET,
      merchantId: 'mer_sol',
      endUserAccount,
      fiatAmount: 1000,
      usdcAmount: 82.594115,
    });
    const retry = await call('/v1/orders', order);
    expect(retry.status).toBe(200);
    expect((await retry.json()).order).toEqual(solOrder);

    // BR only has mer_rio on stellar:testnet, so Solana should have no merchant capacity.
    const noCap = await placeOrder(
      { ...buyBo, country: 'BR', rail: 'pix', chain: SOLANA_DEVNET },
      { endUserAccount },
    );
    expect(noCap.status).toBe(409);
    expect((await noCap.json()).error.code).toBe('no_merchant_capacity');
  });

  it('keeps the quoted price when the reference rate changes or degrades afterwards', async () => {
    const reference = { midRate: 10, degraded: false };
    const rates: RateSource = {
      get: async () => ({ ...reference, source: 'coingecko', asOf: '2026-11-08T12:00:00.000Z' }),
    };
    const { quote, order } = await setupQuoted(buyBo, { rates });
    reference.midRate = 20;
    reference.degraded = true;
    const res = await order();
    expect(res.status).toBe(201);
    const { id, expiresAt: _expiresAt, rateCheckedBy: _rateCheckedBy, ...priced } = quote;
    expect(priced).toMatchObject({ rate: 10.2, fiatAmount: 1020, usdcAmount: 100 });
    expect((await res.json()).order).toMatchObject({ ...priced, quoteId: id });
  });

  it('accepts a quote until the millisecond it expires', async () => {
    const valid = await setupQuoted();
    valid.clock.now = Date.parse(valid.quote.expiresAt) - 1;
    expect((await valid.order()).status).toBe(201);

    const expired = await setupQuoted();
    expired.clock.now = Date.parse(expired.quote.expiresAt);
    expect(await codeOf(await expired.order())).toEqual([409, 'quote_expired']);
    expect(await expired.orders()).toEqual([]);
  });

  it('rejects an unknown quote and the quote of another integrator alike', async () => {
    const { order, orders } = await setupQuoted();
    expect(await codeOf(await order({ quoteId: 'qte_nope' }))).toEqual([404, 'quote_not_found']);
    expect(await codeOf(await order({}, KEYS.payments))).toEqual([404, 'quote_not_found']);
    expect(await orders()).toEqual([]);
    const created = await order();
    expect(created.status).toBe(201);
    // Nor once it is used: the other integrator learns nothing about the order.
    expect(await codeOf(await order({}, KEYS.payments))).toEqual([404, 'quote_not_found']);
  });

  it('returns the original order when the same request is repeated', async () => {
    const { order, orders, clock, call } = await setupQuoted();
    const first = await (await order()).json();
    await call(`/v1/orders/${first.order.id}/cancel`, { key: KEYS.wallet, body: {} });
    clock.now += 60 * 60_000;
    const retry = await order();
    expect(retry.status).toBe(200);
    expect((await retry.json()).order).toMatchObject({ id: first.order.id, status: 'cancelled' });
    expect(await orders()).toHaveLength(1);
  });

  it('creates a single order from concurrent requests', async () => {
    const { order, orders } = await setupQuoted();
    const results = await Promise.all([order(), order(), order()]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 200, 201]);
    const ids = await Promise.all(results.map(async (r) => (await r.json()).order.id));
    expect(new Set(ids).size).toBe(1);
    expect(await orders()).toHaveLength(1);
  });

  it('rejects a used quote when the request is different', async () => {
    const { order, orders } = await setupQuoted({ ...sellBo, kind: 'qr_payment' });
    const payee = { qrPayload: '000201...' };
    expect((await order({ payee })).status).toBe(201);
    expect((await order({ payee })).status).toBe(200);
    for (const [i, other] of [
      { payee, endUserRef: 'user-43' },
      { payee: { qrPayload: '000202' } },
      { payee, endUserAccount: `stellar:testnet:${createStellarKeypair().publicKey}` },
    ].entries())
      expect(await codeOf(await order(other, KEYS.wallet, `idem-other-${i}`))).toEqual([
        409,
        'quote_already_used',
      ]);
    expect(await orders()).toHaveLength(1);
  });

  describe('accounts', () => {
    const MERCHANT = 'stellar:testnet:GB4SR75Q5Q6BPW6ZBOFWPCMCHUDN3FY2L2KPV3ANUZ5SD63FIVPFPMVR';
    const link = { merchantId: 'mer_andes', account: MERCHANT.split(':')[2]! };

    /** Registers a settlement port for the default chain that only answers `canReceive`. */
    const onChain = (canReceive: SettlementPort['canReceive'], merchantAccounts = [link]) => ({
      chainRegistry: createChainRegistry([
        {
          ...createStellarAdapter({ chain: 'stellar:testnet', homeDomain: 'localhost' }),
          settlement: { chain: 'stellar:testnet', canReceive } as SettlementPort,
        },
      ]),
      merchantAccounts,
    });

    it("stores the end user's account and the merchant's linked account, and never changes them", async () => {
      const { order, call } = await setupQuoted(buyBo, { merchantAccounts: [link] });
      const accounts = { endUserAccount: END_USER, merchantAccount: MERCHANT };
      const { order: created } = await (await order()).json();
      expect(created).toMatchObject(accounts);
      const cancelled = await call(`/v1/orders/${created.id}/cancel`, {
        key: KEYS.wallet,
        body: {},
      });
      expect((await cancelled.json()).order).toMatchObject({ status: 'cancelled', ...accounts });
    });

    it('rejects a missing account and one that is not valid on the chain of the order', async () => {
      const { order, orders } = await setupQuoted();
      const address = END_USER.split(':')[2]!;
      expect(await codeOf(await order({ endUserAccount: undefined }))).toEqual([
        400,
        'invalid_request',
      ]);
      for (const endUserAccount of [
        address,
        `stellar:pubnet:${address}`,
        `${SOLANA_DEVNET}:EndUser111`,
        'stellar:testnet:nope',
      ])
        expect(await codeOf(await order({ endUserAccount }))).toEqual([400, 'invalid_account']);
      expect(await orders()).toEqual([]);
      expect((await order()).status).toBe(201);
    });

    it('creates no order for an account that cannot receive the USDC, and keeps the quote usable', async () => {
      let canReceive = false;
      const asked: unknown[] = [];
      const { order, orders } = await setupQuoted(
        buyBo,
        onChain(async (...args) => {
          asked.push(args);
          return canReceive;
        }),
      );
      expect(await codeOf(await order())).toEqual([409, 'account_cannot_receive_usdc']);
      expect(await orders()).toEqual([]);
      expect(asked).toEqual([[END_USER, { units: 1_000_000_000n, decimals: 7 }]]);

      canReceive = true;
      expect((await order()).status).toBe(201);
      // A retry returns the order even if the account stopped accepting USDC since.
      canReceive = false;
      expect((await order()).status).toBe(200);
      expect(asked).toHaveLength(2);
    });

    it('asks for no room on a sell, where the end user only gets a refund of their own USDC', async () => {
      const asked: unknown[] = [];
      const { order } = await setupQuoted(
        sellBo,
        onChain(async (_account, amount) => {
          asked.push(amount.units);
          return true;
        }),
      );
      expect((await order()).status).toBe(201);
      expect(asked).toEqual([0n]);
    });

    it('answers 503 when the network cannot be read', async () => {
      const { order, orders } = await setupQuoted(
        buyBo,
        onChain(async () => {
          throw new Error('RPC down');
        }),
      );
      expect(await codeOf(await order())).toEqual([503, 'network_unavailable']);
      expect(await orders()).toEqual([]);
    });

    it('matches only merchants with another account linked on a network that settles on-chain', async () => {
      const yes = async () => true;
      for (const links of [
        [],
        [{ ...link, account: 'did:privy:abc' }],
        [{ ...link, account: `stellar:pubnet:${link.account}` }],
        [{ ...link, account: END_USER }],
      ]) {
        const { order } = await setupQuoted(buyBo, onChain(yes, links));
        expect(await codeOf(await order())).toEqual([409, 'no_merchant_capacity']);
      }
      const { order } = await setupQuoted(buyBo, onChain(yes));
      expect((await (await order()).json()).order.merchantAccount).toBe(MERCHANT);
    });
  });

  it('replays or rejects a reused Idempotency-Key', async () => {
    const { order } = await setupQuoted();
    const bad = await order({}, KEYS.wallet, 'has space');
    expect(await codeOf(bad)).toEqual([400, 'invalid_request']);

    const first = await order({}, KEYS.wallet, 'idem-fixed');
    expect(first.status).toBe(201);
    const created = (await first.json()).order;

    const replay = await order({}, KEYS.wallet, 'idem-fixed');
    expect(replay.status).toBe(200);
    expect((await replay.json()).order).toEqual(created);

    const conflict = await order({ endUserRef: 'other-user' }, KEYS.wallet, 'idem-fixed');
    expect(await codeOf(conflict)).toEqual([409, 'idempotency_key_reused']);
  });

  it('accepts an order without an Idempotency-Key', async () => {
    const { call, quote } = await setupQuoted();
    const request = () =>
      call('/v1/orders', {
        key: KEYS.wallet,
        body: { quoteId: quote.id, endUserRef: 'user-42', endUserAccount: END_USER },
      });
    expect((await request()).status).toBe(201);
    expect((await request()).status).toBe(200);
  });

  it('stores a key that replays an order by quote, so it cannot serve another quote', async () => {
    const { call, quote, order } = await setupQuoted();
    const first = await order({}, KEYS.wallet, 'k1');
    expect(first.status).toBe(201);
    expect((await order({}, KEYS.wallet, 'k2')).status).toBe(200);

    const quoted = await call('/v1/quotes', { key: KEYS.wallet, body: buyBo });
    const other = (await quoted.json()).quote;
    expect(other.id).not.toBe(quote.id);
    const reused = await call('/v1/orders', {
      key: KEYS.wallet,
      headers: { 'Idempotency-Key': 'k2' },
      body: { quoteId: other.id, endUserRef: 'user-42', endUserAccount: END_USER },
    });
    expect(await codeOf(reused)).toEqual([409, 'idempotency_key_reused']);
  });

  it('rejects requests without a quote or with pricing fields of their own', async () => {
    const { order, call } = await setupQuoted();
    const old = await call('/v1/orders', {
      key: KEYS.wallet,
      headers: { 'Idempotency-Key': 'idem_old' },
      body: { ...buyBo, endUserRef: 'user-42', endUserAccount: END_USER },
    });
    expect(await codeOf(old)).toEqual([400, 'invalid_request']);
    expect(await codeOf(await order({ amount: 5 }))).toEqual([400, 'invalid_request']);
  });

  it('requires a QR payee only for qr_payment quotes', async () => {
    const qr = await setupQuoted({ ...sellBo, kind: 'qr_payment' });
    const payee = { qrPayload: '000201...' };
    expect(await codeOf(await qr.order())).toEqual([400, 'invalid_request']);
    expect((await (await qr.order({ payee })).json()).order).toMatchObject({
      kind: 'qr_payment',
      payee,
    });
    const transfer = await setupQuoted(sellBo);
    expect(await codeOf(await transfer.order({ payee }))).toEqual([400, 'invalid_request']);
  });

  it('returns 409 no_merchant_capacity when no merchant can commit the amount', async () => {
    const res = await setup().placeOrder({ ...buyBo, amount: 50_000 });
    expect(await codeOf(res)).toEqual([409, 'no_merchant_capacity']);
  });

  it('counts open orders against merchant capacity, and keeps the quote usable on 409', async () => {
    const { call, placeOrder, order } = await setupQuoted({ ...buyBo, amount: 10_000 });
    const big = await (await placeOrder({ ...buyBo, amount: 15_000 })).json();
    expect(await codeOf(await order())).toEqual([409, 'no_merchant_capacity']);
    await call(`/v1/orders/${big.order.id}/cancel`, { key: KEYS.wallet, body: {} });
    expect((await order()).status).toBe(201);
  });

  it('returns 402 insufficient_balance when the prefunded balance cannot cover the fee', async () => {
    const { placeOrder } = setup({
      integrators: [
        { id: 'int_wallet', name: 'Demo Wallet', feeBps: 30, prefundedBalanceUsdc: 0.2 },
      ],
    });
    expect(await codeOf(await placeOrder(buyBo))).toEqual([402, 'insufficient_balance']);
  });

  it('forgets quotes one hour after they expire', async () => {
    const { order, call, clock, quote } = await setupQuoted();
    const requote = () => call('/v1/quotes', { key: KEYS.wallet, body: buyBo });
    clock.now = Date.parse(quote.expiresAt) + 60 * 60_000 - 1;
    await requote();
    expect(await codeOf(await order())).toEqual([409, 'quote_expired']);
    clock.now += 1;
    await requote();
    expect(await codeOf(await order())).toEqual([404, 'quote_not_found']);
  });
});

describe('integrator scoping', () => {
  it("lists and reads only the caller's orders", async () => {
    const { call, placeOrder } = setup();
    const { order } = await (await placeOrder(buyBo)).json();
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
    const { call, placeOrder } = setup({ rates });
    const { quote } = await (await call('/v1/quotes', { key: KEYS.wallet, body: buyBo })).json();
    const { quote: demo } = await (await call('/v1/demo/quote', { body: buyBo })).json();
    const order = await placeOrder(buyBo);
    expect(quote.rate).toBe(10.2);
    expect(demo.rate).toBe(10.2);
    expect(order.status).toBe(201);
    expect((await order.json()).order.rate).toBe(10.2);
  });

  it('returns the rate source and time on quotes, orders and corridors', async () => {
    const { call, placeOrder } = setup({ rates });
    const { quote } = await (await call('/v1/quotes', { key: KEYS.wallet, body: buyBo })).json();
    expect(quote).toMatchObject({ rateSource: 'coingecko', rateAsOf: '2026-11-08T12:00:00.000Z' });
    const { order } = await (await placeOrder(buyBo)).json();
    expect(order).toMatchObject({ rateSource: 'coingecko', rateAsOf: '2026-11-08T12:00:00.000Z' });
    const fetched = await (await call(`/v1/orders/${order.id}`, { key: KEYS.wallet })).json();
    expect(fetched.order.rateSource).toBe('coingecko');
    const { corridors } = await (await call('/v1/corridors', { key: KEYS.wallet })).json();
    expect(corridors[0]).toMatchObject({ country: 'BO', rateSource: 'coingecko' });
  });

  it('answers 503 on quotes when the rate is degraded, while corridors and the demo still answer', async () => {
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

describe('reference rate cross-check', () => {
  const rate = (checkedBy?: 'reflector'): RateSource => ({
    get: async () => ({
      midRate: 10,
      source: 'coingecko',
      asOf: '2026-11-08T12:00:00.000Z',
      degraded: false,
      ...(checkedBy ? { checkedBy } : {}),
    }),
  });

  it('says on quotes whether the rate was cross-checked', async () => {
    const checked = await setup({ rates: rate('reflector') }).call('/v1/quotes', {
      key: KEYS.wallet,
      body: buyBo,
    });
    expect((await checked.json()).quote.rateCheckedBy).toBe('reflector');
    const plain = await setup({ rates: rate() }).call('/v1/quotes', {
      key: KEYS.wallet,
      body: buyBo,
    });
    expect((await plain.json()).quote.rateCheckedBy).toBeNull();
  });
});
