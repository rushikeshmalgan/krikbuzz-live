// A valid, fake environment for tests. DATABASE_URL points at a database that tests
// never connect to (the pool connects lazily, and these tests don't touch the database).
export const TEST_ENV = {
  DATABASE_URL: 'postgres://user:pass@localhost:5432/krikbuzz_unused',
  JWT_SECRET: 'test-secret-that-is-at-least-32-characters',
  ADMIN_EMAIL: 'admin@example.com',
  ADMIN_PASSWORD: 'admin-password',
  CORS_ORIGIN: 'http://localhost:3000',
  // Tests drive the simulator themselves; a background loop would add balls at random times.
  SIM_ENABLED: 'false',
};
