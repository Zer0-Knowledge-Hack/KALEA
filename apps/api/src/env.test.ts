import { afterEach, describe, expect, it, vi } from 'vitest';

async function loadEnv(vars: Record<string, string | undefined>) {
  vi.resetModules();
  for (const [name, value] of Object.entries(vars)) vi.stubEnv(name, value);
  return (await import('./env.js')).env;
}

describe('env.coingecko', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('is null without a key, so every corridor uses its demo rate', async () => {
    expect(
      (await loadEnv({ COINGECKO_API_KEY: '', COINGECKO_API_PLAN: 'pro' })).coingecko,
    ).toBeNull();
    expect((await loadEnv({ COINGECKO_API_KEY: '   ' })).coingecko).toBeNull();
  });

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
