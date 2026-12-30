import type { ChainId } from '@kalea/shared';
import {
  Status,
  getMarkPaidInstruction,
  getSetPausedInstructionAsync,
} from '@kalea/escrow-solana-client';
import { SponsorRejectedError } from '@kalea/settlement';
import {
  AccountRole,
  assertIsFullySignedTransaction,
  createNoopSigner,
  getBase64Encoder,
  getTransactionDecoder,
  type Instruction,
} from '@solana/kit';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  SYSTEM_PROGRAM_ADDRESS,
  createAtaIdempotentInstruction,
  findAssociatedTokenAddress,
  SOLANA_CHAIN,
  toAccountRef,
} from './accounts.ts';
import { createSolanaSettlement } from './settlement.ts';
import { createSolanaFeeSponsor } from './sponsor.ts';
import {
  EXTERNAL_REF,
  decodePayload,
  encodeTransaction,
  fixture,
  orderAccount,
  rpcWith,
  signPayload,
  type Fixture,
} from './testing.ts';

let f: Fixture;
beforeAll(async () => {
  f = await fixture();
});

const cursor = { load: async () => null, save: async () => {} };
type OrderOverrides = Parameters<typeof orderAccount>[1];
const chainWith = (order: OrderOverrides) => rpcWith(f, [[f.order, orderAccount(f, order)]]).rpc;
/** An adapter over an order with its fiat marked as sent, which can be released. */
const settlement = (order: OrderOverrides = { status: Status.FiatSent }) =>
  createSolanaSettlement({ rpc: chainWith(order), feePayer: f.sponsor.address, cursor });
let chainRpc: ReturnType<typeof rpcWith>;
beforeEach(() => {
  chainRpc = rpcWith(f);
});
const sponsor = () => createSolanaFeeSponsor({ signer: f.sponsor, rpc: chainRpc.rpc });
const sponsorPayload = (signedPayload: string, built = signedPayload) =>
  sponsor().sponsor(
    { chain: SOLANA_CHAIN, signedPayload },
    { chain: SOLANA_CHAIN, payload: built },
  );
