/**
 * The escrow an order must have on its network (docs/escrow-spec.md). The same terms build the lock transaction and
 * decide whether an escrow found on-chain belongs to the order.
 */
import { createHash } from 'node:crypto';
import type { EscrowState, LockEscrowInput } from '@kalea/settlement';
import {
  CHAIN_USDC_DECIMALS,
  toBaseUnits,
  type ChainId,
  type Order,
  type QuoteBreakdown,
} from '@kalea/shared';

/** The three amounts `lock` takes, in base units. */
export interface EscrowAmounts {
  recipientAmount: bigint;
  reward: bigint;
  insurance: bigint;
}

/**
 * The three amounts `lock` takes, each rounded down on its own to the chain's decimals. Rejects less than
 * 1 USDC to the recipient, the minimum of both escrow contracts.
 */
export function escrowBaseUnits(
  chain: ChainId,
  breakdown: Pick<QuoteBreakdown, 'recipientUsdc' | 'merchantRewardUsdc' | 'insuranceUsdc'>,
): EscrowAmounts {
  const decimals = CHAIN_USDC_DECIMALS[chain];
  const units = (amount: number) => toBaseUnits(amount, decimals, 'floor');
  const amounts = {
    recipientAmount: units(breakdown.recipientUsdc),
    reward: units(breakdown.merchantRewardUsdc),
    insurance: units(breakdown.insuranceUsdc),
  };
  if (amounts.recipientAmount < units(1))
    throw new Error('The escrow minimum is 1 USDC to the recipient: quote a larger amount.');
  return amounts;
}

/**
 * The order's 32-byte reference on-chain, as hex. A hash, so the public ledger does not show the order id.
 * Migration 4 computes the same value in SQL.
 */
export const externalRefOf = (orderId: string): string =>
  createHash('sha256').update(orderId).digest('hex');

/**
 * Whether an escrow found with the reference of the order must keep it from closing. One that was rejected for its
 * terms does not count, nor one that is closed and gave the USDC back.
 */
export const keepsOrderOpen = (order: Order, { ref, status }: EscrowState): boolean =>
  ref.escrowId !== order.rejectedEscrowId && status !== 'expired' && status !== 'cancelled';

/** Throws for an order without both accounts: it was not created to settle on-chain. */
export function escrowTermsOf(order: Order): LockEscrowInput {
  const { id, side, chain, endUserAccount, merchantAccount, breakdown } = order;
  if (!endUserAccount) throw new Error(`Order ${id} has no end-user account to settle with`);
  if (!merchantAccount) throw new Error(`Order ${id} has no merchant account to settle with`);
  const decimals = CHAIN_USDC_DECIMALS[chain];
  const { recipientAmount, reward, insurance } = escrowBaseUnits(chain, breakdown);
  return {
    depositor: side === 'buy' ? merchantAccount : endUserAccount,
    recipient: side === 'buy' ? endUserAccount : merchantAccount,
    merchant: merchantAccount,
    recipientAmount: { units: recipientAmount, decimals },
    reward: { units: reward, decimals },
    insurance: { units: insurance, decimals },
    paymentTimeoutSecs: order.paymentTimeoutSecs,
    confirmationTimeoutSecs: order.confirmationTimeoutSecs,
    externalRef: externalRefOf(id),
  };
}
