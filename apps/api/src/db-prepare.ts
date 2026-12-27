// Migrates the database and stores the configured keys, for runtimes that do not do it at startup.
import { seedPersistence } from './app.js';
import { env } from './env.js';
import { createPgDatabase } from './persistence/database.js';
import { createPostgresPersistence } from './persistence/postgres.js';

if (!env.databaseUrl) throw new Error('DATABASE_URL is required');
const database = createPgDatabase({ connectionString: env.databaseUrl });
try {
  await seedPersistence(await createPostgresPersistence(database), env);
  console.log('Database is up to date.');
} finally {
  await database.close();
}
