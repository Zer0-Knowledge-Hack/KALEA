import { COUNTRY_CATALOG } from '@kalea/shared';
import type { RateSource } from './port.js';

/**
 * Currencies priced from Reflector. Every other one is priced from Yadio, even when Reflector publishes it: where
 * the official and the free-market rate differ, as for ARS, the API uses the free-market source.
 */
const REFLECTOR_PRICED: ReadonlySet<string> = new Set(['BRL', 'MXN']);

export interface SourcesByCurrency {
  /** Absent when the source is off. */
  reflector?: RateSource | undefined;
  yadio?: RateSource | undefined;
  /** Serves the currencies whose source is off. */
  demo: RateSource;
}

/** Reads each currency from its own source, and never from the other one when that source fails. */
export function createRatesByCurrency({ reflector, yadio, demo }: SourcesByCurrency): RateSource {
  return {
    get: (country) =>
      ((REFLECTOR_PRICED.has(COUNTRY_CATALOG[country].currency) ? reflector : yadio) ?? demo).get(
        country,
      ),
  };
}
