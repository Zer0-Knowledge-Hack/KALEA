import { PGlite } from '@electric-sql/pglite';
import { DEMO_INTEGRATORS } from '@kalea/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, seedPersistence } from '../app.js';
import { hashApiKey } from '../auth.js';
import { env } from '../env.js';
import type { Database, Sql } from '../persistence/database.js';
import { createMemoryPersistence } from '../persistence/memory.js';
import type { Persistence } from '../persistence/port.js';
import { createPostgresPersistence } from '../persistence/postgres.js';
import {
  createIntegrator,
  createMerchant,
  creditBalance,
  linkAccount,
  setCapacity,
  setWebhook,
} from './commands.js';

const ACCOUNT = 'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H';
const OTHER_ACCOUNT = 'GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7';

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

// Every pglite test starts its own PostgreSQL, which takes seconds on a slow or busy machine.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

const databases: PGlite[] = [];
afterEach(async () => {
  for (const db of databases.splice(0)) await db.close();
});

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

describe.each(adapters)('webhook endpoint with %s persistence', (_name, create) => {
  const resolve = async (host: string) => [host.startsWith('internal') ? '10.0.0.1' : '8.8.8.8'];

  it('sets the endpoint with a new secret each time', async () => {
    const p = await create();
    await createIntegrator(p, { id: 'int_acme', name: 'Acme', feeBps: 30 });
    const input = { integratorId: 'int_acme', url: 'https://acme.example/hook' };
    const first = await setWebhook(p, input, resolve);
    expect(await p.webhooks.endpoint('int_acme')).toEqual({ url: input.url, secret: first.secret });
    const second = await setWebhook(p, input, resolve);
    expect(second.secret).not.toBe(first.secret);
    expect(await p.webhooks.endpoint('int_acme')).toEqual({
      url: input.url,
      secret: second.secret,
    });
  });

  it('refuses an unknown integrator and an address that is not public https', async () => {
    const p = await create();
    await createIntegrator(p, { id: 'int_acme', name: 'Acme', feeBps: 30 });
    const set = (integratorId: string, url: string) =>
      setWebhook(p, { integratorId, url }, resolve);
    await expect(set('int_other', 'https://acme.example')).rejects.toThrow('not found');
    await expect(set('int_acme', 'http://acme.example')).rejects.toThrow('https://');
    await expect(set('int_acme', 'https://internal.example')).rejects.toThrow('not a public');
    expect(await p.webhooks.endpoint('int_acme')).toBeUndefined();
  });
});

/** What a hosted environment seeds at startup: nothing from the demo catalog. */
const hosted = {
  demoData: false,
  integratorKeys: [],
  merchantAccounts: [],
  defaultChain: env.defaultChain,
};
const merchant = {
  id: 'mer_pilot',
  alias: 'Pilot Liquidity',
  countries: ['BO'],
  rails: ['qr_simple'],
  chains: ['stellar:testnet'],
  capacityUsdc: 100,
};
const link = { merchantId: 'mer_pilot', account: ACCOUNT };

