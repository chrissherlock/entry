import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = path.resolve(scriptDirectory, '../..');
const testFile = path.join(
  repositoryRoot,
  'test/integration/catalog/erp-identity-registration.test.js'
);
const repetitions = 20;

for (let attempt = 1; attempt <= repetitions; attempt += 1) {
  process.stdout.write(
    `\n[Catalog ERP registration stress] Round ${attempt}/${repetitions}\n`
  );

  const result = spawnSync(
    process.execPath,
    [
      '--test',
      '--test-name-pattern',
      'concurrent attempts to register the same ERP name cannot publish duplicate identities',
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
      `[Catalog ERP registration stress] Failed on round ${attempt}/${repetitions}; stopping to preserve first-failure evidence.\n`
    );
    process.exit(result.status ?? 1);
  }
}

process.stdout.write(
  `\n[Catalog ERP registration stress] PASS: ${repetitions} concurrent registration races completed without failure.\n`
);
