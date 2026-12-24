import fs from 'node:fs';
import path from 'node:path';

const INSPECT_BATCH_SIZE = 1024;

/**
 * Recursively audit a Catalog storage subtree. The platform-specific inspector
 * owns UID/GID, mode and ACL policy; this module owns bounded, fail-closed
 * traversal and manifest construction.
 *
 * Traversal is breadth-first so sibling objects from different already-trusted
 * parent directories can be inspected in batches. Every directory is inspected
 * before its own children are enumerated. This path-based traversal is not a
 * same-UID or privileged-actor race defence.
 */
export function auditCatalogDescendants({
  root,
  inspectObject,
  inspectObjects,
  onTiming,
  fsApi = fs,
  maxObjects = 100_000,
  maxDepth = 128,
} = {}) {
  if (typeof root !== 'string' || !path.isAbsolute(root) || /[\r\n\0]/.test(root)
    || typeof inspectObject !== 'function'
    || (inspectObjects !== undefined && typeof inspectObjects !== 'function')
    || (onTiming !== undefined && typeof onTiming !== 'function')
    || !Number.isSafeInteger(maxObjects) || maxObjects < 1
    || !Number.isSafeInteger(maxDepth) || maxDepth < 0) {
    throw new Error('A canonical absolute root, object inspector and valid traversal bounds are required.');
  }
  const canonicalRoot = fsApi.realpathSync(root);
  if (canonicalRoot !== root) {
    throw new Error('Catalog audit root is not canonical; symlinked path aliases are not permitted: ' + root);
  }

  const manifest = [];
  const makeRecord = (target, depth) => {
    if (depth > maxDepth) {
      throw new Error('Catalog descendant audit exceeded maximum depth at: ' + target);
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
    return { target, depth, stat, objectType: isDirectory ? 'directory' : 'file' };
  };

  const inspectBatch = (records) => {
    const inputs = records.map(({ target, stat, objectType }) => ({ target, stat, objectType }));
    const results = typeof inspectObjects === 'function'
      ? inspectObjects(inputs)
      : inputs.map((input) => inspectObject(input));
    if (!Array.isArray(results) || results.length !== records.length) {
      throw new Error('Catalog object inspector returned an incomplete batch verification result.');
    }
    for (let index = 0; index < results.length; index += 1) {
      if (!results[index] || typeof results[index] !== 'object' || results[index].verified !== true) {
        throw new Error('Catalog object inspector did not explicitly verify the object for: ' + records[index].target);
      }
    }
    return records;
  };

  const appendManifest = (record) => {
    if (manifest.length >= maxObjects) {
      throw new Error('Catalog descendant audit exceeded maximum object count at: ' + record.target);
    }
    const { target, stat, objectType } = record;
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
  };

  const rootRecord = inspectBatch([makeRecord(root, 0)])[0];
  appendManifest(rootRecord);
  if (rootRecord.objectType !== 'directory') {
    return Object.freeze({
      root,
      count: manifest.length,
      manifest: Object.freeze(manifest),
    });
  }

  let currentDirectories = [rootRecord];
  while (currentDirectories.length > 0) {
    const nextDirectories = [];
    let pendingRecords = [];
    const flushBatch = () => {
      if (pendingRecords.length === 0) return;
      inspectBatch(pendingRecords);
      for (const record of pendingRecords) {
        appendManifest(record);
        if (record.objectType === 'directory') nextDirectories.push(record);
      }
      pendingRecords = [];
    };

    for (const parent of currentDirectories) {
      const names = fsApi.readdirSync(parent.target);
      if (!Array.isArray(names)) {
        throw new Error('Catalog descendant audit could not enumerate directory entries: ' + parent.target);
      }
      const sortStartedAt = process.hrtime.bigint();
      const ordered = [...names].sort((left, right) =>
        left < right ? -1 : left > right ? 1 : 0
      );
      onTiming?.({
        phase: 'directory-entry-sort',
        durationMs: Number(process.hrtime.bigint() - sortStartedAt) / 1e6,
        entryCount: names.length,
      });
      for (const name of ordered) {
        if (typeof name !== 'string' || !name || name === '.' || name === '..'
          || name !== path.basename(name) || /[\0-\x1f\x7f/\\]/.test(name)) {
          throw new Error('Catalog descendant audit encountered an invalid directory entry in: ' + parent.target);
        }
        if (manifest.length + pendingRecords.length >= maxObjects) {
          throw new Error('Catalog descendant audit exceeded maximum object count at: ' + path.join(parent.target, name));
        }
        pendingRecords.push(makeRecord(path.join(parent.target, name), parent.depth + 1));
        if (pendingRecords.length >= INSPECT_BATCH_SIZE) flushBatch();
      }
    }
    flushBatch();
    currentDirectories = nextDirectories;
  }

  return Object.freeze({
    root,
    count: manifest.length,
    manifest: Object.freeze(manifest),
  });
}
