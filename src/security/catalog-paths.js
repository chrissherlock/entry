/** Catalog storage path validation with existing-symlink rejection. */
import fs from 'node:fs';
import path from 'node:path';

function invalid(message) {
  const error = new Error(message);
  error.status = 400;
  return error;
}

/**
 * Resolve a path below an existing configured data root. The configured root
 * is trusted and canonicalized; every existing descendant is inspected with
 * lstat so symlinks and Windows junctions are rejected, not followed.
 *
 * This check does not eliminate check/use races or pin filesystem object
 * identity. Cross-UID protection is supplied by the platform-specific Catalog
 * storage trust audit and destructive-target preflight. Same-UID, root and
 * privileged actors remain outside the supported threat model; see
 * devdocs/security/catalog-storage-hardening.md for the accepted boundary.
 */
export function resolveCatalogStoragePath(rootDir, relativePath, label = 'Catalog storage path') {
  if (typeof relativePath !== 'string' || !relativePath.trim() || relativePath.includes('\0')) {
    throw invalid(label + ' is missing or malformed.');
  }
  if (
    relativePath.includes('\\') ||
    path.isAbsolute(relativePath) ||
    path.win32.isAbsolute(relativePath) ||
    /^[a-zA-Z]:/.test(relativePath)
  ) {
    throw invalid(label + ' must be a relative forward-slash path.');
  }
  const parts = relativePath.split('/');
  const windowsDeviceName = /^(?:con|prn|aux|nul|clock[$]|conin[$]|conout[$]|com[1-9¹²³]|lpt[1-9¹²³])$/i;
  if (
    parts.some(
      (part) =>
        !part ||
        part === '.' ||
        part === '..' ||
        part.includes(':') ||
        /[. ]$/.test(part) ||
        windowsDeviceName.test(part.split('.')[0].replace(/[. ]+$/, ''))
    )
  ) {
    throw invalid(label + ' contains an unsafe path component.');
  }

  let root;
  try {
    root = fs.realpathSync(path.resolve(rootDir));
    if (!fs.statSync(root).isDirectory()) throw invalid('Catalog data root is not a directory.');
  } catch (error) {
    if (error.status) throw error;
    throw invalid('Catalog data root is unavailable.');
  }

  const target = path.resolve(root, ...parts);
  const relative = path.relative(root, target);
  if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
    throw invalid(label + ' escapes the configured data root.');
  }

  let current = root;
  for (let index = 0; index < parts.length; index += 1) {
    current = path.join(current, parts[index]);
    let stat;
    try {
      stat = fs.lstatSync(current);
    } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') break;
      throw invalid(label + ' cannot be safely inspected.');
    }
    if (stat.isSymbolicLink()) throw invalid(label + ' traverses a symbolic link.');
    if (index < parts.length - 1 && !stat.isDirectory()) {
      throw invalid(label + ' contains a non-directory component.');
    }
  }
  return target;
}
