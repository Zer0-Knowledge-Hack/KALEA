import { PGlite } from '@electric-sql/pglite';
import {
  SponsorRejectedError,
  TransactionFailedError,
  TransactionUnknownError,
  type EscrowState,
  type SignedTx,
} from '@kalea/settlement';
import { createStellarKeypair } from '@kalea/chain-stellar';
import type { Order } from '@kalea/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { seedPersistence } from '../app.js';
import { hashApiKey } from '../auth.js';
import { escrowTermsOf } from '../escrow-terms.js';
import { applyTransition } from '../lifecycle.js';
import type { Database, Sql } from '../persistence/database.js';
import { createMemoryPersistence } from '../persistence/memory.js';
import type { Persistence } from '../persistence/port.js';
import { createPostgresPersistence } from '../persistence/postgres.js';
import { createEscrowEventProcessor } from '../settlement-events.js';
import { reconcileOpenOrders } from '../settlement-reconciliation.js';
import { RESOLUTION_EVENT_WAIT_MS } from '../resolution.js';
import { KEYS, T0, buyBo, setup } from '../test-helpers.js';
import {
  ARBITER_SIGNATURES,
  RESOLUTION_WINDOW_MS,
  buildResolution,
  showDispute,
  submitResolution,
  type BuiltFile,
  type DisputeNetwork,
} from './disputes.js';

const CHAIN = 'stellar:testnet';
const ESCROW_ID = 'C1:7';
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// Every pglite test starts its own PostgreSQL, which takes seconds on a slow or busy machine.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });
const databases: PGlite[] = [];
afterEach(async () => {
  for (const db of databases.splice(0)) await db.close();
});
function pgliteDatabase(db: PGlite): Database {
  const sql = (client: Pick<PGlite, 'query'>): Sql => ({
    query: (text, params) => client.query<any>(text, params),
  });
  return {
    ...sql(db),
    transaction: (work) => db.transaction((tx) => work(sql(tx as unknown as PGlite))) as any,
    close: async () => undefined,
  };
}
const adapters: [string, () => Promise<Persistence>][] = [
  ['memory', async () => createMemoryPersistence()],
  [
    'pglite',
    async () => {
      const db = new PGlite();
      databases.push(db);
      return createPostgresPersistence(pgliteDatabase(db));
    },
  ],
];

