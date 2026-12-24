import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const diagnosticScript = path.join(repositoryRoot, 'scripts/ci-diagnose-test-files.sh');

function runDiagnostics(files) {
  const root = mkdtempSync(path.join(tmpdir(), 'entry-ci-diagnostics-test-'));
  const runnerTemp = path.join(root, 'runner-temp');
  mkdirSync(runnerTemp, { recursive: true });
  if (files) {
    const testDir = path.join(root, 'test');
    mkdirSync(testDir, { recursive: true });
    for (const [name, source] of Object.entries(files)) {
      writeFileSync(path.join(testDir, name), source);
    }
  }

  // A nested Node test runner must not inherit the parent runner's context.
  // NODE_TEST_CONTEXT changes child test-runner behaviour and can mask failures.
  const childEnv = { ...process.env, RUNNER_TEMP: runnerTemp };
  delete childEnv.NODE_TEST_CONTEXT;

  const result = spawnSync('bash', [diagnosticScript], {
    cwd: root,
    encoding: 'utf8',
    env: childEnv,
    timeout: 30_000
  });

  const diagnosticsDir = path.join(runnerTemp, 'entry-test-diagnostics');
  const summaryPath = path.join(diagnosticsDir, 'summary.tsv');
  const summary = existsSync(summaryPath) ? readFileSync(summaryPath, 'utf8') : '';
  return { result, summary, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test('isolated diagnostics correctly quote the skip pattern and record passing tests', () => {
  const run = runDiagnostics({
    'pass.test.js': "import test from 'node:test'; test('fixture passes', () => {});"
  });
  try {
    assert.equal(run.result.status, 0, run.result.stderr || run.result.stdout);
    assert.match(run.summary, /^PASS\t0\t\d+\ttest\/pass\.test\.js$/m);
    assert.match(run.result.stdout, /Diagnostic totals: 1 passed, 0 skipped, 0 failed, 0 timed out/);
  } finally {
    run.cleanup();
  }
});

test('diagnostic failures are reported but do not replace the original shard failure', () => {
  const run = runDiagnostics({
    'fail.test.js': "import test from 'node:test'; test('fixture fails', () => { throw new Error('expected diagnostic failure'); });"
  });
  try {
    assert.equal(run.result.status, 0, run.result.stderr || run.result.stdout);
    assert.match(run.summary, /^FAIL\t\d+\t\d+\ttest\/fail\.test\.js$/m);
    assert.match(run.result.stdout, /original shard failure remains authoritative/);
    assert.match(run.result.stdout, /Failure logs retained in:/);
  } finally {
    run.cleanup();
  }
});

test('missing test directory is a non-blocking diagnostic limitation', () => {
  const run = runDiagnostics(null);
  try {
    assert.equal(run.result.status, 0, run.result.stderr || run.result.stdout);
    assert.match(run.result.stdout, /No Node test files were discovered/);
  } finally {
    run.cleanup();
  }
});
