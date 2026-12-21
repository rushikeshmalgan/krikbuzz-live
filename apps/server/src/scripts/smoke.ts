// Smoke check against a running server (e.g. the live Render deploy). From the repo root:
//   npx tsx apps/server/src/scripts/smoke.ts https://<api-host> [--origin <web-origin>] [--rate-limit <n>]
// Needs no environment variables and never touches the database directly.
import { parseSmokeArgs, runSmoke } from '../smoke/smoke.js';

try {
  const options = parseSmokeArgs(process.argv.slice(2));
  console.log(`Smoke check against ${options.baseUrl}`);
  const results = await runSmoke(options, (result) => {
    console.log(`${result.ok ? 'PASS' : 'FAIL'}  ${result.name}: ${result.detail}`);
  });
  const failed = results.filter((result) => !result.ok).length;
  console.log(failed === 0 ? 'All checks passed.' : `${failed} check(s) failed.`);
  process.exitCode = failed === 0 ? 0 : 1;
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
