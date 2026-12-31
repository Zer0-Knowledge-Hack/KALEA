/**
 * The round trip of an order action that its owner signs (ADR 0002, section 3): the API builds it, the owner signs it
 * in their wallet, and the API sponsors and submits it. Nothing here changes an order: its on-chain event does.
 */
import {
  ActionRefusedError,
  SponsorRejectedError,
  TransactionFailedError,
  TransactionUnknownError,
  type ChainRegistry,
  type FeeSponsorPort,
  type SettlementPort,
  type UnsignedTx,
} from '@kalea/settlement';
import type { AccountRef, ChainId, Order, OrderStatus } from '@kalea/shared';
import { z } from 'zod';
import type { Actor } from './auth.js';
import { ApiError } from './errors.js';
import { escrowTermsOf, keepsOrderOpen } from './escrow-terms.js';
import { SIMULATED_ESCROW } from './lifecycle.js';
import type { OrderTransaction, Persistence, Repositories } from './persistence/port.js';

export const buildSchema = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('mark_paid'),
    /** SHA-256 of the payment receipt. */
    evidence: z.string().regex(/^[0-9a-f]{64}$/, 'expected a SHA-256 hash in lowercase hex'),
  }),
  ...(['lock', 'release', 'cancel', 'dispute'] as const).map((action) =>
    z.strictObject({ action: z.literal(action) }),
  ),
]);
type BuildRequest = z.infer<typeof buildSchema>;
type OrderAction = OrderTransaction['action'];

/** Larger than any action of an order. */
export const submitSchema = z.strictObject({ signedPayload: z.string().min(1).max(16_384) });

/** How long a built transaction is accepted, whatever expiry its payload carries (ADR 0002, section 3). */
const SIGNING_WINDOW_MS = 60_000;
/** Attempts to land one signed action while the state of the network moves. */
const SUBMIT_ATTEMPTS = 3;
/** After this long a submitted `lock` has landed or never will, so a lookup of its escrow is conclusive. */
const LOCK_IN_FLIGHT_MS = 5 * 60_000;

/** The status each action starts from. The contract checks it again. */
const FROM: Record<OrderAction, OrderStatus> = {
  lock: 'created',
  mark_paid: 'escrow_locked',
  cancel: 'escrow_locked',
  release: 'fiat_sent',
  dispute: 'fiat_sent',
  resolve: 'disputed',
};

/** Who signs: the one who locks the USDC releases it, and the one who pays the fiat marks it or cancels. */
function mayTake({ side }: Order, action: OrderAction, { kind }: Actor): boolean {
  if (action === 'dispute') return true;
  if (action === 'resolve') return false;
  const depositor: Actor['kind'] = side === 'buy' ? 'merchant' : 'integrator';
  return (kind === depositor) === (action === 'lock' || action === 'release');
}

/** Whether a `lock` sent for the order may still land, so that the order must not be closed. */
export async function hasLockInFlight(repos: Repositories, orderId: string, now: number) {
  return (await repos.transactions.byOrder(orderId)).some(
    ({ action, submittedAt }) =>
      action === 'lock' &&
      submittedAt !== null &&
      now < Date.parse(submittedAt) + LOCK_IN_FLIGHT_MS,
  );
}

export const lockInFlight = () =>
  new ApiError(
    409,
    'lock_in_flight',
    'The lock of this order was already sent; read the order to see its result',
  );

/**
 * Whether this order changes only through the events of its network. An order locked in the simulation stays there
 * until it ends, even if its network started to settle afterwards: no event would ever move it.
 */
export const settlesOnChain = (
  registry: ChainRegistry,
  { chain, escrowId }: Pick<Order, 'chain' | 'escrowId'>,
): boolean =>
  !escrowId?.startsWith(SIMULATED_ESCROW) &&
  registry.chains().includes(chain) &&
  registry.get(chain).settlement !== undefined;

export interface OrderTransactionsConfig {
  persistence: Persistence;
  chainRegistry: ChainRegistry;
  lockTimeoutSecs: number;
  now: () => number;
  /** Rejects when the order is not of the actor. */
  findOrder: (repos: Repositories, id: string, actor: Actor) => Promise<Order>;
}

