/**
 * Language-neutral description of every HTTP route of `apps/api` on `main` (routes in `apps/api/src/app.ts` and
 * `auth.ts`). Prose lives in the localized docs dictionary, keyed by `id` and by parameter name. Example payloads
 * come from `api-samples.json`, a real run of the API (in-memory app, demo data, fixed clock).
 */
import samples from './api-samples.json';

export type Auth = 'none' | 'apiKey' | 'merchant' | 'actor';
export type Group = 'public' | 'integrator' | 'lifecycle' | 'merchant';
export interface Param {
  name: string;
  type: string;
  required: boolean;
}
export interface Endpoint {
  id: string;
  group: Group;
  method: 'GET' | 'POST';
  path: string;
  auth: Auth;
  rateLimited?: 'demo' | 'auth' | 'transactions' | 'evidence';
  pathParams?: Param[];
  query?: Param[];
  body?: Param[];
  /** Example request body. */
  request?: unknown;
  /** The request body is a file, with this example name. */
  file?: string;
  /** Key into the sample file, or an inline response. */
  response: { status: number; body: unknown };
  /** Status codes this route can answer with, with the error codes behind each one. */
  statuses: { code: number; errors?: string[] }[];
}

type Sample = { status: number; body: unknown };
const s = (k: keyof typeof samples) => samples[k] as unknown as Sample;

const quoteBody: Param[] = [
  { name: 'country', type: 'BO | AR | BR | CO | PE | MX | CL | EC', required: true },
  { name: 'side', type: 'buy | sell', required: true },
  { name: 'rail', type: 'string', required: true },
  { name: 'amount', type: 'number', required: true },
  { name: 'amountIn', type: 'fiat | usdc', required: true },
  { name: 'kind', type: 'transfer | qr_payment (default transfer)', required: false },
];
const quoteRequest = { country: 'BR', side: 'buy', rail: 'pix', amount: 1000, amountIn: 'fiat' };
const orderId: Param[] = [{ name: 'id', type: 'string (ord_…)', required: true }];

const cancelled = (() => {
  const b = JSON.parse(JSON.stringify(s('getOrder').body));
  b.order.status = 'cancelled';
  return { status: 200, body: b };
})();

const history = (() => {
  const { id, createdAt } = samples.getOrder.body.order;
  const created = {
    orderId: id,
    outcome: 'applied',
    from: null,
    to: 'created',
    actor: 'integrator',
    reason: 'order_created',
    at: createdAt,
    txHash: null,
    evidenceHash: null,
  };
  return { status: 200, body: { history: [created], nextCursor: null } };
})();

const evidence = {
  id: 'evd_9f0c6a1e-2f57-4c0e-8a55-5d1b7f3e2c40',
  orderId: 'ord_…',
  actor: 'integrator',
  category: 'payment_receipt',
  contentType: 'application/pdf',
  size: 48213,
  hash: 'cd'.repeat(32),
  at: '2026-11-08T12:20:00.000Z',
};

