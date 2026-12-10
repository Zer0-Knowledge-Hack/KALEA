import { describe, expect, it } from 'vitest';
import type { ChainId } from '@kalea/shared';
import { createChainRegistry, type ChainAdapter, type WalletAuthPort } from './index';

const walletAuth = (chain: ChainId): WalletAuthPort => ({
  chain,
  isValidAccount: () => true,
  createChallenge: async (account) => ({ chain, account, message: 'm', expiresAt: '' }),
  verifyChallenge: async (signed) => signed.account,
});
const adapter = (chain: ChainId): ChainAdapter => ({ chain, walletAuth: walletAuth(chain) });

describe('createChainRegistry', () => {
  it('resolves the adapter of an enabled chain', () => {
    const stellar = adapter('stellar:testnet');
    const registry = createChainRegistry([stellar, adapter('solana:devnet')]);
    expect(registry.get('stellar:testnet')).toBe(stellar);
    expect(registry.chains()).toEqual(['stellar:testnet', 'solana:devnet']);
  });

  it('rejects a chain that is not enabled', () => {
    const registry = createChainRegistry([adapter('stellar:testnet')]);
    expect(() => registry.get('solana:devnet')).toThrow('Chain not enabled: solana:devnet');
  });

  it('rejects two adapters for one chain', () => {
    expect(() =>
      createChainRegistry([adapter('stellar:testnet'), adapter('stellar:testnet')]),
    ).toThrow('Duplicate adapter for stellar:testnet');
  });

  it('rejects a port that belongs to another chain', () => {
    expect(() =>
      createChainRegistry([{ chain: 'stellar:testnet', walletAuth: walletAuth('solana:devnet') }]),
    ).toThrow('Port for solana:devnet in the stellar:testnet adapter');
  });
});
