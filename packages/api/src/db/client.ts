import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { apiEnv } from '../env.ts';
import * as schema from './schema.ts';

/**
 * The database pool.
 *
 * `max` is deliberately small. Two processes write — the API and the worker —
 * so each one's pool is a share of the server's connection budget, not the
 * whole of it. A pool sized by optimism is how a small Postgres runs out of
 * connections under the load it was supposed to handle.
 */
let pool: pg.Pool | null = null;
let database: ReturnType<typeof drizzle<typeof schema>> | null = null;

export function db(): ReturnType<typeof drizzle<typeof schema>> {
  if (database === null) {
    pool = new pg.Pool({
      connectionString: apiEnv().DATABASE_URL,
      max: 10,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 5_000,
    });
    database = drizzle(pool, { schema });
  }
  return database;
}

export async function closeDb(): Promise<void> {
  await pool?.end();
  pool = null;
  database = null;
}

export { schema };
