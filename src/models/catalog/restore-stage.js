import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isImmutableRestorePlan } from './restore-plan.js';

function requireAbsolutePath(value, label) {
  if (typeof value !== 'string' || !path.isAbsolute(value)) {
    throw new TypeError('Restore staging requires an absolute ' + label + '.');
  }
  return path.resolve(value);
}

function isWithin(root, target) {
  const relative = path.relative(root, target);
  return relative !== '' && relative !== '..'
    && !relative.startsWith('..' + path.sep)
    && !path.isAbsolute(relative);
}

function freezeTree(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) freezeTree(child);
  return Object.freeze(value);
}

/**
 * Create a separate path-only view of a validated restore plan for one private
 * staging workspace. The canonical target plan is never mutated and target
 * generation claims are deliberately not copied into the staging view.
 *
 * Filesystem trust checks and exclusive creation of stageRoot are the caller's
 * responsibility; this function performs no filesystem operations.
 */
export function createRestoreStagePlan(plan, { dataDir, stageRoot } = {}) {
  if (!isImmutableRestorePlan(plan) || !plan.targetIdentity || !Array.isArray(plan.databases)) {
    throw new TypeError('A validated immutable restore plan is required.');
  }
  const canonicalDataDir = requireAbsolutePath(dataDir, 'Catalog DATA_DIR');
  const root = requireAbsolutePath(stageRoot, 'staging root');
  if (!isWithin(canonicalDataDir, root)) {
    throw new TypeError('Restore staging root must be a child of the canonical Catalog DATA_DIR.');
  }

  const remap = (value, label) => {
    const finalTargetPath = requireAbsolutePath(value, label);
    if (!isWithin(canonicalDataDir, finalTargetPath)) {
      throw new TypeError('Restore target is outside the canonical Catalog DATA_DIR: ' + label + '.');
    }
    const relative = path.relative(canonicalDataDir, finalTargetPath);
    const stagedPath = path.resolve(root, relative);
    if (!isWithin(root, stagedPath)) {
      throw new TypeError('Restore staging path escapes its operation root: ' + label + '.');
    }
    return { path: stagedPath, finalTargetPath, relativePath: relative.split(path.sep).join('/') };
  };

  const mapList = (values, label) => values.map((value, index) => remap(value, label + '[' + index + ']'));
  const databases = plan.databases.map((database, index) => {
    const mapped = remap(database.targetPath, 'database[' + index + ']');
    return {
      ...database,
      targetPath: mapped.path,
      finalTargetPath: mapped.finalTargetPath,
      relativePath: mapped.relativePath,
      sidecars: database.sidecars.map((sidecar, sidecarIndex) => {
        const staged = remap(sidecar.targetPath, 'database[' + index + '].sidecars[' + sidecarIndex + ']');
        return {
          ...sidecar,
          targetPath: staged.path,
          finalTargetPath: staged.finalTargetPath,
          relativePath: staged.relativePath,
          claimId: null,
        };
      }),
      claimId: null,
    };
  });
  const attachmentsRoot = remap(plan.attachments.rootPath, 'attachments root');
  const attachmentFiles = plan.attachments.files.map((file, index) => {
    const staged = remap(file.targetPath, 'attachment[' + index + ']');
    return {
      ...file,
      targetPath: staged.path,
      finalTargetPath: staged.finalTargetPath,
      stagedRelativePath: path.relative(root, staged.path).split(path.sep).join('/'),
    };
  });
  const appTargets = plan.appTargets.map((target, index) => {
    const directory = remap(target.destDir, 'module directory[' + index + ']');
    const database = remap(target.destPath, 'module database[' + index + ']');
    return {
      ...target,
      destDir: directory.path,
      finalDestDir: directory.finalTargetPath,
      destPath: database.path,
      finalDestPath: database.finalTargetPath,
      sidecars: target.sidecars.map((sidecar, sidecarIndex) =>
        remap(sidecar, 'module sidecar[' + index + '][' + sidecarIndex + ']').path
      ),
      finalSidecars: [...target.sidecars],
    };
  });
  const mappedBooks = remap(plan.booksDbPath, 'Books database');
  const mappedErp = remap(plan.erpDbPath, 'ERP database');
  const mappedAttachmentFiles = attachmentFiles.map((file) => file.targetPath);
  const directoryTargets = plan.directoryTargets.map((target, index) => ({
    ...target,
    finalTargetPath: target.targetPath,
    targetPath: remap(target.targetPath, 'directory target[' + index + ']').path,
    claimId: null,
  }));
  const trustTargets = [...new Set([
    path.dirname(root),
    root,
    ...databases.flatMap((database) => [
      database.targetPath,
      ...database.sidecars.map((sidecar) => sidecar.targetPath),
    ]),
    ...attachmentFiles.map((file) => file.targetPath),
    ...directoryTargets.map((target) => target.targetPath),
    ...appTargets.flatMap((target) => [target.destDir, target.destPath, ...target.sidecars]),
    ...[mappedBooks.path, ...mapList(plan.booksSidecars, 'Books sidecar').map((item) => item.path)],
    ...[mappedErp.path, ...mapList(plan.erpSidecars, 'ERP sidecar').map((item) => item.path)],
    attachmentsRoot.path,
  ])];

  return freezeTree({
    ...plan,
    stageRoot: root,
    booksDbPath: mappedBooks.path,
    finalBooksDbPath: mappedBooks.finalTargetPath,
    booksSidecars: mapList(plan.booksSidecars, 'Books sidecar').map((item) => item.path),
    finalBooksSidecars: [...plan.booksSidecars],
    attachmentsDir: attachmentsRoot.path,
    finalAttachmentsDir: attachmentsRoot.finalTargetPath,
    attachments: {
      ...plan.attachments,
      rootPath: attachmentsRoot.path,
      finalRootPath: attachmentsRoot.finalTargetPath,
      files: attachmentFiles,
    },
    attachmentPaths: mappedAttachmentFiles,
    attachmentFiles,
    erpDbPath: mappedErp.path,
    finalErpDbPath: mappedErp.finalTargetPath,
    erpSidecars: mapList(plan.erpSidecars, 'ERP sidecar').map((item) => item.path),
    finalErpSidecars: [...plan.erpSidecars],
    appTargets,
    databases,
    directoryTargets,
    trustTargets,
    optionalTrustTargets: [...new Set([
      ...databases.flatMap((database) => database.sidecars.map((sidecar) => sidecar.targetPath)),
      ...appTargets.flatMap((target) => target.sidecars),
    ])],
    claimInventory: [],
    targetClaims: [],
    rollbackTargets: [],
    recoveryDestinations: [],
    recovery: { rootPath: null, destinations: [] },
    preRestoreBackupPath: null,
  });
}


