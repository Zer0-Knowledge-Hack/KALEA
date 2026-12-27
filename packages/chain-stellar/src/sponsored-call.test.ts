import {
  Account,
  Address,
  Keypair,
  Networks,
  authorizeInvocation,
  inspectAuthEntry,
  xdr,
  type Transaction,
} from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import { releaseCall } from './escrow-calls';
import {
  TransactionFailedError,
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
const signedBy = (signer: Keypair) =>
  authorizeInvocation({
    signer,
    validUntilLedgerSeq: 160,
    invocation,
    networkPassphrase: Networks.TESTNET,
  });

/** A network that gives each sent transaction the next of `results`. */
function network(results: string[]) {
  const sent: Transaction[] = [];
  const context = {
    networkPassphrase: Networks.TESTNET,
    pollIntervalMs: 1,
    server: {
      getAccount: async (id: string) => new Account(id, String(sent.length)),
      getLatestLedger: async () => ({ sequence: 100 }),
      prepareTransaction: async (tx: Transaction) => tx,
      sendTransaction: async (tx: Transaction) => {
        sent.push(tx);
        return { status: 'PENDING', hash: `tx${sent.length}` };
      },
      getTransaction: async () => ({ status: results[sent.length - 1] }),
    },
  } as unknown as SponsoredCallContext;
  return { context, sent };
}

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
    expect(await submitSponsored(context, call, auth, sponsor)).toMatchObject({ hash: 'tx2' });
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
    const bySource = new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
      rootInvocation: invocation,
    });
    for (const entry of [bySource, await signedBy(sponsor)])
      await expect(submitSponsored(context, call, [entry], sponsor)).rejects.toThrow('sponsor');
    expect(sent).toHaveLength(0);
  });
});
