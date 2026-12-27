// Cloudflare Workers entry. `index.ts` is the Node one. Deployment: docs/deployment.md
import { AsyncLocalStorage } from 'node:async_hooks';
import { createApp } from './app.js';
import { createPgDatabase, type Database } from './persistence/database.js';
import { postgresPersistence } from './persistence/postgres.js';
import { liveRates } from './rates/live.js';
import { liveSettlementSync } from './settlement-live.js';
import { RECONCILE_EVERY_MS } from './settlement-sync.js';

interface Bindings {
  HYPERDRIVE: { connectionString: string };
  /** Per client limit over every route, shared by the instances of a Cloudflare location. */
  LIMITER: { limit(options: { key: string }): Promise<{ success: boolean }> };
  WEB_ORIGIN?: string;
}

interface Context {
  waitUntil(promise: Promise<unknown>): void;
}

// A Worker cannot reuse a connection across requests, while the app (and its rate limit
// counters) must outlive them: each request brings its own pool to the one persistence.
const connections = new AsyncLocalStorage<Database>();
const current = () => connections.getStore()!;

const persistence = postgresPersistence({
  query: (text, params) => current().query(text, params),
  transaction: (work) => current().transaction(work),
  close: async () => {},
});
const connect = (env: Bindings) =>
  createPgDatabase({
    connectionString: env.HYPERDRIVE.connectionString,
    max: 5,
    // A pooler rejects or drops startup parameters; the database role sets these limits instead.
    statement_timeout: undefined,
    lock_timeout: undefined,
    idle_in_transaction_session_timeout: undefined,
  });
const rates = liveRates();
const app = createApp({ ...(rates ? { rates } : {}), persistence });

const sync = liveSettlementSync(persistence);
const MINUTE_MS = 60_000;

export default {
  /** Cron Trigger, every minute. Passes can overlap: nothing settles twice. */
  async scheduled({ scheduledTime }: { scheduledTime: number }, env: Bindings): Promise<void> {
    if (!sync) return;
    const database = connect(env);
    try {
      await connections.run(database, () =>
        sync({
          reconcile: Math.floor(scheduledTime / MINUTE_MS) % (RECONCILE_EVERY_MS / MINUTE_MS) === 0,
          // The free plan allows 50 network requests per run, and an order takes up to two.
          limit: 15,
          signal: AbortSignal.timeout(50_000),
        }),
      );
    } finally {
      await database.close();
    }
  },

  async fetch(request: Request, env: Bindings, ctx: Context): Promise<Response> {
    // Before any database work: a flood of requests, valid or not, must not spend the free quotas.
    const client = request.headers.get('CF-Connecting-IP') ?? 'unknown';
    if (!(await env.LIMITER.limit({ key: client })).success)
      return Response.json(
        { error: { code: 'rate_limited', message: 'Too many requests, try again later' } },
        {
          status: 429,
          // The app's CORS middleware never runs for this response.
          headers: {
            'Retry-After': '60',
            ...(env.WEB_ORIGIN ? { 'Access-Control-Allow-Origin': env.WEB_ORIGIN } : {}),
          },
        },
      );

    const database = connect(env);
    try {
      return await connections.run(database, async () => app.fetch(request));
    } finally {
      ctx.waitUntil(database.close());
    }
  },
};
