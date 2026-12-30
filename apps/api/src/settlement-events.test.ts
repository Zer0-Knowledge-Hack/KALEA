import type { Persistence } from './persistence/port.js';
import { createStellarKeypair, createStellarSettlementReader } from '@kalea/chain-stellar';
import { recordedTestnetRpc } from '@kalea/chain-stellar/testing';
import type { DeferredPayment, EscrowState, SettlementEvent } from '@kalea/settlement';
import { fromBaseUnits, toBaseUnits, type Order } from '@kalea/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { seedOf } from './app.js';
import { hashApiKey } from './auth.js';
import { escrowTermsOf, externalRefOf } from './escrow-terms.js';
import { createMemoryPersistence } from './persistence/memory.js';
import {
  createEscrowEventProcessor,
  cursorStoreOf,
  type EventProblem,
} from './settlement-events.js';
import { reconcileOpenOrders, type ReconciliationProblem } from './settlement-reconciliation.js';
import { END_USER, KEYS, T0, buyBo, setup, SEEDED } from './test-helpers.js';

const CHAIN = 'stellar:testnet';
const LOCKED_AT = T0 + 20_000;
const iso = (ms: number) => new Date(ms).toISOString();
/** When the API processes the events: later than their time on the network. */
const PROCESSED_AT = LOCKED_AT + 60_000;
const account = () => `${CHAIN}:${createStellarKeypair().publicKey}` as const;

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** A stored order, the escrow that matches it, and a processor that reads that escrow. */
async function placed() {
  const persistence = createMemoryPersistence(
    seedOf({
      integratorKeys: [{ integratorId: 'int_wallet', keyHash: hashApiKey(KEYS.wallet) }],
      merchantAccounts: [{ merchantId: 'mer_andes', account: createStellarKeypair().publicKey }],
    }),
  );
  const { call, placeOrder } = setup({
    persistence,
    paymentTimeoutSecs: 300,
    confirmationTimeoutSecs: 900,
  });
  const { id } = (await (await placeOrder(buyBo)).json()).order;
  const order = async () => (await persistence.orders.get(id))!;
  const stored = await order();
  const { paymentTimeoutSecs, ...terms } = escrowTermsOf(stored);
  const chain: {
    escrow: EscrowState | null;
    deferred: DeferredPayment[];
    error?: Error;
    onRead?: () => unknown;
  } = {
    escrow: {
      ...terms,
      ref: { chain: CHAIN, escrowId: 'C1:7' },
      status: 'escrow_locked',
      paymentDeadline: iso(LOCKED_AT + paymentTimeoutSecs * 1000),
    },
    deferred: [],
  };
  const problems: EventProblem[] = [];
  const process = createEscrowEventProcessor({
    persistence,
    settlement: {
      getEscrow: async () => {
        if (chain.error) throw chain.error;
        return chain.escrow;
      },
      getDeferredPayments: async () => {
        if (chain.error) throw chain.error;
        return chain.deferred;
      },
    },
    now: () => PROCESSED_AT,
    report: (problem) => problems.push(problem),
  });
  let index = 0;
  /** The chain reaches `status` and emits its event. */
  const emit = async (
    status: SettlementEvent['status'],
    { escrowId = 'C1:7', at = LOCKED_AT, now = status } = {},
  ) => {
    if (chain.escrow)
      chain.escrow = { ...chain.escrow, status: now, ref: { chain: CHAIN, escrowId } };
    const event: SettlementEvent = {
      txHash: 'tx',
      eventIndex: index++,
      escrow: { chain: CHAIN, escrowId },
      externalRef: terms.externalRef,
      status,
      at: iso(at),
    };
    await process(event);
    return event;
  };
  const payoutOf = (kind: DeferredPayment['kind']): DeferredPayment => ({
    kind,
    recipient:
      kind === 'reward'
        ? ('stellar:testnet:GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ' as const)
        : ('stellar:testnet:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5' as const),
    amount: {
      units: toBaseUnits(
        kind === 'reward' ? stored.breakdown.merchantRewardUsdc : stored.breakdown.insuranceUsdc,
        7,
        'floor',
      ),
      decimals: 7,
    },
  });
  /** A payout event from the escrow; `deferred` lists what it still owes after the event. */
  const emitPayout = async (
    outcome: 'deferred' | 'paid',
    kind: DeferredPayment['kind'],
    {
      escrowId = 'C1:7',
      at = LOCKED_AT,
      deferred = outcome === 'deferred'
        ? [...chain.deferred, payoutOf(kind)]
        : chain.deferred.filter((p) => p.kind !== kind),
    } = {},
  ) => {
    chain.deferred = deferred;
    if (chain.escrow) chain.escrow = { ...chain.escrow, status: 'released' };
    const event: SettlementEvent = {
      txHash: 'tx',
      eventIndex: index++,
      escrow: { chain: CHAIN, escrowId },
      externalRef: terms.externalRef,
      status: 'released',
      payout: { outcome, ...payoutOf(kind) },
      at: iso(at),
    };
    await process(event);
    return event;
  };
  const reconciled: ReconciliationProblem[] = [];
  const reads: string[] = [];
  /** Checks the open orders against the chain, one hour after the lock unless told otherwise. */
  const reconcile = (now = LOCKED_AT + 3_600_000) =>
    reconcileOpenOrders({
      persistence,
      settlement: {
        chain: CHAIN,
        getEscrow: async (ref) => {
          reads.push(ref.escrowId);
          if (chain.error) throw chain.error;
          return chain.escrow?.ref.escrowId === ref.escrowId ? chain.escrow : null;
        },
        getDeferredPayments: async (ref) => {
          if (chain.error) throw chain.error;
          return chain.escrow?.ref.escrowId === ref.escrowId ? chain.deferred : [];
        },
        findEscrow: async (depositor, externalRef) => {
          reads.push(externalRef);
          await chain.onRead?.();
          if (chain.error) throw chain.error;
          const { escrow } = chain;
          return escrow?.depositor === depositor && escrow.externalRef === externalRef
            ? escrow
            : null;
        },
      },
      now: () => now,
      report: (problem) => reconciled.push(problem),
    });
  return {
    persistence,
    call,
    order,
    id: id as string,
    chain,
    problems,
    process,
    emit,
    emitPayout,
    payoutOf,
    reconcile,
    reconciled,
    reads,
  };
}

