import test from 'node:test';
import assert from 'node:assert/strict';
import { HttpError, normalizeHttpError, validateDate } from '../../../packages/shared-runtime/index.js';
import { stripFilePathsFromText } from '../../../src/middleware/logger.js';

test('HttpError exposes the neutral HTTP response contract without Books dependencies', () => {
  const details = { field: 'amount' };
  const validationErrors = [{ path: 'amount', code: 'INVALID' }];
  const error = new HttpError('Invalid amount.', 422, 'INVALID_AMOUNT', details, validationErrors);

  assert.ok(error instanceof Error);
  assert.equal(error.name, 'HttpError');
  assert.equal(error.message, 'Invalid amount.');
  assert.equal(error.status, 422);
  assert.equal(error.code, 'INVALID_AMOUNT');
  assert.equal(error.details, details);
  assert.equal(error.validationErrors, validationErrors);
  assert.deepEqual(normalizeHttpError(error), {
    status: 422,
    code: 'INVALID_AMOUNT',
    message: 'Invalid amount.',
    details,
    validationErrors,
  });
});

test('HttpError preserves every supported HTTP status and supplies a deterministic fallback code', () => {
  for (const status of [400, 401, 403, 404, 409, 422, 500]) {
    const normalized = normalizeHttpError(new HttpError('Boundary error.', status));
    assert.deepEqual(normalized, {
      status,
      code: `HTTP_${status}`,
      message: 'Boundary error.',
    });
  }
});

test('normaliseHttpError sanitises messages while preserving structured detail fields', () => {
  const details = { field: 'amount' };
  const validationErrors = [{ path: 'amount', code: 'INVALID' }];
  const normalized = normalizeHttpError(
    new HttpError('Invalid input at /Users/example/private/app.js:42', 422, 'INVALID_INPUT', details, validationErrors),
    { sanitizeMessage: stripFilePathsFromText },
  );

  assert.equal(normalized.message, 'Invalid input at [redacted-path]:42');
  assert.equal(normalized.details, details);
  assert.equal(normalized.validationErrors, validationErrors);
});

test('shared validateDate preserves calendar and ISO timestamp normalisation', () => {
  assert.equal(validateDate('2026-12-30'), '2026-12-30T00:00:00.000Z');
  assert.equal(validateDate('2026-12-30T10:30:00+11:00'), '2026-12-29T23:30:00.000Z');
  assert.throws(() => validateDate('2026-02-30'), (error) => (
    error instanceof HttpError && error.status === 400 && /Invalid calendar date/.test(error.message)
  ));
  assert.throws(() => validateDate('not-a-date'), (error) => (
    error instanceof HttpError && error.status === 400
  ));
});

test('all non-Books consumers in #1136 are independent of Books LedgerError', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const root = path.resolve(import.meta.dirname, '../../..');
  const consumers = [
    'apps/leasing/service.js',
    'apps/leasing/enterprise-service.js',
    'apps/leasing/novated-opening.js',
    'apps/leasing/operational-tools.js',
    'apps/loans/covenant-engine.js',
    'apps/loans/hedge-and-collateral.js',
    'apps/loans/valuation-and-tax-tools.js',
    'apps/loans/facility-document-vault.js',
    'apps/loans/benchmark-and-period-batch.js',
    'apps/loans/loan-audit-service.js',
    'apps/payroll/payroll-service.js',
    'apps/payroll/accounting-configuration.js',
    'apps/payroll/calculation-batch-service.js',
    'apps/payroll/obligation-subledger.js',
    'apps/payroll/run-lifecycle-service.js',
    'apps/stock/inventory-service.js',
    'src/models/erp/erp-db.js',
  ];

  for (const relPath of consumers) {
    const source = fs.readFileSync(path.join(root, relPath), 'utf8');
    assert.doesNotMatch(source, /\bLedgerError\b/, relPath + ' must not depend on Books LedgerError');
    assert.match(source, /\bHttpError\b/, relPath + ' must use the neutral HTTP error contract');
  }
});

test('main and standalone Leasing handlers preserve structured error fields structurally', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const root = path.resolve(import.meta.dirname, '../../..');
  const mainApp = fs.readFileSync(path.join(root, 'src/app.js'), 'utf8');
  const leasingApp = fs.readFileSync(path.join(root, 'apps/leasing/app.js'), 'utf8');

  assert.match(mainApp, /Array\.isArray\(err\.validationErrors\)/);
  assert.match(mainApp, /err\.details !== undefined/);
  assert.match(mainApp, /normalizeHttpError\(err, \{ sanitizeMessage \}\)/);
  assert.match(mainApp, /detailsField/);
  assert.match(mainApp, /validationErrorsField/);
  assert.match(mainApp, /stripFilePathsFromText\(String\(msg\)\)/);
  assert.match(leasingApp, /normalizeHttpError\(err\)/);
  assert.match(leasingApp, /detailsField/);
  assert.match(leasingApp, /validationErrorsField/);
  assert.doesNotMatch(leasingApp, /instanceof\s+HttpError/);
});
