import {
  BASE_FEE,
  Contract,
  Operation,
  TransactionBuilder,
  authorizeEntry,
  inspectAuthEntry,
  rpc,
  type Keypair,
  type SigningCallback,
  type Transaction,
  type xdr,
} from '@stellar/stellar-sdk';

/**
 * Contract calls paid by a fee sponsor, as proposed in ADR 0002 (#119, under review). The sponsor is the source
 * of the transaction. The owner of the action signs only its Soroban authorization, which stays valid when the
 * transaction has to be built again:
 *
 *   requestAuthorization -> authorize (in the owner's wallet) -> submitSponsored
 */
export interface SponsoredCallContext {
  server: Pick<
    rpc.Server,
    | 'getAccount'
    | 'getLatestLedger'
    | 'getTransaction'
    | 'prepareTransaction'
    | 'sendTransaction'
    | 'simulateTransaction'
  >;
  networkPassphrase: string;
  /** Delay between checks of a sent transaction, and between attempts of a failed request. Default 1.5 s. */
  pollIntervalMs?: number;
  /** How long to wait for the result of a sent transaction. Default 90 s. */
  resultTimeoutMs?: number;
}

export interface ContractCall {
  contractId: string;
  method: string;
  args: xdr.ScVal[];
}

/** What the owner has to sign. It is empty for a call that needs no signature, such as `expire`. */
export interface AuthorizationRequest {
  entries: xdr.SorobanAuthorizationEntry[];
  validUntilLedger: number;
}

export interface SubmittedCall {
  hash: string;
  returnValue: xdr.ScVal | undefined;
}

/** The network rejected the transaction, so it changed nothing and can be built again. */
export class TransactionFailedError extends Error {
  constructor(readonly hash: string) {
    super(`Transaction failed: ${hash}`);
    this.name = 'TransactionFailedError';
  }
}

/** The transaction may have run: check its hash before sending the same call again. */
export class TransactionUnknownError extends Error {
  constructor(
    readonly hash: string,
    cause?: unknown,
  ) {
    super(`No result for transaction ${hash}`, { cause });
    this.name = 'TransactionUnknownError';
  }
}

const TRANSACTION_TIMEOUT_SECS = 60;
/** Longer than the transaction timeout, after which a transaction that was not included never will be. */
const DEFAULT_RESULT_TIMEOUT_MS = 90_000;
const DEFAULT_POLL_INTERVAL_MS = 1_500;
const SEND_ATTEMPTS = 5;
const SUBMIT_ATTEMPTS = 3;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Repeats a request that is safe to repeat, for connections that fail now and then. */
export async function retry<T>(request: () => Promise<T>, delayMs: number, attempts = 5) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await request();
    } catch (error) {
      if (attempt >= attempts) throw error;
      await sleep(delayMs);
    }
  }
}

const delayOf = (context: SponsoredCallContext) =>
  context.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;

export async function buildTransaction(
  context: SponsoredCallContext,
  source: string,
  operations: xdr.Operation[],
): Promise<Transaction> {
  const account = await retry(() => context.server.getAccount(source), delayOf(context));
  const builder = new TransactionBuilder(account, {
    fee: String(Number(BASE_FEE) * 100),
    networkPassphrase: context.networkPassphrase,
  });
  for (const operation of operations) builder.addOperation(operation);
  return builder.setTimeout(TRANSACTION_TIMEOUT_SECS).build();
}

/** Sends a signed transaction and waits for its result. Sending the same one twice cannot run it twice. */
export async function submitTransaction(
  context: SponsoredCallContext,
  tx: Transaction,
): Promise<SubmittedCall> {
  const { server } = context;
  const hash = Buffer.from(tx.hash()).toString('hex');
  let lastError: unknown;
  let accepted = false;
  for (let attempt = 1; attempt <= SEND_ATTEMPTS && !accepted; attempt++) {
    try {
      const { status } = await server.sendTransaction(tx);
      accepted = status === 'PENDING' || status === 'DUPLICATE';
      if (status === 'ERROR') break;
    } catch (error) {
      lastError = error;
    }
    if (!accepted) await sleep(delayOf(context));
  }
  // After a lost response the network may already have the transaction, so a refusal proves nothing.
  if (!accepted && !lastError) throw new TransactionFailedError(hash);

  const deadline = Date.now() + (context.resultTimeoutMs ?? DEFAULT_RESULT_TIMEOUT_MS);
  while (Date.now() < deadline) {
    const result = await server.getTransaction(hash).catch((error: unknown) => {
      lastError = error;
    });
    if (result?.status === 'SUCCESS') return { hash, returnValue: result.returnValue };
    if (result?.status === 'FAILED') throw new TransactionFailedError(hash);
    await sleep(delayOf(context));
  }
  throw new TransactionUnknownError(hash, lastError);
}

