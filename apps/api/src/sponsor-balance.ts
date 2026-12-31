import { parseAccountRef } from '@kalea/shared';

export type StellarChainId = 'stellar:testnet' | 'stellar:pubnet';

const HORIZON_URL: Readonly<Record<StellarChainId, string>> = {
  'stellar:testnet': 'https://horizon-testnet.stellar.org',
  'stellar:pubnet': 'https://horizon.stellar.org',
};

export interface SponsorBalanceStatus {
  chain: StellarChainId;
  account: string;
  balanceXlm: number;
  minXlm: number;
  low: boolean;
}

/** Strips a CAIP-10 prefix when present and validates that the account belongs to the given Stellar network. */
function rawAddressOf(chain: StellarChainId, account: string): string {
  if (!account.includes(':')) return account;
  const parsed = parseAccountRef(account);
  if (parsed.chain !== chain) {
    throw new Error(`Expected account on ${chain}, got ${parsed.chain}`);
  }
  return parsed.address;
}

/** Reads the native XLM balance of a Stellar account from Horizon using a single GET request. */
export async function fetchNativeBalanceXlm(
  chain: StellarChainId,
  account: string,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<number> {
  const address = rawAddressOf(chain, account);
  const res = await fetchImpl(`${HORIZON_URL[chain]}/accounts/${address}`, { signal });
  if (!res.ok) {
    throw new Error(`Horizon answered ${res.status} while reading ${address}`);
  }
  const body = (await res.json()) as {
    balances?: { asset_type?: string; balance?: string }[];
  };
  const native = body.balances?.find((entry) => entry.asset_type === 'native');
  if (!native?.balance) {
    throw new Error(`Native XLM balance missing for ${address}`);
  }
  const value = Number(native.balance);
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`Invalid native XLM balance for ${address}`);
  }
  return value;
}

export async function checkSponsorBalance(input: {
  chain: StellarChainId;
  account: string;
  minXlm: number;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}): Promise<SponsorBalanceStatus> {
  const account = rawAddressOf(input.chain, input.account);
  const balanceXlm = await fetchNativeBalanceXlm(
    input.chain,
    account,
    input.fetchImpl,
    input.signal,
  );
  return {
    chain: input.chain,
    account,
    balanceXlm,
    minXlm: input.minXlm,
    low: balanceXlm < input.minXlm,
  };
}
