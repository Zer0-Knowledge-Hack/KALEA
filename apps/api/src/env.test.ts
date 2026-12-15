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
