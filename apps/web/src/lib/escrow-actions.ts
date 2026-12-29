import type { MerchantOrder, OrderAction } from './api';
import { isStellarChain } from './wallet-stellar';

const SIMULATED_ESCROW_PREFIX = 'sim_escrow_';
const SHA256_HEX = /^[0-9a-f]{64}$/;

/**
 * Returns the escrow actions a merchant is allowed to sign for the given order,
 * mirroring `mayTake` and `FROM` in `apps/api/src/order-transactions.ts`:
 * - `buy` (on-ramp, merchant is depositor): `created -> [lock]`, `fiat_sent -> [release, dispute]`
 * - `sell` (off-ramp, merchant pays fiat): `escrow_locked -> [mark_paid, cancel]`, `fiat_sent -> [dispute]`
 * Simulated orders and non-Stellar orders return an empty list.
 */
export function allowedMerchantActions(
  order: Pick<MerchantOrder, 'side' | 'status' | 'chain' | 'escrowId'>,
): OrderAction[] {
  if (!isStellarChain(order.chain)) return [];
  if (order.escrowId?.startsWith(SIMULATED_ESCROW_PREFIX)) return [];

  if (order.side === 'buy') {
    if (order.status === 'created') return ['lock'];
    if (order.status === 'fiat_sent') return ['release', 'dispute'];
    return [];
  }

  if (order.status === 'escrow_locked') return ['mark_paid', 'cancel'];
  if (order.status === 'fiat_sent') return ['dispute'];
  return [];
}

export function isSimulatedOrder(order: Pick<MerchantOrder, 'escrowId'>): boolean {
  return Boolean(order.escrowId?.startsWith(SIMULATED_ESCROW_PREFIX));
}

/** Accepts a raw 64-char lowercase SHA-256 hex digest or hashes a receipt reference string with SHA-256. */
export async function toEvidenceHash(input: string): Promise<string> {
  const trimmed = input.trim();
  if (SHA256_HEX.test(trimmed)) return trimmed;
  const encoded = new TextEncoder().encode(trimmed);
  const digest = await crypto.subtle.digest('SHA-256', encoded);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}
