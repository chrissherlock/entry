import fs from 'node:fs';
import path from 'node:path';

/**
 * Recursively audit a Catalog storage subtree. The platform-specific inspector
 * owns UID/GID, mode and ACL policy; this module owns bounded, fail-closed
 * traversal and manifest construction.
 *
 * The caller must establish trust in the root's external ancestor chain before
 * invoking this function. Every directory is inspected before its children are
 * enumerated. This path-based traversal is not a same-UID or privileged-actor
 * race defence.
 */
export function auditCatalogDescendants({
  root,
  inspectObject,
  fsApi = fs,
  maxObjects = 100_000,
  maxDepth = 128,
} = {}) {
  if (typeof root !== 'string' || !path.isAbsolute(root) || /[\r\n\0]/.test(root)
    || typeof inspectObject !== 'function'
    || !Number.isSafeInteger(maxObjects) || maxObjects < 1
    || !Number.isSafeInteger(maxDepth) || maxDepth < 0) {
    throw new Error('A canonical absolute root, object inspector and valid traversal bounds are required.');
  }
  const canonicalRoot = fsApi.realpathSync(root);
  if (canonicalRoot !== root) {
    throw new Error('Catalog audit root is not canonical; symlinked path aliases are not permitted: ' + root);
  }

  const manifest = [];
  const visit = (target, depth) => {
    if (depth > maxDepth) {
      throw new Error('Catalog descendant audit exceeded maximum depth at: ' + target);
    }
    if (manifest.length >= maxObjects) {
      throw new Error('Catalog descendant audit exceeded maximum object count at: ' + target);
    }

    const stat = fsApi.lstatSync(target);
    if (stat.isSymbolicLink?.()) {
      throw new Error('Catalog descendant audit encountered a symbolic link: ' + target);
    }
    const isDirectory = typeof stat.isDirectory === 'function' && stat.isDirectory();
    const isFile = typeof stat.isFile === 'function' && stat.isFile();
    if (!isDirectory && !isFile) {
      throw new Error('Catalog descendant audit encountered an unsupported filesystem object: ' + target);
    }
    const objectType = isDirectory ? 'directory' : 'file';
    const inspected = inspectObject({ target, stat, objectType });
    if (!inspected || typeof inspected !== 'object' || inspected.verified !== true) {
      throw new Error('Catalog object inspector did not explicitly verify the object for: ' + target);
    }

    manifest.push(Object.freeze({
      path: target,
      objectType,
      uid: stat.uid,
      gid: stat.gid,
      mode: stat.mode,
      dev: stat.dev,
      ino: stat.ino,
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      ctimeMs: stat.ctimeMs,
    }));

    if (!isDirectory) return;
    const names = fsApi.readdirSync(target);
    if (!Array.isArray(names)) {
      throw new Error('Catalog descendant audit could not enumerate directory entries: ' + target);
    }
    // Use UTF-16 code-unit ordering so traversal is stable across host locales.
    const ordered = [...names].sort((left, right) =>
      left < right ? -1 : left > right ? 1 : 0
    );
    for (const name of ordered) {
      if (typeof name !== 'string' || !name || name === '.' || name === '..'
        || name !== path.basename(name) || /[\0/\\]/.test(name)) {
        throw new Error('Catalog descendant audit encountered an invalid directory entry in: ' + target);
      }
      visit(path.join(target, name), depth + 1);
    }
  };

  visit(root, 0);
  return Object.freeze({
    root,
    count: manifest.length,
    manifest: Object.freeze(manifest),
  });
}