export const ENDPOINTS: Endpoint[] = [
  {
    id: 'health',
    group: 'public',
    method: 'GET',
    path: '/health',
    auth: 'none',
    response: s('health'),
    statuses: [{ code: 200 }],
  },
  {
    id: 'demoCorridors',
    group: 'public',
    method: 'GET',
    path: '/v1/demo/corridors',
    auth: 'none',
    rateLimited: 'demo',
    response: s('demoCorridors'),
    statuses: [{ code: 200 }, { code: 429, errors: ['rate_limited'] }],
  },
  {
    id: 'demoQuote',
    group: 'public',
    method: 'POST',
    path: '/v1/demo/quote',
    auth: 'none',
    rateLimited: 'demo',
    body: quoteBody,
    request: quoteRequest,
    response: s('demoQuote'),
    statuses: [
      { code: 200 },
      {
        code: 400,
        errors: [
          'invalid_json',
          'invalid_request',
          'unsupported_country',
          'unsupported_order_kind',
          'unsupported_rail',
          'invalid_amount',
        ],
      },
      { code: 429, errors: ['rate_limited'] },
    ],
  },
  {
    id: 'corridors',
    group: 'integrator',
    method: 'GET',
    path: '/v1/corridors',
    auth: 'apiKey',
    response: s('corridors'),
    statuses: [{ code: 200 }, { code: 401, errors: ['missing_api_key', 'invalid_api_key'] }],
  },
  {
    id: 'quotes',
    group: 'integrator',
    method: 'POST',
    path: '/v1/quotes',
    auth: 'apiKey',
    body: quoteBody,
    request: quoteRequest,
    response: s('quote'),
    statuses: [
      { code: 200 },
      {
        code: 400,
        errors: [
          'invalid_json',
          'invalid_request',
          'unsupported_country',
          'unsupported_order_kind',
          'unsupported_rail',
          'invalid_amount',
        ],
      },
      { code: 401, errors: ['missing_api_key', 'invalid_api_key'] },
      { code: 503, errors: ['reference_rate_unavailable'] },
    ],
  },
  {
    id: 'createOrder',
    group: 'integrator',
    method: 'POST',
    path: '/v1/orders',
    auth: 'apiKey',
    body: [
      { name: 'quoteId', type: 'string (qte_…)', required: true },
      { name: 'endUserRef', type: 'string (1–128)', required: true },
      { name: 'endUserAccount', type: 'string (CAIP-10)', required: true },
      { name: 'payee', type: '{ qrPayload: string (1–2048) }', required: false },
    ],
    request: {
      quoteId: samples.quote.body.quote.id,
      endUserRef: 'user_8841',
      endUserAccount: samples.createOrder.body.order.endUserAccount,
    },
    response: s('createOrder'),
    statuses: [
      { code: 200 },
      { code: 201 },
      { code: 400, errors: ['invalid_json', 'invalid_request', 'invalid_account'] },
      { code: 401, errors: ['missing_api_key', 'invalid_api_key'] },
      { code: 402, errors: ['insufficient_balance'] },
      { code: 404, errors: ['quote_not_found'] },
      {
        code: 409,
        errors: [
          'quote_expired',
          'quote_already_used',
          'idempotency_key_reused',
          'account_cannot_receive_usdc',
          'no_merchant_capacity',
        ],
      },
      { code: 503, errors: ['network_unavailable'] },
    ],
  },
  {
    id: 'listOrders',
    group: 'integrator',
    method: 'GET',
    path: '/v1/orders',
    auth: 'apiKey',
    response: s('listOrders'),
    statuses: [{ code: 200 }, { code: 401, errors: ['missing_api_key', 'invalid_api_key'] }],
  },
  {
    id: 'getOrder',
    group: 'integrator',
    method: 'GET',
    path: '/v1/orders/{id}',
    auth: 'apiKey',
    pathParams: orderId,
    response: s('getOrder'),
    statuses: [
      { code: 200 },
      { code: 401, errors: ['missing_api_key', 'invalid_api_key'] },
      { code: 404, errors: ['order_not_found'] },
    ],
  },
  {
    id: 'orderHistory',
    group: 'integrator',
    method: 'GET',
    path: '/v1/orders/{id}/history',
    auth: 'apiKey',
    pathParams: orderId,
    query: [
      { name: 'limit', type: 'integer 1-100 (default 50)', required: false },
      { name: 'cursor', type: 'string', required: false },
    ],
    response: history,
    statuses: [
      { code: 200 },
      { code: 400, errors: ['invalid_request'] },
      { code: 401, errors: ['missing_api_key', 'invalid_api_key'] },
      { code: 404, errors: ['order_not_found'] },
    ],
  },
  {
    id: 'cancelOrder',
    group: 'integrator',
    method: 'POST',
    path: '/v1/orders/{id}/cancel',
    auth: 'apiKey',
    pathParams: orderId,
    response: cancelled,
    statuses: [
      { code: 200 },
      { code: 401, errors: ['missing_api_key', 'invalid_api_key'] },
      { code: 403, errors: ['forbidden_actor'] },
      { code: 404, errors: ['order_not_found'] },
      { code: 409, errors: ['invalid_transition', 'settled_on_chain', 'lock_in_flight'] },
      { code: 503, errors: ['network_unavailable'] },
    ],
  },
  {
    id: 'balance',
    group: 'integrator',
    method: 'GET',
    path: '/v1/balance',
    auth: 'apiKey',
    response: s('balance'),
    statuses: [{ code: 200 }, { code: 401, errors: ['missing_api_key', 'invalid_api_key'] }],
  },
  {
    id: 'buildTransaction',
    group: 'lifecycle',
    method: 'POST',
    path: '/v1/orders/{id}/transactions',
    auth: 'actor',
    rateLimited: 'transactions',
    pathParams: orderId,
    body: [
      { name: 'action', type: 'lock | mark_paid | release | cancel | dispute', required: true },
      { name: 'evidence', type: 'string (SHA-256, only for mark_paid)', required: false },
    ],
    request: { action: 'mark_paid', evidence: 'cd'.repeat(32) },
    response: {
      status: 201,
      body: {
        transaction: {
          id: 'tx_4b1f0c52-6d0e-4b7a-9a53-0f4f6f0b8c11',
          orderId: 'ord_…',
          action: 'mark_paid',
          chain: 'stellar:testnet',
          payload: 'AAAA…',
          signer: 'stellar:testnet:G…',
          expiresAt: '2026-11-08T12:01:00.000Z',
        },
      },
    },
    statuses: [
      { code: 201 },
      { code: 400, errors: ['invalid_json', 'invalid_request'] },
      { code: 401, errors: ['missing_credentials', 'invalid_api_key', 'invalid_token'] },
      { code: 403, errors: ['forbidden_actor'] },
      { code: 404, errors: ['order_not_found'] },
      {
        code: 409,
        errors: [
          'invalid_transition',
          'settlement_unavailable',
          'lock_window_closed',
          'account_cannot_receive_usdc',
          'action_refused',
        ],
      },
      { code: 429, errors: ['rate_limited'] },
      { code: 503, errors: ['network_unavailable'] },
    ],
  },
  {
    id: 'submitTransaction',
    group: 'lifecycle',
    method: 'POST',
    path: '/v1/orders/{id}/transactions/{transactionId}/submit',
    auth: 'actor',
    rateLimited: 'transactions',
    pathParams: [...orderId, { name: 'transactionId', type: 'string (tx_…)', required: true }],
    body: [{ name: 'signedPayload', type: 'string', required: true }],
    request: { signedPayload: 'AAAA…' },
    response: { status: 202, body: { txHash: 'ab'.repeat(32), confirmed: true } },
    statuses: [
      { code: 202 },
      { code: 400, errors: ['invalid_json', 'invalid_request'] },
      { code: 401, errors: ['missing_credentials', 'invalid_api_key', 'invalid_token'] },
      { code: 404, errors: ['order_not_found', 'transaction_not_found'] },
      {
        code: 409,
        errors: [
          'invalid_transition',
          'transaction_expired',
          'transaction_in_progress',
          'transaction_rejected',
          'transaction_failed',
          'settlement_unavailable',
        ],
      },
      { code: 429, errors: ['rate_limited'] },
      { code: 503, errors: ['network_unavailable'] },
    ],
  },
  {
    id: 'addEvidence',
    group: 'lifecycle',
    method: 'POST',
    path: '/v1/orders/{id}/evidence',
    auth: 'actor',
    rateLimited: 'evidence',
    pathParams: orderId,
    query: [
      {
        name: 'category',
        type: 'payment_receipt | account_statement | conversation | other',
        required: true,
      },
    ],
    file: 'receipt.pdf',
    response: { status: 201, body: { evidence } },
    statuses: [
      { code: 200 },
      { code: 201 },
      { code: 400, errors: ['invalid_request'] },
      { code: 401, errors: ['missing_credentials', 'invalid_api_key', 'invalid_token'] },
      { code: 404, errors: ['order_not_found'] },
      { code: 409, errors: ['order_not_disputed', 'evidence_limit_reached'] },
      { code: 413, errors: ['file_too_large'] },
      { code: 415, errors: ['unsupported_file_type'] },
      { code: 429, errors: ['rate_limited'] },
    ],
  },
  {
    id: 'listEvidence',
    group: 'lifecycle',
    method: 'GET',
    path: '/v1/orders/{id}/evidence',
    auth: 'actor',
    pathParams: orderId,
    response: { status: 200, body: { evidence: [evidence] } },
    statuses: [
      { code: 200 },
      { code: 401, errors: ['missing_credentials', 'invalid_api_key', 'invalid_token'] },
      { code: 404, errors: ['order_not_found'] },
    ],
  },
  {
    id: 'orderEvent',
    group: 'lifecycle',
    method: 'POST',
    path: '/v1/orders/{id}/events',
    auth: 'actor',
    pathParams: orderId,
    body: [
      {
        name: 'type',
        type: 'escrow_locked | fiat_sent | released | cancelled | disputed | expired',
        required: true,
      },
    ],
    request: { type: 'fiat_sent' },
    response: s('eventFiatSent'),
    statuses: [
      { code: 200 },
      { code: 400, errors: ['invalid_json', 'invalid_request'] },
      { code: 401, errors: ['missing_credentials', 'invalid_api_key', 'invalid_token'] },
      { code: 403, errors: ['forbidden_actor'] },
      { code: 404, errors: ['order_not_found'] },
      { code: 409, errors: ['invalid_transition', 'settled_on_chain', 'lock_in_flight'] },
      { code: 503, errors: ['network_unavailable'] },
    ],
  },
  {
    id: 'challenge',
    group: 'merchant',
    method: 'GET',
    path: '/v1/merchants/auth/challenge',
    auth: 'none',
    rateLimited: 'auth',
    query: [{ name: 'account', type: 'string (Stellar G… public key)', required: true }],
    response: s('challenge'),
    statuses: [
      { code: 200 },
      { code: 400, errors: ['invalid_account'] },
      { code: 429, errors: ['rate_limited'] },
    ],
  },
  {
    id: 'token',
    group: 'merchant',
    method: 'POST',
    path: '/v1/merchants/auth/token',
    auth: 'none',
    rateLimited: 'auth',
    body: [{ name: 'transaction', type: 'string (signed challenge XDR)', required: true }],
    request: { transaction: '<signed challenge transaction XDR>' },
    response: {
      status: 200,
      body: { token: '<jwt>', account: 'G…', merchantId: 'mer_rio' },
    },
    statuses: [
      { code: 200 },
      { code: 400, errors: ['invalid_json', 'invalid_request'] },
      { code: 401, errors: ['invalid_signature'] },
      { code: 403, errors: ['unknown_merchant'] },
      { code: 429, errors: ['rate_limited'] },
    ],
  },
  {
    id: 'merchantOrders',
    group: 'merchant',
    method: 'GET',
    path: '/v1/merchants/me/orders',
    auth: 'merchant',
    response: s('merchantOrders'),
    statuses: [{ code: 200 }, { code: 401, errors: ['missing_token', 'invalid_token'] }],
  },
  {
    id: 'merchantRewards',
    group: 'merchant',
    method: 'GET',
    path: '/v1/merchants/me/rewards',
    auth: 'merchant',
    response: s('merchantRewards'),
    statuses: [{ code: 200 }, { code: 401, errors: ['missing_token', 'invalid_token'] }],
  },
];

