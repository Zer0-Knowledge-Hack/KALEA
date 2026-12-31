import {
  Account,
  Address,
  Asset,
  Keypair,
  Networks,
  Operation,
  SorobanDataBuilder,
  TransactionBuilder,
  inspectAuthEntry,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
  type Transaction,
} from '@stellar/stellar-sdk';
import type { FeeSponsorPort, SignedTx, UnsignedTx } from '@kalea/settlement';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SponsorRejectedError,
  TransactionFailedError,
  TransactionUnknownError,
  combineStellarResolution,
  createStellarFeeSponsor,
  createStellarSettlement,
  createStellarKeyWallet,
  createStellarWalletAuth,
  readStellarResolution,
  signStellarResolution,
  signStellarTransaction,
  stellarTransactionHash,
} from './index';

const CHAIN = 'stellar:testnet';
const ESCROW = 'CCR73MFQ7LAKWAGYZZAD3L72XZSODDOTI7AB6YV7BMTOCMVAQO5434OH';
const OTHER_CONTRACT = 'CBPQB6FNP3MB7ISLCXNOVBRVPWHSLEDZPDTCE7ON377KEPPJ2MVQNPZP';
const [depositor, recipient, arbiter, vault, fund, sponsor, stranger] = Array.from(
  { length: 7 },
  () => Keypair.random(),
) as [Keypair, Keypair, Keypair, Keypair, Keypair, Keypair, Keypair];
const account = (key: Keypair) => `${CHAIN}:${key.publicKey()}` as const;
const ref = { chain: CHAIN, escrowId: `${ESCROW}:7` } as const;
const HASH = 'ab'.repeat(32);
const LEDGER = 100;

const address = (key: Keypair) => new Address(key.publicKey()).toScVal();
const entryFor = (
  owner: Keypair | null,
  call: xdr.InvokeContractArgs,
  nonce = 5n,
  below: xdr.InvokeContractArgs[] = [],
): xdr.SorobanAuthorizationEntry =>
  new xdr.SorobanAuthorizationEntry({
    credentials: owner
      ? xdr.SorobanCredentials.sorobanCredentialsAddress(
          new xdr.SorobanAddressCredentials({
            address: new Address(owner.publicKey()).toScAddress(),
            nonce,
            signatureExpirationLedger: 0,
            signature: xdr.ScVal.scvVoid(),
          }),
        )
      : xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
    rootInvocation: new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(call),
      subInvocations: below.map((inner) => entryFor(null, inner).rootInvocation),
    }),
  });

const payloadOf = (payload: string) => xdr.InvokeHostFunctionOp.fromXDR(payload, 'base64');
function callOf(op: { hostFunction: xdr.HostFunction }) {
  if (op.hostFunction.type !== 'hostFunctionTypeInvokeContract') throw new Error('not a call');
  return op.hostFunction.invokeContract;
}
const described = (tx: UnsignedTx) => {
  const { functionName, args } = callOf(payloadOf(tx.payload));
  return { method: String(functionName), args: args.map((arg) => scValToNative(arg)) };
};
const edited = (tx: SignedTx, change: Partial<{ hostFunction: any; auth: any }>): SignedTx => {
  const { hostFunction, auth } = payloadOf(tx.signedPayload);
  const op = new xdr.InvokeHostFunctionOp({ hostFunction, auth, ...change });
  return { ...tx, signedPayload: op.toXDR('base64') };
};
const invoke = (contract: string, method: string, args: xdr.ScVal[]) =>
  xdr.HostFunction.hostFunctionTypeInvokeContract(
    new xdr.InvokeContractArgs({
      contractAddress: new Address(contract).toScAddress(),
      functionName: method,
      args,
    }),
  );

/** Circle's testnet USDC. */
const USDC = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA';
const transfer = (to: string, amount: bigint, token = USDC) =>
  callOf({
    hostFunction: invoke(token, 'transfer', [
      address(depositor),
      new Address(to).toScVal(),
      nativeToScVal(amount, { type: 'i128' }),
    ]),
  });

/** What the network does with the calls. The SDK client is replaced, everything else is real. */
let network: {
  /** Whose authorization each method needs. */
  owners: Record<string, Keypair | undefined>;
  refusal?: string;
  sent: Transaction[];
  sequence: number;
  results: string[];
  simulations: number;
  /** Added by the simulation although nobody signed it. */
  extraAuth: xdr.SorobanAuthorizationEntry[];
  /** What a dishonest RPC node answers instead of the authorizations of the call. */
  forged?: (call: xdr.InvokeContractArgs) => xdr.SorobanAuthorizationEntry[];
  resourceFee: string;
};