describe('escrow events', () => {
  it('moves a buy order from the lock to the release and settles its fee once', async () => {
    const { persistence, order, emit, process, problems } = await placed();
    const balance = async () =>
      (await persistence.integrators.get('int_wallet'))!.prefundedBalanceUsdc;
    const before = await balance();

    await emit('escrow_locked');
    expect(await order()).toMatchObject({
      status: 'escrow_locked',
      escrowId: 'C1:7',
      paymentDeadline: iso(LOCKED_AT + 300_000),
      updatedAt: iso(LOCKED_AT),
    });
    await emit('fiat_sent', { at: LOCKED_AT + 60_000 });
    expect((await order()).status).toBe('fiat_sent');
    const releasedAt = LOCKED_AT + 90_000;
    const released = await emit('released', { at: releasedAt });
    await process(released);

    const final = await order();
    expect(final).toMatchObject({
      status: 'released',
      escrowId: 'C1:7',
      updatedAt: iso(releasedAt),
    });
    expect(await balance()).toBeCloseTo(before - final.breakdown.integratorFeeUsdc, 7);
    expect(await persistence.ledger.fees('int_wallet')).toHaveLength(1);
    expect(await persistence.ledger.rewards('mer_andes')).toEqual([
      expect.objectContaining({
        releasedAt: iso(releasedAt),
        unlockAt: iso(releasedAt + 7 * 24 * 60 * 60_000),
      }),
    ]);
    expect(problems).toEqual([]);
  });

  it('keeps a deferred reward pending until its retry pays it, then locks it for 7 days', async () => {
    const { persistence, order, id, emit, emitPayout, process } = await placed();
    await emit('escrow_locked');
    await emit('fiat_sent');
    const releasedAt = LOCKED_AT + 90_000;
    await emitPayout('deferred', 'reward', { at: releasedAt });
    await emit('released', { at: releasedAt });
    const final = await order();
    const reward = final.breakdown.merchantRewardUsdc;
    expect(final.status).toBe('released');
    expect(await persistence.ledger.rewards('mer_andes')).toEqual([]);
    expect(await persistence.ledger.pendingRewardUsdc('mer_andes')).toBeCloseTo(reward, 7);
    expect(await persistence.ledger.insuranceUsdc()).toBeCloseTo(final.breakdown.insuranceUsdc, 7);
    expect(await persistence.ledger.deferredPayouts(id)).toEqual([
      expect.objectContaining({
        orderId: id,
        kind: 'reward',
        amountUsdc: reward,
        deferredAt: iso(releasedAt),
        paidAt: null,
      }),
    ]);

    const paidAt = releasedAt + 60_000;
    const retried = await emitPayout('paid', 'reward', { at: paidAt });
    await process(retried);
    expect(await persistence.ledger.pendingRewardUsdc('mer_andes')).toBe(0);
    expect(await persistence.ledger.rewards('mer_andes')).toEqual([
      expect.objectContaining({
        orderId: id,
        amountUsdc: reward,
        releasedAt: iso(releasedAt),
        unlockAt: iso(paidAt + 7 * 24 * 60 * 60_000),
      }),
    ]);
    expect(await persistence.ledger.deferredPayouts(id)).toEqual([
      expect.objectContaining({ kind: 'reward', paidAt: iso(paidAt) }),
    ]);
  });

  it('keeps a deferred insurance contribution pending until its retry credits it once', async () => {
    const { persistence, order, id, emit, emitPayout, process } = await placed();
    await emit('escrow_locked');
    await emit('fiat_sent');
    const releasedAt = LOCKED_AT + 90_000;
    await emitPayout('deferred', 'insurance', { at: releasedAt });
    await emit('released', { at: releasedAt });
    const final = await order();
    const insurance = final.breakdown.insuranceUsdc;
    expect(await persistence.ledger.pendingDeferredPayouts()).toEqual([
      expect.objectContaining({ orderId: id, kind: 'insurance', paidAt: null }),
    ]);
    expect(await persistence.ledger.insuranceUsdc()).toBe(0);
    expect(await persistence.ledger.rewards('mer_andes')).toEqual([
      expect.objectContaining({ amountUsdc: final.breakdown.merchantRewardUsdc }),
    ]);

    const paidAt = releasedAt + 60_000;
    const retried = await emitPayout('paid', 'insurance', { at: paidAt });
    await process(retried);
    expect(await persistence.ledger.pendingDeferredPayouts()).toEqual([]);
    expect(await persistence.ledger.insuranceUsdc()).toBeCloseTo(insurance, 7);
    expect(await persistence.ledger.deferredPayouts(id)).toEqual([
      expect.objectContaining({ kind: 'insurance', paidAt: iso(paidAt) }),
    ]);
  });

  it('learns a deferral from the release event when the payout event was missed', async () => {
    const { persistence, order, id, chain, emit, payoutOf } = await placed();
    await emit('escrow_locked');
    await emit('fiat_sent');
    chain.escrow = { ...chain.escrow!, status: 'released' };
    chain.deferred = [payoutOf('reward')];
    const releasedAt = LOCKED_AT + 120_000;
    await emit('released', { at: releasedAt });
    const final = await order();
    expect(final.status).toBe('released');
    expect(await persistence.ledger.rewards('mer_andes')).toEqual([]);
    expect(await persistence.ledger.pendingRewardUsdc('mer_andes')).toBeCloseTo(
      final.breakdown.merchantRewardUsdc,
      7,
    );
    expect(await persistence.ledger.deferredPayouts(id)).toEqual([
      expect.objectContaining({ kind: 'reward', deferredAt: iso(releasedAt), paidAt: null }),
    ]);
  });

  it('reconciles a missed deferred release and a missed retry, crediting each part once', async () => {
    const { persistence, order, id, chain, emit, payoutOf, reconcile } = await placed();
    await emit('escrow_locked');
    await emit('fiat_sent');
    chain.escrow = { ...chain.escrow!, status: 'released' };
    chain.deferred = [payoutOf('reward'), payoutOf('insurance')];
    const checkedAt = LOCKED_AT + 4_000_000;
    await reconcile(checkedAt);
    const final = await order();
    expect(final.status).toBe('released');
    expect(await persistence.ledger.rewards('mer_andes')).toEqual([]);
    expect(await persistence.ledger.pendingRewardUsdc('mer_andes')).toBeCloseTo(
      final.breakdown.merchantRewardUsdc,
      7,
    );
    expect(await persistence.ledger.insuranceUsdc()).toBe(0);
    expect(
      (await persistence.ledger.deferredPayouts(id)).map(({ kind, paidAt }) => ({ kind, paidAt })),
    ).toEqual([
      { kind: 'reward', paidAt: null },
      { kind: 'insurance', paidAt: null },
    ]);

    // A node that has not seen the release yet reports nothing deferred too; do not credit from that answer.
    chain.escrow = { ...chain.escrow!, status: 'fiat_sent' };
    chain.deferred = [];
    await reconcile(checkedAt + 30_000);
    expect(await persistence.ledger.rewards('mer_andes')).toEqual([]);
    expect(await persistence.ledger.pendingRewardUsdc('mer_andes')).toBeCloseTo(
      final.breakdown.merchantRewardUsdc,
      7,
    );
    expect(await persistence.ledger.insuranceUsdc()).toBe(0);

    chain.escrow = { ...chain.escrow!, status: 'released' };
    const paidAt = checkedAt + 60_000;
    await reconcile(paidAt);
    await reconcile(paidAt + 1_000);
    expect(await persistence.ledger.pendingRewardUsdc('mer_andes')).toBe(0);
    expect(await persistence.ledger.insuranceUsdc()).toBeCloseTo(final.breakdown.insuranceUsdc, 7);
    expect(await persistence.ledger.rewards('mer_andes')).toEqual([
      expect.objectContaining({
        amountUsdc: final.breakdown.merchantRewardUsdc,
        releasedAt: iso(checkedAt),
        unlockAt: iso(paidAt + 7 * 24 * 60 * 60_000),
      }),
    ]);
  });

  it('shares the reconciliation limit with pending deferred payouts and reaches each over passes', async () => {
    const { persistence, order, chain, payoutOf } = await placed();
    const template = await order();
    const ids = ['ord_p0', 'ord_p1', 'ord_p2', 'ord_p3'];
    for (const [i, id] of ids.entries()) {
      await persistence.orders.save(
        { ...template, id, quoteId: `qte_p${i}`, status: 'released', escrowId: `C1:${100 + i}` },
        SEEDED,
      );
      await persistence.ledger.addDeferredPayout({
        orderId: id,
        merchantId: 'mer_andes',
        kind: 'reward',
        amountUsdc: 1.5,
        deferredAt: iso(LOCKED_AT),
      });
    }
    await persistence.orders.save({ ...template, status: 'released' }, SEEDED);
    const terms = chain.escrow!;
    const checked: string[] = [];
    let deferredCalls = 0;
    const run = () =>
      reconcileOpenOrders({
        persistence,
        settlement: {
          chain: CHAIN,
          getEscrow: async (ref) => {
            checked.push(ref.escrowId);
            return { ...terms, status: 'released', ref };
          },
          getDeferredPayments: async () => {
            deferredCalls++;
            return [payoutOf('reward')];
          },
          findEscrow: async () => null,
        },
        now: () => LOCKED_AT + 5_000_000,
        limit: 1,
      });
    for (let i = 0; i < 80; i++) await run();
    expect(new Set(checked)).toEqual(new Set(ids.map((_, i) => `C1:${100 + i}`)));
    expect(deferredCalls).toBe(80);
  });

  it('applies the resolution of a dispute, which no API actor can do', async () => {
    for (const outcome of ['released', 'cancelled'] as const) {
      const { order, emit, problems } = await placed();
      for (const status of ['escrow_locked', 'fiat_sent', 'disputed', outcome] as const)
        await emit(status);
      expect((await order()).status).toBe(outcome);
      expect(problems).toEqual([]);
    }
  });

  it('applies events one by one when the chain is already ahead of them', async () => {
    const { order, emit, problems } = await placed();
    await emit('escrow_locked', { now: 'released' });
    expect((await order()).status).toBe('escrow_locked');
    await emit('fiat_sent', { now: 'released' });
    await emit('released', { now: 'released' });
    expect((await order()).status).toBe('released');
    expect(problems).toEqual([]);
  });

  it('ignores an event that contradicts the chain', async () => {
    const { order, emit, problems } = await placed();
    await emit('escrow_locked');
    await emit('fiat_sent', { now: 'expired' });
    expect((await order()).status).toBe('escrow_locked');
    expect(problems).toMatchObject([{ reason: 'chain_disagrees', onChain: 'expired' }]);
  });

  it('retries an event while the node that answers is behind it', async () => {
    const { order, chain, emit, process, problems } = await placed();
    const locked = await emit('escrow_locked');
    const sent = { ...locked, eventIndex: 9, status: 'fiat_sent' } as const;
    await expect(process(sent)).rejects.toThrow('behind');
    chain.escrow = { ...chain.escrow!, status: 'fiat_sent' };
    await process(sent);
    expect((await order()).status).toBe('fiat_sent');
    expect(problems).toEqual([]);
  });

  it('reports an order that cannot have an escrow instead of failing on every retry', async () => {
    const { persistence, order, emit, problems } = await placed();
    const stored = await order();
    await persistence.orders.save(
      {
        ...stored,
        breakdown: { ...stored.breakdown, recipientUsdc: 0.5 },
      },
      SEEDED,
    );
    await emit('escrow_locked');
    expect((await order()).status).toBe('created');
    expect(problems).toMatchObject([{ reason: 'terms_mismatch', fields: ['order'] }]);
  });

  const other = account();
  const tampered: [string, Partial<EscrowState>][] = [
    ['depositor', { depositor: other }],
    ['recipient', { recipient: other }],
    ['merchant', { merchant: END_USER as EscrowState['merchant'] }],
    ['recipientAmount', { recipientAmount: { units: 999_999_999n, decimals: 7 } }],
    ['recipientAmount', { recipientAmount: { units: 1_000_000_000n, decimals: 6 } }],
    ['reward', { reward: { units: 0n, decimals: 7 } }],
    ['insurance', { insurance: { units: 0n, decimals: 7 } }],
    ['confirmationTimeoutSecs', { confirmationTimeoutSecs: 60 }],
    ['paymentTimeoutSecs', { paymentDeadline: iso(LOCKED_AT + 60_000) }],
    ['externalRef', { externalRef: externalRefOf('another') }],
  ];
  it.each(tampered)('rejects a lock with another %s and does not stop', async (field, change) => {
    const { persistence, order, id, chain, emit, problems } = await placed();
    chain.escrow = { ...chain.escrow!, ...change };
    const event = await emit('escrow_locked');
    expect(await order()).toMatchObject({ status: 'created', escrowId: null });
    expect(problems).toEqual([{ reason: 'terms_mismatch', orderId: id, fields: [field], event }]);
    expect(
      await persistence.chainEvents.isApplied({ chain: CHAIN, txHash: 'tx', eventIndex: 0 }),
    ).toBe(true);
  });

  it('does not let a rejected escrow cancel or expire the order', async () => {
    for (const status of ['cancelled', 'expired'] as const) {
      const { order, chain, emit, problems } = await placed();
      chain.escrow = { ...chain.escrow!, paymentDeadline: iso(LOCKED_AT + 60_000) };
      await emit('escrow_locked');
      await emit(status);
      expect((await order()).status).toBe('created');
      expect(problems.map((p) => p.reason)).toEqual(['terms_mismatch', 'other_escrow']);
    }
  });

  it('ignores events of an escrow other than the one of the order', async () => {
    const { order, emit, problems } = await placed();
    await emit('escrow_locked');
    await emit('escrow_locked', { escrowId: 'C1:8' });
    await emit('fiat_sent', { escrowId: 'C1:8' });
    expect(await order()).toMatchObject({ status: 'escrow_locked', escrowId: 'C1:7' });
    expect(problems.map((p) => p.reason)).toEqual(['other_escrow', 'other_escrow']);
  });

  it('reports an escrow that names no order', async () => {
    const { process, problems } = await placed();
    const event: SettlementEvent = {
      txHash: 'x',
      eventIndex: 0,
      escrow: { chain: CHAIN, escrowId: 'C1:9' },
      externalRef: externalRefOf('nobody'),
      status: 'escrow_locked',
      at: iso(LOCKED_AT),
    };
    await process(event);
    expect(problems).toEqual([{ reason: 'unknown_order', event }]);
  });

  it('keeps a closed order closed when its lock lands late, and remembers the escrow', async () => {
    const { persistence, call, order, id, emit, problems } = await placed();
    expect(
      (await call(`/v1/orders/${id}/cancel`, { method: 'POST', key: KEYS.wallet })).status,
    ).toBe(200);
    await emit('escrow_locked');
    expect(await order()).toMatchObject({
      status: 'cancelled',
      escrowId: 'C1:7',
      paymentDeadline: iso(LOCKED_AT + 300_000),
      updatedAt: iso(PROCESSED_AT),
    });
    await emit('expired');
    expect((await order()).status).toBe('cancelled');
    expect(await persistence.ledger.fees('int_wallet')).toEqual([]);
    expect(problems.map((p) => p.reason)).toEqual(['order_closed', 'order_closed']);
  });

  it('fails without recording the event when the chain cannot be read, so it is retried', async () => {
    const { persistence, order, chain, emit, process } = await placed();
    const event = {
      txHash: 'tx',
      eventIndex: 0,
      escrow: { chain: CHAIN, escrowId: 'C1:7' },
      externalRef: externalRefOf((await order()).id),
      status: 'escrow_locked',
      at: iso(LOCKED_AT),
    } as const;
    chain.error = new Error('RPC down');
    await expect(process(event)).rejects.toThrow('RPC down');
    chain.error = undefined;
    const { escrow } = chain;
    chain.escrow = null;
    await expect(process(event)).rejects.toThrow('not available');
    expect(await persistence.chainEvents.isApplied({ chain: CHAIN, ...event })).toBe(false);
    chain.escrow = escrow;
    await emit('escrow_locked');
    expect((await order()).status).toBe('escrow_locked');
  });

  it('does not record the event when the order cannot be saved', async () => {
    const { persistence, order, emit } = await placed();
    const original = persistence.transaction.bind(persistence);
    persistence.transaction = (work) =>
      original(async (repos) => {
        await work(repos);
        throw new Error('disk full');
      });
    await expect(emit('escrow_locked')).rejects.toThrow('disk full');
    persistence.transaction = original;
    expect((await order()).status).toBe('created');
    expect(
      await persistence.chainEvents.isApplied({ chain: CHAIN, txHash: 'tx', eventIndex: 0 }),
    ).toBe(false);
  });
});

