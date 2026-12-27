/**
 * One pass over the order timeouts (docs/order-lifecycle.md).
 *
 * - `created` past `lockTimeoutSecs`: expired off-chain, which releases the reserved merchant capacity and
 *   integrator fee.
 * - `escrow_locked` past its `paymentDeadline`: `submitExpire`.
 * - `fiat_sent` past its `confirmationTimeoutSecs`: `submitDispute`.
 *
 * The last two only run when `settlement` is given: the order then follows the on-chain event.
 */
import type { Order } from '@kalea/shared';
import { applyTransition } from './lifecycle.js';
import type { Sql } from './persistence/database.js';
import type { Persistence } from './persistence/port.js';

export interface TimeoutActionPort {
  submitExpire(order: Order): Promise<void>;
  submitDispute(order: Order): Promise<void>;
}

export interface TimeoutClaimStore {
  /** Claims `key`; false while another claim on it is still valid. */
  claim(key: string): Promise<boolean>;
  /** Releases `key`, so that a failed action is retried by the next pass. */
  release(key: string): Promise<void>;
}

/** After this long a claim can be taken again, so a pass stopped before submitting does not lose the action. */
export const CLAIM_LEASE_MS = 5 * 60_000;

/** Claims in PostgreSQL, shared by every instance and kept across restarts. */
export function createPgTimeoutClaimStore(
  sql: Sql,
  now: () => number = Date.now,
): TimeoutClaimStore {
  return {
    async claim(key) {
      const at = now();
      // Both times are ISO 8601 in UTC, so they compare as text.
      const { rows } = await sql.query(
        `INSERT INTO order_timeout_claims (claim_key, claimed_at)
         VALUES ($1, $2)
         ON CONFLICT (claim_key) DO UPDATE SET claimed_at = $2
         WHERE order_timeout_claims.claimed_at < $3
         RETURNING claim_key`,
        [key, new Date(at).toISOString(), new Date(at - CLAIM_LEASE_MS).toISOString()],
      );
      return rows.length === 1;
    },
    async release(key) {
      await sql.query('DELETE FROM order_timeout_claims WHERE claim_key = $1', [key]);
    },
  };
}

export interface RunOrderTimeoutsOptions {
  persistence: Persistence;
  lockTimeoutSecs: number;
  /** Submits `expire` and `dispute`. Without it those orders are left alone and nothing is claimed. */
  settlement?: { actions: TimeoutActionPort; claims: TimeoutClaimStore };
  now?: () => number;
  report?: (problem: { orderId: string; error: unknown }) => void;
}

export interface TimeoutRunResult {
  expiredCreated: string[];
  expireSubmitted: string[];
  disputeSubmitted: string[];
  failed: string[];
}

async function openOrders(persistence: Persistence): Promise<Order[]> {
  const orders: Order[] = [];
  for (const merchant of await persistence.merchants.list())
    for (const order of await persistence.orders.byMerchant(merchant.id))
      if (['created', 'escrow_locked', 'fiat_sent'].includes(order.status)) orders.push(order);
  return orders;
}

const isPast = (since: string, timeoutSecs: number, now: number): boolean =>
  now >= Date.parse(since) + timeoutSecs * 1000;

/** The action that is due on the escrow of an order, if any. */
function dueAction(order: Order, now: number): 'expire' | 'dispute' | undefined {
  if (order.status === 'escrow_locked' && order.paymentDeadline)
    return isPast(order.paymentDeadline, 0, now) ? 'expire' : undefined;
  if (order.status === 'fiat_sent')
    return isPast(order.updatedAt, order.confirmationTimeoutSecs, now) ? 'dispute' : undefined;
  return undefined;
}

/** A failing order is reported and the others continue. It rejects only when the orders cannot be listed. */
export async function runOrderTimeouts({
  persistence,
  lockTimeoutSecs,
  settlement,
  now = Date.now,
  report = (problem) => console.warn('Order timeout not applied:', problem),
}: RunOrderTimeoutsOptions): Promise<TimeoutRunResult> {
  const result: TimeoutRunResult = {
    expiredCreated: [],
    expireSubmitted: [],
    disputeSubmitted: [],
    failed: [],
  };
  const at = now();

  const expireUnlocked = (orderId: string) =>
    persistence.transaction(async (repos) => {
      const order = await repos.orders.get(orderId);
      if (order?.status !== 'created' || !isPast(order.createdAt, lockTimeoutSecs, at)) return;
      await applyTransition(repos, order, 'expired', at);
      result.expiredCreated.push(orderId);
    });

  const submit = async (
    orderId: string,
    { actions, claims }: NonNullable<RunOrderTimeoutsOptions['settlement']>,
  ) => {
    // Read again: the order can have moved since it was listed.
    const order = await persistence.orders.get(orderId);
    const action = order && dueAction(order, at);
    if (!order || !action) return;
    const key = `kalea:order-timeout:${orderId}:${action}`;
    if (!(await claims.claim(key))) return;
    try {
      if (action === 'expire') await actions.submitExpire(order);
      else await actions.submitDispute(order);
    } catch (error) {
      await claims.release(key);
      throw error;
    }
    (action === 'expire' ? result.expireSubmitted : result.disputeSubmitted).push(orderId);
  };

  for (const { id, status } of await openOrders(persistence)) {
    try {
      if (status === 'created') await expireUnlocked(id);
      else if (settlement) await submit(id, settlement);
    } catch (error) {
      result.failed.push(id);
      report({ orderId: id, error });
    }
  }
  return result;
}
