import { describe, expect, it } from 'vitest';
import type { AccountRef, ChainId } from '@kalea/shared';
import { createChainRegistry, type ChainAdapter, type WalletAuthPort } from './index';

const walletAuth = (chain: ChainId): WalletAuthPort => ({
  chain,
  isValidAccount: () => true,
  createChallenge: async (account) => ({ chain, account, message: 'm', expiresAt: '' }),
  verifyChallenge: async (signed) => signed.account ?? (`${chain}:stub` as AccountRef),
});
const adapter = (chain: ChainId): ChainAdapter => ({ chain, walletAuth: walletAuth(chain) });

describe('createChainRegistry', () => {
  it('resolves the adapter of an enabled chain', () => {
    const stellar = adapter('stellar:testnet');
    const registry = createChainRegistry([
      stellar,
      adapter('solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1'),
    ]);
    expect(registry.get('stellar:testnet')).toBe(stellar);
    expect(registry.chains()).toEqual([
      'stellar:testnet',
      'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1',
    ]);
  });

  it('rejects a chain that is not enabled', () => {
    const registry = createChainRegistry([adapter('stellar:testnet')]);
    expect(() => registry.get('solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1')).toThrow(
      'Chain not enabled: solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1',
    );
  });

  it('rejects two adapters for one chain', () => {
    expect(() =>
      createChainRegistry([adapter('stellar:testnet'), adapter('stellar:testnet')]),
    ).toThrow('Duplicate adapter for stellar:testnet');
  });

  it('rejects a port that belongs to another chain', () => {
    expect(() =>
      createChainRegistry([
        {
          chain: 'stellar:testnet',
          walletAuth: walletAuth('solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1'),
        },
      ]),
    ).toThrow('Port for solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1 in the stellar:testnet adapter');
  });
});
