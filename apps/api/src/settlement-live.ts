import {
  createStellarFeeSponsor,
  createStellarSettlement,
  createStellarSettlementReader,
  stellarAccountOf,
} from '@kalea/chain-stellar';
import { env } from './env.js';
import type { Persistence } from './persistence/port.js';
import { cursorStoreOf } from './settlement-events.js';
import { createSettlementSync, type SettlementSync } from './settlement-sync.js';
import { createTimeoutActions } from './timeout-actions.js';
import type { EscrowCheck, TimeoutActionPort } from './timeouts.js';

/** The composition root of the escrow watcher; undefined unless ESCROW_CONTRACT_ID is set. */
export function liveSettlementSync(persistence: Persistence): SettlementSync | undefined {
  if (!env.escrow) return undefined;
  const { chain, rpcUrl, contractId } = env.escrow;
  return createSettlementSync(persistence, chain, (cursor) =>
    createStellarSettlementReader({ chain, rpcUrl, escrowContractId: contractId, cursor }),
  );
}

/**
 * Submits `expire` and `dispute`, paid by the fee sponsor; undefined unless ESCROW_CONTRACT_ID and
 * FEE_SPONSOR_SECRET are set.
 */
export function liveTimeoutActions(persistence: Persistence): TimeoutActionPort | undefined {
  if (!env.escrow || !env.feeSponsorSecret) return undefined;
  const { chain, rpcUrl, contractId: escrowContractId } = env.escrow;
  const secret = env.feeSponsorSecret;
  const sponsorAccount = stellarAccountOf(chain, secret);
  // A pass has 50 requests and a minute, and every check of a result is a request. A ledger closes every 5 s or so, so
  // one submission takes at most three checks; one still without a result is left for its event.
  const submission = { retryDelayMs: 5_000 };
  return createTimeoutActions({
    escrowContractId,
    sponsorAccount,
    sponsor: createStellarFeeSponsor({
      chain,
      rpcUrl,
      escrowContractId,
      secret,
      ...submission,
    }),
    settlement: createStellarSettlement({
      chain,
      rpcUrl,
      escrowContractId,
      cursor: cursorStoreOf(persistence, chain),
      sponsor: sponsorAccount,
      resultTimeoutMs: 15_000,
      ...submission,
    }),
  });
}

/** Looks up the escrow of an order on the watched network; undefined unless ESCROW_CONTRACT_ID is set. */
export function liveEscrowLookup(persistence: Persistence): EscrowCheck['lookup'] | undefined {
  if (!env.escrow) return undefined;
  const { chain, rpcUrl, contractId } = env.escrow;
  const cursor = cursorStoreOf(persistence, chain);
  return createStellarSettlementReader({ chain, rpcUrl, escrowContractId: contractId, cursor });
}
