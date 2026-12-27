/**
 * Settlement ports, shaped by Kalea's order lifecycle rather than by chain SDKs
 * (docs/adr/0001-multichain-settlement.md, decisions 1, 1a and 7).
 * No server-side port ever receives a key that belongs to a depositor or recipient.
 */
import type { AccountRef, BaseAmount, ChainId, OrderStatus } from '@kalea/shared';

/** Adapter-encoded transaction that no one has signed yet. */
export interface UnsignedTx {
  chain: ChainId;
  payload: string;
}

/** Adapter-encoded transaction signed by its owner. */
export interface SignedTx {
  chain: ChainId;
  signedPayload: string;
}

export interface TxRef {
  chain: ChainId;
  txHash: string;
}

/** One order escrow; `escrowId` is adapter-defined. */
export interface EscrowRef {
  chain: ChainId;
  escrowId: string;
}

export interface LockEscrowInput {
  /** Provides and locks the USDC. */
  depositor: AccountRef;
  recipient: AccountRef;
  /** Must be the depositor or the recipient. */
  merchant: AccountRef;
  recipientAmount: BaseAmount;
  reward: BaseAmount;
  insurance: BaseAmount;
  paymentTimeoutSecs: number;
  confirmationTimeoutSecs: number;
  /** 32-byte order reference as hex, unique per depositor. */
  externalRef: string;
}

/**
 * The on-chain state of an escrow, used to reconcile events before applying them. `externalRef` is unique only per
 * depositor, so anyone can lock an escrow that names another order's reference: compare the parties, amounts and
 * timeouts with the order before trusting the status.
 */
export interface EscrowState {
  ref: EscrowRef;
  externalRef: string;
  status: Exclude<OrderStatus, 'created'>;
  depositor: AccountRef;
  recipient: AccountRef;
  merchant: AccountRef;
  recipientAmount: BaseAmount;
  reward: BaseAmount;
  insurance: BaseAmount;
  /** ISO 8601. */
  paymentDeadline: string;
  confirmationTimeoutSecs: number;
}

export interface SettlementEvent {
  /** `(escrow.chain, txHash, eventIndex)` identifies the event for idempotency. */
  txHash: string;
  eventIndex: number;
  escrow: EscrowRef;
  externalRef: string;
  /** The status the order reaches; apply it only through `canTransition()`. */
  status: Exclude<OrderStatus, 'created'>;
  /** ISO 8601 time at which the network recorded it. */
  at: string;
}

export type Unsubscribe = () => void;

/** Where an adapter persists how far `watch` has read. The value is adapter-defined. */
export interface CursorStore {
  load(): Promise<string | null>;
  save(cursor: string): Promise<void>;
}

/** Server side: builds transactions, never signs them for a depositor or recipient. */
export interface SettlementPort {
  readonly chain: ChainId;
  buildLock(input: LockEscrowInput): Promise<UnsignedTx>;
  /** `evidence` is the 32-byte hash of the payment receipt, as hex. */
  buildMarkFiatSent(ref: EscrowRef, signer: AccountRef, evidence: string): Promise<UnsignedTx>;
  buildRelease(ref: EscrowRef, signer: AccountRef): Promise<UnsignedTx>;
  buildCancel(ref: EscrowRef, signer: AccountRef): Promise<UnsignedTx>;
  buildExpire(ref: EscrowRef): Promise<UnsignedTx>;
  buildDispute(ref: EscrowRef, signer: AccountRef): Promise<UnsignedTx>;
  buildResolve(ref: EscrowRef, outcome: 'release' | 'refund'): Promise<UnsignedTx>;
  submit(signed: SignedTx): Promise<TxRef>;
  /**
   * Whether the account can hold USDC and has room for `amount` more of it. Throws when the network cannot be read,
   * so that an outage is never taken for a no.
   */
  canReceive(account: AccountRef, amount: BaseAmount): Promise<boolean>;
  getEscrow(ref: EscrowRef): Promise<EscrowState | null>;
  /** The escrow this depositor locked with this 32-byte reference (hex), or null. */
  findEscrow(depositor: AccountRef, externalRef: string): Promise<EscrowState | null>;
  /**
   * Reads the finalized events since the persisted cursor once, for schedulers that cannot keep a loop. It rejects when
   * the network or a callback fails, and the next call continues from the last accepted event. `onMissedEvents` is
   * called when the network no longer keeps some of them, so that the caller reconciles its open orders. The position
   * does not move until it resolves.
   */
  poll(
    handler: (event: SettlementEvent) => Promise<void>,
    options?: { signal?: AbortSignal | undefined; onMissedEvents?: () => Promise<void> },
  ): Promise<void>;
  /** Emits finalized events only, resuming from the adapter's persisted cursor. */
  watch(handler: (event: SettlementEvent) => Promise<void>): Unsubscribe;
}

/** Server side: pays network fees for a transaction its owner already signed. */
export interface FeeSponsorPort {
  readonly chain: ChainId;
  sponsor(signed: SignedTx): Promise<SignedTx>;
}

export interface Challenge {
  chain: ChainId;
  account: AccountRef;
  /** Adapter-encoded message the account has to sign. */
  message: string;
  expiresAt: string;
}

export interface SignedChallenge {
  chain: ChainId;
  /** Optional when the signed message itself carries the account (e.g. SEP-10 XDR). */
  account?: AccountRef;
  /** Adapter-encoded signed message. */
  signedMessage: string;
}

/** Server side: proves who controls an account. Authentication only, never funds. */
export interface WalletAuthPort {
  readonly chain: ChainId;
  isValidAccount(account: string): boolean;
  createChallenge(account: AccountRef): Promise<Challenge>;
  verifyChallenge(signed: SignedChallenge): Promise<AccountRef>;
}

/** Client side (web app, integrator app or wallet provider): the only place a user key signs. */
export interface WalletPort {
  readonly chain: ChainId;
  account(): Promise<AccountRef>;
  signTransaction(tx: UnsignedTx): Promise<SignedTx>;
  signMessage(challenge: Challenge): Promise<SignedChallenge>;
}
