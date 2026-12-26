import { serve } from '@hono/node-server';
import { DEMO_CORRIDOR_PRICING } from '@kalea/shared';
import { createApp, seedPersistence } from './app.js';
import { env } from './env.js';
import { REFLECTOR_TESTNET, createReflectorReader, sorobanLastPrice } from '@kalea/rates-reflector';
import { createCoinGeckoRates } from './rates/coingecko.js';
import { createCrossCheckedRates } from './rates/cross-check.js';
import type { RateSource } from './rates/port.js';
import { createPgDatabase } from './persistence/database.js';
import { createMemoryPersistence } from './persistence/memory.js';
import { createPostgresPersistence } from './persistence/postgres.js';

if (env.integratorKeys.length === 0)
  console.warn('INTEGRATOR_API_KEYS is not set: no integrator can authenticate.');
if (!env.coingecko)
  console.warn('COINGECKO_API_KEY is not set: every corridor is priced from its demo rate.');

// The composition root: only here does the API pick the CoinGecko adapter, and only when a key is set. Reflector, when
// configured, cross-checks those live rates; it applies to every quote, whatever network the order settles on.
function liveRates(): RateSource | undefined {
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

const rates = liveRates();
/** PostgreSQL when DATABASE_URL is set (migrated), otherwise in memory; seeded either way. */
async function startPersistence() {
  if (!env.databaseUrl)
    console.warn('DATABASE_URL is not set: state is in memory and a restart loses it.');
  const persistence = env.databaseUrl
    ? await createPostgresPersistence(createPgDatabase({ connectionString: env.databaseUrl }))
    : createMemoryPersistence();
  await seedPersistence(persistence, env);
  return persistence;
}

const persistence = await startPersistence();
const app = createApp({ ...(rates ? { rates } : {}), persistence });

serve({ fetch: app.fetch, port: env.port }, (i) =>
  console.log(`KALEA API -> http://localhost:${i.port}`),
);
