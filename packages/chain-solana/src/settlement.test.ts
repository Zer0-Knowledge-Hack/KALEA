import {
  KALEA_ESCROW_PROGRAM_ADDRESS,
  KaleaEscrowInstruction,
  Status,
} from '@kalea/escrow-solana-client';
import type { LockEscrowInput } from '@kalea/settlement';
import { address } from '@solana/kit';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
  findAssociatedTokenAddress,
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

const escrow = () => ({ chain: 'solana:devnet' as const, escrowId: f.order });

describe('buildLock', () => {
  it('builds an unsigned lock paid by the sponsor and signed by the depositor', async () => {
    const unsigned = await adapter().buildLock(lockInput());
    expect(unsigned.chain).toBe('solana:devnet');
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
    ['a merchant that is not a party', () => ({ merchant: toAccountRef(f.operator.address) })],
    ['a short external reference', () => ({ externalRef: 'ab' })],
    ['a timeout under 60 s', () => ({ paymentTimeoutSecs: 59 })],
    ['a timeout over 7 days', () => ({ confirmationTimeoutSecs: 7 * 24 * 3600 + 1 })],
  ] as [string, () => Partial<LockEscrowInput>][])('rejects %s', async (_, overrides) => {
    await expect(adapter().buildLock(lockInput(overrides()))).rejects.toThrow();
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
    const unsigned = await adapter().buildRelease(escrow(), toAccountRef(f.depositor.address));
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
    const unsigned = await adapter().buildCancel(escrow(), toAccountRef(f.operator.address));
    const { escrow: ix } = decodePayload(unsigned.payload);
    expect(ix.instructionType).toBe(KaleaEscrowInstruction.Cancel);
    if (ix.instructionType !== KaleaEscrowInstruction.Cancel) return;
    expect(ix.accounts.caller.address).toBe(f.operator.address);
    expect(ix.accounts.depositorToken.address).toBe(
      await findAssociatedTokenAddress(f.depositor.address, f.mint),
    );
  });

  it('expire is called by the fee payer', async () => {
    const { escrow: ix } = decodePayload((await adapter().buildExpire(escrow())).payload);
    expect(ix.instructionType).toBe(KaleaEscrowInstruction.Expire);
    expect(callerOf(ix)).toBe(f.sponsor.address);
  });

  it.each([
    ['release', KaleaEscrowInstruction.ResolveRelease],
    ['refund', KaleaEscrowInstruction.ResolveRefund],
  ] as const)('resolve %s is signed by the configured arbiter', async (outcome, type) => {
    const { escrow: ix } = decodePayload((await adapter().buildResolve(escrow(), outcome)).payload);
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

  it('fails clearly when the escrow does not exist', async () => {
    const missing = { chain: 'solana:devnet' as const, escrowId: f.mint };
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
    });
  });

  it('returns null for a missing escrow', async () => {
    expect(await adapter().getEscrow({ chain: 'solana:devnet', escrowId: f.mint })).toBeNull();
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

describe('submit', () => {
  it('sends the signed payload and returns its signature', async () => {
    const { rpc, state } = rpcWith(f);
    const ref = await adapter(rpc).submit({ chain: 'solana:devnet', signedPayload: 'AQID' });
    expect(state.sent).toEqual(['AQID']);
    expect(ref).toEqual({ chain: 'solana:devnet', txHash: '5'.repeat(88) });
  });

  it('uses the deployed program by default', () => {
    expect(KALEA_ESCROW_PROGRAM_ADDRESS).toBe(
      address('EENC3ZjZmVkcCFAXPAaiByTsW5bTeeq1MtTji6E85Zvu'),
    );
  });
});
