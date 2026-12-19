import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const dataDir = path.resolve(rootDir, '.tmp', `playwright-data-${process.pid}`);
const expectedParent = path.resolve(rootDir, '.tmp');

if (path.dirname(dataDir) !== expectedParent || !path.basename(dataDir).startsWith('playwright-data-')) {
  throw new Error(`Refusing to remove unexpected Playwright data path: ${dataDir}`);
}

fs.rmSync(dataDir, { recursive: true, force: true });
