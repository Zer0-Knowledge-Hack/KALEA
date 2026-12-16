import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { z } from 'zod';
import {
  COUNTRIES,
  COUNTRY_CATALOG,
  DEMO_CORRIDOR_PRICING,
  DEMO_INTEGRATORS,
  USDC_DECIMALS,
  computeQuote,
  isOrderKindAllowed,
  roundTo,
  selectMerchant,
  type CorridorPricing,
  type Integrator,
  type Order,
  type Rail,
} from '@kalea/shared';
import { env } from './env.js';
import { createAuth, type Actor, type AppEnv, type AuthConfig } from './auth.js';
import { ApiError, notFound, onError, parseBody } from './errors.js';
import {
  EVENT_TYPES,
  applyEvent,
  committedUsdc,
  integratorView,
  merchantView,
  reservedFeesUsdc,
} from './lifecycle.js';
import { rateLimit, type RateLimitConfig } from './rate-limit.js';
import type { RateSource } from './rates/port.js';
import { createStaticRates } from './rates/static.js';
import { createStore, type StoreSeed } from './store.js';

export interface AppConfig
  extends AuthConfig, Partial<Pick<StoreSeed, 'integrators' | 'merchants' | 'pricing'>> {
  integratorKeys: StoreSeed['integratorKeys'];
  merchantAccounts: StoreSeed['merchantAccounts'];
  webOrigin: string;
  stellarNetwork: string;
  /** Epoch milliseconds; injectable so tests control quote expiry and reward unlock times. */
  now: () => number;
  /** Per-IP fixed window shared by the public demo routes. */
  demoRateLimit: RateLimitConfig;
  /**
   * Reverse proxies in front of the API whose `X-Forwarded-For` entries are trusted (0 = none, use the socket
   * address). Rate limits key on the client address, so a wrong value lets clients pick their own bucket.
   */
  trustedProxies: number;
  /** Per-IP fixed window for the public merchant sign-in routes. */
  authRateLimit: RateLimitConfig;
  /**
   * Mid-market reference rates. The default adapter serves each corridor's configured `midRate` from `pricing`;
   * the public demo routes read their mid rate from the same source.
   */
  rates?: RateSource;
}

const corridorsOf = (pricing: readonly CorridorPricing[], rates: RateSource) =>
  Promise.all(
    pricing.map(async ({ country }) => {
      const rate = await rates.get(country);
      return {
        country,
        currency: COUNTRY_CATALOG[country].currency,
        fiatDecimals: COUNTRY_CATALOG[country].fiatDecimals,
        rails: COUNTRY_CATALOG[country].rails,
        sides: ['buy', 'sell'],
        orderKinds: { buy: ['transfer'], sell: ['transfer', 'qr_payment'] },
        rateSource: rate.source,
        rateAsOf: rate.asOf,
      };
    }),
  );

const quoteSchema = z.object({
  country: z.enum(COUNTRIES),
  side: z.enum(['buy', 'sell']),
  rail: z.string().min(1),
  // Positivity is checked by computeQuote so it surfaces as the shared `invalid_amount` QuoteError.
  amount: z.number(),
  amountIn: z.enum(['fiat', 'usdc']),
  kind: z.enum(['transfer', 'qr_payment']).default('transfer'),
});

const orderSchema = quoteSchema
  .extend({
    endUserRef: z.string().min(1).max(128),
    payee: z.object({ qrPayload: z.string().min(1).max(2048) }).optional(),
  })
  .refine((o) => (o.kind === 'qr_payment') === (o.payee !== undefined), {
    path: ['payee'],
    message: 'payee.qrPayload is required for qr_payment orders and not allowed otherwise',
  });

const eventSchema = z.object({ type: z.enum(EVENT_TYPES) });

const IDEMPOTENCY_KEY_PATTERN = /^[\x21-\x7e]{1,255}$/;

/** Stable JSON for comparing request bodies regardless of object key order. */
function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

type IdempotencyRecord =
  | { fingerprint: string; state: 'pending'; promise: Promise<Order> }
  | { fingerprint: string; state: 'done'; orderId: string };

