import { CHAIN_USDC_DECIMALS, type AccountRef, type BaseAmount } from '@kalea/shared';
import type {
  EscrowRef,
  EscrowState,
  LockEscrowInput,
  SettlementEvent,
  SettlementPort,
  SignedTx,
  TxRef,
  UnsignedTx,
  Unsubscribe,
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
  getBase64EncodedWireTransaction,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  type Address,
  type Base64EncodedWireTransaction,
  type GetAccountInfoApi,
  type GetLatestBlockhashApi,
  type GetSignaturesForAddressApi,
  type GetTransactionApi,
  type Instruction,
  type Rpc,
  type SendTransactionApi,
  type Signature,
} from '@solana/kit';
import {
  SOLANA_CHAIN,
  STATUS_MAP,
  bytesToHex,
  createAtaIdempotentInstruction,
  findAssociatedTokenAddress,
  hexToBytes32,
  toAddress,
} from './accounts.ts';
import { watchEscrowEvents, type CursorStore, type IncompleteTransactionError } from './watch.ts';

export type SolanaSettlementRpc = Rpc<
  GetAccountInfoApi &
    GetLatestBlockhashApi &
    SendTransactionApi &
    GetSignaturesForAddressApi &
    GetTransactionApi
>;

export interface SolanaSettlementOptions {
  rpc: SolanaSettlementRpc;
  /** Address of the fee sponsor's signer. It pays the fee of every transaction built here. */
  feePayer: Address;
  /** Where `watch` persists the last processed signature. */
  cursor: CursorStore;
  programAddress?: Address;
  /** Delay between polls in `watch`. Default 10 s. */
  pollIntervalMs?: number;
  /** Called with errors `watch` recovers from by retrying on the next poll. */
  onWatchError?: (error: unknown) => void;
  /**
   * Called when a transaction's events may be missing; reconcile open orders when it fires.
   * Defaults to `onWatchError`, so a missing event is never silent.
   */
  onIncompleteTransaction?: (error: IncompleteTransactionError) => void;
}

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
function ensure(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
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

  async function build(instructions: Instruction[]): Promise<UnsignedTx> {
    const { value: blockhash } = await rpc.getLatestBlockhash({ commitment: 'confirmed' }).send();
    const message = pipe(
      createTransactionMessage({ version: 0 }),
      (m) => setTransactionMessageFeePayer(feePayer, m),
      (m) => setTransactionMessageLifetimeUsingBlockhash(blockhash, m),
      (m) => appendTransactionMessageInstructions(instructions, m),
    );
    return {
      chain: SOLANA_CHAIN,
      payload: getBase64EncodedWireTransaction(compileTransaction(message)),
    };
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
      rewardVault: config.rewardVault,
      insuranceFund: config.insuranceFund,
    };
    return build([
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
    return build([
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
      if (config.paused) throw new Error('The escrow is paused');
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
      return build([instruction]);
    },

    async buildMarkFiatSent(ref, account, evidence) {
      const { address: order, order: data } = await requireOrder(ref);
      ensure(toAddress(account) === data.recipient, 'Only the recipient marks the fiat as sent');
      ensure(data.status === Status.EscrowLocked, 'The escrow is not locked');
      return build([
        getMarkPaidInstruction(
          { recipient: signer(account), order, evidence: hexToBytes32(evidence, 'evidence') },
          { programAddress },
        ),
      ]);
    },

    buildRelease: (ref, account) => release(ref, toAddress(account), false),

    async buildCancel(ref, account) {
      const caller = toAddress(account);
      const [config, { order: data }] = await Promise.all([loadConfig(), requireOrder(ref)]);
      ensure(
        caller === data.recipient || caller === config.operator,
        'Only the recipient or the operator cancels',
      );
      ensure(data.status === Status.EscrowLocked, 'The escrow is not locked');
      return refund(ref, caller, 'cancel');
    },

    // Permissionless after the payment timeout: the fee payer signs as caller.
    buildExpire: (ref) => refund(ref, feePayer, 'expire'),

    // Kalea disputes after the confirmation timeout by passing the fee payer's account (decision 1a).
    async buildDispute(ref, account) {
      const { address: order, order: data } = await requireOrder(ref);
      ensure(data.status === Status.FiatSent, 'Only an escrow with fiat sent can be disputed');
      return build([getDisputeInstruction({ caller: signer(account), order }, { programAddress })]);
    },

    async buildResolve(ref, outcome) {
      const { arbiter } = await loadConfig();
      return outcome === 'release'
        ? release(ref, arbiter, true)
        : refund(ref, arbiter, 'resolve_refund');
    },

    async submit(signed: SignedTx): Promise<TxRef> {
      if (signed.chain !== SOLANA_CHAIN)
        throw new TypeError(`Transaction is not for ${SOLANA_CHAIN}`);
      const signature: Signature = await rpc
        .sendTransaction(signed.signedPayload as Base64EncodedWireTransaction, {
          encoding: 'base64',
          preflightCommitment: 'confirmed',
        })
        .send();
      return { chain: SOLANA_CHAIN, txHash: signature };
    },

    async getEscrow(ref: EscrowRef): Promise<EscrowState | null> {
      const found = await loadOrder(ref);
      if (!found) return null;
      return {
        ref: { chain: SOLANA_CHAIN, escrowId: found.address },
        externalRef: bytesToHex(found.order.externalRef),
        status: STATUS_MAP[found.order.status],
      };
    },

    watch(handler: (event: SettlementEvent) => Promise<void>): Unsubscribe {
      return watchEscrowEvents({
        rpc,
        programAddress,
        cursor: options.cursor,
        pollIntervalMs: options.pollIntervalMs ?? 10_000,
        onError: options.onWatchError ?? (() => {}),
        onIncomplete: options.onIncompleteTransaction ?? options.onWatchError ?? (() => {}),
        externalRefOf: async (order) => {
          const found = await loadOrder({ chain: SOLANA_CHAIN, escrowId: order });
          if (!found) throw new Error(`Escrow not found: ${order}`);
          return bytesToHex(found.order.externalRef);
        },
        handler,
      });
    },
  };
}
