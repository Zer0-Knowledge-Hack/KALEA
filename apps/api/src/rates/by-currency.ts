import { COUNTRY_CATALOG } from '@kalea/shared';
import type { RateSource } from './port.js';

/**
 * Currencies priced from CoinGecko. Every other one is priced from Yadio, even when CoinGecko quotes it: where the
 * official and the free-market rate differ, as for ARS, CoinGecko follows the official one.
 */
const COINGECKO_PRICED: ReadonlySet<string> = new Set(['BRL', 'MXN', 'USD']);

export interface SourcesByCurrency {
  /** Absent when the source is off. */
  coingecko?: RateSource | undefined;
  yadio?: RateSource | undefined;
  /** Serves the currencies whose source is off. */
  demo: RateSource;
}

/** Reads each currency from its own source, and never from the other one when that source fails. */
export function createRatesByCurrency({ coingecko, yadio, demo }: SourcesByCurrency): RateSource {
  return {
    get: (country) =>
      ((COINGECKO_PRICED.has(COUNTRY_CATALOG[country].currency) ? coingecko : yadio) ?? demo).get(
        country,
      ),
  };
}
