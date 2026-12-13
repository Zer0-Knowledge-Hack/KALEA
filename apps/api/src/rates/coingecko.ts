import { COUNTRY_CATALOG, type CorridorPricing, type Country } from '@kalea/shared';
import type { RateSource, ReferenceRate } from './port.js';

/** Currencies CoinGecko quotes USDC in (`/simple/supported_vs_currencies`, checked 2026-12-11). */
export const COINGECKO_CURRENCIES: ReadonlySet<string> = new Set([
  'BRL',
  'MXN',
  'ARS',
  'CLP',
  'USD',
]);

export type CoinGeckoPlan = 'demo' | 'pro';

const PLANS: Readonly<Record<CoinGeckoPlan, { baseUrl: string; header: string }>> = {
  demo: { baseUrl: 'https://api.coingecko.com/api/v3', header: 'x-cg-demo-api-key' },
  pro: { baseUrl: 'https://pro-api.coingecko.com/api/v3', header: 'x-cg-pro-api-key' },
};

const COIN_ID = 'usd-coin';

export interface CoinGeckoOptions {
  apiKey: string;
  plan: CoinGeckoPlan;
  /** Configured corridors. Their `midRate` is the demo value, served when no live rate is accepted. */
  pricing: readonly CorridorPricing[];
  /** Injectable for tests. */
  fetch?: typeof globalThis.fetch;
  now?: () => number;
  /** One request (successful or not) is reused for this long. Default 60 s. */
  ttlMs?: number;
  /** A rate is served while its `last_updated_at` is at most this old. Default 10 min. */
  maxAgeMs?: number;
  /** A rate is rejected when it differs from the demo value by more than this fraction. Default 0.3. */
  maxDeviation?: number;
  /** Default 3 s. */
  timeoutMs?: number;
  /** Receives failures and rejected rates, never the key or the response body. Default `console.warn`. */
  onError?: (message: string) => void;
}

interface LiveRate {
  midRate: number;
  /** CoinGecko's `last_updated_at`, in epoch milliseconds. */
  updatedAt: number;
}

/** Clock skew tolerated for a `last_updated_at` slightly ahead of the server clock. */
const FUTURE_SKEW_MS = 60_000;

/**
 * USDC reference rates from the CoinGecko API (`simple/price`).
 *
 * - It fetches only when a request needs a covered currency, never on a background poller, and one request
 *   covers every configured currency CoinGecko quotes. Concurrent callers share it, and its result (including a
 *   failure) is reused for `ttlMs`, so an outage does not turn every request into a new call.
 * - A rate is accepted only if it is finite and positive, within `maxDeviation` of the demo value, and its
 *   `last_updated_at` is no older than `maxAgeMs` (and not in the future). A rejected or failed fetch keeps the
 *   last accepted rate, which is served until it is `maxAgeMs` old.
 * - A covered currency without an accepted rate is served from the demo value with `degraded: true`. A currency
 *   CoinGecko does not cover is served from the demo value with `degraded: false`.
 */
export function createCoinGeckoRates(options: CoinGeckoOptions): RateSource {
  const plan = PLANS[options.plan];
  const doFetch = options.fetch ?? globalThis.fetch;
  const now = options.now ?? Date.now;
  const ttlMs = options.ttlMs ?? 60_000;
  const maxAgeMs = options.maxAgeMs ?? 10 * 60_000;
  const maxDeviation = options.maxDeviation ?? 0.3;
  const timeoutMs = options.timeoutMs ?? 3_000;
  const onError = options.onError ?? ((message: string) => console.warn(message));

  const demo = new Map<Country, number>(options.pricing.map((p) => [p.country, p.midRate]));
  const currencyOf = (country: Country) => COUNTRY_CATALOG[country].currency;
  /** Demo value per covered currency, used for the deviation bound. */
  const covered = new Map<string, number>();
  for (const p of options.pricing) {
    const currency = currencyOf(p.country);
    if (COINGECKO_CURRENCIES.has(currency)) covered.set(currency, p.midRate);
  }

  const accepted = new Map<string, LiveRate>();
  let lastAttemptAt = -Infinity;
  let inflight: Promise<void> | null = null;

  function accept(currency: string, value: unknown, updatedAt: number): void {
    const demoRate = covered.get(currency)!;
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
      onError(`CoinGecko returned no usable ${currency} rate`);
      return;
    }
    if (Math.abs(value / demoRate - 1) > maxDeviation) {
      onError(
        `CoinGecko ${currency} rate rejected: more than ${maxDeviation * 100}% from the demo rate`,
      );
      return;
    }
    const age = now() - updatedAt;
    if (age > maxAgeMs || age < -FUTURE_SKEW_MS) {
      onError(`CoinGecko ${currency} rate rejected: last_updated_at is out of range`);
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
    const url = new URL(`${plan.baseUrl}/simple/price`);
    url.searchParams.set('ids', COIN_ID);
    url.searchParams.set('vs_currencies', currencies.map((c) => c.toLowerCase()).join(','));
    url.searchParams.set('include_last_updated_at', 'true');
    try {
      // The key travels in a header, never in the URL, so it cannot end up in access logs.
      const res = await doFetch(url, {
        headers: { accept: 'application/json', [plan.header]: options.apiKey },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body: unknown = await res.json();
      const coin = (body as Record<string, unknown> | null)?.[COIN_ID];
      if (typeof coin !== 'object' || coin === null) throw new Error('unexpected response shape');
      const fields = coin as Record<string, unknown>;
      const updatedAt = fields.last_updated_at;
      if (typeof updatedAt !== 'number' || !Number.isFinite(updatedAt) || updatedAt <= 0)
        throw new Error('missing last_updated_at');
      for (const currency of currencies)
        accept(currency, fields[currency.toLowerCase()], updatedAt * 1000);
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'unknown error';
      onError(`CoinGecko reference rates unavailable (${reason})`);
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
        source: 'coingecko',
        asOf: new Date(live.updatedAt).toISOString(),
        degraded: false,
      };
    },
  };
}
