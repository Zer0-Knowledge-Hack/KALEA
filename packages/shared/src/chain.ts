/**
 * Chain-agnostic identifiers and amounts for the settlement boundary
 * (docs/adr/0001-multichain-settlement.md, decisions 3 and 5).
 */

/**
 * CAIP-2 network identifiers Kalea can settle on. The Solana reference is the first 32
 * characters of the genesis hash; wallet-facing names like `solana:devnet` are the adapter's concern.
 */
export const CHAIN_IDS = [
  'stellar:testnet',
  'stellar:pubnet',
  'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1',
] as const;
export type ChainId = (typeof CHAIN_IDS)[number];

export const CHAIN_USDC_DECIMALS: Readonly<Record<ChainId, number>> = {
  'stellar:testnet': 7,
  'stellar:pubnet': 7,
  'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1': 6,
};

export const isChainId = (value: string): value is ChainId =>
  (CHAIN_IDS as readonly string[]).includes(value);

/** CAIP-10 account: `<namespace>:<reference>:<address>`. */
export type AccountRef = `${ChainId}:${string}`;

// CAIP-10 address charset. Whether the address exists on its network is the adapter's concern.
const ADDRESS = /^[-.%a-zA-Z0-9]{1,128}$/;

export function formatAccountRef(chain: ChainId, address: string): AccountRef {
  if (!isChainId(chain) || !ADDRESS.test(address))
    throw new TypeError(`Invalid account: "${chain}:${address}"`);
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

function scale(decimals: number): number {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 15)
    throw new RangeError(`Invalid decimals: ${decimals}`);
  return 10 ** decimals;
}

/** `mode` is required so every caller states its rounding direction. */
export function toBaseUnits(amount: number, decimals: number, mode: 'floor' | 'ceil'): bigint {
  const scaled = amount * scale(decimals);
  if (!Number.isFinite(amount) || amount < 0 || scaled > MAX_UNITS)
    throw new RangeError(`Amount out of range: ${amount}`);
  // Only the error of the multiplication itself counts as noise (4.35 * 100 = 434.99999999999994).
  // A wider tolerance would round some amounts against the requested direction.
  const nearest = Math.round(scaled);
  const isNoise = Math.abs(scaled - nearest) <= scaled * Number.EPSILON * 2;
  return BigInt(isNoise ? nearest : Math[mode](scaled));
}

export function fromBaseUnits(units: bigint, decimals: number): number {
  const factor = scale(decimals);
  if (units < 0n || units > BigInt(MAX_UNITS)) throw new RangeError(`Units out of range: ${units}`);
  return Number(units) / factor;
}
