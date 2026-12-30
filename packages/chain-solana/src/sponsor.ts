import {
  SponsorRejectedError,
  type FeeSponsorPort,
  type SignedTx,
  type UnsignedTx,
} from '@kalea/settlement';
import {
  KALEA_ESCROW_PROGRAM_ADDRESS,
  KaleaEscrowInstruction,
  parseKaleaEscrowInstruction,
  type ParsedKaleaEscrowInstruction,
} from '@kalea/escrow-solana-client';
import {
  assertIsTransactionWithinSizeLimit,
  decompileTransactionMessage,
  getBase64Decoder,
  getBase64EncodedWireTransaction,
  getBase64Encoder,
  getCompiledTransactionMessageDecoder,
  getSignatureFromTransaction,
  getTransactionDecoder,
  type Address,
  type Base64EncodedWireTransaction,
  type Blockhash,
  type GetSignatureStatusesApi,
  type Instruction,
  type IsBlockhashValidApi,
  type InstructionWithData,
  type ReadonlyUint8Array,
  type Rpc,
  type Signature,
  type SimulateTransactionApi,
  type Transaction,
  type TransactionPartialSigner,
} from '@solana/kit';
import {
  ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
  CREATE_ATA_IDEMPOTENT,
  SOLANA_CHAIN,
  TOKEN_PROGRAM_ADDRESS,
} from './accounts.ts';

export interface SolanaFeeSponsorOptions {
  /** Kalea's fee payer. Inject a KMS or other managed signer; this package never loads key files. */
  signer: TransactionPartialSigner;
  /** Used to simulate each transaction before signing, so the sponsor never pays for one that fails. */
  rpc: Rpc<SimulateTransactionApi & GetSignatureStatusesApi & IsBlockhashValidApi>;
  programAddress?: Address;
}

/** Base64 length of the largest transaction the network accepts (1232 bytes). */
const MAX_PAYLOAD_LENGTH = 1644;
/** Bounds the memory of a process that keeps running. */
const MAX_LIVE = 10_000;

const reject = (reason: string): never => {
  throw new SponsorRejectedError(reason);
};

type Parsed = ParsedKaleaEscrowInstruction<string>;

/** The simulation error as text, for messages: RPC errors carry bigints, which JSON cannot write. */
export const describeSimulationError = (err: unknown): string =>
  JSON.stringify(err, (_, value) => (typeof value === 'bigint' ? Number(value) : value));

/**
 * Throws a plain error when the simulation could not run, so that it is never read as a refusal. A node that is
 * behind does not know a recent blockhash.
 */
export function assertSimulationRan(err: unknown): void {
  if (err === 'BlockhashNotFound')
    throw new Error(`The simulation could not run: ${describeSimulationError(err)}`);
}

/** Settlement instructions, and the account of each that a token account creation may target. */
const SETTLEMENT_TOKEN_ACCOUNT: Partial<Record<KaleaEscrowInstruction, string>> = {
  [KaleaEscrowInstruction.Release]: 'recipientToken',
  [KaleaEscrowInstruction.ResolveRelease]: 'recipientToken',
  [KaleaEscrowInstruction.Cancel]: 'depositorToken',
  [KaleaEscrowInstruction.Expire]: 'depositorToken',
  [KaleaEscrowInstruction.ResolveRefund]: 'depositorToken',
};
const WITHOUT_TOKEN_ACCOUNT = new Set<KaleaEscrowInstruction>([
  KaleaEscrowInstruction.Lock,
  KaleaEscrowInstruction.MarkPaid,
  KaleaEscrowInstruction.Dispute,
]);
/** Instructions where anyone may be the caller once a timeout has passed, so the sponsor may be too. */
const SPONSOR_MAY_CALL = new Set<KaleaEscrowInstruction>([
  KaleaEscrowInstruction.Expire,
  KaleaEscrowInstruction.Dispute,
]);

export function decodeTransaction(payload: string): Transaction {
  // Checked before decoding, so an oversized payload costs nothing.
  if (payload.length > MAX_PAYLOAD_LENGTH) reject('the payload is too large');
  try {
    return getTransactionDecoder().decode(getBase64Encoder().encode(payload));
  } catch {
    return reject('the payload is not a Solana transaction');
  }
}

/**
 * Checks that signing as fee payer only pays network fees and, at most, the rent of one token
 * account the settlement pays into. Without this, anyone who can reach the sponsor could make it
 * fund a lock, transfer its SOL, or create accounts at its expense.
 */
