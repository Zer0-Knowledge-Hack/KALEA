// Cloudflare Workers entry. `index.ts` is the Node one. Deployment: docs/deployment.md
import { AsyncLocalStorage } from 'node:async_hooks';
import { stellarAccountOf } from '@kalea/chain-stellar';
import { parseAccountRef } from '@kalea/shared';
import { createApp } from './app.js';
import { env as config } from './env.js';
import { createPgDatabase, type Database } from './persistence/database.js';
import { postgresPersistence } from './persistence/postgres.js';
import { liveRates } from './rates/live.js';
import {
  liveChainRegistry,
  liveEscrowLookup,
  liveSettlementSync,
  liveTimeoutActions,
} from './settlement-live.js';
import { RECONCILE_EVERY_MS } from './settlement-sync.js';
import { checkSponsorBalance } from './sponsor-balance.js';
import { createPgTimeoutClaimStore, runOrderTimeouts } from './timeouts.js';
import { fetchSender } from './webhook-send.js';
import { deliverWebhooksDuring } from './webhooks.js';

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
const app = createApp({
  ...(rates ? { rates } : {}),
  persistence,
  chainRegistry: liveChainRegistry(persistence),
});

const sync = liveSettlementSync(persistence);
const lookup = liveEscrowLookup(persistence);
const actions = liveTimeoutActions(persistence);
const sponsorAccount =
  config.escrow && config.feeSponsorSecret
    ? parseAccountRef(stellarAccountOf(config.escrow.chain, config.feeSponsorSecret)).address
    : undefined;
const claims = createPgTimeoutClaimStore({
  query: (text, params) => current().query(text, params),
});
const MINUTE_MS = 60_000;
/** The other Cron Trigger in wrangler.jsonc. It also runs every minute, with its own limit of network requests. */
const WEBHOOKS_CRON = '*/1 * * * *';

export default {
  /**
   * Cron Triggers. `WEBHOOKS_CRON` delivers the webhooks. The other one, every minute, reads the escrow events and then applies the order timeouts, so that a
   * lock already on the network is not taken for a missing one. Passes can overlap: nothing settles twice.
   */
  async scheduled(
    { scheduledTime, cron }: { scheduledTime: number; cron?: string },
    env: Bindings,
  ): Promise<void> {
    const database = connect(env);
    try {
      await connections.run(database, async () => {
        if (cron === WEBHOOKS_CRON) {
          // The free plan allows 50 network requests per run, and a delivery takes up to three with its DNS lookups.
          await deliverWebhooksDuring({
            persistence,
            send: fetchSender(),
            limit: 5,
            max: 15,
            windowMs: MINUTE_MS,
          });
          return;
        }
        const reconcile =
          Math.floor(scheduledTime / MINUTE_MS) % (RECONCILE_EVERY_MS / MINUTE_MS) === 0;
        let eventsRead = false;
        let failure: { error: unknown } | undefined;
        if (sync) {
          const signal = AbortSignal.timeout(50_000);
          try {
            await sync({
              reconcile,
              // The free plan allows 50 network requests per run, an order takes up to two, and the
              // timeouts that are submitted need their share.
              limit: actions ? 8 : 15,
              signal,
            });
            // A pass that runs out of time resolves too.
            eventsRead = !signal.aborted;
          } catch (error) {
            // Thrown after the timeouts, which do not all depend on the network.
            console.warn('Escrow sync failed:', error);
            failure = { error };
          }
        }
        if (reconcile && config.escrow && sponsorAccount) {
          try {
            const status = await checkSponsorBalance({
              chain: config.escrow.chain,
              account: sponsorAccount,
              minXlm: config.feeSponsorMinXlm,
              signal: AbortSignal.timeout(5_000),
            });
            if (status.low) console.warn('Fee sponsor balance is low:', status);
          } catch (error) {
            console.warn('Fee sponsor balance check failed:', error);
          }
        }
        const { failed } = await runOrderTimeouts({
          persistence,
          lockTimeoutSecs: config.lockTimeoutSecs,
          ...(lookup ? { escrows: { lookup, eventsRead } } : {}),
          ...(actions ? { settlement: { actions, claims } } : {}),
          now: () => scheduledTime,
        });
        // So that the run shows as failed in Cloudflare; the next one retries.
        if (failure) throw failure.error;
        if (failed.length > 0) throw new Error(`Order timeouts failed: ${failed.join(', ')}`);
      });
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
