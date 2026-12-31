import type { Database } from './database.js';

/** Applied in order, once each. Never edit a released entry: append a new one. */
const MIGRATIONS: readonly (readonly string[])[] = [
  [
    `CREATE TABLE integrators (
      id text PRIMARY KEY,
      name text NOT NULL,
      fee_bps integer NOT NULL,
      prefunded_balance_usdc numeric(20,7) NOT NULL
    )`,
    `CREATE TABLE integrator_keys (
      key_hash text PRIMARY KEY,
      integrator_id text NOT NULL REFERENCES integrators (id)
    )`,
    `CREATE TABLE merchants (position serial, id text PRIMARY KEY, data jsonb NOT NULL)`,
    `CREATE TABLE merchant_accounts (
      account text PRIMARY KEY,
      merchant_id text NOT NULL
    )`,
    `CREATE TABLE orders (
      position serial,
      id text PRIMARY KEY,
      integrator_id text NOT NULL,
      merchant_id text NOT NULL,
      status text NOT NULL,
      escrow_usdc numeric(20,7) NOT NULL,
      fee_usdc numeric(20,7) NOT NULL,
      data jsonb NOT NULL
    )`,
    `CREATE INDEX orders_by_integrator ON orders (integrator_id)`,
    `CREATE INDEX orders_by_merchant ON orders (merchant_id)`,
    `CREATE TABLE quotes (id text PRIMARY KEY, data jsonb NOT NULL)`,
    `CREATE TABLE idempotency_keys (
      integrator_id text NOT NULL,
      key text NOT NULL,
      fingerprint text NOT NULL,
      order_id text NOT NULL,
      PRIMARY KEY (integrator_id, key)
    )`,
    `CREATE TABLE fee_ledger (
      position serial,
      order_id text PRIMARY KEY,
      integrator_id text NOT NULL,
      amount_usdc numeric(20,7) NOT NULL,
      at text NOT NULL
    )`,
    `CREATE TABLE rewards (
      position serial,
      order_id text PRIMARY KEY,
      merchant_id text NOT NULL,
      amount_usdc numeric(20,7) NOT NULL,
      released_at text NOT NULL,
      unlock_at text NOT NULL
    )`,
    `CREATE TABLE insurance_contributions (
      order_id text PRIMARY KEY,
      amount_usdc numeric(20,7) NOT NULL
    )`,
    `CREATE TABLE applied_events (
      chain text NOT NULL,
      tx_hash text NOT NULL,
      event_index integer NOT NULL,
      PRIMARY KEY (chain, tx_hash, event_index)
    )`,
    `CREATE TABLE watcher_cursors (chain text PRIMARY KEY, cursor text NOT NULL)`,
  ],
  [
    // A quote creates at most one order.
    `ALTER TABLE orders ADD COLUMN quote_id text`,
    `UPDATE orders SET quote_id = data->>'quoteId'`,
    `CREATE UNIQUE INDEX orders_by_quote ON orders (quote_id)`,
    `CREATE INDEX quotes_by_expiry ON quotes (((data->>'expiresAt') COLLATE "C"))`,
  ],
  [
    // 'env' rows are replaced by every reseed; 'operator' rows are kept.
    `ALTER TABLE integrator_keys ADD COLUMN source text NOT NULL DEFAULT 'env'`,
    `ALTER TABLE merchant_accounts ADD COLUMN source text NOT NULL DEFAULT 'env'`,
    `CREATE TABLE balance_credits (
      position serial,
      integrator_id text NOT NULL REFERENCES integrators (id),
      amount_usdc numeric(20,7) NOT NULL,
      at text NOT NULL
    )`,
  ],
  [
    // The order's reference in its escrow: `externalRefOf` in escrow-terms.ts.
    `ALTER TABLE orders ADD COLUMN external_ref text`,
    `UPDATE orders SET external_ref = encode(sha256(convert_to(id, 'UTF8')), 'hex')`,
    `ALTER TABLE orders ALTER COLUMN external_ref SET NOT NULL`,
    `CREATE UNIQUE INDEX orders_by_external_ref ON orders (external_ref)`,
  ],
  [
    // Orders stored before these fields existed get the defaults; a field already stored wins.
    `UPDATE orders SET data = jsonb_build_object(
      'paymentTimeoutSecs', 300, 'confirmationTimeoutSecs', 900, 'paymentDeadline', NULL
    ) || data`,
  ],
  [
    // Durable claims for periodic order timeout actions across Worker restarts and instances.
    `CREATE TABLE order_timeout_claims (
      claim_key text PRIMARY KEY,
      claimed_at text NOT NULL
    )`,
  ],
  [
    // The order history. Orders stored before it keep no earlier entries.
    `CREATE TABLE order_history (position bigserial PRIMARY KEY, order_id text NOT NULL, data jsonb NOT NULL)`,
    `CREATE INDEX order_history_by_order ON order_history (order_id, position)`,
    `CREATE FUNCTION order_history_is_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
     BEGIN RAISE EXCEPTION 'order_history is append-only'; END $$`,
    `CREATE TRIGGER order_history_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON order_history
     FOR EACH STATEMENT EXECUTE FUNCTION order_history_is_append_only()`,
  ],
  [
    // The actions built for the owners of the orders to sign.
    `CREATE TABLE order_transactions (
      position serial,
      id text PRIMARY KEY,
      order_id text NOT NULL REFERENCES orders (id),
      data jsonb NOT NULL
    )`,
    `CREATE INDEX order_transactions_by_order ON order_transactions (order_id)`,
  ],
  [
    // The files are apart from their records, so that a file can be deleted later and its hash stays.
    `CREATE TABLE order_evidence (
      position bigserial,
      id text PRIMARY KEY,
      order_id text NOT NULL REFERENCES orders (id),
      data jsonb NOT NULL
    )`,
    `CREATE INDEX order_evidence_by_order ON order_evidence (order_id, position)`,
    `CREATE FUNCTION order_evidence_is_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
     BEGIN RAISE EXCEPTION 'order_evidence is append-only'; END $$`,
    `CREATE TRIGGER order_evidence_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON order_evidence
     FOR EACH STATEMENT EXECUTE FUNCTION order_evidence_is_append_only()`,
    `CREATE TABLE order_evidence_files (
      evidence_id text PRIMARY KEY REFERENCES order_evidence (id),
      content bytea NOT NULL
    )`,
    `CREATE TRIGGER order_evidence_files_no_update BEFORE UPDATE ON order_evidence_files
     FOR EACH STATEMENT EXECUTE FUNCTION order_evidence_is_append_only()`,
  ],
  [
    `CREATE TABLE webhook_endpoints (
      integrator_id text PRIMARY KEY REFERENCES integrators (id),
      url text NOT NULL,
      secret text NOT NULL
    )`,
    // Times are ISO 8601 in UTC, so byte order is time order. Without a next attempt, the delivery was given up.
    `CREATE TABLE webhook_deliveries (
      position bigserial,
      id text PRIMARY KEY,
      integrator_id text NOT NULL REFERENCES integrators (id),
      order_id text NOT NULL REFERENCES orders (id),
      type text NOT NULL,
      body text NOT NULL,
      attempts integer NOT NULL,
      next_attempt_at text COLLATE "C"
    )`,
    `CREATE INDEX webhook_deliveries_due ON webhook_deliveries (next_attempt_at)
     WHERE next_attempt_at IS NOT NULL`,
  ],
];

/** Every writer takes this transaction-scoped lock, so units of work never interleave across instances. */
export const WRITE_LOCK = 'SELECT pg_advisory_xact_lock(4110)';

/** `target` stops at that version, so tests can upgrade a database from it. */
export async function migrate(database: Database, target = MIGRATIONS.length): Promise<void> {
  await database.transaction(async (sql) => {
    await sql.query(WRITE_LOCK);
    await sql.query('CREATE TABLE IF NOT EXISTS schema_migrations (version integer PRIMARY KEY)');
    const { rows } = await sql.query('SELECT version FROM schema_migrations');
    const applied = new Set(rows.map((r) => r.version));
    for (const [index, statements] of MIGRATIONS.slice(0, target).entries()) {
      if (applied.has(index + 1)) continue;
      for (const statement of statements) await sql.query(statement);
      await sql.query('INSERT INTO schema_migrations (version) VALUES ($1)', [index + 1]);
    }
  });
}