beforeEach(() => {
  network = {
    owners: {
      lock: depositor,
      mark_paid: recipient,
      release: depositor,
      cancel: recipient,
      dispute: recipient,
      resolve: arbiter,
    },
    sent: [],
    sequence: 1,
    results: [],
    simulations: 0,
    extraAuth: [],
    resourceFee: '1000',
  };
  const server = rpc.Server.prototype;
  vi.spyOn(server, 'getAccount').mockImplementation(
    async (id) => new Account(id, String(network.sequence)),
  );
  vi.spyOn(server, 'getLatestLedger').mockResolvedValue({ sequence: LEDGER } as never);
  vi.spyOn(server, 'simulateTransaction').mockImplementation((async (tx: Transaction) => {
    network.simulations++;
    const operation = tx.operations[0] as any;
    const call = callOf({ hostFunction: operation.func });
    const method = String(call.functionName);
    const success = (
      auth: xdr.SorobanAuthorizationEntry[],
      retval: xdr.ScVal = xdr.ScVal.scvVoid(),
    ) => ({
      _parsed: true,
      latestLedger: LEDGER,
      transactionData: new SorobanDataBuilder().setResourceFee(network.resourceFee),
      minResourceFee: network.resourceFee,
      events: [],
      result: { auth, retval },
    });
    if (method === 'get_config')
      return success(
        [],
        nativeToScVal({
          arbiter: address(arbiter),
          insurance_fund: address(fund),
          reward_vault: address(vault),
        }),
      );
    if (network.refusal) return { error: network.refusal, events: [], latestLedger: LEDGER };
    if (operation.auth?.length) return success([...operation.auth, ...network.extraAuth]);
    if (network.forged) return success(network.forged(call));
    const owner = network.owners[method];
    if (!owner) return success(network.extraAuth);
    const below = method === 'lock' ? [transfer(ESCROW, 103n)] : [];
    return success([entryFor(owner.publicKey() === tx.source ? null : owner, call, 5n, below)]);
  }) as never);
  vi.spyOn(server, 'sendTransaction').mockImplementation((async (tx: Transaction) => {
    // As on the network, a sequence number can be used once.
    if (BigInt(tx.sequence) !== BigInt(network.sequence) + 1n) return { status: 'ERROR' };
    network.sequence++;
    network.sent.push(tx);
    return { status: 'PENDING' };
  }) as never);
  vi.spyOn(server, 'getTransaction').mockImplementation(
    async () => ({ status: network.results.shift() ?? 'SUCCESS' }) as never,
  );
});
afterEach(() => void vi.restoreAllMocks());

const config = { chain: CHAIN, rpcUrl: 'http://127.0.0.1:1', escrowContractId: ESCROW } as const;
const cursor = { load: async () => null, save: async () => {} };
const timing = { retryDelayMs: 1, resultTimeoutMs: 20 };
const settlement = createStellarSettlement({
  ...config,
  ...timing,
  cursor,
  sponsor: account(sponsor),
});
const feeSponsor = createStellarFeeSponsor({ ...config, ...timing, secret: sponsor.secret() });
const usdc = (units: bigint) => ({ units, decimals: 7 });
const lockInput = {
  depositor: account(depositor),
  recipient: account(recipient),
  merchant: account(depositor),
  recipientAmount: usdc(100n),
  reward: usdc(2n),
  insurance: usdc(1n),
  paymentTimeoutSecs: 300,
  confirmationTimeoutSecs: 900,
  externalRef: HASH,
};

