import { COUNTRY_CATALOG, type CorridorPricing, type Country } from '@kalea/shared';
import type { RateSource, ReferenceRate } from './port.js';

/** One answer of a provider: local currency per 1 USDC, not checked yet, and when the provider updated it. */
export interface RateReading {
  values: Readonly<Record<string, unknown>>;
  /** Epoch milliseconds. */
  updatedAt: number;
}

export interface LiveRateOptions {
  /** Configured corridors. Their `midRate` is the demo value, served when no live rate is accepted. */
  pricing: readonly CorridorPricing[];
  /** Injectable for tests. */
  fetch?: typeof globalThis.fetch;
  now?: () => number;
  /** One request (successful or not) is reused for this long. Default 60 s. */
  ttlMs?: number;
  /** A rate is served while its update time is at most this old. */
  maxAgeMs?: number;
  /** A rate is rejected when it differs from the demo value by more than this fraction. Default 0.3. */
  maxDeviation?: number;
  /** Default 3 s. */
  timeoutMs?: number;
  /** Receives failures and rejected rates, never a key or the response body. Default `console.warn`. */
  onError?: (message: string) => void;
}

export interface RateProvider {
  /** For the messages of `onError`. */
  name: string;
  source: Exclude<ReferenceRate['source'], 'demo'>;
  /** The currencies it can quote. */
  currencies: ReadonlySet<string>;
  /** The field that carries the update time, for the messages of `onError`. */
  timeField: string;
  maxAgeMs: number;
  /** Rejects when the provider fails or its answer has no usable shape or time. */
  read(
    fetch: typeof globalThis.fetch,
    currencies: readonly string[],
    signal: AbortSignal,
  ): Promise<RateReading>;
}

interface LiveRate {
  midRate: number;
  updatedAt: number;
}

/** Clock skew tolerated for an update time slightly ahead of the server clock. */
const FUTURE_SKEW_MS = 60_000;

/**
 * Reference rates from a live provider.
 *
 * - It fetches only when a request needs a covered currency, never on a background poller, and one request
 *   covers every configured currency the provider quotes. Concurrent callers share it, and its result (including a
 *   failure) is reused for `ttlMs`, so an outage does not turn every request into a new call.
 * - A rate is accepted only if it is finite and positive, within `maxDeviation` of the demo value, and its update
 *   time is no older than `maxAgeMs` (and not in the future). A rejected or failed fetch keeps the last accepted
 *   rate, which is served until it is `maxAgeMs` old.
 * - A covered currency without an accepted rate is served from the demo value with `degraded: true`. A currency
 *   the provider does not cover is served from the demo value with `degraded: false`.
 */
export function createLiveRates(provider: RateProvider, options: LiveRateOptions): RateSource {
  const { name } = provider;
  const doFetch = options.fetch ?? globalThis.fetch;
  const now = options.now ?? Date.now;
  const ttlMs = options.ttlMs ?? 60_000;
  const maxAgeMs = options.maxAgeMs ?? provider.maxAgeMs;
  const maxDeviation = options.maxDeviation ?? 0.3;
  const timeoutMs = options.timeoutMs ?? 3_000;
  const onError = options.onError ?? ((message: string) => console.warn(message));

  const demo = new Map<Country, number>(options.pricing.map((p) => [p.country, p.midRate]));
  const currencyOf = (country: Country) => COUNTRY_CATALOG[country].currency;
  /** Demo value per covered currency, used for the deviation bound. */
  const covered = new Map<string, number>();
  for (const p of options.pricing) {
    const currency = currencyOf(p.country);
    if (provider.currencies.has(currency)) covered.set(currency, p.midRate);
  }

  const accepted = new Map<string, LiveRate>();
  let lastAttemptAt = -Infinity;
  let inflight: Promise<void> | null = null;

  function accept(currency: string, value: unknown, updatedAt: number): void {
    const demoRate = covered.get(currency)!;
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
      onError(`${name} returned no usable ${currency} rate`);
      return;
    }
    if (Math.abs(value / demoRate - 1) > maxDeviation) {
      onError(
        `${name} ${currency} rate rejected: more than ${maxDeviation * 100}% from the demo rate`,
      );
      return;
    }
    const age = now() - updatedAt;
    if (age > maxAgeMs || age < -FUTURE_SKEW_MS) {
      onError(`${name} ${currency} rate rejected: ${provider.timeField} is out of range`);
      return;
    }
    // An older response (for example from an upstream cache) never replaces a newer accepted rate.
    const previous = accepted.get(currency);
    if (previous && updatedAt < previous.updatedAt) return;
    accepted.set(currency, { midRate: value, updatedAt });
  }

  async function refresh(): Promise<void> {
    lastAttemptAt = now();
    const currencies = [...covered.keys()];
    try {
      const { values, updatedAt } = await provider.read(
        doFetch,
        currencies,
        AbortSignal.timeout(timeoutMs),
      );
      for (const currency of currencies) accept(currency, values[currency], updatedAt);
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'unknown error';
      onError(`${name} reference rates unavailable (${reason})`);
    }
  }

  async function ensureFresh(): Promise<void> {
    if (inflight) return inflight;
    if (now() - lastAttemptAt < ttlMs) return;
    inflight = refresh().finally(() => {
      inflight = null;
    });
    return inflight;
  }

  return {
    async get(country): Promise<ReferenceRate> {
      const demoRate = demo.get(country);
      if (demoRate === undefined) throw new Error(`No reference rate configured for ${country}`);
      const currency = currencyOf(country);
      const fallback = (degraded: boolean): ReferenceRate => ({
        midRate: demoRate,
        source: 'demo',
        asOf: new Date(now()).toISOString(),
        degraded,
      });
      if (!covered.has(currency)) return fallback(false);

      await ensureFresh();
      const live = accepted.get(currency);
      if (!live || now() - live.updatedAt > maxAgeMs) return fallback(true);
      return {
        midRate: live.midRate,
        source: provider.source,
        asOf: new Date(live.updatedAt).toISOString(),
        degraded: false,
      };
    },
  };
}
