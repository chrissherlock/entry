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
