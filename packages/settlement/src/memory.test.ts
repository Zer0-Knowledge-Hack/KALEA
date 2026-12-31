import { describe, expect, it } from 'vitest';
import type { AccountRef } from '@kalea/shared';
import {
  ActionRefusedError,
  SponsorRejectedError,
  TransactionFailedError,
  createMemoryNetwork,
  type SettlementEvent,
  type UnsignedTx,
} from './index';

const CHAIN = 'stellar:testnet';
const T0 = Date.parse('2026-12-28T12:00:00.400Z');
const [merchant, user, stranger] = ['M', 'U', 'X'].map((a) => `${CHAIN}:${a}` as AccountRef) as [
  AccountRef,
  AccountRef,
  AccountRef,
];
const usdc = (units: bigint) => ({ units, decimals: 7 });

function start() {
  const clock = { now: T0 };
  const network = createMemoryNetwork({ chain: CHAIN, now: () => clock.now });
  const { settlement, feeSponsor, wallet } = network;
  const terms = {
    depositor: merchant,
    recipient: user,
    merchant,
    recipientAmount: usdc(30_000_000n),
    reward: usdc(450_000n),
    insurance: usdc(30_000n),
    paymentTimeoutSecs: 300,
    confirmationTimeoutSecs: 900,
    externalRef: 'ab'.repeat(32),
  };
  const events: SettlementEvent[] = [];
  const send = async (built: UnsignedTx, signer?: AccountRef) => {
    const signed = signer
      ? await wallet(signer).signTransaction(built)
      : { chain: CHAIN, signedPayload: built.payload };
    const tx = await settlement.submit(await feeSponsor.sponsor(signed as never, built));
    await settlement.poll(async (event) => void events.push(event));
    return tx;
  };
  const lock = async () => {
    await send(await settlement.buildLock(terms), merchant);
    return events.at(-1)!.escrow;
  };
  return { ...network, clock, terms, events, send, lock };
}

describe('the network in memory', () => {
  it('keeps the terms of a lock and reports each event once', async () => {
    const t = start();
    const ref = await t.lock();
    const { paymentTimeoutSecs: _timeout, ...terms } = t.terms;
    const state = { ...terms, ref, status: 'escrow_locked' };
    expect(await t.settlement.getEscrow(ref)).toEqual({
      ...state,
      paymentDeadline: '2026-12-28T12:05:00.000Z',
    });
    expect(await t.settlement.findEscrow(merchant, terms.externalRef)).toMatchObject(state);
    expect(await t.settlement.findEscrow(user, terms.externalRef)).toBeNull();
    await t.settlement.poll(async (event) => void t.events.push(event));
    expect(t.events).toEqual([
      expect.objectContaining({ status: 'escrow_locked', at: '2026-12-28T12:00:00.000Z' }),
    ]);
    await expect(t.settlement.buildLock(t.terms)).rejects.toThrow('DuplicateRef');
  });

  it('refuses what the contract refuses', async () => {
    const t = start();
    const { settlement } = t;
    const ref = await t.lock();
    const evidence = 'cd'.repeat(32);
    for (const [build, reason] of [
      [settlement.buildMarkFiatSent(ref, merchant, evidence), 'NotAllowed'],
      [settlement.buildCancel(ref, merchant), 'NotAllowed'],
      [settlement.buildRelease(ref, merchant), 'InvalidState'],
      [settlement.buildDispute(ref, user), 'InvalidState'],
      [settlement.buildExpire(ref), 'NotExpired'],
      [settlement.buildCancel({ chain: CHAIN, escrowId: 'memory:0' }, user), 'OrderNotFound'],
    ] as const)
      await expect(build).rejects.toMatchObject({ name: ActionRefusedError.name, reason });

    await t.send(await settlement.buildMarkFiatSent(ref, user, evidence), user);
    await expect(settlement.buildRelease(ref, user)).rejects.toThrow('NotAllowed');
    await expect(settlement.buildDispute(ref, stranger)).rejects.toThrow('NotAllowed');
    t.clock.now += 900_000;
    await t.send(await settlement.buildDispute(ref, t.sponsorAccount));
    await expect(settlement.buildResolve(ref, 'refund')).resolves.toBeDefined();
    await t.send(await settlement.buildRelease(ref, merchant), merchant);
    expect(t.events.map(({ status }) => status)).toEqual([
      'escrow_locked',
      'fiat_sent',
      'disputed',
      'released',
    ]);
  });

  it('expires after the payment deadline and no longer accepts the payment', async () => {
    const t = start();
    const ref = await t.lock();
    t.clock.now += 300_000;
    await expect(t.settlement.buildMarkFiatSent(ref, user, 'cd'.repeat(32))).rejects.toThrow(
      'DeadlinePassed',
    );
    await t.send(await t.settlement.buildExpire(ref));
    expect((await t.settlement.getEscrow(ref))!.status).toBe('expired');
  });

  it('sponsors only what was built, signed by its owner', async () => {
    const t = start();
    const built = await t.settlement.buildLock(t.terms);
    const other = await t.settlement.buildLock({ ...t.terms, recipientAmount: usdc(1n) });
    await expect(t.send(built)).rejects.toThrow('is not signed by');
    await expect(t.send(built, user)).rejects.toThrow(SponsorRejectedError);
    await expect(
      t.feeSponsor.sponsor(await t.wallet(merchant).signTransaction(other), built),
    ).rejects.toThrow('differs');
    await expect(
      t.settlement.submit(await t.wallet(merchant).signTransaction(built)),
    ).rejects.toThrow('not sponsored');
  });

  it('fails a transaction that the state no longer allows, without an event', async () => {
    const t = start();
    const built = await t.settlement.buildLock(t.terms);
    await t.send(built, merchant);
    await expect(t.send(built, merchant)).rejects.toThrow(TransactionFailedError);
    expect(t.events).toHaveLength(1);
  });

  it('reads an event again when its handler failed', async () => {
    const t = start();
    const fail = async () => {
      throw new Error('storage down');
    };
    const signed = await t.wallet(merchant).signTransaction(await t.settlement.buildLock(t.terms));
    const built = await t.settlement.buildLock(t.terms);
    await t.settlement.submit(await t.feeSponsor.sponsor(signed, built));
    await expect(t.settlement.poll(fail)).rejects.toThrow('storage down');
    await t.settlement.poll(async (event) => void t.events.push(event));
    expect(t.events).toHaveLength(1);
  });
});
