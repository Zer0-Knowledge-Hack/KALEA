import {
  KALEA_ESCROW_PROGRAM_ADDRESS,
  getFiatMarkedSentEventEncoder,
  getOrderLockedEventEncoder,
} from '@kalea/escrow-solana-client';
import type { CursorStore, SettlementEvent } from '@kalea/settlement';
import { getBase64Decoder, type Signature } from '@solana/kit';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { SOLANA_CHAIN } from './accounts.ts';
import { BLOCK_TIME, fakeRpc, fixture, EXTERNAL_REF, type Fixture } from './testing.ts';
import { pollEscrowEvents } from './watch.ts';

let f: Fixture;
beforeAll(async () => {
  f = await fixture();
});

const P = KALEA_ESCROW_PROGRAM_ADDRESS;
const sig = (n: number) => `${n}`.padStart(88, 'z') as Signature;
const logsWith = (...events: Uint8Array[]) => [
  `Program ${P} invoke [1]`,
  ...events.map((e) => `Program data: ${getBase64Decoder().decode(e)}`),
  `Program ${P} success`,
];

function memoryCursor(start: Signature | null): CursorStore & { value: string | null } {
  const store = {
    value: start as string | null,
    load: async () => store.value,
    save: async (s: string) => {
      store.value = s;
    },
  };
  return store;
}

function chain() {
  const locked = new Uint8Array(
    getOrderLockedEventEncoder().encode({
      order: f.order,
      depositor: f.depositor.address,
      recipient: f.recipient.address,
      merchant: f.depositor.address,
      total: 1n,
      paymentDeadline: 1n,
      externalRef: Uint8Array.from(Buffer.from(EXTERNAL_REF, 'hex')),
    }),
  );
  const marked = new Uint8Array(
    getFiatMarkedSentEventEncoder().encode({
      order: f.order,
      evidence: new Uint8Array(32),
      confirmationDeadline: 1n,
    }),
  );
  // Newest first, as getSignaturesForAddress returns them.
  return fakeRpc({
    signatures: [
      { signature: sig(4), err: { InstructionError: [0, 'Custom'] } },
      { signature: sig(3), err: null },
      { signature: sig(2), err: null },
      { signature: sig(1), err: null },
    ],
    transactions: new Map([
      [sig(2), { meta: { err: null, logMessages: logsWith(locked) } }],
      [sig(3), { meta: { err: null, logMessages: logsWith(marked) } }],
    ]),
  });
}

