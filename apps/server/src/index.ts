// Entry point of the server: it loads the config, starts the server and handles
// shutdown. Everything it imports can be loaded without starting anything.
import { readConfigOrExit } from './cli.js';
import { startServer } from './server.js';

const config = readConfigOrExit();
const server = await startServer(config);

console.log(`Server listening on port ${server.port}, all IPv4 interfaces (WebSocket at /ws)`);
console.log(
  config.llm
    ? `LLM: ${config.llm.provider} / ${config.llm.model} (AI commentary: at most ${config.llmDailyBudget} calls a day; chat check: at most ${config.llmModerationDailyBudget})`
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
