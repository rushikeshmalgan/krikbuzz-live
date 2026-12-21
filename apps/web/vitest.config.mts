import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.{ts,tsx}'],
    // No web tests yet; component tests arrive with the UI tasks (T-016/T-017).
    passWithNoTests: true,
  },
});
