// Prices one order from the live reference rate and prints the escrow amounts in the chain's base units.
// Usage: pnpm --filter @kalea/api escrow:quote <chain> <country> <buy|sell> <amount> <fiat|usdc> [rail]
// Example: pnpm --filter @kalea/api escrow:quote stellar:testnet BR buy 20 fiat
// The last line holds the `--amounts` and `--quote-expires` arguments for the escrow flow scripts
// (contracts/stellar/scripts/flows.sh and contracts/solana/escrow/scripts/flows.mjs).
import { DEMO_CORRIDOR_PRICING } from '@kalea/shared';
import { env } from '../env.js';
import { createCoinGeckoRates } from '../rates/coingecko.js';
import { priceEscrowOrder } from './escrow-quote.js';

const usage = 'Usage: escrow:quote <chain> <country> <buy|sell> <amount> <fiat|usdc> [rail]';
const args = process.argv.slice(2);
if (args.length < 5 || args.length > 6) throw new Error(usage);
const [chain, country, side, amount, amountIn, rail] = args as [
  string,
  string,
  string,
  string,
  string,
  string?,
];
if (!env.coingecko)
  throw new Error('COINGECKO_API_KEY is not set: this command needs a live reference rate.');

const rates = createCoinGeckoRates({ ...env.coingecko, pricing: DEMO_CORRIDOR_PRICING });
const order = await priceEscrowOrder(
  { chain, country, side, amount, amountIn, rail },
  rates,
  Date.now(),
);
const { quote, amounts } = order;

console.log(
  JSON.stringify(
    {
      chain: order.chain,
      country: quote.country,
      side: quote.side,
      rail: quote.rail,
      midRate: order.midRate,
      rateSource: order.rateSource,
      rateAsOf: order.rateAsOf,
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
