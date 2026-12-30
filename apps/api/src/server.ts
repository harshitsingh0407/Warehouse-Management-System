import type { Server } from 'node:http';
import { createApp } from './app.js';
import { ConfigError, loadConfig, type Config } from './config/env.js';
import { createDb } from './db/client.js';
import { createPool, pingDatabase } from './db/pool.js';
import { createLogger } from './lib/logger.js';

/**
 * Process entry point: load config, create real dependencies, start listening, and shut down
 * gracefully. This is the only file with side effects at startup.
 */
function loadConfigOrExit(): Config {
  try {
    return loadConfig();
  } catch (err) {
    // Logger isn't configured yet (it needs config), so write directly to stderr.
    process.stderr.write(`${err instanceof ConfigError ? err.message : String(err)}\n`);
    process.exit(1);
  }
}

const config = loadConfigOrExit();
const logger = createLogger(config);
const pool = createPool(config, logger);
const app = createApp({
  config,
  logger,
  db: createDb(pool),
  pingDatabase: () => pingDatabase(pool),
});

const server: Server = app.listen(config.PORT, () => {
  logger.info(
    { port: config.PORT, env: config.NODE_ENV },
    `API listening on http://localhost:${config.PORT}`,
  );
});

// Keep idle HTTP connections open longer than the load balancer does, so the LB never sends a
// request on a socket we are closing (a classic source of random 502s).
server.keepAliveTimeout = 65_000;
server.headersTimeout = 66_000;

server.on('error', (err: NodeJS.ErrnoException) => {
  logger.fatal(
    { err },
    err.code === 'EADDRINUSE' ? `port ${config.PORT} is already in use` : 'server error',
  );
  process.exit(1);
});

/**
 * Graceful shutdown. On SIGTERM (Render/Docker redeploy) or SIGINT (Ctrl+C):
 *  1. stop accepting new connections,
 *  2. let in-flight requests finish (so no operator loses a half-posted receipt),
 *  3. close the DB pool,
 *  4. exit 0 — or force exit 1 if it takes longer than SHUTDOWN_TIMEOUT_MS.
 */
let shuttingDown = false;
function shutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'shutdown started');

  const force = setTimeout(() => {
    logger.error('shutdown timed out, forcing exit');
    process.exit(1);
  }, config.SHUTDOWN_TIMEOUT_MS);
  force.unref();

  server.close((err) => {
    if (err) logger.error({ err }, 'error closing HTTP server');
    pool
      .end()
      .then(() => {
        logger.info('shutdown complete');
        process.exit(err ? 1 : 0);
      })
      .catch((poolErr: unknown) => {
        logger.error({ err: poolErr }, 'error closing database pool');
        process.exit(1);
      });
  });
  // Close idle keep-alive sockets now; busy ones close after their response.
  server.closeIdleConnections();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

// A bug that escapes every try/catch leaves the process in an unknown state: log it and exit
// so the platform restarts a clean instance.
process.on('unhandledRejection', (reason) => {
  logger.fatal({ err: reason }, 'unhandled promise rejection');
  process.exit(1);
});
process.on('uncaughtException', (err) => {
  logger.fatal({ err }, 'uncaught exception');
  process.exit(1);
});
