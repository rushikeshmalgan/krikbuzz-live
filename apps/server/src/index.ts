// Entry point: the only file with side effects. It loads the config, starts the
// server and handles shutdown. Everything else is importable without starting anything.
import { ConfigError, loadConfig, type Config } from './config.js';
import { startServer } from './server.js';

function readConfigOrExit(): Config {
  try {
    return loadConfig(process.env);
  } catch (error) {
    if (error instanceof ConfigError) {
      // Fail fast at startup with a readable list of what's wrong.
      console.error(error.message);
      process.exit(1);
    }
    throw error;
  }
}

const config = readConfigOrExit();
const server = await startServer(config);

console.log(`Server listening on http://localhost:${server.port} (WebSocket at /ws)`);
console.log(
  config.llm
    ? `LLM: ${config.llm.provider} / ${config.llm.model}`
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
