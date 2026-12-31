import { ORDER_STATUSES, isTerminalStatus } from '@kalea/shared';
import { externalRefOf } from '../escrow-terms.js';
import type { Database, Sql } from './database.js';
import { evidenceEntry, transitionEntry, type HistoryEntry } from './history.js';
import { WRITE_LOCK, migrate } from './migrations.js';
import type { Persistence, Repositories } from './port.js';

const CLOSED = ORDER_STATUSES.filter(isTerminalStatus);

function repositoriesOf(sql: Sql): Repositories {
  const rows = async (text: string, params?: unknown[]) => (await sql.query(text, params)).rows;
  const data = async (text: string, params?: unknown[]) =>
    (await rows(text, params)).map((r) => r.data);
  const total = async (text: string, params?: unknown[]) =>
    Number((await rows(text, params))[0].total);
  const openSum = (column: 'fee_usdc' | 'escrow_usdc', owner: string, id: string) =>
    total(
      `SELECT COALESCE(SUM(${column}), 0) AS total FROM orders
       WHERE ${owner} = $1 AND NOT (status = ANY($2))`,
      [id, CLOSED],
    );

  const addEntry = async (entry: HistoryEntry) => {
    await rows('INSERT INTO order_history (order_id, data) VALUES ($1, $2)', [
      entry.orderId,
      JSON.stringify(entry),
    ]);
  };

  return {
    integrators: {
      get: async (id) => {
        const [r] = await rows('SELECT * FROM integrators WHERE id = $1', [id]);
        return (
          r && {
            id: r.id,
            name: r.name,
            feeBps: r.fee_bps,
            prefundedBalanceUsdc: Number(r.prefunded_balance_usdc),
          }
        );
      },
      setBalance: async (id, balanceUsdc) => {
        await rows('UPDATE integrators SET prefunded_balance_usdc = $2 WHERE id = $1', [
          id,
          balanceUsdc,
        ]);
      },
      keys: async () =>
        (await rows('SELECT * FROM integrator_keys')).map((r) => ({
          integratorId: r.integrator_id,
          keyHash: r.key_hash,
        })),
      create: async (i) => {
        await rows(
          'INSERT INTO integrators (id, name, fee_bps, prefunded_balance_usdc) VALUES ($1, $2, $3, $4)',
          [i.id, i.name, i.feeBps, i.prefundedBalanceUsdc],
        );
      },
      addKey: async (k) => {
        await rows(
          "INSERT INTO integrator_keys (key_hash, integrator_id, source) VALUES ($1, $2, 'operator')",
          [k.keyHash, k.integratorId],
        );
      },
    },
    merchants: {
      list: () => data('SELECT data FROM merchants ORDER BY position'),
      accounts: async () =>
        (await rows('SELECT * FROM merchant_accounts')).map((r) => ({
          merchantId: r.merchant_id,
          account: r.account,
        })),
      create: async (m) => {
        await rows('INSERT INTO merchants (id, data) VALUES ($1, $2)', [m.id, JSON.stringify(m)]);
      },
      setCapacity: async (id, capacityUsdc) => {
        await rows(
          `UPDATE merchants SET data = jsonb_set(data, '{capacityUsdc}', to_jsonb($2::numeric))
           WHERE id = $1`,
          [id, capacityUsdc],
        );
      },
      addAccount: async (a) => {
        // An operator link takes over the same account coming from the configuration.
        await rows(
          `INSERT INTO merchant_accounts (account, merchant_id, source) VALUES ($1, $2, 'operator')
           ON CONFLICT (account) DO UPDATE SET merchant_id = EXCLUDED.merchant_id, source = 'operator'`,
          [a.account, a.merchantId],
        );
      },
      operatorAccounts: async () =>
        (await rows("SELECT * FROM merchant_accounts WHERE source = 'operator'")).map((r) => ({
          merchantId: r.merchant_id,
          account: r.account,
        })),
    },
    orders: {
      get: async (id) => (await data('SELECT data FROM orders WHERE id = $1', [id]))[0],
      save: async (o, change) => {
        const [stored] = await rows('SELECT status FROM orders WHERE id = $1', [o.id]);
        const entry = transitionEntry(stored?.status, o, change);
        const upsert = `INSERT INTO orders (id, integrator_id, merchant_id, status, escrow_usdc, fee_usdc, data, quote_id, external_ref)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
           ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, data = EXCLUDED.data`;
        const params = [
          o.id,
          o.integratorId,
          o.merchantId,
          o.status,
          o.breakdown.escrowUsdc,
          o.breakdown.integratorFeeUsdc,
          JSON.stringify(o),
          o.quoteId ?? null,
          externalRefOf(o.id),
        ];
        if (!entry) {
          await rows(upsert, params);
          return;
        }
        // One statement, so the order and its entry are stored together even outside a unit of work.
        await rows(
          `WITH saved AS (${upsert} RETURNING id)
           INSERT INTO order_history (order_id, data) SELECT id, $10::jsonb FROM saved`,
          [...params, JSON.stringify(entry)],
        );
      },
      byQuote: async (quoteId) =>
        (await data('SELECT data FROM orders WHERE quote_id = $1', [quoteId]))[0],
      byExternalRef: async (ref) =>
        (await data('SELECT data FROM orders WHERE external_ref = $1', [ref]))[0],
      open: (chain) =>
        data(
          `SELECT data FROM orders WHERE data->>'chain' = $1 AND NOT (status = ANY($2)) ORDER BY position`,
          [chain, CLOSED],
        ),
      byIntegrator: (id) =>
        data('SELECT data FROM orders WHERE integrator_id = $1 ORDER BY position', [id]),
      byMerchant: (id) =>
        data('SELECT data FROM orders WHERE merchant_id = $1 ORDER BY position', [id]),
      reservedFeesUsdc: (id) => openSum('fee_usdc', 'integrator_id', id),
      committedUsdc: (id) => openSum('escrow_usdc', 'merchant_id', id),
    },
    history: {
      recordRejection: addEntry,
      // jsonb does not keep the order of the keys, which no reader depends on.
      // A null limit reads every entry, and a null party sees the evidence of both.
      ofOrder: (id, page) =>
        data(
          `SELECT data FROM order_history WHERE order_id = $1
           AND ($4::text IS NULL OR data->>'reason' <> 'evidence_added' OR data->>'actor' = $4)
           ORDER BY position LIMIT $2 OFFSET $3`,
          [id, page?.limit ?? null, page?.offset ?? 0, page?.evidenceOf ?? null],
        ),
    },
    evidence: {
      // One statement, so that no part is stored without the others outside a unit of work.
      add: async (evidence, file) => {
        await rows(
          `WITH record AS (
             INSERT INTO order_evidence (id, order_id, data) VALUES ($1, $2, $3) RETURNING id
           ), entry AS (
             INSERT INTO order_history (order_id, data) VALUES ($2, $4)
           )
           INSERT INTO order_evidence_files (evidence_id, content) SELECT id, $5 FROM record`,
          [
            evidence.id,
            evidence.orderId,
            JSON.stringify(evidence),
            JSON.stringify(evidenceEntry(evidence)),
            file,
          ],
        );
      },
      byOrder: (orderId) =>
        data('SELECT data FROM order_evidence WHERE order_id = $1 ORDER BY position', [orderId]),
      file: async (id) => {
        const [r] = await rows('SELECT content FROM order_evidence_files WHERE evidence_id = $1', [
          id,
        ]);
        // Some drivers return a Buffer.
        return r && new Uint8Array(r.content);
      },
    },
    quotes: {
      get: async (id) => (await data('SELECT data FROM quotes WHERE id = $1', [id]))[0],
      save: async (quote) => {
        await rows(
          `INSERT INTO quotes (id, data) VALUES ($1, $2)
           ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data`,
          [quote.id, JSON.stringify(quote)],
        );
      },
      delete: async (id) => {
        await rows('DELETE FROM quotes WHERE id = $1', [id]);
      },
      deleteExpired: async (cutoff) => {
        // Expiry times share one ISO 8601 format, so byte order is time order.
        await rows(`DELETE FROM quotes WHERE (data->>'expiresAt') COLLATE "C" <= $1`, [cutoff]);
      },
    },
    transactions: {
      get: async (id) => (await data('SELECT data FROM order_transactions WHERE id = $1', [id]))[0],
      save: async (t) => {
        await rows(
          `INSERT INTO order_transactions (id, order_id, data) VALUES ($1, $2, $3)
           ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data`,
          [t.id, t.orderId, JSON.stringify(t)],
        );
      },
      byOrder: (orderId) =>
        data('SELECT data FROM order_transactions WHERE order_id = $1 ORDER BY position', [
          orderId,
        ]),
      deleteUnsent: async (orderId, cutoff) => {
        // Both times are ISO 8601 in UTC, so they compare as text.
        await rows(
          `DELETE FROM order_transactions WHERE order_id = $1
           AND data->>'submittedAt' IS NULL AND (data->>'expiresAt') COLLATE "C" <= $2`,
          [orderId, cutoff],
        );
      },
    },
    idempotencyKeys: {
      get: async (integratorId, key) => {
        const [r] = await rows(
          'SELECT * FROM idempotency_keys WHERE integrator_id = $1 AND key = $2',
          [integratorId, key],
        );
        return r && { integratorId, key, fingerprint: r.fingerprint, orderId: r.order_id };
      },
      insert: async (r) => {
        await rows(
          `INSERT INTO idempotency_keys (integrator_id, key, fingerprint, order_id)
           VALUES ($1, $2, $3, $4)`,
          [r.integratorId, r.key, r.fingerprint, r.orderId],
        );
      },
    },
    ledger: {
      addCredit: async (e) => {
        await rows(
          'INSERT INTO balance_credits (integrator_id, amount_usdc, at) VALUES ($1, $2, $3)',
          [e.integratorId, e.amountUsdc, e.at],
        );
      },
      credits: async (id) =>
        (
          await rows('SELECT * FROM balance_credits WHERE integrator_id = $1 ORDER BY position', [
            id,
          ])
        ).map((r) => ({
          integratorId: r.integrator_id,
          amountUsdc: Number(r.amount_usdc),
          at: r.at,
        })),
      addFee: async (e) => {
        await rows(
          'INSERT INTO fee_ledger (order_id, integrator_id, amount_usdc, at) VALUES ($1, $2, $3, $4)',
          [e.orderId, e.integratorId, e.amountUsdc, e.at],
        );
      },
      fees: async (id) =>
        (
          await rows('SELECT * FROM fee_ledger WHERE integrator_id = $1 ORDER BY position', [id])
        ).map((r) => ({
          integratorId: r.integrator_id,
          orderId: r.order_id,
          amountUsdc: Number(r.amount_usdc),
          at: r.at,
        })),
      addReward: async (e) => {
        await rows(
          `INSERT INTO rewards (order_id, merchant_id, amount_usdc, released_at, unlock_at)
           VALUES ($1, $2, $3, $4, $5)`,
          [e.orderId, e.merchantId, e.amountUsdc, e.releasedAt, e.unlockAt],
        );
      },
      rewards: async (id) =>
        (await rows('SELECT * FROM rewards WHERE merchant_id = $1 ORDER BY position', [id])).map(
          (r) => ({
            merchantId: r.merchant_id,
            orderId: r.order_id,
            amountUsdc: Number(r.amount_usdc),
            releasedAt: r.released_at,
            unlockAt: r.unlock_at,
          }),
        ),
      addInsurance: async (orderId, amountUsdc) => {
        await rows('INSERT INTO insurance_contributions (order_id, amount_usdc) VALUES ($1, $2)', [
          orderId,
          amountUsdc,
        ]);
      },
      insuranceUsdc: () =>
        total('SELECT COALESCE(SUM(amount_usdc), 0) AS total FROM insurance_contributions'),
    },
    webhooks: {
      endpoint: async (id) => {
        const [r] = await rows('SELECT * FROM webhook_endpoints WHERE integrator_id = $1', [id]);
        return r && { url: r.url, secret: r.secret };
      },
      setEndpoint: async (id, { url, secret }) => {
        await rows(
          `INSERT INTO webhook_endpoints (integrator_id, url, secret) VALUES ($1, $2, $3)
           ON CONFLICT (integrator_id) DO UPDATE SET url = EXCLUDED.url, secret = EXCLUDED.secret`,
          [id, url, secret],
        );
      },
      add: async (d) => {
        await rows(
          `INSERT INTO webhook_deliveries (id, integrator_id, order_id, type, body, attempts, next_attempt_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [d.id, d.integratorId, d.orderId, d.type, d.body, d.attempts, d.nextAttemptAt],
        );
      },
      // The outer condition is checked again on a row that another caller has just taken.
      takeDue: async (now, retryAt, limit) =>
        (
          await rows(
            `UPDATE webhook_deliveries
             SET attempts = attempts + 1, next_attempt_at = ($2::text[])[attempts + 1]
             WHERE next_attempt_at <= $1 AND id IN (
               SELECT id FROM (
                 SELECT id, type, next_attempt_at, row_number() OVER (
                   PARTITION BY integrator_id, type ORDER BY next_attempt_at, position
                 ) AS turn
                 FROM webhook_deliveries WHERE next_attempt_at <= $1
               ) AS due ORDER BY type = 'order.payment_reminder' DESC, turn, next_attempt_at LIMIT $3
             ) RETURNING *`,
            [now, retryAt, limit],
          )
        ).map((r) => ({
          id: r.id,
          integratorId: r.integrator_id,
          orderId: r.order_id,
          type: r.type,
          body: r.body,
          attempts: r.attempts,
          nextAttemptAt: r.next_attempt_at,
        })),
      nextAttemptAt: async () =>
        (await rows('SELECT min(next_attempt_at) AS next FROM webhook_deliveries'))[0]?.next ??
        undefined,
      remove: async (id) => {
        await rows('DELETE FROM webhook_deliveries WHERE id = $1', [id]);
      },
    },
    chainEvents: {
      markApplied: async (k) =>
        (
          await rows(
            `INSERT INTO applied_events (chain, tx_hash, event_index) VALUES ($1, $2, $3)
             ON CONFLICT DO NOTHING RETURNING chain`,
            [k.chain, k.txHash, k.eventIndex],
          )
        ).length === 1,
      isApplied: async (k) =>
        (
          await rows(
            'SELECT 1 FROM applied_events WHERE chain = $1 AND tx_hash = $2 AND event_index = $3',
            [k.chain, k.txHash, k.eventIndex],
          )
        ).length === 1,
      cursor: async (chain) =>
        (await rows('SELECT cursor FROM watcher_cursors WHERE chain = $1', [chain]))[0]?.cursor,
      setCursor: async (chain, cursor) => {
        await rows(
          `INSERT INTO watcher_cursors (chain, cursor) VALUES ($1, $2)
           ON CONFLICT (chain) DO UPDATE SET cursor = EXCLUDED.cursor`,
          [chain, cursor],
        );
      },
    },
  };
}

/** Durable adapter. Applies pending migrations before it is returned. */
export async function createPostgresPersistence(database: Database): Promise<Persistence> {
  await migrate(database);
  return postgresPersistence(database);
}

/** The adapter over an already migrated database, for runtimes that migrate at deploy time. */
export function postgresPersistence(database: Database): Persistence {
  const transaction = <T>(work: (sql: Sql) => Promise<T>) =>
    database.transaction(async (sql) => {
      await sql.query(WRITE_LOCK);
      return work(sql);
    });

  return {
    ...repositoriesOf(database),
    transaction: (work) => transaction((sql) => work(repositoriesOf(sql))),
    // No write lock: repeatable read gives every read the same moment without queueing behind writers.
    snapshot: (work) =>
      database.transaction(async (sql) => {
        await sql.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
        return work(repositoriesOf(sql));
      }),
    seed: (seed) =>
      transaction(async (sql) => {
        for (const i of seed.integrators)
          await sql.query(
            `INSERT INTO integrators (id, name, fee_bps, prefunded_balance_usdc)
             VALUES ($1, $2, $3, $4) ON CONFLICT (id) DO NOTHING`,
            [i.id, i.name, i.feeBps, i.prefundedBalanceUsdc],
          );
        for (const m of seed.merchants)
          await sql.query(
            'INSERT INTO merchants (id, data) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING',
            [m.id, JSON.stringify(m)],
          );
        await sql.query("DELETE FROM integrator_keys WHERE source = 'env'");
        for (const k of seed.integratorKeys)
          await sql.query(
            `INSERT INTO integrator_keys (key_hash, integrator_id)
             SELECT $1, id FROM integrators WHERE id = $2
             AND NOT EXISTS (SELECT 1 FROM integrator_keys WHERE key_hash = $1)`,
            [k.keyHash, k.integratorId],
          );
        await sql.query("DELETE FROM merchant_accounts WHERE source = 'env'");
        for (const a of seed.merchantAccounts)
          await sql.query(
            'INSERT INTO merchant_accounts (account, merchant_id) VALUES ($1, $2) ON CONFLICT (account) DO NOTHING',
            [a.account, a.merchantId],
          );
      }),
    close: () => database.close(),
  };
}
