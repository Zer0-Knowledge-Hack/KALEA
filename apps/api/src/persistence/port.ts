import type { UnsignedTx } from '@kalea/settlement';
import type {
  ChainId,
  Integrator,
  Merchant,
  Order,
  OrderKind,
  Quote,
  RateSourceName,
} from '@kalea/shared';
import type { HistoryEntry, OrderChange } from './history.js';

/** SHA-256 hex digest of an integrator API key. Raw keys are never stored. */
export interface IntegratorKey {
  integratorId: string;
  keyHash: string;
}

/** Links a merchant to an account it signs in with. */
export interface MerchantAccount {
  merchantId: string;
  account: string;
}

/** A merchant reward locked for a 7-day cycle after the order is released. */
export interface RewardEntry {
  merchantId: string;
  orderId: string;
  amountUsdc: number;
  releasedAt: string;
  unlockAt: string;
}

/** Test USDC an operator added to an integrator's prefunded balance. */
export interface CreditEntry {
  integratorId: string;
  amountUsdc: number;
  at: string;
}

export interface FeeEntry {
  integratorId: string;
  orderId: string;
  amountUsdc: number;
  at: string;
}

export interface StoredQuote extends Quote {
  id: string;
  integratorId: string;
  kind: OrderKind;
  rateSource: RateSourceName;
  rateAsOf: string;
}

/** The order created for an integrator's idempotency key, and a fingerprint of the request. */
export interface IdempotencyRecord {
  integratorId: string;
  key: string;
  fingerprint: string;
  orderId: string;
}

/** Identifies one chain event, so it is applied at most once. */
export interface EventKey {
  chain: ChainId;
  txHash: string;
  eventIndex: number;
}

/** An order action the API built for its owner to sign. */
export interface OrderTransaction {
  id: string;
  orderId: string;
  action: 'lock' | 'mark_paid' | 'release' | 'cancel' | 'dispute';
  /** Who asked for it, and the only one who can submit it. */
  actor: 'integrator' | 'merchant';
  /** What the signed answer is checked against. */
  built: UnsignedTx;
  /** ISO 8601. Not accepted from then on. */
  expiresAt: string;
  /** ISO 8601; null until it is submitted, and again if it changed nothing. */
  submittedAt: string | null;
  txHash: string | null;
  /** False while its result is unknown. */
  confirmed: boolean;
}

/** Where an integrator receives its webhooks, and the secret that signs them. */
export interface WebhookEndpoint {
  url: string;
  secret: string;
}

/** One webhook to deliver. */
export interface WebhookDelivery {
  /** The same in every attempt. */
  id: string;
  integratorId: string;
  orderId: string;
  type: 'order.status_changed' | 'order.payment_reminder';
  /** The exact text that is signed and sent. */
  body: string;
  /** Attempts already started. */
  attempts: number;
  /** ISO 8601. Null once there are no attempts left. */
  nextAttemptAt: string | null;
}

/** A file that a party added to a disputed order. */
export interface OrderEvidence {
  id: string;
  orderId: string;
  actor: 'integrator' | 'merchant';
  category: 'payment_receipt' | 'account_statement' | 'conversation' | 'other';
  /** Read from the content of the file. */
  contentType: 'image/jpeg' | 'image/png' | 'application/pdf';
  /** Bytes. */
  size: number;
  /** SHA-256 of the file, in lowercase hex. */
  hash: string;
  /** ISO 8601. */
  at: string;
}

export interface Seed {
  integrators: readonly Integrator[];
  merchants: readonly Merchant[];
  integratorKeys: readonly IntegratorKey[];
  merchantAccounts: readonly MerchantAccount[];
}

