import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {
  createLinuxDataPathTrustContext,
  verifyLinuxDataPathTrust,
} from './verify-linux-data-path-trust.mjs';
import {
  inspectMacOSDataPathObject,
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
 * Build a platform-aware Catalog storage auditor for one DATA_DIR.
 *
 * The external DATA_DIR ancestor chain is verified once at construction.
 * Each operation supplies its complete immutable set of destructive targets;
 * existing intermediate directories are inspected, and existing target
 * directories are recursively audited. Missing leaves are permitted because
 * cleanup plans legitimately include absent databases and sidecars.
 */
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
} = {}) {
  if (typeof dataDir !== 'string' || !path.isAbsolute(dataDir)) {
    throw new Error('Catalog storage trust auditing requires an absolute DATA_DIR.');
  }
  const canonicalDataDir = fsApi.realpathSync(dataDir);
  if (canonicalDataDir !== path.resolve(dataDir)) {
    throw new Error('DATA_DIR must be canonical before Catalog storage trust auditing: ' + dataDir);
  }

  let inspectObject;
  if (platform === 'linux') {
    verifyLinuxDataPathTrust({
      target: canonicalDataDir, serviceUser, serviceGroup, fsApi, runner, platform,
    });
    const context = createLinuxDataPathTrustContext({
      serviceUser, serviceGroup, fsApi, runner, platform,
    });
    inspectObject = ({ target, stat, objectType }) =>
      context.inspectObject({ target, stat, objectType });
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
  } else {
    throw new Error('Catalog storage trust auditing is supported only on Linux and macOS.');
  }

  function auditTargets(targets) {
    if (!Array.isArray(targets) || targets.length === 0) {
      throw new Error('A non-empty complete Catalog destructive-target list is required.');
    }
    const targetList = Object.freeze([...targets]);

    const manifestByPath = new Map();
    const inspectDirectoryAncestor = (target) => {
      const stat = fsApi.lstatSync(target);
      if (stat.isSymbolicLink?.() || !stat.isDirectory()) {
        throw new Error('Catalog destructive target has an unsafe directory ancestor: ' + target);
      }
      inspectObject({ target, stat, objectType: 'directory' });
      manifestByPath.set(target, Object.freeze({
        path: target, objectType: 'directory', uid: stat.uid, gid: stat.gid,
        mode: stat.mode, dev: stat.dev, ino: stat.ino, size: stat.size,
        mtimeMs: stat.mtimeMs, ctimeMs: stat.ctimeMs,
      }));
    };

    for (const suppliedTarget of targetList) {
      const target = assertContainedTarget(canonicalDataDir, suppliedTarget);
      const relative = path.relative(canonicalDataDir, target);
      const components = relative ? relative.split(path.sep) : [];
      let current = canonicalDataDir;

      for (const component of components.slice(0, -1)) {
        current = path.join(current, component);
        if (manifestByPath.has(current)) continue;
        try {
          inspectDirectoryAncestor(current);
        } catch (error) {
          if (isMissing(error)) break;
          throw error;
        }
      }

      let stat;
      try {
        stat = fsApi.lstatSync(target);
      } catch (error) {
        if (isMissing(error)) continue;
        throw error;
      }

      if (stat.isSymbolicLink?.()) {
        throw new Error('Catalog destructive target is a symbolic link: ' + target);
      }
      if (stat.isDirectory()) {
        const audited = auditCatalogDescendants({
          root: target, inspectObject, fsApi, maxObjects, maxDepth,
        });
        for (const item of audited.manifest) manifestByPath.set(item.path, item);
      } else if (stat.isFile()) {
        const inspected = inspectObject({ target, stat, objectType: 'file' });
        if (!inspected || typeof inspected !== 'object') {
          throw new Error('Catalog file inspector returned no verifiable result for: ' + target);
        }
        manifestByPath.set(target, Object.freeze({
          path: target, objectType: 'file', uid: stat.uid, gid: stat.gid,
          mode: stat.mode, dev: stat.dev, ino: stat.ino, size: stat.size,
          mtimeMs: stat.mtimeMs, ctimeMs: stat.ctimeMs,
        }));
      } else {
        throw new Error('Catalog destructive target is an unsupported filesystem object: ' + target);
      }
    }

    const manifest = Object.freeze([...manifestByPath.values()].sort((a, b) =>
      a.path.localeCompare(b.path)
    ));
    return Object.freeze({
      dataDir: canonicalDataDir,
      targetCount: targetList.length,
      inspectedObjectCount: manifest.length,
      manifest,
    });
  }

  return Object.freeze({ dataDir: canonicalDataDir, auditTargets });
}