function assertStagePath(stageRoot, target, label) {
  const resolved = requireAbsolutePath(target, label);
  if (!isWithin(stageRoot, resolved)) {
    throw new TypeError('Restore stage write escapes its operation root: ' + label + '.');
  }
  return resolved;
}

function ensureStageDirectory(stageRoot, target, createdDirectories) {
  const resolved = assertStagePath(stageRoot, target, 'staging directory');
  const relative = path.relative(stageRoot, resolved);
  let current = stageRoot;
  for (const component of relative.split(path.sep).filter(Boolean)) {
    current = path.join(current, component);
    let stat = null;
    try {
      stat = fs.lstatSync(current);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    if (stat) {
      if (stat.isSymbolicLink() || !stat.isDirectory() || !createdDirectories.includes(current)) {
        throw new TypeError('Restore staging directory is pre-existing, unowned or not a real directory.');
      }
      continue;
    }
    fs.mkdirSync(current, { mode: 0o700 });
    createdDirectories.push(current);
  }
}

function requireBuffer(value, label) {
  if (!Buffer.isBuffer(value)) {
    throw new TypeError('Restore staging requires validated bytes for ' + label + '.');
  }
}

function assertPrivateStageObject(target, expectedType) {
  const stat = fs.lstatSync(target);
  const isDirectory = expectedType === 'directory';
  if (stat.isSymbolicLink()
    || (isDirectory ? !stat.isDirectory() : !stat.isFile())
    || (typeof process.getuid === 'function' && stat.uid !== process.getuid())
    || (stat.mode & 0o777) !== (isDirectory ? 0o700 : 0o600)) {
    throw new TypeError('Restore stage object has an unsafe type, owner or private mode: ' + target);
  }
  return stat;
}

/**
 * Exclusively materialise validated restore payloads beneath an already
 * exclusively-created and trust-audited stage root. This function never
 * accesses target claims, Catalog rows, active contexts or final target paths.
 */
export function writeRestoreStagePayloads(stagePlan, {
  booksDbBytes,
  erpDbBytes = null,
  appDbEntries = [],
  attachmentFiles = [],
  onFileWritten = null,
} = {}) {
  if (!stagePlan || typeof stagePlan !== 'object' || !Array.isArray(stagePlan.appTargets)
    || !Array.isArray(stagePlan.attachmentPaths)) {
    throw new TypeError('A restore staging path plan is required.');
  }
  const stageRoot = requireAbsolutePath(stagePlan.stageRoot, 'staging root');
  assertPrivateStageObject(stageRoot, 'directory');
  if (onFileWritten !== null && typeof onFileWritten !== 'function') {
    throw new TypeError('Restore staging file-write observer must be a function.');
  }
  requireBuffer(booksDbBytes, 'the Books database');

  const createdDirectories = [];
  const createdFiles = [];
  const destinations = [];
  const addFile = (target, bytes, label) => {
    const resolved = assertStagePath(stageRoot, target, label);
    requireBuffer(bytes, label);
    destinations.push({ path: resolved, bytes, label });
  };

  addFile(stagePlan.booksDbPath, booksDbBytes, 'Books database');
  if (erpDbBytes !== null && stagePlan.erpDbPath) {
    addFile(stagePlan.erpDbPath, erpDbBytes, 'ERP database');
  }
  for (const target of stagePlan.appTargets) {
    const entry = appDbEntries.find((item) => item.appDir === target.appDir);
    if (!entry) throw new TypeError('Restore staging is missing a satellite payload: ' + target.appDir + '.');
    addFile(target.destPath, entry.data, 'satellite database ' + target.appDir);
  }
  if (attachmentFiles.length !== stagePlan.attachmentPaths.length) {
    throw new TypeError('Restore staging attachment payload count does not match its immutable plan.');
  }
  for (let index = 0; index < attachmentFiles.length; index += 1) {
    addFile(stagePlan.attachmentPaths[index], attachmentFiles[index].data, 'attachment ' + index);
  }
  const uniqueDestinations = new Set(destinations.map((item) => item.path));
  if (uniqueDestinations.size !== destinations.length) {
    throw new TypeError('Restore staging plan contains duplicate materialisation paths.');
  }

  try {
    const plannedDirectories = [
      ...stagePlan.directoryTargets.map((target) => target.targetPath),
      stagePlan.attachmentsDir,
      ...stagePlan.appTargets.map((target) => target.destDir),
      path.dirname(stagePlan.booksDbPath),
      ...(stagePlan.erpDbPath ? [path.dirname(stagePlan.erpDbPath)] : []),
      ...destinations.map((item) => path.dirname(item.path)),
    ];
    for (const directory of [...new Set(plannedDirectories)]) {
      ensureStageDirectory(stageRoot, directory, createdDirectories);
    }
    for (const item of destinations) {
      ensureStageDirectory(stageRoot, path.dirname(item.path), createdDirectories);
      const descriptor = fs.openSync(item.path, 'wx', 0o600);
      createdFiles.push(item.path);
      try {
        fs.writeFileSync(descriptor, item.bytes);
        fs.fsyncSync(descriptor);
      } finally {
        fs.closeSync(descriptor);
      }
      onFileWritten?.(Object.freeze({
        path: item.path,
        label: item.label,
        fileCount: createdFiles.length,
      }));
    }
  } catch (error) {
    for (const file of [...createdFiles].reverse()) {
      try { fs.unlinkSync(file); } catch { /* remove only paths opened by this invocation */ }
    }
    for (const directory of [...createdDirectories].reverse()) {
      try { fs.rmdirSync(directory); } catch { /* leave non-empty or changed directories untouched */ }
    }
    throw error;
  }

  return Object.freeze({
    stageRoot,
    createdFiles: Object.freeze([...createdFiles]),
    createdDirectories: Object.freeze([...createdDirectories]),
  });
}


function collectStageObjects(stageRoot, current = stageRoot, files = [], directories = []) {
  const stat = fs.lstatSync(current);
  if (stat.isSymbolicLink()) throw new TypeError('Restore stage contains a symbolic link.');
  if (stat.isDirectory()) {
    directories.push(current);
    for (const name of fs.readdirSync(current)) {
      collectStageObjects(stageRoot, path.join(current, name), files, directories);
    }
    return { files, directories };
  }
  if (!stat.isFile()) throw new TypeError('Restore stage contains a non-regular filesystem object.');
  files.push(current);
  return { files, directories };
}

/**
 * Verify the exact staged file/directory inventory after all database handles
 * have closed. The caller supplies the database-level integrity/schema check;
 * this helper independently verifies filesystem types, exact inventory,
 * lengths and SHA-256 digests, and rejects all remaining SQLite sidecars.
 */
export function verifyRestoreStageInventory(stagePlan, { verifyDatabase } = {}) {
  if (typeof verifyDatabase !== 'function') {
    throw new TypeError('Restore stage verification requires a database integrity verifier.');
  }
  const stageRoot = requireAbsolutePath(stagePlan?.stageRoot, 'staging root');
  assertPrivateStageObject(stageRoot, 'directory');

  const databaseEntries = [
    { path: stagePlan.booksDbPath, finalTargetPath: stagePlan.finalBooksDbPath, targetRole: 'books-database', moduleType: 'books' },
    ...(stagePlan.erpDbPath ? [{ path: stagePlan.erpDbPath, finalTargetPath: stagePlan.finalErpDbPath, targetRole: 'erp-database', moduleType: null }] : []),
    ...stagePlan.appTargets.map((target) => ({
      path: target.destPath,
      finalTargetPath: target.finalDestPath,
      targetRole: target.targetRole,
      moduleType: target.moduleType,
    })),
  ];
  const attachmentEntries = stagePlan.attachmentPaths.map((filePath, index) => ({
    path: filePath,
    finalTargetPath: stagePlan.attachments.files[index]?.finalTargetPath
      || stagePlan.attachments.files[index]?.targetPath,
    targetRole: 'attachment-file',
    moduleType: null,
  }));
  const expectedEntries = [...databaseEntries, ...attachmentEntries];
  const expectedFiles = expectedEntries.map((entry) =>
    assertStagePath(stageRoot, entry.path, entry.targetRole)
  );
  if (new Set(expectedFiles).size !== expectedFiles.length) {
    throw new TypeError('Restore stage verification found duplicate planned files.');
  }

  const sidecars = [
    ...stagePlan.booksSidecars,
    ...stagePlan.erpSidecars,
    ...stagePlan.appTargets.flatMap((target) => target.sidecars),
  ];
  for (const sidecar of new Set(sidecars)) {
    const resolved = assertStagePath(stageRoot, sidecar, 'SQLite sidecar');
    try {
      fs.lstatSync(resolved);
      throw new TypeError('Restore stage still contains an unaccounted SQLite sidecar.');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }

  const actual = collectStageObjects(stageRoot);
  for (const directory of actual.directories) assertPrivateStageObject(directory, 'directory');
  for (const filePath of actual.files) assertPrivateStageObject(filePath, 'file');
  const expectedFileSet = new Set(expectedFiles);
  if (actual.files.length !== expectedFileSet.size
    || actual.files.some((filePath) => !expectedFileSet.has(filePath))) {
    throw new TypeError('Restore stage file inventory does not match the immutable plan.');
  }
  const expectedDirectories = new Set([stageRoot]);
  const addDirectoryTree = (target) => {
    const resolved = assertStagePath(stageRoot, target, 'planned directory');
    let current = resolved;
    while (isWithin(stageRoot, current)) {
      expectedDirectories.add(current);
      current = path.dirname(current);
    }
  };
  for (const target of stagePlan.directoryTargets) addDirectoryTree(target.targetPath);
  addDirectoryTree(stagePlan.attachmentsDir);
  for (const target of stagePlan.appTargets) addDirectoryTree(target.destDir);
  for (const filePath of expectedFiles) addDirectoryTree(path.dirname(filePath));
  if (actual.directories.length !== expectedDirectories.size
    || actual.directories.some((directory) => !expectedDirectories.has(directory))) {
    throw new TypeError('Restore stage directory inventory does not match the immutable plan.');
  }

  const files = expectedEntries.map((entry) => {
    const stat = fs.lstatSync(entry.path);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new TypeError('Restore stage contains an unsafe planned file.');
    }
    if (entry.targetRole !== 'attachment-file'
      && verifyDatabase({
        path: entry.path,
        moduleType: entry.moduleType,
        targetRole: entry.targetRole,
        finalTargetPath: entry.finalTargetPath,
      }) !== true) {
      throw new TypeError('Restore stage database integrity/schema verification failed.');
    }
    const bytes = fs.readFileSync(entry.path);
    return Object.freeze({
      path: entry.path,
      finalTargetPath: entry.finalTargetPath,
      targetRole: entry.targetRole,
      moduleType: entry.moduleType,
      byteLength: bytes.length,
      sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
    });
  });

  // The database verifier opens and closes every staged database. Re-scan
  // after those handles close so verifier-created sidecars or other late
  // filesystem changes cannot escape the final inventory/hash boundary.
  for (const sidecar of new Set(sidecars)) {
    try {
      fs.lstatSync(assertStagePath(stageRoot, sidecar, 'SQLite sidecar'));
      throw new TypeError('Restore stage retained a SQLite sidecar after database verification.');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  const finalActual = collectStageObjects(stageRoot);
  for (const directory of finalActual.directories) assertPrivateStageObject(directory, 'directory');
  for (const filePath of finalActual.files) assertPrivateStageObject(filePath, 'file');
  if (finalActual.files.length !== expectedFileSet.size
    || finalActual.files.some((filePath) => !expectedFileSet.has(filePath))
    || finalActual.directories.length !== expectedDirectories.size
    || finalActual.directories.some((directory) => !expectedDirectories.has(directory))) {
    throw new TypeError('Restore stage inventory changed while database verification was running.');
  }
  return Object.freeze({
    operationId: stagePlan.operationId,
    stageRoot,
    files: Object.freeze(files),
    directories: Object.freeze([...finalActual.directories]),
  });
}
