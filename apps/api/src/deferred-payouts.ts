/** Ledger updates for release payouts that the escrow could not send and still owes. */
import type { DeferredPayment, PayoutKind } from '@kalea/settlement';
import { fromBaseUnits, type Order } from '@kalea/shared';
import { REWARD_LOCK_MS } from './lifecycle.js';
import type { Repositories } from './persistence/port.js';

/** Records deferred release parts as pending, owed to the address pinned in the order. */
export async function recordDeferredPayments(
  repos: Repositories,
  order: Order,
  payments: readonly DeferredPayment[],
  deferredAt: string,
): Promise<void> {
  for (const payment of payments) {
    await repos.ledger.addDeferredPayout({
      orderId: order.id,
      merchantId: order.merchantId,
      kind: payment.kind,
      amountUsdc: fromBaseUnits(payment.amount.units, payment.amount.decimals),
      deferredAt,
    });
  }
}

/**
 * Credits a pending deferred payout once, when a retry paid it. A deferred reward's 7-day lock starts at that
 * payment, not at the release. Returns false when nothing was pending.
 */
export async function creditDeferredPayment(
  repos: Repositories,
  order: Order,
  kind: PayoutKind,
  paidAt: string,
): Promise<boolean> {
  const pending = (await repos.ledger.deferredPayouts(order.id)).find(
    (d) => d.kind === kind && d.paidAt === null,
  );
  if (!pending || !(await repos.ledger.markDeferredPayoutPaid(order.id, kind, paidAt)))
    return false;
  if (kind === 'reward') {
    await repos.ledger.addReward({
      merchantId: pending.merchantId,
      orderId: order.id,
      amountUsdc: pending.amountUsdc,
      releasedAt: pending.deferredAt,
      unlockAt: new Date(Date.parse(paidAt) + REWARD_LOCK_MS).toISOString(),
    });
  } else {
    await repos.ledger.addInsurance(order.id, pending.amountUsdc);
  }
  return true;
}
