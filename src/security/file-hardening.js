/**
 * Input and path hardening helpers for filename sanitization, safe path
 * resolution, ZIP entry/bomb checks, CSV formula neutralization, bounded
 * text input validation, and safe `Content-Disposition` headers.
 */

import crypto from 'node:crypto';
import path from 'node:path';

export const DEFAULT_ZIP_LIMITS = Object.freeze({
  maxEntries: 1000,
  maxTotalUncompressedBytes: 250 * 1024 * 1024, // 250 MB
  maxCompressionRatio: 100,
});

export const DEFAULT_TEXT_PARSER_LIMITS = Object.freeze({
  maxBytes: 5 * 1024 * 1024, // 5 MB
  maxLines: 50_000,
});

function createValidationError(message) {
  const err = new Error(message);
  err.status = 400;
  return err;
}

export function sanitizeFilename(rawName, fallback = 'file') {
  const base = path.basename(String(rawName ?? '').replace(/\\/g, '/'));
  const cleaned = base
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/[<>:"/\\|?*]/g, '_')
    .replace(/^\.+/, '')
    .trim();

  if (!cleaned) {
    return fallback;
  }
  return cleaned.slice(0, 180);
}

/**
 * Canonicalises a Catalog-owned relative path into a deterministic,
 * cross-platform namespace identity. This is a lexical identity contract,
 * not a filesystem race-safety primitive.
 *
 * Display components use NFC. Comparison components use compatibility
 * normalization plus locale-independent Unicode upper/lower expansion. The
 * latter is intentionally conservative: it may reject some names that a
 * particular filesystem would distinguish, but it avoids platform-dependent
 * case and compatibility aliases.
 */
export function canonicalizeCatalogRelativePath(rawPath) {
  if (typeof rawPath !== 'string' || rawPath.length === 0 || !rawPath.trim()) {
    throw createValidationError('Catalog relative path is required.');
  }
  if (rawPath.includes('\\0')) {
    throw createValidationError('Catalog relative path contains an illegal null byte.');
  }

  // Reject ill-formed UTF-16 rather than allowing UTF-8 replacement characters
  // to collapse distinct caller inputs into the same persisted identity.
  for (let index = 0; index < rawPath.length; index += 1) {
    const code = rawPath.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = rawPath.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) {
        throw createValidationError('Catalog relative path contains invalid Unicode.');
      }
      index += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      throw createValidationError('Catalog relative path contains invalid Unicode.');
    }
  }

  const slashPath = rawPath.replace(/\\/g, '/');
  if (
    slashPath.startsWith('/') ||
    /^[a-zA-Z]:/.test(slashPath) ||
    slashPath.includes(':')
  ) {
    throw createValidationError('Catalog relative path must not be absolute or contain drive/ADS syntax.');
  }

  const rawComponents = slashPath.split('/');
  if (rawComponents.some((component) => !component || component === '.' || component === '..')) {
    throw createValidationError('Catalog relative path contains an empty or traversal component.');
  }

  const displayComponents = [];
  const comparisonComponents = [];
  for (const rawComponent of rawComponents) {
    if (/[\\p{Cc}\\p{Cf}<>:"|?*]/u.test(rawComponent)) {
      throw createValidationError('Catalog relative path contains an invalid component character.');
    }

    const display = rawComponent.normalize('NFC');
    const compatibility = rawComponent.normalize('NFKC');
    if (
      !display ||
      !compatibility ||
      display === '.' ||
      display === '..' ||
      compatibility === '.' ||
      compatibility === '..' ||
      /[\\/]/u.test(compatibility) ||
      /[\\p{Cc}\\p{Cf}<>:"|?*]/u.test(compatibility)
    ) {
      throw createValidationError('Catalog relative path contains an invalid normalized component.');
    }
    if (/[. ]$/u.test(compatibility)) {
      throw createValidationError('Catalog relative path components must not end in a dot or space.');
    }

    const comparison = compatibility.toUpperCase().toLowerCase().normalize('NFKC');
    const deviceStem = comparison.split('.')[0].replace(/[ .]+$/u, '');
    if (/^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])$/u.test(deviceStem)) {
      throw createValidationError('Catalog relative path contains a reserved Windows device name.');
    }

    displayComponents.push(display);
    comparisonComponents.push(comparison);
  }

  return Object.freeze({
    canonicalRelativePath: displayComponents.join('/'),
    comparisonPath: comparisonComponents.join('/'),
    components: Object.freeze(displayComponents),
    comparisonComponents: Object.freeze(comparisonComponents),
    componentDepth: displayComponents.length,
  });
}

/**
 * Derives the full-path key and every component-prefix fingerprint internally.
 * The Catalog's 32-byte secret is accepted as a 64-character hex string or
 * Buffer. The final prefix fingerprint intentionally equals comparisonKey,
 * matching the Catalog schema's full-path/prefix invariant.
 */
export function deriveCatalogPathFingerprints(rawPath, secret) {
  const canonical = canonicalizeCatalogRelativePath(rawPath);
  const key = Buffer.isBuffer(secret)
    ? Buffer.from(secret)
    : typeof secret === 'string' && /^[a-f0-9]{64}$/i.test(secret)
      ? Buffer.from(secret, 'hex')
      : null;
  if (!key || key.length !== 32) {
    throw createValidationError('Catalog path fingerprint secret must be exactly 32 bytes.');
  }

  const prefixFingerprints = canonical.comparisonComponents.map((_, index) => {
    const prefix = canonical.comparisonComponents.slice(0, index + 1).join('/');
    return crypto.createHmac('sha256', key).update(prefix, 'utf8').digest('hex');
  });

  return Object.freeze({
    canonicalRelativePath: canonical.canonicalRelativePath,
    comparisonKey: prefixFingerprints[prefixFingerprints.length - 1],
    componentDepth: canonical.componentDepth,
    prefixFingerprints: Object.freeze(prefixFingerprints),
  });
}

