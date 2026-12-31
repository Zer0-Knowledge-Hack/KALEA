import type { ChainId } from '@kalea/shared';
import {
  KALEA_ESCROW_PROGRAM_ADDRESS,
  KaleaEscrowInstruction,
  Status,
  getExpireInstructionAsync,
} from '@kalea/escrow-solana-client';
import {
  SponsorRejectedError,
  TransactionFailedError,
  TransactionUnknownError,
  type LockEscrowInput,
} from '@kalea/settlement';
import {
  AccountRole,
  SOLANA_ERROR__JSON_RPC__SERVER_ERROR_SEND_TRANSACTION_PREFLIGHT_FAILURE,
  SolanaError,
  address,
  createNoopSigner,
  getAddressEncoder,
  getBase64Encoder,
  getSignatureFromTransaction,
  getTransactionDecoder,
  type Address,
} from '@solana/kit';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
  findAssociatedTokenAddress,
  SOLANA_CHAIN,
  SYSTEM_PROGRAM_ADDRESS,
  TOKEN_PROGRAM_ADDRESS,
  toAccountRef,
} from './accounts.ts';
import { createSolanaSettlement, findEscrowRef } from './settlement.ts';
import {
  EXTERNAL_REF,
  configAccount,
  decodePayload,
  fixture,
  orderAccount,
  rpcWith,
  signPayload,
  type FakeRpcState,
  type Fixture,
} from './testing.ts';

let f: Fixture;
beforeAll(async () => {
  f = await fixture();
});

const usdc = (units: bigint) => ({ units, decimals: 6 });
const cursor = { load: async () => null, save: async () => {} };

function adapter(rpc = rpcWith(f).rpc) {
  return createSolanaSettlement({ rpc, feePayer: f.sponsor.address, cursor });
}

function lockInput(overrides: Partial<LockEscrowInput> = {}): LockEscrowInput {
  return {
    depositor: toAccountRef(f.depositor.address),
    recipient: toAccountRef(f.recipient.address),
    merchant: toAccountRef(f.depositor.address),
    recipientAmount: usdc(1_000_000n),
    reward: usdc(15_000n),
    insurance: usdc(1_000n),
    paymentTimeoutSecs: 3600,
    confirmationTimeoutSecs: 7200,
    externalRef: EXTERNAL_REF,
    ...overrides,
  };
}

const callerOf = (ix: { accounts: object }) =>
  (ix.accounts as { caller?: { address: string } }).caller?.address;

const escrow = () => ({ chain: SOLANA_CHAIN as ChainId, escrowId: f.order });

const inStatus = (status: Status) => rpcWith(f, [[f.order, orderAccount(f, { status })]]).rpc;

