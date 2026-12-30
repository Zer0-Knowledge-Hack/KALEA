import { expect, test, type Page } from '@playwright/test';
import { hash, xdr } from '@stellar/stellar-sdk';
import type { MerchantOrder, OrderAction } from '../src/lib/api';
import {
  MERCHANT as TEST_ACCOUNT,
  MERCHANT_KEYPAIR as TEST_KEYPAIR,
  honestPayload,
  makeOrder,
} from './escrow-fixtures';

const SESSION_KEY = 'kalea.merchant-session';
const TEST_MERCHANT_ID = 'mrc_test_pilot';

async function installMockFreighter(
  page: Page,
  options: { address: string; rejectAuthEntry?: boolean },
) {
  const asked: string[] = [];
  await page.exposeFunction('__mockSignAuthEntry', (entryXdr: string, askedFor: string) => {
    asked.push(askedFor);
    const preimage = xdr.HashIdPreimage.fromXDR(entryXdr, 'base64');
    return Buffer.from(TEST_KEYPAIR.sign(hash(preimage.toXDR()))).toString('base64');
  });
  await page.addInitScript(
    ({ address, rejectAuthEntry }) => {
      window.addEventListener('message', (event) => {
        const data = event.data as
          | {
              source?: string;
              messageId?: number;
              type?: string;
              entryXdr?: string;
              address?: string;
              accountToSign?: string;
              opts?: { address?: string };
            }
          | undefined;
        if (!data || data.source !== 'FREIGHTER_EXTERNAL_MSG_REQUEST') return;
        const reply = (payload: Record<string, unknown>) => {
          window.postMessage(
            {
              source: 'FREIGHTER_EXTERNAL_MSG_RESPONSE',
              messagedId: data.messageId,
              ...payload,
            },
            window.location.origin,
          );
        };
        if (data.type === 'REQUEST_CONNECTION_STATUS') {
          reply({ isConnected: true });
        } else if (data.type === 'REQUEST_ALLOWED_STATUS') {
          reply({ isAllowed: true });
        } else if (data.type === 'REQUEST_ACCESS') {
          reply({ publicKey: address });
        } else if (data.type === 'SUBMIT_AUTH_ENTRY') {
          if (rejectAuthEntry) {
            reply({ apiError: { code: -4, message: 'User declined access' } });
          } else {
            const sign = (
              window as unknown as {
                __mockSignAuthEntry: (x: string, a: string) => Promise<string>;
              }
            ).__mockSignAuthEntry;
            void sign(data.entryXdr ?? '', JSON.stringify(data)).then((signedAuthEntry) =>
              reply({ signedAuthEntry, signerAddress: address }),
            );
          }
        }
      });
    },
    {
      address: options.address,
      rejectAuthEntry: options.rejectAuthEntry ?? false,
    },
  );
  return asked;
}

async function seedSession(page: Page) {
  await page.addInitScript(
    ({ key, session }) => {
      localStorage.setItem(key, JSON.stringify(session));
    },
    {
      key: SESSION_KEY,
      session: {
        token: 'jwt_test_merchant',
        account: `stellar:testnet:${TEST_ACCOUNT}`,
        merchantId: TEST_MERCHANT_ID,
      },
    },
  );
}

async function mockMerchantApi(
  page: Page,
  orders: MerchantOrder[],
  handlers?: {
    onBuild?: (orderId: string, body: unknown) => Record<string, unknown>;
    onSubmit?: (orderId: string, txId: string, body: unknown) => Record<string, unknown>;
  },
) {
  await page.route('**/v1/merchants/me/orders', (route) => route.fulfill({ json: { orders } }));
  await page.route('**/v1/merchants/me/rewards', (route) =>
    route.fulfill({ json: { rewards: [], lockedUsdc: 0, unlockedUsdc: 0 } }),
  );
  await page.route('**/v1/orders/*/transactions', (route) => {
    const url = new URL(route.request().url());
    const orderId = url.pathname.split('/')[3]!;
    const body = route.request().postDataJSON();
    const transaction = handlers?.onBuild?.(orderId, body) ?? {
      id: `tx_${orderId}`,
      orderId,
      action: body.action,
      chain: 'stellar:testnet',
      payload: honestPayload(
        orders.find((order) => order.id === orderId)!,
        body.action as OrderAction,
      ),
      signer: `stellar:testnet:${TEST_ACCOUNT}`,
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    };
    return route.fulfill({ status: 201, json: { transaction } });
  });
  await page.route('**/v1/orders/*/transactions/*/submit', (route) => {
    const parts = new URL(route.request().url()).pathname.split('/');
    const orderId = parts[3]!;
    const txId = parts[5]!;
    const body = route.request().postDataJSON();
    const response = handlers?.onSubmit?.(orderId, txId, body) ?? {
      txHash: 'a'.repeat(64),
      confirmed: true,
    };
    return route.fulfill({ status: 202, json: response });
  });
}

