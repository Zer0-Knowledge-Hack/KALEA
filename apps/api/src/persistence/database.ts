import pg from 'pg';

export interface Sql {
  query(text: string, params?: unknown[]): Promise<{ rows: any[] }>;
}

/** The part of a PostgreSQL client the adapter needs. */
export interface Database extends Sql {
  transaction<T>(work: (sql: Sql) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

/** Every unit of work takes one global lock, so a stalled one must give up instead of blocking the rest. */
const TIMEOUTS: pg.PoolConfig = {
  connectionTimeoutMillis: 5_000,
  lock_timeout: 10_000,
  statement_timeout: 15_000,
  // Client side, for a connection that stops answering; longer than the server timeouts so those report first.
  query_timeout: 20_000,
  idle_in_transaction_session_timeout: 15_000,
};

const logConnectionError = (error: Error) =>
  console.error('PostgreSQL connection error:', error.message);

export function createPgDatabase(config: pg.PoolConfig): Database {
  const pool = new pg.Pool({ ...TIMEOUTS, ...config });
  // An idle connection dropping must not crash the process; the next query reconnects.
  // Errors raised while the pool closes are expected (Workers report the closed socket).
  let closing = false;
  pool.on('error', (error) => {
    if (!closing) logConnectionError(error);
  });
  return {
    query: (text, params) => pool.query(text, params),
    async transaction(work) {
      const client = await pool.connect();
      let broken = false;
      // The pool only listens to idle clients: without this, losing the connection mid-transaction crashes.
      client.on('error', logConnectionError);
      try {
        await client.query('BEGIN');
        const result = await work(client);
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK').catch(() => (broken = true));
        throw error;
      } finally {
        client.off('error', logConnectionError);
        client.release(broken);
      }
    },
    close: () => {
      closing = true;
      return pool.end();
    },
  };
}
