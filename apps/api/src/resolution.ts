/** Why the arbiter resolved a dispute, and how that reaches the history of the order. */
import type { Order, OrderStatus } from '@kalea/shared';
import type { Repositories } from './persistence/port.js';

export type ResolutionOutcome = 'release' | 'refund';

/** The reasons for each outcome. They are codes, so that the history holds no personal data. */
export const RESOLUTION_REASONS = {
  release: ['payment_verified'],
  refund: [
    'payment_not_found',
    'payment_wrong_amount',
    'payment_reversed',
    'recipient_cannot_receive',
  ],
} as const;

export type ResolutionReason = (typeof RESOLUTION_REASONS)[ResolutionOutcome][number];

export interface Resolution {
  outcome: ResolutionOutcome;
  reason: ResolutionReason;
}

/** How long reconciliation leaves a dispute to the event of a resolution whose result was not seen. */
export const RESOLUTION_EVENT_WAIT_MS = 10 * 60_000;

const STATUS_OF = { release: 'released', refund: 'cancelled' } as const;

/**
 * The reason of the resolution that closed a disputed order. An event names its transaction, so only that one counts:
 * the depositor can also concede. Without an event, only a resolution whose result was seen counts.
 */
export async function resolutionReasonOf(
  repos: Pick<Repositories, 'transactions'>,
  { id, status }: Order,
  to: OrderStatus,
  txHash?: string,
): Promise<ResolutionReason | undefined> {
  if (status !== 'disputed') return undefined;
  const sent = (await repos.transactions.byOrder(id)).find(
    ({ resolution, txHash: hash, confirmed }) =>
      resolution !== undefined &&
      STATUS_OF[resolution.outcome] === to &&
      (txHash === undefined ? confirmed : hash === txHash),
  );
  return sent?.resolution?.reason;
}

/** Whether the event of a resolution may still arrive. Closing the order before it would lose the reason. */
export async function awaitsResolutionEvent(
  repos: Pick<Repositories, 'transactions'>,
  { id, status }: Order,
  now: number,
): Promise<boolean> {
  if (status !== 'disputed') return false;
  return (await repos.transactions.byOrder(id)).some(
    ({ resolution, submittedAt, confirmed }) =>
      resolution !== undefined &&
      submittedAt !== null &&
      !confirmed &&
      now < Date.parse(submittedAt) + RESOLUTION_EVENT_WAIT_MS,
  );
}
