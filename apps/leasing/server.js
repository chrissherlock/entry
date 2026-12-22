/**
 * Standalone HTTP Entrypoint for `erp.leasing` (`node apps/leasing/server.js`).
 *
 * Runs as a completely independent Express service with its own SQLite
 * database. Developer checkouts retain `data/leasing.sqlite`; production uses
 * the shared deployment data root unless `LEASING_DB_PATH` is explicitly set.
 * It communicates exclusively with `erp.books` over versioned HTTP APIs.
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStandaloneLeasingApp } from './app.js';
import { resolveStandaloneLeasingDatabasePath } from './database-path.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.LEASING_PORT || 3010);
const HOST = process.env.LEASING_HOST || '127.0.0.1';
const DB_PATH = resolveStandaloneLeasingDatabasePath({
  env: process.env,
  releaseRoot: path.resolve(__dirname, '..', '..'),
});

const app = createStandaloneLeasingApp({ dbPath: DB_PATH });
const server = app.listen(PORT, HOST, () => {
  console.log(
    JSON.stringify({
      timestamp: new Date().toISOString(),
      service: 'erp.leasing',
      level: 'info',
      event: 'server.started',
      url: `http://${HOST}:${PORT}`,
      dbPath: DB_PATH,
    })
  );
});

process.on('SIGTERM', () => {
  server.close(() => {
    app.closeAll?.();
    process.exit(0);
  });
});
