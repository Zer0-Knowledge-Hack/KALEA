import { createStellarSettlementReader } from '@kalea/chain-stellar';
import { env } from './env.js';
import type { Persistence } from './persistence/port.js';
import { cursorStoreOf } from './settlement-events.js';
import { createSettlementSync, type SettlementSync } from './settlement-sync.js';
import type { EscrowCheck } from './timeouts.js';

/** The composition root of the escrow watcher; undefined unless ESCROW_CONTRACT_ID is set. */
export function liveSettlementSync(persistence: Persistence): SettlementSync | undefined {
  if (!env.escrow) return undefined;
  const { chain, rpcUrl, contractId } = env.escrow;
  return createSettlementSync(persistence, chain, (cursor) =>
    createStellarSettlementReader({ chain, rpcUrl, escrowContractId: contractId, cursor }),
  );
}

/** Looks up the escrow of an order on the watched network; undefined unless ESCROW_CONTRACT_ID is set. */
export function liveEscrowLookup(persistence: Persistence): EscrowCheck['lookup'] | undefined {
  if (!env.escrow) return undefined;
  const { chain, rpcUrl, contractId } = env.escrow;
  const cursor = cursorStoreOf(persistence, chain);
  return createStellarSettlementReader({ chain, rpcUrl, escrowContractId: contractId, cursor });
}
