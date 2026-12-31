import {
  combineStellarResolution,
  createStellarFeeSponsor,
  createStellarSettlement,
  createStellarSettlementReader,
  stellarAccountOf,
  stellarTransactionHash,
} from '@kalea/chain-stellar';
import { createChainRegistry, type ChainRegistry } from '@kalea/settlement';
import { env } from './env.js';
import { RESOLUTION_WINDOW_MS, type DisputeNetwork } from './operator/disputes.js';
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

/** A ledger closes every 5 seconds or so. */
const LEDGER_MS = 5_000;

/** What builds, pays for and submits the order actions; undefined unless ESCROW_CONTRACT_ID and FEE_SPONSOR_SECRET are set. */
function liveTransactions(
  persistence: Persistence,
  overrides: { authorizationLedgers?: number; resultTimeoutMs?: number } = {},
) {
  if (!env.escrow || !env.feeSponsorSecret) return undefined;
  const { chain, rpcUrl, contractId: escrowContractId } = env.escrow;
  const secret = env.feeSponsorSecret;
  const sponsorAccount = stellarAccountOf(chain, secret);
  // A Worker run has 50 requests, and a scheduled pass a minute, and every check of a result is a request. A ledger closes every 5 s or so, so
  // one submission takes at most three checks; one still without a result is left for its event.
  const submission = { retryDelayMs: 5_000 };
  return {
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
      ...overrides,
    }),
  };
}

/** Submits `expire` and `dispute`, paid by the fee sponsor; undefined where the API sends no transactions. */
export function liveTimeoutActions(persistence: Persistence): TimeoutActionPort | undefined {
  const live = liveTransactions(persistence);
  return live && createTimeoutActions(live);
}

/** For the operator commands: the resolution of a dispute, with time for each signer of the arbiter to sign it. */
export function liveDisputes(persistence: Persistence): DisputeNetwork | undefined {
  const live = liveTransactions(persistence, {
    authorizationLedgers: RESOLUTION_WINDOW_MS / LEDGER_MS,
    resultTimeoutMs: 90_000,
  });
  return (
    live && {
      settlement: live.settlement,
      feeSponsor: live.sponsor,
      combine: combineStellarResolution,
      hashOf: stellarTransactionHash,
    }
  );
}

/** The configured networks. The one of the escrow settles on-chain when its transactions can be paid for. */
export function liveChainRegistry(persistence: Persistence): ChainRegistry {
  const live = liveTransactions(persistence);
  if (!live) return env.chainRegistry;
  const { settlement, sponsor: feeSponsor } = live;
  return createChainRegistry(
    env.chainRegistry.chains().map((chain) => ({
      ...env.chainRegistry.get(chain),
      ...(chain === settlement.chain ? { settlement, feeSponsor } : {}),
    })),
  );
}

/** Looks up the escrow of an order on the watched network; undefined unless ESCROW_CONTRACT_ID is set. */
export function liveEscrowLookup(persistence: Persistence): EscrowCheck['lookup'] | undefined {
  if (!env.escrow) return undefined;
  const { chain, rpcUrl, contractId } = env.escrow;
  const cursor = cursorStoreOf(persistence, chain);
  return createStellarSettlementReader({ chain, rpcUrl, escrowContractId: contractId, cursor });
}
