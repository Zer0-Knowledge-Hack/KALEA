import { createStellarKeypair, signStellarChallenge } from '@kalea/chain-stellar';
import { createApp, type AppConfig } from './app.js';
import { hashApiKey } from './auth.js';
import type { OrderChange } from './persistence/history.js';

/** Test-only API keys. Production keys come from INTEGRATOR_API_KEYS (see .env.example). */
export const KEYS = {
  wallet: 'kalea_test_wallet_0123456789abcdef',
  payments: 'kalea_test_payments_0123456789abcd',
} as const;

/** The end user's account on the default chain in test orders. */
export const END_USER = 'stellar:testnet:GBDQ3IJVB5IS5TNGFC4Q3KNRMVLHHLZMBEVD35SSX4EIZY5WP5I2FCR4';

/** The history entry of an order a test stores directly. */
export const SEEDED: OrderChange = { actor: 'system', reason: 'order_created' };

export const T0 = Date.parse('2026-11-08T12:00:00.000Z');

export interface TestKeypair {
  publicKey: string;
  secret: string;
}

/** Builds an isolated app with fresh in-memory state, test keys and a controllable clock. */
export function setup(overrides: Partial<AppConfig> = {}) {
  const clock = { now: T0 };
  const merchantKp = createStellarKeypair();
  const app = createApp({
    integratorKeys: [
      { integratorId: 'int_wallet', keyHash: hashApiKey(KEYS.wallet) },
      { integratorId: 'int_payments', keyHash: hashApiKey(KEYS.payments) },
    ],
    merchantAccounts: [{ merchantId: 'mer_andes', account: merchantKp.publicKey }],
    now: () => clock.now,
    // Tests send `X-Forwarded-For: <client>, <proxy>`: two proxies in front, so the client is the second from the right.
    trustedProxies: 2,
    ...overrides,
  });

  const call = (
    path: string,
    init: {
      method?: string;
      body?: unknown;
      key?: string;
      token?: string;
      headers?: Record<string, string>;
    } = {},
  ) =>
    app.request(path, {
      method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
      headers: {
        'Content-Type': 'application/json',
        ...init.headers,
        ...(init.key ? { 'X-API-Key': init.key } : {}),
        ...(init.token ? { Authorization: `Bearer ${init.token}` } : {}),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });

  /** Quotes `input` and creates the order from that quote. Returns the quote's response if quoting fails. */
  async function placeOrder(
    { payee, ...input }: { payee?: { qrPayload: string } } & Record<string, unknown>,
    {
      key = KEYS.wallet as string,
      endUserRef = 'user-42',
      endUserAccount = END_USER as string,
    } = {},
  ) {
    const quoted = await call('/v1/quotes', { key, body: input });
    if (quoted.status !== 200) return quoted;
    const { quote } = await quoted.json();
    return call('/v1/orders', {
      key,
      headers: { 'Idempotency-Key': `idem_${quote.id}` },
      body: { quoteId: quote.id, endUserRef, endUserAccount, payee },
    });
  }

  async function merchantLogin(kp: TestKeypair = merchantKp, signer: TestKeypair = kp) {
    const res = await app.request(`/v1/merchants/auth/challenge?account=${kp.publicKey}`);
    const { transaction } = await res.json();
    const signed = signStellarChallenge(transaction, 'stellar:testnet', signer.secret);
    return app.request('/v1/merchants/auth/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ transaction: signed }),
    });
  }

  return { app, clock, call, placeOrder, merchantKp, merchantLogin };
}

export const buyBo = {
  country: 'BO',
  side: 'buy',
  rail: 'qr_simple',
  amount: 100,
  amountIn: 'usdc',
} as const;
export const sellBo = {
  country: 'BO',
  side: 'sell',
  rail: 'bank_transfer',
  amount: 100,
  amountIn: 'usdc',
} as const;
