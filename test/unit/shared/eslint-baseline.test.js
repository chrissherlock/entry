import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

const REPO_ROOT = path.resolve(import.meta.dirname, '../../..');

let ESLint = null;
try {
  ({ ESLint } = await import('eslint'));
} catch {
  // Production-only CI shards run `npm ci --omit=dev`; the dedicated `lint-eslint` CI job runs this suite with devDependencies installed.
}

async function lintSnippet(code, relativeFilePath) {
  const eslint = new ESLint({ cwd: REPO_ROOT });
  const [result] = await eslint.lintText(code, {
    filePath: path.join(REPO_ROOT, relativeFilePath),
  });
  return result;
}

test('#808 AC-03.2: ESLint rejects prohibited reverse imports, eval, execSync, and library process.exit', { skip: !ESLint && 'eslint devDependency omitted (--omit=dev)' }, async () => {
  const reverseImport = await lintSnippet(
    "import { withTransaction } from '../../src/models/ledger/db.js';\nexport const x = withTransaction;\n",
    'packages/shared-runtime/fixture-bad.js'
  );
  assert.ok(
    reverseImport.messages.some((m) => m.ruleId === 'no-restricted-imports'),
    'Expected packages/** -> src/** import to fail no-restricted-imports'
  );

  const evalUsage = await lintSnippet(
    "export function run(x) { return eval(x); }\n",
    'src/models/fixture-eval.js'
  );
  assert.ok(
    evalUsage.messages.some((m) => m.ruleId === 'no-eval'),
    'Expected eval() to fail no-eval'
  );

  const execUsage = await lintSnippet(
    "import { execSync } from 'node:child_process';\nexport const out = () => execSync('ls');\n",
    'apps/projects/fixture-exec.js'
  );
  assert.ok(
    execUsage.messages.some((m) => m.ruleId === 'no-restricted-imports'),
    'Expected execSync import to fail no-restricted-imports'
  );

  const exitInLib = await lintSnippet(
    'export function fail() { process.exit(1); }\n',
    'apps/projects/fixture-exit.js'
  );
  assert.ok(
    exitInLib.messages.some((m) => m.ruleId === 'no-restricted-syntax'),
    'Expected process.exit() in library code to fail no-restricted-syntax'
  );
});

test('#808 AC-03.2: ESLint permits shared-to-shared imports, DatabaseSync, and entrypoint process.exit', { skip: !ESLint && 'eslint devDependency omitted (--omit=dev)' }, async () => {
  const validShared = await lintSnippet(
    "import { DatabaseSync } from 'node:sqlite';\nimport { utcNowIso } from '../shared-runtime/index.js';\nexport function open() { return { db: new DatabaseSync(':memory:'), at: utcNowIso() }; }\n",
    'packages/shared-config/fixture-ok.js'
  );
  assert.equal(validShared.errorCount, 0, `Expected 0 errors, got: ${JSON.stringify(validShared.messages)}`);

  const validEntrypoint = await lintSnippet(
    'export function shutdown() { process.exit(0); }\n',
    'src/index.js'
  );
  assert.equal(validEntrypoint.errorCount, 0, `Expected 0 errors in src/index.js, got: ${JSON.stringify(validEntrypoint.messages)}`);
});
