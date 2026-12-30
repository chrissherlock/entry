import test from 'node:test';
import assert from 'node:assert/strict';
import { HttpError, validateDate } from '../../../packages/shared-runtime/index.js';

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
