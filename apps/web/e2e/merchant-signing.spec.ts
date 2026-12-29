import { expect, test, type Page } from '@playwright/test';
import { Address, Keypair, hash, xdr } from '@stellar/stellar-sdk';

const SESSION_KEY = 'kalea.merchant-session';
const TEST_KEYPAIR = Keypair.random();
const TEST_ACCOUNT = TEST_KEYPAIR.publicKey();
const TEST_MERCHANT_ID = 'mrc_test_pilot';
const TEST_CONTRACT = 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4';

function buildUnsignedActionXdr(method: 'lock' | 'release', signerAddress: string): string {
  const contractAddress = new Address(TEST_CONTRACT).toScAddress();
  const invokeArgs = new xdr.InvokeContractArgs({
    contractAddress,
    functionName: method,
    args: [],
  });
  const hostFunction = xdr.HostFunction.hostFunctionTypeInvokeContract(invokeArgs);
  const authEntry = new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
      new xdr.SorobanAddressCredentials({
        address: new Address(signerAddress).toScAddress(),
        nonce: xdr.Int64.fromString('1'),
        signatureExpirationLedger: 500_000,
        signature: xdr.ScVal.scvVoid(),
      }),
    ),
    rootInvocation: new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(invokeArgs),
      subInvocations: [],
    }),
  });
  return new xdr.InvokeHostFunctionOp({ hostFunction, auth: [authEntry] }).toXDR('base64');
}

function makeOrder(overrides: Record<string, unknown>) {
  return {
    id: 'ord_default',
    chain: 'stellar:testnet',
    kind: 'ramp',
    side: 'buy',
    country: 'BO',
    fiatCurrency: 'BOB',
    rail: 'qr_simple',
    rate: 10,
    fiatAmount: 1000,
    usdcAmount: 100,
    escrowUsdc: 101.6,
    merchantRewardUsdc: 1.5,
    status: 'created',
    escrowId: 'esc_stellar_1',
    merchantId: TEST_MERCHANT_ID,
    merchantAccount: `stellar:testnet:${TEST_ACCOUNT}`,
    endUserAccount: `stellar:testnet:${Keypair.random().publicKey()}`,
    createdAt: '2026-12-28T00:00:00.000Z',
    updatedAt: '2026-12-28T00:00:00.000Z',
    ...overrides,
  };
}

async function installMockFreighter(
  page: Page,
  options: { address: string; rejectAuthEntry?: boolean },
) {
  await page.exposeFunction('__mockSignAuthEntry', (entryXdr: string) => {
    const preimage = xdr.HashIdPreimage.fromXDR(entryXdr, 'base64');
    return Buffer.from(TEST_KEYPAIR.sign(hash(preimage.toXDR()))).toString('base64');
  });
  await page.addInitScript(
    ({ address, rejectAuthEntry }) => {
      window.addEventListener('message', (event) => {
        const data = event.data as
          { source?: string; messageId?: number; type?: string; entryXdr?: string } | undefined;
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
              window as unknown as { __mockSignAuthEntry: (x: string) => Promise<string> }
            ).__mockSignAuthEntry;
            void sign(data.entryXdr ?? '').then((signedAuthEntry) =>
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
        account: TEST_ACCOUNT,
        merchantId: TEST_MERCHANT_ID,
      },
    },
  );
}

async function mockMerchantApi(
  page: Page,
  orders: Record<string, unknown>[],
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
      payload: buildUnsignedActionXdr(body.action === 'release' ? 'release' : 'lock', TEST_ACCOUNT),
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
        status: 'created',
        escrowId: 'sim_escrow_123',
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

    // simulated order -> no actions, shows simulated note
    await expect(
      page.getByTestId('order-row-ord_sim').locator('button[data-testid^="order-action-"]'),
    ).toHaveCount(0);
    await expect(page.getByTestId('order-row-ord_sim')).toContainText(/simulated order/i);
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
});
