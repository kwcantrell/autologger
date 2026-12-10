// Applying the module's own migrations (../drizzle). A variant runs this after its own migrations
// (the module's tables reference nothing outside the `documents` schema). Drizzle's migrator
// keeps its own journal table per module, so module and variant migrations never collide.

import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import type { Sql } from 'postgres';

export const DOCUMENTS_MIGRATIONS_FOLDER = fileURLToPath(new URL('../drizzle', import.meta.url));
export const DOCUMENTS_MIGRATIONS_TABLE = '__drizzle_migrations_documents';

/** Apply pending documents migrations on a postgres-js connection (the caller serializes runs). */
export async function migrateDocuments(conn: Sql): Promise<void> {
  await migrate(drizzle(conn), {
    migrationsFolder: DOCUMENTS_MIGRATIONS_FOLDER,
    migrationsTable: DOCUMENTS_MIGRATIONS_TABLE,
    migrationsSchema: 'drizzle',
  });
}
