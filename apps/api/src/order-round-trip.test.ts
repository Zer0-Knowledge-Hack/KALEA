import { describe, expect, it } from 'vitest';
import { createStellarAdapter, createStellarKeypair } from '@kalea/chain-stellar';
import { createChainRegistry, createMemoryNetwork } from '@kalea/settlement';
import type { AccountRef, Order, OrderStatus } from '@kalea/shared';
import { seedPersistence } from './app.js';
import { hashApiKey } from './auth.js';
import { createMemoryPersistence } from './persistence/memory.js';
import { createSettlementSync } from './settlement-sync.js';
import { END_USER, KEYS, T0, buyBo, sellBo, setup } from './test-helpers.js';
import { createTimeoutActions } from './timeout-actions.js';
import { runOrderTimeouts } from './timeouts.js';

const CHAIN = 'stellar:testnet';
const EVIDENCE = 'cd'.repeat(32);

/** The API over a network in memory: requests build and submit, and only the events move the order. */
async function start(side: 'buy' | 'sell', canReceive?: () => boolean) {
  const clock = { now: T0 };
  const network = createMemoryNetwork({
    chain: CHAIN,
    now: () => clock.now,
    ...(canReceive ? { canReceive } : {}),
  });
  const merchantKp = createStellarKeypair();
  const merchantAccounts = [{ merchantId: 'mer_andes', account: merchantKp.publicKey }];
  const integratorKeys = [{ integratorId: 'int_wallet', keyHash: hashApiKey(KEYS.wallet) }];
  const persistence = createMemoryPersistence();
  await seedPersistence(persistence, {
    integratorKeys,
    merchantAccounts,
    demoData: true,
    defaultChain: CHAIN,
  });
  const app = setup({
    persistence,
    integratorKeys,
    merchantAccounts,
    chainRegistry: createChainRegistry([
      {
        ...createStellarAdapter({ chain: CHAIN, homeDomain: 'localhost' }),
        settlement: network.settlement,
        feeSponsor: network.feeSponsor,
      },
    ]),
  });
  const { token } = await (await app.merchantLogin(merchantKp)).json();
  const placed = await app.placeOrder(side === 'buy' ? buyBo : sellBo);
  const { order, error } = (await placed.json()) as { order: Order; error?: { code: string } };
  const merchant: AccountRef = `${CHAIN}:${merchantKp.publicKey}`;
  const parties = {
    integrator: { auth: { key: KEYS.wallet }, wallet: network.wallet(END_USER as AccountRef) },
    merchant: { auth: { token }, wallet: network.wallet(merchant) },
  };
  const sync = createSettlementSync(persistence, CHAIN, () => network.settlement);
  const read = async () =>
    (await (await app.call(`/v1/orders/${order?.id}`, parties.integrator.auth)).json()).order;

  return {
    app,
    error,
    network,
    persistence,
    read,
    sync: () => sync({ reconcile: false }),
    clock,
    /** The whole trip of one action: it builds, signs in the wallet of the owner, submits and reads the events. */
    async act(who: keyof typeof parties, action: string, reaches: OrderStatus) {
      const { auth, wallet } = parties[who];
      const path = `/v1/orders/${order.id}/transactions`;
      const body = action === 'mark_paid' ? { action, evidence: EVIDENCE } : { action };
      const built = await app.call(path, { ...auth, body });
      expect(built.status).toBe(201);
      const { transaction } = await built.json();
      const { signedPayload } = await wallet.signTransaction(transaction);
      const before = (await read()).status;
      const sent = await app.call(`${path}/${transaction.id}/submit`, {
        ...auth,
        body: { signedPayload },
      });
      expect(sent.status).toBe(202);
      expect(await sent.json()).toMatchObject({ confirmed: true });
      // Submitting changes no status: the event does.
      expect((await read()).status).toBe(before);
      await sync({ reconcile: false });
      expect((await read()).status).toBe(reaches);
    },
  };
}

describe('an order through its transactions', () => {
  it.each([
    ['buy', 'merchant', 'integrator'],
    ['sell', 'integrator', 'merchant'],
  ] as const)('releases a %s and charges it once', async (side, depositor, payer) => {
    const t = await start(side);
    await t.act(depositor, 'lock', 'escrow_locked');
    await t.act(payer, 'mark_paid', 'fiat_sent');
    await t.act(depositor, 'release', 'released');
    await t.sync();
    const balance = await (await t.app.call('/v1/balance', { key: KEYS.wallet })).json();
    expect(balance.releasedOrders).toBe(1);
    expect(balance.feesPaidUsdc).toBe((await t.read()).integratorFeeUsdc);
  });

  it.each([
    ['buy', 'merchant', 'integrator'],
    ['sell', 'integrator', 'merchant'],
  ] as const)('cancels a locked %s', async (side, depositor, payer) => {
    const t = await start(side);
    await t.act(depositor, 'lock', 'escrow_locked');
    await t.act(payer, 'cancel', 'cancelled');
  });

  it('disputes a payment that is not confirmed', async () => {
    const t = await start('buy');
    await t.act('merchant', 'lock', 'escrow_locked');
    await t.act('integrator', 'mark_paid', 'fiat_sent');
    await t.act('merchant', 'dispute', 'disputed');
  });

  it('rejects an account that cannot receive the USDC', async () => {
    const t = await start('buy', () => false);
    expect(t.error?.code).toBe('account_cannot_receive_usdc');
  });

  it('expires a lock that was not paid, and disputes a payment that was not confirmed', async () => {
    const pass = async (t: Awaited<ReturnType<typeof start>>) => {
      await runOrderTimeouts({
        persistence: t.persistence,
        lockTimeoutSecs: 300,
        now: () => t.clock.now,
        settlement: {
          actions: createTimeoutActions({ ...t.network, sponsor: t.network.feeSponsor }),
          claims: { claim: async () => 'claim', release: async () => {} },
        },
      });
      await t.sync();
    };
    const unpaid = await start('buy');
    await unpaid.act('merchant', 'lock', 'escrow_locked');
    await pass(unpaid);
    expect((await unpaid.read()).status).toBe('escrow_locked');
    unpaid.clock.now += 60 * 60_000;
    await pass(unpaid);
    expect((await unpaid.read()).status).toBe('expired');

    const unconfirmed = await start('buy');
    await unconfirmed.act('merchant', 'lock', 'escrow_locked');
    await unconfirmed.act('integrator', 'mark_paid', 'fiat_sent');
    unconfirmed.clock.now += 60 * 60_000;
    await pass(unconfirmed);
    expect((await unconfirmed.read()).status).toBe('disputed');
  });
});
