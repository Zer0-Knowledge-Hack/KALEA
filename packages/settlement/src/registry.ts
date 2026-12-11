import type { ChainId } from '@kalea/shared';
import type { FeeSponsorPort, SettlementPort, WalletAuthPort } from './ports';

/** The server-side ports of one network. */
export interface ChainAdapter {
  chain: ChainId;
  walletAuth: WalletAuthPort;
  /** Absent until the network settles on-chain. */
  settlement?: SettlementPort;
  feeSponsor?: FeeSponsorPort;
}

export interface ChainRegistry {
  get(chain: ChainId): ChainAdapter;
  chains(): ChainId[];
}

export function createChainRegistry(adapters: readonly ChainAdapter[]): ChainRegistry {
  const byChain = new Map<ChainId, ChainAdapter>();
  for (const adapter of adapters) {
    const { chain, walletAuth, settlement, feeSponsor } = adapter;
    if (byChain.has(chain)) throw new Error(`Duplicate adapter for ${chain}`);
    for (const port of [walletAuth, settlement, feeSponsor])
      if (port && port.chain !== chain)
        throw new Error(`Port for ${port.chain} in the ${chain} adapter`);
    byChain.set(chain, adapter);
  }
  return {
    get(chain) {
      const adapter = byChain.get(chain);
      if (!adapter) throw new Error(`Chain not enabled: ${chain}`);
      return adapter;
    },
    chains: () => [...byChain.keys()],
  };
}