describe('buildLock', () => {
  it('builds an unsigned lock paid by the sponsor and signed by the depositor', async () => {
    const unsigned = await adapter().buildLock(lockInput());
    expect(unsigned.chain).toBe(SOLANA_CHAIN);
    const { tx, message, instructions, escrow: ix } = decodePayload(unsigned.payload);

    expect(message.feePayer.address).toBe(f.sponsor.address);
    expect(Object.keys(tx.signatures).sort()).toEqual(
      [f.sponsor.address, f.depositor.address].sort(),
    );
    expect(Object.values(tx.signatures).every((s) => s === null)).toBe(true);
    expect(instructions).toHaveLength(1);
    expect(ix.instructionType).toBe(KaleaEscrowInstruction.Lock);
    if (ix.instructionType !== KaleaEscrowInstruction.Lock) return;
    expect(ix.accounts.depositor.address).toBe(f.depositor.address);
    expect(ix.accounts.order.address).toBe(f.order);
    expect(ix.accounts.mint.address).toBe(f.mint);
    expect(ix.accounts.depositorToken.address).toBe(
      await findAssociatedTokenAddress(f.depositor.address, f.mint),
    );
    expect(ix.data).toMatchObject({
      recipient: f.recipient.address,
      merchant: f.depositor.address,
      recipientAmount: 1_000_000n,
      reward: 15_000n,
      insurance: 1_000n,
      paymentTimeout: 3600n,
      confirmationTimeout: 7200n,
    });
    expect(Buffer.from(ix.data.externalRef).toString('hex')).toBe(EXTERNAL_REF);
  });

  it('derives the same escrow reference as the lock', async () => {
    expect(await findEscrowRef(toAccountRef(f.depositor.address), EXTERNAL_REF)).toEqual(escrow());
  });

  it.each([
    ['an account on another chain', () => ({ depositor: `stellar:testnet:${'G'.repeat(56)}` })],
    ['7-decimal amounts', () => ({ recipientAmount: { units: 1n, decimals: 7 } })],
    ['amounts above u64', () => ({ reward: usdc(2n ** 64n) })],
    ['a merchant that is not a party', () => ({ merchant: toAccountRef(f.outsider.address) })],
    ['a short external reference', () => ({ externalRef: 'ab' })],
    ['a timeout under 60 s', () => ({ paymentTimeoutSecs: 59 })],
    ['a timeout over 7 days', () => ({ confirmationTimeoutSecs: 7 * 24 * 3600 + 1 })],
  ] as [string, () => Partial<LockEscrowInput>][])('rejects %s', async (_, overrides) => {
    await expect(adapter().buildLock(lockInput(overrides()))).rejects.toThrow();
  });

  it('refuses whatever the program refuses in simulation', async () => {
    const { rpc, state } = rpcWith(f);
    state.simulationError = { InstructionError: [0, { Custom: 6005 }] };
    await expect(adapter(rpc).buildLock(lockInput())).rejects.toThrow(/refused/);
    await expect(adapter(rpc).buildExpire(escrow())).rejects.toThrow(/refused/);
  });

  it('includes the simulation error in the refusal', async () => {
    const { rpc, state } = rpcWith(f);
    state.simulationError = { InstructionError: [0, { Custom: 6005n }] };
    await expect(adapter(rpc).buildLock(lockInput())).rejects.toThrow(/refused.*"Custom":6005/);
  });

  it('does not take a simulation that could not run for a refusal', async () => {
    const { rpc, state } = rpcWith(f);
    state.simulationError = 'BlockhashNotFound';
    const error = await adapter(rpc)
      .buildLock(lockInput())
      .catch((e: Error) => e);
    expect((error as Error).message).toBe('The simulation could not run: "BlockhashNotFound"');
  });

  it('refuses to build while the escrow is paused', async () => {
    const { rpc } = rpcWith(f, [[f.config, configAccount(f, { paused: true })]]);
    await expect(adapter(rpc).buildLock(lockInput())).rejects.toThrow(/paused/);
  });

  it('rejects a config account the program does not own', async () => {
    const { rpc } = rpcWith(f, [[f.config, { ...configAccount(f), owner: f.mint }]]);
    await expect(adapter(rpc).buildLock(lockInput())).rejects.toThrow(/not owned/);
  });
});

