// Cloudflare Workers entry. `index.ts` is the Node one. Deployment: docs/deployment.md
import { AsyncLocalStorage } from 'node:async_hooks';
import { createApp } from './app.js';
import {
  DEFAULT_CONFIRMATION_TIMEOUT_SECONDS,
  DEFAULT_LOCK_TIMEOUT_SECONDS,
  DEFAULT_PAYMENT_TIMEOUT_SECONDS,
  positiveIntEnv,
} from './env.js';
import { createPgDatabase, type Database } from './persistence/database.js';
import { postgresPersistence } from './persistence/postgres.js';
import { liveRates } from './rates/live.js';
import {
  createPgTimeoutClaimStore,
  runOrderTimeouts,
  type RunWithLock,
  type TimeoutConfig,
} from './timeouts.js';

interface Bindings {
  HYPERDRIVE: { connectionString: string };
  /** Per client limit over every route, shared by the instances of a Cloudflare location. */
  LIMITER: { limit(options: { key: string }): Promise<{ success: boolean }> };
  WEB_ORIGIN?: string;
  LOCK_TIMEOUT_SECONDS?: string;
  PAYMENT_TIMEOUT_SECONDS?: string;
  CONFIRMATION_TIMEOUT_SECONDS?: string;
}

interface ScheduledEvent {
  cron: string;
  scheduledTime: number;
}

interface Context {
  waitUntil(promise: Promise<unknown>): void;
}

function timeoutConfigOf(env: Bindings): TimeoutConfig {
  return {
    lockTimeoutSeconds: positiveIntEnv(
      'LOCK_TIMEOUT_SECONDS',
      env.LOCK_TIMEOUT_SECONDS,
      DEFAULT_LOCK_TIMEOUT_SECONDS,
    ),
    paymentTimeoutSeconds: positiveIntEnv(
      'PAYMENT_TIMEOUT_SECONDS',
      env.PAYMENT_TIMEOUT_SECONDS,
      DEFAULT_PAYMENT_TIMEOUT_SECONDS,
    ),
    confirmationTimeoutSeconds: positiveIntEnv(
      'CONFIRMATION_TIMEOUT_SECONDS',
      env.CONFIRMATION_TIMEOUT_SECONDS,
      DEFAULT_CONFIRMATION_TIMEOUT_SECONDS,
    ),
  };
}

function pgAdvisoryLock(db: Database): RunWithLock {
  return async (key, work) => {
    // Only acquire the transaction-scoped advisory lock once at the job level to avoid
    // nesting multiple checked-out connections per scheduled run.
    if (key !== 'kalea:order-timeouts:job') {
      return { acquired: true as const, value: await work() };
    }
    return db.transaction(async (sql) => {
      const { rows } = await sql.query(
        'SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS locked',
        [key],
      );
      if (!rows[0]?.locked) return { acquired: false as const };
      return { acquired: true as const, value: await work() };
    });
  };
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
      await connections.run(database, () =>
        runOrderTimeouts({
          persistence,
          config: timeoutConfigOf(env),
          now: () => event.scheduledTime,
          withLock: pgAdvisoryLock(database),
          claims: createPgTimeoutClaimStore(database, () => event.scheduledTime),
        }),
      );
    } finally {
      ctx.waitUntil(database.close());
    }
  },
};
