import test from 'node:test';
import assert from 'node:assert/strict';
import { AsyncResourceScope, withAsyncResourceScope } from '../../src/utils/async-resource-scope.js';

test('async resource scope disposes in reverse order and awaits cleanup', async () => {
  const events = [];

  await withAsyncResourceScope(async (scope) => {
    scope.defer(async () => {
      await Promise.resolve();
      events.push('first');
    });
    scope.defer(() => events.push('second'));
  });

  assert.deepEqual(events, ['second', 'first']);
});

test('async resource scope does not dispose a resource whose ownership was transferred', async () => {
  const scope = new AsyncResourceScope();
  let closeCount = 0;
  const token = scope.defer(async () => {
    closeCount += 1;
  });

  scope.release(token);
  assert.deepEqual(await scope.disposeAsync(), []);
  assert.equal(closeCount, 0);
});

test('async resource scope attempts every disposer and preserves the operation error', async () => {
  const operationError = new Error('migration failed');
  const cleanupError = new Error('catalog close failed');
  const events = [];

  await assert.rejects(
    withAsyncResourceScope(async (scope) => {
      scope.defer(() => {
        events.push('first');
      });
      scope.defer(() => {
        events.push('second');
        throw cleanupError;
      });
      throw operationError;
    }),
    (error) => {
      assert.equal(error, operationError);
      assert.deepEqual(error.cleanupErrors, [cleanupError]);
      return true;
    }
  );

  assert.deepEqual(events, ['second', 'first']);
});

test('async resource scope reports cleanup failures when the operation succeeds', async () => {
  const cleanupError = new Error('close failed');

  await assert.rejects(
    withAsyncResourceScope(async (scope) => {
      scope.defer(() => {
        throw cleanupError;
      });
      return 'result';
    }),
    (error) => error === cleanupError
  );
});
