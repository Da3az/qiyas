import path from 'node:path';
import process from 'node:process';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { closeDb, db } from './client.ts';
import { PACKAGE_ROOT } from '../paths.ts';

/**
 * Apply migrations, deliberately and never on boot.
 *
 * A service that migrates when it starts will migrate from every replica at
 * once during a rolling deploy, and will apply a schema change at the moment
 * nobody is watching. `drizzle-kit generate` writes the SQL, the diff gets
 * read, and this command applies it.
 */
if (import.meta.main) {
  const folder = path.join(PACKAGE_ROOT, 'drizzle');
  console.log(`applying migrations from ${folder}`);
  await migrate(db(), { migrationsFolder: folder });
  await closeDb();
  console.log('done');
  process.exit(0);
}