describe.each(adapters)('operator commands on %s persistence', (_name, open) => {
  const started = async () => {
    const persistence = await open();
    await seedPersistence(persistence, hosted);
    return persistence;
  };

  it('starts without demo integrators or merchants', async () => {
    const p = await started();
    expect(await p.integrators.get(DEMO_INTEGRATORS[0].id)).toBeUndefined();
    expect(await p.merchants.list()).toEqual([]);
  });

  it('creates an integrator a running API accepts, storing only the key hash', async () => {
    const p = await started();
    const app = createApp({ persistence: p });
    const { apiKey } = await createIntegrator(p, { id: 'int_pilot', name: 'Pilot', feeBps: 30 });
    expect(await p.integrators.keys()).toEqual([
      { integratorId: 'int_pilot', keyHash: hashApiKey(apiKey) },
    ]);
    const response = await app.request('/v1/balance', { headers: { 'x-api-key': apiKey } });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ balanceUsdc: 0 });
    await expect(
      createIntegrator(p, { id: 'int_pilot', name: 'Again', feeBps: 30 }),
    ).rejects.toThrow('already exists');
    expect(await p.integrators.keys()).toHaveLength(1);
  });

  it('records every balance credit in the ledger', async () => {
    const p = await started();
    await createIntegrator(p, { id: 'int_pilot', name: 'Pilot', feeBps: 30 });
    await creditBalance(p, { integratorId: 'int_pilot', amountUsdc: 0.1 });
    await creditBalance(p, { integratorId: 'int_pilot', amountUsdc: 0.2 });
    expect((await p.integrators.get('int_pilot'))?.prefundedBalanceUsdc).toBe(0.3);
    expect((await p.ledger.credits('int_pilot')).map((c) => c.amountUsdc)).toEqual([0.1, 0.2]);
    for (const amountUsdc of [0, -1, 0.00000001, Number.NaN])
      await expect(creditBalance(p, { integratorId: 'int_pilot', amountUsdc })).rejects.toThrow();
    await expect(creditBalance(p, { integratorId: 'int_none', amountUsdc: 1 })).rejects.toThrow(
      'not found',
    );
    expect(await p.ledger.credits('int_pilot')).toHaveLength(2);
  });

  it('creates a merchant, links its account and sets its capacity', async () => {
    const p = await started();
    await createMerchant(p, env.chainRegistry, merchant);
    await linkAccount(p, env, link);
    await setCapacity(p, { merchantId: 'mer_pilot', capacityUsdc: 250 });
    expect(await p.merchants.list()).toMatchObject([{ id: 'mer_pilot', capacityUsdc: 250 }]);
    expect(await p.merchants.accounts()).toEqual([link]);
    await expect(createMerchant(p, env.chainRegistry, merchant)).rejects.toThrow('already exists');
  });

  it('rejects merchants and links the API could not serve', async () => {
    const p = await started();
    for (const bad of [
      { id: 'pilot' },
      { countries: ['XX'] },
      { rails: ['pix'] },
      { chains: ['eip155:1'] },
      { capacityUsdc: -1 },
    ])
      await expect(createMerchant(p, env.chainRegistry, { ...merchant, ...bad })).rejects.toThrow();
    await createMerchant(p, env.chainRegistry, merchant);
    await expect(linkAccount(p, env, { ...link, account: 'nope' })).rejects.toThrow('account');
    await linkAccount(p, env, link);
    await expect(linkAccount(p, env, { ...link, account: OTHER_ACCOUNT })).rejects.toThrow(
      'Duplicate',
    );
    expect(await p.merchants.accounts()).toEqual([link]);
  });

  it('warns about configured keys and accounts whose owner is not stored', async () => {
    const p = await started();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const keyHash = hashApiKey('kalea_test_wallet_0123456789abcdef');
    await seedPersistence(p, {
      ...hosted,
      integratorKeys: [
        { integratorId: 'int_wallet', keyHash },
        { integratorId: 'int_wallet', keyHash: hashApiKey('kalea_test_rotated_0123456789abc') },
      ],
      merchantAccounts: [link],
    });
    const messages = warn.mock.calls.map((args) => args.join(' '));
    warn.mockRestore();
    expect(messages).toEqual([
      expect.stringContaining('integrator "int_wallet"'),
      expect.stringContaining('merchant "mer_pilot"'),
    ]);
    expect(messages.join()).not.toContain(keyHash);
    expect(messages.join()).not.toContain(ACCOUNT);
  });

  it('accepts configured keys and accounts of stored owners without a warning', async () => {
    const p = await started();
    await createIntegrator(p, { id: 'int_pilot', name: 'Pilot', feeBps: 30 });
    await createMerchant(p, env.chainRegistry, merchant);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const apiKey = 'k'.repeat(32);
    const config = {
      ...hosted,
      integratorKeys: [{ integratorId: 'int_pilot', keyHash: hashApiKey(apiKey) }],
      merchantAccounts: [link],
    };
    await seedPersistence(p, config);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
    const app = createApp({ ...config, persistence: p });
    const response = await app.request('/v1/balance', { headers: { 'x-api-key': apiKey } });
    expect(response.status).toBe(200);
    expect(await p.merchants.accounts()).toEqual([link]);
  });

  it('keeps operator keys and links across a restart', async () => {
    const p = await started();
    await createIntegrator(p, { id: 'int_pilot', name: 'Pilot', feeBps: 30 });
    await createMerchant(p, env.chainRegistry, merchant);
    await linkAccount(p, env, link);
    const keys = await p.integrators.keys();
    await seedPersistence(p, hosted);
    expect(await p.integrators.keys()).toEqual(keys);
    expect(await p.merchants.accounts()).toEqual([link]);
    // The same link in the environment is not a conflict; a second account for that chain is.
    await seedPersistence(p, { ...hosted, merchantAccounts: [link] });
    await seedPersistence(p, hosted);
    expect(await p.merchants.accounts()).toEqual([link]);
    await expect(
      seedPersistence(p, { ...hosted, merchantAccounts: [{ ...link, account: OTHER_ACCOUNT }] }),
    ).rejects.toThrow('Duplicate');
  });
});
