import { parseAccountRef, type AccountRef, type ChainId, type OrderStatus } from '@kalea/shared';
import { Status } from '@kalea/escrow-solana-client';
import {
  AccountRole,
  address,
  getAddressEncoder,
  getBase16Decoder,
  getBase16Encoder,
  getProgramDerivedAddress,
  type Address,
  type Instruction,
  type ReadonlyUint8Array,
} from '@solana/kit';

/** Devnet, by the CAIP-2 reference of its genesis hash. */
export const SOLANA_CHAIN = 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1' satisfies ChainId;
export type SolanaChain = typeof SOLANA_CHAIN;

export const TOKEN_PROGRAM_ADDRESS = address('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
export const ASSOCIATED_TOKEN_PROGRAM_ADDRESS = address(
  'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL',
);
export const SYSTEM_PROGRAM_ADDRESS = address('11111111111111111111111111111111');

/** Instruction index of `CreateIdempotent` in the associated token account program. */
export const CREATE_ATA_IDEMPOTENT = 1;

/** Returns the Solana address of a CAIP-10 account, rejecting accounts on other chains. */
export function toAddress(account: AccountRef): Address {
  const { chain, address: value } = parseAccountRef(account);
  if (chain !== SOLANA_CHAIN) throw new TypeError(`Account is not on ${SOLANA_CHAIN}: ${account}`);
  return address(value);
}

export const toAccountRef = (value: Address): AccountRef => `${SOLANA_CHAIN}:${value}`;

/** Decodes a 32-byte value given as 64 hex characters. */
export function hexToBytes32(hex: string, name: string): Uint8Array {
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) throw new TypeError(`${name} must be 32 bytes as hex`);
  return new Uint8Array(getBase16Encoder().encode(hex.toLowerCase()));
}

export const bytesToHex = (bytes: ReadonlyUint8Array): string => getBase16Decoder().decode(bytes);

/** On-chain status to the order lifecycle in `@kalea/shared`. */
export const STATUS_MAP: Readonly<Record<Status, Exclude<OrderStatus, 'created'>>> = {
  [Status.EscrowLocked]: 'escrow_locked',
  [Status.FiatSent]: 'fiat_sent',
  [Status.Disputed]: 'disputed',
  [Status.Released]: 'released',
  [Status.Cancelled]: 'cancelled',
  [Status.Expired]: 'expired',
};

export async function findAssociatedTokenAddress(
  owner: Address,
  mint: Address,
  tokenProgram: Address = TOKEN_PROGRAM_ADDRESS,
): Promise<Address> {
  const encoder = getAddressEncoder();
  const [ata] = await getProgramDerivedAddress({
    programAddress: ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
    seeds: [encoder.encode(owner), encoder.encode(tokenProgram), encoder.encode(mint)],
  });
  return ata;
}

/** Creates `owner`'s associated token account for `mint` if it does not exist yet; no-op otherwise. */
export function createAtaIdempotentInstruction(input: {
  payer: Address;
  ata: Address;
  owner: Address;
  mint: Address;
  tokenProgram?: Address;
}): Instruction {
  return {
    programAddress: ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
    accounts: [
      { address: input.payer, role: AccountRole.WRITABLE_SIGNER },
      { address: input.ata, role: AccountRole.WRITABLE },
      { address: input.owner, role: AccountRole.READONLY },
      { address: input.mint, role: AccountRole.READONLY },
      { address: SYSTEM_PROGRAM_ADDRESS, role: AccountRole.READONLY },
      { address: input.tokenProgram ?? TOKEN_PROGRAM_ADDRESS, role: AccountRole.READONLY },
    ],
    data: new Uint8Array([CREATE_ATA_IDEMPOTENT]),
  };
}
