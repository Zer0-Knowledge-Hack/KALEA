import { CHAIN_USDC_DECIMALS, type AccountRef, type BaseAmount } from '@kalea/shared';
import {
  ActionRefusedError,
  TransactionFailedError,
  TransactionUnknownError,
  type CursorStore,
  type EscrowRef,
  type EscrowState,
  type LockEscrowInput,
  type SettlementEvent,
  type SettlementPort,
  type SignedTx,
  type TxRef,
  type UnsignedTx,
  type Unsubscribe,
} from '@kalea/settlement';
import {
  KALEA_ESCROW_PROGRAM_ADDRESS,
  decodeConfig,
  decodeOrder,
  findConfigPda,
  findOrderPda,
  getCancelInstructionAsync,
  getDisputeInstruction,
  getExpireInstructionAsync,
  getLockInstructionAsync,
  getMarkPaidInstruction,
  getReleaseInstructionAsync,
  getResolveRefundInstructionAsync,
  getResolveReleaseInstructionAsync,
  Status,
  type Config,
  type Order,
} from '@kalea/escrow-solana-client';
import {
  address,
  appendTransactionMessageInstructions,
  assertAccountExists,
  compileTransaction,
  createNoopSigner,
  createTransactionMessage,
  fetchEncodedAccount,
  getAddressDecoder,
  getBase64EncodedWireTransaction,
  getSignatureFromTransaction,
  isSolanaError,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  type Address,
  type Base64EncodedWireTransaction,
  type GetAccountInfoApi,
  type GetLatestBlockhashApi,
  type GetSignatureStatusesApi,
  type GetSignaturesForAddressApi,
  type GetTransactionApi,
  type Instruction,
  type IsBlockhashValidApi,
  type Rpc,
  type SendTransactionApi,
  type Signature,
  type SimulateTransactionApi,
  SOLANA_ERROR__JSON_RPC__SERVER_ERROR_SEND_TRANSACTION_PREFLIGHT_FAILURE,
} from '@solana/kit';
import {
  SOLANA_CHAIN,
  STATUS_MAP,
  SYSTEM_PROGRAM_ADDRESS,
  TOKEN_PROGRAM_ADDRESS,
  bytesToHex,
  createAtaIdempotentInstruction,
  findAssociatedTokenAddress,
  hexToBytes32,
  toAccountRef,
  toAddress,
} from './accounts.ts';
import {
  assertSimulationRan,
  assertSponsorable,
  decodeTransaction,
  describeSimulationError,
} from './sponsor.ts';
import { pollEscrowEvents, watchEscrowEvents, type IncompleteTransactionError } from './watch.ts';

export type SolanaSettlementRpc = Rpc<
  GetAccountInfoApi &
    GetLatestBlockhashApi &
    SimulateTransactionApi &
    SendTransactionApi &
    IsBlockhashValidApi &
    GetSignatureStatusesApi &
    GetSignaturesForAddressApi &
    GetTransactionApi
>;

export interface SolanaSettlementOptions {
  rpc: SolanaSettlementRpc;
  /** Address of the fee sponsor's signer. It pays the fee of every transaction built here. */
  feePayer: Address;
  /** Where `poll` and `watch` persist the last processed signature. */
  cursor: CursorStore;
  programAddress?: Address;
  /** Delay between polls in `watch`. Default 10 s. */
  pollIntervalMs?: number;
  /** Called with errors `watch` recovers from by retrying on the next poll. Default: logs a warning. */
  onWatchError?: (error: unknown) => void;
  /**
   * Called when a transaction's events may be missing; reconcile open orders when it fires.
   * Defaults to `onWatchError`, so a missing event is never silent.
   */
  onIncompleteTransaction?: (error: IncompleteTransactionError) => void;
  /** How long `submit` waits for a result before it throws `TransactionUnknownError`. Default 30 s. */
  resultTimeoutMs?: number;
  /** Delay between the status checks of `submit`. Default 1 s. */
  retryDelayMs?: number;
}

