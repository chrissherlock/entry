import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const diagnosticScript = path.join(repoRoot, 'scripts/ci-diagnose-test-files.sh');

function resolveCommand(command) {
  const result = spawnSync('sh', ['-c', `command -v ${command}`], { encoding: 'utf8' });
  assert.equal(result.status, 0, `Required test utility is unavailable: ${command}`);
  return result.stdout.trim();
}

test('CI per-file diagnostics skip mixed receipt OCR tests when OCR tools are absent', (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-ci-diagnostics-'));
  const testRoot = path.join(tempRoot, 'tests');
  const binDir = path.join(tempRoot, 'bin');
  const diagnosticsDir = path.join(tempRoot, 'diagnostics');
  const receiptTest = path.join(testRoot, 'integration/books/receipt-ocr.test.js');
  fs.mkdirSync(path.dirname(receiptTest), { recursive: true });
  fs.mkdirSync(binDir, { recursive: true });
  fs.writeFileSync(receiptTest, "throw new Error('This test file must be skipped in the no-OCR diagnostic environment');\n");

  t.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));

  // Build a deliberately restricted PATH: Node and the shell utilities needed
  // by the diagnostic script are available, but Tesseract/Poppler are not.
  const commands = [
    'node', 'bash', 'find', 'sort', 'xargs', 'date', 'timeout',
    'dirname', 'mkdir', 'cat', 'awk', 'head', 'tail', 'rm',
  ];
  for (const command of commands) {
    const source = command === 'node' ? process.execPath : resolveCommand(command);
    fs.symlinkSync(source, path.join(binDir, command));
  }

  const result = spawnSync('/bin/bash', [diagnosticScript], {
    cwd: repoRoot,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: binDir,
      DIAGNOSTIC_TEST_ROOT: testRoot,
      DIAGNOSTICS_DIR_OVERRIDE: diagnosticsDir,
      DIAGNOSTIC_FORCE_SKIP_OCR: '1',
    },
    timeout: 15000,
  });

  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /SKIP .*receipt-ocr\.test\.js/);
  assert.match(result.stdout, /Diagnostic totals: 0 passed, 1 skipped, 0 failed, 0 timed out\./);
  assert.match(
    fs.readFileSync(path.join(diagnosticsDir, 'summary.tsv'), 'utf8'),
    /SKIP\t0\t\d+\t.*receipt-ocr\.test\.js/,
  );
});
