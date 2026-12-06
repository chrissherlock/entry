import path from 'node:path';
import { DEFAULT_DATA_DIR } from './models/catalog.js';
import { openOrMigrateCatalog } from './models/migrate-to-catalog.js';
import { createApp } from './app.js';

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || undefined;
const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : process.env.DB_PATH
    ? path.dirname(path.resolve(process.env.DB_PATH))
    : DEFAULT_DATA_DIR;

const catalog = openOrMigrateCatalog(DATA_DIR);
const app = createApp(catalog);

const onListen = () => {
  const displayHost = HOST && HOST !== '0.0.0.0' && HOST !== '::' ? HOST : 'localhost';
  const sysCount = catalog.listSystems({ includeArchived: true }).length;
  console.log(`Entry bookkeeping server running at http://${displayHost}:${PORT}`);
  console.log(`Catalog database: ${catalog.catalogDbPath} (${sysCount} bookkeeping system${sysCount === 1 ? '' : 's'})`);
  console.log(`System databases folder: ${catalog.systemsDir}`);
};

const server = HOST ? app.listen(PORT, HOST, onListen) : app.listen(PORT, onListen);

function shutdown() {
  server.close(() => {
    catalog.closeAll();
    process.exit(0);
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
