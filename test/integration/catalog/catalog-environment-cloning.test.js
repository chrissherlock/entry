import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTestCatalog as createCatalog } from '../../helpers/catalog-identity.js';

function assertActivePathGeneration(catalog, system) {
  assert.ok(system.pathGenerationId, 'new systems must expose their immutable path-generation ID');
  const generation = catalog.pathReservations.read({
    generationId: system.pathGenerationId,
    erpGuid: system.erpGuid,
  });
  assert.equal(generation.lifecycleState, 'active');
  assert.ok(generation.claims.length > 0);
  return generation;
}

test('DEV/TEST/PROD environments, default system selection, and De-Identified vs Structure-Only cloning', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-env-clone-'));
  let catalog = null;
  try {
    catalog = createCatalog(tmpDir);
    const prod = catalog.createSystem({
      name: 'Acme Pty Ltd',
      currency: 'AUD',
      environment: 'prod',
      provisionModulesNow: false,
      initialAdmin: {
        username: 'alice',
        givenName: 'Alice',
        familyName: 'Realname',
        password: 'RealProdPassword123',
        adminRole: 'admin',
      },
    });
    assert.equal(prod.environment, 'prod');
    assertActivePathGeneration(catalog, prod);

    // Seed PROD with an operational user, sensitive contact PII, a balanced journal entry, and an attachment metadata row
    const prodCtx = catalog.getSystemContext(prod.slug);
    const prodOp = prodCtx.auth.createUser({
      username: 'bob',
      givenName: 'Bob',
      familyName: 'Operator',
      password: 'OperatorPassword123',
      role: 'owner',
    });
    prodCtx.db
      .prepare(
        `INSERT INTO contacts (ledger_id, contact_type, name, email, phone, tax_id, address, notes, created_at)
         VALUES (1, 'vendor', 'Secret Supplier Pty Ltd', 'billing@secretsupplier.com.au', '+61 412 345 678', '51 824 753 556', '123 Real St Sydney', 'VIP', '2026-02-01T00:00:00Z')`
      )
      .run();
    const cash = prodCtx.ledger.listAccounts(1).find((a) => a.code === '1000');
    const equity = prodCtx.ledger.listAccounts(1).find((a) => a.type === 'equity');
    const je = prodCtx.ledger.createJournalEntry(
      {
        entryDate: '2026-02-01',
        description: 'Payment to Secret Supplier Pty Ltd (billing@secretsupplier.com.au)',
        lines: [
          { accountId: cash.id, debit: '2500.00', memo: 'Call +61 412 345 678' },
          { accountId: equity.id, credit: '2500.00' },
        ],
      },
      1,
      prodOp
    );
    prodCtx.db
      .prepare(
        `INSERT INTO entry_attachments (ledger_id, entry_id, filename, mime_type, size_bytes, sha256, storage_key, uploaded_by_username)
         VALUES (1, ?, 'secret-receipt.pdf', 'application/pdf', 1024, 'deadbeef', 'secret.pdf', 'alice')`
      )
      .run(je.id);

    // 1. De-Identified Data Clone into DEV
    const devClone = catalog.cloneSystem(prod.id, {
      name: 'Acme Pty Ltd (DEV)',
      environment: 'dev',
      cloneMode: 'deidentified',
      devPassword: 'SandboxDevPassword1',
    });
    assert.equal(devClone.system.environment, 'dev');
    const devGeneration = assertActivePathGeneration(catalog, devClone.system);
    assert.notEqual(devClone.system.pathGenerationId, prod.pathGenerationId);
    assert.notEqual(devClone.system.erpGuid, prod.erpGuid);
    assert.ok(devGeneration.claims.some((claim) => claim.relativePath === `apps/leasing/${devClone.system.slug}.db`));
    assert.equal(devClone.deidentifySummary.contactsScrubbed, 1);
    assert.equal(devClone.deidentifySummary.attachmentsStripped, 1);

    const devCtx = catalog.getSystemContext(devClone.system.slug);
    const devContacts = devCtx.db.prepare('SELECT name, email, phone, tax_id FROM contacts').all();
    assert.equal(devContacts[0].name, 'Vendor 001');
    assert.match(devContacts[0].email, /@redacted\.invalid$/);
    assert.equal(devContacts[0].phone, '');
    assert.equal(devContacts[0].tax_id, '');

    // Attachments stripped, sessions wiped, and PII scrubbed from journal entry text
    assert.equal(devCtx.db.prepare('SELECT COUNT(*) AS c FROM entry_attachments').get().c, 0);
    const devJe = devCtx.db.prepare('SELECT description FROM journal_entries WHERE id = ?').get(je.id);
    assert.ok(!devJe.description.includes('Secret Supplier'));
    assert.ok(!devJe.description.includes('billing@secretsupplier.com.au'));
    assert.ok(devJe.description.includes('Vendor 001'));

    // Trial Balance remains 100% balanced in the de-identified clone!
    const devLines = devCtx.db
      .prepare('SELECT SUM(debit_cents) AS dr, SUM(credit_cents) AS cr FROM journal_lines')
      .get();
    assert.equal(devLines.dr, 250000);
    assert.equal(devLines.cr, 250000);

    // 2. Structure-Only Clone into TEST (zero transactions, full CoA)
    const testClone = catalog.cloneSystem(prod.id, {
      name: 'Acme Pty Ltd (TEST)',
      environment: 'test',
      cloneMode: 'structure_only',
      devPassword: 'SandboxTestPassword1',
    });
    assert.equal(testClone.system.environment, 'test');
    assertActivePathGeneration(catalog, testClone.system);
    assert.notEqual(testClone.system.pathGenerationId, prod.pathGenerationId);
    const testCtx = catalog.getSystemContext(testClone.system.slug);
    assert.equal(testCtx.db.prepare('SELECT COUNT(*) AS c FROM journal_entries').get().c, 0);
    assert.equal(testCtx.db.prepare('SELECT COUNT(*) AS c FROM contacts').get().c, 0);
    assert.ok(testCtx.ledger.listAccounts(1).length >= prodCtx.ledger.listAccounts(1).length);

    // 3. A failed clone copy must roll back only its newly reserved generation.
    const outsideSentinel = path.join(tmpDir, 'outside-clone-sentinel.txt');
    fs.writeFileSync(outsideSentinel, 'must remain untouched');
    const sourceSymlink = path.join(tmpDir, 'systems', prod.attachmentsDirname, 'linked-outside.txt');
    fs.symlinkSync(outsideSentinel, sourceSymlink);
    assert.throws(
      () => catalog.cloneSystem(prod.id, {
        name: 'Acme Pty Ltd (SYMLINK FAIL)',
        environment: 'dev',
        cloneMode: 'full_unmasked',
        confirmUnmaskedData: true,
        devPassword: 'SandboxDevPassword1',
      }),
      /symbolic link/i,
    );
    assert.equal(fs.readFileSync(outsideSentinel, 'utf8'), 'must remain untouched');
    const failedCloneGenerationRow = catalog.catalogDb.prepare(
      'SELECT generation_id AS generationId, erp_guid AS erpGuid, lifecycle_state AS lifecycleState FROM catalog_path_generations ORDER BY rowid DESC LIMIT 1'
    ).get();
    assert.equal(failedCloneGenerationRow.lifecycleState, 'retired');
    const failedCloneGeneration = catalog.pathReservations.read({
      generationId: failedCloneGenerationRow.generationId,
      erpGuid: failedCloneGenerationRow.erpGuid,
    });
    assert.ok(failedCloneGeneration.claims.every((claim) => claim.state === 'released'));
    for (const claim of failedCloneGeneration.claims) {
      assert.equal(
        fs.existsSync(path.join(tmpDir, ...claim.relativePath.split('/'))),
        false,
        `failed clone must remove ${claim.relativePath}`,
      );
    }
    fs.unlinkSync(sourceSymlink);

    // 4. Default System selection
    catalog.setDefaultSystem(prod.id, 'admin');
    assert.equal(catalog.getDefaultSystemId(), prod.id);
    assert.equal(catalog.getSystemById(prod.id).isDefault, true);
    assert.equal(catalog.getSystemById(devClone.system.id).isDefault, false);
  } finally {
    await catalog?.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