describe('pollEscrowEvents', () => {
  it('starts from the newest transaction on the first run, without replaying history', async () => {
    const { rpc } = chain();
    const cursor = memoryCursor(null);
    const handler = vi.fn();
    await pollEscrowEvents({ rpc, programAddress: P, cursor, handler, externalRefOf: vi.fn() });
    expect(handler).not.toHaveBeenCalled();
    expect(cursor.value).toBe(sig(4));
  });

  it('delivers events oldest first and moves the cursor past failed transactions', async () => {
    const { rpc } = chain();
    const cursor = memoryCursor(sig(1));
    const events: SettlementEvent[] = [];
    const externalRefOf = vi.fn(async () => EXTERNAL_REF);
    await pollEscrowEvents({
      rpc,
      programAddress: P,
      cursor,
      externalRefOf,
      handler: async (e) => {
        events.push(e);
      },
    });
    const escrow = { chain: SOLANA_CHAIN, escrowId: f.order };
    const at = new Date(Number(BLOCK_TIME) * 1000).toISOString();
    expect(events).toEqual([
      {
        txHash: sig(2),
        eventIndex: 0,
        escrow,
        externalRef: EXTERNAL_REF,
        status: 'escrow_locked',
        at,
      },
      { txHash: sig(3), eventIndex: 0, escrow, externalRef: EXTERNAL_REF, status: 'fiat_sent', at },
    ]);
    // Only the event without its own external reference needs the order account.
    expect(externalRefOf).toHaveBeenCalledTimes(1);
    expect(cursor.value).toBe(sig(4));
  });

  it('keeps the cursor before a transaction whose events were not all applied', async () => {
    const { rpc } = chain();
    const cursor = memoryCursor(sig(1));
    const handler = vi.fn(async (e: SettlementEvent) => {
      if (e.status === 'fiat_sent') throw new Error('database down');
    });
    await expect(
      pollEscrowEvents({
        rpc,
        programAddress: P,
        cursor,
        handler,
        externalRefOf: async () => EXTERNAL_REF,
      }),
    ).rejects.toThrow('database down');
    expect(cursor.value).toBe(sig(2));
  });

  it('retries later when a finalized transaction is not available yet', async () => {
    const { rpc, state } = chain();
    state.transactions.delete(sig(2));
    const cursor = memoryCursor(sig(1));
    await expect(
      pollEscrowEvents({
        rpc,
        programAddress: P,
        cursor,
        handler: vi.fn(),
        externalRefOf: vi.fn(),
      }),
    ).rejects.toThrow(/not available/);
    expect(cursor.value).toBe(sig(1));
  });

  it('reads every page when more than one page of transactions is new', async () => {
    const signatures = Array.from({ length: 1500 }, (_, i) => ({
      signature: sig(1500 - i),
      err: { failed: true },
    }));
    const { rpc, state } = fakeRpc({ signatures });
    const cursor = memoryCursor(sig(1));
    await pollEscrowEvents({
      rpc,
      programAddress: P,
      cursor,
      handler: vi.fn(),
      externalRefOf: vi.fn(),
    });
    expect(state.signatureRequests).toHaveLength(2);
    expect(state.signatureRequests.every((r) => r.commitment === 'finalized')).toBe(true);
    expect(state.signatureRequests.every((r) => r.until === sig(1))).toBe(true);
    expect(state.signatureRequests[0]!.before).toBeUndefined();
    expect(state.signatureRequests[1]!.before).toBe(sig(501));
    expect(cursor.value).toBe(sig(1500));
  });

  it('reports and skips a transaction that stays unavailable', async () => {
    const { rpc, state } = chain();
    state.transactions.delete(sig(2));
    const cursor = memoryCursor(sig(1));
    const attempts = new Map();
    const onIncomplete = vi.fn();
    const handler = vi.fn();
    const poll = () =>
      pollEscrowEvents({
        rpc,
        programAddress: P,
        cursor,
        handler,
        attempts,
        onIncomplete,
        maxAttempts: 2,
        externalRefOf: async () => EXTERNAL_REF,
      });
    await expect(poll()).rejects.toThrow(/not available/);
    await poll();
    expect(onIncomplete).toHaveBeenCalledWith(
      expect.objectContaining({ signature: sig(2), reason: 'unavailable' }),
    );
    expect(handler).toHaveBeenCalledTimes(1); // the fiat_sent event of sig(3)
    expect(cursor.value).toBe(sig(4));
  });

  it('reports a transaction whose logs were truncated and moves on', async () => {
    const { rpc, state } = chain();
    state.transactions.set(sig(3), {
      meta: { err: null, logMessages: [`Program ${P} invoke [1]`, 'Log truncated'] },
    });
    const cursor = memoryCursor(sig(1));
    const onIncomplete = vi.fn();
    await pollEscrowEvents({
      rpc,
      programAddress: P,
      cursor,
      handler: vi.fn(),
      onIncomplete,
      externalRefOf: async () => EXTERNAL_REF,
    });
    expect(onIncomplete).toHaveBeenCalledWith(
      expect.objectContaining({ signature: sig(3), reason: 'logs_truncated' }),
    );
    expect(cursor.value).toBe(sig(4));
  });

  it('stops delivering once unsubscribed, without moving the cursor further', async () => {
    const { rpc } = chain();
    const cursor = memoryCursor(sig(1));
    let stopped = false;
    const handler = vi.fn(async () => {
      stopped = true;
    });
    await pollEscrowEvents({
      rpc,
      programAddress: P,
      cursor,
      handler,
      isStopped: () => stopped,
      externalRefOf: async () => EXTERNAL_REF,
    });
    expect(handler).toHaveBeenCalledTimes(1);
    expect(cursor.value).toBe(sig(2));
  });

  it('reports a cursor too far behind and starts again from the newest transaction', async () => {
    const signatures = Array.from({ length: 20_001 }, (_, i) => ({
      signature: sig(30_000 - i),
      err: { failed: true },
    }));
    const { rpc } = fakeRpc({ signatures });
    const cursor = memoryCursor(sig(1));
    const onIncomplete = vi.fn();
    await pollEscrowEvents({
      rpc,
      programAddress: P,
      cursor,
      handler: vi.fn(),
      externalRefOf: vi.fn(),
      onIncomplete,
    });
    expect(onIncomplete).toHaveBeenCalledWith(expect.objectContaining({ reason: 'history_gap' }));
    expect(cursor.value).toBe(sig(30_000));
  });

  it('reports a cursor the RPC no longer keeps, and waits for it to be handled', async () => {
    const { rpc } = chain();
    const cursor = memoryCursor(sig(0));
    await expect(
      pollEscrowEvents({
        rpc,
        programAddress: P,
        cursor,
        handler: vi.fn(),
        externalRefOf: async () => EXTERNAL_REF,
        onIncomplete: async () => {
          throw new Error('reconciliation failed');
        },
      }),
    ).rejects.toThrow('reconciliation failed');
    expect(cursor.value).toBe(sig(0));
  });
});