describe.each(adapters)('disputes on %s persistence', (_name, open) => {
  /** An order with evidence of both parties, disputed unless told otherwise. */
  async function placed({ disputed = true } = {}) {
    const persistence = await open();
    const integratorKeys = [{ integratorId: 'int_wallet', keyHash: hashApiKey(KEYS.wallet) }];
    const merchantAccounts = [
      { merchantId: 'mer_andes', account: createStellarKeypair().publicKey },
    ];
    await seedPersistence(persistence, {
      integratorKeys,
      merchantAccounts,
      demoData: true,
      defaultChain: CHAIN,
    });
    const { placeOrder, app } = setup({ persistence });
    const { id } = (await (await placeOrder(buyBo)).json()).order as Order;
    const order = async () => (await persistence.orders.get(id))!;
    const statuses = ['escrow_locked', 'fiat_sent', ...(disputed ? ['disputed'] : [])] as const;
    for (const status of statuses)
      await persistence.transaction(async (repos) =>
        applyTransition(
          repos,
          (await repos.orders.get(id))!,
          status as Order['status'],
          T0,
          { actor: 'chain', reason: 'escrow_event' },
          status === 'escrow_locked'
            ? { escrowId: ESCROW_ID, paymentDeadline: new Date(T0 + 300_000).toISOString() }
            : undefined,
        ),
      );
    if (disputed)
      for (const actor of ['integrator', 'merchant'] as const)
        await persistence.transaction((repos) =>
          repos.evidence.add(
            {
              id: `ev_${actor}`,
              orderId: id,
              actor,
              category: 'payment_receipt',
              contentType: 'image/png',
              size: PNG.length,
              hash: 'ab'.repeat(32),
              at: new Date(T0).toISOString(),
            },
            PNG,
          ),
        );

    let sponsored = 0;
    const network = {
      settlement: {
        chain: CHAIN,
        buildResolve: vi.fn(async (_ref: unknown, outcome: string) => ({
          chain: CHAIN,
          payload: `resolve ${outcome}`,
        })),
        submit: vi.fn(async (tx: SignedTx) => ({ chain: CHAIN, txHash: `h ${tx.signedPayload}` })),
      },
      feeSponsor: {
        sponsor: vi.fn(async ({ signedPayload }: SignedTx) => ({
          chain: CHAIN,
          signedPayload: `${signedPayload} #${++sponsored}`,
        })),
      },
      combine: vi.fn((_built: unknown, signed: readonly SignedTx[], minimum: number) => {
        if (signed.length < minimum) throw new Error('too few');
        return { chain: CHAIN, signedPayload: signed.map((s) => s.signedPayload).join('+') };
      }),
      hashOf: (tx: SignedTx) => `h ${tx.signedPayload}`,
    };
    const ports = network as unknown as DisputeNetwork;
    const { paymentTimeoutSecs: _timeout, ...terms } = escrowTermsOf(await order());
    const escrow = (status: EscrowState['status']): EscrowState => ({
      ...terms,
      ref: { chain: CHAIN, escrowId: ESCROW_ID },
      status,
      paymentDeadline: new Date(T0 + 300_000).toISOString(),
    });
    /** The event of the escrow that closes the order. */
    const close = (status: 'released' | 'cancelled', txHash: string) =>
      createEscrowEventProcessor({
        persistence,
        settlement: { getEscrow: async () => escrow(status) },
      })({
        txHash,
        eventIndex: 0,
        escrow: { chain: CHAIN, escrowId: ESCROW_ID },
        externalRef: terms.externalRef,
        status,
        at: new Date(T0 + 1000).toISOString(),
      });
    const last = async () => (await persistence.history.ofOrder(id)).at(-1)!;
    const build = (outcome = 'release', reason = 'payment_verified', now = T0) =>
      buildResolution(persistence, ports, { orderId: id, outcome, reason }, () => now);
    const signedBy = ({ id: txId, orderId }: BuiltFile, ...signers: string[]) =>
      signers.map((signedPayload) => ({ id: txId, orderId, chain: CHAIN, signedPayload }) as const);
    const submit = (built: BuiltFile, now = T0, signers = ['a', 'b']) =>
      submitResolution(persistence, ports, signedBy(built, ...signers), () => now);
    return { persistence, app, id, order, network, escrow, close, last, build, submit, signedBy };
  }

  it('shows the arbiter the evidence of both parties with its files', async () => {
    const { persistence, id } = await placed();
    const { dispute, files } = await showDispute(persistence, id);
    expect(dispute.order).toMatchObject({ id, status: 'disputed', escrowId: ESCROW_ID });
    expect(dispute.evidence.map(({ actor, file }) => [actor, file])).toEqual([
      ['integrator', 'ev_integrator-integrator.png'],
      ['merchant', 'ev_merchant-merchant.png'],
    ]);
    expect(files.map(({ content }) => [...content])).toEqual([[...PNG], [...PNG]]);
    expect(dispute.history.filter((e) => e.reason === 'evidence_added')).toHaveLength(2);
    // The reference that the integrator gave its user is not needed to decide.
    expect(JSON.stringify(dispute)).not.toContain('endUser');
    await expect(showDispute(persistence, 'ord_none')).rejects.toThrow('not found');
  });

  it.each([
    ['release', 'payment_verified', 'released'],
    ['refund', 'payment_not_found', 'cancelled'],
  ] as const)(
    'records why it was a %s only when its event arrives',
    async (outcome, reason, to) => {
      const { app, id, order, network, close, last, build, submit } = await placed();
      const built = await build(outcome, reason);
      expect(built).toMatchObject({ orderId: id, escrowId: ESCROW_ID, outcome, reason });
      expect(Date.parse(built.expiresAt)).toBe(T0 + RESOLUTION_WINDOW_MS);
      const { txHash, confirmed } = await submit(built);
      expect(confirmed).toBe(true);
      expect(network.combine.mock.calls[0]![2]).toBe(ARBITER_SIGNATURES);
      expect((await order()).status).toBe('disputed');

      await close(to, txHash);
      expect(await last()).toMatchObject({
        from: 'disputed',
        to,
        actor: 'chain',
        reason: 'escrow_event',
        txHash,
        resolutionReason: reason,
      });
      const { history } = await (
        await app.request(`/v1/orders/${id}/history`, { headers: { 'X-API-Key': KEYS.wallet } })
      ).json();
      expect(history.at(-1).resolutionReason).toBe(reason);
    },
  );

  it('gives no reason when the depositor conceded while a resolution was sent', async () => {
    const { close, last, build, submit } = await placed();
    await submit(await build());
    await close('released', 'the release of the depositor');
    expect(await last()).toMatchObject({ to: 'released' });
    expect(await last()).not.toHaveProperty('resolutionReason');
  });

  it('finds the reason of a result that nobody saw, by the hash stored before sending', async () => {
    const { persistence, close, last, network, build, submit } = await placed();
    const built = await build();
    network.settlement.submit.mockImplementationOnce(async (tx: SignedTx) => {
      expect((await persistence.transactions.get(built.id))?.txHash).toBe(`h ${tx.signedPayload}`);
      throw new TransactionUnknownError(`h ${tx.signedPayload}`, undefined);
    });
    const { txHash, confirmed } = await submit(built);
    expect(confirmed).toBe(false);
    // It is not sent again.
    expect(await submit(built)).toMatchObject({ txHash, confirmed: false });
    expect(network.settlement.submit).toHaveBeenCalledTimes(1);
    await close('released', txHash);
    expect((await last()).resolutionReason).toBe('payment_verified');
  });

  it('keeps the reason when the order is recovered without its event', async () => {
    const { persistence, escrow, last, build, submit } = await placed();
    await submit(await build('refund', 'payment_reversed'));
    await reconcileOpenOrders({
      persistence,
      settlement: {
        chain: CHAIN,
        getEscrow: async () => escrow('cancelled'),
        findEscrow: async () => null,
      },
      now: () => T0 + 3_600_000,
    });
    expect(await last()).toMatchObject({
      to: 'cancelled',
      reason: 'reconciliation',
      resolutionReason: 'payment_reversed',
    });
  });

  it('waits for the event of a resolution that was just sent, but not forever', async () => {
    const { persistence, escrow, order, last, network, build, submit } = await placed();
    const reconcile = (now: number) =>
      reconcileOpenOrders({
        persistence,
        settlement: {
          chain: CHAIN,
          getEscrow: async () => escrow('released'),
          findEscrow: async () => null,
        },
        now: () => now,
      });
    network.settlement.submit.mockRejectedValueOnce(new TransactionUnknownError('x', undefined));
    await submit(await build());
    await reconcile(T0 + RESOLUTION_EVENT_WAIT_MS - 1);
    expect((await order()).status).toBe('disputed');
    // Without the event, nothing proves that the resolution closed it.
    await reconcile(T0 + RESOLUTION_EVENT_WAIT_MS);
    expect(await last()).toMatchObject({ to: 'released', reason: 'reconciliation' });
    expect(await last()).not.toHaveProperty('resolutionReason');
  });

  it('refuses what it cannot resolve, and stores nothing', async () => {
    const { persistence, id, build } = await placed();
    await expect(build('release', 'payment_not_found')).rejects.toThrow('payment_verified');
    await expect(build('refund', 'because')).rejects.toThrow('payment_not_found');
    await expect(build('split', 'payment_verified')).rejects.toThrow();
    expect(await persistence.transactions.byOrder(id)).toEqual([]);
    const open = await placed({ disputed: false });
    await expect(open.build()).rejects.toThrow('fiat_sent, not disputed');
  });

  it('refuses to submit an expired, foreign or already closed resolution', async () => {
    const { persistence, network, close, build, submit, signedBy } = await placed();
    const [built, other] = [await build(), await build('refund', 'payment_not_found')];
    await expect(submit(built, T0 + RESOLUTION_WINDOW_MS)).rejects.toThrow('expired');
    await expect(submit(built, T0, ['a'])).rejects.toThrow('too few');
    const ports = network as unknown as DisputeNetwork;
    await expect(
      submitResolution(persistence, ports, [...signedBy(built, 'a'), ...signedBy(other, 'b')]),
    ).rejects.toThrow('same resolution');
    await expect(submitResolution(persistence, ports, [])).rejects.toThrow('same resolution');
    await expect(submit({ ...built, id: 'tx_none' })).rejects.toThrow('not found');
    await close('released', 'conceded');
    await expect(submit(built)).rejects.toThrow('released, not disputed');
    expect(network.feeSponsor.sponsor).not.toHaveBeenCalled();
  });

  it('can be submitted again after a failure that changed nothing', async () => {
    const { network, build, submit } = await placed();
    const built = await build();
    network.feeSponsor.sponsor.mockRejectedValueOnce(new SponsorRejectedError('not enough weight'));
    await expect(submit(built)).rejects.toThrow('not enough weight');
    network.settlement.submit
      .mockRejectedValueOnce(new TransactionFailedError('x', true))
      .mockRejectedValueOnce(new TransactionFailedError('x', false));
    await expect(submit(built)).rejects.toThrow(
      'rejected h a+b #2 and nothing changed; build and sign a new one',
    );
    expect(network.settlement.submit).toHaveBeenCalledTimes(2);
    expect(await submit(built)).toMatchObject({ txHash: 'h a+b #3', confirmed: true });
  });

  it('stays unsent when the hash cannot be stored', async () => {
    const { persistence, network, build, submit } = await placed();
    const built = await build();
    const failing = vi
      .spyOn(persistence, 'transaction')
      .mockRejectedValue(new Error('database unavailable'));
    await expect(submit(built)).rejects.toThrow('database unavailable');
    failing.mockRestore();
    expect(network.settlement.submit).not.toHaveBeenCalled();
    expect(await submit(built)).toMatchObject({ confirmed: true });
  });

  it('is sent once by two operators at the same time', async () => {
    const { network, build, submit } = await placed();
    const built = await build();
    const results = await Promise.allSettled([submit(built), submit(built)]);
    expect(results.filter(({ status }) => status === 'fulfilled').length).toBeGreaterThan(0);
    expect(network.settlement.submit).toHaveBeenCalledTimes(1);
  });
});