export function resolveSafePath(baseDir, untrustedPath) {
  if (typeof untrustedPath !== 'string' || !untrustedPath.trim()) {
    throw createValidationError('File path is required.');
  }
  if (untrustedPath.includes('\0')) {
    throw createValidationError('File path contains illegal null byte.');
  }

  const normalizedRel = untrustedPath.replace(/\\/g, '/');
  if (
    path.isAbsolute(untrustedPath) ||
    normalizedRel.startsWith('/') ||
    /^[a-zA-Z]:/.test(normalizedRel)
  ) {
    throw createValidationError('Absolute file paths are not allowed.');
  }

  const root = path.resolve(baseDir);
  const resolved = path.resolve(root, normalizedRel);
  const relative = path.relative(root, resolved);

  if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw createValidationError('File path escapes the permitted directory.');
  }

  return resolved;
}

export function assertSafeZipEntry(
  {
    name,
    uncompressedSize = 0,
    compressedSize = 0,
    entryCount = 1,
    totalUncompressedBytes = 0,
  } = {},
  limits = DEFAULT_ZIP_LIMITS
) {
  const maxEntries = limits.maxEntries ?? DEFAULT_ZIP_LIMITS.maxEntries;
  const maxTotalBytes =
    limits.maxTotalUncompressedBytes ?? DEFAULT_ZIP_LIMITS.maxTotalUncompressedBytes;
  const maxRatio = limits.maxCompressionRatio ?? DEFAULT_ZIP_LIMITS.maxCompressionRatio;

  if (typeof name !== 'string' || !name.trim()) {
    throw createValidationError('ZIP archive contains an unnamed entry.');
  }
  if (name.includes('\0')) {
    throw createValidationError('ZIP archive entry contains an illegal null byte.');
  }

  const normalized = name.replace(/\\/g, '/');
  if (normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized)) {
    throw createValidationError(`ZIP archive entry "${name}" uses an absolute path.`);
  }
  const segments = normalized.split('/');
  if (segments.includes('..')) {
    throw createValidationError(`ZIP archive entry "${name}" attempts path traversal.`);
  }

  if (entryCount > maxEntries) {
    throw createValidationError(
      `ZIP archive exceeds the maximum allowed entry count (${maxEntries}).`
    );
  }

  const size = Number(uncompressedSize);
  const compressed = Number(compressedSize);
  if (!Number.isFinite(size) || size < 0) {
    throw createValidationError('ZIP archive entry has an invalid uncompressed size.');
  }

  const nextTotal = Number(totalUncompressedBytes) + size;
  if (nextTotal > maxTotalBytes) {
    throw createValidationError(
      `ZIP archive exceeds maximum allowed uncompressed size (${maxTotalBytes} bytes).`
    );
  }

  if (size > 0 && compressed > 0 && size / compressed > maxRatio) {
    throw createValidationError(
      `ZIP archive entry "${name}" exceeds the maximum compression ratio (${maxRatio}:1).`
    );
  }

  return { normalizedName: normalized, nextTotalUncompressedBytes: nextTotal };
}

const NUMERIC_CELL_RE = /^-?\d+(?:\.\d+)?$/;

export function neutralizeCsvCell(value) {
  if (value === null || value === undefined) {
    return '';
  }
  const str = String(value);
  if (!str) {
    return '';
  }
  // Preserve legitimate negative numbers (e.g. -125.50) while neutralizing formula prefixes
  if (NUMERIC_CELL_RE.test(str.trim())) {
    return str;
  }
  const first = str[0];
  if (first === '=' || first === '+' || first === '-' || first === '@' || first === '\t' || first === '\r') {
    return `'${str}`;
  }
  return str;
}

export function assertBoundedTextInput(
  text,
  {
    maxBytes = DEFAULT_TEXT_PARSER_LIMITS.maxBytes,
    maxLines = DEFAULT_TEXT_PARSER_LIMITS.maxLines,
    label = 'Import payload',
  } = {}
) {
  if (typeof text !== 'string') {
    throw createValidationError(`${label} must be a text string.`);
  }
  if (text.includes('\0')) {
    throw createValidationError(`${label} contains illegal null bytes.`);
  }

  const byteLength = Buffer.byteLength(text, 'utf8');
  if (byteLength > maxBytes) {
    throw createValidationError(`${label} exceeds maximum size of ${maxBytes} bytes.`);
  }

  let lineCount = 1;
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) {
      lineCount += 1;
      if (lineCount > maxLines) {
        throw createValidationError(`${label} exceeds maximum line limit of ${maxLines} lines.`);
      }
    }
  }

  return { byteLength, lineCount };
}

export function buildSafeContentDisposition(filename, disposition = 'attachment') {
  const mode = disposition === 'inline' ? 'inline' : 'attachment';
  const safeName = sanitizeFilename(filename, 'download');
  const asciiFallback = safeName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const encodedUtf8 = encodeURIComponent(safeName).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`
  );
  return `${mode}; filename="${asciiFallback}"; filename*=UTF-8''${encodedUtf8}`;
}
