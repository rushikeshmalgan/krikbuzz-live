// Entry point of the server: it loads the config, starts the server and handles
// shutdown. Everything it imports can be loaded without starting anything.
import { batchSizeFor, coversEveryBall } from './ai/commentary.js';
import { commentaryShareOf } from './ai/limiter.js';
import { readConfigOrExit } from './cli.js';
import { findWebDir } from './http/web-app.js';
import { startServer } from './server.js';

const config = readConfigOrExit();
// The web app's static export, when `npm run build` made one: then this one link serves the app too.
const webDir = findWebDir();
const server = await startServer(config, { webDir });

console.log(`Server listening on port ${server.port}, all IPv4 interfaces (WebSocket at /ws)`);
console.log(
  webDir === null
    ? 'Web app: not built, so this server serves the API only'
    : `Web app: served at / from ${webDir}`,
);
const commentaryPerMinute = commentaryShareOf(config.llmMaxPerMinute);
const ballsPerCall = batchSizeFor(commentaryPerMinute, config.simulator.intervalMs);
const commentaryBalls = coversEveryBall(commentaryPerMinute, config.simulator.intervalMs)
  ? 'every ball'
  : 'big moments first';
console.log(
  config.llm
    ? `LLM: ${config.llm.provider} / ${config.llm.model} (at most ${config.llmMaxPerMinute} calls a minute and ${config.llmDailyBudget} a day for commentary, Ask and the chat check; AI commentary up to ${commentaryPerMinute} calls a minute of ${ballsPerCall} balls each, ${commentaryBalls})`
    : 'LLM: not configured, using template fallbacks',
);

let shuttingDown = false;

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  console.log(`${signal} received, closing server`);
  try {
    await server.close();
    process.exit(0);
  } catch (error) {
    console.error('Error during shutdown', error);
    process.exit(1);
  }
}

// SIGINT = Ctrl+C locally; SIGTERM = what hosts like Render send before stopping the app.
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