export function createOrderTransactions({
  persistence,
  chainRegistry,
  lockTimeoutSecs,
  now,
  findOrder,
}: OrderTransactionsConfig) {
  function portsOf(order: Order): { settlement: SettlementPort; feeSponsor: FeeSponsorPort } {
    const { settlement, feeSponsor } = chainRegistry.chains().includes(order.chain)
      ? chainRegistry.get(order.chain)
      : {};
    if (!settlement || !feeSponsor || order.escrowId?.startsWith(SIMULATED_ESCROW))
      throw new ApiError(
        409,
        'settlement_unavailable',
        'This order does not settle on-chain, so it has no transactions',
      );
    return { settlement, feeSponsor };
  }

  function assertStatus(order: Order, action: OrderAction) {
    if (order.status !== FROM[action])
      throw new ApiError(
        409,
        'invalid_transition',
        `Cannot ${action} an order that is ${order.status}`,
      );
  }

  const unavailable = (order: Order, error: unknown) => {
    console.error(error);
    return new ApiError(
      503,
      'network_unavailable',
      `Could not reach ${order.chain}; try again shortly`,
    );
  };

  async function buildLock(order: Order, settlement: SettlementPort): Promise<UnsignedTx> {
    // Its signature must not outlive the wait for the escrow (ADR 0002, section 5).
    if (now() + SIGNING_WINDOW_MS > Date.parse(order.createdAt) + lockTimeoutSecs * 1000)
      throw new ApiError(409, 'lock_window_closed', 'This order is about to expire');
    const terms = escrowTermsOf(order);
    // Checked at creation too, but the account can have changed since.
    if (!(await settlement.canReceive(terms.recipient, terms.recipientAmount)))
      throw new ApiError(
        409,
        'account_cannot_receive_usdc',
        'The account that receives the USDC of this order cannot receive this amount',
      );
    return settlement.buildLock(terms);
  }

  function buildWith(
    settlement: SettlementPort,
    order: Order,
    request: BuildRequest,
    signer: AccountRef,
  ): Promise<UnsignedTx> {
    if (request.action === 'lock') return buildLock(order, settlement);
    const ref = { chain: order.chain, escrowId: order.escrowId! };
    switch (request.action) {
      case 'mark_paid':
        return settlement.buildMarkFiatSent(ref, signer, request.evidence);
      case 'release':
        return settlement.buildRelease(ref, signer);
      case 'cancel':
        return settlement.buildCancel(ref, signer);
      case 'dispute':
        return settlement.buildDispute(ref, signer);
    }
  }

  async function build(orderId: string, actor: Actor, request: BuildRequest) {
    const { action } = request;
    const order = await findOrder(persistence, orderId, actor);
    const { settlement } = portsOf(order);
    if (!mayTake(order, action, actor))
      throw new ApiError(
        403,
        'forbidden_actor',
        `A ${actor.kind} cannot ${action} a ${order.side} order`,
      );
    assertStatus(order, action);
    const signer = actor.kind === 'merchant' ? order.merchantAccount : order.endUserAccount;
    if (!signer || !order.merchantAccount || !order.endUserAccount)
      throw new ApiError(
        409,
        'settlement_unavailable',
        'This order has no accounts to settle with',
      );

    // Taken before the network is read, so a slow answer shortens the window instead of extending it.
    const at = now();
    let built: UnsignedTx;
    try {
      built = await buildWith(settlement, order, request, signer);
    } catch (error) {
      if (error instanceof ApiError) throw error;
      if (error instanceof ActionRefusedError)
        throw new ApiError(409, 'action_refused', `The network refused it: ${error.reason}`);
      throw unavailable(order, error);
    }
    const transaction: OrderTransaction = {
      id: `tx_${crypto.randomUUID()}`,
      orderId,
      action,
      actor: actor.kind,
      built,
      expiresAt: new Date(at + SIGNING_WINDOW_MS).toISOString(),
      submittedAt: null,
      txHash: null,
      confirmed: false,
    };
    await persistence.transaction(async (repos) => {
      await repos.transactions.deleteUnsent(orderId, new Date(at).toISOString());
      await repos.transactions.save(transaction);
    });
    const { id, expiresAt } = transaction;
    return { id, orderId, action, chain: built.chain, payload: built.payload, signer, expiresAt };
  }

  /** Reserves the transaction for one request. A result that is already known is returned as it is. */
  const claim = (orderId: string, id: string, actor: Actor) =>
    persistence.transaction(async (repos) => {
      const order = await findOrder(repos, orderId, actor);
      const transaction = await repos.transactions.get(id);
      if (transaction?.orderId !== orderId || transaction.actor !== actor.kind)
        throw new ApiError(404, 'transaction_not_found', 'Transaction not found');
      if (transaction.txHash !== null) return { order, transaction, isNew: false };
      if (transaction.submittedAt !== null)
        throw new ApiError(
          409,
          'transaction_in_progress',
          'This transaction was already sent; read the order to see its result',
        );
      if (now() >= Date.parse(transaction.expiresAt))
        throw new ApiError(409, 'transaction_expired', 'It expired; request a new transaction');
      assertStatus(order, transaction.action);
      const claimed = { ...transaction, submittedAt: new Date(now()).toISOString() };
      await repos.transactions.save(claimed);
      return { order, transaction: claimed, isNew: true };
    });

  const save = (transaction: OrderTransaction) =>
    persistence.transaction((repos) => repos.transactions.save(transaction));

  async function submit(orderId: string, id: string, actor: Actor, signedPayload: string) {
    const { order, transaction, isNew } = await claim(orderId, id, actor);
    if (!isNew) return { txHash: transaction.txHash!, confirmed: transaction.confirmed };
    /** Only when nothing was sent, or what was sent changed nothing. */
    const release = () => save({ ...transaction, submittedAt: null });
    const finish = async (txHash: string, confirmed: boolean) => {
      await save({ ...transaction, txHash, confirmed });
      return { txHash, confirmed };
    };

    let ports: ReturnType<typeof portsOf>;
    try {
      ports = portsOf(order);
    } catch (error) {
      await release();
      throw error;
    }
    const { settlement, feeSponsor } = ports;
    const { built } = transaction;
    for (let attempt = 1; ; attempt++) {
      let sponsored;
      try {
        sponsored = await feeSponsor.sponsor({ chain: built.chain, signedPayload }, built);
      } catch (error) {
        await release();
        if (error instanceof SponsorRejectedError)
          throw new ApiError(409, 'transaction_rejected', error.message);
        throw unavailable(order, error);
      }
      try {
        return await finish((await settlement.submit(sponsored)).txHash, true);
      } catch (error) {
        if (error instanceof TransactionUnknownError) return finish(error.hash, false);
        // It may have been sent, so the claim stays: this transaction is not sent again.
        if (!(error instanceof TransactionFailedError)) throw error;
        const isValid = error.canSponsorAgain && now() < Date.parse(transaction.expiresAt);
        if (isValid && attempt < SUBMIT_ATTEMPTS) continue;
        await release();
        throw new ApiError(
          409,
          'transaction_failed',
          'The network rejected it and nothing changed; request a new transaction',
        );
      }
    }
  }

  /**
   * Whether an escrow can hold the USDC of an order that is still `created`. It reads the network, so it runs before
   * the unit of work, which has to check `hasLockInFlight` for a `lock` sent since.
   */
  async function holdsEscrow(order: Order): Promise<boolean> {
    const settlement = chainRegistry.get(order.chain).settlement;
    if (!settlement || !order.endUserAccount || !order.merchantAccount) return false;
    const { depositor, externalRef } = escrowTermsOf(order);
    let escrow;
    try {
      escrow = await settlement.findEscrow(depositor, externalRef);
    } catch (error) {
      throw unavailable(order, error);
    }
    return escrow !== null && keepsOrderOpen(order, escrow);
  }

  return { build, submit, holdsEscrow };
}
