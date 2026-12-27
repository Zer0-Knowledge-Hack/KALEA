import { serve } from '@hono/node-server';
import { createApp, seedPersistence } from './app.js';
import { env } from './env.js';
import { liveRates } from './rates/live.js';
import { createPgDatabase } from './persistence/database.js';
import { createMemoryPersistence } from './persistence/memory.js';
import { createPostgresPersistence } from './persistence/postgres.js';
import { RECONCILE_EVERY_MS, liveSettlementSync } from './settlement-live.js';

if (env.integratorKeys.length === 0)
  console.warn('INTEGRATOR_API_KEYS is not set: no integrator can authenticate.');
if (!env.coingecko)
  console.warn('COINGECKO_API_KEY is not set: every corridor is priced from its demo rate.');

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

const sync = liveSettlementSync(persistence);
if (sync) {
  let reconciledAt = -Infinity;
  const loop = async () => {
    const reconcile = Date.now() - reconciledAt >= RECONCILE_EVERY_MS;
    if (reconcile) reconciledAt = Date.now();
    await sync({ reconcile }).catch((error) => console.warn('Settlement sync:', error));
    setTimeout(loop, 5_000);
  };
  void loop();
}

serve({ fetch: app.fetch, port: env.port }, (i) =>
  console.log(`KALEA API -> http://localhost:${i.port}`),
);
