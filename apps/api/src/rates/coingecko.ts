import { createLiveRates, type LiveRateOptions } from './live-rates.js';
import type { RateSource } from './port.js';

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

export interface CoinGeckoOptions extends LiveRateOptions {
  apiKey: string;
  plan: CoinGeckoPlan;
}

/** USDC reference rates from the CoinGecko API (`simple/price`), served while at most 10 minutes old. */
export function createCoinGeckoRates(options: CoinGeckoOptions): RateSource {
  const plan = PLANS[options.plan];
  return createLiveRates(
    {
      name: 'CoinGecko',
      source: 'coingecko',
      currencies: COINGECKO_CURRENCIES,
      timeField: 'last_updated_at',
      maxAgeMs: 10 * 60_000,
      async read(fetch, currencies, signal) {
        const url = new URL(`${plan.baseUrl}/simple/price`);
        url.searchParams.set('ids', COIN_ID);
        url.searchParams.set('vs_currencies', currencies.map((c) => c.toLowerCase()).join(','));
        url.searchParams.set('include_last_updated_at', 'true');
        // The key travels in a header, never in the URL, so it cannot end up in access logs.
        const res = await fetch(url, {
          headers: { accept: 'application/json', [plan.header]: options.apiKey },
          signal,
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const body: unknown = await res.json();
        const coin = (body as Record<string, unknown> | null)?.[COIN_ID];
        if (typeof coin !== 'object' || coin === null) throw new Error('unexpected response shape');
        const fields = coin as Record<string, unknown>;
        const updatedAt = fields.last_updated_at;
        if (typeof updatedAt !== 'number' || !Number.isFinite(updatedAt) || updatedAt <= 0)
          throw new Error('missing last_updated_at');
        return {
          values: Object.fromEntries(currencies.map((c) => [c, fields[c.toLowerCase()]])),
          updatedAt: updatedAt * 1000,
        };
      },
    },
    options,
  );
}
