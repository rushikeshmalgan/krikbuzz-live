import { fileURLToPath } from 'node:url';
import { loadEnv } from 'vite';
import { defineConfig } from 'vitest/config';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

// Load only variables starting with TEST_ (e.g. TEST_DATABASE_URL) from the root .env.
// The real DATABASE_URL and other secrets are never loaded into the test process.
const testEnv = loadEnv('test', repoRoot, 'TEST_');

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    env: testEnv,
    // Database tests share one test database, so test files run one at a time.
    fileParallelism: false,
  },
});
