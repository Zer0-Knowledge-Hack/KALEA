// Runs one buy order through the Kalea API and the Stellar testnet escrow, with no keys to configure.
// Usage: pnpm demo:stellar:api [<amount in USDC, default 3>]
//
// The API runs on this computer with its state in memory. The fiat payment is simulated.
import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { pathToFileURL } from 'node:url';
import { serve } from '@hono/node-server';
import { createStellarAdapter, createStellarSettlementReader } from '@kalea/chain-stellar';
import {
  ESCROW,
  RPC_URL,
  contractLink,
  createBuyParties,
  currentCursor,
  print,
  referenceBrl,
  retry,
  runDemo,
  txLink,
  usdc,
  type BuyParties,
} from '@kalea/chain-stellar/demo';
import { createChainRegistry } from '@kalea/settlement';
import {
  CHAIN_USDC_DECIMALS,
  DEMO_CORRIDOR_PRICING,
  formatAccountRef,
  parseAccountRef,
  toBaseUnits,
  type OrderStatus,
} from '@kalea/shared';
import { createApp, seedPersistence } from '../app.js';
import { hashApiKey } from '../auth.js';
import { escrowTermsOf } from '../escrow-terms.js';
import type { integratorView } from '../lifecycle.js';
import { createMemoryPersistence } from '../persistence/memory.js';
import { cursorStoreOf } from '../settlement-events.js';
import { createSettlementSync } from '../settlement-sync.js';

export const CHAIN = 'stellar:testnet';
const MAX_USDC = 20;
/** The demo merchant that serves Brazil. */
const MERCHANT_ID = 'mer_rio';
const INTEGRATOR_ID = 'int_wallet';

export interface ApiBuyConfig {
  amount: number;
  /** BRL per USDC. */
  midRate: number;
  escrow: string;
  parties: BuyParties;
  connect: Parameters<typeof createSettlementSync>[2];
  /** Where to start reading events. */
  startCursor: string;
  print: (text: string) => void;
  pollMs?: number;
  /** How long the API may take to report what happened on the network. */
  waitMs?: number;
}

type OrderView = ReturnType<typeof integratorView>;
interface Balance {
  feesPaidUsdc: number;
  releasedOrders: number;
}

