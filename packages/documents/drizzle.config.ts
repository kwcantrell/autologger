// The documents module's own migrations (./drizzle). The module's tables have no foreign keys
// outside the `documents` schema, so a variant applies these after its own (see migrate.ts).
// Generate with `npx drizzle-kit generate` in packages/documents; never edit the output.

import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/schema.ts',
  out: './drizzle',
  schemaFilter: ['documents'],
});
