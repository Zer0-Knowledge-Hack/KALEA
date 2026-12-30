import { createLiveRates, type LiveRateOptions, type RateReading } from './live-rates.js';
import type { RateSource } from './port.js';

/** Latin American currencies Yadio quotes (`/exrates/USD`, checked 2026-12-27). */
export const YADIO_CURRENCIES: ReadonlySet<string> = new Set([
  'ARS',
  'BOB',
  'BRL',
  'CLP',
  'COP',
  'CRC',
  'CUP',
  'DOP',
  'GTQ',
  'HNL',
  'MXN',
  'NIO',
  'PAB',
  'PEN',
  'PYG',
  'UYU',
  'VES',
]);

export type YadioOptions = LiveRateOptions;

/** Reads every currency at once. No key: https://yadio.io/api.html */
export async function readYadioRates(
  fetch: typeof globalThis.fetch,
  signal?: AbortSignal,
): Promise<RateReading> {
  const res = await fetch('https://api.yadio.io/exrates/USD', {
    headers: { accept: 'application/json' },
    ...(signal ? { signal } : {}),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const body = (await res.json()) as Record<string, unknown> | null;
  const values = body?.USD;
  if (body?.base !== 'USD' || typeof values !== 'object' || values === null)
    throw new Error('unexpected response shape');
  const { timestamp } = body;
  if (typeof timestamp !== 'number' || !Number.isFinite(timestamp) || timestamp <= 0)
    throw new Error('missing timestamp');
  return { values: values as Record<string, unknown>, updatedAt: timestamp };
}

/**
 * Free-market reference rates from Yadio. It updates every 5 minutes, so a rate is served while at most 15 minutes
 * old: one missed update does not stop the quotes.
 *
 * Yadio quotes the US dollar, and this adapter takes 1 USDC as 1 USD. If USDC loses its peg, these rates do not
 * follow it.
 *
 * Its terms (https://yadio.io/terms.html) require naming and linking yadio.io wherever a rate is used or shown.
 */
export function createYadioRates(options: YadioOptions): RateSource {
  return createLiveRates(
    {
      name: 'Yadio',
      source: 'yadio',
      currencies: YADIO_CURRENCIES,
      timeField: 'timestamp',
      maxAgeMs: 15 * 60_000,
      read: (fetch, _currencies, signal) => readYadioRates(fetch, signal),
    },
    options,
  );
}
