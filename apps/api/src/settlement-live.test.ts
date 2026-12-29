import { afterEach, describe, expect, it, vi } from 'vitest';
import { createStellarKeypair } from '@kalea/chain-stellar';
import { createMemoryPersistence } from './persistence/memory.js';

const ESCROW_CONTRACT_ID = 'CCR73MFQ7LAKWAGYZZAD3L72XZSODDOTI7AB6YV7BMTOCMVAQO5434OH';

describe('liveChainRegistry', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  async function stellar(vars: Record<string, string>) {
    vi.resetModules();
    for (const [name, value] of Object.entries(vars)) vi.stubEnv(name, value);
    const { liveChainRegistry } = await import('./settlement-live.js');
    return liveChainRegistry(createMemoryPersistence()).get('stellar:testnet');
  }

  it('settles on-chain only with both the escrow and the fee sponsor', async () => {
    const FEE_SPONSOR_SECRET = createStellarKeypair().secret;
    const settling = await stellar({ ESCROW_CONTRACT_ID, FEE_SPONSOR_SECRET });
    expect(settling.settlement?.chain).toBe('stellar:testnet');
    expect(settling.feeSponsor?.chain).toBe('stellar:testnet');
    expect(settling.walletAuth.chain).toBe('stellar:testnet');

    for (const contract of [ESCROW_CONTRACT_ID, '']) {
      const simulated = await stellar({ ESCROW_CONTRACT_ID: contract, FEE_SPONSOR_SECRET: '' });
      expect(simulated.settlement).toBeUndefined();
      expect(simulated.feeSponsor).toBeUndefined();
    }
  }, 30_000);
});
