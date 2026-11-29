import { createDatabase, DEFAULT_DB_PATH } from './db.js';
import { createApp } from './app.js';

const PORT = Number(process.env.PORT) || 3000;
const DB_PATH = process.env.DB_PATH || DEFAULT_DB_PATH;

const db = createDatabase(DB_PATH);
const app = createApp(db);

const server = app.listen(PORT, () => {
  console.log(`Entry bookkeeping server running at http://localhost:${PORT}`);
  console.log(`SQLite database: ${DB_PATH}`);
});

function shutdown() {
  server.close(() => {
    db.close();
    process.exit(0);
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
