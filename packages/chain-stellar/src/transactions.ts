import {
  Address,
  Keypair,
  Operation,
  StrKey,
  Transaction,
  TransactionBuilder,
  checkAuthEntryReadiness,
  inspectAuthEntry,
  rpc,
  xdr,
  type SigningCallback,
} from '@stellar/stellar-sdk';
import {
  SponsorRejectedError,
  TransactionFailedError,
  type FeeSponsorPort,
  type SettlementPort,
  type SignedTx,
  type UnsignedTx,
} from '@kalea/settlement';
import { CHAIN_USDC_DECIMALS, type AccountRef, type BaseAmount } from '@kalea/shared';
import { STELLAR_NETWORK_PASSPHRASE, type StellarChainId } from './auth';
import {
  cancelCall,
  depositCall,
  disputeCall,
  expireCall,
  lockCall,
  markPaidCall,
  releaseCall,
  resolveCall,
} from './escrow-calls';
import {
  addressOf,
  createServer,
  hash32,
  openEscrow,
  usdcContract,
  type StellarSettlementReaderConfig,
} from './settlement';
import {
  assertOnlyAuthorizedBy,
  authorize,
  buildTransaction,
  requestAuthorization,
  retry,
  submitTransaction,
  type ContractCall,
  type SponsoredCallContext,
} from './sponsored-call';

/**
 * The payload of an `UnsignedTx` and of the `SignedTx` its owner returns is an `InvokeHostFunctionOp` (base64 XDR):
 * the call and its authorizations, with their expiry. It is not a transaction, so it stays valid when the state of
 * the network moves. `FeeSponsorPort` builds the transaction around it, and `submit` takes that one.
 */
type Action = xdr.InvokeHostFunctionOp;

/** 60 seconds (ADR 0002, section 3), at 5 seconds per ledger. */
const AUTHORIZATION_LEDGERS = 12;
/**
 * 12 XLM. A `lock`, the most expensive action, usually takes about 0.1 XLM on testnet. The first action after a day or
 * more without any also pays to extend the life of the contract, in proportion to the pause: one took 0.42 XLM, and one
 * after 30 days would take about 10 XLM (estimated). With a lower limit, nobody could use the escrow after a pause.
 */
const MAX_FEE_STROOPS = 120_000_000;
/** A `lock`, the largest action, takes about 2,200 characters. */
const MAX_PAYLOAD_LENGTH = 16_384;
/** The actions of one order. The sponsor pays for nothing else. */
const ORDER_METHODS: ReadonlySet<string> = new Set([
  'lock',
  'mark_paid',
  'release',
  'cancel',
  'expire',
  'dispute',
  'resolve',
]);

interface SubmissionConfig {
  /** Between checks of a sent transaction, and between attempts of a failed request. Default 1.5 s. */
  retryDelayMs?: number;
}

export interface StellarSettlementConfig extends StellarSettlementReaderConfig, SubmissionConfig {
  /** The account of the fee sponsor. It is the source of every transaction. */
  sponsor: AccountRef;
  /** How long an authorization can be used. Default 12 ledgers, about 60 seconds. */
  authorizationLedgers?: number;
  /** How long `submit` waits for the result. Default 90 s. */
  resultTimeoutMs?: number;
}

export interface StellarFeeSponsorConfig extends SubmissionConfig {
  chain: StellarChainId;
  rpcUrl: string;
  /** The only contract it pays for. */
  escrowContractId: string;
  /** Secret seed (S...) of an account that only pays fees. */
  secret: string;
  /** The most it pays for one transaction, in stroops, whatever the RPC node asks. Default 120,000,000 (12 XLM). */
  maxFeeStroops?: number;
  /** Per RPC request. Default 10 s. */
  timeoutMs?: number;
}

function contextOf(
  chain: StellarChainId,
  server: rpc.Server,
  config: SubmissionConfig & { resultTimeoutMs?: number },
): SponsoredCallContext {
  return {
    server,
    networkPassphrase: STELLAR_NETWORK_PASSPHRASE[chain],
    ...(config.retryDelayMs !== undefined && { pollIntervalMs: config.retryDelayMs }),
    ...(config.resultTimeoutMs !== undefined && { resultTimeoutMs: config.resultTimeoutMs }),
  };
}