/** Size of an SPL token account, and where its fields start. */
const TOKEN_ACCOUNT_SIZE = 165;
const OWNER_OFFSET = 32;
const AMOUNT_OFFSET = 64;
const STATE_OFFSET = 108;
const INITIALIZED = 1;

const U64_MAX = 2n ** 64n - 1n;
const DECIMALS = CHAIN_USDC_DECIMALS[SOLANA_CHAIN];

function toUnits(amount: BaseAmount, name: string): bigint {
  if (amount.decimals !== DECIMALS)
    throw new RangeError(`${name} must use ${DECIMALS} decimals on ${SOLANA_CHAIN}`);
  if (amount.units < 0n || amount.units > U64_MAX) throw new RangeError(`${name} is out of range`);
  return amount.units;
}

// The program's MIN_TIMEOUT_SECS and MAX_TIMEOUT_SECS.
const MIN_TIMEOUT_SECS = 60;
const MAX_TIMEOUT_SECS = 7 * 24 * 60 * 60;

function toSeconds(value: number, name: string): bigint {
  if (!Number.isSafeInteger(value) || value < MIN_TIMEOUT_SECS || value > MAX_TIMEOUT_SECS)
    throw new RangeError(
      `${name} must be between ${MIN_TIMEOUT_SECS} and ${MAX_TIMEOUT_SECS} seconds`,
    );
  return BigInt(value);
}