describe('building', () => {
  it('builds a lock with the terms of the order and the configuration of the contract', async () => {
    const built = await settlement.buildLock(lockInput);
    expect(built.chain).toBe(CHAIN);
    const { method, args } = described(built);
    expect(method).toBe('lock');
    expect(args[0]).toMatchObject({
      depositor: depositor.publicKey(),
      recipient: recipient.publicKey(),
      merchant: depositor.publicKey(),
      recipient_amount: 100n,
      reward: 2n,
      insurance: 1n,
      payment_timeout: 300n,
      confirmation_timeout: 900n,
      arbiter: arbiter.publicKey(),
      reward_vault: vault.publicKey(),
      insurance_fund: fund.publicKey(),
    });
    expect(Buffer.from(args[0].external_ref).toString('hex')).toBe(HASH);
  });

  it('builds every other action of the escrow', async () => {
    const calls = {
      paid: described(await settlement.buildMarkFiatSent(ref, account(recipient), HASH)),
      release: described(await settlement.buildRelease(ref, account(depositor))),
      cancel: described(await settlement.buildCancel(ref, account(recipient))),
      expire: described(await settlement.buildExpire(ref)),
      dispute: described(await settlement.buildDispute(ref, account(recipient))),
      paidOut: described(await settlement.buildResolve(ref, 'release')),
      refunded: described(await settlement.buildResolve(ref, 'refund')),
    };
    expect(calls.paid.method).toBe('mark_paid');
    expect(Buffer.from(calls.paid.args[1]).toString('hex')).toBe(HASH);
    expect(calls.release).toEqual({ method: 'release', args: [7n] });
    expect(calls.cancel).toEqual({ method: 'cancel', args: [7n, recipient.publicKey()] });
    expect(calls.expire).toEqual({ method: 'expire', args: [7n] });
    expect(calls.dispute).toEqual({ method: 'dispute', args: [7n, recipient.publicKey()] });
    expect(calls.paidOut).toEqual({ method: 'resolve', args: [7n, true] });
    expect(calls.refunded).toEqual({ method: 'resolve', args: [7n, false] });
  });

  it('fixes the expiry of the authorization to about 60 seconds', async () => {
    const built = await settlement.buildRelease(ref, account(depositor));
    const [entry] = payloadOf(built.payload).auth;
    expect(inspectAuthEntry(entry!)).toMatchObject({
      address: depositor.publicKey(),
      signatureExpirationLedger: LEDGER + 12,
      signed: false,
    });
  });

  it('refuses a signer who does not own the action', async () => {
    await expect(settlement.buildRelease(ref, account(stranger))).rejects.toThrow(
      `release has to be signed by ${depositor.publicKey()}`,
    );
  });

  it('refuses a lock whose authorization is not that lock and its deposit', async () => {
    const elsewhere = transfer(stranger.publicKey(), 103n);
    const deposit = transfer(ESCROW, 103n);
    const forgeries: Record<string, typeof network.forged> = {
      'a transfer to another account': () => [entryFor(depositor, elsewhere)],
      'the deposit to another account': (call) => [entryFor(depositor, call, 5n, [elsewhere])],
      'a larger deposit': (call) => [entryFor(depositor, call, 5n, [transfer(ESCROW, 104n)])],
      'another token': (call) => [
        entryFor(depositor, call, 5n, [transfer(ESCROW, 103n, OTHER_CONTRACT)]),
      ],
      'one more transfer': (call) => [entryFor(depositor, call, 5n, [deposit, elsewhere])],
      'no deposit': (call) => [entryFor(depositor, call)],
      'one more authorization': (call) => [
        entryFor(depositor, call, 5n, [deposit]),
        entryFor(depositor, elsewhere, 6n),
      ],
      'the same authorization twice': (call) => [
        entryFor(depositor, call, 5n, [deposit]),
        entryFor(depositor, call, 6n, [deposit]),
      ],
      'no authorization': () => [],
    };
    for (const [name, forged] of Object.entries(forgeries)) {
      network.forged = forged!;
      await expect(settlement.buildLock(lockInput), name).rejects.toThrow(
        'lock: the network asked',
      );
    }
  });

  it('refuses any other action whose authorization is not that call alone', async () => {
    const other = { hostFunction: invoke(ESCROW, 'release', [nativeToScVal(8n, { type: 'u64' })]) };
    const spend = transfer(stranger.publicKey(), 1n);
    const builds = {
      mark_paid: () => settlement.buildMarkFiatSent(ref, account(recipient), HASH),
      release: () => settlement.buildRelease(ref, account(depositor)),
      cancel: () => settlement.buildCancel(ref, account(recipient)),
      dispute: () => settlement.buildDispute(ref, account(recipient)),
      resolve: () => settlement.buildResolve(ref, 'release'),
      expire: () => settlement.buildExpire(ref),
    };
    for (const [method, build] of Object.entries(builds)) {
      const owner = network.owners[method] ?? depositor;
      for (const forged of [
        () => [entryFor(owner, callOf(other))],
        (call: xdr.InvokeContractArgs) => [entryFor(owner, call, 5n, [spend])],
      ]) {
        network.forged = forged;
        await expect(build(), method).rejects.toThrow(`${method}: the network asked`);
      }
    }
  });

  it('refuses an action the contract refuses, at once', async () => {
    network.refusal = 'HostError: Error(Contract, #6)';
    await expect(settlement.buildExpire(ref)).rejects.toThrow('expire was refused');
    expect(network.simulations).toBe(1);
  });

  it('refuses what does not belong to this network, contract or format', async () => {
    const foreign = { chain: CHAIN, escrowId: `${OTHER_CONTRACT}:7` } as const;
    await expect(settlement.buildExpire(foreign)).rejects.toThrow(TypeError);
    await expect(settlement.buildMarkFiatSent(ref, account(recipient), 'abc')).rejects.toThrow(
      TypeError,
    );
    for (const change of [
      { reward: { units: 2n, decimals: 6 } },
      { externalRef: 'zz' },
      { depositor: `stellar:pubnet:${depositor.publicKey()}` as const },
    ])
      await expect(settlement.buildLock({ ...lockInput, ...change })).rejects.toThrow(TypeError);
  });
});

