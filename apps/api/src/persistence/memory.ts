import { USDC_DECIMALS, isTerminalStatus, roundTo, type Order } from '@kalea/shared';
import { externalRefOf } from '../escrow-terms.js';
import { evidenceEntry, transitionEntry, type HistoryEntry } from './history.js';
import type {
  CreditEntry,
  EventKey,
  FeeEntry,
  IdempotencyRecord,
  IntegratorKey,
  MerchantAccount,
  OrderEvidence,
  OrderTransaction,
  Persistence,
  Repositories,
  RewardEntry,
  Seed,
  StoredQuote,
  WebhookDelivery,
  WebhookEndpoint,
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
  transactions: new Map<string, OrderTransaction>(),
  history: [] as HistoryEntry[],
  evidence: [] as OrderEvidence[],
  evidenceFiles: new Map<string, Uint8Array>(),
  quotes: new Map<string, StoredQuote>(),
  idempotencyKeys: new Map<string, IdempotencyRecord>(),
  fees: [] as FeeEntry[],
  rewards: [] as RewardEntry[],
  insurance: new Map<string, number>(),
  webhookEndpoints: new Map<string, WebhookEndpoint>(),
  webhookDeliveries: new Map<string, WebhookDelivery>(),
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

/** The deliveries with an attempt left, the earliest first. */
const byNextAttempt = (state: State) =>
  [...state.webhookDeliveries.values()]
    .filter((d) => d.nextAttemptAt !== null)
    .sort((a, b) => Date.parse(a.nextAttemptAt!) - Date.parse(b.nextAttemptAt!));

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
    transactions: {
      get: async (id) => copy(read().transactions.get(id)),
      save: async (transaction) => put((s) => s.transactions, transaction.id, transaction),
      byOrder: async (orderId) =>
        copy([...read().transactions.values()].filter((t) => t.orderId === orderId)),
      deleteUnsent: async (orderId, cutoff) =>
        write((state) => {
          for (const [id, t] of state.transactions)
            if (t.orderId === orderId && t.submittedAt === null && t.expiresAt <= cutoff)
              state.transactions.delete(id);
        }),
    },
    history: {
      recordRejection: async (entry) => append((s) => s.history, entry),
      ofOrder: async (id, page) => {
        const entries = read().history.filter(
          (e) =>
            e.orderId === id &&
            (!page || e.reason !== 'evidence_added' || e.actor === page.evidenceOf),
        );
        return copy(page ? entries.slice(page.offset, page.offset + page.limit) : entries);
      },
    },
    evidence: {
      add: async (evidence, file) => {
        append((s) => s.evidence, evidence);
        put((s) => s.evidenceFiles, evidence.id, file);
        append((s) => s.history, evidenceEntry(evidence));
      },
      byOrder: async (id) => copy(read().evidence.filter((e) => e.orderId === id)),
      file: async (id) => copy(read().evidenceFiles.get(id)),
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
    },
    webhooks: {
      endpoint: async (id) => copy(read().webhookEndpoints.get(id)),
      setEndpoint: async (id, endpoint) => put((s) => s.webhookEndpoints, id, endpoint),
      add: async (delivery) => put((s) => s.webhookDeliveries, delivery.id, delivery),
      takeDue: async (now, retryAt, limit) => {
        const turns = new Map<string, number>();
        const due = byNextAttempt(read())
          .filter((d) => d.nextAttemptAt! <= now)
          .map((d) => {
            const key = JSON.stringify([d.integratorId, d.type]);
            const turn = turns.get(key) ?? 0;
            turns.set(key, turn + 1);
            return { d, turn, reminder: Number(d.type === 'order.payment_reminder') };
          })
          .sort((a, b) => b.reminder - a.reminder || a.turn - b.turn)
          .slice(0, limit)
          .map(({ d }) => ({
            ...d,
            attempts: d.attempts + 1,
            nextAttemptAt: retryAt[d.attempts] ?? null,
          }));
        for (const d of due) put((s) => s.webhookDeliveries, d.id, d);
        return copy(due);
      },
      nextAttemptAt: async () => byNextAttempt(read())[0]?.nextAttemptAt ?? undefined,
      remove: async (id) => write((state) => void state.webhookDeliveries.delete(id)),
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