describe('reconciliation of open orders', () => {
  const HOUR = LOCKED_AT + 3_600_000;

  it.each(['escrow_locked', 'fiat_sent', 'disputed', 'released', 'cancelled', 'expired'] as const)(
    'recovers an order whose events were all lost: %s',
    async (status) => {
      const { persistence, order, chain, reconcile, reconciled } = await placed();
      chain.escrow = { ...chain.escrow!, status };
      await reconcile();
      await reconcile();
      expect(await order()).toMatchObject({
        status,
        escrowId: 'C1:7',
        paymentDeadline: iso(LOCKED_AT + 300_000),
        updatedAt: iso(HOUR),
      });
      expect(await persistence.ledger.fees('int_wallet')).toHaveLength(
        status === 'released' ? 1 : 0,
      );
      expect(reconciled).toEqual([]);
    },
  );

  it('recovers the events lost after the lock, including a resolved dispute', async () => {
    const { persistence, order, emit, chain, reconcile, reconciled } = await placed();
    await emit('escrow_locked');
    await emit('fiat_sent');
    chain.escrow = { ...chain.escrow!, status: 'cancelled' };
    await reconcile();
    expect((await order()).status).toBe('cancelled');
    expect(reconciled).toEqual([]);
    expect((await persistence.history.ofOrder((await order()).id)).at(-1)).toMatchObject({
      to: 'cancelled',
      actor: 'system',
      reason: 'reconciliation',
      txHash: null,
    });
  });

  it('lets the late events pass without a problem or a second settlement', async () => {
    const { persistence, order, chain, emit, reconcile, problems } = await placed();
    chain.escrow = { ...chain.escrow!, status: 'released' };
    await reconcile();
    for (const status of ['escrow_locked', 'fiat_sent', 'released'] as const)
      await emit(status, { now: 'released' });
    expect(await order()).toMatchObject({ status: 'released', updatedAt: iso(HOUR) });
    expect(await persistence.ledger.fees('int_wallet')).toHaveLength(1);
    expect(problems).toEqual([]);
  });

  it('still reports a payment marked on an order that the API had closed', async () => {
    const { call, id, emit, problems } = await placed();
    await call(`/v1/orders/${id}/cancel`, { method: 'POST', key: KEYS.wallet });
    await emit('escrow_locked');
    await emit('fiat_sent');
    expect(problems.map((p) => p.reason)).toEqual(['order_closed', 'order_closed']);
  });

  it('changes nothing for an order without an escrow, or when the node is behind', async () => {
    const { order, chain, emit, reconcile, reconciled } = await placed();
    const { escrow } = chain;
    chain.escrow = null;
    await reconcile();
    expect((await order()).status).toBe('created');
    chain.escrow = escrow;
    await emit('escrow_locked');
    await emit('fiat_sent');
    chain.escrow = { ...chain.escrow!, status: 'escrow_locked' };
    await reconcile();
    expect((await order()).status).toBe('fiat_sent');
    expect(reconciled).toEqual([]);
  });

  it('never accepts an escrow whose lock was rejected', async () => {
    const { order, call, id, chain, emit, reconcile, reconciled } = await placed();
    // One second short: only the time of the lock event proves it.
    chain.escrow = { ...chain.escrow!, paymentDeadline: iso(LOCKED_AT + 299_000) };
    await emit('escrow_locked');
    chain.escrow = { ...chain.escrow!, status: 'released' };
    await reconcile();
    expect(await order()).toMatchObject({ status: 'created', escrowId: null });
    expect(reconciled).toEqual([]);
    const view = (await (await call(`/v1/orders/${id}`, { key: KEYS.wallet })).json()).order;
    expect(view).not.toHaveProperty('rejectedEscrowId');
  });

  it('rejects an escrow with other terms, once', async () => {
    const cases: [string, Partial<EscrowState>][] = [
      ['recipientAmount', { recipientAmount: { units: 1n, decimals: 7 } }],
      ['confirmationTimeoutSecs', { confirmationTimeoutSecs: 60 }],
    ];
    for (const [field, change] of cases) {
      const { order, id, chain, reconcile, reconciled } = await placed();
      chain.escrow = { ...chain.escrow!, ...change };
      await reconcile();
      await reconcile();
      expect(await order()).toMatchObject({ status: 'created', escrowId: null });
      // Once: the rejected escrow is remembered.
      expect(reconciled).toEqual([
        { reason: 'terms_mismatch', orderId: id, escrowId: 'C1:7', fields: [field] },
      ]);
    }
  });

  it('leaves a lock to its event while the payment window is open, because only the event proves it', async () => {
    const { order, chain, emit, reconcile, reconciled, problems } = await placed();
    // 60 seconds instead of 300, locked four minutes after the order.
    chain.escrow = { ...chain.escrow!, paymentDeadline: iso(T0 + 300_000) };
    await reconcile(T0 + 245_000);
    expect(await order()).toMatchObject({ status: 'created', escrowId: null });
    await emit('escrow_locked', { at: T0 + 240_000 });
    expect(await order()).toMatchObject({ status: 'created', escrowId: null });
    expect(problems).toMatchObject([{ reason: 'terms_mismatch', fields: ['paymentTimeoutSecs'] }]);
    expect(reconciled).toEqual([]);
  });

  it('reports a wrong payment window when the event arrives after the reconciliation', async () => {
    const { order, chain, emit, reconcile, problems } = await placed();
    chain.escrow = {
      ...chain.escrow!,
      status: 'expired',
      paymentDeadline: iso(LOCKED_AT + 299_000),
    };
    await reconcile();
    await emit('escrow_locked', { now: 'expired' });
    expect((await order()).status).toBe('expired');
    // The order keeps following its escrow.
    expect(await order()).not.toHaveProperty('rejectedEscrowId');
    expect(problems).toMatchObject([{ reason: 'terms_mismatch', fields: ['paymentTimeoutSecs'] }]);
  });

  it('does not reject for good a window that only looks wrong, and lets the event decide', async () => {
    const { order, id, chain, emit, reconcile, reconciled, problems } = await placed();
    // The clock of the network is 90 seconds behind.
    const lockedAt = T0 - 90_000;
    chain.escrow = { ...chain.escrow!, paymentDeadline: iso(lockedAt + 300_000) };
    await reconcile();
    expect(await order()).toMatchObject({ status: 'created', escrowId: null });
    expect(reconciled).toEqual([
      { reason: 'terms_mismatch', orderId: id, escrowId: 'C1:7', fields: ['paymentTimeoutSecs'] },
    ]);
    await emit('escrow_locked', { at: lockedAt });
    expect(await order()).toMatchObject({ status: 'escrow_locked', escrowId: 'C1:7' });
    chain.escrow = { ...chain.escrow!, status: 'released' };
    await reconcile();
    expect((await order()).status).toBe('released');
    expect(problems).toEqual([]);
  });

  it('reports a payment on a closed order even when its dispute is already resolved', async () => {
    const { call, id, emit, problems } = await placed();
    await call(`/v1/orders/${id}/cancel`, { method: 'POST', key: KEYS.wallet });
    await emit('escrow_locked', { now: 'cancelled' });
    await emit('fiat_sent', { now: 'cancelled' });
    expect(problems.map((p) => p.reason)).toEqual(['order_closed', 'order_closed']);
  });

  it.each(['fiat_sent', 'disputed'] as const)(
    'reports %s on an order the API cancelled after its lock',
    async (status) => {
      const { call, id, order, emit, problems } = await placed();
      await emit('escrow_locked');
      await call(`/v1/orders/${id}/cancel`, { method: 'POST', key: KEYS.wallet });
      await emit(status);
      expect((await order()).status).toBe('cancelled');
      expect(problems.map((p) => p.reason)).toEqual(['order_closed']);
    },
  );

  it('respects a change made to the order while the escrow was being read', async () => {
    const moved = await placed();
    moved.chain.onRead = async () =>
      moved.persistence.orders.save(
        {
          ...(await moved.order()),
          status: 'fiat_sent',
          escrowId: 'C1:7',
        },
        SEEDED,
      );
    await moved.reconcile();
    expect((await moved.order()).status).toBe('fiat_sent');

    const cancelled = await placed();
    cancelled.chain.escrow = { ...cancelled.chain.escrow!, status: 'released' };
    cancelled.chain.onRead = () =>
      cancelled.call(`/v1/orders/${cancelled.id}/cancel`, { method: 'POST', key: KEYS.wallet });
    await cancelled.reconcile();
    expect((await cancelled.order()).status).toBe('cancelled');
    expect(await cancelled.persistence.ledger.fees('int_wallet')).toEqual([]);
  });

  it('continues with the other orders after one it cannot settle', async () => {
    const { persistence, order, id, reads, reconcile, reconciled } = await placed();
    const first = await order();
    await persistence.orders.save({ ...first, escrowId: 'old:1', status: 'escrow_locked' }, SEEDED);
    await persistence.orders.save({ ...first, id: 'ord_next', quoteId: 'qte_next' }, SEEDED);
    await reconcile();
    expect(reconciled).toEqual([{ reason: 'escrow_missing', orderId: id, escrowId: 'old:1' }]);
    expect(reads).toEqual(['old:1', externalRefOf('ord_next')]);
  });

  it('ignores the escrows of the API simulation', async () => {
    const { persistence, order, reads, reconcile, reconciled } = await placed();
    await persistence.orders.save(
      {
        ...(await order()),
        escrowId: 'sim_escrow_1',
        status: 'escrow_locked',
      },
      SEEDED,
    );
    await reconcile();
    expect(reads).toEqual([]);
    expect(reconciled).toEqual([]);
  });

  it('checks at most the given number of orders, and reaches all of them over several runs', async () => {
    const { persistence, order } = await placed();
    const first = await order();
    for (const n of [1, 2])
      await persistence.orders.save({ ...first, id: `ord_${n}`, quoteId: `qte_${n}` }, SEEDED);
    const reads: string[] = [];
    const run = (limit: number, signal?: AbortSignal) =>
      reconcileOpenOrders({
        persistence,
        settlement: {
          chain: CHAIN,
          getEscrow: async () => null,
          getDeferredPayments: async () => [],
          findEscrow: async (_, externalRef) => {
            reads.push(externalRef);
            return null;
          },
        },
        limit,
        ...(signal ? { signal } : {}),
      });
    await run(2);
    expect(new Set(reads).size).toBe(2);
    expect(reads).toHaveLength(2);
    for (let i = 0; i < 80; i++) await run(1);
    expect(reads).toHaveLength(82);
    expect(new Set(reads).size).toBe(3);
    await run(3, AbortSignal.abort());
    expect(reads).toHaveLength(82);
  });

  it('checks every order even if the report callback throws', async () => {
    const { persistence, order, chain } = await placed();
    await persistence.orders.save(
      { ...(await order()), id: 'ord_next', quoteId: 'qte_next' },
      SEEDED,
    );
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const report = vi.fn(() => {
      throw new Error('broken callback');
    });
    const fail = () => Promise.reject(new Error('RPC down'));
    await reconcileOpenOrders({
      persistence,
      settlement: {
        chain: chain.escrow!.ref.chain,
        getEscrow: fail,
        getDeferredPayments: fail,
        findEscrow: fail,
      },
      report,
    });
    expect(report).toHaveBeenCalledTimes(2);
    logged.mockRestore();
  });

  it('reports a chain that cannot be read and changes nothing', async () => {
    const { order, id, chain, reconcile, reconciled } = await placed();
    chain.error = new Error('RPC down');
    await reconcile();
    expect((await order()).status).toBe('created');
    expect(reconciled).toEqual([{ reason: 'unreadable', orderId: id, error: chain.error }]);
  });
});

