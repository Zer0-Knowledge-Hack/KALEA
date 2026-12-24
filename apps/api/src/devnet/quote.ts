// Prices one order from the live reference rate and prints the Solana escrow amounts for it.
// Usage: pnpm --filter @kalea/api devnet:quote <country> <buy|sell> <amount> <fiat|usdc> [rail]
// Example: pnpm --filter @kalea/api devnet:quote BR buy 20 fiat
// The last line holds the `--amounts` and `--quote-expires` arguments for
// contracts/solana/escrow/scripts/flows.mjs.
import {
  COUNTRIES,
  DEMO_CORRIDOR_PRICING,
  DEMO_INTEGRATORS,
  computeQuote,
  railsFor,
  type Country,
} from '@kalea/shared';
import { env } from '../env.js';
import { createCoinGeckoRates } from '../rates/coingecko.js';
import { escrowAmounts } from './amounts.js';

const [country, side, rawAmount, amountIn, rawRail] = process.argv.slice(2);
const usage = 'Usage: devnet:quote <country> <buy|sell> <amount> <fiat|usdc> [rail]';

if (!COUNTRIES.includes(country as Country))
  throw new Error(`${usage}\nUnknown country: ${country}`);
if (side !== 'buy' && side !== 'sell') throw new Error(`${usage}\nSide must be buy or sell`);
if (amountIn !== 'fiat' && amountIn !== 'usdc')
  throw new Error(`${usage}\nAmount must be in fiat or usdc`);
const rails = railsFor(country as Country);
const rail = rails.find((r) => r === (rawRail ?? rails[0]));
if (!rail)
  throw new Error(`${usage}\nUnknown rail for ${country}: ${rawRail} (one of ${rails.join(', ')})`);
if (!env.coingecko)
  throw new Error('COINGECKO_API_KEY is not set: this demo needs a live reference rate.');

const pricing = DEMO_CORRIDOR_PRICING.find((p) => p.country === country);
if (!pricing) throw new Error(`No pricing configured for ${country}`);

const rates = createCoinGeckoRates({ ...env.coingecko, pricing: DEMO_CORRIDOR_PRICING });
const reference = await rates.get(country as Country);
if (reference.source !== 'coingecko' || reference.degraded)
  throw new Error(
    `No live CoinGecko rate for ${country}: refusing to lock an order on a demo rate.`,
  );

const quote = computeQuote({
  pricing: { ...pricing, midRate: reference.midRate },
  integrator: DEMO_INTEGRATORS[0],
  side,
  rail,
  amount: Number(rawAmount),
  amountIn,
  now: Date.now(),
});
const amounts = escrowAmounts(quote);
if (amounts.recipientAmount < 1_000_000n)
  throw new Error('The escrow minimum is 1 USDC to the recipient: quote a larger amount.');

console.log(
  JSON.stringify(
    {
      country: quote.country,
      side: quote.side,
      rail: quote.rail,
      midRate: reference.midRate,
      rateSource: reference.source,
      rateAsOf: reference.asOf,
      rate: quote.rate,
      fiatAmount: `${quote.fiatAmount} ${quote.fiatCurrency}`,
      usdcAmount: quote.usdcAmount,
      breakdown: quote.breakdown,
      expiresAt: quote.expiresAt,
      escrowBaseUnits: Object.fromEntries(
        Object.entries(amounts).map(([k, v]) => [k, v.toString()]),
      ),
    },
    null,
    2,
  ),
);
console.log(
  `--amounts ${amounts.recipientAmount},${amounts.reward},${amounts.insurance} ` +
    `--quote-expires ${quote.expiresAt}`,
);