export function createApp(overrides: Partial<AppConfig> = {}) {
  const config: AppConfig = {
    ...env,
    now: Date.now,
    demoRateLimit: { limit: 30, windowMs: 60_000 },
    authRateLimit: { limit: 60, windowMs: 60_000 },
    ...overrides,
  };
  const store = createStore(config);
  const rates = config.rates ?? createStaticRates(store.pricing, config.now);
  const auth = createAuth(store, config);
  const { requireIntegrator, requireMerchant, requireActor } = auth;
  /** Order creation idempotency records, keyed by `integratorId\0Idempotency-Key`. */
  const idempotency = new Map<string, IdempotencyRecord>();

  const integratorOf = (actor: Actor): Integrator => {
    if (actor.kind !== 'integrator') throw new ApiError(401, 'invalid_api_key', 'Invalid API key');
    return actor.integrator;
  };

  /**
   * Prices a quote from the reference rate. Integrator quotes and orders are never priced on an outdated demo
   * value: a degraded rate answers 503 unless `allowDegraded` (the public demo, which is labelled as such).
   */
  async function quote(
    integrator: Integrator,
    input: z.infer<typeof quoteSchema>,
    corridors = store.pricing,
    { allowDegraded = false } = {},
  ) {
    const pricing = corridors.find((p) => p.country === input.country);
    if (!pricing)
      throw new ApiError(
        400,
        'unsupported_country',
        `Country ${input.country} is not supported yet`,
      );
    if (!isOrderKindAllowed(input.side, input.kind)) {
      throw new ApiError(
        400,
        'unsupported_order_kind',
        `Order kind ${input.kind} is not available for ${input.side} orders`,
      );
    }
    const reference = await rates.get(input.country);
    if (reference.degraded && !allowDegraded)
      throw new ApiError(
        503,
        'reference_rate_unavailable',
        `No current reference rate for ${input.country}; try again shortly`,
      );
    const q = computeQuote({
      ...input,
      pricing: { ...pricing, midRate: reference.midRate },
      integrator,
      rail: input.rail as Rail,
      now: config.now(),
    });
    return { ...q, rateSource: reference.source, rateAsOf: reference.asOf };
  }

  function findOrder(id: string, actor: Actor): Order {
    const order = store.orders.get(id);
    const owned =
      actor.kind === 'integrator'
        ? order?.integratorId === actor.integrator.id
        : order?.merchantId === actor.merchant.id;
    if (!order || !owned) throw new ApiError(404, 'order_not_found', 'Order not found');
    return order;
  }

  const balanceOf = (integrator: Integrator) => {
    const reservedUsdc = reservedFeesUsdc(store, integrator.id);
    const fees = store.feeLedger.filter((f) => f.integratorId === integrator.id);
    return {
      integratorId: integrator.id,
      feeBps: integrator.feeBps,
      balanceUsdc: integrator.prefundedBalanceUsdc,
      reservedUsdc,
      availableUsdc: roundTo(integrator.prefundedBalanceUsdc - reservedUsdc, USDC_DECIMALS),
      feesPaidUsdc: roundTo(
        fees.reduce((a, f) => a + f.amountUsdc, 0),
        USDC_DECIMALS,
      ),
      releasedOrders: fees.length,
    };
  };

  // ---- Public demo (no auth, rate limited) ---------------------------------
  // Fixed demo pricing and a demo integrator so the static web never holds an API key.
  const demo = new Hono<AppEnv>()
    .use('*', rateLimit(config.demoRateLimit, config.now, config.trustedProxies))
    .get('/corridors', async (c) =>
      c.json({ corridors: await corridorsOf(DEMO_CORRIDOR_PRICING, rates) }),
    )
    .post('/quote', async (c) => {
      const input = await parseBody(c, quoteSchema);
      // End-user view only: the integrator fee and breakdown stay internal.
      const { breakdown: _breakdown, ...q } = await quote(
        DEMO_INTEGRATORS[0],
        input,
        DEMO_CORRIDOR_PRICING,
        { allowDegraded: true },
      );
      return c.json({ demo: true, quote: { ...q, kind: input.kind } });
    });

  const v1 = new Hono<AppEnv>()
    .route('/demo', demo)
    .use('/merchants/auth/*', rateLimit(config.authRateLimit, config.now, config.trustedProxies))
    .route('/merchants/auth', auth.merchantAuthRoutes)

    // ---- Integrator endpoints (API key) ----------------------------------
    .get('/corridors', requireIntegrator, async (c) =>
      c.json({ corridors: await corridorsOf(store.pricing, rates) }),
    )
    .post('/quotes', requireIntegrator, async (c) => {
      const input = await parseBody(c, quoteSchema);
      const { breakdown, ...q } = await quote(integratorOf(c.get('actor')), input);
      return c.json({
        quote: { ...q, kind: input.kind, integratorFeeUsdc: breakdown.integratorFeeUsdc },
      });
    })
    .post('/orders', requireIntegrator, async (c) => {
      const integrator = integratorOf(c.get('actor'));
      const parsed = await parseBody(c, orderSchema);
      const { endUserRef, payee, kind, ...input } = parsed;

      const headerKey = c.req.header('idempotency-key');
      if (headerKey !== undefined && !IDEMPOTENCY_KEY_PATTERN.test(headerKey)) {
        throw new ApiError(
          400,
          'invalid_idempotency_key',
          'Idempotency-Key must be 1-255 visible ASCII characters',
        );
      }
      const idempotencyKey =
        headerKey === undefined ? undefined : `${integrator.id}\u0000${headerKey}`;
      const fingerprint = headerKey === undefined ? '' : stableStringify(parsed);

      if (idempotencyKey) {
        const prior = idempotency.get(idempotencyKey);
        if (prior) {
          if (prior.fingerprint !== fingerprint)
            throw new ApiError(
              409,
              'idempotency_key_conflict',
              'Idempotency-Key was already used with a different request body',
            );
          const order =
            prior.state === 'done' ? store.orders.get(prior.orderId)! : await prior.promise;
          return c.json({ order: integratorView(order) }, 201);
        }
      }

      const createOrder = async (): Promise<Order> => {
        const q = await quote(integrator, { ...input, kind });

        // Merchants commit their escrow amount to each open order; only free capacity counts.
        const available = store.merchants.map((m) => ({
          ...m,
          capacityUsdc: m.capacityUsdc - committedUsdc(store, m.id),
        }));
        const merchant = selectMerchant(available, {
          country: q.country,
          rail: q.rail,
          usdcAmount: q.breakdown.escrowUsdc,
        });
        if (!merchant)
          throw new ApiError(
            409,
            'no_merchant_capacity',
            'No merchant can take this order right now',
          );

        // 402: the prefunded balance (minus fees reserved by open orders) must cover this order's fee.
        if (balanceOf(integrator).availableUsdc < q.breakdown.integratorFeeUsdc) {
          throw new ApiError(
            402,
            'insufficient_balance',
            'Prefunded USDC balance does not cover the order fee',
          );
        }

        const at = new Date(config.now()).toISOString();
        const order: Order = {
          id: `ord_${crypto.randomUUID()}`,
          integratorId: integrator.id,
          endUserRef,
          merchantId: merchant.id,
          side: q.side,
          kind,
          ...(payee ? { payee } : {}),
          country: q.country,
          fiatCurrency: q.fiatCurrency,
          rail: q.rail,
          fiatAmount: q.fiatAmount,
          usdcAmount: q.usdcAmount,
          rate: q.rate,
          rateSource: q.rateSource,
          rateAsOf: q.rateAsOf,
          breakdown: q.breakdown,
          escrowId: null,
          status: 'created',
          createdAt: at,
          updatedAt: at,
        };
        store.orders.set(order.id, order);
        return order;
      };

      if (!idempotencyKey) {
        const order = await createOrder();
        return c.json({ order: integratorView(order) }, 201);
      }

      const tracked = createOrder().then(
        (order) => {
          idempotency.set(idempotencyKey, {
            fingerprint,
            state: 'done',
            orderId: order.id,
          });
          return order;
        },
        (error) => {
          idempotency.delete(idempotencyKey);
          throw error;
        },
      );
      idempotency.set(idempotencyKey, { fingerprint, state: 'pending', promise: tracked });
      const order = await tracked;
      return c.json({ order: integratorView(order) }, 201);
    })
    .get('/orders', requireIntegrator, (c) => {
      const { id } = integratorOf(c.get('actor'));
      return c.json({
        orders: [...store.orders.values()].filter((o) => o.integratorId === id).map(integratorView),
      });
    })
    .get('/orders/:id', requireIntegrator, (c) =>
      c.json({ order: integratorView(findOrder(c.req.param('id'), c.get('actor'))) }),
    )
    .post('/orders/:id/cancel', requireIntegrator, (c) => {
      const actor = c.get('actor');
      const order = applyEvent(
        store,
        findOrder(c.req.param('id'), actor),
        'cancelled',
        actor,
        config.now(),
      );
      return c.json({ order: integratorView(order) });
    })
    .get('/balance', requireIntegrator, (c) => c.json(balanceOf(integratorOf(c.get('actor')))))

    // ---- Lifecycle simulation (integrator key or merchant JWT) -----------
    .post('/orders/:id/events', requireActor, async (c) => {
      const actor = c.get('actor');
      const { type } = await parseBody(c, eventSchema);
      const order = applyEvent(
        store,
        findOrder(c.req.param('id'), actor),
        type,
        actor,
        config.now(),
      );
      return c.json({
        order: actor.kind === 'integrator' ? integratorView(order) : merchantView(order),
      });
    })

    // ---- Merchant endpoints (SEP-10 JWT) ---------------------------------
    .get('/merchants/me/orders', requireMerchant, (c) => {
      const actor = c.get('actor');
      const id = actor.kind === 'merchant' ? actor.merchant.id : '';
      return c.json({
        orders: [...store.orders.values()].filter((o) => o.merchantId === id).map(merchantView),
      });
    })
    .get('/merchants/me/rewards', requireMerchant, (c) => {
      const actor = c.get('actor');
      const rewards = store.rewardVault.filter(
        (r) => actor.kind === 'merchant' && r.merchantId === actor.merchant.id,
      );
      const now = config.now();
      const total = (locked: boolean) =>
        roundTo(
          rewards
            .filter((r) => Date.parse(r.unlockAt) > now === locked)
            .reduce((a, r) => a + r.amountUsdc, 0),
          USDC_DECIMALS,
        );
      return c.json({ rewards, lockedUsdc: total(true), unlockedUsdc: total(false) });
    });

  return new Hono()
    .use(
      '*',
      cors({
        origin: config.webOrigin,
        allowHeaders: ['Authorization', 'Content-Type', 'Idempotency-Key', 'X-API-Key'],
      }),
    )
    .get('/health', (c) => c.json({ ok: true, network: config.stellarNetwork }))
    .route('/v1', v1)
    .onError(onError)
    .notFound(notFound);
}
