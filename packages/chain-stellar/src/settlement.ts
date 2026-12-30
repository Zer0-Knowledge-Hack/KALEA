import {
  Account,
  Asset,
  BASE_FEE,
  Contract,
  Keypair,
  StrKey,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';
import type {
  CursorStore,
  DeferredPayment,
  EscrowRef,
  EscrowState,
  PayoutKind,
  SettlementEvent,
  SettlementPort,
} from '@kalea/settlement';
import {
  CHAIN_USDC_DECIMALS,
  formatAccountRef,
  parseAccountRef,
  type AccountRef,
} from '@kalea/shared';
import { STELLAR_NETWORK_PASSPHRASE, type StellarChainId } from './auth';
import { pollEscrowEvents, watchEscrowEvents } from './watch';

/** The part of `SettlementPort` that reads the chain, for services that never build a transaction. */
export type SettlementReader = Pick<
  SettlementPort,
  'chain' | 'canReceive' | 'getEscrow' | 'getDeferredPayments' | 'findEscrow' | 'poll' | 'watch'
>;

export interface StellarSettlementReaderConfig {
  chain: StellarChainId;
  rpcUrl: string;
  /** The deployed `kalea-escrow` contract (`C...`). */
  escrowContractId: string;
  /** Where `watch` persists the position of the last event the handler accepted. */
  cursor: CursorStore;
  /** Delay between polls in `watch`. Default 5 s, about one ledger. */
  pollIntervalMs?: number;
  /** Per RPC request. Default 10 s. */
  timeoutMs?: number;
  /**
   * Receives every error `watch` recovers from by polling again, and the loss of events in `poll`. On an
   * `EventHistoryGapError` from `watch` the caller has to reconcile its open orders through `getEscrow` and
   * `findEscrow`, because events are missing. Default: logs a warning.
   */
  onError?: (error: unknown) => void;
}

type EscrowStatus = EscrowState['status'];

const STATUS: Readonly<Record<string, EscrowStatus>> = {
  EscrowLocked: 'escrow_locked',
  FiatSent: 'fiat_sent',
  Disputed: 'disputed',
  Released: 'released',
  Cancelled: 'cancelled',
  Expired: 'expired',
};

const PAYOUT_KIND: Readonly<Record<string, PayoutKind>> = {
  Reward: 'reward',
  Insurance: 'insurance',
};

/** The contract's unit enum: `['EscrowLocked']` once decoded. */
function unitEnumOf(value: unknown): string {
  return Array.isArray(value) ? String(value[0]) : String(value);
}

function statusOf(value: unknown): EscrowStatus {
  const name = unitEnumOf(value);
  if (!Object.hasOwn(STATUS, name)) throw new Error(`Unknown escrow status: ${name}`);
  return STATUS[name]!;
}

function payoutKindOf(value: unknown): PayoutKind {
  const name = unitEnumOf(value);
  if (!Object.hasOwn(PAYOUT_KIND, name)) throw new Error(`Unknown payout kind: ${name}`);
  return PAYOUT_KIND[name]!;
}

type DecodedEscrowEvent =
  | { id: bigint; status: EscrowStatus }
  | {
      id: bigint;
      payout: { outcome: 'deferred' | 'paid'; kind: PayoutKind; recipient: string; amount: bigint };
    };

/**
 * The escrow and status or payout event names, or null for events that change no order. `resolved` is one of
 * those: the contract also emits the `released` or `refunded` event of that resolution.
 */
function eventOf(event: rpc.Api.EventResponse): DecodedEscrowEvent | null {
  const [name, id] = event.topic.map((topic) => scValToNative(topic));
  switch (name) {
    case 'locked':
      return { id, status: 'escrow_locked' };
    case 'fiat_sent':
    case 'disputed':
    case 'released':
      return { id, status: name };
    case 'refunded':
      return { id, status: statusOf(scValToNative(event.value).status) };
    case 'payout_deferred':
    case 'payout_retried': {
      const value = scValToNative(event.value);
      return {
        id,
        payout: {
          outcome: name === 'payout_deferred' ? 'deferred' : 'paid',
          kind: payoutKindOf(value.kind),
          recipient: value.recipient,
          amount: value.amount,
        },
      };
    }
    default:
      return null;
  }
}

/** Circle's USDC. */
const USDC: Readonly<Record<StellarChainId, Asset>> = {
  'stellar:testnet': new Asset('USDC', 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5'),
  'stellar:pubnet': new Asset('USDC', 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN'),
};
/** The contract that moves that USDC (its Stellar Asset Contract). */
export const usdcContract = (chain: StellarChainId) =>
  USDC[chain].contractId(STELLAR_NETWORK_PASSPHRASE[chain]);
/** Trustline flag: the issuer allows the account to hold and receive the asset. */
const AUTHORIZED = 1;

const MAX_U64 = 2n ** 64n - 1n;
/** Bounds the memory of a process that keeps running. */
const MAX_REFERENCES = 10_000;
/** `OrderNotFound` in the escrow contract. */
const ORDER_NOT_FOUND = /^HostError: Error\(Contract, #5\)/;
/** An escrow deployed before deferred payouts has no `get_deferred_payment`, so nothing is owed yet. */
const MISSING_VALUE = /Error\(WasmVm, MissingValue\)/;

export const createServer = (config: { rpcUrl: string; timeoutMs?: number }) =>
  new rpc.Server(config.rpcUrl, {
    allowHttp: config.rpcUrl.startsWith('http://'),
    timeout: config.timeoutMs ?? 10_000,
  });

/** The `G...` address of an account of `chain`. */
export function addressOf(chain: StellarChainId, account: AccountRef): string {
  const { chain: accountChain, address } = parseAccountRef(account);
  if (accountChain !== chain || !StrKey.isValidEd25519PublicKey(address))
    throw new TypeError(`Not an account on ${chain}: ${account}`);
  return address;
}

/** The bytes of an order reference or an evidence hash. */
export function hash32(hex: string): Buffer {
  if (!/^[0-9a-f]{64}$/.test(hex)) throw new TypeError(`Not a 32-byte reference: ${hex}`);
  return Buffer.from(hex, 'hex');
}

/**
 * Reads the escrow contract of one Stellar network. An `escrowId` is `<contract>:<id>`, because the contract
 * numbers its orders from 0 and a new deployment would reuse the numbers.
 */
export const createStellarSettlementReader = (
  config: StellarSettlementReaderConfig,
): SettlementReader => openEscrow(config).reader;

/** The reader with the pieces that the transaction side shares. */
export function openEscrow(config: StellarSettlementReaderConfig) {
  const { chain, escrowContractId } = config;
  if (!StrKey.isValidContract(escrowContractId))
    throw new TypeError(`Invalid escrow contract: ${escrowContractId}`);
  const server = createServer(config);
  const contract = new Contract(escrowContractId);
  const decimals = CHAIN_USDC_DECIMALS[chain];
  const onError =
    config.onError ?? ((error: unknown) => console.warn('Stellar escrow watcher:', error));
  const refOf = (id: bigint): EscrowRef => ({ chain, escrowId: `${escrowContractId}:${id}` });

  function idOf(ref: EscrowRef): bigint {
    const [contractId, id = '', ...rest] = ref.escrowId.split(':');
    const valid = ref.chain === chain && contractId === escrowContractId && rest.length === 0;
    if (!valid || !/^\d{1,20}$/.test(id) || BigInt(id) > MAX_U64)
      throw new TypeError(`Not an escrow of ${escrowContractId} on ${chain}: ${ref.escrowId}`);
    return BigInt(id);
  }

  /** The decoded answer of a read-only contract call, or null when the contract has no such order. */
  async function query(method: string, ...args: xdr.ScVal[]): Promise<any> {
    // A simulated call signs and sends nothing, so any account can be its source.
    const source = new Account(Keypair.random().publicKey(), '0');
    const tx = new TransactionBuilder(source, {
      fee: BASE_FEE,
      networkPassphrase: STELLAR_NETWORK_PASSPHRASE[chain],
    })
      .addOperation(contract.call(method, ...args))
      .setTimeout(30)
      .build();
    const result = await server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(result)) {
      if (ORDER_NOT_FOUND.test(result.error)) return null;
      throw new Error(`Escrow ${method} failed: ${result.error}`);
    }
    if (!result.result) throw new Error(`Escrow ${method} failed: empty result`);
    return scValToNative(result.result.retval);
  }

  async function read(id: bigint): Promise<EscrowState | null> {
    const order = await query('get_order', nativeToScVal(id, { type: 'u64' }));
    if (order === null) return null;
    const amount = (units: bigint) => ({ units, decimals });
    return {
      ref: refOf(id),
      externalRef: Buffer.from(order.external_ref).toString('hex'),
      status: statusOf(order.status),
      depositor: formatAccountRef(chain, order.depositor),
      recipient: formatAccountRef(chain, order.recipient),
      merchant: formatAccountRef(chain, order.merchant),
      recipientAmount: amount(order.recipient_amount),
      reward: amount(order.reward),
      insurance: amount(order.insurance),
      paymentDeadline: new Date(Number(order.payment_deadline) * 1000).toISOString(),
      confirmationTimeoutSecs: Number(order.confirmation_timeout),
    };
  }

  /** The reference of each escrow, which never changes. A Worker run has few requests, so none is read twice. */
  const references = new Map<bigint, string>();

  async function referenceOf(id: bigint, event: rpc.Api.EventResponse): Promise<string> {
    // Only `locked` carries it.
    const { external_ref: carried } = scValToNative(event.value);
    const known = carried ? Buffer.from(carried).toString('hex') : references.get(id);
    const reference = known ?? (await read(id))?.externalRef;
    if (reference === undefined) throw new Error(`Escrow ${id} is not available yet`);
    if (references.size >= MAX_REFERENCES) references.clear();
    references.set(id, reference);
    return reference;
  }

  async function decode(event: rpc.Api.EventResponse): Promise<SettlementEvent | null> {
    const decoded = eventOf(event);
    if (!decoded) return null;
    const externalRef = await referenceOf(decoded.id, event);
    const base = {
      txHash: event.txHash,
      // Event ids are `<position of the operation>-<index>`, and a contract transaction has one operation.
      eventIndex: Number(event.id.split('-')[1]),
      escrow: refOf(decoded.id),
      externalRef,
      status: 'released' as const,
      at: new Date(event.ledgerClosedAt).toISOString(),
    };
    if (!('payout' in decoded)) return { ...base, status: decoded.status };
    return {
      ...base,
      payout: {
        outcome: decoded.payout.outcome,
        kind: decoded.payout.kind,
        recipient: formatAccountRef(chain, decoded.payout.recipient),
        amount: { units: decoded.payout.amount, decimals },
      },
    };
  }

  const reader: SettlementReader = {
    chain,
    async canReceive(account, amount) {
      const address = addressOf(chain, account);
      if (amount.decimals !== decimals)
        throw new TypeError(`USDC has ${decimals} decimals on ${chain}, not ${amount.decimals}`);
      // Not `server.getTrustline`: it reports an RPC failure as a missing trustline.
      const { entries } = await server.getLedgerEntries(
        xdr.LedgerKey.trustline(
          new xdr.LedgerKeyTrustLine({
            accountId: Keypair.fromPublicKey(address).xdrAccountId(),
            asset: USDC[chain].toTrustLineXdrObject(),
          }),
        ),
      );
      const entry = entries[0]?.val;
      if (entry?.type !== 'trustline') return false;
      const { flags, limit, balance, ext } = entry.value;
      const buying = ext.type === 'v1' ? ext.value.liabilities.buying : 0n;
      return (flags & AUTHORIZED) !== 0 && limit - balance - buying >= amount.units;
    },
    getEscrow: async (ref) => read(idOf(ref)),
    async getDeferredPayments(ref): Promise<DeferredPayment[]> {
      const id = idOf(ref);
      const found: DeferredPayment[] = [];
      for (const [variant, kind] of [
        ['Reward', 'reward'],
        ['Insurance', 'insurance'],
      ] as const) {
        let value: any;
        try {
          value = await query(
            'get_deferred_payment',
            nativeToScVal(id, { type: 'u64' }),
            xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(variant)]),
          );
        } catch (error) {
          if (error instanceof Error && MISSING_VALUE.test(error.message)) continue;
          throw error;
        }
        if (value === null || value === undefined) continue;
        found.push({
          kind,
          recipient: formatAccountRef(chain, value.recipient),
          amount: { units: value.amount, decimals },
        });
      }
      return found;
    },
    async findEscrow(depositor, externalRef) {
      const address = addressOf(chain, depositor);
      const reference = hash32(externalRef);
      const id = await query(
        'order_by_ref',
        nativeToScVal(address, { type: 'address' }),
        nativeToScVal(reference),
      );
      return id === null ? null : read(id);
    },
    poll: (handler, { signal, onMissedEvents } = {}) =>
      pollEscrowEvents({
        server,
        contractId: escrowContractId,
        cursor: config.cursor,
        decode,
        handler,
        signal,
        onGap: async (gap) => {
          // A callback that throws must not hold back the position.
          try {
            onError(gap);
          } catch (failure) {
            console.error('Escrow poll: onError threw', failure, 'while reporting', gap);
          }
          await onMissedEvents?.();
        },
      }),
    watch: (handler) =>
      watchEscrowEvents({
        server,
        contractId: escrowContractId,
        cursor: config.cursor,
        decode,
        handler,
        pollIntervalMs: config.pollIntervalMs ?? 5_000,
        onError,
      }),
  };
  return { reader, server, query, idOf };
}