/** Simulates the call and returns the authorizations its owner has to sign. */
export async function requestAuthorization(
  context: SponsoredCallContext,
  call: ContractCall,
  sponsor: string,
  validForLedgers: number,
): Promise<AuthorizationRequest> {
  const { server } = context;
  const operation = new Contract(call.contractId).call(call.method, ...call.args);
  const tx = await buildTransaction(context, sponsor, [operation]);
  const simulation = await retry(() => server.simulateTransaction(tx), delayOf(context));
  if (!rpc.Api.isSimulationSuccess(simulation))
    throw new Error(`${call.method} was refused: ${simulation.error.split('\n')[0]}`);
  const { sequence } = await retry(() => server.getLatestLedger(), delayOf(context));
  return {
    entries: simulation.result?.auth ?? [],
    validUntilLedger: sequence + validForLedgers,
  };
}

/** Signs the request with the owner's key, or with a callback that asks a wallet. */
export function authorize(
  request: AuthorizationRequest,
  owner: Keypair | SigningCallback,
  networkPassphrase: string,
): Promise<xdr.SorobanAuthorizationEntry[]> {
  return Promise.all(
    request.entries.map((entry) =>
      authorizeEntry(entry, owner, request.validUntilLedger, networkPassphrase),
    ),
  );
}

/**
 * The sponsor signs the transaction as its source, which would also approve any authorization that relies on
 * the source account. Such an entry could spend the sponsor's own funds.
 */
function assertSponsorAuthorizesNothing(entries: xdr.SorobanAuthorizationEntry[], sponsor: string) {
  for (const entry of entries) {
    const { credentialType, address } = inspectAuthEntry(entry);
    if (credentialType === 'sourceAccount' || address === sponsor)
      throw new Error('An authorization must not act for the fee sponsor');
  }
}

/** The simulation adds the authorizations it finds missing, and signing as the source would approve them. */
function assertOnlyAuthorizedBy(entries: xdr.SorobanAuthorizationEntry[], tx: Transaction) {
  const [operation] = tx.operations;
  const sent = operation?.type === 'invokeHostFunction' ? (operation.auth ?? []) : [];
  const encode = (list: xdr.SorobanAuthorizationEntry[]) =>
    list.map((entry) => entry.toXDR('base64')).join();
  if (encode(sent) !== encode(entries))
    throw new Error('The call needs an authorization that its owner did not sign');
}

/**
 * Builds the call against the current state, pays for it from the sponsor and waits for the result. Another
 * order can land first and make the transaction fail; then it is built again with the same authorizations. If the
 * outcome is unknown it is not built again: see `TransactionUnknownError`.
 */
export async function submitSponsored(
  context: SponsoredCallContext,
  call: ContractCall,
  authorizations: xdr.SorobanAuthorizationEntry[],
  sponsor: Keypair,
): Promise<SubmittedCall> {
  assertSponsorAuthorizesNothing(authorizations, sponsor.publicKey());
  const operation = Operation.invokeContractFunction({
    contract: call.contractId,
    function: call.method,
    args: call.args,
    auth: authorizations,
  });
  for (let attempt = 1; ; attempt++) {
    const draft = await buildTransaction(context, sponsor.publicKey(), [operation]);
    const tx = await retry(() => context.server.prepareTransaction(draft), delayOf(context));
    assertOnlyAuthorizedBy(authorizations, tx);
    tx.sign(sponsor);
    try {
      return await submitTransaction(context, tx);
    } catch (error) {
      if (!(error instanceof TransactionFailedError) || attempt >= SUBMIT_ATTEMPTS) throw error;
    }
  }
}
