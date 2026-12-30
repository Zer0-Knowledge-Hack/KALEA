import { createStellarKeypair } from '@kalea/chain-stellar';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

async function loadEnv(vars: Record<string, string | undefined>) {
  vi.resetModules();
  for (const [name, value] of Object.entries(vars)) vi.stubEnv(name, value);
  return (await import('./env.js')).env;
}

// `env.ts` imports the Stellar SDK, jose and auth at module scope. The first dynamic import in
// this file pays Vite's cold transform cost (seconds on Windows) inside the first test's default
// 5 s timeout; later imports reuse the transform cache. Warm it once with its own budget.
beforeAll(async () => {
  for (const name of [
    'PRIVY_APP_ID',
    'PRIVY_VERIFICATION_KEY',
    'JWT_SECRET',
    'COINGECKO_API_KEY',
    'COINGECKO_API_PLAN',
  ])
    vi.stubEnv(name, '');
  await import('./env.js');
  vi.unstubAllEnvs();
}, 30_000);

describe('env.coingecko', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('is null without a key, so every corridor uses its demo rate', async () => {
    expect(
      (await loadEnv({ COINGECKO_API_KEY: '', COINGECKO_API_PLAN: 'pro' })).coingecko,
    ).toBeNull();
    expect((await loadEnv({ COINGECKO_API_KEY: '   ' })).coingecko).toBeNull();
  }, 30_000);

  it('defaults an empty plan to demo and normalizes case and spaces', async () => {
    expect(
      (await loadEnv({ COINGECKO_API_KEY: ' key-1 ', COINGECKO_API_PLAN: '' })).coingecko,
    ).toEqual({ apiKey: 'key-1', plan: 'demo' });
    expect(
      (await loadEnv({ COINGECKO_API_KEY: 'key-2', COINGECKO_API_PLAN: ' PRO ' })).coingecko,
    ).toEqual({ apiKey: 'key-2', plan: 'pro' });
  });

  it('fails fast on an unknown plan', async () => {
    await expect(
      loadEnv({ COINGECKO_API_KEY: 'key-3', COINGECKO_API_PLAN: 'analyst' }),
    ).rejects.toThrow('COINGECKO_API_PLAN: expected "demo" or "pro"');
  });
});

describe('env.yadio', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('is off unless YADIO_RATES is true, and rejects other values', async () => {
    expect((await loadEnv({ YADIO_RATES: '' })).yadio).toBe(false);
    expect((await loadEnv({ YADIO_RATES: 'false' })).yadio).toBe(false);
    expect((await loadEnv({ YADIO_RATES: ' true ' })).yadio).toBe(true);
    await expect(loadEnv({ YADIO_RATES: 'yes' })).rejects.toThrow(
      'YADIO_RATES must be true or false',
    );
  });
});

describe('env.escrow', () => {
  afterEach(() => vi.unstubAllEnvs());
  const ESCROW_CONTRACT_ID = 'CCR73MFQ7LAKWAGYZZAD3L72XZSODDOTI7AB6YV7BMTOCMVAQO5434OH';

  it('is null without a contract, and uses the public RPC on testnet', async () => {
    expect((await loadEnv({ ESCROW_CONTRACT_ID: ' ' })).escrow).toBeNull();
    expect((await loadEnv({ ESCROW_CONTRACT_ID, STELLAR_RPC_URL: '' })).escrow).toEqual({
      chain: 'stellar:testnet',
      contractId: ESCROW_CONTRACT_ID,
      rpcUrl: 'https://soroban-testnet.stellar.org',
    });
    const own = { ESCROW_CONTRACT_ID, STELLAR_RPC_URL: 'https://rpc.test' };
    expect((await loadEnv(own)).escrow?.rpcUrl).toBe('https://rpc.test');
  });

  it('fails fast on a wrong contract, or without an RPC on the public network', async () => {
    await expect(loadEnv({ ESCROW_CONTRACT_ID: 'GABC' })).rejects.toThrow('ESCROW_CONTRACT_ID');
    await expect(
      loadEnv({ ESCROW_CONTRACT_ID, KALEA_CHAINS: 'stellar:pubnet', STELLAR_RPC_URL: '' }),
    ).rejects.toThrow('STELLAR_RPC_URL');
    await expect(
      loadEnv({ ESCROW_CONTRACT_ID, KALEA_CHAINS: 'stellar:testnet,stellar:pubnet' }),
    ).rejects.toThrow('ESCROW_CONTRACT_ID');
  });
});

