// Cloudflare Workers entry. `index.ts` is the Node one. Deployment: docs/deployment.md
import { AsyncLocalStorage } from 'node:async_hooks';
import { createApp } from './app.js';
import { env as config } from './env.js';
import { createPgDatabase, type Database } from './persistence/database.js';
import { postgresPersistence } from './persistence/postgres.js';
import { liveRates } from './rates/live.js';
import { runOrderTimeouts } from './timeouts.js';

interface Bindings {
  HYPERDRIVE: { connectionString: string };
  /** Per client limit over every route, shared by the instances of a Cloudflare location. */
  LIMITER: { limit(options: { key: string }): Promise<{ success: boolean }> };
  WEB_ORIGIN?: string;
}

interface ScheduledEvent {
  cron: string;
  scheduledTime: number;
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
const rates = liveRates();
const app = createApp({ ...(rates ? { rates } : {}), persistence });

export default {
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

    const database = createPgDatabase({
      connectionString: env.HYPERDRIVE.connectionString,
      max: 5,
      // A pooler rejects or drops startup parameters; the database role sets these limits instead.
      statement_timeout: undefined,
      lock_timeout: undefined,
      idle_in_transaction_session_timeout: undefined,
    });
    try {
      return await connections.run(database, async () => app.fetch(request));
    } finally {
      ctx.waitUntil(database.close());
    }
  },

  async scheduled(event: ScheduledEvent, env: Bindings, ctx: Context): Promise<void> {
    const database = createPgDatabase({
      connectionString: env.HYPERDRIVE.connectionString,
      max: 5,
      // A pooler rejects or drops startup parameters; the database role sets these limits instead.
      statement_timeout: undefined,
      lock_timeout: undefined,
      idle_in_transaction_session_timeout: undefined,
    });
    try {
      const { failed } = await connections.run(database, () =>
        runOrderTimeouts({
          persistence,
          lockTimeoutSecs: config.lockTimeoutSecs,
          now: () => event.scheduledTime,
        }),
      );
      // So that the run shows as failed in Cloudflare; the next one retries these orders.
      if (failed.length > 0) throw new Error(`Order timeouts failed: ${failed.join(', ')}`);
    } finally {
      ctx.waitUntil(database.close());
    }
  },
};