describe('recorded testnet run', () => {
  /** Recorded orders 0 to 5: how each one ended. */
  const OUTCOMES = ['released', 'cancelled', 'expired', 'released', 'cancelled', 'released'];

  /** The recorded escrows and an order for each one, still `created`. */
  async function recordedOrders() {
    const recorded = await recordedTestnetRpc();
    cleanups.push(recorded.close);
    const persistence = createMemoryPersistence(
      seedOf({ integratorKeys: [], merchantAccounts: [] }),
    );
    const errors: unknown[] = [];
    const reader = createStellarSettlementReader({
      chain: CHAIN,
      rpcUrl: recorded.url,
      escrowContractId: recorded.contractId,
      cursor: cursorStoreOf(persistence, CHAIN),
      pollIntervalMs: 5,
      onError: (error) => errors.push(error),
    });

    // The recorded references are not hashes of order ids, so both sides of the comparison are translated.
    const ids = new Map<string, string>();
    const translate = <T extends { externalRef: string }>(value: T): T => ({
      ...value,
      externalRef: externalRefOf(ids.get(value.externalRef)!),
    });
    for (const [n] of OUTCOMES.entries()) {
      const escrow = (await reader.getEscrow({
        chain: CHAIN,
        escrowId: `${recorded.contractId}:${n}`,
      }))!;
      ids.set(escrow.externalRef, `ord_${n}`);
      const buy = escrow.depositor === escrow.merchant;
      const usdc = ({ units, decimals }: EscrowState['reward']) => fromBaseUnits(units, decimals);
      await persistence.orders.save(
        {
          id: `ord_${n}`,
          quoteId: `qte_${n}`,
          integratorId: 'int_wallet',
          merchantId: 'mer_andes',
          chain: CHAIN,
          side: buy ? 'buy' : 'sell',
          endUserAccount: buy ? escrow.recipient : escrow.depositor,
          merchantAccount: escrow.merchant,
          breakdown: {
            midRate: 1,
            recipientUsdc: usdc(escrow.recipientAmount),
            merchantRewardUsdc: usdc(escrow.reward),
            insuranceUsdc: usdc(escrow.insurance),
            escrowUsdc: 0,
            integratorFeeUsdc: 0.1,
          },
          paymentTimeoutSecs: n === 2 ? 60 : 3600,
          confirmationTimeoutSecs: escrow.confirmationTimeoutSecs,
          paymentDeadline: null,
          escrowId: null,
          status: 'created',
          createdAt: iso(Date.parse(escrow.paymentDeadline) - (n === 2 ? 60_000 : 3_600_000)),
        } as Order,
        SEEDED,
      );
    }

    const statuses = async () =>
      Promise.all(OUTCOMES.map(async (_, n) => (await persistence.orders.get(`ord_${n}`))!.status));

    /** The recorded reference behind the one derived from an order id. */
    const original = (externalRef: string) =>
      [...ids].find(([, id]) => externalRefOf(id) === externalRef)![0];
    return { reader, persistence, errors, statuses, translate, original };
  }

  it('replays the escrows of testnet through the Stellar reader and resumes after a restart', async () => {
    const { reader, persistence, errors, statuses, translate } = await recordedOrders();
    const problems: EventProblem[] = [];
    const process = createEscrowEventProcessor({
      persistence,
      settlement: {
        getEscrow: async (ref) => {
          const escrow = await reader.getEscrow(ref);
          return escrow && translate(escrow);
        },
        getDeferredPayments: async () => [],
      },
      report: (problem) => problems.push(problem),
    });
    // The first run stops halfway, as a restart does; the second one continues from the stored cursor.
    let handled = 0;
    const stop = reader.watch(async (event) => {
      if (handled === 9) throw new Error('stopped');
      await process(translate(event));
      handled++;
    });
    await vi.waitFor(() => expect(errors.length).toBeGreaterThan(0), 4_000);
    stop();
    expect(await statuses()).not.toEqual(OUTCOMES);

    const seen: SettlementEvent[] = [];
    cleanups.push(
      reader.watch(async (event) => {
        seen.push(event);
        await process(translate(event));
      }),
    );
    await vi.waitFor(async () => expect(await statuses()).toEqual(OUTCOMES), 4_000);
    expect(seen.length).toBeLessThan(18);
    expect(problems).toEqual([]);
    expect(await persistence.ledger.fees('int_wallet')).toHaveLength(3);
  });

  it('recovers the escrows of testnet without any event', async () => {
    const { reader, persistence, statuses, translate, original } = await recordedOrders();
    const problems: ReconciliationProblem[] = [];
    await reconcileOpenOrders({
      persistence,
      settlement: {
        chain: CHAIN,
        getEscrow: reader.getEscrow,
        getDeferredPayments: reader.getDeferredPayments,
        findEscrow: async (depositor, externalRef) => {
          const escrow = await reader.findEscrow(depositor, original(externalRef));
          return escrow && translate(escrow);
        },
      },
      report: (problem) => problems.push(problem),
    });
    expect(await statuses()).toEqual(OUTCOMES);
    expect(await persistence.ledger.fees('int_wallet')).toHaveLength(3);
    expect(problems).toEqual([]);
  });
});

