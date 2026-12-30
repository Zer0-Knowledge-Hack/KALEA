import { USDC_DECIMALS, isTerminalStatus, roundTo, type Order } from '@kalea/shared';
import { externalRefOf } from '../escrow-terms.js';
import { transitionEntry, type HistoryEntry } from './history.js';
import type {
  CreditEntry,
  EventKey,
  FeeEntry,
  IdempotencyRecord,
  IntegratorKey,
  MerchantAccount,
  Persistence,
  Repositories,
  RewardEntry,
  Seed,
  StoredDeferredPayout,
  StoredQuote,
} from './port.js';

const emptyState = () => ({
  integrators: new Map<string, Seed['integrators'][number]>(),
  merchants: new Map<string, Seed['merchants'][number]>(),
  integratorKeys: [] as IntegratorKey[],
  merchantAccounts: [] as MerchantAccount[],
  // Added by an operator, so a reseed keeps them.
  operatorKeys: [] as IntegratorKey[],
  operatorAccounts: [] as MerchantAccount[],
  credits: [] as CreditEntry[],
  orders: new Map<string, Order>(),
  history: [] as HistoryEntry[],
  quotes: new Map<string, StoredQuote>(),
  idempotencyKeys: new Map<string, IdempotencyRecord>(),
  fees: [] as FeeEntry[],
  rewards: [] as RewardEntry[],
  insurance: new Map<string, number>(),
  deferredPayouts: [] as StoredDeferredPayout[],
  appliedEvents: new Set<string>(),
  cursors: new Map<string, string>(),
});

type State = ReturnType<typeof emptyState>;
/** Applies one change to the state the repositories write to. */
type Write = (change: (state: State) => void) => void;

const sum = (values: number[]) =>
  roundTo(
    values.reduce((a, b) => a + b, 0),
    USDC_DECIMALS,
  );
const eventId = (k: EventKey) => JSON.stringify([k.chain, k.txHash, k.eventIndex]);
const copy = <T>(value: T): T => structuredClone(value);

function applySeed(state: State, seed: Partial<Seed>) {
  for (const i of seed.integrators ?? [])
    if (!state.integrators.has(i.id)) state.integrators.set(i.id, copy(i));
  for (const m of seed.merchants ?? [])
    if (!state.merchants.has(m.id)) state.merchants.set(m.id, copy(m));
  state.integratorKeys = copy(
    (seed.integratorKeys ?? []).filter((k) => state.integrators.has(k.integratorId)),
  );
  state.merchantAccounts = copy([...(seed.merchantAccounts ?? [])]);
}

