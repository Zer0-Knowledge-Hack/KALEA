/**
 * Chain-agnostic identifiers and amounts for the settlement boundary
 * (docs/adr/0001-multichain-settlement.md, decisions 3 and 5).
 */
import { roundTo } from './domain';

/** CAIP-2 network identifiers Kalea can settle on. */
export const CHAIN_IDS = ['stellar:testnet', 'stellar:pubnet', 'solana:devnet'] as const;
export type ChainId = (typeof CHAIN_IDS)[number];

export const CHAIN_USDC_DECIMALS: Readonly<Record<ChainId, number>> = {
  'stellar:testnet': 7,
  'stellar:pubnet': 7,
  'solana:devnet': 6,
};

export const isChainId = (value: string): value is ChainId =>
  (CHAIN_IDS as readonly string[]).includes(value);

/** CAIP-10 account: `<namespace>:<reference>:<address>`. */
export type AccountRef = `${ChainId}:${string}`;

// CAIP-10 address charset. Whether the address exists on its network is the adapter's concern.
const ADDRESS = /^[-.%a-zA-Z0-9]{1,128}$/;

export function formatAccountRef(chain: ChainId, address: string): AccountRef {
  if (!ADDRESS.test(address)) throw new TypeError(`Invalid account address: "${address}"`);
  return `${chain}:${address}`;
}

export function parseAccountRef(value: string): { chain: ChainId; address: string } {
  const separator = value.lastIndexOf(':');
  const chain = value.slice(0, separator);
  const address = value.slice(separator + 1);
  if (separator < 0 || !isChainId(chain) || !ADDRESS.test(address))
    throw new TypeError(`Invalid CAIP-10 account: "${value}"`);
  return { chain, address };
}

/** An on-chain amount: an integer in the asset's base units. */
export interface BaseAmount {
  units: bigint;
  decimals: number;
}

// Above this, a JavaScript number no longer holds every base unit exactly.
const MAX_UNITS = 10 ** 15;

/** `mode` is required so every caller states its rounding direction. */
export function toBaseUnits(amount: number, decimals: number, mode: 'floor' | 'ceil'): bigint {
  const factor = 10 ** decimals;
  if (!Number.isFinite(amount) || amount < 0 || amount * factor > MAX_UNITS)
    throw new RangeError(`Amount out of range: ${amount}`);
  return BigInt(Math.round(roundTo(amount, decimals, mode) * factor));
}

export function fromBaseUnits(units: bigint, decimals: number): number {
  if (units < 0n || units > BigInt(MAX_UNITS)) throw new RangeError(`Units out of range: ${units}`);
  return Number(units) / 10 ** decimals;
}
