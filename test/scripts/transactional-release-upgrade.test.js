import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  activateReleaseWithRollback,
  convertInPlaceInstallLayout,
  readCurrentReleaseTarget,
  stageCandidateRelease,
} from '../../scripts/release-manager.mjs';

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'entry-release-693-'));
}

test('#693 AC-01.1..AC-01.3: failed dependency install or validation cleans staged dir and never mutates active release', (t) => {
  const root = tempDir();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  // Activate baseline release v1
  const v1 = stageCandidateRelease({
    installRoot: root,
    releaseId: 'v1.0.0',
    populateRelease(dir) {
      fs.writeFileSync(path.join(dir, 'package-lock.json'), '{}', 'utf8');
      fs.writeFileSync(path.join(dir, 'version.txt'), 'v1.0.0', 'utf8');
    },
    runNpmCi() {},
    validateCandidate() {},
  });
  activateReleaseWithRollback({ installRoot: root, stagedDir: v1.stagedDir });

  // Inject npm ci failure during v2 staging
  assert.throws(
    () => stageCandidateRelease({
      installRoot: root,
      releaseId: 'v2.0.0-bad-npm',
      populateRelease(dir) {
        fs.writeFileSync(path.join(dir, 'package-lock.json'), '{}', 'utf8');
      },
      runNpmCi() {
        throw new Error('Injected npm ci failure');
      },
    }),
    /Injected npm ci failure/,
  );
  assert.equal(fs.existsSync(path.join(root, 'releases', 'v2.0.0-bad-npm')), false, 'failed staged dir must be cleaned');
  assert.equal(readCurrentReleaseTarget(root), fs.realpathSync(v1.stagedDir), 'active v1 release must remain untouched');

  // Inject candidate validation failure during v2 staging
  assert.throws(
    () => stageCandidateRelease({
      installRoot: root,
      releaseId: 'v2.0.0-bad-check',
      populateRelease(dir) {
        fs.writeFileSync(path.join(dir, 'package-lock.json'), '{}', 'utf8');
      },
      runNpmCi() {},
      validateCandidate() {
        throw new Error('Candidate runtime preflight failed');
      },
    }),
    /Candidate runtime preflight failed/,
  );
  assert.equal(fs.existsSync(path.join(root, 'releases', 'v2.0.0-bad-check')), false);
  assert.equal(readCurrentReleaseTarget(root), fs.realpathSync(v1.stagedDir));
});

test('#693 AC-01.4 & AC-01.5: service handover activates candidate atomically and rolls back deterministically on readiness failure', (t) => {
  const root = tempDir();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const v1 = stageCandidateRelease({
    installRoot: root,
    releaseId: 'v1.0.0',
    populateRelease(dir) { fs.writeFileSync(path.join(dir, 'version.txt'), 'v1', 'utf8'); },
    runNpmCi() {},
  });
  activateReleaseWithRollback({ installRoot: root, stagedDir: v1.stagedDir });

  const v2 = stageCandidateRelease({
    installRoot: root,
    releaseId: 'v2.0.0',
    populateRelease(dir) { fs.writeFileSync(path.join(dir, 'version.txt'), 'v2', 'utf8'); },
    runNpmCi() {},
  });

  const events = [];
  assert.throws(
    () => activateReleaseWithRollback({
      installRoot: root,
      stagedDir: v2.stagedDir,
      stopService() { events.push('stop'); },
      startService() { events.push(`start:${path.basename(readCurrentReleaseTarget(root))}`); },
      checkHealth() { return false; },
    }),
    (err) => err.rolledBack === true && /readiness check/i.test(err.message),
  );

  // Pointer is restored to v1 and service was restarted on v1.
  assert.equal(readCurrentReleaseTarget(root), fs.realpathSync(v1.stagedDir));
  assert.deepEqual(events, ['stop', 'start:v2.0.0', 'stop', 'start:v1.0.0']);
});

test('#693 AC-01.6: legacy in-place conversion preserves .env, external DATA_DIR, and rejects collisions', (t) => {
  const root = tempDir();
  const externalData = tempDir();
  t.after(() => {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(externalData, { recursive: true, force: true });
  });

  fs.writeFileSync(path.join(root, '.env'), 'PORT=3100\nDATA_DIR=' + externalData + '\n', 'utf8');
  fs.writeFileSync(path.join(externalData, 'catalog.db'), 'keep-external-data', 'utf8');

  const res = convertInPlaceInstallLayout({ installRoot: root, externalDataDir: externalData });
  assert.equal(fs.readFileSync(res.sharedEnv, 'utf8'), 'PORT=3100\nDATA_DIR=' + externalData + '\n');
  assert.equal(fs.readFileSync(path.join(externalData, 'catalog.db'), 'utf8'), 'keep-external-data');

  // Re-running conversion refuses to overwrite completed journal without explicit cleanup.
  assert.throws(() => convertInPlaceInstallLayout({ installRoot: root, externalDataDir: externalData }));

  // Collision on non-directory `releases` file fails closed.
  const collideRoot = tempDir();
  t.after(() => fs.rmSync(collideRoot, { recursive: true, force: true }));
  fs.writeFileSync(path.join(collideRoot, 'releases'), 'unexpected-file', 'utf8');
  assert.throws(() => convertInPlaceInstallLayout({ installRoot: collideRoot }), /Conversion collision/);
});
