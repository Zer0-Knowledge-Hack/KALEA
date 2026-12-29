import { DEMO_CORRIDOR_PRICING } from '@kalea/shared';
import { REFLECTOR_TESTNET, createReflectorReader, sorobanLastPrice } from '@kalea/rates-reflector';
import { env } from '../env.js';
import { createRatesByCurrency } from './by-currency.js';
import { createCoinGeckoRates } from './coingecko.js';
import { createCrossCheckedRates } from './cross-check.js';
import type { RateSource } from './port.js';
import { createStaticRates } from './static.js';
import { createYadioRates } from './yadio.js';

// The composition root: only here does the API pick its live sources, CoinGecko when a key is set and Yadio when
// YADIO_RATES is true. Reflector, when configured, cross-checks the CoinGecko rates; it applies to every quote,
// whatever network the order settles on.
export function liveRates(): RateSource | undefined {
  if (!env.coingecko && !env.yadio) return undefined;
  const pricing = DEMO_CORRIDOR_PRICING;
  return createRatesByCurrency({
    coingecko: checkedCoinGecko(),
    yadio: env.yadio ? createYadioRates({ pricing }) : undefined,
    demo: createStaticRates(pricing),
  });
}

function checkedCoinGecko(): RateSource | undefined {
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
