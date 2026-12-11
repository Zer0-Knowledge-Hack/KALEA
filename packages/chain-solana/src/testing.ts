// Test fixtures: an in-memory RPC and helpers to inspect built transactions. Not exported by the package.
import {
  KALEA_ESCROW_PROGRAM_ADDRESS,
  Status,
  findConfigPda,
  findOrderPda,
  getConfigEncoder,
  getOrderEncoder,
  parseKaleaEscrowInstruction,
  type ConfigArgs,
  type OrderArgs,
} from '@kalea/escrow-solana-client';
import {
  appendTransactionMessageInstructions,
  compileTransaction,
  createTransactionMessage,
  decompileTransactionMessage,
  generateKeyPairSigner,
  getBase64Decoder,
  getBase64EncodedWireTransaction,
  getBase64Encoder,
  getCompiledTransactionMessageDecoder,
  getTransactionDecoder,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  type Address,
  type Blockhash,
  type Instruction,
  type InstructionWithData,
  type KeyPairSigner,
  type ReadonlyUint8Array,
  type Signature,
} from '@solana/kit';
import type { SimulateTransactionApi, Rpc } from '@solana/kit';
import type { SolanaSettlementRpc } from './settlement.ts';

export const BLOCKHASH = 'EkSnNWid2cvwEVnVx9aBqawnmiCNiDgp3gUdkDPTKN1N' as Blockhash;
export const EXTERNAL_REF = 'ab'.repeat(32);

const reply = <T>(value: T) => ({ send: async () => value });

export interface StoredAccount {
  owner: Address;
  data: ReadonlyUint8Array;
}

export interface FakeRpcState {
  accounts: Map<string, StoredAccount>;
  sent: string[];
  signatures: { signature: Signature; err: unknown }[];
  transactions: Map<string, { meta: { err: unknown; logMessages: string[] } } | null>;
  signatureRequests: Record<string, unknown>[];
  /** Error returned by simulateTransaction; null means success. */
  simulationError: unknown;
  simulated: string[];
}

export function fakeRpc(state: Partial<FakeRpcState> = {}) {
  const s: FakeRpcState = {
    accounts: new Map(),
    sent: [],
    signatures: [],
    transactions: new Map(),
    signatureRequests: [],
    simulationError: null,
    simulated: [],
    ...state,
  };
  const rpc = {
    getAccountInfo: (address: Address) => {
      const account = s.accounts.get(address);
      return reply({
        context: { slot: 1n },
        value: account
          ? {
              data: [getBase64Decoder().decode(account.data), 'base64'],
              executable: false,
              lamports: 1_000_000n,
              owner: account.owner,
              space: BigInt(account.data.length),
              rentEpoch: 0n,
            }
          : null,
      });
    },
    getLatestBlockhash: () =>
      reply({ context: { slot: 1n }, value: { blockhash: BLOCKHASH, lastValidBlockHeight: 100n } }),
    sendTransaction: (wire: string) => {
      s.sent.push(wire);
      return reply('5'.repeat(88) as Signature);
    },
    // Newest first, honoring `until`, `before` and `limit` like the real method.
    getSignaturesForAddress: (_: Address, config: Record<string, unknown> = {}) => {
      s.signatureRequests.push(config);
      let list = s.signatures;
      const cut = (sig: unknown) => list.findIndex((x) => x.signature === sig);
      if (config.before) list = list.slice(cut(config.before) + 1);
      if (config.until) {
        const i = cut(config.until);
        if (i >= 0) list = list.slice(0, i);
      }
      return reply(list.slice(0, (config.limit as number) ?? 1000));
    },
    getTransaction: (signature: Signature) => reply(s.transactions.get(signature) ?? null),
    simulateTransaction: (wire: string) => {
      s.simulated.push(wire);
      return reply({ context: { slot: 1n }, value: { err: s.simulationError, logs: [] } });
    },
  };
  return { rpc: rpc as unknown as SolanaSettlementRpc & Rpc<SimulateTransactionApi>, state: s };
}

export interface Fixture {
  sponsor: KeyPairSigner;
  depositor: KeyPairSigner;
  recipient: KeyPairSigner;
  arbiter: KeyPairSigner;
  operator: KeyPairSigner;
  mint: Address;
  rewardVault: Address;
  insuranceFund: Address;
  config: Address;
  order: Address;
}

