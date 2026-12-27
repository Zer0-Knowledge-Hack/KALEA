/**
 * Periodic order timeout runner (docs/order-lifecycle.md).
 *
 * - `created` past `lockTimeoutSeconds`: transitioned to `expired` off-chain inside a
 *   transaction (which automatically releases reserved merchant capacity and integrator fee
 *   because those queries exclude terminal statuses).
 * - `escrow_locked` past `paymentTimeoutSeconds`: invokes `actions.submitExpire(order)`.
 * - `fiat_sent` past `confirmationTimeoutSeconds`: invokes `actions.submitDispute(order)`.
 *
 * Until real Stellar settlement is wired (#64), the default action port is a safe no-op.
 */
import { canTransition, type Order } from '@kalea/shared';
import type { Sql } from './persistence/database.js';
import type { Persistence } from './persistence/port.js';

export interface TimeoutConfig {
  lockTimeoutSeconds: number;
  paymentTimeoutSeconds: number;
  confirmationTimeoutSeconds: number;
}

export interface TimeoutActionPort {
  submitExpire(order: Order): Promise<void>;
  submitDispute(order: Order): Promise<void>;
}

export const noopTimeoutActions: TimeoutActionPort = {
  async submitExpire() {},
  async submitDispute() {},
};

/**
 * Optional lock wrapper for multi-instance coordination (for example PostgreSQL
 * `pg_try_advisory_xact_lock`). When the lock is already held by another instance,
 * returns `{ acquired: false }` without executing `work`.
 */
export type RunWithLock = <T>(
  key: string,
  work: () => Promise<T>,
) => Promise<{ acquired: true; value: T } | { acquired: false }>;

export interface TimeoutClaimStore {
  /** Atomically claims `key`; returns `true` only for the first caller. */
  claim(key: string): Promise<boolean>;
  /** Releases `key` so a failed action can be retried on a subsequent run. */
  release(key: string): Promise<void>;
}

