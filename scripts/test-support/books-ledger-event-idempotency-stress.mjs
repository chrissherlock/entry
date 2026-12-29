import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = path.resolve(scriptDirectory, '../..');
const testFile = path.join(
  repositoryRoot,
  'test/integration/books/ledger-event-idempotency-replay.test.js'
);
const repetitions = 20;

for (let attempt = 1; attempt <= repetitions; attempt += 1) {
  process.stdout.write(
    `\n[Books idempotency stress] Round ${attempt}/${repetitions}: same-payload replay + different-payload conflict\n`
  );

  const result = spawnSync(
    process.execPath,
    [
      '--test',
      '--test-name-pattern',
      'concurrent same-key ledger events',
      testFile,
    ],
    {
      cwd: repositoryRoot,
      env: process.env,
      stdio: 'inherit',
    }
  );

  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    process.stderr.write(
      `[Books idempotency stress] Failed on round ${attempt}/${repetitions}; stopping to preserve first-failure evidence.\n`
    );
    process.exit(result.status ?? 1);
  }
}

process.stdout.write(
  `\n[Books idempotency stress] PASS: ${repetitions} same-payload races and ${repetitions} different-payload races completed without failure.\n`
);