test.describe('Merchant dashboard testnet pilot and Stellar signing', () => {
  test('shows testnet pilot no-real-fiat notice in en, es and pt-br', async ({ page }) => {
    await page.goto('/app/');
    await expect(page.getByTestId('testnet-pilot-banner')).toContainText(/do not send real fiat/i);

    await page.goto('/es/app/');
    await expect(page.getByTestId('testnet-pilot-banner')).toContainText(/no envíes dinero real/i);

    await page.goto('/pt-br/app/');
    await expect(page.getByTestId('testnet-pilot-banner')).toContainText(
      /não envie dinheiro real/i,
    );
  });

  test('shows only actions allowed for the merchant role and order status', async ({ page }) => {
    const orders = [
      makeOrder({ id: 'ord_buy_created', side: 'buy', status: 'created' }),
      makeOrder({ id: 'ord_buy_fiat_sent', side: 'buy', status: 'fiat_sent' }),
      makeOrder({ id: 'ord_sell_created', side: 'sell', status: 'created' }),
      makeOrder({ id: 'ord_sell_locked', side: 'sell', status: 'escrow_locked' }),
      makeOrder({ id: 'ord_sell_fiat_sent', side: 'sell', status: 'fiat_sent' }),
      makeOrder({
        id: 'ord_sim',
        side: 'buy',
        status: 'fiat_sent',
        escrowId: 'sim_escrow_123',
        settlesOnChain: false,
      }),
      makeOrder({
        id: 'ord_not_enabled',
        side: 'buy',
        status: 'created',
        escrowId: null,
        settlesOnChain: false,
      }),
    ];
    await seedSession(page);
    await mockMerchantApi(page, orders);

    await page.goto('/app/');

    // buy + created -> lock only
    await expect(page.getByTestId('order-action-ord_buy_created-lock')).toBeVisible();
    await expect(page.getByTestId('order-action-ord_buy_created-mark_paid')).toHaveCount(0);
    await expect(page.getByTestId('order-action-ord_buy_created-release')).toHaveCount(0);
    await expect(page.getByTestId('order-action-ord_buy_created-cancel')).toHaveCount(0);
    await expect(page.getByTestId('order-action-ord_buy_created-dispute')).toHaveCount(0);

    // buy + fiat_sent -> release & dispute only
    await expect(page.getByTestId('order-action-ord_buy_fiat_sent-release')).toBeVisible();
    await expect(page.getByTestId('order-action-ord_buy_fiat_sent-dispute')).toBeVisible();
    await expect(page.getByTestId('order-action-ord_buy_fiat_sent-lock')).toHaveCount(0);
    await expect(page.getByTestId('order-action-ord_buy_fiat_sent-mark_paid')).toHaveCount(0);
    await expect(page.getByTestId('order-action-ord_buy_fiat_sent-cancel')).toHaveCount(0);

    // sell + created -> no actions
    await expect(
      page
        .getByTestId('order-row-ord_sell_created')
        .locator('button[data-testid^="order-action-"]'),
    ).toHaveCount(0);

    // sell + escrow_locked -> mark_paid & cancel only
    await expect(page.getByTestId('order-action-ord_sell_locked-mark_paid')).toBeVisible();
    await expect(page.getByTestId('order-action-ord_sell_locked-cancel')).toBeVisible();
    await expect(page.getByTestId('order-action-ord_sell_locked-lock')).toHaveCount(0);
    await expect(page.getByTestId('order-action-ord_sell_locked-release')).toHaveCount(0);
    await expect(page.getByTestId('order-action-ord_sell_locked-dispute')).toHaveCount(0);

    // sell + fiat_sent -> dispute only
    await expect(page.getByTestId('order-action-ord_sell_fiat_sent-dispute')).toBeVisible();
    await expect(page.getByTestId('order-action-ord_sell_fiat_sent-release')).toHaveCount(0);

    // order that does not settle on-chain, locked in the simulation or not yet -> no actions, simulated note
    for (const id of ['ord_sim', 'ord_not_enabled']) {
      const row = page.getByTestId(`order-row-${id}`);
      await expect(row).toContainText(/simulated order/i);
      await expect(row.locator('button[data-testid^="order-action-"]')).toHaveCount(0);
    }
    await expect(page.getByTestId('order-row-ord_buy_created')).not.toContainText(
      /simulated order/i,
    );
  });

  test('signs and submits a lock action after displaying exact amounts', async ({ page }) => {
    const order = makeOrder({
      id: 'ord_lock_ok',
      side: 'buy',
      status: 'created',
      fiatAmount: 1234.56,
      usdcAmount: 123.45,
      escrowUsdc: 125.43,
      merchantRewardUsdc: 1.85,
    });
    let submittedPayload: string | undefined;
    const txHash = 'b'.repeat(64);

    await installMockFreighter(page, { address: TEST_ACCOUNT });
    await seedSession(page);
    await mockMerchantApi(page, [order], {
      onSubmit: (_orderId, _txId, body) => {
        submittedPayload = (body as { signedPayload: string }).signedPayload;
        return { txHash, confirmed: true };
      },
    });

    await page.goto('/app/');
    await page.getByTestId('order-action-ord_lock_ok-lock').click();

    const confirmPanel = page.getByTestId('order-confirm-ord_lock_ok');
    await expect(confirmPanel).toBeVisible();
    await expect(confirmPanel).toContainText('1,234.56');
    await expect(confirmPanel).toContainText('123.45 USDC');
    await expect(confirmPanel).toContainText('125.43 USDC');
    await expect(confirmPanel).toContainText('1.85 USDC');

    await page.getByTestId('order-confirm-sign-ord_lock_ok').click();

    const submitted = page.getByTestId('order-submitted-ord_lock_ok');
    await expect(submitted).toBeVisible();
    await expect(submitted).toContainText(txHash);
    expect(submittedPayload).toBeTruthy();
  });

  test('offers the action again when a transaction with an unknown result changed nothing', async ({
    page,
  }) => {
    const order = makeOrder({ id: 'ord_unknown', side: 'buy', status: 'created' });
    let submissions = 0;
    await page.clock.install();
    await installMockFreighter(page, { address: TEST_ACCOUNT });
    await seedSession(page);
    await mockMerchantApi(page, [order], {
      onSubmit: () => {
        submissions++;
        return { txHash: 'e'.repeat(64), confirmed: false };
      },
    });

    await page.goto('/app/');
    const lock = page.getByTestId('order-action-ord_unknown-lock');
    const submitted = page.getByTestId('order-submitted-ord_unknown');
    await lock.click();
    await page.getByTestId('order-confirm-sign-ord_unknown').click();
    await expect(submitted).toContainText(/awaiting confirmation/i);

    await page.clock.runFor(60_000);
    await expect(submitted).toContainText(/awaiting confirmation/i);
    await expect(lock).toHaveCount(0);

    await page.clock.runFor(70_000);
    await expect(submitted).toContainText(/you can try again/i);
    await lock.click();
    await page.getByTestId('order-confirm-sign-ord_unknown').click();
    await expect.poll(() => submissions).toBe(2);
  });

  for (const confirmed of [true, false]) {
    test(`shows the new status without a reload after a submission (confirmed: ${confirmed})`, async ({
      page,
    }) => {
      const order = makeOrder({ id: 'ord_moves', side: 'buy', status: 'fiat_sent' });
      await page.clock.install();
      await installMockFreighter(page, { address: TEST_ACCOUNT });
      await seedSession(page);
      await mockMerchantApi(page, [order], {
        onSubmit: () => ({ txHash: 'f'.repeat(64), confirmed }),
      });

      await page.goto('/app/');
      await page.getByTestId('order-action-ord_moves-release').click();
      await page.getByTestId('order-confirm-sign-ord_moves').click();
      await expect(page.getByTestId('order-submitted-ord_moves')).toBeVisible();

      order.status = 'released';
      await page.clock.runFor(11_000);
      await expect(page.getByTestId('order-status-ord_moves')).toHaveText('released');
      await expect(page.getByTestId('order-submitted-ord_moves')).toHaveCount(0);
    });
  }

  test('leaves order unchanged and shows inline error when wallet rejects signature', async ({
    page,
  }) => {
    const order = makeOrder({
      id: 'ord_release_reject',
      side: 'buy',
      status: 'fiat_sent',
    });
    let submitCalled = false;

    await installMockFreighter(page, { address: TEST_ACCOUNT, rejectAuthEntry: true });
    await seedSession(page);
    await mockMerchantApi(page, [order], {
      onSubmit: () => {
        submitCalled = true;
        return { txHash: 'c'.repeat(64), confirmed: true };
      },
    });

    await page.goto('/app/');
    await page.getByTestId('order-action-ord_release_reject-release').click();
    await expect(page.getByTestId('order-confirm-ord_release_reject')).toBeVisible();
    await page.getByTestId('order-confirm-sign-ord_release_reject').click();

    await expect(page.getByTestId('order-error-ord_release_reject')).toContainText(
      /user declined access/i,
    );
    await expect(page.getByTestId('order-status-ord_release_reject')).toHaveText('fiat_sent');
    await expect(page.getByTestId('order-submitted-ord_release_reject')).toHaveCount(0);
    expect(submitCalled).toBe(false);
  });

  test('does not ask the wallet to sign a transaction that differs from the order', async ({
    page,
  }) => {
    const order = makeOrder({ id: 'ord_tampered', status: 'fiat_sent' });
    let submitCalled = false;

    const asked = await installMockFreighter(page, { address: TEST_ACCOUNT });
    await seedSession(page);
    await mockMerchantApi(page, [order], {
      onBuild: () => ({
        id: 'tx_tampered',
        orderId: order.id,
        action: 'release',
        chain: 'stellar:pubnet',
        payload: honestPayload(order, 'release'),
      }),
      onSubmit: () => {
        submitCalled = true;
        return { txHash: 'd'.repeat(64), confirmed: true };
      },
    });

    for (const [path, message] of [
      ['/app/', /does not match this order/i],
      ['/es/app/', /no coincide con esta orden/i],
      ['/pt-br/app/', /não corresponde a este pedido/i],
    ] as const) {
      await page.goto(path);
      await page.getByTestId('order-action-ord_tampered-release').click();
      await page.getByTestId('order-confirm-sign-ord_tampered').click();
      await expect(page.getByTestId('order-error-ord_tampered')).toContainText(message);
    }
    expect(asked).toEqual([]);
    expect(submitCalled).toBe(false);
  });

  test('asks the wallet to sign with the raw address of a CAIP-10 session', async ({ page }) => {
    const order = makeOrder({ id: 'ord_address', status: 'fiat_sent' });
    const asked = await installMockFreighter(page, { address: TEST_ACCOUNT });
    await seedSession(page);
    await mockMerchantApi(page, [order]);

    await page.goto('/app/');
    await page.getByTestId('order-action-ord_address-release').click();
    await page.getByTestId('order-confirm-sign-ord_address').click();
    await expect(page.getByTestId('order-submitted-ord_address')).toBeVisible();

    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain(`"${TEST_ACCOUNT}"`);
    expect(asked[0]).not.toContain(`stellar:testnet:${TEST_ACCOUNT}`);
  });

  test('does not offer an action again once it was sent', async ({ page }) => {
    const order = makeOrder({ id: 'ord_sent', status: 'fiat_sent' });
    await installMockFreighter(page, { address: TEST_ACCOUNT });
    await seedSession(page);
    await mockMerchantApi(page, [order]);

    await page.goto('/app/');
    await page.getByTestId('order-action-ord_sent-release').click();
    await page.getByTestId('order-confirm-sign-ord_sent').click();
    await expect(page.getByTestId('order-submitted-ord_sent')).toBeVisible();

    await expect(
      page.getByTestId('order-row-ord_sent').locator('button[data-testid^="order-action-"]'),
    ).toHaveCount(0);
  });
});