/** The same authorization with another expiry or signature. */
export function withCredentials(
  entry: xdr.SorobanAuthorizationEntry,
  change: { signatureExpirationLedger?: number; signature?: xdr.ScVal },
): xdr.SorobanAuthorizationEntry {
  const { credentials, rootInvocation } = entry;
  if (credentials.type === 'sorobanCredentialsSourceAccount') return entry;
  if (credentials.type === 'sorobanCredentialsAddressWithDelegates')
    throw new TypeError('Delegated authorizations are not supported');
  const { address, nonce, signatureExpirationLedger, signature } = credentials.value;
  const changed = new xdr.SorobanAddressCredentials({
    address,
    nonce,
    signatureExpirationLedger,
    signature,
    ...change,
  });
  return new xdr.SorobanAuthorizationEntry({
    credentials:
      credentials.type === 'sorobanCredentialsAddress'
        ? xdr.SorobanCredentials.sorobanCredentialsAddress(changed)
        : xdr.SorobanCredentials.sorobanCredentialsAddressV2(changed),
    rootInvocation,
  });
}

export const encode = (action: Action) => action.toXDR('base64');
export const decode = (payload: string): Action =>
  xdr.InvokeHostFunctionOp.fromXDR(payload, 'base64');
/** The action without its signatures, which is all that the owner may add. */
export const unsigned = ({ hostFunction, auth }: Action) =>
  encode(
    new xdr.InvokeHostFunctionOp({
      hostFunction,
      auth: auth.map((entry) => withCredentials(entry, { signature: xdr.ScVal.scvVoid() })),
    }),
  );

/**
 * The sponsor signs the transaction as its source, which also approves any authorization of the source account. The
 * contract needs a caller for `dispute`, which anyone can open after the confirmation timeout, so the sponsor may
 * authorize that call and nothing below it. Any other authorization could spend its own funds.
 */
function mayAuthorize(entry: xdr.SorobanAuthorizationEntry, action: Action, sponsor: string) {
  const { credentialType, address } = inspectAuthEntry(entry);
  if (credentialType !== 'sourceAccount') return address !== sponsor;
  const { function: authorized, subInvocations } = entry.rootInvocation;
  return (
    action.hostFunction.type === 'hostFunctionTypeInvokeContract' &&
    String(action.hostFunction.invokeContract.functionName) === 'dispute' &&
    authorized.type === 'sorobanAuthorizedFunctionTypeContractFn' &&
    authorized.contractFn.toXDR('base64') === action.hostFunction.invokeContract.toXDR('base64') &&
    subInvocations.length === 0
  );
}

const SPONSOR_IS_NOT_A_PARTY = 'an authorization must not act for the fee sponsor';

