import pg from 'pg';

export interface DatabaseHandle {
  readonly pool: pg.Pool;
  /** Rejects unless the database answers a query. */
  ping(): Promise<void>;
}

/** A connection pool for the API. It connects lazily, so creating it never fails. */
export function createDatabase(url: string, onIdleError: (error: Error) => void): DatabaseHandle {
  const pool = new pg.Pool({ connectionString: url, connectionTimeoutMillis: 5000 });
  // Without a listener, an idle connection dropped by the server would crash the process.
  pool.on('error', onIdleError);
  return {
    pool,
    async ping() {
      await pool.query('SELECT 1');
    },
  };
}
