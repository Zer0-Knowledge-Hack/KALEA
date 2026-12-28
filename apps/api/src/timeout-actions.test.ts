import { describe, expect, it, vi } from 'vitest';
import type { FeeSponsorPort, SettlementPort, SignedTx } from '@kalea/settlement';
import type { AccountRef, Order } from '@kalea/shared';
import { createTimeoutActions } from './timeout-actions.js';

const CHAIN = 'stellar:testnet';
const CONTRACT = 'CCR73MFQ7LAKWAGYZZAD3L72XZSODDOTI7AB6YV7BMTOCMVAQO5434OH';
const SPONSOR = `${CHAIN}:GSPONSOR` as AccountRef;
const order = (overrides: Partial<Order> = {}) =>
  ({ id: 'ord_1', chain: CHAIN, escrowId: `${CONTRACT}:7`, ...overrides }) as Order;

function ports() {
  const calls: string[] = [];
  const submitted: SignedTx[] = [];
  const settlement = {
    chain: CHAIN as typeof CHAIN,
    buildExpire: vi.fn<SettlementPort['buildExpire']>(async (ref) => ({
      chain: CHAIN,
      payload: `expire ${ref.escrowId}`,
    })),
    buildDispute: vi.fn<SettlementPort['buildDispute']>(async (ref, caller) => ({
      chain: CHAIN,
      payload: `dispute ${ref.escrowId} by ${caller}`,
    })),
    submit: vi.fn<SettlementPort['submit']>(async (signed) => {
      submitted.push(signed);
      return { chain: CHAIN, txHash: 'ab'.repeat(32) };
    }),
  };
  const sponsor: FeeSponsorPort = {
    chain: CHAIN,
    async sponsor(signed, built) {
      calls.push(`${signed.signedPayload} = ${built.payload}`);
      return { chain: CHAIN, signedPayload: `sponsored ${signed.signedPayload}` };
    },
  };
  const actions = createTimeoutActions({
    settlement,
    sponsor,
    sponsorAccount: SPONSOR,
    escrowContractId: CONTRACT,
  });
  return { actions, settlement, calls, submitted };
}

describe('createTimeoutActions', () => {
  it('builds, sponsors and submits expire', async () => {
    const { actions, calls, submitted } = ports();
    await actions.submitExpire(order());

    const built = `expire ${CONTRACT}:7`;
    expect(calls).toEqual([`${built} = ${built}`]);
    expect(submitted).toEqual([{ chain: CHAIN, signedPayload: `sponsored ${built}` }]);
  });

  it('logs the transaction it paid for', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await ports().actions.submitExpire(order());

    expect(log).toHaveBeenCalledWith('Order timeout submitted:', {
      orderId: 'ord_1',
      action: 'expire',
      txHash: 'ab'.repeat(32),
    });
    log.mockRestore();
  });

  it('disputes with the fee sponsor as the caller', async () => {
    const { actions, submitted } = ports();
    await actions.submitDispute(order());

    expect(submitted).toEqual([
      { chain: CHAIN, signedPayload: `sponsored dispute ${CONTRACT}:7 by ${SPONSOR}` },
    ]);
  });

  it('rejects when the network refuses the submission', async () => {
    const { actions, settlement } = ports();
    settlement.submit.mockRejectedValueOnce(new Error('refused'));
    await expect(actions.submitExpire(order())).rejects.toThrow('refused');
  });

  it('handles only orders with an escrow of the watched contract', () => {
    const { actions } = ports();
    expect(actions.handles(order())).toBe(true);
    expect(actions.handles(order({ escrowId: null }))).toBe(false);
    expect(actions.handles(order({ escrowId: 'sim_escrow_1' }))).toBe(false);
    expect(actions.handles(order({ chain: 'stellar:pubnet' }))).toBe(false);
  });
});
