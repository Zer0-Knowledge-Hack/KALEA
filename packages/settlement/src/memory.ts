import {
  formatAccountRef,
  type AccountRef,
  type BaseAmount,
  type ChainId,
  type OrderStatus,
} from '@kalea/shared';
import { ActionRefusedError, SponsorRejectedError, TransactionFailedError } from './errors';
import type {
  EscrowRef,
  EscrowState,
  FeeSponsorPort,
  LockEscrowInput,
  SettlementEvent,
  SettlementPort,
  UnsignedTx,
  WalletPort,
} from './ports';

type Call =
  | { action: 'lock'; terms: LockEscrowInput }
  | { action: 'mark_paid'; escrowId: string; evidence: string }
  | { action: 'release' | 'cancel' | 'expire' | 'dispute'; escrowId: string }
  | { action: 'resolve'; escrowId: string; outcome: 'release' | 'refund' };

interface Prepared {
  call: Call;
  /** Who has to sign it; null when anyone can send it. */
  signer: AccountRef | null;
}

interface Escrow {
  state: EscrowState;
  /** Epoch milliseconds; set when the payment is marked as sent. */
  confirmationDeadline: number;
}

export interface MemoryNetworkConfig {
  chain: ChainId;
  /** Epoch milliseconds. */
  now?: () => number;
  /** Default: every account of the network can. */
  canReceive?: (account: AccountRef, amount: BaseAmount) => boolean;
}

export interface MemoryNetwork {
  settlement: SettlementPort;
  feeSponsor: FeeSponsorPort;
  /** The account that pays the fees. It can open a dispute once the confirmation timeout has passed. */
  sponsorAccount: AccountRef;
  /** The prefix of its escrow ids, before the colon. */
  escrowContractId: string;
  /** A wallet of any account. There are no keys: it only records who approved the action. */
  wallet(account: AccountRef): WalletPort;
}

/** Bigints do not exist in JSON, so they travel as `{"$": "units"}`. */
const encode = (value: unknown): string =>
  JSON.stringify(value, (_key, item: unknown) =>
    typeof item === 'bigint' ? { $: item.toString() } : item,
  );
const decode = <T>(text: string): T =>
  JSON.parse(text, (_key, item: unknown) =>
    item !== null && typeof item === 'object' && '$' in item ? BigInt(String(item.$)) : item,
  ) as T;

/**
 * A network in memory with the rules of the escrow contract (docs/escrow-spec.md), for tests and local development.
 * It holds no funds and checks no real signature, so never register it where orders are worth something. A restart
 * loses its escrows.
 */
