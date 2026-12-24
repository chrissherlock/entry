import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  assertProvisioningNotAttempted,
  runProvisioningLifecycle,
} from '../../../tests/browser/fixtures/provisioning-lifecycle.js';

async function withDataDir(operation) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-playwright-lifecycle-'));
  try {
    await operation(dataDir);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

test('failed provisioning leaves a durable marker and replacement workers fail before retrying', async () => {
  for (const failedStage of ['catalog-first-run-setup', 'books-setup-principal-creation']) {
    await withDataDir(async (dataDir) => {
      let mutationCount = 0;
      await assert.rejects(
        runProvisioningLifecycle(dataDir, async (setStage) => {
          setStage(failedStage);
          mutationCount += 1;
          throw new Error('simulated setup failure');
        }),
        /simulated setup failure/
      );

      const state = JSON.parse(fs.readFileSync(
        path.join(dataDir, '.entry-e2e-provisioning-state.json'),
        'utf8'
      ));
      assert.equal(state.status, 'failed');
      assert.equal(state.stage, failedStage);
      assert.equal(state.failureType, 'Error');
      assert.equal(Object.hasOwn(state, 'password'), false);
      assert.equal(Object.hasOwn(state, 'token'), false);

      await assert.rejects(
        runProvisioningLifecycle(dataDir, async () => {
          mutationCount += 1;
        }),
        new RegExp(`already been attempted.*state: failed.*${failedStage}`)
      );
      assert.equal(mutationCount, 1, 'replacement worker must not repeat provisioning mutations');
    });
  }
});

test('an interrupted in-progress attempt is rejected by a replacement worker', async () => {
  await withDataDir(async (dataDir) => {
    fs.writeFileSync(
      path.join(dataDir, '.entry-e2e-provisioning-state.json'),
      JSON.stringify({ version: 1, status: 'in_progress', stage: 'erp-system-creation' }),
      { mode: 0o600 }
    );

    let called = false;
    await assert.rejects(
      runProvisioningLifecycle(dataDir, async () => { called = true; }),
      /already been attempted.*state: in_progress.*erp-system-creation/
    );
    assert.equal(called, false);
  });
});

test('a truncated marker from an interrupted state update fails closed', async () => {
  await withDataDir(async (dataDir) => {
    fs.writeFileSync(
      path.join(dataDir, '.entry-e2e-provisioning-state.json'),
      '{"version":1,"status":"in_progress"',
      { mode: 0o600 }
    );

    let called = false;
    assert.throws(
      () => assertProvisioningNotAttempted(dataDir),
      /state is unreadable/
    );
    await assert.rejects(
      runProvisioningLifecycle(dataDir, async () => { called = true; }),
      /state is unreadable/
    );
    assert.equal(called, false);
  });
});

test('successful provisioning is marked complete only after the provisioner returns', async () => {
  await withDataDir(async (dataDir) => {
    const result = await runProvisioningLifecycle(dataDir, async (setStage) => {
      setStage('principal-grant-verification');
      return { ready: true };
    });
    assert.deepEqual(result, { ready: true });

    const state = JSON.parse(fs.readFileSync(
      path.join(dataDir, '.entry-e2e-provisioning-state.json'),
      'utf8'
    ));
    assert.equal(state.status, 'complete');
    assert.equal(state.stage, 'principal-grant-verification');
    assert.ok(state.completedAt);

    assert.throws(
      () => assertProvisioningNotAttempted(dataDir),
      /already been attempted.*state: complete/
    );
  });
});

test('the lifecycle marker is owner-only on POSIX systems', async () => {
  if (process.platform === 'win32') return;
  await withDataDir(async (dataDir) => {
    await runProvisioningLifecycle(dataDir, async () => true);
    const mode = fs.statSync(path.join(dataDir, '.entry-e2e-provisioning-state.json')).mode & 0o777;
    assert.equal(mode, 0o600);
  });
});
