import { getMarkPaidInstruction, getSetPausedInstructionAsync } from '@kalea/escrow-solana-client';
import {
  AccountRole,
  assertIsFullySignedTransaction,
  createNoopSigner,
  getBase64Encoder,
  getTransactionDecoder,
  type Instruction,
} from '@solana/kit';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  SYSTEM_PROGRAM_ADDRESS,
  createAtaIdempotentInstruction,
  findAssociatedTokenAddress,
  toAccountRef,
} from './accounts.ts';
import { createSolanaSettlement } from './settlement.ts';
import { SponsorRejectedError, createSolanaFeeSponsor } from './sponsor.ts';
import {
  EXTERNAL_REF,
  decodePayload,
  encodeTransaction,
  fixture,
  rpcWith,
  signPayload,
  type Fixture,
} from './testing.ts';

let f: Fixture;
beforeAll(async () => {
  f = await fixture();
});

const cursor = { load: async () => null, save: async () => {} };
const settlement = () =>
  createSolanaSettlement({ rpc: rpcWith(f).rpc, feePayer: f.sponsor.address, cursor });
const sponsor = () => createSolanaFeeSponsor({ signer: f.sponsor });
const sponsorPayload = (signedPayload: string) =>
  sponsor().sponsor({ chain: 'solana:devnet', signedPayload });
const escrow = () => ({ chain: 'solana:devnet' as const, escrowId: f.order });

function systemTransfer(from: string, to: string): Instruction {
  const data = new Uint8Array(12);
  data[0] = 2;
  new DataView(data.buffer).setBigUint64(4, 1_000_000_000n, true);
  return {
    programAddress: SYSTEM_PROGRAM_ADDRESS,
    accounts: [
      { address: from as never, role: AccountRole.WRITABLE_SIGNER },
      { address: to as never, role: AccountRole.WRITABLE },
    ],
    data,
  };
}

describe('createSolanaFeeSponsor', () => {
  it('adds the fee payer signature to a transaction the wallet signed', async () => {
    const unsigned = await settlement().buildRelease(escrow(), toAccountRef(f.depositor.address));
    const signed = await signPayload(unsigned.payload, f.depositor);
    const sponsored = await sponsorPayload(signed);
    const tx = getTransactionDecoder().decode(getBase64Encoder().encode(sponsored.signedPayload));
    expect(() => assertIsFullySignedTransaction(tx)).not.toThrow();
    expect(tx.messageBytes).toEqual(decodePayload(unsigned.payload).tx.messageBytes);
  });

  it('sponsors an expire the adapter built, where the sponsor is the caller', async () => {
    const unsigned = await settlement().buildExpire(escrow());
    await expect(sponsorPayload(unsigned.payload)).resolves.toBeTruthy();
  });

  it.each([
    ['lock', () => settlement().buildLock(lockBy(f.sponsor.address))],
    ['release', () => settlement().buildRelease(escrow(), toAccountRef(f.sponsor.address))],
    [
      'mark_paid',
      () => settlement().buildMarkFiatSent(escrow(), toAccountRef(f.sponsor.address), EXTERNAL_REF),
    ],
  ])('refuses a %s where the sponsor plays a party', async (_, build) => {
    const unsigned = await build();
    await expect(sponsorPayload(unsigned.payload)).rejects.toThrow(/sponsor is an account/);
  });

  it('refuses a transaction the wallet has not signed', async () => {
    const unsigned = await settlement().buildRelease(escrow(), toAccountRef(f.depositor.address));
    await expect(sponsorPayload(unsigned.payload)).rejects.toThrow(/missing signature/);
  });

  it('refuses a transaction with another fee payer', async () => {
    const other = createSolanaSettlement({
      rpc: rpcWith(f).rpc,
      feePayer: f.depositor.address,
      cursor,
    });
    const unsigned = await other.buildRelease(escrow(), toAccountRef(f.depositor.address));
    await expect(sponsorPayload(unsigned.payload)).rejects.toThrow(/fee payer/);
  });

  it('refuses an added SOL transfer from the sponsor', async () => {
    const { instructions } = decodePayload(
      (await settlement().buildRelease(escrow(), toAccountRef(f.depositor.address))).payload,
    );
    const payload = encodeTransaction(f.sponsor.address, [
      systemTransfer(f.sponsor.address, f.depositor.address),
      instructions.at(-1)!,
    ]);
    await expect(sponsorPayload(await signPayload(payload, f.depositor))).rejects.toThrow(
      /unexpected instruction/,
    );
  });

  it('refuses a token account creation that is not the settlement destination', async () => {
    const { instructions } = decodePayload(
      (await settlement().buildRelease(escrow(), toAccountRef(f.depositor.address))).payload,
    );
    const ata = await findAssociatedTokenAddress(f.operator.address, f.mint);
    const payload = encodeTransaction(f.sponsor.address, [
      createAtaIdempotentInstruction({
        payer: f.sponsor.address,
        ata,
        owner: f.operator.address,
        mint: f.mint,
      }),
      instructions.at(-1)!,
    ]);
    await expect(sponsorPayload(await signPayload(payload, f.depositor))).rejects.toThrow(
      /not the one the settlement pays into/,
    );
  });

  it('refuses a token account creation next to mark_paid', async () => {
    const ata = await findAssociatedTokenAddress(f.recipient.address, f.mint);
    const payload = encodeTransaction(f.sponsor.address, [
      createAtaIdempotentInstruction({
        payer: f.sponsor.address,
        ata,
        owner: f.recipient.address,
        mint: f.mint,
      }),
      getMarkPaidInstruction({
        recipient: createNoopSigner(f.recipient.address),
        order: f.order,
        evidence: new Uint8Array(32),
      }),
    ]);
    await expect(sponsorPayload(await signPayload(payload, f.recipient))).rejects.toThrow(
      /only settlement instructions/,
    );
  });

  it('refuses administrative instructions', async () => {
    const payload = encodeTransaction(f.sponsor.address, [
      await getSetPausedInstructionAsync({
        admin: createNoopSigner(f.arbiter.address),
        paused: true,
      }),
    ]);
    await expect(sponsorPayload(await signPayload(payload, f.arbiter))).rejects.toThrow(
      /administrative/,
    );
  });

  it('refuses a transaction that does not call the escrow', async () => {
    const payload = encodeTransaction(f.sponsor.address, [
      systemTransfer(f.depositor.address, f.recipient.address),
    ]);
    await expect(sponsorPayload(await signPayload(payload, f.depositor))).rejects.toThrow(
      /escrow program/,
    );
  });

  it('refuses payloads that are not Solana transactions or not for this chain', async () => {
    await expect(sponsorPayload('not a transaction')).rejects.toThrow(SponsorRejectedError);
    await expect(
      sponsor().sponsor({ chain: 'stellar:testnet', signedPayload: 'AAAA' }),
    ).rejects.toThrow(SponsorRejectedError);
  });
});

function lockBy(depositor: string) {
  return {
    depositor: `solana:devnet:${depositor}` as const,
    recipient: toAccountRef(f.recipient.address),
    merchant: `solana:devnet:${depositor}` as const,
    recipientAmount: { units: 1_000_000n, decimals: 6 },
    reward: { units: 0n, decimals: 6 },
    insurance: { units: 0n, decimals: 6 },
    paymentTimeoutSecs: 3600,
    confirmationTimeoutSecs: 3600,
    externalRef: EXTERNAL_REF,
  };
}
