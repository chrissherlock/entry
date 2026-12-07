/**
 * Standalone HTTP Entrypoint for `erp.leasing` (`node apps/leasing/server.js`).
 *
 * Runs as a completely independent Express service with its own SQLite
 * database (`data/leasing.sqlite`) communicating exclusively with `erp.books`
 * over versioned HTTP APIs (`POST /api/v1/ledger-events`).
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStandaloneLeasingApp } from './app.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.LEASING_PORT || 3010);
const HOST = process.env.LEASING_HOST || '127.0.0.1';
const DB_PATH =
  process.env.LEASING_DB_PATH || path.resolve(__dirname, '..', '..', 'data', 'leasing.sqlite');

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