export async function runApiBuy(
  config: ApiBuyConfig,
): Promise<{ order: OrderView; balance: Balance }> {
  const { parties, escrow, print, pollMs = 2_000, waitMs = 60_000 } = config;
  const step = (text: string) => print(`\n${text}`);
  const apiKey = randomBytes(24).toString('hex');
  const persistence = createMemoryPersistence();
  await seedPersistence(persistence, {
    demoData: true,
    integratorKeys: [{ integratorId: INTEGRATOR_ID, keyHash: hashApiKey(apiKey) }],
    merchantAccounts: [{ merchantId: MERCHANT_ID, account: parties.merchant }],
    defaultChain: CHAIN,
  });
  const cursor = cursorStoreOf(persistence, CHAIN);
  await cursor.save(config.startCursor);
  const sync = createSettlementSync(persistence, CHAIN, config.connect, ({ event, reason }) => {
    // The testnet escrow is shared, so orders of other people are expected.
    if (reason !== 'unknown_order')
      print(`   Event of ${event.escrow.escrowId} not applied: ${reason}`);
  });
  const app = createApp({
    persistence,
    defaultChain: CHAIN,
    stellarNetwork: 'testnet',
    chainRegistry: createChainRegistry([
      createStellarAdapter({ chain: CHAIN, serverSecret: undefined, homeDomain: 'localhost' }),
    ]),
    pricing: DEMO_CORRIDOR_PRICING.filter((p) => p.country === 'BR').map((p) => ({
      ...p,
      midRate: config.midRate,
    })),
  });
  const server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' });
  try {
    if (!server.listening) await new Promise((resolve) => server.once('listening', resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    async function call<T>(
      path: string,
      body?: unknown,
      headers?: Record<string, string>,
    ): Promise<T> {
      const response = await fetch(url + path, {
        method: body ? 'POST' : 'GET',
        headers: { 'Content-Type': 'application/json', 'X-API-Key': apiKey, ...headers },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      if (!response.ok)
        throw new Error(`${path} answered ${response.status}: ${await response.text()}`);
      return (await response.json()) as T;
    }

    /** Reads the escrow events, as the API does on its schedule, until the API reports the status. */
    async function apiReports(id: string, status: OrderStatus): Promise<OrderView> {
      const deadline = Date.now() + waitMs;
      for (;;) {
        let failure: unknown;
        await sync({ reconcile: false }).catch((error: unknown) => (failure = error));
        const { order } = await call<{ order: OrderView }>(`/v1/orders/${id}`);
        if (order.status === status) {
          print(`   The API reports the order as ${status}`);
          return order;
        }
        if (Date.now() >= deadline)
          throw new Error(`The API still reports the order as ${order.status}, not ${status}`, {
            cause: failure,
          });
        await new Promise((resolve) => setTimeout(resolve, pollMs));
      }
    }

    step(`3. The integrator asks the API for a quote and an order (${url}/v1)`);
    const { quote } = await call<{ quote: { id: string } }>('/v1/quotes', {
      country: 'BR',
      side: 'buy',
      rail: 'pix',
      amount: config.amount,
      amountIn: 'usdc',
    });
    const created = await call<{ order: OrderView }>(
      '/v1/orders',
      {
        quoteId: quote.id,
        endUserRef: 'demo-user',
        endUserAccount: formatAccountRef(CHAIN, parties.user),
      },
      { 'Idempotency-Key': `demo_${quote.id}` },
    );
    const { id, fiatAmount, usdcAmount } = created.order;
    print(`   Order ${id}: ${created.order.status}`);
    print(`   The user pays ${fiatAmount} BRL and receives ${usdcAmount} USDC`);

    // The merchant locks exactly what the API stored for this order.
    const terms = escrowTermsOf((await persistence.orders.get(id))!);
    const address = (account: typeof terms.depositor) => parseAccountRef(account).address;
    const total = terms.recipientAmount.units + terms.reward.units + terms.insurance.units;
    step(`4. The merchant locks ${usdc(total)} USDC, before the user pays anything`);
    const locked = await parties.lock({
      depositor: address(terms.depositor),
      recipient: address(terms.recipient),
      merchant: address(terms.merchant),
      recipientAmount: terms.recipientAmount.units,
      reward: terms.reward.units,
      insurance: terms.insurance.units,
      paymentTimeoutSecs: terms.paymentTimeoutSecs,
      confirmationTimeoutSecs: terms.confirmationTimeoutSecs,
      externalRef: Buffer.from(terms.externalRef, 'hex'),
    });
    print(`   ${txLink(locked.hash)}`);
    await apiReports(id, 'escrow_locked');

    step(`5. The user pays ${fiatAmount} BRL by Pix (simulated) and marks the order as paid`);
    print(`   ${txLink((await parties.markPaid(locked.id)).hash)}`);
    await apiReports(id, 'fiat_sent');

    step('6. The merchant confirms the payment and the escrow pays everyone in one transaction');
    print(`   ${txLink((await parties.release(locked.id)).hash)}`);
    await apiReports(id, 'released');

    step('7. Compare the API with the network');
    const received = await parties.userBalance();
    if (received !== terms.recipientAmount.units)
      throw new Error(
        `The user holds ${usdc(received)} USDC, not ${usdc(terms.recipientAmount.units)}`,
      );
    const ref = { chain: CHAIN, escrowId: `${escrow}:${locked.id}` } as const;
    const onChain = await retry(() => config.connect(cursor).getEscrow(ref));
    if (onChain?.status !== 'released')
      throw new Error(`The network reports the order as ${onChain?.status ?? 'missing'}`);
    // Another pass changes nothing: the fee is charged once.
    await retry(() => sync({ reconcile: true }));
    const { order } = await call<{ order: OrderView }>(`/v1/orders/${id}`);
    const balance = await call<Balance>('/v1/balance');
    if (order.status !== 'released' || order.escrowId !== ref.escrowId)
      throw new Error(`The API reports ${order.status} on escrow ${order.escrowId}`);
    if (balance.releasedOrders !== 1 || balance.feesPaidUsdc !== order.integratorFeeUsdc)
      throw new Error(`The API charged ${balance.feesPaidUsdc} USDC in fees`);
    print(`   Escrow order ${locked.id}: released on Stellar and in the API`);
    print(`   User            +${usdc(received)} USDC`);
    print(`   Integrator fee  -${balance.feesPaidUsdc} USDC, charged once by the API`);
    return { order, balance };
  } finally {
    server.close();
  }
}

export function parseAmount(argv: string[]): number {
  const amount = Number(argv[0] ?? 3);
  if (argv.length > 1 || !(amount >= 1 && amount <= MAX_USDC))
    throw new Error(`Usage: pnpm demo:stellar:api [<1 to ${MAX_USDC} USDC>]`);
  return amount;
}

async function main() {
  const amount = parseAmount(process.argv.slice(2));
  const step = (text: string) => print(`\n${text}`);
  print('Kalea: one buy order through the API, settled on Stellar testnet.');
  print('Test money only; the Pix payment is simulated.');
  print(`Escrow: ${contractLink(ESCROW)}`);

  step('1. Read the BRL price from the Reflector oracles on Stellar');
  const reference = await referenceBrl();
  print(`   Mid-market ${reference.midRate.toFixed(4)} BRL per USDC, at ${reference.asOf}`);

  step('2. Create and fund throwaway accounts: a merchant, a user and a fee sponsor');
  // The quote comes later, so the merchant holds enough for the reward and the insurance too.
  const held = toBaseUnits(amount * 1.02, CHAIN_USDC_DECIMALS[CHAIN], 'floor');
  const parties = await createBuyParties(ESCROW, held);
  print(`   The merchant holds ${usdc(held)} test USDC. The user holds 0.`);

  await runApiBuy({
    amount,
    midRate: reference.midRate,
    escrow: ESCROW,
    parties,
    connect: (cursor) =>
      createStellarSettlementReader({
        chain: CHAIN,
        rpcUrl: RPC_URL,
        escrowContractId: ESCROW,
        cursor,
      }),
    startCursor: await currentCursor(),
    print,
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) runDemo(main);