export interface Repositories {
  integrators: {
    get(id: string): Promise<Integrator | undefined>;
    setBalance(id: string, balanceUsdc: number): Promise<void>;
    keys(): Promise<IntegratorKey[]>;
    /** Fails if the id is already stored. */
    create(integrator: Integrator): Promise<void>;
    /** Adds an operator-issued key, which a reseed keeps. */
    addKey(key: IntegratorKey): Promise<void>;
  };
  merchants: {
    /** In the order they were first stored. */
    list(): Promise<Merchant[]>;
    accounts(): Promise<MerchantAccount[]>;
    /** Fails if the id is already stored. */
    create(merchant: Merchant): Promise<void>;
    setCapacity(id: string, capacityUsdc: number): Promise<void>;
    /** Adds an operator-made link, which a reseed keeps. */
    addAccount(link: MerchantAccount): Promise<void>;
    /** The links made by an operator, without the configured ones. */
    operatorAccounts(): Promise<MerchantAccount[]>;
  };
  orders: {
    get(id: string): Promise<Order | undefined>;
    /**
     * Inserts the order, or replaces the one with the same id. A quote creates at most one order: saving a second
     * order with the same `quoteId` fails. A new order or a new status is stored together with its history entry, and
     * fails without `change`.
     */
    save(order: Order, change?: OrderChange): Promise<void>;
    byQuote(quoteId: string): Promise<Order | undefined>;
    /** The order whose `externalRefOf(id)` is `externalRef`. */
    byExternalRef(externalRef: string): Promise<Order | undefined>;
    /** The orders of a network that are not in a terminal status, oldest first. */
    open(chain: ChainId): Promise<Order[]>;
    byIntegrator(integratorId: string): Promise<Order[]>;
    byMerchant(merchantId: string): Promise<Order[]>;
    /** Fees of the integrator's open orders. */
    reservedFeesUsdc(integratorId: string): Promise<number>;
    /** Escrow amounts of the merchant's open orders. */
    committedUsdc(merchantId: string): Promise<number>;
  };
  transactions: {
    get(id: string): Promise<OrderTransaction | undefined>;
    /** Inserts it, or replaces the one with the same id. */
    save(transaction: OrderTransaction): Promise<void>;
    byOrder(orderId: string): Promise<OrderTransaction[]>;
    /** Deletes those of the order that were never submitted and whose `expiresAt` is at or before `cutoff`. */
    deleteUnsent(orderId: string, cutoff: string): Promise<void>;
  };
  history: {
    /** Records something that did not change an order. Entries of changes come from `orders.save`. */
    recordRejection(entry: HistoryEntry & { outcome: 'rejected' }): Promise<void>;
    /**
     * Oldest first. `page` skips `offset` entries and returns at most `limit`; without it, every entry. A page counts
     * only what the party `evidenceOf` may see, which leaves out the evidence that the other party added.
     */
    ofOrder(
      orderId: string,
      page?: { offset: number; limit: number; evidenceOf: OrderEvidence['actor'] },
    ): Promise<HistoryEntry[]>;
  };
  evidence: {
    /** Stores the record, its file and its history entry. Records are never changed or deleted. */
    add(evidence: OrderEvidence, file: Uint8Array): Promise<void>;
    /** Oldest first. */
    byOrder(orderId: string): Promise<OrderEvidence[]>;
    file(id: string): Promise<Uint8Array | undefined>;
  };
  quotes: {
    get(id: string): Promise<StoredQuote | undefined>;
    save(quote: StoredQuote): Promise<void>;
    delete(id: string): Promise<void>;
    /** Deletes the quotes whose `expiresAt` is at or before `cutoff` (ISO 8601, UTC, with milliseconds). */
    deleteExpired(cutoff: string): Promise<void>;
  };
  idempotencyKeys: {
    get(integratorId: string, key: string): Promise<IdempotencyRecord | undefined>;
    /** Fails if the key is already stored. */
    insert(record: IdempotencyRecord): Promise<void>;
  };
  ledger: {
    addCredit(entry: CreditEntry): Promise<void>;
    credits(integratorId: string): Promise<CreditEntry[]>;
    addFee(entry: FeeEntry): Promise<void>;
    fees(integratorId: string): Promise<FeeEntry[]>;
    addReward(entry: RewardEntry): Promise<void>;
    rewards(merchantId: string): Promise<RewardEntry[]>;
    addInsurance(orderId: string, amountUsdc: number): Promise<void>;
    insuranceUsdc(): Promise<number>;
  };
  webhooks: {
    endpoint(integratorId: string): Promise<WebhookEndpoint | undefined>;
    /** Sets the endpoint, or replaces the stored one. */
    setEndpoint(integratorId: string, endpoint: WebhookEndpoint): Promise<void>;
    add(delivery: WebhookDelivery): Promise<void>;
    /**
     * Starts an attempt of up to `limit` deliveries due at `now`: reminders first, because they expire, and one
     * integrator after the other, so that none holds back the rest. The next attempt of each becomes `retryAt[attempts]`, or null after the last one, so two callers
     * never take the same attempt. Returns them as they are stored afterwards.
     */
    takeDue(now: string, retryAt: readonly string[], limit: number): Promise<WebhookDelivery[]>;
    /** When the next attempt is due, if there is one. */
    nextAttemptAt(): Promise<string | undefined>;
    remove(id: string): Promise<void>;
  };
  chainEvents: {
    /** Records the key; false when it was already applied. */
    markApplied(key: EventKey): Promise<boolean>;
    isApplied(key: EventKey): Promise<boolean>;
    cursor(chain: ChainId): Promise<string | undefined>;
    setCursor(chain: ChainId, cursor: string): Promise<void>;
  };
}

/** Port for the API's state (ADR 0002 section 1). Adapters live next to this file. */
export interface Persistence extends Repositories {
  /**
   * One unit of work: it commits when `work` resolves, rolls back when it throws, and no other unit of work
   * interleaves with it. Units of work do not nest.
   */
  transaction<T>(work: (repositories: Repositories) => Promise<T>): Promise<T>;
  /**
   * Consistent read-only view of the committed state: every read sees the same moment, writes are refused, and it
   * never waits for a unit of work.
   */
  snapshot<T>(work: (repositories: Repositories) => Promise<T>): Promise<T>;
  /**
   * Stores missing integrators and merchants (existing ones, and their balances, are kept) and replaces the
   * configured API keys and account links with the given ones. Those added by an operator are kept.
   */
  seed(seed: Seed): Promise<void>;
  close(): Promise<void>;
}