/** Durable PostgreSQL-backed claim store safe across Worker restarts and multiple instances. */
export function createPgTimeoutClaimStore(
  sql: Sql,
  now: () => number = Date.now,
): TimeoutClaimStore {
  return {
    async claim(key) {
      const { rows } = await sql.query(
        `INSERT INTO order_timeout_claims (claim_key, claimed_at)
         VALUES ($1, $2)
         ON CONFLICT (claim_key) DO NOTHING
         RETURNING claim_key`,
        [key, new Date(now()).toISOString()],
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
  config: TimeoutConfig;
  actions?: TimeoutActionPort;
  now?: () => number;
  /** Optional distributed lock wrapper (e.g. Postgres advisory lock). */
  withLock?: RunWithLock;
  /** Optional shared claim store to guard external actions across instances. */
  claims?: TimeoutClaimStore;
}

export interface TimeoutRunResult {
  expiredCreated: string[];
  expireSubmitted: string[];
  disputeSubmitted: string[];
  skipped: string[];
}

const defaultClaims = new WeakMap<Persistence, Set<string>>();

function getDefaultClaimStore(persistence: Persistence): TimeoutClaimStore {
  let set = defaultClaims.get(persistence);
  if (!set) {
    set = new Set<string>();
    defaultClaims.set(persistence, set);
  }
  const claimed = set;
  return {
    async claim(key) {
      if (claimed.has(key)) return false;
      claimed.add(key);
      return true;
    },
    async release(key) {
      claimed.delete(key);
    },
  };
}

const defaultWithLock: RunWithLock = async (_key, work) => ({
  acquired: true,
  value: await work(),
});

async function listCandidateOrders(persistence: Persistence): Promise<Order[]> {
  const merchants = await persistence.merchants.list();
  const seen = new Set<string>();
  const orders: Order[] = [];
  for (const merchant of merchants) {
    for (const order of await persistence.orders.byMerchant(merchant.id)) {
      if (seen.has(order.id)) continue;
      if (
        order.status === 'created' ||
        order.status === 'escrow_locked' ||
        order.status === 'fiat_sent'
      ) {
        seen.add(order.id);
        orders.push(order);
      }
    }
  }
  return orders;
}

const isPast = (isoTimestamp: string, timeoutSeconds: number, nowMs: number): boolean => {
  const sinceMs = Date.parse(isoTimestamp);
  return Number.isFinite(sinceMs) && nowMs - sinceMs >= timeoutSeconds * 1000;
};

export async function runOrderTimeouts({
  persistence,
  config,
  actions = noopTimeoutActions,
  now = Date.now,
  withLock = defaultWithLock,
  claims = getDefaultClaimStore(persistence),
}: RunOrderTimeoutsOptions): Promise<TimeoutRunResult> {
  const result: TimeoutRunResult = {
    expiredCreated: [],
    expireSubmitted: [],
    disputeSubmitted: [],
    skipped: [],
  };

  const jobRun = await withLock('kalea:order-timeouts:job', async () => {
    const candidates = await listCandidateOrders(persistence);
    const nowMs = now();
    const at = new Date(nowMs).toISOString();

    for (const candidate of candidates) {
      if (candidate.status === 'created') {
        if (!isPast(candidate.createdAt, config.lockTimeoutSeconds, nowMs)) continue;

        const locked = await withLock(`kalea:order-timeout:${candidate.id}:lock`, async () =>
          persistence.transaction(async (repos) => {
            const current = await repos.orders.get(candidate.id);
            if (!current || current.status !== 'created') return false;
            if (!isPast(current.createdAt, config.lockTimeoutSeconds, nowMs)) return false;
            if (!canTransition(current.status, 'expired')) return false;

            const next: Order = { ...current, status: 'expired', updatedAt: at };
            await repos.orders.save(next);
            return true;
          }),
        );

        if (locked.acquired && locked.value) {
          result.expiredCreated.push(candidate.id);
        } else {
          result.skipped.push(candidate.id);
        }
        continue;
      }

      if (candidate.status === 'escrow_locked') {
        if (!isPast(candidate.updatedAt, config.paymentTimeoutSeconds, nowMs)) continue;

        const claimKey = `kalea:order-timeout:${candidate.id}:expire`;
        const locked = await withLock(claimKey, async () => {
          const current = await persistence.orders.get(candidate.id);
          if (!current || current.status !== 'escrow_locked') return false;
          if (!isPast(current.updatedAt, config.paymentTimeoutSeconds, nowMs)) return false;
          if (!canTransition(current.status, 'expired')) return false;

          if (!(await claims.claim(claimKey))) return false;
          try {
            await actions.submitExpire(current);
            return true;
          } catch (error) {
            await claims.release(claimKey);
            throw error;
          }
        });

        if (locked.acquired && locked.value) {
          result.expireSubmitted.push(candidate.id);
        } else {
          result.skipped.push(candidate.id);
        }
        continue;
      }

      if (candidate.status === 'fiat_sent') {
        if (!isPast(candidate.updatedAt, config.confirmationTimeoutSeconds, nowMs)) continue;

        const claimKey = `kalea:order-timeout:${candidate.id}:dispute`;
        const locked = await withLock(claimKey, async () => {
          const current = await persistence.orders.get(candidate.id);
          if (!current || current.status !== 'fiat_sent') return false;
          if (!isPast(current.updatedAt, config.confirmationTimeoutSeconds, nowMs)) return false;
          if (!canTransition(current.status, 'disputed')) return false;

          if (!(await claims.claim(claimKey))) return false;
          try {
            await actions.submitDispute(current);
            return true;
          } catch (error) {
            await claims.release(claimKey);
            throw error;
          }
        });

        if (locked.acquired && locked.value) {
          result.disputeSubmitted.push(candidate.id);
        } else {
          result.skipped.push(candidate.id);
        }
      }
    }
  });

  if (!jobRun.acquired) {
    return result;
  }
  return result;
}