describe('sponsoring', () => {
  const release = async (signer = depositor) => {
    const built = await settlement.buildRelease(ref, account(depositor));
    return { built, signed: await signStellarTransaction(built, signer) };
  };

  it('pays for a signed action with the sponsor as the only signer of the transaction', async () => {
    const { built, signed } = await release();
    const { signedPayload } = await feeSponsor.sponsor(signed, built);
    const tx = TransactionBuilder.fromXDR(signedPayload, Networks.TESTNET) as Transaction;
    expect(tx.source).toBe(sponsor.publicKey());
    expect(tx.signatures).toHaveLength(1);
    expect(sponsor.verify(tx.hash(), tx.signatures[0]!.signature)).toBe(true);
    const [entry] = (tx.operations[0] as any).auth;
    expect(entry.toXDR('base64')).toBe(payloadOf(signed.signedPayload).auth[0]!.toXDR('base64'));
  });

  it('completes the round trip of an action that its owner signs in a wallet', async () => {
    const owner = createStellarKeyWallet(CHAIN, depositor.secret());
    expect(await owner.account()).toBe(account(depositor));
    const built = await settlement.buildRelease(ref, await owner.account());
    const sponsored = await feeSponsor.sponsor(await owner.signTransaction(built), built);
    await expect(settlement.submit(sponsored)).resolves.toMatchObject({ chain: CHAIN });
    expect(network.sent).toHaveLength(1);

    await expect(owner.signTransaction({ ...built, chain: 'stellar:pubnet' })).rejects.toThrow(
      'This wallet signs for',
    );
  });

  it('sponsors expire without any signature', async () => {
    const built = await settlement.buildExpire(ref);
    const signed = { chain: built.chain, signedPayload: built.payload };
    await expect(feeSponsor.sponsor(signed, built)).resolves.toMatchObject({ chain: CHAIN });
  });

  it('lets the sponsor open a dispute, the only action it can be the caller of', async () => {
    network.owners.dispute = sponsor;
    const built = await settlement.buildDispute(ref, account(sponsor));
    const signed = { chain: built.chain, signedPayload: built.payload };
    await expect(feeSponsor.sponsor(signed, built)).resolves.toMatchObject({ chain: CHAIN });

    network.owners.release = sponsor;
    await expect(settlement.buildRelease(ref, account(sponsor))).rejects.toThrow('fee sponsor');
  });

  it('rejects anything that differs from what was built', async () => {
    const { built, signed } = await release();
    const [entry] = payloadOf(signed.signedPayload).auth;
    const id = (value: bigint) => nativeToScVal(value, { type: 'u64' });
    const longer = await signStellarTransaction(
      {
        ...built,
        payload: (() => {
          const { hostFunction, auth } = payloadOf(built.payload);
          const { address: owner, nonce, signature } = (auth[0]!.credentials as any).address;
          return new xdr.InvokeHostFunctionOp({
            hostFunction,
            auth: [
              new xdr.SorobanAuthorizationEntry({
                rootInvocation: auth[0]!.rootInvocation,
                credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
                  new xdr.SorobanAddressCredentials({
                    address: owner,
                    nonce,
                    signature,
                    signatureExpirationLedger: LEDGER + 5000,
                  }),
                ),
              }),
            ],
          }).toXDR('base64');
        })(),
      },
      depositor,
    );
    const otherNonce = entryFor(depositor, callOf(payloadOf(built.payload)), 6n);
    const cases = {
      'another order': edited(signed, { hostFunction: invoke(ESCROW, 'release', [id(8n)]) }),
      'another action': edited(signed, { hostFunction: invoke(ESCROW, 'expire', [id(7n)]) }),
      'another contract': edited(signed, {
        hostFunction: invoke(OTHER_CONTRACT, 'release', [id(7n)]),
      }),
      'a later expiry': longer,
      'another authorization': edited(signed, { auth: [otherNonce] }),
      'one more authorization': edited(signed, { auth: [entry, entry] }),
      'no authorization': edited(signed, { auth: [] }),
      garbage: { ...signed, signedPayload: 'AAAA' },
      nothing: { ...signed, signedPayload: undefined as never },
      'another network': { ...signed, chain: 'stellar:pubnet' as const },
    };
    const before = network.simulations;
    for (const [name, candidate] of Object.entries(cases))
      await expect(feeSponsor.sponsor(candidate, built), name).rejects.toThrow(
        SponsorRejectedError,
      );
    expect(network.simulations).toBe(before);
  });

  it('rejects delegated credentials and oversized payloads before it asks the network', async () => {
    const { built, signed } = await release();
    const [entry] = payloadOf(signed.signedPayload).auth;
    const { address: addressCredentials } = entry!.credentials as xdr.SorobanCredentialsAddress;
    const withCredentials = (credentials: xdr.SorobanCredentials) =>
      edited(signed, {
        auth: [
          new xdr.SorobanAuthorizationEntry({ credentials, rootInvocation: entry!.rootInvocation }),
        ],
      });
    const { address: owner, nonce, signatureExpirationLedger } = addressCredentials;
    const candidates = [
      withCredentials(
        xdr.SorobanCredentials.sorobanCredentialsAddressWithDelegates(
          new xdr.SorobanAddressCredentialsWithDelegates({ addressCredentials, delegates: [] }),
        ),
      ),
      withCredentials(
        xdr.SorobanCredentials.sorobanCredentialsAddress(
          new xdr.SorobanAddressCredentials({
            address: owner,
            nonce,
            signatureExpirationLedger,
            signature: nativeToScVal(new Uint8Array(100_000)),
          }),
        ),
      ),
    ];
    const before = network.simulations;
    for (const candidate of candidates)
      await expect(feeSponsor.sponsor(candidate, built)).rejects.toThrow(SponsorRejectedError);
    expect(network.simulations).toBe(before);
  });

  it('rejects an action that nobody signed', async () => {
    const { built } = await release();
    const unsigned = { chain: built.chain, signedPayload: built.payload };
    await expect(feeSponsor.sponsor(unsigned, built)).rejects.toThrow('not signed');
  });

  it('pays only for order actions of its own escrow, even if they were built', async () => {
    for (const hostFunction of [
      invoke(OTHER_CONTRACT, 'release', []),
      invoke(ESCROW, 'set_paused', []),
    ]) {
      const payload = new xdr.InvokeHostFunctionOp({ hostFunction, auth: [] }).toXDR('base64');
      const signed = { chain: CHAIN, signedPayload: payload } as const;
      await expect(feeSponsor.sponsor(signed, { chain: CHAIN, payload })).rejects.toThrow(
        SponsorRejectedError,
      );
    }
  });

  it('never approves an authorization that acts for the sponsor', async () => {
    const call = callOf(
      payloadOf((await settlement.buildRelease(ref, account(depositor))).payload),
    );
    for (const entry of [entryFor(null, call), entryFor(sponsor, call)]) {
      const payload = new xdr.InvokeHostFunctionOp({
        hostFunction: invoke(ESCROW, 'release', call.args),
        auth: [entry],
      }).toXDR('base64');
      const built = { chain: CHAIN, payload } as const;
      await expect(
        feeSponsor.sponsor({ chain: CHAIN, signedPayload: payload }, built),
      ).rejects.toThrow('fee sponsor');
    }
    // A dispute approves the dispute and nothing below it.
    const dispute = new xdr.InvokeContractArgs({
      contractAddress: new Address(ESCROW).toScAddress(),
      functionName: 'dispute',
      args: [nativeToScVal(7n, { type: 'u64' }), address(sponsor)],
    });
    const nested = new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
      rootInvocation: new xdr.SorobanAuthorizedInvocation({
        function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(dispute),
        subInvocations: [entryFor(null, call).rootInvocation],
      }),
    });
    for (const entry of [nested, entryFor(null, call)]) {
      const payload = new xdr.InvokeHostFunctionOp({
        hostFunction: xdr.HostFunction.hostFunctionTypeInvokeContract(dispute),
        auth: [entry],
      }).toXDR('base64');
      await expect(
        feeSponsor.sponsor({ chain: CHAIN, signedPayload: payload }, { chain: CHAIN, payload }),
      ).rejects.toThrow('fee sponsor');
    }
  });

  it('rejects an authorization that the simulation added', async () => {
    const { built, signed } = await release();
    network.extraAuth = [entryFor(null, callOf(payloadOf(built.payload)))];
    const expire = await settlement.buildCancel(ref, account(recipient));
    const { signedPayload } = await signStellarTransaction(expire, recipient);
    // The SDK keeps the authorizations that were sent, so only a call sent without any can receive one.
    await expect(feeSponsor.sponsor(signed, built)).resolves.toBeDefined();
    await expect(
      feeSponsor.sponsor({ chain: CHAIN, signedPayload }, expire),
    ).resolves.toBeDefined();
    const bare = new xdr.InvokeHostFunctionOp({
      hostFunction: invoke(ESCROW, 'expire', [nativeToScVal(7n, { type: 'u64' })]),
      auth: [],
    }).toXDR('base64');
    await expect(
      feeSponsor.sponsor({ chain: CHAIN, signedPayload: bare }, { chain: CHAIN, payload: bare }),
    ).rejects.toThrow('did not sign');
  });

  it('does not pay for an action that fails in the simulation, and does not repeat it', async () => {
    const { built, signed } = await release();
    network.refusal = 'HostError: Error(Auth, InvalidAction)';
    const before = network.simulations;
    await expect(feeSponsor.sponsor(signed, built)).rejects.toThrow(SponsorRejectedError);
    expect(network.simulations).toBe(before + 1);
    expect(network.sent).toHaveLength(0);
  });

  it('does not sign a fee above its maximum', async () => {
    const { built, signed } = await release();
    // 10,000 stroops to be included in a ledger, plus the resources.
    const limited = (maxFeeStroops: number) =>
      createStellarFeeSponsor({ ...config, ...timing, secret: sponsor.secret(), maxFeeStroops });
    await expect(limited(11_000).sponsor(signed, built)).resolves.toBeDefined();
    await expect(limited(10_999).sponsor(signed, built)).rejects.toThrow(
      'its fee of 11000 stroops is above the maximum of 10999',
    );
    await expect(limited(10_999).sponsor(signed, built)).rejects.toThrow(SponsorRejectedError);

    // Without a setting, 12 XLM.
    network.resourceFee = '119990000';
    await expect(feeSponsor.sponsor(signed, built)).resolves.toBeDefined();
    network.resourceFee = '119990001';
    await expect(feeSponsor.sponsor(signed, built)).rejects.toThrow('above the maximum');
    for (const invalid of [0, -1, 1.5, Number.NaN])
      expect(() => limited(invalid)).toThrow(TypeError);
  });

  it('accepts an adapter whose sponsor takes only the signed payload', () => {
    const single: FeeSponsorPort = { chain: CHAIN, sponsor: async (signed) => signed };
    expect(single.sponsor).toHaveLength(1);
  });
});

