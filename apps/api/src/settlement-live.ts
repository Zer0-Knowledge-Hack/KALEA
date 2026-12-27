import { createStellarSettlementReader } from '@kalea/chain-stellar';
import { env } from './env.js';
import type { Persistence } from './persistence/port.js';
import { createSettlementSync, type SettlementSync } from './settlement-sync.js';

/** The composition root of the escrow watcher; undefined unless ESCROW_CONTRACT_ID is set. */
export function liveSettlementSync(persistence: Persistence): SettlementSync | undefined {
  if (!env.escrow) return undefined;
  const { chain, rpcUrl, contractId } = env.escrow;
  return createSettlementSync(persistence, chain, (cursor) =>
    createStellarSettlementReader({ chain, rpcUrl, escrowContractId: contractId, cursor }),
  );
}
