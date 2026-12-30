/**
 * One pass over the order timeouts (docs/order-lifecycle.md).
 *
 * - `created` past `lockTimeoutSecs`: expired off-chain, which releases the reserved merchant capacity and
 *   integrator fee. With `escrows`, an order of that network is kept while an escrow holds its funds.
 * - `escrow_locked` past its `paymentDeadline`: `submitExpire`.
 * - `fiat_sent` past its `confirmationTimeoutSecs`: `submitDispute`.
 *
 * The last two only run when `settlement` is given: the order then follows the on-chain event.
 */
import { TransactionUnknownError, type SettlementPort } from '@kalea/settlement';
import { CHAIN_IDS, type Order } from '@kalea/shared';
import { escrowTermsOf, keepsOrderOpen } from './escrow-terms.js';
import { applyTransition } from './lifecycle.js';
import { hasLockInFlight } from './order-transactions.js';
import type { Sql } from './persistence/database.js';
import type { Persistence } from './persistence/port.js';

export interface TimeoutActionPort {
  /** Whether the escrow of this order is one it can act on. A simulated order, or one of another network, is not. */
  handles(order: Order): boolean;
  submitExpire(order: Order): Promise<void>;
  submitDispute(order: Order): Promise<void>;
}

export interface TimeoutClaimStore {
  /** Claims `key` and returns what releases it, or null while another claim on it is still valid. */
  claim(key: string): Promise<string | null>;
  /** Releases that claim of `key`, so that a failed action is retried by the next pass. A later claim is kept. */
  release(key: string, claim: string): Promise<void>;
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
      const claimedAt = new Date(at).toISOString();
      // Both times are ISO 8601 in UTC, so they compare as text.
      const { rows } = await sql.query(
        `INSERT INTO order_timeout_claims (claim_key, claimed_at)
         VALUES ($1, $2)
         ON CONFLICT (claim_key) DO UPDATE SET claimed_at = $2
         WHERE order_timeout_claims.claimed_at < $3
         RETURNING claim_key`,
        [key, claimedAt, new Date(at - CLAIM_LEASE_MS).toISOString()],
      );
      return rows.length === 1 ? claimedAt : null;
    },
    async release(key, claim) {
      await sql.query('DELETE FROM order_timeout_claims WHERE claim_key = $1 AND claimed_at = $2', [
        key,
        claim,
      ]);
    },
  };
}

/** Most escrows looked up in one pass. A lookup takes up to two requests, and a Worker run has 50. */
export const MAX_ESCROW_LOOKUPS = 5;

/** Most actions submitted in one pass. One takes about ten requests, and a Worker run has 50. */
export const MAX_SUBMISSIONS = 2;

/** The network that settles on-chain. A `created` order of it expires only if no escrow holds its funds. */
export interface EscrowCheck {
  lookup: Pick<SettlementPort, 'chain' | 'findEscrow'>;
  /** False when this run could not read the new events: no order of the network expires then. */
  eventsRead: boolean;
}

export interface RunOrderTimeoutsOptions {
  persistence: Persistence;
  lockTimeoutSecs: number;
  /** Unset where nothing settles on-chain. */
  escrows?: EscrowCheck;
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
  // Every known network, not only the enabled ones: an order keeps its capacity reserved until it closes.
  for (const chain of CHAIN_IDS)
    for (const order of await persistence.orders.open(chain))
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
  escrows,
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

  const isUnlockedTooLong = (order: Order) =>
    order.status === 'created' && isPast(order.createdAt, lockTimeoutSecs, at);

  let lookups = 0;
  let submissions = 0;
  /** True when an escrow can be ruled out. It throws when the network cannot be read. */
  const hasNoEscrow = async (order: Order) => {
    if (!escrows || order.chain !== escrows.lookup.chain) return true;
    if (!escrows.eventsRead) return false;
    let terms: ReturnType<typeof escrowTermsOf>;
    try {
      terms = escrowTermsOf(order);
    } catch {
      return true;
    }
    // The next passes look up the rest.
    if (lookups >= MAX_ESCROW_LOOKUPS) return false;
    lookups += 1;
    const escrow = await escrows.lookup.findEscrow(terms.depositor, terms.externalRef);
    // A closed one with other terms is never accepted nor rejected, so it must not keep the order.
    if (!escrow || !keepsOrderOpen(order, escrow)) return true;
    // Reported and not counted as failed: the events or the reconciliation move the order.
    report({
      orderId: order.id,
      error: new Error(`not expired, its escrow ${escrow.ref.escrowId} exists`),
    });
    return false;
  };

  const expireUnlocked = async (listed: Order) => {
    // Before the transaction: every writer shares one lock, so an order that is not due must not take it.
    // The lookup goes here too, so that the network is never read while the lock is held.
    if (!isUnlockedTooLong(listed) || !(await hasNoEscrow(listed))) return;
    const expired = await persistence.transaction(async (repos) => {
      const order = await repos.orders.get(listed.id);
      if (!order || !isUnlockedTooLong(order)) return false;
      // Submitted after the lookup, or not on the network yet: the next passes look again.
      if (await hasLockInFlight(repos, order.id, at)) return false;
      await applyTransition(repos, order, 'expired', at, {
        actor: 'system',
        reason: 'lock_timeout',
      });
      return true;
    });
    if (expired) result.expiredCreated.push(listed.id);
  };

  const submit = async (
    orderId: string,
    { actions, claims }: NonNullable<RunOrderTimeoutsOptions['settlement']>,
  ) => {
    // Read again: the order can have moved since it was listed.
    const order = await persistence.orders.get(orderId);
    // Reported and not counted as failed: no retry can fix it.
    if (order?.status === 'escrow_locked' && !order.paymentDeadline)
      report({ orderId, error: new Error('escrow_locked order has no payment deadline') });
    const action = order && dueAction(order, at);
    if (!order || !action || !actions.handles(order)) return;
    // The next passes submit the rest.
    if (submissions >= MAX_SUBMISSIONS) return;
    const key = `kalea:order-timeout:${orderId}:${action}`;
    const claim = await claims.claim(key);
    if (claim === null) return;
    submissions += 1;
    try {
      if (action === 'expire') await actions.submitExpire(order);
      else await actions.submitDispute(order);
    } catch (error) {
      // It may have run: the claim is kept, so that the same call is not sent again before its event can arrive.
      if (!(error instanceof TransactionUnknownError)) await claims.release(key, claim);
      throw error;
    }
    (action === 'expire' ? result.expireSubmitted : result.disputeSubmitted).push(orderId);
  };

  const open = await openOrders(persistence);
  // A random first order, so that those kept by their escrow, or that keep failing, do not use up the lookups and
  // submissions of every pass.
  const start = escrows ? Math.floor(Math.random() * open.length) : 0;
  for (const listed of [...open.slice(start), ...open.slice(0, start)]) {
    const { id } = listed;
    try {
      if (listed.status === 'created') await expireUnlocked(listed);
      else if (settlement) await submit(id, settlement);
    } catch (error) {
      result.failed.push(id);
      report({ orderId: id, error });
    }
  }
  return result;
}