describe('resolving with several signers', () => {
  const signers = [Keypair.random(), Keypair.random()] as const;
  const signersOf = (tx: SignedTx) => {
    const { signature } = (payloadOf(tx.signedPayload).auth[0]!.credentials as any).value;
    return scValToNative(signature).map((item: any) =>
      Buffer.from(item.public_key).toString('hex'),
    );
  };
  const resolved = async (outcome: 'release' | 'refund' = 'release') => {
    const built = await settlement.buildResolve(ref, outcome);
    const signed = await Promise.all(signers.map((key) => signStellarTransaction(built, key)));
    return { built, signed };
  };

  it('reads what a signer approves from the payload', async () => {
    const { built } = await resolved('refund');
    expect(readStellarResolution(built)).toEqual({
      escrowId: ref.escrowId,
      outcome: 'refund',
      arbiter: arbiter.publicKey(),
      validUntilLedger: LEDGER + 12,
    });
    expect(readStellarResolution((await resolved()).built).outcome).toBe('release');
  });

  it('refuses to read anything that is not a resolution alone', async () => {
    const { built } = await resolved();
    const release = await settlement.buildRelease(ref, account(depositor));
    const { hostFunction } = payloadOf(built.payload);
    const call = callOf({ hostFunction });
    const other = invoke(ESCROW, 'resolve', [
      nativeToScVal(8n, { type: 'u64' }),
      nativeToScVal(true),
    ]);
    const withAuth = (auth: xdr.SorobanAuthorizationEntry[]) =>
      new xdr.InvokeHostFunctionOp({ hostFunction, auth }).toXDR('base64');
    for (const payload of [
      release.payload,
      'AAAA',
      withAuth([]),
      withAuth([entryFor(arbiter, call), entryFor(arbiter, call, 6n)]),
      withAuth([entryFor(null, call)]),
      withAuth([entryFor(arbiter, callOf({ hostFunction: other }))]),
      withAuth([entryFor(arbiter, call, 5n, [transfer(stranger.publicKey(), 1n)])]),
    ])
      expect(() => readStellarResolution({ chain: CHAIN, payload })).toThrow(TypeError);
  });

  it('joins the signatures in the order the network asks for, and the sponsor accepts them', async () => {
    const { built, signed } = await resolved();
    const keys = signers.map((key) => Buffer.from(key.rawPublicKey()).toString('hex')).sort();
    for (const files of [signed, [...signed].reverse()]) {
      const combined = combineStellarResolution(built, files, 2);
      expect(signersOf(combined)).toEqual(keys);
      const sponsored = await feeSponsor.sponsor(combined, built);
      const { txHash } = await settlement.submit(sponsored);
      expect(stellarTransactionHash(sponsored)).toBe(txHash);
    }
  });

  it('signs only the escrow and the outcome that the signer decided', async () => {
    const { built, signed } = await resolved('refund');
    const [first] = signers;
    const sign = (escrowId: string, outcome: string) =>
      signStellarResolution(built, { escrowId, outcome }, first.secret());
    await expect(sign(ref.escrowId, 'release')).rejects.toThrow('would refund escrow');
    await expect(sign(`${ESCROW}:8`, 'refund')).rejects.toThrow('not what you decided');
    const answer = await sign(ref.escrowId, 'refund');
    expect(answer.signer).toBe(first.publicKey());
    expect(answer.signed).toEqual(signed[0]);
  });

  it('refuses too few signers, and signatures that are not for this resolution', async () => {
    const { built, signed } = await resolved();
    const combine = (files: SignedTx[]) => () => combineStellarResolution(built, files, 2);
    expect(combine([])).toThrow('has 0');
    expect(combine([signed[0]!])).toThrow('has 1');
    expect(combine([signed[0]!, signed[0]!])).toThrow('has 1');
    expect(combine([signed[0]!, { chain: CHAIN, signedPayload: built.payload }])).toThrow(
      'no signature',
    );
    expect(combine([signed[0]!, (await resolved('refund')).signed[1]!])).toThrow(
      'not for this resolution',
    );
    // A signature of another payload, moved into this one.
    const { hostFunction, auth } = payloadOf(signed[1]!.signedPayload);
    const {
      address: owner,
      nonce,
      signatureExpirationLedger,
    } = (auth[0]!.credentials as any).value;
    const foreign = payloadOf((await resolved('refund')).signed[1]!.signedPayload).auth[0]!;
    const forged = edited(signed[1]!, {
      hostFunction,
      auth: [
        new xdr.SorobanAuthorizationEntry({
          rootInvocation: auth[0]!.rootInvocation,
          credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
            new xdr.SorobanAddressCredentials({
              address: owner,
              nonce,
              signatureExpirationLedger,
              signature: (foreign.credentials as any).value.signature,
            }),
          ),
        }),
      ],
    });
    expect(combine([signed[0]!, forged])).toThrow('is not valid');
  });
});

