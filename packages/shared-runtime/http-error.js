/**
 * Transport-neutral error contract for non-Books modules and shared services.
 * Domain ownership stays with the module that raises the error; this class only
 * carries the stable HTTP boundary fields consumed by application handlers.
 */
export class HttpError extends Error {
  constructor(message, status = 400, code = null, details = null, validationErrors = null) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    if (code) this.code = code;
    if (details !== null && details !== undefined) this.details = details;
    if (Array.isArray(validationErrors)) this.validationErrors = validationErrors;
  }
}

/**
 * Normalise an arbitrary status-bearing error for an HTTP boundary.
 * This is transport-only: it does not infer business meaning or require class identity.
 */
export function normalizeHttpError(error, { sanitizeMessage } = {}) {
  const status = Number.isInteger(error?.status) && error.status >= 400 && error.status < 600
    ? error.status
    : 500;
  const code = error?.code || `HTTP_${status}`;
  const rawMessage = String(error?.message || 'Unexpected error');
  const message = typeof sanitizeMessage === 'function' ? sanitizeMessage(rawMessage) : rawMessage;
  const normalized = { status, code, message };

  if (error?.details !== undefined && error.details !== null) {
    normalized.details = error.details;
  }
  if (Array.isArray(error?.validationErrors)) {
    normalized.validationErrors = error.validationErrors;
  }
  return normalized;
}
