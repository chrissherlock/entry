import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const REPO_ROOT = path.resolve(import.meta.dirname, '../../..');

function readRepoFile(relPath) {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
}

test('#920 AC-03.1: migrated satellite services consume transaction/time primitives from packages/shared-runtime instead of src/models/ledger/db.js', () => {
  const migratedServices = [
    'apps/projects/service.js',
    'apps/leasing/service.js',
    'apps/stock/inventory-service.js',
    'apps/payroll/payroll-service.js',
  ];

  for (const relPath of migratedServices) {
    const src = readRepoFile(relPath);
    assert.doesNotMatch(
      src,
      /import\s*\{[^}]*\b(withTransaction|runInTransaction|utcNowIso)\b[^}]*\}\s*from\s*['"][^'"]*src\/models\/ledger\/db\.js['"]/,
      `${relPath} must import transaction/time primitives from packages/shared-runtime, not src/models/ledger/db.js`
    );
    assert.match(
      src,
      /from\s*['"]\.\.\/\.\.\/packages\/shared-runtime\/index\.js['"]/,
      `${relPath} must import from packages/shared-runtime/index.js`
    );
  }
});

test('#920 AC-02.1: migrated Projects HTTP router contains zero direct SQL queries', () => {
  const src = readRepoFile('apps/projects/app.js');
  assert.doesNotMatch(src, /\.prepare\s*\(/, 'apps/projects/app.js must delegate SQL to service.js');
});

test('#920 AC-04.1: documented satellite service factories expose JSDoc contracts with @param, @returns, and @throws', () => {
  const factories = [
    { file: 'apps/projects/service.js', fn: 'createProjectsService' },
    { file: 'apps/leasing/service.js', fn: 'createLeasingService' },
    { file: 'apps/stock/inventory-service.js', fn: 'createInventory' },
    { file: 'apps/receivables/service.js', fn: 'createReceivablesService' },
    { file: 'apps/payroll/payroll-service.js', fn: 'createPayroll' },
  ];

  for (const { file, fn } of factories) {
    const src = readRepoFile(file);
    const re = new RegExp(`/\\*\\*[\\s\\S]*?\\*/\\s*export function ${fn}\\b`);
    const match = src.match(re);
    assert.ok(match, `${file} must have an adjacent JSDoc block on export function ${fn}`);
    const jsdoc = match[0];
    assert.match(jsdoc, /@param\b/, `${file}:${fn} JSDoc must declare @param`);
    assert.match(jsdoc, /@returns\b/, `${file}:${fn} JSDoc must declare @returns`);
    assert.match(jsdoc, /@throws\b/, `${file}:${fn} JSDoc must declare @throws`);
  }
});


test('#1121 AC-04.1: satellite runtime consumers use shared-runtime for generic transaction/time/tracing primitives', () => {
  const runtimeConsumers = [
    'apps/receivables/service.js',
    'apps/receivables/app.js',
    'apps/payables/service.js',
    'apps/assets/service.js',
    'apps/investments/service.js',
    'apps/treasury/service.js',
    'apps/leasing/app.js',
    'apps/leasing/outbox-dispatcher.js',
    'apps/leasing/novated-opening.js',
    'apps/loans/loan-audit-service.js',
    'apps/loans/outbox-dispatcher.js',
    'apps/stock/consumables.js',
    'apps/stock/warehouse-engine.js',
    'apps/stock/inventory-service.js',
    'apps/projects/job-costing.js',
    'apps/projects/service.js',
    'apps/payroll/accounting-configuration.js',
    'apps/payroll/run-lifecycle-service.js',
    'apps/payroll/acknowledgement-dispatcher.js',
    'apps/payroll/calculation-batch-service.js',
    'apps/payroll/payroll-service.js',
    'apps/tax/service.js',
  ];

  const allowedLedgerDomainImports = new Map([
    ['apps/stock/inventory-service.js', ['normalizeUtcTimestamp']],
    ['apps/payroll/run-lifecycle-service.js', ['normalizeUtcTimestamp']],
  ]);

  for (const relPath of runtimeConsumers) {
    const src = readRepoFile(relPath);
    const ledgerImports = [...src.matchAll(
      /import\s*\{([^}]+)\}\s*from\s*['"][^'"]*src\/models\/ledger\/db\.js['"]/g
    )]
      .flatMap((match) =>
        match[1].split(',').map((name) => name.trim().replace(/\s+as\s+\w+$/, ''))
      )
      .filter(Boolean)
      .sort();
    const allowed = [...(allowedLedgerDomainImports.get(relPath) || [])].sort();

    assert.deepEqual(
      ledgerImports,
      allowed,
      `${relPath} may retain only its explicitly approved domain-specific ledger helper import`
    );
    assert.doesNotMatch(
      src,
      /from\s*['"][^'"]*src\/middleware\/request-tracing\.js['"]/,
      `${relPath} must use the shared-runtime tracing bridge, not the Books request-tracing module directly`
    );
    assert.match(
      src,
      /from\s*['"]\.\.\/\.\.\/packages\/shared-runtime\/index\.js['"]/,
      `${relPath} must consume its generic runtime/tracing contract from packages/shared-runtime`
    );
  }
});

test('#1121 AC-03.1: Books ledger DB compatibility facade delegates generic primitives to shared-runtime', () => {
  const src = readRepoFile('src/models/ledger/db.js');
  assert.match(
    src,
    /from\s*['"]\.\.\/\.\.\/\.\.\/packages\/shared-runtime\/index\.js['"]/,
    'Books DB module must import generic transaction/time primitives from shared-runtime'
  );
  assert.match(
    src,
    /export\s*\{\s*runInTransaction\s*,\s*withTransaction\s*,\s*utcNowIso\s*\}/,
    'Books DB module must preserve its public compatibility exports'
  );
  assert.doesNotMatch(
    src,
    /export function (runInTransaction|utcNowIso)\s*\(/,
    'Books DB module must not maintain duplicate generic primitive implementations'
  );
  assert.match(
    src,
    /import\s*\{\s*recordCurrentTraceEvent\s*\}\s*from\s*['"][^'"]*middleware\/request-tracing\.js['"]/,
    'Books DB module must preserve request-tracing bridge registration and core audit trace hooks'
  );
});


test('#1135 AC-03.1: platform Core/Catalog/ERP and middleware consumers use neutral shared-runtime primitives', () => {
  const consumers = [
    'src/models/core/audit.js',
    'src/models/core/governance.js',
    'src/models/core/idempotency.js',
    'src/models/core/membership-provisioning.js',
    'src/models/core/onboarding.js',
    'src/models/core/parties.js',
    'src/models/core/reference-data.js',
    'src/models/core/system-currency.js',
    'src/controllers/core.js',
    'src/models/catalog/deidentify.js',
    'src/models/erp/identity-verification-schema.js',
    'src/models/erp/erp-db.js',
    'src/models/erp/identity-verification.js',
    'src/middleware/logger.js',
    'src/middleware/idempotency.js',
  ];

  for (const relPath of consumers) {
    const src = readRepoFile(relPath);
    assert.doesNotMatch(
      src,
      /import\\s*\\{[^}]*\\b(utcNowIso|withTransaction|runInTransaction)\\b[^}]*\\}\\s*from\\s*['"][^'"]*models\\/ledger\\/db\\.js['"]/,
      `${relPath} must not obtain generic transaction/time primitives from the Books DB facade`
    );
    assert.match(
      src,
      /from\\s*['"][^'"]*packages\\/shared-runtime\\/index\\.js['"]/,
      `${relPath} must import neutral platform primitives from shared-runtime`
    );
  }

  const controller = readRepoFile('src/controllers/core.js');
  assert.doesNotMatch(
    controller,
    /import\\s*\\{[^}]*\\bformatCentsToDecimal\\b[^}]*\\}\\s*from\\s*['"][^'"]*accounting-helpers\\.js['"]/,
    'Core controller must not import the Books accounting formatter'
  );
  assert.match(
    controller,
    /import\\s*\\{[^}]*\\bformatMinorUnits\\b[^}]*\\}\\s*from\\s*['"][^'"]*packages\\/shared-runtime\\/index\\.js['"]/,
    'Core controller must use the neutral minor-unit formatter'
  );
  assert.doesNotMatch(controller, /formatCentsToDecimal\\s*\\(/);
});