/** `SettlementPort` over `kalea-escrow`: what the reader does, plus building and submitting the actions of an order. */
export function createStellarSettlement(config: StellarSettlementConfig): SettlementPort {
  const { chain, escrowContractId } = config;
  const { reader, server, query, idOf } = openEscrow(config);
  const context = contextOf(chain, server, config);
  const sponsor = addressOf(chain, config.sponsor);
  const decimals = CHAIN_USDC_DECIMALS[chain];

  function units(amount: BaseAmount): bigint {
    if (amount.decimals !== decimals)
      throw new TypeError(`USDC has ${decimals} decimals on ${chain}, not ${amount.decimals}`);
    return amount.units;
  }

  /**
   * `owner` is who has to sign, or undefined when that is not known beforehand. `spends` are the calls inside this one
   * that the owner approves with it.
   *
   * The RPC node proposes the authorizations and the owner signs them, so a dishonest node could ask for something
   * else, such as a transfer to its own account. Only the call built here is accepted (ADR 0002, section 3).
   */
  async function build(
    call: ContractCall,
    { owner, spends = [] }: { owner?: string; spends?: ContractCall[] } = {},
  ): Promise<UnsignedTx> {
    const { entries, validUntilLedger } = await requestAuthorization(
      context,
      call,
      sponsor,
      config.authorizationLedgers ?? AUTHORIZATION_LEDGERS,
    );
    const action = new xdr.InvokeHostFunctionOp({
      hostFunction: hostFunctionOf(call),
      auth: entries.map((entry) =>
        withCredentials(entry, { signatureExpirationLedger: validUntilLedger }),
      ),
    });
    if (action.auth.length !== (call.method === 'expire' ? 0 : 1))
      throw new Error(`${call.method}: the network asked for ${action.auth.length} authorizations`);
    const expected = invocationOf(call, spends).toXDR('base64');
    for (const entry of action.auth) {
      if (entry.rootInvocation.toXDR('base64') !== expected)
        throw new Error(`${call.method}: the network asked to authorize something else`);
      if (!mayAuthorize(entry, action, sponsor))
        throw new Error(`${call.method}: ${SPONSOR_IS_NOT_A_PARTY}`);
      const signer = inspectAuthEntry(entry).address ?? sponsor;
      if (owner !== undefined && signer !== owner)
        throw new Error(`${call.method} has to be signed by ${signer}, not by ${owner}`);
    }
    return { chain, payload: encode(action) };
  }

  /** Whether the authorizations of a transaction that failed can still be used in the next ledger. */
  async function isStillAuthorized(tx: Transaction): Promise<boolean> {
    const [operation] = tx.operations;
    const entries = operation?.type === 'invokeHostFunction' ? (operation.auth ?? []) : [];
    try {
      const { sequence } = await server.getLatestLedger();
      return entries.every((entry) => !checkAuthEntryReadiness(entry, sequence + 1).expired);
    } catch {
      // The failure itself matters more, and `sponsor` rejects an expired authorization anyway.
      return true;
    }
  }

  return {
    ...reader,
    async buildLock(input) {
      const depositor = addressOf(chain, input.depositor);
      const terms = {
        depositor,
        recipient: addressOf(chain, input.recipient),
        merchant: addressOf(chain, input.merchant),
        recipientAmount: units(input.recipientAmount),
        reward: units(input.reward),
        insurance: units(input.insurance),
        paymentTimeoutSecs: input.paymentTimeoutSecs,
        confirmationTimeoutSecs: input.confirmationTimeoutSecs,
        externalRef: hash32(input.externalRef),
      };
      const current = await query('get_config');
      const order = {
        ...terms,
        arbiter: current.arbiter,
        rewardVault: current.reward_vault,
        insuranceFund: current.insurance_fund,
      };
      return build(lockCall(escrowContractId, order), {
        owner: depositor,
        spends: [depositCall(escrowContractId, order, usdcContract(chain))],
      });
    },
    buildMarkFiatSent: async (ref, signer, evidence) =>
      build(markPaidCall(escrowContractId, idOf(ref), hash32(evidence)), {
        owner: addressOf(chain, signer),
      }),
    buildRelease: async (ref, signer) =>
      build(releaseCall(escrowContractId, idOf(ref)), { owner: addressOf(chain, signer) }),
    async buildCancel(ref, signer) {
      const caller = addressOf(chain, signer);
      return build(cancelCall(escrowContractId, idOf(ref), caller), { owner: caller });
    },
    buildExpire: async (ref) => build(expireCall(escrowContractId, idOf(ref))),
    async buildDispute(ref, signer) {
      const caller = addressOf(chain, signer);
      return build(disputeCall(escrowContractId, idOf(ref), caller), { owner: caller });
    },
    buildResolve: async (ref, outcome) =>
      build(resolveCall(escrowContractId, idOf(ref), outcome === 'release')),
    async submit(signed) {
      const tx =
        signed.chain === chain && transactionOf(signed, context.networkPassphrase, sponsor);
      if (!tx) throw new TypeError(`Not a sponsored transaction for ${chain}`);
      try {
        const { hash } = await submitTransaction(context, tx);
        return { chain, txHash: hash };
      } catch (error) {
        if (!(error instanceof TransactionFailedError)) throw error;
        throw new TransactionFailedError(error.hash, await isStillAuthorized(tx));
      }
    },
  };
}

/** The contract call that the sponsor signed as its source, or undefined for anything else. */
function transactionOf(
  { signedPayload }: SignedTx,
  networkPassphrase: string,
  sponsor: string,
): Transaction | undefined {
  try {
    const tx = TransactionBuilder.fromXDR(signedPayload, networkPassphrase);
    if (!(tx instanceof Transaction)) return undefined;
    const [operation, ...others] = tx.operations;
    const isSponsored =
      tx.source === sponsor &&
      others.length === 0 &&
      operation?.type === 'invokeHostFunction' &&
      operation.func.type === 'hostFunctionTypeInvokeContract' &&
      tx.signatures.some(({ signature }) =>
        Keypair.fromPublicKey(sponsor).verify(tx.hash(), signature),
      );
    return isSponsored ? tx : undefined;
  } catch {
    return undefined;
  }
}

const contractArgs = ({ contractId, method, args }: ContractCall) =>
  new xdr.InvokeContractArgs({
    contractAddress: new Address(contractId).toScAddress(),
    functionName: method,
    args,
  });

const hostFunctionOf = (call: ContractCall) =>
  xdr.HostFunction.hostFunctionTypeInvokeContract(contractArgs(call));