describe('submitting', () => {
  const sponsored = async () => {
    const built = await settlement.buildRelease(ref, account(depositor));
    const signed = await signStellarTransaction(built, depositor);
    return { built, signed, tx: await feeSponsor.sponsor(signed, built) };
  };

  it('returns the hash of the transaction', async () => {
    const { tx } = await sponsored();
    const { chain, txHash } = await settlement.submit(tx);
    expect(chain).toBe(CHAIN);
    expect(txHash).toBe(Buffer.from(network.sent[0]!.hash()).toString('hex'));
  });

  it('can be sponsored again with the same authorization after it failed', async () => {
    const { built, signed, tx } = await sponsored();
    network.results = ['FAILED'];
    await expect(settlement.submit(tx)).rejects.toThrow(TransactionFailedError);
    const again = await feeSponsor.sponsor(signed, built);
    await expect(settlement.submit(again)).resolves.toMatchObject({ chain: CHAIN });
    expect(network.sent[1]!.sequence).not.toBe(network.sent[0]!.sequence);
  });

  it('fails the second of two transactions sponsored at once, which can be sponsored again', async () => {
    const [first, second] = [await sponsored(), await sponsored()];
    await settlement.submit(first.tx);
    await expect(settlement.submit(second.tx)).rejects.toMatchObject({
      name: 'TransactionFailedError',
      canSponsorAgain: true,
    });
    const again = await feeSponsor.sponsor(second.signed, second.built);
    await expect(settlement.submit(again)).resolves.toMatchObject({ chain: CHAIN });
  });

  it('tells after a failure whether the owner has to sign again', async () => {
    const latest = vi.mocked(rpc.Server.prototype.getLatestLedger);
    const failAt = async (ledger: number, tx: SignedTx) => {
      network.results = ['FAILED'];
      latest.mockResolvedValue({ sequence: ledger } as never);
      const error: unknown = await settlement.submit(tx).catch((e: unknown) => e);
      latest.mockResolvedValue({ sequence: LEDGER } as never);
      expect(error).toBeInstanceOf(TransactionFailedError);
      return (error as TransactionFailedError).canSponsorAgain;
    };
    // The authorization expires at LEDGER + 12, and another transaction lands in the next ledger at the earliest.
    expect(await failAt(LEDGER + 10, (await sponsored()).tx)).toBe(true);
    expect(await failAt(LEDGER + 11, (await sponsored()).tx)).toBe(false);
    const built = await settlement.buildExpire(ref);
    const unsigned = await feeSponsor.sponsor(
      { chain: CHAIN, signedPayload: built.payload },
      built,
    );
    expect(await failAt(LEDGER + 5000, unsigned)).toBe(true);
  });

  it('tells when the result is unknown', async () => {
    const { tx } = await sponsored();
    network.results = Array<string>(200).fill('NOT_FOUND');
    await expect(settlement.submit(tx)).rejects.toThrow(TransactionUnknownError);
  });

  it('refuses a payload that is not a transaction of this network', async () => {
    const { tx, signed } = await sponsored();
    await expect(settlement.submit(signed)).rejects.toThrow(TypeError);
    await expect(settlement.submit({ ...tx, chain: 'stellar:pubnet' })).rejects.toThrow(TypeError);
    const transaction = (source: Keypair, operation: xdr.Operation, signer?: Keypair) => {
      const other = new TransactionBuilder(new Account(source.publicKey(), '1'), {
        fee: '100',
        networkPassphrase: Networks.TESTNET,
      })
        .addOperation(operation)
        .setTimeout(30)
        .build();
      if (signer) other.sign(signer);
      return { chain: CHAIN, signedPayload: other.toXDR() } as const;
    };
    const expire = Operation.invokeHostFunction({
      func: invoke(ESCROW, 'expire', [nativeToScVal(7n, { type: 'u64' })]),
      auth: [],
    });
    const upload = Operation.uploadContractWasm({ wasm: new Uint8Array([0]) });
    const payment = Operation.payment({
      destination: stranger.publicKey(),
      asset: Asset.native(),
      amount: '1',
    });
    for (const candidate of [
      transaction(stranger, expire, stranger),
      transaction(sponsor, expire),
      transaction(sponsor, expire, stranger),
      transaction(sponsor, payment, sponsor),
      transaction(sponsor, upload, sponsor),
    ])
      await expect(settlement.submit(candidate)).rejects.toThrow(TypeError);
    expect(network.sent).toHaveLength(0);
  });
});

describe('the wallet of a key', () => {
  it('signs in to the API, but not with the challenge of another account', async () => {
    const auth = createStellarWalletAuth({
      chain: CHAIN,
      serverSecret: undefined,
      homeDomain: 'localhost',
    });
    const owner = createStellarKeyWallet(CHAIN, depositor.secret());
    const challenge = await auth.createChallenge(account(depositor));
    expect(await auth.verifyChallenge(await owner.signMessage(challenge))).toBe(account(depositor));
    await expect(owner.signMessage(await auth.createChallenge(account(recipient)))).rejects.toThrow(
      'another account',
    );
  });
});
