import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createLinuxDataPathTrustContext,
  verifyLinuxDataPathTrust,
} from './verify-linux-data-path-trust.mjs';
import {
  inspectMacOSDataPathObject,
  inspectMacOSDataPathObjects,
  verifyMacOSDataPathTrust,
} from './verify-macos-data-path-trust.mjs';
import { auditCatalogDescendants } from './audit-catalog-descendant-trust.mjs';

function isMissing(error) {
  return error?.code === 'ENOENT';
}

function assertContainedTarget(dataDir, target) {
  if (typeof target !== 'string' || !path.isAbsolute(target) || /[\r\n\0]/.test(target)) {
    throw new Error('Catalog trust targets must be absolute paths without control characters.');
  }
  const resolved = path.resolve(target);
  const relative = path.relative(dataDir, resolved);
  if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
    throw new Error('Catalog trust target is outside DATA_DIR: ' + target);
  }
  return resolved;
}

/**
 * Inspect a complete operation target set without mutating it. The caller must
 * pass the returned frozen manifest to its execution phase and must not rebuild
 * a different target list after preflight.
 */
export function auditCatalogStorageTargets({
  dataDir,
  targets,
  optionalTargets = [],
  inspectObject,
  inspectObjects,
  onTiming,
  fsApi = fs,
  maxObjects = 100_000,
  maxDepth = 128,
} = {}) {
  if (typeof dataDir !== 'string' || !path.isAbsolute(dataDir)
    || typeof inspectObject !== 'function'
    || (inspectObjects !== undefined && typeof inspectObjects !== 'function')
    || (onTiming !== undefined && typeof onTiming !== 'function')
    || !Array.isArray(targets) || targets.length === 0
    || !Array.isArray(optionalTargets)
    || !Number.isSafeInteger(maxObjects) || maxObjects < 1
    || !Number.isSafeInteger(maxDepth) || maxDepth < 0
    || targets.length > maxObjects) {
    throw new Error('A canonical DATA_DIR, complete target list and object inspector are required.');
  }
  const canonicalDataDir = fsApi.realpathSync(dataDir);
  if (canonicalDataDir !== path.resolve(dataDir)) {
    throw new Error('DATA_DIR must be canonical before Catalog storage trust auditing: ' + dataDir);
  }
  const targetList = Object.freeze([...targets]);
  const canonicalTargets = targetList.map((target) => assertContainedTarget(canonicalDataDir, target));
  const targetSet = new Set(canonicalTargets);
  if (targetSet.size !== canonicalTargets.length) {
    throw new Error('Catalog trust target list contains duplicate normalized paths.');
  }
  const canonicalOptionalTargets = optionalTargets.map((target) => assertContainedTarget(canonicalDataDir, target));
  const optionalTargetSet = new Set(canonicalOptionalTargets);
  if (optionalTargetSet.size !== canonicalOptionalTargets.length) {
    throw new Error('Catalog optional trust target list contains duplicate normalized paths.');
  }
  if (canonicalOptionalTargets.some((target) => !targetSet.has(target))) {
    throw new Error('Catalog optional trust targets must be included in the complete target list.');
  }
  const manifestByPath = new Map();
  const missingTargets = [];
  const addManifestEntry = (entry) => {
    if (!manifestByPath.has(entry.path) && manifestByPath.size >= maxObjects) {
      throw new Error('Catalog storage trust audit exceeded the aggregate maximum object count at: ' + entry.path);
    }
    manifestByPath.set(entry.path, entry);
  };

  const inspectDirectoryAncestor = (target) => {
    const stat = fsApi.lstatSync(target);
    if (stat.isSymbolicLink?.() || !stat.isDirectory()) {
      throw new Error('Catalog destructive target has an unsafe directory ancestor: ' + target);
    }
    const inspected = inspectObject({ target, stat, objectType: 'directory' });
    if (!inspected || typeof inspected !== 'object' || inspected.verified !== true) {
      throw new Error('Catalog directory inspector did not explicitly verify the object for: ' + target);
    }
    addManifestEntry(Object.freeze({
      path: target, objectType: 'directory', scope: 'ancestor', uid: stat.uid, gid: stat.gid,
      mode: stat.mode, dev: stat.dev, ino: stat.ino, size: stat.size,
      mtimeMs: stat.mtimeMs, ctimeMs: stat.ctimeMs,
    }));
  };

  for (const suppliedTarget of targetList) {
    const target = assertContainedTarget(canonicalDataDir, suppliedTarget);
    const relative = path.relative(canonicalDataDir, target);
    const components = relative ? relative.split(path.sep) : [];
    if (components.length > maxDepth) {
      throw new Error('Catalog storage trust target exceeded maximum path depth: ' + target);
    }
    let current = canonicalDataDir;

    for (const component of components.slice(0, -1)) {
      current = path.join(current, component);
      if (manifestByPath.has(current)) continue;
      try {
        inspectDirectoryAncestor(current);
      } catch (error) {
        if (isMissing(error)) {
          throw new Error('Catalog destructive target has a missing intermediate directory: ' + current);
        }
        throw error;
      }
    }

    let stat;
    try {
      stat = fsApi.lstatSync(target);
    } catch (error) {
      if (isMissing(error)) {
        if (!optionalTargetSet.has(target)) {
          throw new Error('Catalog required destructive target is missing: ' + target);
        }
        missingTargets.push(target);
        continue;
      }
      throw error;
    }

    if (stat.isSymbolicLink?.()) {
      throw new Error('Catalog destructive target is a symbolic link: ' + target);
    }
    if (stat.isDirectory()) {
      const remainingObjectBudget = maxObjects - manifestByPath.size;
      if (remainingObjectBudget < 1) {
        throw new Error('Catalog storage trust audit exceeded the aggregate maximum object count at: ' + target);
      }
      const audited = auditCatalogDescendants({
        root: target,
        inspectObject,
        inspectObjects,
        onTiming,
        fsApi,
        maxObjects: remainingObjectBudget,
        maxDepth: maxDepth - components.length,
      });
      for (const item of audited.manifest) {
        addManifestEntry(Object.freeze({ ...item, scope: item.path === target ? 'target' : 'descendant' }));
      }
    } else if (stat.isFile()) {
      const inspected = inspectObject({ target, stat, objectType: 'file' });
      if (!inspected || typeof inspected !== 'object' || inspected.verified !== true) {
        throw new Error('Catalog file inspector did not explicitly verify the object for: ' + target);
      }
      addManifestEntry(Object.freeze({
        path: target, objectType: 'file', scope: 'target', uid: stat.uid, gid: stat.gid,
        mode: stat.mode, dev: stat.dev, ino: stat.ino, size: stat.size,
        mtimeMs: stat.mtimeMs, ctimeMs: stat.ctimeMs,
      }));
    } else {
      throw new Error('Catalog destructive target is an unsupported filesystem object: ' + target);
    }
  }

  const manifestSortStartedAt = process.hrtime.bigint();
  const sortedManifest = [...manifestByPath.values()].sort((a, b) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0
  );
  onTiming?.({
    phase: 'manifest-sort',
    durationMs: Number(process.hrtime.bigint() - manifestSortStartedAt) / 1e6,
    objectCount: sortedManifest.length,
  });
  const manifest = Object.freeze(sortedManifest);
  const frozenMissingTargets = Object.freeze(missingTargets.sort());
  const frozenTargetPaths = Object.freeze([...canonicalTargets].sort());
  return Object.freeze({
    dataDir: canonicalDataDir,
    targetCount: frozenTargetPaths.length,
    targetPaths: frozenTargetPaths,
    optionalTargets: Object.freeze([...canonicalOptionalTargets].sort()),
    missingTargets: frozenMissingTargets,
    inspectedObjectCount: manifest.length,
    manifest,
  });
}