/** What an authorization of this call, and of the calls inside it, covers. */
const invocationOf = (
  call: ContractCall,
  inside: ContractCall[] = [],
): xdr.SorobanAuthorizedInvocation =>
  new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      contractArgs(call),
    ),
    subInvocations: inside.map((inner) => invocationOf(inner)),
  });

/** `FeeSponsorPort` for Stellar: the sponsor is the source of the transaction (ADR 0002, section 6). */
export function createStellarFeeSponsor(config: StellarFeeSponsorConfig): FeeSponsorPort {
  const { chain, escrowContractId } = config;
  if (!StrKey.isValidContract(escrowContractId))
    throw new TypeError(`Invalid escrow contract: ${escrowContractId}`);
  const maxFee = config.maxFeeStroops ?? MAX_FEE_STROOPS;
  if (!Number.isSafeInteger(maxFee) || maxFee <= 0)
    throw new TypeError(`Invalid maximum fee: ${maxFee}`);
  const sponsor = Keypair.fromSecret(config.secret);
  const context = contextOf(chain, createServer(config), config);

  function actionOf(payload: string): Action {
    try {
      if (payload.length > MAX_PAYLOAD_LENGTH) throw new RangeError('The payload is too large');
      const action = decode(payload);
      unsigned(action);
      return action;
    } catch (error) {
      throw new SponsorRejectedError('the payload is not an escrow action', error);
    }
  }

  function check(action: Action, built: Action) {
    const { hostFunction, auth } = action;
    if (
      hostFunction.type !== 'hostFunctionTypeInvokeContract' ||
      Address.fromScAddress(hostFunction.invokeContract.contractAddress).toString() !==
        escrowContractId ||
      !ORDER_METHODS.has(String(hostFunction.invokeContract.functionName))
    )
      throw new SponsorRejectedError(`it is not an order action of ${escrowContractId}`);
    for (const entry of auth) {
      if (!mayAuthorize(entry, action, sponsor.publicKey()))
        throw new SponsorRejectedError(SPONSOR_IS_NOT_A_PARTY);
      const { address, signed } = inspectAuthEntry(entry);
      if (address !== null && !signed)
        throw new SponsorRejectedError(`it is not signed by ${address}`);
    }
    if (unsigned(action) !== unsigned(built))
      throw new SponsorRejectedError('it differs from what was built');
  }

  return {
    chain,
    async sponsor(signed, built) {
      if (signed.chain !== chain || built.chain !== chain)
        throw new SponsorRejectedError(`it is not for ${chain}`);
      const action = actionOf(signed.signedPayload);
      check(action, actionOf(built.payload));

      const draft = await buildTransaction(context, sponsor.publicKey(), [
        Operation.invokeHostFunction({ func: action.hostFunction, auth: action.auth }),
      ]);
      // It also verifies the signatures and their expiry, so the sponsor does not pay for a call that fails.
      const simulation = await retry(
        () => context.server.simulateTransaction(draft),
        context.pollIntervalMs,
      );
      if (!rpc.Api.isSimulationSuccess(simulation))
        throw new SponsorRejectedError(simulation.error.split('\n')[0]!);
      const tx = rpc.assembleTransaction(draft, simulation).build();
      assertOnlyAuthorizedBy(action.auth, tx);
      if (BigInt(tx.fee) > BigInt(maxFee))
        throw new SponsorRejectedError(
          `its fee of ${tx.fee} stroops is above the maximum of ${maxFee}`,
        );
      tx.sign(sponsor);
      return { chain, signedPayload: tx.toXDR() };
    },
  };
}

/** Signs what `SettlementPort` built with the key of its owner, or with a callback that asks a wallet. */
export async function signStellarTransaction(
  built: UnsignedTx,
  owner: Keypair | SigningCallback,
): Promise<SignedTx> {
  const networkPassphrase = STELLAR_NETWORK_PASSPHRASE[built.chain as StellarChainId];
  if (!networkPassphrase) throw new TypeError(`Not a Stellar network: ${built.chain}`);
  const { hostFunction, auth } = decode(built.payload);
  const signed = await Promise.all(
    auth.map(async (entry) => {
      const { signatureExpirationLedger } = inspectAuthEntry(entry);
      if (signatureExpirationLedger === null) return entry;
      const request = { entries: [entry], validUntilLedger: signatureExpirationLedger };
      return (await authorize(request, owner, networkPassphrase))[0]!;
    }),
  );
  const action = new xdr.InvokeHostFunctionOp({ hostFunction, auth: signed });
  return { chain: built.chain, signedPayload: encode(action) };
}