export async function fixture(): Promise<Fixture> {
  const [sponsor, depositor, recipient, arbiter, operator, mint, rewardVault, insuranceFund] =
    await Promise.all(Array.from({ length: 8 }, () => generateKeyPairSigner()));
  const [config] = await findConfigPda();
  const [order] = await findOrderPda({
    depositor: depositor!.address,
    externalRef: getBase16(EXTERNAL_REF),
  });
  return {
    sponsor: sponsor!,
    depositor: depositor!,
    recipient: recipient!,
    arbiter: arbiter!,
    operator: operator!,
    mint: mint!.address,
    rewardVault: rewardVault!.address,
    insuranceFund: insuranceFund!.address,
    config,
    order,
  };
}

const getBase16 = (hex: string) => Uint8Array.from(hex.match(/../g)!.map((b) => parseInt(b, 16)));

export function configAccount(f: Fixture, overrides: Partial<ConfigArgs> = {}): StoredAccount {
  return {
    owner: KALEA_ESCROW_PROGRAM_ADDRESS,
    data: getConfigEncoder().encode({
      admin: f.arbiter.address,
      pendingAdmin: null,
      arbiter: f.arbiter.address,
      operator: f.operator.address,
      mint: f.mint,
      rewardVault: f.rewardVault,
      insuranceFund: f.insuranceFund,
      paused: false,
      bump: 255,
      ...overrides,
    }),
  };
}

export function orderAccount(f: Fixture, overrides: Partial<OrderArgs> = {}): StoredAccount {
  return {
    owner: KALEA_ESCROW_PROGRAM_ADDRESS,
    data: getOrderEncoder().encode({
      depositor: f.depositor.address,
      recipient: f.recipient.address,
      merchant: f.depositor.address,
      recipientAmount: 1_000_000n,
      reward: 15_000n,
      insurance: 1_000n,
      paymentDeadline: 1_000n,
      confirmationTimeout: 3_600n,
      confirmationDeadline: 0n,
      evidence: new Uint8Array(32),
      status: Status.EscrowLocked,
      externalRef: getBase16(EXTERNAL_REF),
      bump: 254,
      vaultBump: 253,
      ...overrides,
    }),
  };
}

export function rpcWith(f: Fixture, accounts: [Address, StoredAccount][] = []) {
  return fakeRpc({
    accounts: new Map<string, StoredAccount>([
      [f.config, configAccount(f)],
      [f.order, orderAccount(f)],
      ...accounts,
    ]),
  });
}

type ParsedInstruction = Instruction & InstructionWithData<ReadonlyUint8Array>;

export function decodePayload(payload: string) {
  const tx = getTransactionDecoder().decode(getBase64Encoder().encode(payload));
  const compiled = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
  const message = decompileTransactionMessage(
    compiled as Parameters<typeof decompileTransactionMessage>[0],
  );
  const instructions = message.instructions as readonly ParsedInstruction[];
  return {
    tx,
    message,
    instructions,
    escrow: parseKaleaEscrowInstruction(instructions.at(-1)!),
  };
}

/** Builds a version 0 transaction the way the adapter does, for instructions a test chooses. */
export function encodeTransaction(feePayer: Address, instructions: Instruction[]): string {
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayer(feePayer, m),
    (m) =>
      setTransactionMessageLifetimeUsingBlockhash(
        { blockhash: BLOCKHASH, lastValidBlockHeight: 100n },
        m,
      ),
    (m) => appendTransactionMessageInstructions(instructions, m),
  );
  return getBase64EncodedWireTransaction(compileTransaction(message));
}

/** Adds `signer`'s signature, as a wallet would. */
export async function signPayload(payload: string, signer: KeyPairSigner): Promise<string> {
  const tx = getTransactionDecoder().decode(getBase64Encoder().encode(payload));
  const [signatures] = await signer.signTransactions([
    tx as Parameters<typeof signer.signTransactions>[0][number],
  ]);
  return getBase64EncodedWireTransaction({
    ...tx,
    signatures: { ...tx.signatures, ...signatures },
  } as Parameters<typeof getBase64EncodedWireTransaction>[0]);
}
