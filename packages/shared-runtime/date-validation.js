import { HttpError } from './http-error.js';

/**
 * Parse a calendar date or ISO-8601 timestamp into canonical UTC ISO format.
 * This shared-runtime helper deliberately does not depend on Books domain code.
 */
export function validateDate(dateStr) {
  if (typeof dateStr !== 'string' || !dateStr.trim()) {
    throw new HttpError('Date must be in YYYY-MM-DD or ISO-8601 UTC format.');
  }

  const trimmed = dateStr.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const [year, month, day] = trimmed.split('-').map(Number);
    const parsed = new Date(Date.UTC(year, month - 1, day));
    if (
      parsed.getUTCFullYear() !== year ||
      parsed.getUTCMonth() !== month - 1 ||
      parsed.getUTCDate() !== day
    ) {
      throw new HttpError(`Invalid calendar date "${dateStr}".`);
    }
    return parsed.toISOString();
  }

  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(trimmed)) {
    const parsed = new Date(trimmed);
    if (Number.isNaN(parsed.getTime())) {
      throw new HttpError(`Invalid date/time "${dateStr}".`);
    }
    return parsed.toISOString();
  }

  throw new HttpError('Date must be in YYYY-MM-DD or ISO-8601 UTC format.');
}
