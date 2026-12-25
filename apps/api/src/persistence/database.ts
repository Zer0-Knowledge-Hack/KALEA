import pg from 'pg';

export interface Sql {
  query(text: string, params?: unknown[]): Promise<{ rows: any[] }>;
}

/** The part of a PostgreSQL client the adapter needs. */
export interface Database extends Sql {
  transaction<T>(work: (sql: Sql) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export function createPgDatabase(config: pg.PoolConfig): Database {
  const pool = new pg.Pool(config);
  // An idle connection dropping must not crash the process; the next query reconnects.
  pool.on('error', (error) => console.error('PostgreSQL connection error:', error.message));
  return {
    query: (text, params) => pool.query(text, params),
    async transaction(work) {
      const client = await pool.connect();
      let broken = false;
      try {
        await client.query('BEGIN');
        const result = await work(client);
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK').catch(() => (broken = true));
        throw error;
      } finally {
        client.release(broken);
      }
    },
    close: () => pool.end(),
  };
}
