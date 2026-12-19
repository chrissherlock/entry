import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export default async function globalTeardown() {
  const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const expectedParent = path.resolve(rootDir, '.tmp');
  const configuredPath = process.env.ENTRY_E2E_DATA_DIR;

  if (!configuredPath) {
    throw new Error('ENTRY_E2E_DATA_DIR is missing; refusing to guess which test data to remove.');
  }

  const dataDir = path.resolve(configuredPath);
  const relative = path.relative(expectedParent, dataDir);
  if (
    !relative ||
    relative.startsWith('..') ||
    path.isAbsolute(relative) ||
    !path.basename(dataDir).startsWith('playwright-data-')
  ) {
    throw new Error(`Refusing to remove unexpected Playwright data path: ${dataDir}`);
  }

  fs.rmSync(dataDir, { recursive: true, force: true });
}
