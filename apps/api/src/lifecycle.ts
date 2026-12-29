/**
 * Order lifecycle SIMULATION pending the Soroban escrow (docs/order-lifecycle.md).
 * No funds move on-chain: escrow ids are synthetic, and the fee debit, reward vault credit and
 * insurance contribution are off-chain bookkeeping that mirror what the escrow will do on release.
 */
import {
  USDC_DECIMALS,
  canTransition,
  roundTo,
  type Order,
  type OrderStatus,
  type Side,
} from '@kalea/shared';
import type { Actor } from './auth.js';
import { ApiError } from './errors.js';
import type { Repositories } from './persistence/port.js';

export const EVENT_TYPES = [
  'escrow_locked',
  'fiat_sent',
  'released',
  'cancelled',
  'disputed',
  'expired',
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

export const REWARD_LOCK_MS = 7 * 24 * 60 * 60_000;

type ActorKind = Actor['kind'];
const EITHER: ActorKind[] = ['integrator', 'merchant'];

/**
 * Who may drive each transition. The integrator acts on behalf of its end user.
 * `expired` stands in for the timeout trigger and `disputed` for "either party"; resolving a dispute
 * (leaving `disputed`) has no owner yet (open decision), so nobody may do it through the API.
 */
const ACTORS: Record<Side, Record<EventType, ActorKind[]>> = {
  buy: {
    escrow_locked: ['merchant'],
    fiat_sent: ['integrator'],
    released: ['merchant'],
    cancelled: ['integrator'],
    disputed: EITHER,
    expired: EITHER,
  },
  sell: {
    escrow_locked: ['integrator'],
    fiat_sent: ['merchant'],
    released: ['integrator'],
    cancelled: EITHER,
    disputed: EITHER,
    expired: EITHER,
  },
};

/** Prefix of the escrow ids of the API simulation, which exist on no network. */
export const SIMULATED_ESCROW = 'sim_escrow_';

/** The party that pays the fiat (the escrow recipient): the integrator on a buy, the merchant on a sell. */
export const fiatPayerKind = (side: Side): ActorKind =>
  side === 'buy' ? 'integrator' : 'merchant';

/** Who may drive `to` from the order's current status. */
function mayApply(order: Order, to: OrderStatus & EventType, actor: Actor): boolean {
  if (to === 'cancelled') {
    // Before the lock either party can cancel; while locked only the fiat payer can.
    if (order.status === 'created' || order.status === 'cancelled') return true;
    if (order.status === 'escrow_locked') return actor.kind === fiatPayerKind(order.side);
    return false;
  }
  return ACTORS[order.side][to].includes(actor.kind);
}

/** Must run inside a unit of work that also read `order`. */
export async function applyEvent(
  repos: Repositories,
  order: Order,
  to: OrderStatus & EventType,
  actor: Actor,
  now: number,
): Promise<Order> {
  const allowed = mayApply(order, to, actor);
  // Idempotent retry: repeating the transition that produced the current status returns it unchanged.
  if (order.status === to && allowed) return order;
  if (!canTransition(order.status, to))
    throw new ApiError(
      409,
      'invalid_transition',
      `Cannot move an order from ${order.status} to ${to}`,
    );
  if (order.status === 'disputed')
    throw new ApiError(
      403,
      'forbidden_actor',
      'Dispute resolution is not available through the API yet',
    );
  if (!allowed)
    throw new ApiError(
      403,
      'forbidden_actor',
      `A ${actor.kind} cannot set ${to} on a ${order.side} order`,
    );

  return applyTransition(
    repos,
    order,
    to,
    now,
    to === 'escrow_locked'
      ? {
          escrowId: `${SIMULATED_ESCROW}${crypto.randomUUID()}`,
          paymentDeadline: new Date(now + order.paymentTimeoutSecs * 1000).toISOString(),
        }
      : undefined,
  );
}

/**
 * Moves the order at `now` and settles its fee, reward and insurance on release. It does not check who asks: use
 * `applyEvent` for a request. `lock` is required to reach `escrow_locked`. Must run inside a unit of work that also
 * read `order`.
 */
export async function applyTransition(
  repos: Repositories,
  order: Order,
  to: OrderStatus,
  now: number,
  lock?: Pick<Order, 'escrowId' | 'paymentDeadline'>,
): Promise<Order> {
  if (!canTransition(order.status, to) || (to === 'escrow_locked') !== (lock !== undefined))
    throw new Error(`Order ${order.id} cannot move from ${order.status} to ${to}`);
  const at = new Date(now).toISOString();
  // A status change answers or closes any pending cancellation request.
  const { cancellationRequest: _cancellationRequest, ...orderWithoutRequest } = order;
  const next: Order = { ...orderWithoutRequest, ...lock, status: to, updatedAt: at };
  if (to === 'released') {
    const { integratorFeeUsdc, merchantRewardUsdc, insuranceUsdc } = order.breakdown;
    const integrator = (await repos.integrators.get(order.integratorId))!;
    await repos.integrators.setBalance(
      integrator.id,
      roundTo(integrator.prefundedBalanceUsdc - integratorFeeUsdc, USDC_DECIMALS),
    );
    await repos.ledger.addFee({
      integratorId: integrator.id,
      orderId: order.id,
      amountUsdc: integratorFeeUsdc,
      at,
    });
    await repos.ledger.addReward({
      merchantId: order.merchantId,
      orderId: order.id,
      amountUsdc: merchantRewardUsdc,
      releasedAt: at,
      unlockAt: new Date(now + REWARD_LOCK_MS).toISOString(),
    });
    await repos.ledger.addInsurance(order.id, insuranceUsdc);
  }
  await repos.orders.save(next);
  return next;
}

/** Integrators see exact amounts and the fee they pay, never the internal breakdown. */
export function integratorView(order: Order) {
  const { breakdown, rejectedEscrowId: _rejectedEscrowId, ...rest } = order;
  return {
    ...rest,
    kind: order.kind ?? 'transfer',
    integratorFeeUsdc: breakdown.integratorFeeUsdc,
  };
}

/** Merchants see exact amounts plus their reward; never the Kalea fee or the integrator's identity. */
export function merchantView(order: Order) {
  const {
    breakdown,
    quoteId: _quoteId,
    integratorId: _integratorId,
    endUserRef: _endUserRef,
    rejectedEscrowId: _rejectedEscrowId,
    ...rest
  } = order;
  return {
    ...rest,
    kind: order.kind ?? 'transfer',
    merchantRewardUsdc: breakdown.merchantRewardUsdc,
    escrowUsdc: breakdown.escrowUsdc,
  };
}
