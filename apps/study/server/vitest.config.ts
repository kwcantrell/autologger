import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    fileParallelism: false,
    testTimeout: 30_000,
    env: {
      // Never the shared autologger_test: Study's tables are a different set.
      STUDY_DATABASE_URL:
        process.env.TEST_DATABASE_URL ??
        'postgres://autologger:autologger@localhost:54329/autologger_test_study',
      DEV_LOGIN: '0',
      SUPERADMIN_EMAILS: '',
      S3_BUCKET: '',
      GITHUB_APP_ID: '',
      STUDY_EXPORT_DIR: join(tmpdir(), 'study-test-exports'),
    },
  },
});
