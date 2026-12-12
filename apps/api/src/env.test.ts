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