/**
 * Build a platform-aware Catalog storage auditor for one DATA_DIR.
 * The external DATA_DIR ancestor chain is verified once at construction.
 * Linux identity/NSS context and macOS object ACL policy are reused for each
 * target in subsequent operation preflights.
 */
/**
 * Create a missing DATA_DIR only after its existing parent chain has passed
 * the platform trust policy. Deliberately do not recursively create missing
 * parents: every ancestor must already exist and be verifiable.
 */
export function ensureCatalogDataDirectory({
  dataDir,
  platform = process.platform,
  serviceUser,
  serviceGroup,
  uid,
  username,
  fsApi = fs,
  runner,
  verifyLinux = verifyLinuxDataPathTrust,
  verifyMacOS = verifyMacOSDataPathTrust,
} = {}) {
  if (typeof dataDir !== 'string' || !path.isAbsolute(dataDir)
    || /[\r\n\0]/.test(dataDir) || path.resolve(dataDir) !== dataDir
    || dataDir === path.parse(dataDir).root) {
    throw new Error('Catalog DATA_DIR must be a canonical absolute non-root path.');
  }

  try {
    fsApi.lstatSync(dataDir);
    return Object.freeze({ path: dataDir, created: false });
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  const parent = path.dirname(dataDir);
  if (parent === dataDir) {
    throw new Error('Catalog DATA_DIR parent cannot be verified.');
  }
  if (platform === 'linux') {
    verifyLinux({ target: parent, serviceUser, serviceGroup, fsApi, runner, platform });
  } else if (platform === 'darwin') {
    verifyMacOS({ target: dataDir, allowMissingTarget: true, fsApi, runner, platform, uid, username });
  } else {
    throw new Error('Cannot create a missing Catalog DATA_DIR on an unsupported platform.');
  }

  // The immediate parent was verified and must already exist. No recursive
  // creation is allowed before the new leaf itself is audited by the caller.
  fsApi.mkdirSync(dataDir, { mode: 0o700 });
  return Object.freeze({ path: dataDir, created: true });
}

export function createCatalogStorageTrustAuditor({
  dataDir,
  platform = process.platform,
  fsApi = fs,
  runner,
  serviceUser,
  serviceGroup,
  uid,
  username,
  groupNameForGid,
  maxObjects = 100_000,
  maxDepth = 128,
  batchInspection = true,
} = {}) {
  if (typeof dataDir !== 'string' || !path.isAbsolute(dataDir)
    || typeof batchInspection !== 'boolean') {
    throw new Error('Catalog storage trust auditing requires an absolute DATA_DIR and a boolean batch-inspection policy.');
  }
  const canonicalDataDir = fsApi.realpathSync(dataDir);
  if (canonicalDataDir !== path.resolve(dataDir)) {
    throw new Error('DATA_DIR must be canonical before Catalog storage trust auditing: ' + dataDir);
  }

  let inspectObject;
  let inspectObjects;
  if (platform === 'linux') {
    const context = createLinuxDataPathTrustContext({
      serviceUser, serviceGroup, fsApi, runner, platform,
    });
    verifyLinuxDataPathTrust({
      target: canonicalDataDir, serviceUser, serviceGroup, fsApi, runner, platform,
      trustContext: context,
    });
    inspectObject = ({ target, stat, objectType }) =>
      context.inspectObject({ target, stat, objectType });
    if (batchInspection) inspectObjects = (objects) => context.inspectObjects(objects);
  } else if (platform === 'darwin') {
    verifyMacOSDataPathTrust({
      target: canonicalDataDir, fsApi, runner, platform, uid, username, groupNameForGid,
    });
    const currentUid = uid ?? (typeof process.getuid === 'function' ? process.getuid() : null);
    const currentUsername = username ?? os.userInfo().username;
    if (!Number.isSafeInteger(currentUid) || currentUid < 0 || !currentUsername) {
      throw new Error('Cannot establish the current macOS user identity for Catalog storage auditing.');
    }
    inspectObject = ({ target, stat, objectType }) => inspectMacOSDataPathObject({
      target, stat, objectType, uid: currentUid, username: currentUsername, runner, groupNameForGid,
    });
    if (batchInspection) {
      inspectObjects = (objects) => inspectMacOSDataPathObjects({
        objects, uid: currentUid, username: currentUsername, runner, groupNameForGid,
      });
    }
  } else {
    throw new Error('Catalog storage trust auditing is supported only on Linux and macOS.');
  }

  return Object.freeze({
    dataDir: canonicalDataDir,
    auditTargets(targets, { optionalTargets = [], onTiming } = {}) {
      return auditCatalogStorageTargets({
        dataDir: canonicalDataDir, targets, optionalTargets, inspectObject, inspectObjects, onTiming,
        fsApi, maxObjects, maxDepth,
      });
    },
  });
}
