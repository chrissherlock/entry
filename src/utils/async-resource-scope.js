/**
 * A small async-disposal stack for deterministic cleanup without requiring
 * the runtime's native `using` / `AsyncDisposableStack` support.
 *
 * Register cleanup immediately after acquiring a resource. Entries are
 * disposed in reverse registration order. A released entry transfers ownership
 * to the caller and is not disposed when the scope exits.
 */
export class AsyncResourceScope {
  #entries = [];
  #disposed = false;

  defer(disposer) {
    if (this.#disposed) {
      throw new Error('Cannot register a resource after its scope has been disposed.');
    }
    if (typeof disposer !== 'function') {
      throw new TypeError('Resource disposer must be a function.');
    }

    const entry = { disposer, active: true };
    this.#entries.push(entry);
    return entry;
  }

  release(entry) {
    if (this.#disposed) {
      throw new Error('Cannot transfer a resource after its scope has been disposed.');
    }
    if (!this.#entries.includes(entry) || !entry.active) {
      throw new Error('Resource is not owned by this scope.');
    }
    entry.active = false;
  }

  async disposeAsync() {
    if (this.#disposed) return [];
    this.#disposed = true;

    const errors = [];
    for (const entry of this.#entries.reverse()) {
      if (!entry.active) continue;
      entry.active = false;
      try {
        await entry.disposer();
      } catch (error) {
        errors.push(error);
      }
    }
    this.#entries.length = 0;
    return errors;
  }
}

/**
 * Runs an operation inside an async resource scope. Cleanup always runs.
 * If the operation fails, its original error is rethrown; cleanup failures
 * are attached as `cleanupErrors` so they do not mask the root cause.
 */
export async function withAsyncResourceScope(operation) {
  if (typeof operation !== 'function') {
    throw new TypeError('Resource-scope operation must be a function.');
  }

  const scope = new AsyncResourceScope();
  let result;
  let operationError;
  let operationFailed = false;

  try {
    result = await operation(scope);
  } catch (error) {
    operationFailed = true;
    operationError = error;
  }

  const cleanupErrors = await scope.disposeAsync();
  if (operationFailed) {
    if (cleanupErrors.length && operationError && typeof operationError === 'object') {
      try {
        Object.defineProperty(operationError, 'cleanupErrors', {
          value: cleanupErrors,
          configurable: true,
        });
      } catch {
        // Preserve the original thrown value even if it cannot be annotated.
      }
    } else if (cleanupErrors.length) {
      throw new AggregateError([operationError, ...cleanupErrors], 'Operation and resource cleanup failed.', {
        cause: operationError,
      });
    }
    throw operationError;
  }

  if (cleanupErrors.length === 1) throw cleanupErrors[0];
  if (cleanupErrors.length > 1) {
    throw new AggregateError(cleanupErrors, 'Multiple resource cleanup operations failed.');
  }
  return result;
}
