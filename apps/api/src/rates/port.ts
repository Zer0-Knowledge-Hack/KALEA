import type { Country, RateCheckedBy, RateSourceName } from '@kalea/shared';

/** The mid-market reference rate a corridor is priced from: local currency units per 1 USDC. */
export interface ReferenceRate {
  midRate: number;
  source: RateSourceName;
  /** ISO 8601 time the rate refers to. */
  asOf: string;
  /** A currency that should be live is being served from the demo value. */
  degraded: boolean;
  /** Set when a second, independent source agreed with this rate within the configured bound. */
  checkedBy?: RateCheckedBy;
}

/** Port for market reference rates (`docs/architecture.md`). Adapters live next to this file. */
export interface RateSource {
  get(country: Country): Promise<ReferenceRate>;
}
