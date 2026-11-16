import process from 'node:process';
import { defineConfig } from 'drizzle-kit';

/**
 * Generated SQL is reviewed before it is applied, and never pushed.
 *
 * `drizzle-kit generate` writes a migration, the diff gets read, and
 * `db:migrate` applies it. `push` against anything but a scratch database is
 * how a column gets dropped because a rename looked like one.
 */
export default defineConfig({
  schema: './src/db/schema.ts',
  out: './drizzle',
  dialect: 'postgresql',
  dbCredentials: { url: process.env['DATABASE_URL'] ?? '' },
  strict: true,
  verbose: true,
});
