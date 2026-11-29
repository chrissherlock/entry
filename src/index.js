import { createDatabase, DEFAULT_DB_PATH } from './db.js';
import { createApp } from './app.js';

const PORT = Number(process.env.PORT) || 3000;
const DB_PATH = process.env.DB_PATH || DEFAULT_DB_PATH;
const ATTACHMENTS_DIR = process.env.ATTACHMENTS_DIR || undefined;

const db = createDatabase(DB_PATH, { attachmentsDir: ATTACHMENTS_DIR });
const app = createApp(db);

const server = app.listen(PORT, () => {
  console.log(`Entry bookkeeping server running at http://localhost:${PORT}`);
  console.log(`SQLite database: ${DB_PATH}`);
  console.log(`Attachments folder: ${db.attachmentsDir}`);
});

function shutdown() {
  server.close(() => {
    db.close();
    process.exit(0);
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
