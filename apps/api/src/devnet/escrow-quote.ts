// Prices one escrow order from the live reference rate, in the base units of the chosen chain.
import {
  COUNTRIES,
  DEMO_CORRIDOR_PRICING,
  DEMO_INTEGRATORS,
  computeQuote,
  isChainId,
  railsFor,
  type ChainId,
  type Country,
  type Quote,
} from '@kalea/shared';
import type { RateSource } from '../rates/port.js';
import { escrowBaseUnits, type EscrowAmounts } from '../escrow-terms.js';

export interface EscrowQuoteRequest {
  chain: string;
  country: string;
  side: string;
  amount: string;
  amountIn: string;
  /** Defaults to the first rail of the country. */
  rail: string | undefined;
}

export interface EscrowOrderPrice {
  chain: ChainId;
  quote: Quote;
  midRate: number;
  rateSource: string;
  rateAsOf: string;
  amounts: EscrowAmounts;
}

export async function priceEscrowOrder(
  request: EscrowQuoteRequest,
  rates: RateSource,
  now: number,
): Promise<EscrowOrderPrice> {
  const { chain, side, amountIn } = request;
  if (!isChainId(chain)) throw new Error(`Unknown chain: ${chain}`);
  const country = request.country as Country;
  if (!COUNTRIES.includes(country)) throw new Error(`Unknown country: ${country}`);
  if (side !== 'buy' && side !== 'sell') throw new Error('Side must be buy or sell');
  if (amountIn !== 'fiat' && amountIn !== 'usdc') throw new Error('Amount must be in fiat or usdc');
  const rails = railsFor(country);
  const rail = rails.find((r) => r === (request.rail ?? rails[0]));
  if (!rail)
    throw new Error(`Unknown rail for ${country}: ${request.rail} (one of ${rails.join(', ')})`);
  const pricing = DEMO_CORRIDOR_PRICING.find((p) => p.country === country);
  if (!pricing) throw new Error(`No pricing configured for ${country}`);

  const reference = await rates.get(country);
  if (reference.source !== 'coingecko' || reference.degraded)
    throw new Error(
      `No live CoinGecko rate for ${country}: refusing to lock an order on a demo rate.`,
    );

  // Priced without `chain`, as devnet:quote does: the quote keeps 7 decimals and only the base units are
  // cut to the chain's precision, so Solana amounts are the same from both commands.
  const quote = computeQuote({
    pricing: { ...pricing, midRate: reference.midRate },
    integrator: DEMO_INTEGRATORS[0]!,
    side,
    rail,
    amount: Number(request.amount),
    amountIn,
    now,
  });
  return {
    chain,
    quote,
    midRate: reference.midRate,
    rateSource: reference.source,
    rateAsOf: reference.asOf,
    amounts: escrowBaseUnits(chain, quote.breakdown),
  };
}

/**
 * The arguments to paste into the chain's flow script. A Stellar quote names its chain, which flows.sh requires,
 * so 6-decimal amounts of another chain cannot be locked as 7-decimal ones.
 */
export function escrowArgs({ chain, amounts, quote }: EscrowOrderPrice): string {
  const prefix = chain.startsWith('stellar:') ? `--chain ${chain} ` : '';
  const { recipientAmount, reward, insurance } = amounts;
  return `${prefix}--amounts ${recipientAmount},${reward},${insurance} --quote-expires ${quote.expiresAt}`;
}