describe('settlement transactions', () => {
  it('release creates the recipient token account if needed and pays the split', async () => {
    const unsigned = await adapter(inStatus(Status.FiatSent)).buildRelease(
      escrow(),
      toAccountRef(f.depositor.address),
    );
    const { instructions, escrow: ix } = decodePayload(unsigned.payload);
    const recipientToken = await findAssociatedTokenAddress(f.recipient.address, f.mint);

    expect(instructions).toHaveLength(2);
    expect(instructions[0]!.programAddress).toBe(ASSOCIATED_TOKEN_PROGRAM_ADDRESS);
    expect(instructions[0]!.accounts!.map((a) => a.address).slice(0, 4)).toEqual([
      f.sponsor.address,
      recipientToken,
      f.recipient.address,
      f.mint,
    ]);
    expect(ix.instructionType).toBe(KaleaEscrowInstruction.Release);
    if (ix.instructionType !== KaleaEscrowInstruction.Release) return;
    expect(ix.accounts.caller.address).toBe(f.depositor.address);
    expect(ix.accounts.depositor.address).toBe(f.depositor.address);
    expect(ix.accounts.recipientToken.address).toBe(recipientToken);
    expect(ix.accounts.rewardVault.address).toBe(f.rewardVault);
    expect(ix.accounts.insuranceFund.address).toBe(f.insuranceFund);
  });

  it.each(['release', 'resolve'] as const)(
    '%s pays the accounts fixed at lock, even after the config changed',
    async (action) => {
      const changed = { rewardVault: f.outsider.address, insuranceFund: f.outsider.address };
      const status = action === 'release' ? Status.FiatSent : Status.Disputed;
      const { rpc } = rpcWith(f, [
        [f.config, configAccount(f, changed)],
        [f.order, orderAccount(f, { status })],
      ]);
      const port = adapter(rpc);
      const { payload } = await (action === 'release'
        ? port.buildRelease(escrow(), toAccountRef(f.depositor.address))
        : port.buildResolve(escrow(), 'release'));
      const { escrow: ix } = decodePayload(payload);
      expect(ix.accounts).toMatchObject({
        rewardVault: { address: f.rewardVault },
        insuranceFund: { address: f.insuranceFund },
      });
    },
  );

  it('mark_paid carries the evidence hash', async () => {
    const evidence = 'cd'.repeat(32);
    const unsigned = await adapter().buildMarkFiatSent(
      escrow(),
      toAccountRef(f.recipient.address),
      evidence,
    );
    const { escrow: ix } = decodePayload(unsigned.payload);
    expect(ix.instructionType).toBe(KaleaEscrowInstruction.MarkPaid);
    if (ix.instructionType !== KaleaEscrowInstruction.MarkPaid) return;
    expect(ix.accounts.recipient.address).toBe(f.recipient.address);
    expect(Buffer.from(ix.data.evidence).toString('hex')).toBe(evidence);
  });

  it('cancel refunds to the depositor token account', async () => {
    const unsigned = await adapter().buildCancel(escrow(), toAccountRef(f.recipient.address));
    const { escrow: ix } = decodePayload(unsigned.payload);
    expect(ix.instructionType).toBe(KaleaEscrowInstruction.Cancel);
    if (ix.instructionType !== KaleaEscrowInstruction.Cancel) return;
    expect(ix.accounts.caller.address).toBe(f.recipient.address);
    expect(ix.accounts.depositorToken.address).toBe(
      await findAssociatedTokenAddress(f.depositor.address, f.mint),
    );
  });

  it('expire is called by the fee payer, which the program only reads', async () => {
    const { escrow: ix } = decodePayload((await adapter().buildExpire(escrow())).payload);
    expect(ix.instructionType).toBe(KaleaEscrowInstruction.Expire);
    expect(callerOf(ix)).toBe(f.sponsor.address);
    // The program declares the caller without `mut`, so it can never debit the sponsor.
    const instruction = await getExpireInstructionAsync({
      caller: createNoopSigner(f.sponsor.address),
      mint: f.mint,
      order: f.order,
      depositor: f.depositor.address,
      depositorToken: f.rewardVault,
    });
    expect(instruction.accounts[0].role).toBe(AccountRole.READONLY_SIGNER);
  });

  it.each([
    ['release', KaleaEscrowInstruction.ResolveRelease],
    ['refund', KaleaEscrowInstruction.ResolveRefund],
  ] as const)('resolve %s is signed by the configured arbiter', async (outcome, type) => {
    const unsigned = await adapter(inStatus(Status.Disputed)).buildResolve(escrow(), outcome);
    const { escrow: ix } = decodePayload(unsigned.payload);
    expect(ix.instructionType).toBe(type);
    expect(callerOf(ix)).toBe(f.arbiter.address);
  });

  it.each([
    [
      'mark_paid by the depositor',
      (a: ReturnType<typeof adapter>) =>
        a.buildMarkFiatSent(escrow(), toAccountRef(f.depositor.address), EXTERNAL_REF),
    ],
    [
      'cancel by the depositor',
      (a: ReturnType<typeof adapter>) => a.buildCancel(escrow(), toAccountRef(f.depositor.address)),
    ],
    [
      'dispute before fiat is sent',
      (a: ReturnType<typeof adapter>) =>
        a.buildDispute(escrow(), toAccountRef(f.recipient.address)),
    ],
  ])('refuses %s, which the program would reject', async (_, build) => {
    await expect(build(adapter())).rejects.toThrow(/Only/);
  });

  it('refuses mark_paid once the fiat is marked sent', async () => {
    const { rpc } = rpcWith(f, [[f.order, orderAccount(f, { status: Status.FiatSent })]]);
    await expect(
      adapter(rpc).buildMarkFiatSent(escrow(), toAccountRef(f.recipient.address), EXTERNAL_REF),
    ).rejects.toThrow(/not locked/);
  });

  it('refuses a release by anyone but the depositor, or before the fiat is sent', async () => {
    await expect(
      adapter(inStatus(Status.FiatSent)).buildRelease(escrow(), toAccountRef(f.recipient.address)),
    ).rejects.toThrow(/Only the depositor/);
    await expect(
      adapter().buildRelease(escrow(), toAccountRef(f.depositor.address)),
    ).rejects.toThrow(/not marked/);
  });

  it('tells a refusal of the network from a wrong signer and from an outage', async () => {
    const depositor = toAccountRef(f.depositor.address);
    const recipient = toAccountRef(f.recipient.address);
    const paused = rpcWith(f, [[f.config, configAccount(f, { paused: true })]]);
    const failing = rpcWith(f);
    failing.state.simulationError = { InstructionError: [0, { Custom: 6005 }] };
    const behind = rpcWith(f);
    behind.state.simulationError = 'BlockhashNotFound';
    const sent = adapter(inStatus(Status.FiatSent));

    await expect(adapter(paused.rpc).buildLock(lockInput())).rejects.toMatchObject({
      name: 'ActionRefusedError',
      action: 'lock',
    });
    await expect(adapter(failing.rpc).buildLock(lockInput())).rejects.toMatchObject({
      name: 'ActionRefusedError',
      reason: expect.stringContaining('6005'),
    });
    for (const [action, refused] of [
      ['release', () => adapter().buildRelease(escrow(), depositor)],
      ['dispute', () => adapter().buildDispute(escrow(), recipient)],
      ['mark_paid', () => sent.buildMarkFiatSent(escrow(), recipient, EXTERNAL_REF)],
      ['cancel', () => sent.buildCancel(escrow(), recipient)],
    ] as const)
      await expect(refused()).rejects.toMatchObject({ name: 'ActionRefusedError', action });

    for (const other of [
      () => sent.buildRelease(escrow(), recipient),
      () => adapter(behind.rpc).buildLock(lockInput()),
    ])
      await expect(other()).rejects.toMatchObject({ name: 'Error' });
  });

  it('fails clearly when the escrow does not exist', async () => {
    const missing = { chain: SOLANA_CHAIN as ChainId, escrowId: f.mint };
    await expect(
      adapter().buildDispute(missing, toAccountRef(f.recipient.address)),
    ).rejects.toThrow(/not found/);
  });
});

