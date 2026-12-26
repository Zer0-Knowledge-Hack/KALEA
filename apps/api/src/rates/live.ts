import { DEMO_CORRIDOR_PRICING } from '@kalea/shared';
import { REFLECTOR_TESTNET, createReflectorReader, sorobanLastPrice } from '@kalea/rates-reflector';
import { env } from '../env.js';
import { createCoinGeckoRates } from './coingecko.js';
import { createCrossCheckedRates } from './cross-check.js';
import type { RateSource } from './port.js';

// The composition root: only here does the API pick the CoinGecko adapter, and only when a key is set. Reflector, when
// configured, cross-checks those live rates; it applies to every quote, whatever network the order settles on.
export function liveRates(): RateSource | undefined {
  if (!env.coingecko) return undefined;
  const coingecko = createCoinGeckoRates({ ...env.coingecko, pricing: DEMO_CORRIDOR_PRICING });
  if (!env.reflector) return coingecko;
  const reader = createReflectorReader({
    ...REFLECTOR_TESTNET,
    lastPrice: sorobanLastPrice({ ...REFLECTOR_TESTNET, rpcUrl: env.reflector.rpcUrl }),
  });
  return createCrossCheckedRates(coingecko, reader, {
    maxDivergence: env.reflector.maxDivergence,
    pricing: DEMO_CORRIDOR_PRICING,
  });
}
