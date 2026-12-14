import { serve } from '@hono/node-server';
import { DEMO_CORRIDOR_PRICING } from '@kalea/shared';
import { createApp } from './app.js';
import { env } from './env.js';
import { createCoinGeckoRates } from './rates/coingecko.js';

if (env.integratorKeys.length === 0)
  console.warn('INTEGRATOR_API_KEYS is not set: no integrator can authenticate.');
if (!env.coingecko)
  console.warn('COINGECKO_API_KEY is not set: every corridor is priced from its demo rate.');

// The composition root: only here does the API pick the CoinGecko adapter, and only when a key is set.
const app = createApp(
  env.coingecko
    ? { rates: createCoinGeckoRates({ ...env.coingecko, pricing: DEMO_CORRIDOR_PRICING }) }
    : {},
);

serve({ fetch: app.fetch, port: env.port }, (i) =>
  console.log(`KALEA API -> http://localhost:${i.port}`),
);
