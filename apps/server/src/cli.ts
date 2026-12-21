// Shared by the entry points (index.ts and scripts/*): they all fail fast on bad config.
import { ConfigError, loadConfig, type Config } from './config.js';

export function readConfigOrExit(): Config {
  try {
    return loadConfig(process.env);
  } catch (error) {
    if (error instanceof ConfigError) {
      // A readable list of what's wrong, never the values.
      console.error(error.message);
      process.exit(1);
    }
    throw error;
  }
}
