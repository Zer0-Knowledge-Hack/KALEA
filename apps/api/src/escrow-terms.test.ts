import { createStellarKeypair } from '@kalea/chain-stellar';
import { describe, expect, it } from 'vitest';
import { seedOf, type AppConfig } from './app.js';
import { hashApiKey } from './auth.js';
import { escrowTermsOf, externalRefOf } from './escrow-terms.js';
import { createMemoryPersistence } from './persistence/memory.js';
import { END_USER, KEYS, buyBo, sellBo, setup } from './test-helpers.js';

const MERCHANT = createStellarKeypair().publicKey;

/** The stored order: the API responses leave out the escrow amounts. */
async function placed(input: typeof buyBo | typeof sellBo, overrides: Partial<AppConfig> = {}) {
  const persistence = createMemoryPersistence(
    seedOf({
      integratorKeys: [{ integratorId: 'int_wallet', keyHash: hashApiKey(KEYS.wallet) }],
      merchantAccounts: [{ merchantId: 'mer_andes', account: MERCHANT }],
    }),
  );
  const { placeOrder } = setup({
    persistence,
    paymentTimeoutSecs: 300,
    confirmationTimeoutSecs: 900,
    ...overrides,
  });
  const response = await placeOrder(input);
  expect(response.status).toBe(201);
  return (await persistence.orders.get((await response.json()).order.id))!;
}

describe('externalRefOf', () => {
  it('is the SHA-256 of the order id, as 32 bytes of hex', () => {
    expect(externalRefOf('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });
});

describe('escrowTermsOf', () => {
  it('has the merchant lock the USDC of a buy order for the end user', async () => {
    const order = await placed(buyBo);
    expect(escrowTermsOf(order)).toEqual({
      depositor: `stellar:testnet:${MERCHANT}`,
      recipient: END_USER,
      merchant: `stellar:testnet:${MERCHANT}`,
      recipientAmount: { units: 1_000_000_000n, decimals: 7 },
      reward: { units: 15_000_000n, decimals: 7 },
      insurance: { units: 1_000_000n, decimals: 7 },
      paymentTimeoutSecs: 300,
      confirmationTimeoutSecs: 900,
      externalRef: externalRefOf(order.id),
    });
  });

  it('has the end user lock the USDC of a sell order for the merchant', async () => {
    const order = await placed(sellBo);
    expect(escrowTermsOf(order)).toMatchObject({
      depositor: END_USER,
      recipient: order.merchantAccount,
      merchant: order.merchantAccount,
      recipientAmount: { units: 984_000_000n, decimals: 7 },
    });
  });

  it('keeps the timeouts the order was created with', async () => {
    const order = await placed(buyBo, { paymentTimeoutSecs: 60, confirmationTimeoutSecs: 120 });
    expect(order).toMatchObject({ paymentTimeoutSecs: 60, confirmationTimeoutSecs: 120 });
    expect(escrowTermsOf(order)).toMatchObject({
      paymentTimeoutSecs: 60,
      confirmationTimeoutSecs: 120,
    });
  });

  it.each([
    ['endUserAccount', 'end-user'],
    ['merchantAccount', 'merchant'],
  ] as const)(
    'refuses an order without its %s, which cannot have an escrow',
    async (field, party) => {
      for (const input of [buyBo, sellBo]) {
        const order = await placed(input);
        expect(() => escrowTermsOf({ ...order, [field]: undefined })).toThrow(
          `Order ${order.id} has no ${party} account to settle with`,
        );
      }
    },
  );
});
