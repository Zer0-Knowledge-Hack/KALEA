import { serve } from '@hono/node-server';
import { createApp, seedPersistence } from './app.js';
import { env } from './env.js';
import { liveRates } from './rates/live.js';
import { createPgDatabase } from './persistence/database.js';
import { createMemoryPersistence } from './persistence/memory.js';
import { createPostgresPersistence } from './persistence/postgres.js';
import { liveChainRegistry, liveSettlementSync } from './settlement-live.js';
import { runSettlementLoop } from './settlement-sync.js';
import { nodeSender } from './webhook-send.js';
import { runWebhookLoop } from './webhooks.js';

if (env.integratorKeys.length === 0)
  console.warn('INTEGRATOR_API_KEYS is not set: no integrator can authenticate.');
if (!env.coingecko)
  console.warn('COINGECKO_API_KEY is not set: BRL and MXN are priced from their demo rates.');
if (!env.yadio)
  console.warn('YADIO_RATES is not true: BOB and PEN are priced from their demo rates.');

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
const app = createApp({
  ...(rates ? { rates } : {}),
  persistence,
  chainRegistry: liveChainRegistry(persistence),
});

const sync = liveSettlementSync(persistence);
if (sync) runSettlementLoop(sync);
runWebhookLoop({ persistence, send: nodeSender(), limit: 20 });

serve({ fetch: app.fetch, port: env.port }, (i) =>
  console.log(`KALEA API -> http://localhost:${i.port}`),
);
