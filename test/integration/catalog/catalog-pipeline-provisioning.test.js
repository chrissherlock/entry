import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTestCatalog as createCatalog } from '../../helpers/catalog-identity.js';

test('Catalog provisionPipeline sets up DEV -> TEST -> PROD in one click from existing PROD or from scratch', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-pipe-prov-'));
  let catalog = null;
  try {
    catalog = createCatalog(tmpDir, { disableTraceStore: true });
    // 1. From Existing PROD
    const prod = catalog.createSystem({
      name: 'Retail Co',
      currency: 'AUD',
      environment: 'prod',
      initialAdmin: {
        username: 'source-admin',
        password: 'SourceAdminPassword123!',
        givenName: 'Source',
        familyName: 'Admin',
      },
    });
    assert.throws(
      () => catalog.provisionPipeline({
        mode: 'from_prod',
        prodSystemId: prod.id,
        targetEnvironments: ['dev', 'test'],
        bootstrapAdmins: {
          dev: { username: 'same-operator', password: 'SamePipelinePassword123!' },
          test: { username: 'same-operator', password: 'SamePipelinePassword123!' },
        },
      }),
      (error) => error.code === 'BOOTSTRAP_ADMIN_CREDENTIALS_NOT_DISTINCT',
    );
    const res1 = catalog.provisionPipeline({
      mode: 'from_prod',
      prodSystemId: prod.id,
      cloneMode: 'deidentified',
      bootstrapAdmins: {
        dev: { username: 'dev-pipeline-operator', password: 'DevPipelinePassword123!' },
        test: { username: 'test-pipeline-operator', password: 'TestPipelinePassword123!' },
      },
    });
    assert.equal(res1.pipeline.name, 'Retail Co');
    assert.equal(res1.pipeline.stages.prod.id, prod.id);
    assert.equal(res1.pipeline.stages.dev.environment, 'dev');
    assert.equal(res1.pipeline.stages.test.environment, 'test');
    const sourceAdminId = Number(catalog.getSystemContext(prod.slug).db.prepare(
      "SELECT id FROM users WHERE username = 'source-admin'"
    ).get().id);
    for (const stage of [res1.pipeline.stages.dev, res1.pipeline.stages.test]) {
      const stageContext = catalog.getSystemContext(stage.slug);
      const copiedAdmin = stageContext.db.prepare(
        'SELECT username, is_disabled, password_hash, admin_password_hash FROM users WHERE id = ?'
      ).get(sourceAdminId);
      assert.deepEqual(copiedAdmin && {
        username: copiedAdmin.username,
        is_disabled: copiedAdmin.is_disabled,
        password_hash: copiedAdmin.password_hash,
        admin_password_hash: copiedAdmin.admin_password_hash,
      }, {
        username: `sandbox-user-${String(sourceAdminId).padStart(6, '0')}`,
        is_disabled: 1,
        password_hash: '',
        admin_password_hash: '',
      }, 'pipeline de-identified clones must pseudonymise, disable copied accounts and discard both password hashes');
      const bootstrapUsername = stage.environment === 'dev' ? 'dev-pipeline-operator' : 'test-pipeline-operator';
      const bootstrapPassword = stage.environment === 'dev' ? 'DevPipelinePassword123!' : 'TestPipelinePassword123!';
      const bootstrapLogin = stageContext.auth.login({
        username: bootstrapUsername,
        password: bootstrapPassword,
      });
      assert.equal(bootstrapLogin.user.username, bootstrapUsername);
    }

    // 2. From Scratch
    assert.throws(
      () => catalog.provisionPipeline({
        mode: 'from_scratch',
        name: 'Invalid Shared Credentials',
        currency: 'AUD',
        accountingMethod: 'accrual',
        createProd: true,
        breakGlassAdmin: { username: 'scratch-owner', givenName: 'Scratch', familyName: 'Owner' },
        bootstrapAdmins: {
          dev: { username: 'same-scratch-admin', password: 'SameScratchPassword123!' },
          test: { username: 'same-scratch-admin', password: 'SameScratchPassword123!' },
          prod: { username: 'same-scratch-admin', password: 'SameScratchPassword123!' },
        },
      }),
      (error) => error.code === 'BOOTSTRAP_ADMIN_CREDENTIALS_NOT_DISTINCT',
    );
    const res2 = catalog.provisionPipeline({
      mode: 'from_scratch',
      name: 'New Venture Pty Ltd',
      currency: 'AUD',
      accountingMethod: 'accrual',
      breakGlassAdmin: {
        username: 'scratch-owner-profile',
        givenName: 'Scratch',
        familyName: 'Owner',
      },
      bootstrapAdmins: {
        dev: { username: 'scratch-dev-admin', password: 'ScratchDevPassword123!' },
        test: { username: 'scratch-test-admin', password: 'ScratchTestPassword123!' },
        prod: { username: 'scratch-prod-admin', password: 'ScratchProdPassword123!' },
      },
    });
    assert.equal(res2.pipeline.name, 'New Venture Pty Ltd');
    assert.equal(res2.pipeline.stages.dev.environment, 'dev');
    assert.equal(res2.pipeline.stages.test.environment, 'test');
    assert.equal(res2.pipeline.stages.prod.environment, 'prod');
    assert.equal(res2.createdSystems.length, 3);
    const scratchCredentials = {
      dev: { username: 'scratch-dev-admin', password: 'ScratchDevPassword123!' },
      test: { username: 'scratch-test-admin', password: 'ScratchTestPassword123!' },
      prod: { username: 'scratch-prod-admin', password: 'ScratchProdPassword123!' },
    };
    for (const stage of res2.createdSystems) {
      const stageContext = catalog.getSystemContext(stage.slug);
      const credentials = scratchCredentials[stage.environment];
      const login = stageContext.auth.login(credentials);
      assert.equal(login.user.username, credentials.username);
    }
  } finally {
    await catalog?.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
