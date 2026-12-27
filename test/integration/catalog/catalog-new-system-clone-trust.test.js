import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { createTestCatalog as createCatalog } from '../../helpers/catalog-identity.js';
import { auditCatalogStorageTargets } from '../../../scripts/catalog-storage-trust.mjs';
import { openLeasingDatabase } from '../../../apps/leasing/db.js';

function trustedAuditor(dataDir, { failOnCall = 0, failure = null } = {}) {
  let calls = 0;
  return {
    get calls() {
      return calls;
    },
    dataDir,
    auditTargets(targets, { optionalTargets = [] } = {}) {
      calls += 1;
      if (failOnCall === calls) throw failure;
      return auditCatalogStorageTargets({
        dataDir,
        targets,
        optionalTargets,
        inspectObject: () => Object.freeze({ verified: true }),
      });
    },
  };
}

test('mandatory-trust createSystem refuses root-audit failure before creating tenant destinations', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-create-system-root-audit-')));
  let catalog = null;
  const unsafe = new Error('untrusted DATA_DIR before createSystem');
  const previousUmask = process.umask();
  try {
    const auditor = trustedAuditor(dataDir);
    catalog = createCatalog(dataDir, { skipAutoSeed: true, requireStorageTrust: true, storageTrustAuditor: auditor });
    auditor.auditTargets = (targets, options) => {
      if (auditor.calls >= 1) throw unsafe;
      return auditCatalogStorageTargets({
        dataDir,
        targets,
        optionalTargets: options?.optionalTargets || [],
        inspectObject: () => Object.freeze({ verified: true }),
      });
    };
    assert.throws(
      () => catalog.createSystem({ name: 'Audit Refused', provisionModulesNow: false }),
      (error) => error === unsafe
    );
    assert.deepEqual(fs.readdirSync(catalog.systemsDir), []);
  } finally {
    await catalog?.closeAll();
    process.umask(previousUmask);
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('mandatory-trust createSystem preserves a stale destination instead of adopting it', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-create-system-collision-')));
  let catalog = null;
  const previousUmask = process.umask();
  try {
    const auditor = trustedAuditor(dataDir);
    catalog = createCatalog(dataDir, { skipAutoSeed: true, requireStorageTrust: true, storageTrustAuditor: auditor });
    const staleDir = path.join(catalog.systemsDir, 'stale-system', 'attachments');
    fs.mkdirSync(staleDir, { recursive: true, mode: 0o700 });
    const sentinel = path.join(staleDir, 'operator-data.txt');
    fs.writeFileSync(sentinel, 'must-survive');
    assert.throws(
      () => catalog.createSystem({ name: 'Stale System', provisionModulesNow: false }),
      /New system creation destination already exists/
    );
    assert.equal(fs.readFileSync(sentinel, 'utf8'), 'must-survive');
    assert.deepEqual(fs.readdirSync(path.join(catalog.systemsDir, 'stale-system')), ['attachments']);
  } finally {
    await catalog?.closeAll();
    process.umask(previousUmask);
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('mandatory-trust full-data clone refuses root-audit failure without creating clone destinations', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-clone-root-audit-')));
  let catalog = null;
  const unsafe = new Error('untrusted DATA_DIR before clone');
  const previousUmask = process.umask();
  let rejectNextAudit = false;
  try {
    const auditor = {
      dataDir,
      auditTargets(targets, { optionalTargets = [] } = {}) {
        if (rejectNextAudit) throw unsafe;
        return auditCatalogStorageTargets({
          dataDir,
          targets,
          optionalTargets,
          inspectObject: () => Object.freeze({ verified: true }),
        });
      },
    };
    catalog = createCatalog(dataDir, { skipAutoSeed: true, requireStorageTrust: true, storageTrustAuditor: auditor });
    const source = catalog.createSystem({ name: 'Clone Source', provisionModulesNow: false });
    rejectNextAudit = true;
    assert.throws(
      () => catalog.cloneSystem(source.id, {
        name: 'Clone Refused',
        environment: 'dev',
        cloneMode: 'deidentified',
        devAdminUsername: 'test-bootstrap-operator',
        devPassword: 'CloneDevPassword123',
      }),
      (error) => error === unsafe
    );
    assert.equal(fs.existsSync(path.join(catalog.systemsDir, 'clone-refused')), false);
    assert.equal(catalog.listSystems({ includeArchived: true }).length, 1);
  } finally {
    await catalog?.closeAll();
    process.umask(previousUmask);
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('mandatory-trust full-data clone preserves stale destination content', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-clone-collision-')));
  let catalog = null;
  const previousUmask = process.umask();
  try {
    const auditor = trustedAuditor(dataDir);
    catalog = createCatalog(dataDir, { skipAutoSeed: true, requireStorageTrust: true, storageTrustAuditor: auditor });
    const source = catalog.createSystem({ name: 'Clone Source', provisionModulesNow: false });
    const staleDir = path.join(catalog.systemsDir, 'clone-collision', 'attachments');
    fs.mkdirSync(staleDir, { recursive: true, mode: 0o700 });
    const sentinel = path.join(staleDir, 'operator-data.txt');
    fs.writeFileSync(sentinel, 'must-survive');
    assert.throws(
      () => catalog.cloneSystem(source.id, {
        name: 'Clone Collision',
        environment: 'dev',
        cloneMode: 'deidentified',
        devAdminUsername: 'test-bootstrap-operator',
        devPassword: 'CloneDevPassword123',
      }),
      /Full-data clone destination already exists/
    );
    assert.equal(fs.readFileSync(sentinel, 'utf8'), 'must-survive');
    assert.equal(catalog.listSystems({ includeArchived: true }).length, 1);
  } finally {
    await catalog?.closeAll();
    process.umask(previousUmask);
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('mandatory-trust full-data clone creates a new isolated target successfully', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-clone-success-')));
  let catalog = null;
  const previousUmask = process.umask();
  try {
    const auditor = trustedAuditor(dataDir);
    catalog = createCatalog(dataDir, { skipAutoSeed: true, requireStorageTrust: true, storageTrustAuditor: auditor });
    const source = catalog.createSystem({ name: 'Trusted Clone Source', provisionModulesNow: false });
    assert.equal(fs.statSync(path.join(dataDir, source.erpDbFilename)).isFile(), true,
      'new system creation must reserve and initialize its ERP database');
    const sourceAttachments = path.join(catalog.systemsDir, source.attachmentsDirname);
    const attachmentBytes = Buffer.from('trusted-full-unmasked-clone-attachment');
    fs.writeFileSync(path.join(sourceAttachments, 'source-receipt.bin'), attachmentBytes);
    const cloned = catalog.cloneSystem(source.id, {
      name: 'Trusted Clone Target',
      environment: 'dev',
      cloneMode: 'deidentified',
      devAdminUsername: 'test-bootstrap-operator',
      devPassword: 'CloneDevPassword123',
    });
    assert.equal(cloned.system.name, 'Trusted Clone Target');
    assert.equal(fs.statSync(path.join(catalog.systemsDir, cloned.system.slug)).isDirectory(), true);
    assert.equal(fs.existsSync(path.join(catalog.systemsDir, cloned.system.slug, 'attachments')), true);
    assert.equal(fs.existsSync(path.join(catalog.systemsDir, cloned.system.slug, 'attachments', 'source-receipt.bin')), false,
      'de-identified clones must not copy source attachments');

    const fullClone = catalog.cloneSystem(source.id, {
      name: 'Trusted Full Clone Target',
      environment: 'test',
      cloneMode: 'full_unmasked',
      confirmUnmaskedData: true,
      devAdminUsername: 'test-bootstrap-operator',
      devPassword: 'FreshTrustedBootstrapPassword123!',
    });
    assert.equal(fullClone.cloneMode, 'full_unmasked');
    assert.equal(fs.statSync(path.join(dataDir, fullClone.system.erpDbFilename)).isFile(), true,
      'full-data cloning must reserve and initialize its ERP database');
    assert.notEqual(fullClone.system.erpGuid, source.erpGuid,
      'clone-as-new must allocate a fresh canonical ERP identity');
    const sourceErp = new DatabaseSync(path.join(dataDir, source.erpDbFilename), { readOnly: true });
    const clonedErp = new DatabaseSync(path.join(dataDir, fullClone.system.erpDbFilename), { readOnly: true });
    try {
      assert.equal(sourceErp.prepare('SELECT erp_guid FROM erp_metadata WHERE id = 1').get().erp_guid, source.erpGuid);
      assert.equal(clonedErp.prepare('SELECT erp_guid FROM erp_metadata WHERE id = 1').get().erp_guid, fullClone.system.erpGuid,
        'the new ERP store must be initialised with the fresh Catalog identity, not the source identity');
    } finally {
      sourceErp.close();
      clonedErp.close();
    }
    assert.deepEqual(
      fs.readFileSync(path.join(catalog.systemsDir, fullClone.system.slug, 'attachments', 'source-receipt.bin')),
      attachmentBytes
    );
    assert.equal(catalog.listSystems({ includeArchived: true }).length, 3);
  } finally {
    await catalog?.closeAll();
    process.umask(previousUmask);
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});


test('mandatory-trust createSystem refuses stale satellite database destinations before creating a system', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-create-system-module-collision-')));
  let catalog = null;
  const previousUmask = process.umask();
  try {
    const auditor = trustedAuditor(dataDir);
    catalog = createCatalog(dataDir, { skipAutoSeed: true, requireStorageTrust: true, storageTrustAuditor: auditor });
    const moduleDir = path.join(dataDir, 'apps', 'leasing');
    fs.mkdirSync(moduleDir, { recursive: true, mode: 0o700 });
    const sentinel = path.join(moduleDir, 'stale-module.db');
    fs.writeFileSync(sentinel, 'must-survive');
    assert.throws(
      () => catalog.createSystem({ name: 'Stale Module', provisionModulesNow: true }),
      /New system creation destination already exists/
    );
    assert.equal(fs.readFileSync(sentinel, 'utf8'), 'must-survive');
    assert.equal(catalog.getSystemBySlug('stale-module'), null);
  } finally {
    await catalog?.closeAll();
    process.umask(previousUmask);
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('mandatory-trust module provisioning audits before creating satellite database destinations', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-module-provision-audit-')));
  let catalog = null;
  const unsafe = new Error('untrusted DATA_DIR before satellite module provisioning');
  const previousUmask = process.umask();
  try {
    const auditor = trustedAuditor(dataDir);
    catalog = createCatalog(dataDir, { skipAutoSeed: true, requireStorageTrust: true, storageTrustAuditor: auditor });
    const source = catalog.createSystem({ name: 'Module Provision Source', provisionModulesNow: false });
    const modulePath = path.join(dataDir, 'apps', 'leasing', source.slug + '.db');
    auditor.auditTargets = () => { throw unsafe; };
    assert.throws(
      () => catalog.provisionErpModules(source.id, ['leases']),
      (error) => error === unsafe
    );
    assert.equal(fs.existsSync(modulePath), false);
  } finally {
    await catalog?.closeAll();
    process.umask(previousUmask);
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('mandatory-trust module provisioning exclusively creates a missing satellite database', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-module-provision-success-')));
  let catalog = null;
  const previousUmask = process.umask();
  try {
    const auditor = trustedAuditor(dataDir);
    catalog = createCatalog(dataDir, { skipAutoSeed: true, requireStorageTrust: true, storageTrustAuditor: auditor });
    const source = catalog.createSystem({ name: 'Module Provision Success', provisionModulesNow: false });
    const modulePath = path.join(dataDir, 'apps', 'leasing', source.slug + '.db');
    const result = catalog.provisionErpModules(source.id, ['leases']);
    assert.equal(fs.statSync(modulePath).isFile(), true);
    assert.equal(result.modules.find((module) => module.moduleType === 'leases').provisioned, true);
    const leasingDb = openLeasingDatabase(modulePath);
    try {
      leasingDb.prepare(
        "INSERT INTO novated_packaging_profiles (entity_id, ledger_id, employee_name, employer_name, provider_name, account_reference, pay_frequency) VALUES ('default', 1, 'Provisioned employee', 'Provisioned employer', 'FleetCo', 'PROVISION-KEEP-001', 'FORTNIGHTLY')"
      ).run();
    } finally {
      leasingDb.close();
    }
    const repeated = catalog.provisionErpModules(source.id, ['leases']);
    assert.equal(repeated.modules.find((module) => module.moduleType === 'leases').provisioned, true);
    const verifyDb = openLeasingDatabase(modulePath);
    try {
      assert.equal(
        verifyDb.prepare("SELECT employee_name FROM novated_packaging_profiles WHERE account_reference = 'PROVISION-KEEP-001'").get().employee_name,
        'Provisioned employee'
      );
    } finally {
      verifyDb.close();
    }
  } finally {
    await catalog?.closeAll();
    process.umask(previousUmask);
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});


test('module provisioning preflight rolls back earlier reservations when a later target is not a regular file', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-module-provision-partial-preflight-')));
  let catalog = null;
  const previousUmask = process.umask();
  try {
    const auditor = trustedAuditor(dataDir);
    catalog = createCatalog(dataDir, { skipAutoSeed: true, requireStorageTrust: true, storageTrustAuditor: auditor });
    const source = catalog.createSystem({ name: 'Module Partial Preflight', provisionModulesNow: false });
    const invalidTarget = path.join(dataDir, 'apps', 'loans', source.slug + '.db');
    fs.mkdirSync(invalidTarget, { recursive: true, mode: 0o700 });
    const firstTarget = path.join(dataDir, 'apps', 'leasing', source.slug + '.db');
    assert.throws(
      () => catalog.provisionErpModules(source.id, ['leases', 'loans']),
      /not a regular non-symlink file/
    );
    assert.equal(fs.existsSync(firstTarget), false);
    assert.equal(fs.existsSync(path.dirname(firstTarget)), false,
      'the earlier empty module directory should be rolled back when the later target fails preflight');
    assert.equal(fs.statSync(invalidTarget).isDirectory(), true);
  } finally {
    await catalog?.closeAll();
    process.umask(previousUmask);
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});


test('mandatory-trust getSystemContext refuses to recreate a missing Books database', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-missing-books-context-')));
  let catalog = null;
  const previousUmask = process.umask();
  try {
    const auditor = trustedAuditor(dataDir);
    catalog = createCatalog(dataDir, { skipAutoSeed: true, requireStorageTrust: true, storageTrustAuditor: auditor });
    const source = catalog.createSystem({ name: 'Missing Books Context', provisionModulesNow: false });
    catalog.closeSystemContext(source.slug);
    const booksPath = path.join(dataDir, 'systems', source.dbFilename);
    fs.rmSync(booksPath, { force: true });
    assert.throws(
      () => catalog.getSystemContext(source.slug),
      /Books database is missing; refusing to create or adopt a replacement/
    );
    assert.equal(fs.existsSync(booksPath), false);
  } finally {
    await catalog?.closeAll();
    process.umask(previousUmask);
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});


test('mandatory-trust getSystemContext audits before opening Books or creating sidecars', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-context-root-audit-')));
  let catalog = null;
  const unsafe = new Error('untrusted DATA_DIR before lazy context open');
  const previousUmask = process.umask();
  try {
    const auditor = trustedAuditor(dataDir);
    catalog = createCatalog(dataDir, { skipAutoSeed: true, requireStorageTrust: true, storageTrustAuditor: auditor });
    const source = catalog.createSystem({ name: 'Context Audit Refusal', provisionModulesNow: false });
    catalog.closeSystemContext(source.slug);
    const booksPath = path.join(dataDir, 'systems', source.dbFilename);
    const walPath = booksPath + '-wal';
    const shmPath = booksPath + '-shm';
    fs.rmSync(walPath, { force: true });
    fs.rmSync(shmPath, { force: true });
    auditor.auditTargets = () => { throw unsafe; };
    assert.throws(() => catalog.getSystemContext(source.slug), (error) => error === unsafe);
    assert.equal(fs.existsSync(booksPath), true);
    assert.equal(fs.existsSync(walPath), false);
    assert.equal(fs.existsSync(shmPath), false);
  } finally {
    await catalog?.closeAll();
    process.umask(previousUmask);
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});


test('mandatory-trust Catalog startup refuses to overwrite an existing first-run setup token', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-setup-token-collision-')));
  const previousUmask = process.umask();
  let catalog = null;
  try {
    const tokenPath = path.join(dataDir, '.first-run-setup-token');
    fs.writeFileSync(tokenPath, 'operator-owned-token');
    catalog = createCatalog(dataDir, {
      skipAutoSeed: true,
      requireStorageTrust: true,
      storageTrustAuditor: {
        dataDir,
        auditTargets(targets, { optionalTargets = [] } = {}) {
          return auditCatalogStorageTargets({
            dataDir,
            targets,
            optionalTargets,
            inspectObject: () => Object.freeze({ verified: true }),
          });
        },
      },
    });
    assert.throws(
      () => catalog.ensureDefaultCatalogAdmin(),
      /First-run setup token file permissions are not private|First-run setup token destination already exists; refusing to overwrite/
    );
    assert.equal(fs.readFileSync(tokenPath, 'utf8'), 'operator-owned-token');
  } finally {
    await catalog?.closeAll();
    process.umask(previousUmask);
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});



test('mandatory-trust first-run setup refuses to unlink a replaced setup-token symlink', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-setup-token-unlink-race-')));
  const externalDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-setup-token-external-')));
  let catalog = null;
  const previousUmask = process.umask();
  try {
    const setupToken = 'KnownFirstRunSetupToken-2026';
    catalog = createCatalog(dataDir, {
      skipAutoSeed: true,
      setupToken,
      requireStorageTrust: true,
      storageTrustAuditor: {
        dataDir,
        auditTargets(targets, { optionalTargets = [] } = {}) {
          return auditCatalogStorageTargets({
            dataDir,
            targets,
            optionalTargets,
            inspectObject: () => Object.freeze({ verified: true }),
          });
        },
      },
    });
    catalog.ensureDefaultCatalogAdmin();
    const tokenPath = path.join(dataDir, '.first-run-setup-token');
    const externalSentinel = path.join(externalDir, 'operator-secret.txt');
    fs.writeFileSync(externalSentinel, 'must-survive');
    fs.rmSync(tokenPath, { force: true });
    fs.symlinkSync(externalSentinel, tokenPath);

    assert.throws(
      () => catalog.completeFirstRunSetup({
        setupToken,
        username: 'firstadmin',
        displayName: 'First Admin',
        password: 'VeryStrongSetupPassword!2026',
      }),
      /First-run setup token path changed to an unsafe filesystem object/
    );
    assert.equal(fs.readFileSync(externalSentinel, 'utf8'), 'must-survive');
    assert.equal(fs.lstatSync(tokenPath).isSymbolicLink(), true);
  } finally {
    await catalog?.closeAll();
    process.umask(previousUmask);
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(externalDir, { recursive: true, force: true });
  }
});


test('mandatory-trust createSystem refuses stale Books database and sidecar destinations without overwriting them', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-create-system-books-collision-')));
  let catalog = null;
  const previousUmask = process.umask();
  try {
    const auditor = trustedAuditor(dataDir);
    catalog = createCatalog(dataDir, { skipAutoSeed: true, requireStorageTrust: true, storageTrustAuditor: auditor });
    for (const collision of [
      { name: 'Books File Collision', slug: 'books-file-collision', filename: 'books-file-collision.db' },
      { name: 'Books WAL Collision', slug: 'books-wal-collision', filename: 'books-wal-collision.db-wal' },
    ]) {
      const target = path.join(catalog.systemsDir, collision.filename);
      fs.writeFileSync(target, 'operator-owned-destination');
      assert.throws(
        () => catalog.createSystem({ name: collision.name, provisionModulesNow: false }),
        /New system creation destination already exists/
      );
      assert.equal(fs.readFileSync(target, 'utf8'), 'operator-owned-destination');
      assert.equal(catalog.getSystemBySlug(collision.slug), null);
    }
  } finally {
    await catalog?.closeAll();
    process.umask(previousUmask);
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});


test('mandatory-trust createSystem late failure rolls back only attempt-owned paths and preserves operator data', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-create-system-owned-rollback-')));
  let catalog = null;
  const previousUmask = process.umask();
  try {
    const auditor = trustedAuditor(dataDir);
    catalog = createCatalog(dataDir, { skipAutoSeed: true, requireStorageTrust: true, storageTrustAuditor: auditor });

    const sharedModuleDir = path.join(dataDir, 'apps', 'leasing');
    fs.mkdirSync(sharedModuleDir, { recursive: true, mode: 0o700 });
    const operatorSentinel = path.join(sharedModuleDir, 'operator-owned.db');
    fs.writeFileSync(operatorSentinel, 'must-survive');

    assert.throws(() => catalog.createSystem({
      name: 'Late Failure Rollback',
      provisionModulesNow: false,
      accounts: [
        { code: '998001', name: 'First duplicate account', type: 'asset' },
        { code: '998001', name: 'Second duplicate account', type: 'asset' },
      ],
    }));

    assert.equal(catalog.getSystemBySlug('late-failure-rollback'), null);
    assert.equal(fs.existsSync(path.join(catalog.systemsDir, 'late-failure-rollback')), false);
    assert.equal(fs.existsSync(path.join(catalog.systemsDir, 'late-failure-rollback.db')), false);
    assert.equal(fs.existsSync(path.join(dataDir, 'erps')), false,
      'the ERP directory created by the failed attempt should be removed');
    assert.equal(fs.readFileSync(operatorSentinel, 'utf8'), 'must-survive');
    assert.deepEqual(fs.readdirSync(sharedModuleDir), ['operator-owned.db']);
  } finally {
    await catalog?.closeAll();
    process.umask(previousUmask);
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});


test('mandatory-trust module provisioning rejects non-regular existing Books, ERP, satellite and sidecar targets', async () => {
  const scenarios = [
    {
      label: 'Books database directory',
      mutate: ({ booksPath }) => {
        fs.rmSync(booksPath, { force: true });
        fs.mkdirSync(booksPath, { mode: 0o700 });
      },
    },
    {
      label: 'ERP database symlink',
      mutate: ({ erpPath, outsideFile }) => {
        fs.rmSync(erpPath, { force: true });
        fs.symlinkSync(outsideFile, erpPath);
      },
    },
    {
      label: 'satellite database directory',
      mutate: ({ dataDir, slug }) => {
        fs.mkdirSync(path.join(dataDir, 'apps', 'stock', slug + '.db'), { recursive: true, mode: 0o700 });
      },
    },
    {
      label: 'Books WAL sidecar symlink',
      mutate: ({ booksPath, outsideFile }) => {
        fs.symlinkSync(outsideFile, booksPath + '-wal');
      },
    },
  ];

  for (const scenario of scenarios) {
    const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-module-existing-object-')));
    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-module-existing-outside-'));
    let catalog = null;
    try {
      const auditor = trustedAuditor(dataDir);
      catalog = createCatalog(dataDir, { skipAutoSeed: true, requireStorageTrust: true, storageTrustAuditor: auditor });
      const source = catalog.createSystem({ name: 'Existing Object ' + scenario.label, provisionModulesNow: false });
      catalog.closeSystemContext(source.slug);
      const booksPath = path.join(dataDir, 'systems', source.dbFilename);
      const erpPath = path.join(dataDir, source.erpDbFilename);
      const outsideFile = path.join(outsideDir, 'operator-sentinel.txt');
      fs.writeFileSync(outsideFile, 'must-survive');
      scenario.mutate({ dataDir, slug: source.slug, booksPath, erpPath, outsideFile });

      assert.throws(
        () => catalog.provisionErpModules(source.id, ['stock']),
        /regular non-symlink file|symbolic link|unsupported filesystem object|untrusted/i,
        scenario.label
      );
      assert.equal(fs.readFileSync(outsideFile, 'utf8'), 'must-survive');
    } finally {
      await catalog?.closeAll();
      fs.rmSync(dataDir, { recursive: true, force: true });
      fs.rmSync(outsideDir, { recursive: true, force: true });
    }
  }
});


test('mandatory-trust module provisioning failure preserves a sidecar that appears after preflight', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-module-sidecar-owner-')));
  let catalog = null;
  const originalOpenSync = fs.openSync;
  const originalCloseSync = fs.closeSync;
  let reservedModuleFd = null;
  let injected = false;
  try {
    const auditor = trustedAuditor(dataDir);
    catalog = createCatalog(dataDir, { skipAutoSeed: true, requireStorageTrust: true, storageTrustAuditor: auditor });
    const source = catalog.createSystem({ name: 'Module Sidecar Ownership', provisionModulesNow: false });
    const moduleDir = path.join(dataDir, 'apps', 'leasing');
    const modulePath = path.join(moduleDir, source.slug + '.db');
    const sidecarPath = modulePath + '-wal';

    fs.openSync = (target, ...args) => {
      const fd = originalOpenSync(target, ...args);
      if (target === modulePath) reservedModuleFd = fd;
      return fd;
    };
    fs.closeSync = (fd) => {
      const result = originalCloseSync(fd);
      if (fd === reservedModuleFd) {
        reservedModuleFd = null;
        fs.writeFileSync(modulePath, 'not a SQLite database');
        fs.writeFileSync(sidecarPath, 'operator-owned-sidecar-created-after-preflight');
        injected = true;
      }
      return result;
    };

    assert.throws(
      () => catalog.provisionErpModules(source.id, ['leases']),
      /not a database|database disk image is malformed|SQLITE_NOTADB/i
    );
    assert.equal(injected, true);
    assert.equal(fs.existsSync(modulePath), false,
      'the exclusively reserved database created by this failed attempt should be rolled back');
    assert.equal(fs.readFileSync(sidecarPath, 'utf8'), 'operator-owned-sidecar-created-after-preflight');
    assert.equal(fs.existsSync(moduleDir), true,
      'the non-empty directory containing the operator-owned sidecar must not be removed');
  } finally {
    fs.openSync = originalOpenSync;
    fs.closeSync = originalCloseSync;
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});


test('mandatory-trust first-run setup token is audited and created exclusively with owner-only mode', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-setup-token-private-')));
  let catalog = null;
  const previousUmask = process.umask();
  try {
    const auditor = trustedAuditor(dataDir);
    catalog = createCatalog(dataDir, { skipAutoSeed: true, requireStorageTrust: true, storageTrustAuditor: auditor });
    catalog.ensureDefaultCatalogAdmin();
    const tokenPath = path.join(dataDir, '.first-run-setup-token');
    const stat = fs.lstatSync(tokenPath);
    assert.equal(stat.isFile(), true);
    assert.equal(stat.isSymbolicLink(), false);
    assert.equal(stat.mode & 0o777, 0o600);
    assert.ok(auditor.calls >= 2,
      'factory and setup-token write must both audit the complete DATA_DIR');
  } finally {
    await catalog?.closeAll();
    process.umask(previousUmask);
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
