import { afterEach, describe, expect, it, vi } from 'vitest';
import { createStellarSettlementReader } from '@kalea/chain-stellar';
import { recorded, recordedTestnetRpc } from '@kalea/chain-stellar/testing';
import type { SettlementPort } from '@kalea/settlement';
import { createMemoryPersistence } from './persistence/memory.js';
import { createSettlementSync } from './settlement-sync.js';

const CHAIN = 'stellar:testnet' as const;
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

describe('settlement sync', () => {
  it('reads the network once and keeps its position with the rest of the state', async () => {
    const rpc = await recordedTestnetRpc();
    cleanups.push(rpc.close);
    // The recorded events belong to no stored order.
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const persistence = createMemoryPersistence();
    const sync = () =>
      createSettlementSync(persistence, CHAIN, (cursor) =>
        createStellarSettlementReader({
          chain: CHAIN,
          rpcUrl: rpc.url,
          escrowContractId: recorded.contractId,
          cursor,
        }),
      );
    await sync()({ reconcile: false });
    const seen = warned.mock.calls.length;
    expect(seen).toBeGreaterThan(0);
    expect(await persistence.chainEvents.cursor(CHAIN)).toBeTruthy();
    // Another process continues where this one stopped.
    await sync()({ reconcile: false });
    expect(warned.mock.calls).toHaveLength(seen);
  });

  function fake(poll: SettlementPort['poll']) {
    const persistence = createMemoryPersistence();
    const checked = vi.spyOn(persistence.orders, 'open');
    const reader = {
      chain: CHAIN,
      poll,
      getEscrow: async () => null,
      findEscrow: async () => null,
    };
    return { checked, sync: createSettlementSync(persistence, CHAIN, () => reader) };
  }

  it('checks the open orders once, when asked to or when events were lost', async () => {
    let lost = false;
    const { checked, sync } = fake(async (_, { onMissedEvents } = {}) => {
      if (lost) await onMissedEvents!();
    });
    await sync({ reconcile: false });
    expect(checked).not.toHaveBeenCalled();
    await sync({ reconcile: true });
    expect(checked).toHaveBeenCalledTimes(1);
    lost = true;
    await sync({ reconcile: false });
    expect(checked).toHaveBeenCalledTimes(2);
    await sync({ reconcile: true });
    expect(checked).toHaveBeenCalledTimes(3);
  });

  it('does not accept a loss of events when the pass ran out of time', async () => {
    const stop = new AbortController();
    const poll = vi.fn<SettlementPort['poll']>(async (_, options) => {
      expect(options?.signal).toBe(stop.signal);
      stop.abort();
      await options!.onMissedEvents!();
    });
    const { sync } = fake(poll);
    await expect(sync({ reconcile: false, signal: stop.signal })).rejects.toThrow();
  });

  it('still checks the open orders when the events cannot be read, and then fails', async () => {
    const { checked, sync } = fake(async () => {
      throw new Error('RPC down');
    });
    await expect(sync({ reconcile: true })).rejects.toThrow('RPC down');
    expect(checked).toHaveBeenCalledTimes(1);
  });
});
