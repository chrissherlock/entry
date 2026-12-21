/**
 * Password strength and policy validation, enforcing length bounds,
 * username similarity checks, and weak-password rejection.
 */

const MAX_PASSWORD_LENGTH = 128;

const COMMON_WEAK_PASSWORDS = new Set([
  'password',
  '123456',
  '12345678',
  'qwerty',
  'letmein',
  'welcome',
  'changeme',
  'password123',
]);

/**
 * Returns true ONLY when Entry is explicitly running in development mode
 * (`NODE_ENV === 'development'`). Never enabled in production or test modes.
 */
export function isDevelopmentWeakPasswordMode() {
  return String(process.env.NODE_ENV || '').trim().toLowerCase() === 'development';
}

export function getEffectiveMinPasswordLength(defaultMin = 8) {
  return isDevelopmentWeakPasswordMode() ? 1 : Number(defaultMin || 8);
}

export function validatePasswordPolicy(
  password,
  {
    username = '',
    minLength = Number(process.env.ENTRY_MIN_PASSWORD_LENGTH || 8),
    rejectCommon = true,
    enforceStrict = false,
  } = {}
) {
  if (typeof password !== 'string' || password.length === 0) {
    return { valid: false, error: 'Password is required.' };
  }
  if (password.length > MAX_PASSWORD_LENGTH) {
    return {
      valid: false,
      error: `Password must be ${MAX_PASSWORD_LENGTH} characters or fewer.`,
    };
  }
  if (!enforceStrict && isDevelopmentWeakPasswordMode()) {
    return { valid: true, error: null };
  }
  if (password.length < minLength) {
    return {
      valid: false,
      error: `Password must be at least ${minLength} characters long.`,
    };
  }
  const normalized = password.trim().toLowerCase();
  if (username && normalized === String(username).trim().toLowerCase()) {
    return { valid: false, error: 'Password cannot match your username.' };
  }
  if (rejectCommon && COMMON_WEAK_PASSWORDS.has(normalized)) {
    return { valid: false, error: 'Choose a less predictable password.' };
  }
  return { valid: true, error: null };
}
