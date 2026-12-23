// WebSocket load test against a running server (e.g. the live deploy). From the repo root:
//   npx tsx apps/server/src/scripts/load-ws.ts wss://<api-host>/ws?matchId=demo [clients] [--duration <s>]
// Defaults: 50 clients, 30 s. Prints, for each ball, the server's time (createdAt to sentAt)
// and the slowest client's network time (sentAt to arrival, this machine's clock offset
// removed), the estimated offset, and any client that missed a ball. Exit code 1 if anything
// failed.
// Needs no environment variables and never touches the database directly.
import { formatReport, parseLoadArgs, runLoadTest } from '../load/load.js';

try {
  const options = parseLoadArgs(process.argv.slice(2));
  const report = await runLoadTest(options, (line) => console.log(line));
  for (const line of formatReport(report)) {
    console.log(line);
  }
  process.exitCode = report.passed ? 0 : 1;
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