describe('getEscrow', () => {
  it.each([
    [Status.EscrowLocked, 'escrow_locked'],
    [Status.FiatSent, 'fiat_sent'],
    [Status.Disputed, 'disputed'],
    [Status.Released, 'released'],
    [Status.Cancelled, 'cancelled'],
    [Status.Expired, 'expired'],
  ] as const)('maps on-chain status %s to %s', async (status, expected) => {
    const { rpc } = rpcWith(f, [[f.order, orderAccount(f, { status })]]);
    expect(await adapter(rpc).getEscrow(escrow())).toEqual({
      ref: escrow(),
      externalRef: EXTERNAL_REF,
      status: expected,
      depositor: toAccountRef(f.depositor.address),
      recipient: toAccountRef(f.recipient.address),
      merchant: toAccountRef(f.depositor.address),
      recipientAmount: usdc(1_000_000n),
      reward: usdc(15_000n),
      insurance: usdc(1_000n),
      paymentDeadline: '1970-01-01T00:16:40.000Z',
      confirmationTimeoutSecs: 3600,
    });
  });

  it('finds an escrow by depositor and reference', async () => {
    const found = await adapter().findEscrow(toAccountRef(f.depositor.address), EXTERNAL_REF);
    expect(found?.ref).toEqual(escrow());
    expect(
      await adapter().findEscrow(toAccountRef(f.depositor.address), 'cd'.repeat(32)),
    ).toBeNull();
  });

  it('returns null for a missing escrow', async () => {
    expect(
      await adapter().getEscrow({ chain: SOLANA_CHAIN as ChainId, escrowId: f.mint }),
    ).toBeNull();
  });

  it('rejects an account the program does not own', async () => {
    const { rpc } = rpcWith(f, [[f.order, { ...orderAccount(f), owner: f.mint }]]);
    await expect(adapter(rpc).getEscrow(escrow())).rejects.toThrow(/not owned/);
  });

  it('rejects escrows of other chains', async () => {
    await expect(
      adapter().getEscrow({ chain: 'stellar:testnet', escrowId: f.order }),
    ).rejects.toThrow();
  });
});

describe('canReceive', () => {
  async function withTokenAccount(
    fields: { owner?: Address; amount?: bigint; state?: number } = {},
  ) {
    const ata = await findAssociatedTokenAddress(f.recipient.address, f.mint);
    const data = new Uint8Array(165);
    data.set(getAddressEncoder().encode(f.mint), 0);
    data.set(getAddressEncoder().encode(fields.owner ?? f.recipient.address), 32);
    new DataView(data.buffer).setBigUint64(64, fields.amount ?? 0n, true);
    data[108] = fields.state ?? 1;
    return adapter(rpcWith(f, [[ata, { owner: TOKEN_PROGRAM_ADDRESS, data }]]).rpc);
  }
  const account = () => toAccountRef(f.recipient.address);

  it('accepts an account with no token account yet, which the settlement creates', async () => {
    expect(await adapter().canReceive(account(), usdc(1n))).toBe(true);
    expect(await (await withTokenAccount()).canReceive(account(), usdc(1n))).toBe(true);
  });

  it('accepts a token account address that only holds SOL', async () => {
    const ata = await findAssociatedTokenAddress(f.recipient.address, f.mint);
    const funded = { owner: SYSTEM_PROGRAM_ADDRESS, data: new Uint8Array(0) };
    const { rpc } = rpcWith(f, [[ata, funded]]);
    expect(await adapter(rpc).canReceive(account(), usdc(1n))).toBe(true);
  });

  it.each([
    ['frozen', () => ({ state: 2 })],
    ['owned by someone else', () => ({ owner: f.outsider.address })],
    ['without room for the amount', () => ({ amount: 2n ** 64n - 1n })],
  ])('refuses a token account that is %s', async (_, fields) => {
    expect(await (await withTokenAccount(fields())).canReceive(account(), usdc(1n))).toBe(false);
  });
});

