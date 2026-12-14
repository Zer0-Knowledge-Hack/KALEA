import { USDC_DECIMALS, type Quote } from '@kalea/shared';

/** Decimals of Circle's USDC mint on Solana. Kalea amounts carry `USDC_DECIMALS` (7, from Stellar). */
export const SOLANA_USDC_DECIMALS = 6;

/**
 * A quote amount in Solana USDC base units, rounded down.
 *
 * Quote amounts are already rounded to `USDC_DECIMALS`, so scaling by 10^USDC_DECIMALS gives an integer up to
 * float noise; `Math.round` removes that noise before the exact integer division drops the extra decimal.
 * Temporary until `toBaseUnits(..., 'floor')` from #66 is on main.
 */
export function toSolanaUsdcBaseUnits(amount: number): bigint {
  if (!Number.isFinite(amount) || amount < 0) throw new Error(`Invalid USDC amount: ${amount}`);
  const scaled = Math.round(amount * 10 ** USDC_DECIMALS);
  if (!Number.isSafeInteger(scaled)) throw new Error(`USDC amount out of range: ${amount}`);
  return BigInt(scaled) / 10n ** BigInt(USDC_DECIMALS - SOLANA_USDC_DECIMALS);
}

/** The three amounts the Solana escrow's `lock` takes, in base units. */
export interface EscrowAmounts {
  recipientAmount: bigint;
  reward: bigint;
  insurance: bigint;
}

/**
 * Escrow amounts for a quote. Each part is rounded down on its own, so the locked total can be up to three base
 * units below `breakdown.escrowUsdc`; no party receives more than the quote says.
 */
export function escrowAmounts(quote: Pick<Quote, 'breakdown'>): EscrowAmounts {
  const { recipientUsdc, merchantRewardUsdc, insuranceUsdc } = quote.breakdown;
  return {
    recipientAmount: toSolanaUsdcBaseUnits(recipientUsdc),
    reward: toSolanaUsdcBaseUnits(merchantRewardUsdc),
    insurance: toSolanaUsdcBaseUnits(insuranceUsdc),
  };
}
