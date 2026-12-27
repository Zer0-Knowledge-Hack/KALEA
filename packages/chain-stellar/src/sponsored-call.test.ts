import {
  Account,
  Address,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  authorizeInvocation,
  inspectAuthEntry,
  xdr,
  type Transaction,
} from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import { releaseCall } from './escrow-calls';
import {
  TransactionFailedError,
  TransactionUnknownError,
  authorize,
  requestAuthorization,
  submitSponsored,
  type SponsoredCallContext,
} from './sponsored-call';

const ESCROW = 'CCR73MFQ7LAKWAGYZZAD3L72XZSODDOTI7AB6YV7BMTOCMVAQO5434OH';
const owner = Keypair.random();
const sponsor = Keypair.random();
const call = releaseCall(ESCROW, 7n);

const invocation = new xdr.SorobanAuthorizedInvocation({
  function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
    new xdr.InvokeContractArgs({
      contractAddress: new Address(ESCROW).toScAddress(),
      functionName: call.method,
      args: call.args,
    }),
  ),
  subInvocations: [],
});
const bySource = new xdr.SorobanAuthorizationEntry({
  credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
  rootInvocation: invocation,
});
const signedBy = (signer: Keypair) =>
  authorizeInvocation({
    signer,
    validUntilLedgerSeq: 160,
    invocation,
    networkPassphrase: Networks.TESTNET,
  });

type Reply = 'PENDING' | 'ERROR' | 'TRY_AGAIN_LATER' | 'LOST';

/**
 * A network that gives each different transaction the next of `results`, and each request to send one the next of
 * `replies` (then PENDING). LOST is a send whose response never arrives.
 */
function network(results: string[], replies: Reply[] = []) {
  const sent: Transaction[] = [];
  const context = {
    networkPassphrase: Networks.TESTNET,
    pollIntervalMs: 1,
    server: {
      getAccount: async (id: string) => new Account(id, String(sent.length)),
      getLatestLedger: async () => ({ sequence: 100 }),
      prepareTransaction: async (tx: Transaction) => tx,
      sendTransaction: async (tx: Transaction) => {
        if (!sent.includes(tx)) sent.push(tx);
        const reply = replies.shift() ?? 'PENDING';
        if (reply === 'LOST') throw new Error('socket hang up');
        return { status: reply, hash: hashOf(tx) };
      },
      getTransaction: async () => ({ status: results[sent.length - 1] }),
    },
  } as unknown as SponsoredCallContext;
  return { context, sent };
}

const hashOf = (tx: Transaction) => Buffer.from(tx.hash()).toString('hex');
const authOf = (tx: Transaction) =>
  (tx.operations[0] as unknown as { auth: xdr.SorobanAuthorizationEntry[] }).auth.map((entry) =>
    entry.toXDR('base64'),
  );

describe('sponsored calls', () => {
  it('asks the owner to sign an authorization that expires, and nothing else', async () => {
    const { context } = network([]);
    const unsigned = await signedBy(owner);
    context.server.simulateTransaction = (async () => ({
      transactionData: {},
      result: { auth: [unsigned] },
    })) as never;
    const request = await requestAuthorization(context, call, sponsor.publicKey(), 60);
    expect(request.validUntilLedger).toBe(160);
    const [entry] = await authorize(request, owner, Networks.TESTNET);
    expect(inspectAuthEntry(entry!)).toMatchObject({
      address: owner.publicKey(),
      signatureExpirationLedger: 160,
      signed: true,
    });
  });

  it('is sent and signed only by the sponsor', async () => {
    const { context, sent } = network(['SUCCESS']);
    await submitSponsored(context, call, [await signedBy(owner)], sponsor);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.source).toBe(sponsor.publicKey());
    expect(sent[0]!.signatures).toHaveLength(1);
  });

  it('builds a failed transaction again with the same authorization', async () => {
    const { context, sent } = network(['FAILED', 'SUCCESS']);
    const auth = [await signedBy(owner)];
    const { hash } = await submitSponsored(context, call, auth, sponsor);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).toBe(hashOf(sent[1]!));
    expect(sent[1]!.sequence).not.toBe(sent[0]!.sequence);
    expect(authOf(sent[1]!)).toEqual(authOf(sent[0]!));
  });

  it('gives up after three failures', async () => {
    const { context, sent } = network(['FAILED', 'FAILED', 'FAILED', 'SUCCESS']);
    const result = submitSponsored(context, call, [await signedBy(owner)], sponsor);
    await expect(result).rejects.toThrow(TransactionFailedError);
    expect(sent).toHaveLength(3);
  });

  it('refuses an authorization that acts for the sponsor', async () => {
    const { context, sent } = network(['SUCCESS']);
    for (const entry of [bySource, await signedBy(sponsor)])
      await expect(submitSponsored(context, call, [entry], sponsor)).rejects.toThrow('sponsor');
    expect(sent).toHaveLength(0);
  });

  it('refuses an authorization that the simulation added', async () => {
    const { context, sent } = network(['SUCCESS']);
    context.server.prepareTransaction = (async (tx: Transaction) =>
      TransactionBuilder.cloneFrom(tx)
        .clearOperations()
        .addOperation(
          Operation.invokeContractFunction({
            contract: call.contractId,
            function: call.method,
            args: call.args,
            auth: [bySource],
          }),
        )
        .build()) as never;
    await expect(submitSponsored(context, call, [], sponsor)).rejects.toThrow('authorization');
    expect(sent).toHaveLength(0);
  });

  it('checks the outcome when a repeated send is refused after a lost response', async () => {
    const { context, sent } = network(['SUCCESS'], ['LOST', 'ERROR']);
    const { hash } = await submitSponsored(context, call, [await signedBy(owner)], sponsor);
    expect(sent).toHaveLength(1);
    expect(hash).toBe(hashOf(sent[0]!));
  });

  it('builds the transaction again when the network stays busy', async () => {
    const busy = Array<Reply>(5).fill('TRY_AGAIN_LATER');
    const { context, sent } = network(['NOT_FOUND', 'SUCCESS'], busy);
    const { hash } = await submitSponsored(context, call, [await signedBy(owner)], sponsor);
    expect(hash).toBe(hashOf(sent[1]!));
  });

  it('reports the hash and does not build again when the outcome is unknown', async () => {
    const { context, sent } = network(['NOT_FOUND', 'SUCCESS']);
    context.resultTimeoutMs = 20;
    context.server.getTransaction = async () => {
      throw new Error('socket hang up');
    };
    const error = await submitSponsored(context, call, [await signedBy(owner)], sponsor).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(TransactionUnknownError);
    expect(error).toMatchObject({ hash: hashOf(sent[0]!), cause: { message: 'socket hang up' } });
    expect(sent).toHaveLength(1);
  });
});
