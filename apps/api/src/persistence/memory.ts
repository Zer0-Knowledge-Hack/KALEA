import { USDC_DECIMALS, isTerminalStatus, roundTo, type Order } from '@kalea/shared';
import type {
  EventKey,
  FeeEntry,
  IdempotencyRecord,
  IntegratorKey,
  MerchantAccount,
  Persistence,
  Repositories,
  RewardEntry,
  Seed,
  StoredQuote,
} from './port.js';

const emptyState = () => ({
  integrators: new Map<string, Seed['integrators'][number]>(),
  merchants: new Map<string, Seed['merchants'][number]>(),
  integratorKeys: [] as IntegratorKey[],
  merchantAccounts: [] as MerchantAccount[],
  orders: new Map<string, Order>(),
  quotes: new Map<string, StoredQuote>(),
  idempotencyKeys: new Map<string, IdempotencyRecord>(),
  fees: [] as FeeEntry[],
  rewards: [] as RewardEntry[],
  insurance: new Map<string, number>(),
  appliedEvents: new Set<string>(),
  cursors: new Map<string, string>(),
});

const sum = (values: number[]) =>
  roundTo(
    values.reduce((a, b) => a + b, 0),
    USDC_DECIMALS,
  );
const eventId = (k: EventKey) => JSON.stringify([k.chain, k.txHash, k.eventIndex]);
const copy = <T>(value: T): T => structuredClone(value);

function applySeed(state: ReturnType<typeof emptyState>, seed: Partial<Seed>) {
  for (const i of seed.integrators ?? [])
    if (!state.integrators.has(i.id)) state.integrators.set(i.id, copy(i));
  for (const m of seed.merchants ?? [])
    if (!state.merchants.has(m.id)) state.merchants.set(m.id, copy(m));
  state.integratorKeys = copy(
    (seed.integratorKeys ?? []).filter((k) => state.integrators.has(k.integratorId)),
  );
  state.merchantAccounts = copy([...(seed.merchantAccounts ?? [])]);
}

/** Non-durable adapter for tests and local development. Records are copied in and out. */
export function createMemoryPersistence(initial: Partial<Seed> = {}): Persistence {
  let state = emptyState();
  applySeed(state, initial);
  let queue: Promise<unknown> = Promise.resolve();

  const openOrders = () => [...state.orders.values()].filter((o) => !isTerminalStatus(o.status));

  const repositories: Repositories = {
    integrators: {
      get: async (id) => copy(state.integrators.get(id)),
      setBalance: async (id, balanceUsdc) => {
        const integrator = state.integrators.get(id);
        if (integrator) integrator.prefundedBalanceUsdc = balanceUsdc;
      },
      keys: async () => copy(state.integratorKeys),
    },
    merchants: {
      list: async () => copy([...state.merchants.values()]),
      accounts: async () => copy(state.merchantAccounts),
    },
    orders: {
      get: async (id) => copy(state.orders.get(id)),
      save: async (order) => void state.orders.set(order.id, copy(order)),
      byIntegrator: async (id) =>
        copy([...state.orders.values()].filter((o) => o.integratorId === id)),
      byMerchant: async (id) => copy([...state.orders.values()].filter((o) => o.merchantId === id)),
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
    quotes: {
      get: async (id) => copy(state.quotes.get(id)),
      save: async (quote) => void state.quotes.set(quote.id, copy(quote)),
      delete: async (id) => void state.quotes.delete(id),
    },
    idempotencyKeys: {
      get: async (integratorId, key) =>
        copy(state.idempotencyKeys.get(JSON.stringify([integratorId, key]))),
      insert: async (record) => {
        const id = JSON.stringify([record.integratorId, record.key]);
        if (state.idempotencyKeys.has(id)) throw new Error('Idempotency key already stored');
        state.idempotencyKeys.set(id, copy(record));
      },
    },
    ledger: {
      addFee: async (entry) => void state.fees.push(copy(entry)),
      fees: async (id) => copy(state.fees.filter((f) => f.integratorId === id)),
      addReward: async (entry) => void state.rewards.push(copy(entry)),
      rewards: async (id) => copy(state.rewards.filter((r) => r.merchantId === id)),
      addInsurance: async (orderId, amountUsdc) => void state.insurance.set(orderId, amountUsdc),
      insuranceUsdc: async () => sum([...state.insurance.values()]),
    },
    chainEvents: {
      markApplied: async (key) => {
        if (state.appliedEvents.has(eventId(key))) return false;
        state.appliedEvents.add(eventId(key));
        return true;
      },
      isApplied: async (key) => state.appliedEvents.has(eventId(key)),
      cursor: async (chain) => state.cursors.get(chain),
      setCursor: async (chain, cursor) => void state.cursors.set(chain, cursor),
    },
  };

  return {
    ...repositories,
    transaction(work) {
      const run = queue.then(async () => {
        const before = copy(state);
        try {
          return await work(repositories);
        } catch (error) {
          state = before;
          throw error;
        }
      });
      queue = run.catch(() => undefined);
      return run;
    },
    seed: async (seed) => applySeed(state, seed),
    close: async () => undefined,
  };
}