/** Repositories over the state `read` returns. A change may run more than once, so it must not keep references. */
function repositoriesOf(read: () => State, write: Write): Repositories {
  const openOrders = () => [...read().orders.values()].filter((o) => !isTerminalStatus(o.status));
  const byQuote = (quoteId: string) =>
    [...read().orders.values()].find((o) => o.quoteId === quoteId);
  const put = <T>(map: (state: State) => Map<string, T>, id: string, value: T) => {
    const stored = copy(value);
    write((state) => void map(state).set(id, copy(stored)));
  };
  const append = <T>(list: (state: State) => T[], value: T) => {
    const stored = copy(value);
    write((state) => void list(state).push(copy(stored)));
  };

  return {
    integrators: {
      get: async (id) => copy(read().integrators.get(id)),
      setBalance: async (id, balanceUsdc) =>
        write((state) => {
          const integrator = state.integrators.get(id);
          if (integrator) integrator.prefundedBalanceUsdc = balanceUsdc;
        }),
      keys: async () => copy([...read().integratorKeys, ...read().operatorKeys]),
      create: async (integrator) => {
        if (read().integrators.has(integrator.id)) throw new Error('Integrator already stored');
        put((s) => s.integrators, integrator.id, integrator);
      },
      addKey: async (key) => append((s) => s.operatorKeys, key),
    },
    merchants: {
      list: async () => copy([...read().merchants.values()]),
      accounts: async () => {
        const { merchantAccounts, operatorAccounts } = read();
        const made = new Set(operatorAccounts.map((a) => a.account));
        return copy([...merchantAccounts.filter((a) => !made.has(a.account)), ...operatorAccounts]);
      },
      create: async (merchant) => {
        if (read().merchants.has(merchant.id)) throw new Error('Merchant already stored');
        put((s) => s.merchants, merchant.id, merchant);
      },
      setCapacity: async (id, capacityUsdc) =>
        write((state) => {
          const merchant = state.merchants.get(id);
          if (merchant) merchant.capacityUsdc = capacityUsdc;
        }),
      addAccount: async (link) => append((s) => s.operatorAccounts, link),
      operatorAccounts: async () => copy(read().operatorAccounts),
    },
    orders: {
      get: async (id) => copy(read().orders.get(id)),
      save: async (order, change) => {
        const other = order.quoteId ? byQuote(order.quoteId) : undefined;
        if (other && other.id !== order.id) throw new Error('This quote already has an order');
        const entry = transitionEntry(read().orders.get(order.id)?.status, order, change);
        put((s) => s.orders, order.id, order);
        if (entry) append((s) => s.history, entry);
      },
      byQuote: async (quoteId) => copy(byQuote(quoteId)),
      byExternalRef: async (ref) =>
        copy([...read().orders.values()].find((o) => externalRefOf(o.id) === ref)),
      open: async (chain) => copy(openOrders().filter((o) => o.chain === chain)),
      byIntegrator: async (id) =>
        copy([...read().orders.values()].filter((o) => o.integratorId === id)),
      byMerchant: async (id) =>
        copy([...read().orders.values()].filter((o) => o.merchantId === id)),
      reservedFeesUsdc: async (id) =>
        sum(
          openOrders()
            .filter((o) => o.integratorId === id)
            .map((o) => o.breakdown.integratorFeeUsdc),
        ),
      committedUsdc: async (id) =>
        sum(
          openOrders()
            .filter((o) => o.merchantId === id)
            .map((o) => o.breakdown.escrowUsdc),
        ),
    },
    history: {
      recordRejection: async (entry) => append((s) => s.history, entry),
      ofOrder: async (id, page) => {
        const entries = read().history.filter((e) => e.orderId === id);
        return copy(page ? entries.slice(page.offset, page.offset + page.limit) : entries);
      },
    },
    quotes: {
      get: async (id) => copy(read().quotes.get(id)),
      save: async (quote) => put((s) => s.quotes, quote.id, quote),
      delete: async (id) => write((state) => void state.quotes.delete(id)),
      deleteExpired: async (cutoff) =>
        write((state) => {
          for (const [id, { expiresAt }] of state.quotes)
            if (expiresAt <= cutoff) state.quotes.delete(id);
        }),
    },
    idempotencyKeys: {
      get: async (integratorId, key) =>
        copy(read().idempotencyKeys.get(JSON.stringify([integratorId, key]))),
      insert: async (record) => {
        const id = JSON.stringify([record.integratorId, record.key]);
        if (read().idempotencyKeys.has(id)) throw new Error('Idempotency key already stored');
        put((s) => s.idempotencyKeys, id, record);
      },
    },
    ledger: {
      addCredit: async (entry) => append((s) => s.credits, entry),
      credits: async (id) => copy(read().credits.filter((c) => c.integratorId === id)),
      addFee: async (entry) => append((s) => s.fees, entry),
      fees: async (id) => copy(read().fees.filter((f) => f.integratorId === id)),
      addReward: async (entry) => append((s) => s.rewards, entry),
      rewards: async (id) => copy(read().rewards.filter((r) => r.merchantId === id)),
      addInsurance: async (orderId, amountUsdc) => put((s) => s.insurance, orderId, amountUsdc),
      insuranceUsdc: async () => sum([...read().insurance.values()]),
      addDeferredPayout: async (entry) =>
        write((state) => {
          if (
            state.deferredPayouts.some((d) => d.orderId === entry.orderId && d.kind === entry.kind)
          )
            return;
          if (entry.kind === 'reward')
            state.rewards = state.rewards.filter((r) => r.orderId !== entry.orderId);
          else state.insurance.delete(entry.orderId);
          state.deferredPayouts.push(copy({ ...entry, paidAt: null }));
        }),
      markDeferredPayoutPaid: async (orderId, kind, paidAt) => {
        const pending = read().deferredPayouts.some(
          (d) => d.orderId === orderId && d.kind === kind && d.paidAt === null,
        );
        if (!pending) return false;
        write((state) => {
          const record = state.deferredPayouts.find(
            (d) => d.orderId === orderId && d.kind === kind && d.paidAt === null,
          );
          if (record) record.paidAt = paidAt;
        });
        return true;
      },
      deferredPayouts: async (orderId) =>
        copy(read().deferredPayouts.filter((d) => d.orderId === orderId)),
      pendingDeferredPayouts: async () =>
        copy(read().deferredPayouts.filter((d) => d.paidAt === null)),
      pendingRewardUsdc: async (merchantId) =>
        sum(
          read()
            .deferredPayouts.filter(
              (d) => d.merchantId === merchantId && d.kind === 'reward' && d.paidAt === null,
            )
            .map((d) => d.amountUsdc),
        ),
    },
    chainEvents: {
      markApplied: async (key) => {
        if (read().appliedEvents.has(eventId(key))) return false;
        const id = eventId(key);
        write((state) => void state.appliedEvents.add(id));
        return true;
      },
      isApplied: async (key) => read().appliedEvents.has(eventId(key)),
      cursor: async (chain) => read().cursors.get(chain),
      setCursor: async (chain, cursor) => put((s) => s.cursors, chain, cursor),
    },
  };
}

/** Non-durable adapter for tests and local development. Records are copied in and out. */
export function createMemoryPersistence(initial: Partial<Seed> = {}): Persistence {
  const committed = emptyState();
  applySeed(committed, initial);
  let queue: Promise<unknown> = Promise.resolve();

  return {
    ...repositoriesOf(
      () => committed,
      (change) => change(committed),
    ),
    // A unit of work writes to its own copy and replays its changes on commit, so a rollback only drops them.
    transaction(work) {
      const run = queue.then(async () => {
        const draft = copy(committed);
        const changes: ((state: State) => void)[] = [];
        const result = await work(
          repositoriesOf(
            () => draft,
            (change) => {
              change(draft);
              changes.push(change);
            },
          ),
        );
        for (const change of changes) change(committed);
        return result;
      });
      queue = run.catch(() => undefined);
      return run;
    },
    snapshot: async (work) => {
      const frozen = copy(committed);
      return work(
        repositoriesOf(
          () => frozen,
          () => {
            throw new Error('A snapshot is read-only');
          },
        ),
      );
    },
    seed: async (seed) => applySeed(committed, seed),
    close: async () => undefined,
  };
}