describe('submit', () => {
  async function signedExpire() {
    const payload = (await adapter().buildExpire(escrow())).payload;
    return { chain: SOLANA_CHAIN as ChainId, signedPayload: await signPayload(payload, f.sponsor) };
  }

  function submitter(state: Partial<FakeRpcState>) {
    const fake = rpcWith(f);
    Object.assign(fake.state, state);
    return {
      ...fake,
      settlement: createSolanaSettlement({
        rpc: fake.rpc,
        feePayer: f.sponsor.address,
        cursor,
        retryDelayMs: 0,
        resultTimeoutMs: 20,
      }),
    };
  }

  const preflightFailure = () =>
    new SolanaError(SOLANA_ERROR__JSON_RPC__SERVER_ERROR_SEND_TRANSACTION_PREFLIGHT_FAILURE, {
      accounts: null,
      logs: null,
      returnData: null,
      unitsConsumed: 0n,
    } as never);

  const confirmed = { err: null, confirmationStatus: 'confirmed' };

  it('sends the signed payload and returns its signature once confirmed', async () => {
    const signed = await signedExpire();
    const { settlement, state } = submitter({ sentStatus: confirmed });
    const ref = await settlement.submit(signed);
    expect(state.sent).toEqual([signed.signedPayload]);
    const tx = getTransactionDecoder().decode(getBase64Encoder().encode(signed.signedPayload));
    expect(ref).toEqual({ chain: SOLANA_CHAIN, txHash: getSignatureFromTransaction(tx) });
  });

  it('sends nothing the sponsor would not sign', async () => {
    const { settlement, state } = submitter({});
    await expect(
      settlement.submit({ chain: SOLANA_CHAIN as ChainId, signedPayload: 'AQID' }),
    ).rejects.toThrow(SponsorRejectedError);
    const unsigned = await adapter().buildExpire(escrow());
    await expect(
      settlement.submit({ chain: SOLANA_CHAIN as ChainId, signedPayload: unsigned.payload }),
    ).rejects.toThrow();
    expect(state.sent).toEqual([]);
  });

  it.each([
    ['rejected in preflight', { sendError: preflightFailure() }, true],
    [
      'rejected in preflight with an expired blockhash',
      { sendError: preflightFailure(), blockhashValid: false },
      false,
    ],
    ['failed on-chain', { sentStatus: { err: 'x', confirmationStatus: 'confirmed' } }, false],
    ['never landed before its blockhash expired', { blockhashValid: false }, false],
  ] as [string, Partial<FakeRpcState>, boolean][])(
    'reports a transaction that was %s as failed',
    async (_, state, canSponsorAgain) => {
      const error = await submitter(state)
        .settlement.submit(await signedExpire())
        .catch((e) => e);
      expect(error).toBeInstanceOf(TransactionFailedError);
      expect(error.canSponsorAgain).toBe(canSponsorAgain);
    },
  );

  it('accepts one that fails preflight because it already ran', async () => {
    const { settlement } = submitter({ sendError: preflightFailure(), sentStatus: confirmed });
    await expect(settlement.submit(await signedExpire())).resolves.toBeTruthy();
  });

  it('does not take a failure seen only at processed as final', async () => {
    const { settlement } = submitter({ sentStatus: { err: 'x', confirmationStatus: 'processed' } });
    await expect(settlement.submit(await signedExpire())).rejects.toThrow(TransactionUnknownError);
  });

  it('keeps the result unknown while the transaction may still land', async () => {
    const { settlement } = submitter({ sendError: new Error('socket closed') });
    await expect(settlement.submit(await signedExpire())).rejects.toThrow(TransactionUnknownError);
  });

  it('uses the deployed program by default', () => {
    expect(KALEA_ESCROW_PROGRAM_ADDRESS).toBe(
      address('EENC3ZjZmVkcCFAXPAaiByTsW5bTeeq1MtTji6E85Zvu'),
    );
  });
});
