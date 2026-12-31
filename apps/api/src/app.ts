import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { cors } from 'hono/cors';
import { z } from 'zod';
import {
  CHAIN_USDC_DECIMALS,
  COUNTRIES,
  COUNTRY_CATALOG,
  DEMO_CORRIDOR_PRICING,
  DEMO_INTEGRATORS,
  DEMO_MERCHANTS,
  USDC_DECIMALS,
  computeQuote,
  isOrderKindAllowed,
  parseAccountRef,
  roundTo,
  selectMerchant,
  toBaseUnits,
  type AccountRef,
  type ChainId,
  type CorridorPricing,
  type Integrator,
  type Order,
  type Rail,
} from '@kalea/shared';
import { env } from './env.js';
import {
  assertMerchantLinks,
  createAuth,
  merchantAccountOn,
  type Actor,
  type AppEnv,
  type AuthConfig,
} from './auth.js';
import { ApiError, notFound, onError, parseBody, parseQuery } from './errors.js';
import { MAX_FILE_BYTES, createEvidence, evidenceQuerySchema, fileTooLarge } from './evidence.js';
import { EVENT_TYPES, applyEvent, integratorView, mayRequest, merchantView } from './lifecycle.js';
import {
  buildSchema,
  createOrderTransactions,
  hasLockInFlight,
  lockInFlight,
  settlesOnChain,
  submitSchema,
} from './order-transactions.js';
import { rateLimit, rateLimitBy, type RateLimitConfig } from './rate-limit.js';
import type { HistoryReason } from './persistence/history.js';
import type { RateSource } from './rates/port.js';
import { createStaticRates } from './rates/static.js';
import { createMemoryPersistence } from './persistence/memory.js';
import type { Persistence, Repositories, Seed, StoredQuote } from './persistence/port.js';

export interface AppConfig extends AuthConfig, Partial<Pick<Seed, 'integrators' | 'merchants'>> {
  /** False keeps the demo integrators and merchants out of the seed. */
  demoData?: boolean;
  integratorKeys: Seed['integratorKeys'];
  pricing?: CorridorPricing[];
  /**
   * The API's state. The default is in memory, seeded from the fields above and the demo data; a persistence
   * passed in must already be seeded.
   */
  persistence?: Persistence;
  webOrigin: string;
  stellarNetwork: string;
  /** Escrow timeouts of new orders. An order keeps the ones it was created with. */
  paymentTimeoutSecs: number;
  confirmationTimeoutSecs: number;
  /** How long an order waits for its escrow before it expires. */
  lockTimeoutSecs: number;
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
   * Fixed window per integrator or merchant, shared by the routes that build and submit order transactions. Evidence
   * uploads have the same limit, counted apart.
   */
  transactionRateLimit: RateLimitConfig;
  /**
   * Mid-market reference rates. The default adapter serves each corridor's configured `midRate` from `pricing`;
   * the public demo routes read their mid rate from the same source.
   */
  rates?: RateSource;
}