/** Early, readable errors for what the program would reject anyway. */
function ensureSigner(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

function ensureAllowed(condition: boolean, action: string, reason: string): void {
  if (!condition) throw new ActionRefusedError(action, reason);
}

/** The escrow of an order is its order account, derived from the depositor and the external reference. */
export async function findEscrowRef(
  depositor: AccountRef,
  externalRef: string,
  programAddress: Address = KALEA_ESCROW_PROGRAM_ADDRESS,
): Promise<EscrowRef> {
  const [order] = await findOrderPda(
    { depositor: toAddress(depositor), externalRef: hexToBytes32(externalRef, 'externalRef') },
    { programAddress },
  );
  return { chain: SOLANA_CHAIN, escrowId: order };
}

/**
 * `SettlementPort` over the Kalea escrow program. Transactions are built with the fee sponsor as fee
 * payer and returned unsigned; the wallet of the role in ADR 0001 decision 1a signs them, and the
 * fee sponsor adds its signature before `submit`.
 */
export function createSolanaSettlement(options: SolanaSettlementOptions): SettlementPort {
  const { rpc, feePayer } = options;
  const programAddress = options.programAddress ?? KALEA_ESCROW_PROGRAM_ADDRESS;
  const signer = (account: AccountRef) => createNoopSigner(toAddress(account));
  const report =
    options.onWatchError ?? ((error: unknown) => console.warn('Solana escrow watcher:', error));
  const reportIncomplete = options.onIncompleteTransaction ?? report;
  const attempts = new Map<Signature, number>();

  async function loadConfig(): Promise<Config> {
    const [configAddress] = await findConfigPda({ programAddress });
    const account = await fetchEncodedAccount(rpc, configAddress);
    assertAccountExists(account);
    if (account.programAddress !== programAddress)
      throw new Error('Escrow config is not owned by the escrow program');
    return decodeConfig(account).data;
  }

  async function loadOrder(ref: EscrowRef): Promise<{ address: Address; order: Order } | null> {
    if (ref.chain !== SOLANA_CHAIN) throw new TypeError(`Escrow is not on ${SOLANA_CHAIN}`);
    const orderAddress = address(ref.escrowId);
    const account = await fetchEncodedAccount(rpc, orderAddress);
    if (!account.exists) return null;
    if (account.programAddress !== programAddress)
      throw new Error('Escrow account is not owned by the escrow program');
    return { address: orderAddress, order: decodeOrder(account).data };
  }

  async function requireOrder(ref: EscrowRef) {
    const found = await loadOrder(ref);
    if (!found) throw new Error(`Escrow not found: ${ref.escrowId}`);
    return found;
  }

  async function build(action: string, instructions: Instruction[]): Promise<UnsignedTx> {
    const { value: blockhash } = await rpc.getLatestBlockhash({ commitment: 'confirmed' }).send();
    const message = pipe(
      createTransactionMessage({ version: 0 }),
      (m) => setTransactionMessageFeePayer(feePayer, m),
      (m) => setTransactionMessageLifetimeUsingBlockhash(blockhash, m),
      (m) => appendTransactionMessageInstructions(instructions, m),
    );
    const payload = getBase64EncodedWireTransaction(compileTransaction(message));
    const { value } = await rpc
      .simulateTransaction(payload, {
        encoding: 'base64',
        sigVerify: false,
        commitment: 'confirmed',
      })
      .send();
    assertSimulationRan(value.err);
    if (value.err !== null)
      throw new ActionRefusedError(action, describeSimulationError(value.err));
    return { chain: SOLANA_CHAIN, payload };
  }

  async function release(ref: EscrowRef, caller: Address, resolve: boolean) {
    const [config, { address: order, order: data }] = await Promise.all([
      loadConfig(),
      requireOrder(ref),
    ]);
    const recipientToken = await findAssociatedTokenAddress(data.recipient, config.mint);
    const input = {
      caller: createNoopSigner(caller),
      mint: config.mint,
      order,
      depositor: data.depositor,
      recipientToken,
      // Fixed at lock: the config can name other accounts by now.
      rewardVault: data.rewardVault,
      insuranceFund: data.insuranceFund,
    };
    return build(resolve ? 'resolve' : 'release', [
      createAtaIdempotentInstruction({
        payer: feePayer,
        ata: recipientToken,
        owner: data.recipient,
        mint: config.mint,
      }),
      resolve
        ? await getResolveReleaseInstructionAsync(input, { programAddress })
        : await getReleaseInstructionAsync(input, { programAddress }),
    ]);
  }

  async function refund(
    ref: EscrowRef,
    caller: Address,
    kind: 'cancel' | 'expire' | 'resolve_refund',
  ) {
    const [config, { address: order, order: data }] = await Promise.all([
      loadConfig(),
      requireOrder(ref),
    ]);
    const depositorToken = await findAssociatedTokenAddress(data.depositor, config.mint);
    const input = {
      caller: createNoopSigner(caller),
      mint: config.mint,
      order,
      depositor: data.depositor,
      depositorToken,
    };
    const builders = {
      cancel: getCancelInstructionAsync,
      expire: getExpireInstructionAsync,
      resolve_refund: getResolveRefundInstructionAsync,
    };
    return build(kind === 'resolve_refund' ? 'resolve' : kind, [
      createAtaIdempotentInstruction({
        payer: feePayer,
        ata: depositorToken,
        owner: data.depositor,
        mint: config.mint,
      }),
      await builders[kind](input, { programAddress }),
    ]);
  }

  return {
    chain: SOLANA_CHAIN,

    async buildLock(input: LockEscrowInput) {
      const depositor = toAddress(input.depositor);
      const recipient = toAddress(input.recipient);
      const merchant = toAddress(input.merchant);
      if (merchant !== depositor && merchant !== recipient)
        throw new TypeError('The merchant must be the depositor or the recipient');
      const config = await loadConfig();
      ensureAllowed(!config.paused, 'lock', 'The escrow is paused');
      const instruction = await getLockInstructionAsync(
        {
          depositor: createNoopSigner(depositor),
          mint: config.mint,
          depositorToken: await findAssociatedTokenAddress(depositor, config.mint),
          recipient,
          merchant,
          recipientAmount: toUnits(input.recipientAmount, 'recipientAmount'),
          reward: toUnits(input.reward, 'reward'),
          insurance: toUnits(input.insurance, 'insurance'),
          paymentTimeout: toSeconds(input.paymentTimeoutSecs, 'paymentTimeoutSecs'),
          confirmationTimeout: toSeconds(input.confirmationTimeoutSecs, 'confirmationTimeoutSecs'),
          externalRef: hexToBytes32(input.externalRef, 'externalRef'),
        },
        { programAddress },
      );
      return build('lock', [instruction]);
    },

    async buildMarkFiatSent(ref, account, evidence) {
      const { address: order, order: data } = await requireOrder(ref);
      ensureSigner(
        toAddress(account) === data.recipient,
        'Only the recipient marks the fiat as sent',
      );
      ensureAllowed(data.status === Status.EscrowLocked, 'mark_paid', 'The escrow is not locked');
      return build('mark_paid', [
        getMarkPaidInstruction(
          { recipient: signer(account), order, evidence: hexToBytes32(evidence, 'evidence') },
          { programAddress },
        ),
      ]);
    },

    async buildRelease(ref, account) {
      const caller = toAddress(account);
      const { order: data } = await requireOrder(ref);
      ensureSigner(caller === data.depositor, 'Only the depositor releases');
      ensureAllowed(
        data.status === Status.FiatSent || data.status === Status.Disputed,
        'release',
        'The fiat is not marked as sent',
      );
      return release(ref, caller, false);
    },

    async buildCancel(ref, account) {
      const caller = toAddress(account);
      const { order: data } = await requireOrder(ref);
      ensureSigner(caller === data.recipient, 'Only the recipient cancels');
      ensureAllowed(data.status === Status.EscrowLocked, 'cancel', 'The escrow is not locked');
      return refund(ref, caller, 'cancel');
    },

    // Permissionless after the payment timeout: the fee payer signs as caller.
    buildExpire: (ref) => refund(ref, feePayer, 'expire'),

    // Kalea disputes after the confirmation timeout by passing the fee payer's account (decision 1a).
    async buildDispute(ref, account) {
      const { address: order, order: data } = await requireOrder(ref);
      ensureAllowed(
        data.status === Status.FiatSent,
        'dispute',
        'Only an escrow with fiat sent can be disputed',
      );
      return build('dispute', [
        getDisputeInstruction({ caller: signer(account), order }, { programAddress }),
      ]);
    },

    async buildResolve(ref, outcome) {
      const { arbiter } = await loadConfig();
      return outcome === 'release'
        ? release(ref, arbiter, true)
        : refund(ref, arbiter, 'resolve_refund');
    },

    submit: (signed) => submit(signed),

    async canReceive(account, amount) {
      const owner = toAddress(account);
      const units = toUnits(amount, 'amount');
      const { mint } = await loadConfig();
      const ata = await findAssociatedTokenAddress(owner, mint);
      const found = await fetchEncodedAccount(rpc, ata);
      // The settlement creates a missing token account before it pays into it.
      if (!found.exists) return true;
      const { data, programAddress: tokenProgram } = found;
      // Anyone can send SOL to the address, which is then an empty system account: creating it still works.
      if (tokenProgram === SYSTEM_PROGRAM_ADDRESS && data.length === 0) return true;
      if (tokenProgram !== TOKEN_PROGRAM_ADDRESS || data.length !== TOKEN_ACCOUNT_SIZE)
        return false;
      const view = new DataView(data.buffer, data.byteOffset, data.length);
      // The owner of a token account can be changed, and the program pays only its original one.
      const holder = data.subarray(OWNER_OFFSET, AMOUNT_OFFSET);
      return (
        data[STATE_OFFSET] === INITIALIZED &&
        getAddressDecoder().decode(holder) === owner &&
        view.getBigUint64(AMOUNT_OFFSET, true) + units <= U64_MAX
      );
    },

    getEscrow: (ref) => getEscrow(ref),

    async findEscrow(depositor, externalRef) {
      return getEscrow(await findEscrowRef(depositor, externalRef, programAddress));
    },

    poll: (handler, { signal, onMissedEvents } = {}) =>
      pollEscrowEvents({
        ...watchOptions(handler),
        attempts,
        isStopped: () => signal?.aborted ?? false,
        onIncomplete: async (error) => {
          // A callback that throws must not hold back the position.
          try {
            reportIncomplete(error);
          } catch (failure) {
            console.error('Solana escrow poll: the report threw', failure, 'for', error);
          }
          await onMissedEvents?.();
        },
      }),

    watch: (handler): Unsubscribe =>
      watchEscrowEvents({
        ...watchOptions(handler),
        pollIntervalMs: options.pollIntervalMs ?? 10_000,
        onError: report,
        onIncomplete: reportIncomplete,
      }),
  };

  function watchOptions(handler: (event: SettlementEvent) => Promise<void>) {
    return {
      rpc,
      programAddress,
      cursor: options.cursor,
      externalRefOf: async (order: Address) => {
        const found = await loadOrder({ chain: SOLANA_CHAIN, escrowId: order });
        if (!found) throw new Error(`Escrow not found: ${order}`);
        return bytesToHex(found.order.externalRef);
      },
      handler,
    };
  }

  async function getEscrow(ref: EscrowRef): Promise<EscrowState | null> {
    const found = await loadOrder(ref);
    if (!found) return null;
    const { order } = found;
    const amount = (units: bigint) => ({ units, decimals: DECIMALS });
    return {
      ref: { chain: SOLANA_CHAIN, escrowId: found.address },
      externalRef: bytesToHex(order.externalRef),
      status: STATUS_MAP[order.status],
      depositor: toAccountRef(order.depositor),
      recipient: toAccountRef(order.recipient),
      merchant: toAccountRef(order.merchant),
      recipientAmount: amount(order.recipientAmount),
      reward: amount(order.reward),
      insurance: amount(order.insurance),
      paymentDeadline: new Date(Number(order.paymentDeadline) * 1000).toISOString(),
      confirmationTimeoutSecs: Number(order.confirmationTimeout),
    };
  }

  /** Only escrow settlement transactions that the sponsor signed are sent, so this is not an open relay. */
  async function submit(signed: SignedTx): Promise<TxRef> {
    if (signed.chain !== SOLANA_CHAIN)
      throw new TypeError(`Transaction is not for ${SOLANA_CHAIN}`);
    const tx = decodeTransaction(signed.signedPayload);
    const { blockhash } = assertSponsorable(tx, feePayer, programAddress);
    const hash = getSignatureFromTransaction(tx);

    const statusOf = async () =>
      (await rpc.getSignatureStatuses([hash], { searchTransactionHistory: true }).send()).value[0];
    const isValid = async () =>
      (await rpc.isBlockhashValid(blockhash, { commitment: 'confirmed' }).send()).value;

    let lastError: unknown;
    try {
      await rpc
        .sendTransaction(signed.signedPayload as Base64EncodedWireTransaction, {
          encoding: 'base64',
          preflightCommitment: 'confirmed',
        })
        .send();
    } catch (error) {
      lastError = error;
      if (
        isSolanaError(
          error,
          SOLANA_ERROR__JSON_RPC__SERVER_ERROR_SEND_TRANSACTION_PREFLIGHT_FAILURE,
        )
      ) {
        // A preflight also fails for a transaction that already ran.
        const known = await statusOf().catch(() => undefined);
        if (known === null)
          throw new TransactionFailedError(hash, await isValid().catch(() => false));
      }
    }

    const deadline = Date.now() + (options.resultTimeoutMs ?? 30_000);
    do {
      try {
        let status = await statusOf();
        // Read again after the blockhash expired: it may have landed in between.
        if (!status && !(await isValid())) {
          status = await statusOf();
          if (!status) throw new TransactionFailedError(hash, false);
        }
        // A block seen only at `processed` can still be dropped, with its success or its failure.
        if (status && status.confirmationStatus !== 'processed') {
          // The same message gives the same signature, so one that failed on-chain cannot run again.
          if (status.err) throw new TransactionFailedError(hash, false);
          return { chain: SOLANA_CHAIN, txHash: hash };
        }
      } catch (error) {
        if (error instanceof TransactionFailedError) throw error;
        lastError = error;
      }
      await new Promise((resolve) => setTimeout(resolve, options.retryDelayMs ?? 1_000));
    } while (Date.now() < deadline);
    throw new TransactionUnknownError(hash, lastError);
  }
}