describe('the history of escrow events', () => {
  it('adds one entry when the same event is applied twice', async () => {
    const { persistence, emit, process, order } = await placed();
    const event = await emit('escrow_locked');
    await process(event);
    const history = await persistence.history.ofOrder((await order()).id);
    expect(history).toHaveLength(2);
    expect(history[1]).toMatchObject({
      outcome: 'applied',
      from: 'created',
      to: 'escrow_locked',
      actor: 'chain',
      reason: 'escrow_event',
      txHash: 'tx',
      at: iso(LOCKED_AT),
    });
  });

  it('records an event that was not applied to its order', async () => {
    const { persistence, emit, order } = await placed();
    await emit('released', { escrowId: 'C1:99' });
    expect((await persistence.history.ofOrder((await order()).id))[1]).toMatchObject({
      outcome: 'rejected',
      from: 'created',
      to: 'released',
      reason: 'other_escrow',
      txHash: 'tx',
    });
    expect((await order()).status).toBe('created');
  });

  it('reports an event that names no stored order and stores no entry for it', async () => {
    const { persistence, process, problems } = await placed();
    const recorded: unknown[] = [];
    const transaction = persistence.transaction.bind(persistence);
    persistence.transaction = (work) =>
      transaction((repos) =>
        work({
          ...repos,
          history: {
            ...repos.history,
            recordRejection: async (entry) => void recorded.push(entry),
          },
        }),
      );
    const event: SettlementEvent = {
      txHash: 'stray',
      eventIndex: 0,
      escrow: { chain: CHAIN, escrowId: 'C1:8' },
      externalRef: 'ff'.repeat(32),
      status: 'escrow_locked',
      at: iso(LOCKED_AT),
    };
    await process(event);
    expect(problems).toEqual([{ reason: 'unknown_order', event }]);
    expect(recorded).toEqual([]);
  });

  const rejections = async (persistence: Persistence, id: string) =>
    (await persistence.history.ofOrder(id)).filter((e) => e.outcome === 'rejected');

  it('records once that the reconciliation rejected an escrow, even if its event follows', async () => {
    const { persistence, id, chain, emit, reconcile } = await placed();
    chain.escrow = { ...chain.escrow!, confirmationTimeoutSecs: 60 };
    await reconcile();
    await reconcile();
    const entry = {
      orderId: id,
      outcome: 'rejected',
      from: 'created',
      to: 'escrow_locked',
      actor: 'system',
      reason: 'terms_mismatch',
      txHash: null,
      evidenceHash: null,
    };
    expect(await rejections(persistence, id)).toMatchObject([entry]);
    await emit('escrow_locked');
    expect(await rejections(persistence, id)).toMatchObject([entry]);
  });

  it('records one entry when the event rejects the escrow before the reconciliation', async () => {
    const { persistence, id, chain, emit, reconcile } = await placed();
    chain.escrow = { ...chain.escrow!, confirmationTimeoutSecs: 60 };
    await emit('escrow_locked');
    await reconcile();
    expect(await rejections(persistence, id)).toMatchObject([
      { actor: 'chain', reason: 'terms_mismatch' },
    ]);
  });

  it('adds no entry for later events of an escrow whose lock was rejected', async () => {
    const { persistence, id, chain, emit, problems } = await placed();
    chain.escrow = { ...chain.escrow!, confirmationTimeoutSecs: 60 };
    await emit('escrow_locked');
    await emit('fiat_sent');
    await emit('released');
    expect(await rejections(persistence, id)).toMatchObject([{ reason: 'terms_mismatch' }]);
    expect(problems.map((p) => p.reason)).toEqual([
      'terms_mismatch',
      'other_escrow',
      'other_escrow',
    ]);
    // Another escrow is not covered by the rejected one.
    await emit('fiat_sent', { escrowId: 'C1:8' });
    expect(await rejections(persistence, id)).toMatchObject([
      { reason: 'terms_mismatch' },
      { reason: 'other_escrow', to: 'fiat_sent' },
    ]);
  });

  it('adds no entry for later events of an escrow that the reconciliation rejected', async () => {
    const { persistence, id, chain, emit, reconcile } = await placed();
    chain.escrow = { ...chain.escrow!, confirmationTimeoutSecs: 60 };
    await reconcile();
    await emit('fiat_sent');
    expect(await rejections(persistence, id)).toMatchObject([
      { actor: 'system', reason: 'terms_mismatch' },
    ]);
  });

  it('adds one entry for an escrow that locks after its order closed', async () => {
    const { persistence, call, id, emit } = await placed();
    await call(`/v1/orders/${id}/cancel`, { method: 'POST', key: KEYS.wallet });
    await emit('escrow_locked');
    await emit('expired');
    expect(await rejections(persistence, id)).toMatchObject([{ reason: 'order_closed' }]);
  });

  it('records nothing for a payment window that only looks wrong to the reconciliation', async () => {
    const { persistence, id, chain, reconcile } = await placed();
    chain.escrow = { ...chain.escrow!, paymentDeadline: iso(T0 - 90_000 + 300_000) };
    await reconcile();
    await reconcile();
    expect(await rejections(persistence, id)).toEqual([]);
  });
});