describe('env.feeSponsorSecret', () => {
  afterEach(() => vi.unstubAllEnvs());
  const ESCROW_CONTRACT_ID = 'CCR73MFQ7LAKWAGYZZAD3L72XZSODDOTI7AB6YV7BMTOCMVAQO5434OH';
  const FEE_SPONSOR_SECRET = createStellarKeypair().secret;

  it('is null unless set', async () => {
    expect((await loadEnv({ FEE_SPONSOR_SECRET: ' ' })).feeSponsorSecret).toBeNull();
    expect((await loadEnv({ FEE_SPONSOR_SECRET, ESCROW_CONTRACT_ID })).feeSponsorSecret).toBe(
      FEE_SPONSOR_SECRET,
    );
  });

  it('needs a lock timeout that leaves time to sign the lock', async () => {
    const settling = { FEE_SPONSOR_SECRET, ESCROW_CONTRACT_ID };
    await expect(loadEnv({ ...settling, LOCK_TIMEOUT_SECS: '119' })).rejects.toThrow(
      'LOCK_TIMEOUT_SECS',
    );
    expect((await loadEnv({ ...settling, LOCK_TIMEOUT_SECS: '120' })).lockTimeoutSecs).toBe(120);
    const simulated = { FEE_SPONSOR_SECRET: '', ESCROW_CONTRACT_ID: '', LOCK_TIMEOUT_SECS: '60' };
    expect((await loadEnv(simulated)).lockTimeoutSecs).toBe(60);
  });

  it('fails fast without the escrow, or on a malformed value that it never repeats', async () => {
    await expect(loadEnv({ FEE_SPONSOR_SECRET, ESCROW_CONTRACT_ID: '' })).rejects.toThrow(
      'ESCROW_CONTRACT_ID',
    );
    const error = await loadEnv({ FEE_SPONSOR_SECRET: 'Snot-a-key', ESCROW_CONTRACT_ID }).then(
      () => null,
      (thrown: Error) => thrown,
    );
    expect(error?.message).toContain('FEE_SPONSOR_SECRET');
    expect(error?.message).not.toContain('not-a-key');
    // The right shape with a wrong checksum.
    const typo = `S${'A'.repeat(55)}`;
    await expect(loadEnv({ FEE_SPONSOR_SECRET: typo, ESCROW_CONTRACT_ID })).rejects.toThrow(
      'FEE_SPONSOR_SECRET',
    );
  });
});

describe('env.reflector', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('is null unless REFLECTOR_NETWORK is set', async () => {
    expect((await loadEnv({ REFLECTOR_NETWORK: '' })).reflector).toBeNull();
  });

  it('uses the testnet oracles with a 2% default bound and an optional RPC override', async () => {
    expect((await loadEnv({ REFLECTOR_NETWORK: ' Testnet ' })).reflector).toEqual({
      rpcUrl: 'https://soroban-testnet.stellar.org',
      maxDivergence: 0.02,
    });
    expect(
      (
        await loadEnv({
          REFLECTOR_NETWORK: 'testnet',
          REFLECTOR_RPC_URL: 'https://rpc.example',
          REFLECTOR_MAX_DIVERGENCE: '0.05',
        })
      ).reflector,
    ).toEqual({ rpcUrl: 'https://rpc.example', maxDivergence: 0.05 });
  });

  it('fails fast on an unknown network or a bound outside (0, 1)', async () => {
    await expect(loadEnv({ REFLECTOR_NETWORK: 'pubnet' })).rejects.toThrow(
      'REFLECTOR_NETWORK: expected "testnet"',
    );
    await expect(
      loadEnv({ REFLECTOR_NETWORK: 'testnet', REFLECTOR_MAX_DIVERGENCE: '2' }),
    ).rejects.toThrow('REFLECTOR_MAX_DIVERGENCE');
  });
});

describe('env.jwtSecret', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('rejects a short secret without echoing it', async () => {
    await expect(loadEnv({ JWT_SECRET: 'hunter2hunter2' })).rejects.toThrow(
      'JWT_SECRET must be at least 32 characters',
    );
  }, 30_000);

  it('accepts a long secret and treats a blank one as unset outside production', async () => {
    const long = 'x'.repeat(32);
    expect((await loadEnv({ JWT_SECRET: long })).jwtSecret).toEqual(new TextEncoder().encode(long));
    expect((await loadEnv({ JWT_SECRET: '   ' })).jwtSecret.length).toBeGreaterThanOrEqual(32);
  }, 30_000);

  it('is required in production', async () => {
    await expect(loadEnv({ JWT_SECRET: '', NODE_ENV: 'production' })).rejects.toThrow(
      'JWT_SECRET is required in production',
    );
  }, 30_000);
});

describe('env order timeouts', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('gives 5 minutes to pay and 15 to confirm unless configured', async () => {
    expect(
      await loadEnv({ PAYMENT_TIMEOUT_SECS: '', CONFIRMATION_TIMEOUT_SECS: undefined }),
    ).toMatchObject({ paymentTimeoutSecs: 300, confirmationTimeoutSecs: 900 });
    expect(
      await loadEnv({ PAYMENT_TIMEOUT_SECS: ' 60 ', CONFIRMATION_TIMEOUT_SECS: '604800' }),
    ).toMatchObject({ paymentTimeoutSecs: 60, confirmationTimeoutSecs: 604_800 });
  });

  it('expires an unlocked order after 5 minutes unless configured', async () => {
    expect((await loadEnv({ LOCK_TIMEOUT_SECS: '' })).lockTimeoutSecs).toBe(300);
    vi.unstubAllEnvs();
    expect((await loadEnv({ LOCK_TIMEOUT_SECS: '120' })).lockTimeoutSecs).toBe(120);
  });

  it('rejects values the escrow contracts refuse', async () => {
    for (const name of ['LOCK_TIMEOUT_SECS', 'PAYMENT_TIMEOUT_SECS', 'CONFIRMATION_TIMEOUT_SECS'])
      for (const value of ['59', '604801', '90.5', '5m']) {
        await expect(loadEnv({ [name]: value })).rejects.toThrow(name);
        vi.unstubAllEnvs();
      }
  });
});