const escrow = () => ({ chain: SOLANA_CHAIN as ChainId, escrowId: f.order });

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
    expect(chainRpc.state.simulated).toEqual([signed]);
  });

  it('refuses a transaction that fails in simulation, before signing it', async () => {
    chainRpc.state.simulationError = { InstructionError: [1, { Custom: 6002 }] };
    const unsigned = await settlement().buildRelease(escrow(), toAccountRef(f.depositor.address));
    await expect(sponsorPayload(await signPayload(unsigned.payload, f.depositor))).rejects.toThrow(
      /fails in simulation/,
    );
  });

  it('does not reject a transaction whose simulation could not run', async () => {
    const unsigned = await settlement().buildRelease(escrow(), toAccountRef(f.depositor.address));
    const signed = await signPayload(unsigned.payload, f.depositor);
    chainRpc.state.simulationError = 'BlockhashNotFound';
    const error = await sponsorPayload(signed).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(SponsorRejectedError);
    expect((error as Error).message).toMatch(/BlockhashNotFound/);
  });

  it('refuses extra signers, which would multiply the fee', async () => {
    const { instructions } = decodePayload(
      (await settlement().buildRelease(escrow(), toAccountRef(f.depositor.address))).payload,
    );
    const release = instructions.at(-1)!;
    const padded = {
      ...release,
      accounts: [
        ...release.accounts!,
        { address: f.outsider.address, role: AccountRole.READONLY_SIGNER },
      ],
    };
    let payload = encodeTransaction(f.sponsor.address, [padded]);
    payload = await signPayload(await signPayload(payload, f.depositor), f.outsider);
    await expect(sponsorPayload(payload)).rejects.toThrow(/extra accounts/);
  });

  it('refuses a signer that is not an account of the escrow instruction', async () => {
    const ata = await findAssociatedTokenAddress(f.recipient.address, f.mint);
    const { instructions } = decodePayload(
      (await settlement().buildRelease(escrow(), toAccountRef(f.depositor.address))).payload,
    );
    const create = createAtaIdempotentInstruction({
      payer: f.sponsor.address,
      ata,
      owner: f.recipient.address,
      mint: f.mint,
    });
    // A readonly signer hidden in the token account creation's owner slot.
    const withSigner = {
      ...create,
      accounts: create.accounts!.map((a, i) =>
        i === 2 ? { ...a, role: AccountRole.READONLY_SIGNER } : a,
      ),
    };
    let payload = encodeTransaction(f.sponsor.address, [withSigner, instructions.at(-1)!]);
    payload = await signPayload(await signPayload(payload, f.depositor), f.recipient);
    await expect(sponsorPayload(payload)).rejects.toThrow(/unexpected signers/);
  });

  it('sponsors an expire the adapter built, where the sponsor is the caller', async () => {
    const unsigned = await settlement({}).buildExpire(escrow());
    await expect(sponsorPayload(unsigned.payload)).resolves.toBeTruthy();
  });

  it.each([
    ['lock', () => settlement().buildLock(lockBy(f.sponsor.address))],
    [
      'release',
      () =>
        settlement({ status: Status.FiatSent, depositor: f.sponsor.address }).buildRelease(
          escrow(),
          toAccountRef(f.sponsor.address),
        ),
    ],
    [
      'mark_paid',
      async () => ({
        payload: encodeTransaction(f.sponsor.address, [
          getMarkPaidInstruction({
            recipient: createNoopSigner(f.sponsor.address),
            order: f.order,
            evidence: new Uint8Array(32),
          }),
        ]),
      }),
    ],
  ])('refuses a %s where the sponsor plays a party', async (_, build) => {
    const unsigned = await build();
    await expect(sponsorPayload(unsigned.payload)).rejects.toThrow(/sponsor is an account/);
  });

  it('refuses an expire where the sponsor is not the caller but another account', async () => {
    const { instructions } = decodePayload((await settlement().buildExpire(escrow())).payload);
    const expire = instructions.at(-1)!;
    const swapped = {
      ...expire,
      accounts: expire.accounts!.map((a, i) =>
        i === 0
          ? { ...a, address: f.recipient.address }
          : i === 5
            ? { ...a, address: f.sponsor.address }
            : a,
      ),
    };
    const payload = encodeTransaction(f.sponsor.address, [instructions[0]!, swapped]);
    await expect(sponsorPayload(await signPayload(payload, f.recipient))).rejects.toThrow(
      /sponsor is an account/,
    );
  });

  it('refuses an escrow account marked as an extra signer', async () => {
    const { instructions } = decodePayload(
      (await settlement({}).buildCancel(escrow(), toAccountRef(f.recipient.address))).payload,
    );
    const cancel = instructions.at(-1)!;
    // Index 5 is the depositor, which the program does not require to sign.
    const marked = {
      ...cancel,
      accounts: cancel.accounts!.map((a, i) =>
        i === 5 ? { ...a, role: AccountRole.WRITABLE_SIGNER } : a,
      ),
    };
    let payload = encodeTransaction(f.sponsor.address, [instructions[0]!, marked]);
    payload = await signPayload(await signPayload(payload, f.recipient), f.depositor);
    await expect(sponsorPayload(payload)).rejects.toThrow(/unexpected signers/);
  });

  it('refuses a transaction the wallet has not signed', async () => {
    const unsigned = await settlement().buildRelease(escrow(), toAccountRef(f.depositor.address));
    await expect(sponsorPayload(unsigned.payload)).rejects.toThrow(/missing signature/);
  });

  it('refuses a transaction with another fee payer', async () => {
    const other = createSolanaSettlement({
      rpc: chainWith({ status: Status.FiatSent }),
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
    const ata = await findAssociatedTokenAddress(f.outsider.address, f.mint);
    const payload = encodeTransaction(f.sponsor.address, [
      createAtaIdempotentInstruction({
        payer: f.sponsor.address,
        ata,
        owner: f.outsider.address,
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

  it('refuses a transaction that differs from what was built', async () => {
    const release = await settlement().buildRelease(escrow(), toAccountRef(f.depositor.address));
    const expire = await settlement({}).buildExpire(escrow());
    await expect(
      sponsorPayload(await signPayload(release.payload, f.depositor), expire.payload),
    ).rejects.toThrow(/differs/);
  });

  it('refuses an oversized payload before decoding it', async () => {
    await expect(sponsorPayload('A'.repeat(1645))).rejects.toThrow(/too large/);
    expect(chainRpc.state.simulated).toEqual([]);
  });

  it('refuses a second copy of an action while the first can still land', async () => {
    const guarded = sponsor();
    const send = async (blockhash: string) => {
      const fake = rpcWith(f, [[f.order, orderAccount(f, { status: Status.FiatSent })]]);
      fake.rpc.getLatestBlockhash = (() => ({
        send: async () => ({ value: { blockhash, lastValidBlockHeight: 100n } }),
      })) as never;
      const { payload } = await createSolanaSettlement({
        rpc: fake.rpc,
        feePayer: f.sponsor.address,
        cursor,
      }).buildRelease(escrow(), toAccountRef(f.depositor.address));
      return guarded.sponsor(
        { chain: SOLANA_CHAIN, signedPayload: await signPayload(payload, f.depositor) },
        { chain: SOLANA_CHAIN, payload },
      );
    };
    const [first, second] = [f.mint, f.rewardVault];
    await send(first);
    // The same message again has the same signature, so it cannot be paid twice.
    await expect(send(first)).resolves.toBeTruthy();
    await expect(send(second)).rejects.toThrow(/still land/);
    chainRpc.state.blockhashValid = false;
    await expect(send(second)).resolves.toBeTruthy();
  });

  it('refuses payloads that are not Solana transactions or not for this chain', async () => {
    await expect(sponsorPayload('not a transaction')).rejects.toThrow(SponsorRejectedError);
    await expect(
      sponsor().sponsor(
        { chain: 'stellar:testnet', signedPayload: 'AAAA' },
        { chain: 'stellar:testnet', payload: 'AAAA' },
      ),
    ).rejects.toThrow(SponsorRejectedError);
  });
});

function lockBy(depositor: string) {
  return {
    depositor: `${SOLANA_CHAIN}:${depositor}` as const,
    recipient: toAccountRef(f.recipient.address),
    merchant: `${SOLANA_CHAIN}:${depositor}` as const,
    recipientAmount: { units: 1_000_000n, decimals: 6 },
    reward: { units: 0n, decimals: 6 },
    insurance: { units: 0n, decimals: 6 },
    paymentTimeoutSecs: 3600,
    confirmationTimeoutSecs: 3600,
    externalRef: EXTERNAL_REF,
  };
}
