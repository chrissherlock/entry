import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CI_TEST_GROUPS, partitionTestFilesByGroup } from '../../../scripts/ci-test-groups.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

function getMainTrackedTestFiles() {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  const identityCmd = pkg.scripts['test:erp-identity'];
  const identityFiles = new Set(
    [...identityCmd.matchAll(/(?:^|\s)(test\/[^\s]+\.test\.js)(?=\s|$)/g)].map((m) => m[1]),
  );
  return execFileSync('git', ['ls-files', '-z', '--', 'test'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  })
    .split('\0')
    .filter((f) => f.endsWith('.test.js') && !identityFiles.has(f))
    .sort();
}

test('CI test groups partition every tracked main test file exactly once', () => {
  const mainFiles = getMainTrackedTestFiles();
  assert.ok(mainFiles.length > 0, 'expected tracked main test files');

  const buckets = partitionTestFilesByGroup(mainFiles);
  assert.equal(buckets.size, CI_TEST_GROUPS.length);

  const seen = new Set();
  for (const group of CI_TEST_GROUPS) {
    const files = buckets.get(group.id);
    assert.ok(Array.isArray(files) && files.length > 0, `group ${group.id} must have >= 1 file`);
    for (const file of files) {
      assert.ok(!seen.has(file), `duplicate assignment for ${file}`);
      seen.add(file);
    }
  }
  assert.equal(seen.size, mainFiles.length, 'all tracked main test files must be covered');
});

test('CI workflow matrix groups match CI_TEST_GROUPS exactly', () => {
  const workflowText = fs.readFileSync(path.join(REPO_ROOT, '.github/workflows/ci.yml'), 'utf8');
  const workflowGroups = [...workflowText.matchAll(/^\s*-\s*group:\s*([a-z0-9-]+)\s*$/gm)]
    .map((m) => m[1]);

  assert.deepEqual(
    workflowGroups,
    CI_TEST_GROUPS.map((g) => g.id),
    '.github/workflows/ci.yml matrix groups must match scripts/ci-test-groups.mjs exactly',
  );
});

test('partitionTestFilesByGroup fails fast on unclassified files', () => {
  assert.throws(
    () => partitionTestFilesByGroup(['test/unmapped-folder/orphan.test.js']),
    /Unclassified test file/,
  );
});

test('run-ci-test-shard.mjs --group=<id> --list covers every group cleanly', () => {
  const mainFiles = getMainTrackedTestFiles();
  const listed = new Set();

  for (const group of CI_TEST_GROUPS) {
    const output = execFileSync(
      process.execPath,
      ['scripts/run-ci-test-shard.mjs', '--suite=main', `--group=${group.id}`, '--list'],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    );
    const lines = output.trim().split('\n').slice(1); // skip header line
    assert.ok(lines.length > 0, `expected listed files for ${group.id}`);
    for (const line of lines) {
      assert.ok(!listed.has(line), `file ${line} appeared in multiple groups`);
      listed.add(line);
    }
  }
  assert.equal(listed.size, mainFiles.length);
});
