import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CursorStore, EscrowState, SettlementEvent } from '@kalea/settlement';
import { formatAccountRef } from '@kalea/shared';
import { createStellarKeypair } from '@kalea/chain-stellar';
import { CHAIN, runApiBuy, type ApiBuyConfig } from './stellar-buy.js';

const ESCROW = 'CCR73MFQ7LAKWAGYZZAD3L72XZSODDOTI7AB6YV7BMTOCMVAQO5434OH';
type Lock = Parameters<ApiBuyConfig['parties']['lock']>[0];

/** An escrow in memory: each call changes it and emits the event the network would. */
function fakeNetwork() {
  const merchant = createStellarKeypair().publicKey;
  const user = createStellarKeypair().publicKey;
  const events: SettlementEvent[] = [];
  const ref = { chain: CHAIN, escrowId: `${ESCROW}:7` } as const;
  let state: EscrowState | null = null;
  let locked: Lock | undefined;
  const move = (status: EscrowState['status'], at = Date.now()) => {
    state = { ...state!, status };
    const txHash = String(events.length + 1).repeat(64);
    events.push({
      txHash,
      eventIndex: 0,
      escrow: ref,
      externalRef: state.externalRef,
      status,
      at: new Date(at).toISOString(),
    });
    return { hash: txHash };
  };
  const lock = vi.fn(async (terms: Lock) => {
    locked = terms;
    // One ledger time for the escrow and its event, as on the network.
    const at = Date.now();
    const account = (address: string) => formatAccountRef(CHAIN, address);
    const amount = (units: bigint) => ({ units, decimals: 7 });
    state = {
      ref,
      status: 'escrow_locked',
      depositor: account(terms.depositor),
      recipient: account(terms.recipient),
      merchant: account(terms.merchant),
      recipientAmount: amount(terms.recipientAmount),
      reward: amount(terms.reward),
      insurance: amount(terms.insurance),
      externalRef: Buffer.from(terms.externalRef).toString('hex'),
      paymentDeadline: new Date(at + terms.paymentTimeoutSecs * 1000).toISOString(),
      confirmationTimeoutSecs: terms.confirmationTimeoutSecs,
    };
    return { ...move('escrow_locked', at), id: 7n };
  });
  const parties = {
    merchant,
    user,
    lock,
    markPaid: async () => move('fiat_sent'),
    release: async () => move('released'),
    userBalance: async () => locked!.recipientAmount,
  };
  const connect = (cursor: CursorStore) => ({
    chain: CHAIN as typeof CHAIN,
    getEscrow: async () => state,
    getDeferredPayments: async () => [],
    findEscrow: async () => null,
    async poll(handler: (event: SettlementEvent) => Promise<void>) {
      for (const [i, event] of events.entries()) {
        if (i < Number(await cursor.load())) continue;
        await handler(event);
        await cursor.save(String(i + 1));
      }
    },
  });
  return { parties, connect, lock, events, setState: (next: EscrowState | null) => (state = next) };
}

const run = (network: ReturnType<typeof fakeNetwork>, overrides: Partial<ApiBuyConfig> = {}) => {
  const lines: string[] = [];
  const done = runApiBuy({
    amount: 3,
    midRate: 5.65,
    escrow: ESCROW,
    parties: network.parties,
    connect: network.connect,
    print: (text) => lines.push(text),
    startCursor: '0',
    pollMs: 5,
    waitMs: 300,
    ...overrides,
  });
  return { lines, done };
};

describe('demo:stellar:api', () => {
  afterEach(() => void vi.restoreAllMocks());

  it('takes an order created through the API to released, and charges its fee once', async () => {
    const network = fakeNetwork();
    const requests = vi.spyOn(globalThis, 'fetch');
    const { lines, done } = run(network);
    const { order, balance } = await done;

    expect(order).toMatchObject({ status: 'released', usdcAmount: 3, escrowId: `${ESCROW}:7` });
    expect(balance).toMatchObject({ releasedOrders: 1, feesPaidUsdc: order.integratorFeeUsdc });
    // The lock uses the accounts and amounts of the stored order.
    expect(network.lock.mock.calls[0]![0]).toMatchObject({
      depositor: network.parties.merchant,
      recipient: network.parties.user,
      recipientAmount: 30_000_000n,
      reward: 450_000n,
      insurance: 30_000n,
      paymentTimeoutSecs: 300,
      confirmationTimeoutSecs: 900,
    });
    // No request sets the status: the API is only asked for a quote and an order.
    const posted = requests.mock.calls.filter(([, init]) => init?.method === 'POST');
    expect(posted.map(([url]) => new URL(String(url)).pathname)).toEqual([
      '/v1/quotes',
      '/v1/orders',
    ]);
    expect(lines.join('\n')).toContain('simulated');
  });

  it('does not show the orders of other people on the same escrow', async () => {
    const network = fakeNetwork();
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
    network.events.push({
      txHash: 'e'.repeat(64),
      eventIndex: 0,
      escrow: { chain: CHAIN, escrowId: `${ESCROW}:6` },
      externalRef: 'a'.repeat(64),
      status: 'escrow_locked',
      at: new Date().toISOString(),
    });
    const { lines, done } = run(network);
    await done;
    expect(warned).not.toHaveBeenCalled();
    expect(lines.join('\n')).not.toContain('unknown_order');
  });

  it('fails when the network does not report the order as released', async () => {
    const network = fakeNetwork();
    const { userBalance } = network.parties;
    network.parties.userBalance = async () => {
      network.setState(null);
      return userBalance();
    };
    await expect(run(network).done).rejects.toThrow('The network reports the order as missing');
  });

  it('fails when the user did not receive the USDC', async () => {
    const network = fakeNetwork();
    network.parties.userBalance = async () => 1n;
    await expect(run(network).done).rejects.toThrow('The user holds 0.0000001 USDC');
  });

  it('fails when the API never sees the event', async () => {
    const network = fakeNetwork();
    network.parties.markPaid = async () => ({ hash: 'f'.repeat(64) });
    await expect(run(network).done).rejects.toThrow(
      'The API still reports the order as escrow_locked, not fiat_sent',
    );
  });
});