const corridorsOf = (pricing: readonly CorridorPricing[], rates: RateSource, chains: ChainId[]) =>
  Promise.all(
    pricing.map(async ({ country }) => {
      const rate = await rates.get(country);
      return {
        country,
        currency: COUNTRY_CATALOG[country].currency,
        fiatDecimals: COUNTRY_CATALOG[country].fiatDecimals,
        rails: COUNTRY_CATALOG[country].rails,
        chains,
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
  chain: z.string().optional(),
  // Positivity is checked by computeQuote so it surfaces as the shared `invalid_amount` QuoteError.
  amount: z.number(),
  amountIn: z.enum(['fiat', 'usdc']),
  kind: z.enum(['transfer', 'qr_payment']).default('transfer'),
});

/** Client text that gets stored or looked up: the database rejects NUL and unpaired surrogates. */
const storedText = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine((s) => !/[\0\p{Surrogate}]/u.test(s), 'must not contain NUL or unpaired surrogates');

// Strict: the price and amounts come from the quote, so sending them here is an error instead of being ignored.
const orderSchema = z.strictObject({
  quoteId: storedText(64),
  endUserRef: storedText(128),
  endUserAccount: storedText(200),
  payee: z.object({ qrPayload: storedText(2048) }).optional(),
});

/** How long an expired quote still answers `quote_expired`; after that it is forgotten. */
const EXPIRED_QUOTE_RETENTION_MS = 60 * 60_000;

const eventSchema = z.object({ type: z.enum(EVENT_TYPES) });

/** What the API stores at startup: the configured keys and account links over the demo parties. */
export const seedOf = (
  config: Pick<
    AppConfig,
    'demoData' | 'integrators' | 'merchants' | 'integratorKeys' | 'merchantAccounts'
  >,
): Seed => ({
  integrators: config.integrators ?? (config.demoData === false ? [] : DEMO_INTEGRATORS),
  merchants: config.merchants ?? (config.demoData === false ? [] : DEMO_MERCHANTS),
  integratorKeys: config.integratorKeys,
  merchantAccounts: config.merchantAccounts,
});

/** Names the configured keys and account links that cannot work because their owner is not stored. */
async function warnMissingOwners(
  persistence: Persistence,
  { integratorKeys, merchantAccounts }: Pick<Seed, 'integratorKeys' | 'merchantAccounts'>,
) {
  for (const id of new Set(integratorKeys.map((k) => k.integratorId)))
    if (!(await persistence.integrators.get(id)))
      console.warn(
        `INTEGRATOR_API_KEYS: integrator "${id}" is not stored, so its key will be rejected.`,
      );
  const stored = new Set((await persistence.merchants.list()).map((m) => m.id));
  for (const id of new Set(merchantAccounts.map((a) => a.merchantId)))
    if (!stored.has(id))
      console.warn(
        `MERCHANT_* accounts: merchant "${id}" is not stored, so its account cannot use the API.`,
      );
}

/** Seeds a persistence, rejecting conflicting account links before anything is stored. */
export async function seedPersistence(
  persistence: Persistence,
  config: Parameters<typeof seedOf>[0] & Pick<AppConfig, 'defaultChain'>,
) {
  assertMerchantLinks(config.merchantAccounts, config.defaultChain);
  // Operator links stay stored, so the configured ones must not conflict with them either.
  const made = await persistence.merchants.operatorAccounts();
  const added = config.merchantAccounts.filter(
    (a) => !made.some((m) => m.account === a.account && m.merchantId === a.merchantId),
  );
  assertMerchantLinks([...made, ...added], config.defaultChain);
  await persistence.seed(seedOf(config));
  await warnMissingOwners(persistence, config);
}

/** The cursor counts the entries already read, which stays valid because the history only grows. */
const historyCursor = (offset: number) => Buffer.from(String(offset)).toString('base64url');

const historyQuerySchema = z.object({
  limit: z
    .string()
    .regex(/^\d+$/, 'Expected a whole number')
    .transform(Number)
    .pipe(z.number().min(1).max(100))
    .default(50),
  cursor: z
    .string()
    .transform((value) => Buffer.from(value, 'base64url').toString())
    .pipe(z.string().regex(/^[1-9]\d{0,8}$/, 'Invalid cursor'))
    .transform(Number)
    .default(0),
});

export function createApp(overrides: Partial<AppConfig> = {}) {
  const config: AppConfig = {
    ...env,
    now: Date.now,
    demoRateLimit: { limit: 30, windowMs: 60_000 },
    authRateLimit: { limit: 60, windowMs: 60_000 },
    transactionRateLimit: { limit: 60, windowMs: 60_000 },
    ...overrides,
  };
  const persistence = config.persistence ?? createMemoryPersistence(seedOf(config));
  const pricingTable = config.pricing ?? DEMO_CORRIDOR_PRICING;
  const rates = config.rates ?? createStaticRates(pricingTable, config.now);
  const auth = createAuth(persistence, config);
  const { requireIntegrator, requireMerchant, requireActor } = auth;
  // These run after `requireActor`.
  const limitByActor = () =>
    rateLimitBy<AppEnv>(config.transactionRateLimit, config.now, (c) => {
      const actor = c.get('actor');
      return actor.kind === 'integrator'
        ? `integrator:${actor.integrator.id}`
        : `merchant:${actor.merchant.id}`;
    });
  // Its routes read the network and spend the balance of the fee sponsor.
  const limitTransactions = limitByActor();
  const limitEvidence = limitByActor();

  const integratorOf = (actor: Actor): Integrator => {
    if (actor.kind !== 'integrator') throw new ApiError(401, 'invalid_api_key', 'Invalid API key');
    return actor.integrator;
  };

  /**
   * Prices a quote from the reference rate. Integrator quotes are never priced on an outdated demo
   * value: a degraded rate answers 503 unless `allowDegraded` (the public demo, which is labelled as such).
   */
  async function quote(
    integrator: Integrator,
    input: z.infer<typeof quoteSchema>,
    corridors: readonly CorridorPricing[] = pricingTable,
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
      chain: auth.resolveChain(input.chain),
      pricing: { ...pricing, midRate: reference.midRate },
      integrator,
      rail: input.rail as Rail,
      now: config.now(),
    });
    return {
      ...q,
      rateSource: reference.source,
      rateAsOf: reference.asOf,
      rateCheckedBy: reference.checkedBy ?? null,
    };
  }

  async function findOrder(repos: Repositories, id: string, actor: Actor): Promise<Order> {
    const order = await repos.orders.get(id);
    const owned =
      actor.kind === 'integrator'
        ? order?.integratorId === actor.integrator.id
        : order?.merchantId === actor.merchant.id;
    if (!order || !owned) throw new ApiError(404, 'order_not_found', 'Order not found');
    return order;
  }

  /**
   * Lookup and transition share one unit of work, so concurrent events cannot both apply. A rejection is recorded in
   * it and thrown after it commits. Only the simulation sets a status by request: an order that settles on-chain
   * follows its escrow once it can have one.
   */
  async function transition(id: string, to: Parameters<typeof applyEvent>[2], actor: Actor) {
    const listed = await findOrder(persistence, id, actor);
    // Never for a party that may not cancel: its request is rejected without reading the network.
    const hasEscrow =
      to === 'cancelled' &&
      listed.status === 'created' &&
      settlesOnChain(config.chainRegistry, listed) &&
      mayRequest(listed, to, actor) &&
      (await transactions.holdsEscrow(listed));
    const result = await persistence.transaction(async (repos) => {
      const order = await findOrder(repos, id, actor);
      const now = config.now();
      // An order without an escrow has nothing on-chain to follow, so it can be cancelled here.
      const hasNoEscrow = to === 'cancelled' && ['created', 'cancelled'].includes(order.status);
      const settles = settlesOnChain(config.chainRegistry, order);
      try {
        if (settles && !hasNoEscrow)
          throw new ApiError(
            409,
            'settled_on_chain',
            'This order changes only through its escrow: request a transaction instead',
          );
        if (
          settles &&
          order.status === 'created' &&
          mayRequest(order, to, actor) &&
          (hasEscrow || (await hasLockInFlight(repos, order.id, now)))
        )
          throw lockInFlight();
        return { order: await applyEvent(repos, order, to, actor, now) };
      } catch (error) {
        // Every rejection comes before anything is written.
        if (!(error instanceof ApiError)) throw error;
        await repos.history.recordRejection({
          orderId: order.id,
          outcome: 'rejected',
          from: order.status,
          to,
          actor: actor.kind,
          reason: error.code as HistoryReason,
          at: new Date(now).toISOString(),
          txHash: null,
          evidenceHash: null,
        });
        return { error };
      }
    });
    if ('error' in result) throw result.error;
    return result.order;
  }

  const viewForMerchant = (order: Order) =>
    merchantView(order, settlesOnChain(config.chainRegistry, order));

  const transactions = createOrderTransactions({
    persistence,
    chainRegistry: config.chainRegistry,
    lockTimeoutSecs: config.lockTimeoutSecs,
    now: config.now,
    findOrder,
  });

  const evidence = createEvidence({ persistence, now: config.now, findOrder });

  async function saveQuote(quote: StoredQuote) {
    await persistence.quotes.deleteExpired(
      new Date(config.now() - EXPIRED_QUOTE_RETENTION_MS).toISOString(),
    );
    await persistence.quotes.save(quote);
  }

  /** Checks the format only: the account must be CAIP-10 and valid on the network the order settles on. */
  function accountOn(chain: ChainId, value: string): AccountRef {
    const invalid = new ApiError(
      400,
      'invalid_account',
      `endUserAccount must be a CAIP-10 account on ${chain}`,
    );
    let account: ReturnType<typeof parseAccountRef>;
    try {
      account = parseAccountRef(value);
    } catch {
      throw invalid;
    }
    const { walletAuth } = config.chainRegistry.get(chain);
    if (account.chain !== chain || !walletAuth.isValidAccount(value)) throw invalid;
    return value as AccountRef;
  }

  /**
   * Rejects an end-user account that could not settle the quote. It reads the network, so it runs before the unit of
   * work, which would otherwise hold every other write until the network answers. A quote that cannot create an order
   * is left for the unit of work to report.
   */
  async function assertEndUserAccount(integratorId: string, quoteId: string, value: string) {
    const q = await persistence.quotes.get(quoteId);
    if (q?.integratorId !== integratorId || Date.parse(q.expiresAt) <= config.now()) return;
    const account = accountOn(q.chain, value);
    const { settlement } = config.chainRegistry.get(q.chain);
    if (!settlement) return;
    const decimals = CHAIN_USDC_DECIMALS[q.chain];
    // On a sell the end user only gets back USDC of their own, in a refund.
    const units = q.side === 'buy' ? toBaseUnits(q.breakdown.recipientUsdc, decimals, 'floor') : 0n;
    let canReceive: boolean;
    try {
      canReceive = await settlement.canReceive(account, { units, decimals });
    } catch (error) {
      console.error(error);
      throw new ApiError(
        503,
        'network_unavailable',
        `Could not check the account on ${q.chain}; try again shortly`,
      );
    }
    if (!canReceive)
      throw new ApiError(
        409,
        'account_cannot_receive_usdc',
        "The end user's account cannot receive this amount of USDC",
      );
  }

  async function balanceOf(repos: Repositories, integratorId: string) {
    const integrator = (await repos.integrators.get(integratorId))!;
    const reservedUsdc = await repos.orders.reservedFeesUsdc(integratorId);
    const fees = await repos.ledger.fees(integratorId);
    return {
      integratorId,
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
  }

  // ---- Public demo (no auth, rate limited) ---------------------------------
  // Fixed demo pricing and a demo integrator so the static web never holds an API key.
  const demo = new Hono<AppEnv>()
    .use('*', rateLimit(config.demoRateLimit, config.now, config.trustedProxies))
    .get('/corridors', async (c) =>
      c.json({
        corridors: await corridorsOf(DEMO_CORRIDOR_PRICING, rates, config.chainRegistry.chains()),
      }),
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
      c.json({ corridors: await corridorsOf(pricingTable, rates, config.chainRegistry.chains()) }),
    )
    .post('/quotes', requireIntegrator, async (c) => {
      const input = await parseBody(c, quoteSchema);
      const integrator = integratorOf(c.get('actor'));
      const { breakdown, ...q } = await quote(integrator, input);
      const id = `qte_${crypto.randomUUID()}`;
      await saveQuote({ ...q, breakdown, id, integratorId: integrator.id, kind: input.kind });
      return c.json({
        quote: { id, ...q, kind: input.kind, integratorFeeUsdc: breakdown.integratorFeeUsdc },
      });
    })
    .post('/orders', requireIntegrator, async (c) => {
      const integrator = integratorOf(c.get('actor'));
      const idempotencyKey = c.req.header('Idempotency-Key');
      if (idempotencyKey !== undefined && !/^[\x21-\x7e]{1,255}$/.test(idempotencyKey)) {
        throw new ApiError(
          400,
          'invalid_request',
          'Idempotency-Key must be 1-255 printable ASCII characters without whitespace',
        );
      }
      const { quoteId, endUserRef, endUserAccount, payee } = await parseBody(c, orderSchema);
      const fingerprintBytes = await crypto.subtle.digest(
        'SHA-256',
        new TextEncoder().encode(
          JSON.stringify([quoteId, endUserRef, endUserAccount, payee?.qrPayload ?? null]),
        ),
      );
      const fingerprint = Array.from(new Uint8Array(fingerprintBytes), (b) =>
        b.toString(16).padStart(2, '0'),
      ).join('');
      await assertEndUserAccount(integrator.id, quoteId, endUserAccount);
      // The idempotency key and quote are checked and used in one unit of work, so concurrent requests share one
      // order; capacity and fee are reserved by storing that order.
      const { order, created } = await persistence.transaction(async (repos) => {
        const storedKey = idempotencyKey
          ? await repos.idempotencyKeys.get(integrator.id, idempotencyKey)
          : undefined;
        // Every key that gets an order is stored, so it cannot be reused later for a different request.
        const storeKey = async (orderId: string) => {
          if (idempotencyKey && !storedKey)
            await repos.idempotencyKeys.insert({
              integratorId: integrator.id,
              key: idempotencyKey,
              fingerprint,
              orderId,
            });
        };
        if (storedKey) {
          if (storedKey.fingerprint !== fingerprint) {
            throw new ApiError(
              409,
              'idempotency_key_reused',
              'This Idempotency-Key was already used for a different request',
            );
          }
          const existing = await repos.orders.get(storedKey.orderId);
          if (existing) return { order: existing, created: false };
        }
        const used = await repos.orders.byQuote(quoteId);
        if (used?.integratorId === integrator.id) {
          // A retry of the request that created the order returns that order, even after the quote expired.
          if (
            used.endUserRef === endUserRef &&
            used.endUserAccount === endUserAccount &&
            used.payee?.qrPayload === payee?.qrPayload
          ) {
            await storeKey(used.id);
            return { order: used, created: false };
          }
          throw new ApiError(
            409,
            'quote_already_used',
            'This quote already created an order with a different endUserRef, endUserAccount or payee',
          );
        }

        const q = await repos.quotes.get(quoteId);
        if (q?.integratorId !== integrator.id)
          throw new ApiError(404, 'quote_not_found', 'Quote not found');
        if (Date.parse(q.expiresAt) <= config.now())
          throw new ApiError(409, 'quote_expired', 'This quote has expired; request a new one');
        if ((q.kind === 'qr_payment') !== (payee !== undefined))
          throw new ApiError(
            400,
            'invalid_request',
            'payee: payee.qrPayload is required for qr_payment quotes and not allowed otherwise',
          );

        // Merchants commit their escrow amount to each open order; only free capacity counts. An escrow needs two
        // different accounts, so on a network that settles on-chain a merchant without its own cannot take the order.
        const settles = config.chainRegistry.get(q.chain).settlement !== undefined;
        const links = await repos.merchants.accounts();
        const available = [];
        for (const m of await repos.merchants.list()) {
          const account = merchantAccountOn(links, m.id, q.chain, config.defaultChain);
          if (settles && (!account || account === endUserAccount)) continue;
          available.push({
            ...m,
            account,
            capacityUsdc: m.capacityUsdc - (await repos.orders.committedUsdc(m.id)),
          });
        }
        const merchant = selectMerchant(available, {
          country: q.country,
          rail: q.rail,
          chain: q.chain,
          usdcAmount: q.breakdown.escrowUsdc,
        });
        if (!merchant)
          throw new ApiError(
            409,
            'no_merchant_capacity',
            'No merchant can take this order right now',
          );

        // 402: the prefunded balance (minus fees reserved by open orders) must cover this order's fee.
        if ((await balanceOf(repos, integrator.id)).availableUsdc < q.breakdown.integratorFeeUsdc) {
          throw new ApiError(
            402,
            'insufficient_balance',
            'Prefunded USDC balance does not cover the order fee',
          );
        }

        const at = new Date(config.now()).toISOString();
        const order: Order = {
          id: `ord_${crypto.randomUUID()}`,
          quoteId,
          integratorId: integrator.id,
          endUserRef,
          endUserAccount: accountOn(q.chain, endUserAccount),
          merchantId: merchant.id,
          ...(merchant.account ? { merchantAccount: merchant.account } : {}),
          chain: q.chain,
          side: q.side,
          kind: q.kind,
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
          paymentTimeoutSecs: config.paymentTimeoutSecs,
          confirmationTimeoutSecs: config.confirmationTimeoutSecs,
          paymentDeadline: null,
          escrowId: null,
          status: 'created',
          createdAt: at,
          updatedAt: at,
        };
        await repos.orders.save(order, { actor: 'integrator', reason: 'order_created' });
        await storeKey(order.id);
        await repos.quotes.delete(quoteId);
        return { order, created: true };
      });
      return c.json({ order: integratorView(order) }, created ? 201 : 200);
    })
    .get('/orders', requireIntegrator, async (c) => {
      const { id } = integratorOf(c.get('actor'));
      const orders = await persistence.orders.byIntegrator(id);
      return c.json({ orders: orders.map(integratorView) });
    })
    .get('/orders/:id', requireIntegrator, async (c) =>
      c.json({
        order: integratorView(await findOrder(persistence, c.req.param('id'), c.get('actor'))),
      }),
    )
    .get('/orders/:id/history', requireIntegrator, async (c) => {
      const { id } = await findOrder(persistence, c.req.param('id'), c.get('actor'));
      const { limit, cursor: offset } = parseQuery(c, historyQuerySchema);
      // One entry more tells whether there is a next page.
      const entries = await persistence.history.ofOrder(id, {
        offset,
        limit: limit + 1,
        evidenceOf: 'integrator',
      });
      return c.json({
        history: entries.slice(0, limit),
        nextCursor: entries.length > limit ? historyCursor(offset + limit) : null,
      });
    })
    .post('/orders/:id/cancel', requireIntegrator, async (c) => {
      const order = await transition(c.req.param('id'), 'cancelled', c.get('actor'));
      return c.json({ order: integratorView(order) });
    })
    .get('/balance', requireIntegrator, async (c) => {
      const { id } = integratorOf(c.get('actor'));
      // One snapshot: a release between the reads would overstate the available balance.
      return c.json(await persistence.snapshot((repos) => balanceOf(repos, id)));
    })

    // ---- Order transactions (integrator key or merchant JWT) -------------
    .post('/orders/:id/transactions', requireActor, limitTransactions, async (c) => {
      const request = await parseBody(c, buildSchema);
      const transaction = await transactions.build(c.req.param('id'), c.get('actor'), request);
      return c.json({ transaction }, 201);
    })
    .post(
      '/orders/:id/transactions/:transactionId/submit',
      requireActor,
      limitTransactions,
      async (c) => {
        const { signedPayload } = await parseBody(c, submitSchema);
        const { id, transactionId } = c.req.param();
        // 202: the order changes when its event arrives.
        return c.json(
          await transactions.submit(id, transactionId, c.get('actor'), signedPayload),
          202,
        );
      },
    )

    // ---- Evidence of a dispute (integrator key or merchant JWT) ----------
    .post(
      '/orders/:id/evidence',
      requireActor,
      limitEvidence,
      bodyLimit({
        maxSize: MAX_FILE_BYTES,
        onError: () => {
          throw fileTooLarge();
        },
      }),
      async (c) => {
        const { category } = parseQuery(c, evidenceQuerySchema);
        const file = new Uint8Array(await c.req.arrayBuffer());
        const added = await evidence.add(c.req.param('id'), c.get('actor'), category, file);
        return c.json({ evidence: added.evidence }, added.isNew ? 201 : 200);
      },
    )
    .get('/orders/:id/evidence', requireActor, async (c) =>
      c.json({ evidence: await evidence.list(c.req.param('id'), c.get('actor')) }),
    )

    // ---- Lifecycle simulation (integrator key or merchant JWT) -----------
    .post('/orders/:id/events', requireActor, async (c) => {
      const actor = c.get('actor');
      const { type } = await parseBody(c, eventSchema);
      const order = await transition(c.req.param('id'), type, actor);
      return c.json({
        order: actor.kind === 'integrator' ? integratorView(order) : viewForMerchant(order),
      });
    })

    // ---- Merchant endpoints (SEP-10 JWT) ---------------------------------
    .get('/merchants/me/orders', requireMerchant, async (c) => {
      const actor = c.get('actor');
      const id = actor.kind === 'merchant' ? actor.merchant.id : '';
      const orders = await persistence.orders.byMerchant(id);
      return c.json({ orders: orders.map(viewForMerchant) });
    })
    .get('/merchants/me/rewards', requireMerchant, async (c) => {
      const actor = c.get('actor');
      const id = actor.kind === 'merchant' ? actor.merchant.id : '';
      const rewards = await persistence.ledger.rewards(id);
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
