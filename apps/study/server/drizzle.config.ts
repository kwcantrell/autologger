// Study's migrations: generated from the kernel's, the knowledge module's and Study's own table
// definitions — the same sources AutoLogger generates from, without AutoLogger's tables (shows,
// sessions, events…). The documents module brings its own migrations (migrateDocuments).
import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  dialect: 'postgresql',
  schema: [
    '../../../packages/kernel/src/schema.ts',
    '../../../packages/knowledge/src/schema.ts',
    './src/schema.ts',
  ],
  out: './drizzle',
  dbCredentials: {
    url: process.env.STUDY_DATABASE_URL ?? 'postgres://autologger:autologger@localhost:54339/study',
  },
});