/** Error samples produced by the same real run. */
export const ERROR_SAMPLES = {
  missingKey: s('err401'),
  invalidRequest: s('err400'),
  unsupportedRail: s('errRail'),
  invalidTransition: s('errTransition'),
  notFound: s('err404'),
};

/** Every error code the API on `main` can answer with: HTTP status and the route families that emit it. */
export const ERROR_CODES: { code: string; status: number }[] = [
  { code: 'invalid_json', status: 400 },
  { code: 'invalid_request', status: 400 },
  { code: 'unsupported_country', status: 400 },
  { code: 'unsupported_order_kind', status: 400 },
  { code: 'unsupported_rail', status: 400 },
  { code: 'invalid_amount', status: 400 },
  { code: 'invalid_account', status: 400 },
  { code: 'missing_api_key', status: 401 },
  { code: 'invalid_api_key', status: 401 },
  { code: 'missing_token', status: 401 },
  { code: 'invalid_token', status: 401 },
  { code: 'missing_credentials', status: 401 },
  { code: 'invalid_signature', status: 401 },
  { code: 'insufficient_balance', status: 402 },
  { code: 'forbidden_actor', status: 403 },
  { code: 'unknown_merchant', status: 403 },
  { code: 'order_not_found', status: 404 },
  { code: 'quote_not_found', status: 404 },
  { code: 'not_found', status: 404 },
  { code: 'invalid_transition', status: 409 },
  { code: 'no_merchant_capacity', status: 409 },
  { code: 'quote_expired', status: 409 },
  { code: 'quote_already_used', status: 409 },
  { code: 'idempotency_key_reused', status: 409 },
  { code: 'account_cannot_receive_usdc', status: 409 },
  { code: 'order_not_disputed', status: 409 },
  { code: 'evidence_limit_reached', status: 409 },
  { code: 'file_too_large', status: 413 },
  { code: 'unsupported_file_type', status: 415 },
  { code: 'rate_limited', status: 429 },
  { code: 'internal_error', status: 500 },
  { code: 'reference_rate_unavailable', status: 503 },
  { code: 'network_unavailable', status: 503 },
];

export const DEMO_COUNTRIES_NOTE = ['BO', 'BR', 'PE', 'MX'];
