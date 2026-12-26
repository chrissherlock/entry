import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const HASH = /^[a-f0-9]{64}$/;

function sha256(filePath) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  try {
    const buffer = Buffer.allocUnsafe(64 * 1024);
    let bytesRead;
    while ((bytesRead = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) {
      hash.update(buffer.subarray(0, bytesRead));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

function lstatOrAbsent(targetPath) {
  try {
    return fs.lstatSync(targetPath);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function assertPrivateDirectory(directoryPath) {
  const stat = fs.lstatSync(directoryPath);
  if (stat.isSymbolicLink() || !stat.isDirectory() || (stat.mode & 0o077) !== 0) {
    throw new Error('Restore recovery directory is not a private, real directory: ' + directoryPath);
  }
}

function assertContained(rootPath, candidatePath) {
  const relative = path.relative(rootPath, candidatePath);
  if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
    throw new Error('Restore recovery destination escapes or aliases its private root.');
  }
}

function inventoryDirectory(rootPath) {
  const entries = [];
  const visit = (directoryPath, relativePath) => {
    const names = fs.readdirSync(directoryPath).sort();
    for (const name of names) {
      const absolutePath = path.join(directoryPath, name);
      const relative = relativePath ? path.join(relativePath, name) : name;
      const stat = fs.lstatSync(absolutePath);
      if (stat.isSymbolicLink()) throw new Error('Restore recovery source contains a symbolic link: ' + absolutePath);
      if (stat.isDirectory()) {
        entries.push({ kind: 'directory', relativePath: relative.split(path.sep).join('/'), mode: stat.mode & 0o7777 });
        visit(absolutePath, relative);
      } else if (stat.isFile()) {
        entries.push({
          kind: 'file',
          relativePath: relative.split(path.sep).join('/'),
          size: stat.size,
          sha256: sha256(absolutePath),
          mode: stat.mode & 0o7777,
        });
      } else {
        throw new Error('Restore recovery source contains a non-regular filesystem object: ' + absolutePath);
      }
    }
  };
  visit(rootPath, '');
  return entries;
}

function copyDirectory(sourcePath, destinationPath) {
  fs.mkdirSync(destinationPath, { mode: 0o700 });
  const copy = (source, destination) => {
    for (const name of fs.readdirSync(source).sort()) {
      const sourceChild = path.join(source, name);
      const destinationChild = path.join(destination, name);
      const stat = fs.lstatSync(sourceChild);
      if (stat.isSymbolicLink()) throw new Error('Restore recovery source contains a symbolic link: ' + sourceChild);
      if (stat.isDirectory()) {
        fs.mkdirSync(destinationChild, { mode: 0o700 });
        copy(sourceChild, destinationChild);
      } else if (stat.isFile()) {
        fs.copyFileSync(sourceChild, destinationChild, fs.constants.COPYFILE_EXCL);
        fs.chmodSync(destinationChild, 0o600);
      } else {
        throw new Error('Restore recovery source contains a non-regular filesystem object: ' + sourceChild);
      }
    }
  };
  copy(sourcePath, destinationPath);
}

function inventorySnapshotDirectory(rootPath) {
  return inventoryDirectory(rootPath).map(({ mode, ...entry }) => entry);
}

function stableJson(value) {
  if (Array.isArray(value)) return '[' + value.map(stableJson).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map((key) =>
      JSON.stringify(key) + ':' + stableJson(value[key])
    ).join(',') + '}';
  }
  return JSON.stringify(value);
}

/**
 * Create an operation-owned, private snapshot for every overwrite target.
 * Absent optional files/directories are represented explicitly in the manifest.
 */
export function createAndVerifyRestoreRecoverySnapshot({ plan, metadata = plan?.metadata?.before } = {}) {
  if (!plan || plan.operation !== 'overwrite_same_tenant' || !plan.recovery?.rootPath
    || !Array.isArray(plan.recoveryDestinations) || !metadata) {
    throw new TypeError('A complete overwrite restore plan and pre-restore metadata are required.');
  }
  const rootPath = path.resolve(plan.recovery.rootPath);
  const parentPath = path.dirname(rootPath);
  const existingRoot = lstatOrAbsent(rootPath);
  if (existingRoot) throw new Error('Restore recovery root already exists; refusing to adopt or overwrite it.');
  fs.mkdirSync(parentPath, { recursive: true, mode: 0o700 });
  const parentStat = fs.lstatSync(parentPath);
  if (parentStat.isSymbolicLink() || !parentStat.isDirectory()) {
    throw new Error('Restore recovery parent is not a real directory.');
  }

  const ownedRoot = fs.mkdirSync(rootPath, { mode: 0o700 });
  void ownedRoot;
  try {
    assertPrivateDirectory(rootPath);
    const seenTargets = new Set();
    const records = [];
    for (const destination of plan.recoveryDestinations) {
      // The former Books-only safety copy is superseded by the complete file
      // inventory entry for the same target; do not snapshot it twice.
      if (destination?.kind === 'legacy-books-safety-copy') continue;
      if (!destination || !['file', 'directory', 'metadata'].includes(destination.kind)) {
        throw new Error('Restore recovery inventory contains an unsupported target kind.');
      }
      const recoveryPath = path.resolve(destination.recoveryPath);
      assertContained(rootPath, recoveryPath);
      if (seenTargets.has(destination.targetPath) || records.some((item) => item.recoveryPath === recoveryPath)) {
        throw new Error('Restore recovery inventory contains duplicate targets or destinations.');
      }
      seenTargets.add(destination.targetPath);
      const record = {
        kind: destination.kind,
        targetPath: destination.targetPath,
        recoveryPath,
        optional: destination.optional === true,
        state: 'absent',
        entries: [],
      };
      if (destination.kind === 'metadata') {
        const bytes = Buffer.from(stableJson(metadata), 'utf8');
        fs.mkdirSync(path.dirname(recoveryPath), { recursive: true, mode: 0o700 });
        fs.writeFileSync(recoveryPath, bytes, { flag: 'wx', mode: 0o600 });
        record.state = 'present';
        record.size = bytes.length;
        record.sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
      } else {
        const sourceStat = lstatOrAbsent(destination.targetPath);
        if (!sourceStat) {
          if (!destination.optional) throw new Error('Required restore recovery target is absent: ' + destination.targetPath);
        } else if (sourceStat.isSymbolicLink()) {
          throw new Error('Restore recovery target is a symbolic link: ' + destination.targetPath);
        } else if (destination.kind === 'file') {
          if (!sourceStat.isFile()) throw new Error('Restore recovery file target is not a regular file: ' + destination.targetPath);
          fs.mkdirSync(path.dirname(recoveryPath), { recursive: true, mode: 0o700 });
          fs.copyFileSync(destination.targetPath, recoveryPath, fs.constants.COPYFILE_EXCL);
          fs.chmodSync(recoveryPath, 0o600);
          record.state = 'present';
          record.size = fs.statSync(recoveryPath).size;
          record.sha256 = sha256(recoveryPath);
          record.mode = sourceStat.mode & 0o7777;
        } else {
          if (!sourceStat.isDirectory()) throw new Error('Restore recovery directory target is not a directory: ' + destination.targetPath);
          fs.mkdirSync(path.dirname(recoveryPath), { recursive: true, mode: 0o700 });
          copyDirectory(destination.targetPath, recoveryPath);
          record.state = 'present';
          record.mode = sourceStat.mode & 0o7777;
          record.entries = inventoryDirectory(destination.targetPath);
        }
      }
      records.push(record);
    }

    const manifest = {
      schemaVersion: 1,
      operationId: plan.operationId,
      generationId: plan.target.generationId,
      erpGuid: plan.target.erpGuid,
      createdAt: new Date().toISOString(),
      records,
    };
    const manifestBytes = Buffer.from(stableJson(manifest), 'utf8');
    const manifestPath = path.join(rootPath, 'manifest.json');
    fs.writeFileSync(manifestPath, manifestBytes, { flag: 'wx', mode: 0o600 });
    const snapshot = Object.freeze({
      rootPath,
      manifestPath,
      manifestSha256: crypto.createHash('sha256').update(manifestBytes).digest('hex'),
      manifest,
    });
    verifyRestoreRecoverySnapshot(snapshot);
    return snapshot;
  } catch (error) {
    // This root was created by this invocation; never remove a pre-existing root.
    fs.rmSync(rootPath, { recursive: true, force: true });
    throw error;
  }
}

/** Recheck the exact manifest, absence records, directory tree and all file digests. */
export function verifyRestoreRecoverySnapshot(snapshot) {
  if (!snapshot?.rootPath || !snapshot?.manifestPath || !snapshot?.manifest
    || snapshot.manifest.schemaVersion !== 1 || !Array.isArray(snapshot.manifest.records)) {
    throw new TypeError('A versioned restore recovery snapshot is required.');
  }
  assertPrivateDirectory(snapshot.rootPath);
  const manifestBytes = fs.readFileSync(snapshot.manifestPath);
  const manifestDigest = crypto.createHash('sha256').update(manifestBytes).digest('hex');
  if (!HASH.test(snapshot.manifestSha256 || '') || manifestDigest !== snapshot.manifestSha256
    || manifestBytes.toString('utf8') !== stableJson(snapshot.manifest)) {
    throw new Error('Restore recovery manifest integrity verification failed.');
  }
  for (const record of snapshot.manifest.records) {
    if (record.state === 'absent') {
      if (lstatOrAbsent(record.recoveryPath)) throw new Error('Restore recovery snapshot contains an unexpected object.');
      continue;
    }
    const stat = lstatOrAbsent(record.recoveryPath);
    if (!stat || stat.isSymbolicLink()) throw new Error('Restore recovery snapshot is missing an expected object.');
    if (record.kind === 'file' || record.kind === 'metadata') {
      if (!stat.isFile() || stat.size !== record.size || sha256(record.recoveryPath) !== record.sha256) {
        throw new Error('Restore recovery snapshot file digest or size mismatch.');
      }
    } else if (record.kind === 'directory') {
      if (!stat.isDirectory()) throw new Error('Restore recovery snapshot directory is missing or has an unsafe type.');
      const actual = inventorySnapshotDirectory(record.recoveryPath);
      if (stableJson(actual) !== stableJson(record.entries.map(({ mode, ...entry }) => entry))) {
        throw new Error('Restore recovery snapshot directory inventory or digest mismatch.');
      }
    } else {
      throw new Error('Restore recovery snapshot contains an unsupported manifest record.');
    }
  }
  const expectedPaths = new Set([snapshot.manifestPath]);
  for (const record of snapshot.manifest.records.filter((item) => item.state === 'present')) {
    expectedPaths.add(record.recoveryPath);
    if (record.kind === 'directory') {
      for (const entry of record.entries) {
        expectedPaths.add(path.join(record.recoveryPath, ...entry.relativePath.split('/')));
      }
    }
  }
  // Include only the parent directories required to reach inventoried objects.
  for (const expectedPath of [...expectedPaths]) {
    let parent = path.dirname(expectedPath);
    while (parent !== snapshot.rootPath && parent.startsWith(snapshot.rootPath + path.sep)) {
      expectedPaths.add(parent);
      parent = path.dirname(parent);
    }
  }
  const walk = (directoryPath) => {
    for (const name of fs.readdirSync(directoryPath)) {
      const child = path.join(directoryPath, name);
      const stat = fs.lstatSync(child);
      if (stat.isSymbolicLink()) throw new Error('Restore recovery snapshot contains a symbolic link.');
      if (stat.isDirectory()) {
        if (!expectedPaths.has(child)) throw new Error('Restore recovery snapshot contains an unexpected directory.');
        walk(child);
      } else if (stat.isFile()) {
        if (!expectedPaths.has(child)) throw new Error('Restore recovery snapshot contains an unexpected object.');
      } else throw new Error('Restore recovery snapshot contains a non-regular filesystem object.');
    }
  };
  walk(snapshot.rootPath);
  return Object.freeze({ verified: true, manifestSha256: manifestDigest, recordCount: snapshot.manifest.records.length });
}


/**
 * Restore every overwrite target from a previously verified recovery snapshot.
 * Each target mutation is delegated to the caller's generation-fenced executor.
 * A failed rollback is intentionally surfaced; callers must retain manual repair.
 */
export function restoreRestoreRecoverySnapshot(snapshot, {
  mutate = (callback) => callback(),
  restoreMetadata = () => {},
} = {}) {
  verifyRestoreRecoverySnapshot(snapshot);
  if (typeof mutate !== 'function' || typeof restoreMetadata !== 'function') {
    throw new TypeError('Restore recovery requires mutation and metadata restoration callbacks.');
  }

  const assertSafeTarget = (targetPath) => {
    const stat = lstatOrAbsent(targetPath);
    if (stat?.isSymbolicLink()) {
      throw new Error('Restore rollback target became a symbolic link: ' + targetPath);
    }
    return stat;
  };

  const ensureSafeParent = (targetPath) => {
    const parentPath = path.dirname(targetPath);
    const relative = path.relative(path.parse(parentPath).root, parentPath);
    let current = path.parse(parentPath).root;
    for (const component of relative.split(path.sep).filter(Boolean)) {
      current = path.join(current, component);
      const stat = lstatOrAbsent(current);
      if (stat && (stat.isSymbolicLink() || !stat.isDirectory())) {
        throw new Error('Restore rollback parent is not a real directory: ' + current);
      }
      if (!stat) mutate(() => fs.mkdirSync(current, { mode: 0o700 }));
    }
  };

  for (const record of snapshot.manifest.records) {
    if (record.kind === 'metadata') {
      if (record.state !== 'present') throw new Error('Restore metadata recovery record is absent.');
      const metadataBytes = fs.readFileSync(record.recoveryPath);
      const metadata = JSON.parse(metadataBytes.toString('utf8'));
      mutate(() => restoreMetadata(metadata));
      continue;
    }

    const current = assertSafeTarget(record.targetPath);
    if (record.state === 'absent') {
      if (current) {
        if (current.isDirectory()) mutate(() => fs.rmdirSync(record.targetPath));
        else mutate(() => fs.unlinkSync(record.targetPath));
      }
      continue;
    }

    if (record.kind === 'file') {
      ensureSafeParent(record.targetPath);
      if (current && !current.isFile()) {
        throw new Error('Restore rollback file target has an unexpected filesystem type: ' + record.targetPath);
      }
      const temporaryPath = record.targetPath + '.restore-recovery-' + crypto.randomUUID();
      mutate(() => fs.copyFileSync(record.recoveryPath, temporaryPath, fs.constants.COPYFILE_EXCL));
      try {
        mutate(() => fs.renameSync(temporaryPath, record.targetPath));
        mutate(() => fs.chmodSync(record.targetPath, record.mode));
      } catch (error) {
        try { mutate(() => fs.rmSync(temporaryPath, { force: true })); } catch { /* preserve rename failure; caller fences uncertain rollback */ }
        throw error;
      }
      continue;
    }

    if (record.kind === 'directory') {
      if (current && !current.isDirectory()) {
        throw new Error('Restore rollback directory target has an unexpected filesystem type: ' + record.targetPath);
      }
      ensureSafeParent(record.targetPath);
      if (!current) mutate(() => fs.mkdirSync(record.targetPath, { mode: 0o700 }));
      // Merge the verified prior inventory without recursively deleting the
      // live tree. Unknown entries may be operator-owned; preserve them and
      // let exact post-restore verification fail closed if any remain.
      const directoryEntries = record.entries.filter((entry) => entry.kind === 'directory')
        .sort((a, b) => a.relativePath.split('/').length - b.relativePath.split('/').length);
      for (const entry of directoryEntries) {
        const destination = path.join(record.targetPath, ...entry.relativePath.split('/'));
        const existing = assertSafeTarget(destination);
        if (existing && !existing.isDirectory()) {
          throw new Error('Restore rollback directory entry has an unexpected filesystem type: ' + destination);
        }
        if (!existing) mutate(() => fs.mkdirSync(destination, { mode: 0o700 }));
      }
      for (const entry of record.entries.filter((item) => item.kind === 'file')) {
        const source = path.join(record.recoveryPath, ...entry.relativePath.split('/'));
        const destination = path.join(record.targetPath, ...entry.relativePath.split('/'));
        const existing = assertSafeTarget(destination);
        if (existing && !existing.isFile()) {
          throw new Error('Restore rollback file entry has an unexpected filesystem type: ' + destination);
        }
        const temporaryPath = destination + '.restore-recovery-' + crypto.randomUUID();
        mutate(() => fs.copyFileSync(source, temporaryPath, fs.constants.COPYFILE_EXCL));
        try {
          mutate(() => fs.renameSync(temporaryPath, destination));
          mutate(() => fs.chmodSync(destination, entry.mode));
        } catch (error) {
          try { mutate(() => fs.rmSync(temporaryPath, { force: true })); } catch { /* preserve original failure */ }
          throw error;
        }
      }
      // Apply directory modes deepest-first so restrictive parent modes do not
      // prevent restoration of descendants.
      for (const entry of [...directoryEntries].sort((a, b) =>
        b.relativePath.split('/').length - a.relativePath.split('/').length
      )) {
        mutate(() => fs.chmodSync(path.join(record.targetPath, ...entry.relativePath.split('/')), entry.mode));
      }
      mutate(() => fs.chmodSync(record.targetPath, record.mode));
      continue;
    }
    throw new Error('Restore recovery snapshot contains an unsupported rollback record.');
  }

  for (const record of snapshot.manifest.records) {
    if (record.kind === 'metadata') continue;
    const stat = assertSafeTarget(record.targetPath);
    if (record.state === 'absent') {
      if (stat) throw new Error('Restore rollback did not remove an originally absent target: ' + record.targetPath);
    } else if (record.kind === 'file') {
      if (!stat?.isFile() || stat.size !== record.size || (stat.mode & 0o7777) !== record.mode || sha256(record.targetPath) !== record.sha256) {
        throw new Error('Restore rollback file verification failed: ' + record.targetPath);
      }
    } else if (!stat?.isDirectory() || (stat.mode & 0o7777) !== record.mode
      || stableJson(inventoryDirectory(record.targetPath)) !== stableJson(record.entries)) {
      throw new Error('Restore rollback directory verification failed: ' + record.targetPath);
    }
  }
  return Object.freeze({ verified: true, recordCount: snapshot.manifest.records.length });
}
