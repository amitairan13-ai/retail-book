import { loadConfig } from './config.js';
import { createPool } from './db.js';
import { buildApp } from './app.js';

// buildApp() is kept separate so tests can build the app without listening on a port.
async function start() {
  const config = loadConfig();
  const pool = createPool(config, (err) => console.error(JSON.stringify({ level: 'error', msg: 'postgres pool error', err: err.message })));
  const app = await buildApp({
    pool,
    isProduction: config.isProduction,
    sessionDays: config.sessionDays,
    adminSetupKey: config.adminSetupKey,
    adminAllowedIps: config.adminAllowedIps,
    logger: { level: process.env.LOG_LEVEL || 'info', redact: ['req.headers.cookie', 'req.headers.authorization'] },
  });

  let shuttingDown = false;
  const shutdown = async (signal: string, code = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;
    app.log.info({ signal }, 'shutting down: finishing requests in progress');
    const force = setTimeout(() => process.exit(code || 1), 10_000);
    force.unref();
    try {
      await app.close(); // stops new connections, waits for in-flight bills to finish
      await pool.end();
    } finally {
      process.exit(code);
    }
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
  // Last line of defence: log the crash, then exit so Railway restarts a clean process.
  process.on('unhandledRejection', (reason) => {
    app.log.fatal({ err: reason }, 'unhandled promise rejection');
    void shutdown('unhandledRejection', 1);
  });
  process.on('uncaughtException', (err) => {
    app.log.fatal({ err }, 'uncaught exception');
    void shutdown('uncaughtException', 1);
  });

  await app.listen({ port: config.port, host: config.host });
}

start().catch((err) => {
  console.error('failed to start', err);
  process.exit(1);
});
