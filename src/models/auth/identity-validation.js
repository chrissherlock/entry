/**
 * Shared Books identity-field validation.
 *
 * Keep these rules in one dependency-light module so both ordinary account
 * creation and first-run administrator bootstrap enforce the same contract.
 */
export function validateUsername(username, ErrorType = Error) {
  const clean = typeof username === 'string' ? username.trim() : '';
  if (clean.length < 3 || clean.length > 80 || /\s/.test(clean)) {
    throw new ErrorType('Username must be 3–80 characters with no spaces.');
  }
  return clean;
}

export function validateEmail(email, ErrorType = Error) {
  const clean = typeof email === 'string' ? email.trim() : '';
  if (!clean) return '';
  if (clean.length > 120 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) {
    throw new ErrorType('Enter a valid email address (or leave blank).');
  }
  return clean;
}

export function validateNamePart(value, label, maxLen = 80, ErrorType = Error) {
  const clean = typeof value === 'string' ? value.trim() : '';
  if (clean.length > maxLen) {
    throw new ErrorType(`${label} must be ${maxLen} characters or fewer.`);
  }
  return clean;
}
