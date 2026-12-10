import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    fileParallelism: false,
    testTimeout: 30_000,
    env: {
      // Never AutoLogger's test database: Study's migrations are a different set. CI's
      // TEST_DATABASE_URL names AutoLogger's; Study uses a sibling database "<name>_study"
      // (created by the tests when missing).
      STUDY_DATABASE_URL: process.env.TEST_DATABASE_URL
        ? `${process.env.TEST_DATABASE_URL.replace(/\/?$/, '')}_study`
        : 'postgres://autologger:autologger@localhost:54329/autologger_test_study',
      DEV_LOGIN: '0',
      // Test accounts are active at once (the default makes them wait for a superadmin).
      STUDY_REQUIRE_APPROVAL: '0',
      SUPERADMIN_EMAILS: '',
      S3_BUCKET: '',
      GITHUB_APP_ID: '',
      STUDY_EXPORT_OWNERS: 'octo',
      STUDY_EXPORT_DIR: join(tmpdir(), 'study-test-exports'),
    },
  },
});