export function assertSponsorable(
  tx: Transaction,
  feePayer: Address,
  programAddress: Address = KALEA_ESCROW_PROGRAM_ADDRESS,
): { kind: KaleaEscrowInstruction; order: Address; blockhash: Blockhash } {
  const compiled = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
  if (compiled.version !== 0) reject('only version 0 messages are sponsored');
  if ('addressTableLookups' in compiled && (compiled.addressTableLookups?.length ?? 0) > 0)
    reject('address lookup tables are not supported');
  const message = decompileTransactionMessage(
    compiled as Parameters<typeof decompileTransactionMessage>[0],
  );
  if (message.feePayer.address !== feePayer) reject('the fee payer is not the sponsor');

  const instructions = message.instructions as readonly (Instruction &
    InstructionWithData<ReadonlyUint8Array>)[];
  const escrow = instructions.at(-1);
  if (!escrow || escrow.programAddress !== programAddress)
    reject('the last instruction must call the escrow program');
  let parsed: Parsed;
  try {
    parsed = parseKaleaEscrowInstruction(escrow!) as Parsed;
  } catch {
    return reject('unknown escrow instruction');
  }
  const kind = parsed.instructionType;
  const tokenAccount = SETTLEMENT_TOKEN_ACCOUNT[kind];
  if (!tokenAccount && !WITHOUT_TOKEN_ACCOUNT.has(kind))
    reject('administrative instructions are not sponsored');

  const escrowAccounts = escrow!.accounts ?? [];
  // Anchor ignores extra accounts, so they could only add signers (and fees) the sponsor pays for.
  if (escrowAccounts.length !== Object.keys(parsed.accounts).length)
    reject('the escrow instruction has extra accounts');
  escrowAccounts.forEach((account, index) => {
    // Index 0 is the caller in every sponsored instruction except `lock` (depositor, which pays
    // the order and vault rent) and `mark_paid` (recipient).
    const allowed = index === 0 && SPONSOR_MAY_CALL.has(kind);
    if (account.address === feePayer && !allowed)
      reject('the sponsor is an account of the escrow instruction');
  });

  const others = instructions.slice(0, -1);
  if (others.length > 1) reject('too many instructions');
  for (const ix of others) {
    if (!tokenAccount) reject('only settlement instructions may create a token account');
    const accounts = ix.accounts ?? [];
    const isCreateAta =
      ix.programAddress === ASSOCIATED_TOKEN_PROGRAM_ADDRESS &&
      ix.data?.length === 1 &&
      ix.data[0] === CREATE_ATA_IDEMPOTENT &&
      accounts.length === 6 &&
      accounts[0]!.address === feePayer &&
      accounts[5]!.address === TOKEN_PROGRAM_ADDRESS;
    if (!isCreateAta) reject('unexpected instruction');
    const target = (parsed.accounts as Record<string, { address: Address }>)[tokenAccount!];
    if (accounts[1]!.address !== target?.address)
      reject('the token account created is not the one the settlement pays into');
    if (accounts.slice(1).some((a) => a.address === feePayer))
      reject('the sponsor is an account of the token account creation');
  }

  // Each signature adds to the fee. In every sponsored instruction the only signer the program
  // declares is account 0 (depositor, recipient or caller), so nothing else may sign.
  const expected = new Set<string>([feePayer, escrowAccounts[0]!.address]);
  const signers = Object.keys(tx.signatures);
  if (signers.length !== expected.size || signers.some((s) => !expected.has(s)))
    reject('unexpected signers');
  for (const [signer, signature] of Object.entries(tx.signatures)) {
    if (signer !== feePayer && !signature) reject(`missing signature of ${signer}`);
  }
  const { order } = parsed.accounts as Record<string, { address: Address }>;
  return { kind, order: order!.address, blockhash: compiled.lifetimeToken as Blockhash };
}

/**
 * `FeeSponsorPort`: adds the fee payer's signature to a transaction its owner already signed.
 *
 * While a sponsored action can still land, it refuses a second, different transaction for the same order and action,
 * so that copies with other blockhashes cannot make the sponsor pay twice. The guard lives in this process: an API with
 * several instances also needs its own limits.
 */
export function createSolanaFeeSponsor(options: SolanaFeeSponsorOptions): FeeSponsorPort {
  const { signer, rpc } = options;
  const busy = new Set<string>();
  const live = new Map<string, { message: string; hash: Signature; blockhash: Blockhash }>();

  async function mayStillLand({ hash, blockhash }: { hash: Signature; blockhash: Blockhash }) {
    const { value } = await rpc.getSignatureStatuses([hash]).send();
    if (value[0]) return false;
    return (await rpc.isBlockhashValid(blockhash, { commitment: 'confirmed' }).send()).value;
  }

  return {
    chain: SOLANA_CHAIN,
    async sponsor(signed: SignedTx, built: UnsignedTx): Promise<SignedTx> {
      if (signed.chain !== SOLANA_CHAIN || built.chain !== SOLANA_CHAIN)
        reject(`the transaction is not for ${SOLANA_CHAIN}`);
      const tx = decodeTransaction(signed.signedPayload);
      const message = getBase64Decoder().decode(tx.messageBytes);
      if (message !== getBase64Decoder().decode(decodeTransaction(built.payload).messageBytes))
        reject('it differs from what was built');
      const { kind, order, blockhash } = assertSponsorable(
        tx,
        signer.address,
        options.programAddress,
      );

      const key = `${order}:${kind}`;
      if (busy.has(key)) reject('this action of the order is being sponsored');
      busy.add(key);
      try {
        const previous = live.get(key);
        if (previous && previous.message !== message && (await mayStillLand(previous)))
          reject('another transaction of this action can still land');
        const simulation = await rpc
          .simulateTransaction(signed.signedPayload as Base64EncodedWireTransaction, {
            encoding: 'base64',
            sigVerify: false,
            commitment: 'confirmed',
          })
          .send();
        const { err } = simulation.value;
        assertSimulationRan(err);
        if (err !== null)
          reject(`the transaction fails in simulation: ${describeSimulationError(err)}`);
        assertIsTransactionWithinSizeLimit(tx);
        // The lifetime is the message's own blockhash; the signer only needs the bytes it signs.
        const [signatures] = await signer.signTransactions([
          tx as Parameters<typeof signer.signTransactions>[0][number],
        ]);
        const sponsored = {
          ...tx,
          signatures: { ...tx.signatures, ...signatures },
        } as Parameters<typeof getBase64EncodedWireTransaction>[0];
        live.delete(key);
        if (live.size >= MAX_LIVE) live.delete(live.keys().next().value!);
        live.set(key, { message, blockhash, hash: getSignatureFromTransaction(sponsored) });
        return { chain: SOLANA_CHAIN, signedPayload: getBase64EncodedWireTransaction(sponsored) };
      } finally {
        busy.delete(key);
      }
    },
  };
}