export function createMemoryNetwork({
  chain,
  now = Date.now,
  canReceive = () => true,
}: MemoryNetworkConfig): MemoryNetwork {
  const escrowContractId = 'memory';
  const sponsorAccount = formatAccountRef(chain, 'memory-sponsor');
  const arbiter = formatAccountRef(chain, 'memory-arbiter');
  const escrows = new Map<string, Escrow>();
  const events: SettlementEvent[] = [];
  let cursor = 0;
  /** Networks record whole seconds. */
  const ledgerTime = () => Math.floor(now() / 1000) * 1000;

  const find = (depositor: AccountRef, externalRef: string) =>
    [...escrows.values()].find(
      ({ state }) => state.depositor === depositor && state.externalRef === externalRef,
    );

  /** Applies the call, or only checks it. */
  function run({ call, signer }: Prepared, txHash?: string): void {
    const { action } = call;
    const refuse = (reason: string): never => {
      throw new ActionRefusedError(action, reason);
    };
    const at = ledgerTime();
    const emit = (state: EscrowState, status: Exclude<OrderStatus, 'created'>) => {
      state.status = status;
      events.push({
        txHash: txHash!,
        eventIndex: 0,
        escrow: state.ref,
        externalRef: state.externalRef,
        status,
        at: new Date(at).toISOString(),
      });
    };

    if (call.action === 'lock') {
      const { paymentTimeoutSecs, ...terms } = call.terms;
      const { depositor, recipient, merchant, externalRef } = terms;
      if (signer !== depositor) refuse('NotAllowed');
      if (depositor === recipient) refuse('SameParties');
      if (merchant !== depositor && merchant !== recipient) refuse('InvalidMerchant');
      if (find(depositor, externalRef)) refuse('DuplicateRef');
      if (txHash === undefined) return;
      const ref = { chain, escrowId: `${escrowContractId}:${crypto.randomUUID()}` };
      const state: EscrowState = {
        ...terms,
        ref,
        status: 'escrow_locked',
        paymentDeadline: new Date(at + paymentTimeoutSecs * 1000).toISOString(),
      };
      escrows.set(ref.escrowId, { state, confirmationDeadline: 0 });
      return emit(state, 'escrow_locked');
    }

    const escrow = escrows.get(call.escrowId) ?? refuse('OrderNotFound');
    const { state } = escrow;
    const from = (...allowed: OrderStatus[]) => {
      if (!allowed.includes(state.status)) refuse('InvalidState');
    };
    const signedBy = (...allowed: AccountRef[]) => {
      if (!signer || !allowed.includes(signer)) refuse('NotAllowed');
    };
    let next: Exclude<OrderStatus, 'created'>;
    switch (call.action) {
      case 'mark_paid':
        signedBy(state.recipient);
        from('escrow_locked');
        if (at >= Date.parse(state.paymentDeadline)) refuse('DeadlinePassed');
        next = 'fiat_sent';
        break;
      case 'release':
        signedBy(state.depositor);
        from('fiat_sent', 'disputed');
        next = 'released';
        break;
      case 'cancel':
        signedBy(state.recipient);
        from('escrow_locked');
        next = 'cancelled';
        break;
      case 'expire':
        from('escrow_locked');
        if (at < Date.parse(state.paymentDeadline)) refuse('NotExpired');
        next = 'expired';
        break;
      case 'dispute':
        from('fiat_sent');
        if (at < escrow.confirmationDeadline) signedBy(state.depositor, state.recipient);
        next = 'disputed';
        break;
      case 'resolve':
        signedBy(arbiter);
        from('disputed');
        next = call.outcome === 'release' ? 'released' : 'cancelled';
        break;
    }
    if (txHash === undefined) return;
    if (next === 'fiat_sent')
      escrow.confirmationDeadline = at + state.confirmationTimeoutSecs * 1000;
    emit(state, next);
  }

  /** Only what the network would accept now is built, as on a real one. */
  async function build(call: Call, signer: AccountRef | null): Promise<UnsignedTx> {
    const prepared: Prepared = { call, signer };
    run(prepared);
    return { chain, payload: encode(prepared) };
  }
  const onEscrow =
    (action: 'release' | 'cancel' | 'dispute') =>
    ({ escrowId }: EscrowRef, signer: AccountRef) =>
      build({ action, escrowId }, signer);

  const settlement: SettlementPort = {
    chain,
    buildLock: (terms) => build({ action: 'lock', terms }, terms.depositor),
    buildMarkFiatSent: ({ escrowId }, signer, evidence) =>
      build({ action: 'mark_paid', escrowId, evidence }, signer),
    buildRelease: onEscrow('release'),
    buildCancel: onEscrow('cancel'),
    buildDispute: onEscrow('dispute'),
    buildExpire: ({ escrowId }) => build({ action: 'expire', escrowId }, null),
    buildResolve: ({ escrowId }, outcome) =>
      build({ action: 'resolve', escrowId, outcome }, arbiter),
    async submit({ signedPayload }) {
      const { sponsored } = decode<{ sponsored?: Prepared }>(signedPayload);
      if (!sponsored) throw new TypeError('The transaction is not sponsored');
      const txHash = `${crypto.randomUUID()}${crypto.randomUUID()}`.replaceAll('-', '');
      try {
        run(sponsored, txHash);
      } catch (error) {
        if (error instanceof ActionRefusedError) throw new TransactionFailedError(txHash, false);
        throw error;
      }
      return { chain, txHash };
    },
    canReceive: async (account, amount) => canReceive(account, amount),
    getEscrow: async ({ escrowId }) => structuredClone(escrows.get(escrowId)?.state ?? null),
    findEscrow: async (depositor, externalRef) =>
      structuredClone(find(depositor, externalRef)?.state ?? null),
    async poll(handler, { signal } = {}) {
      for (; cursor < events.length; cursor++) {
        if (signal?.aborted) return;
        await handler(structuredClone(events[cursor]!));
      }
    },
    watch(handler) {
      let stopped = false;
      const loop = async () => {
        // An event that fails stays pending for the next pass.
        await settlement.poll(handler).catch((error: unknown) => console.warn(error));
        if (!stopped) setTimeout(loop, 1_000);
      };
      void loop();
      return () => {
        stopped = true;
      };
    },
  };

  const feeSponsor: FeeSponsorPort = {
    chain,
    async sponsor({ signedPayload }, built) {
      const { signer } = decode<Prepared>(built.payload);
      const needsSignature = signer !== null && signer !== sponsorAccount;
      const expected = needsSignature
        ? encode({ payload: built.payload, signedBy: signer })
        : built.payload;
      if (signedPayload !== expected)
        throw new SponsorRejectedError(
          signedPayload === built.payload
            ? `it is not signed by ${signer}`
            : 'it differs from what was built',
        );
      return { chain, signedPayload: `{"sponsored":${built.payload}}` };
    },
  };

  const wallet = (account: AccountRef): WalletPort => ({
    chain,
    account: async () => account,
    signTransaction: async ({ payload }) => ({
      chain,
      signedPayload: encode({ payload, signedBy: account }),
    }),
    signMessage: async ({ message }) => ({ chain, account, signedMessage: message }),
  });

  return { settlement, feeSponsor, sponsorAccount, escrowContractId, wallet };
}
