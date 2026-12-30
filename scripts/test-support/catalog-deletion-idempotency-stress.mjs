import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = path.resolve(scriptDirectory, '../..');
const testFile = path.join(
  repositoryRoot,
  'test/integration/catalog/system-cleanup.test.js'
);
const repetitions = 20;

for (let attempt = 1; attempt <= repetitions; attempt += 1) {
  process.stdout.write(
    `\n[Catalog deletion idempotency stress] Round ${attempt}/${repetitions}\n`
  );

  const result = spawnSync(
    process.execPath,
    [
      '--test',
      '--test-name-pattern',
      'concurrent duplicate deletion requests commit one operation and one cleanup job',
      testFile,
    ],
    {
      cwd: repositoryRoot,
      env: process.env,
      stdio: 'inherit',
    }
  );

  if (result.error) throw result.error;
  if (result.status !== 0) {
    process.stderr.write(
      `[Catalog deletion idempotency stress] Failed on round ${attempt}/${repetitions}; stopping to preserve first-failure evidence.\n`
    );
    process.exit(result.status ?? 1);
  }
}

process.stdout.write(
  `\n[Catalog deletion idempotency stress] PASS: ${repetitions} concurrent duplicate deletion races completed without failure.\n`
);
