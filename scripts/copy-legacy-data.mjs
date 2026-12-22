import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CHUNK_SIZE = 1024 * 1024;
const FILE_MODE = 0o640;
const DIRECTORY_MODE = 0o750;

/**
 * Build a deterministic manifest for the legacy data tree without following
 * symlinks. Only directories and regular files are accepted.
 */
export function inspectLegacyDataTree({ installRoot, sourceDirectory, destinationDirectory }) {
  const root = validateAbsolutePath(installRoot, 'installation root');
  const expectedSource = path.join(root, 'src', 'data');
  const source = validateAbsolutePath(sourceDirectory ?? expectedSource, 'source directory');
  const destination = validateAbsolutePath(destinationDirectory, 'destination directory');
  if (source !== expectedSource) {
    throw new Error('Migration source must be exactly the legacy <installation.root>/src/data directory');
  }
  if (isWithin(source, destination) || isWithin(destination, source)) {
    throw new Error('Source and destination must not contain one another');
  }

  const sourceStat = fs.lstatSync(source);
  if (sourceStat.isSymbolicLink() || !sourceStat.isDirectory()) {
    throw new Error('Legacy data source must be an existing real directory');
  }
  const sourceReal = fs.realpathSync(source);
  if (sourceReal !== source) {
    throw new Error('Legacy data source path must not traverse a symbolic link');
  }

  assertSafeDestinationParent(path.dirname(destination));
  if (fs.existsSync(destination) || isSymlinkAt(destination)) {
    throw new Error('Migration destination already exists; refusing to overwrite it');
  }

  const entries = [];
  function walk(directory, relative = '') {
    const names = fs.readdirSync(directory).sort();
    for (const name of names) {
      const absolute = path.join(directory, name);
      const rel = relative ? path.join(relative, name) : name;
      const stat = fs.lstatSync(absolute);
      if (stat.isSymbolicLink()) throw new Error('Symbolic links are not permitted in legacy data: ' + rel);
      if (stat.isDirectory()) {
        entries.push({ path: rel, type: 'directory', mode: DIRECTORY_MODE });
        walk(absolute, rel);
      } else if (stat.isFile()) {
        const digest = hashRegularFile(absolute, stat);
        entries.push({ path: rel, type: 'file', size: stat.size, sha256: digest, mode: FILE_MODE });
      } else {
        throw new Error('Unsupported special filesystem entry in legacy data: ' + rel);
      }
    }
  }
  walk(source);
  if (entries.length === 0) throw new Error('Legacy data source is empty; there is no data to migrate');
  return Object.freeze({
    sourceDirectory: source,
    destinationDirectory: destination,
    entries: Object.freeze(entries.map((entry) => Object.freeze(entry))),
    fileCount: entries.filter((entry) => entry.type === 'file').length,
    directoryCount: entries.filter((entry) => entry.type === 'directory').length,
    totalBytes: entries.reduce((total, entry) => total + (entry.size ?? 0), 0),
  });
}

/**
 * Copy a previously inspected legacy tree to a new, non-existing destination.
 * Source bytes are re-hashed while copying and the completed destination is
 * independently inspected before success is returned. The source is untouched.
 */
export function copyAndVerifyLegacyData({
  installRoot,
  sourceDirectory,
  destinationDirectory,
  uid,
  gid,
  onAfterCopyFile,
} = {}) {
  if (!Number.isInteger(uid) || uid < 0 || !Number.isInteger(gid) || gid < 0) {
    throw new Error('Explicit numeric service uid and gid are required');
  }
  const plan = inspectLegacyDataTree({ installRoot, sourceDirectory, destinationDirectory });
  const sourceBefore = JSON.stringify(plan.entries);
  fs.mkdirSync(plan.destinationDirectory, { mode: DIRECTORY_MODE });
  try {
    fs.chownSync(plan.destinationDirectory, uid, gid);
    fs.chmodSync(plan.destinationDirectory, DIRECTORY_MODE);
    for (const entry of plan.entries) {
      const from = path.join(plan.sourceDirectory, entry.path);
      const to = path.join(plan.destinationDirectory, entry.path);
      if (entry.type === 'directory') {
        fs.mkdirSync(to, { mode: DIRECTORY_MODE });
        fs.chownSync(to, uid, gid);
        fs.chmodSync(to, DIRECTORY_MODE);
        continue;
      }
      copyRegularFile(from, to, entry, uid, gid);
      onAfterCopyFile?.(entry.path);
    }

    const destinationManifest = inspectCopiedTree(plan.destinationDirectory, uid, gid);
    if (JSON.stringify(destinationManifest) !== sourceBefore) {
      throw new Error('Destination manifest differs from the verified source manifest');
    }
    const sourceAfter = inspectLegacyDataTree({
      installRoot,
      sourceDirectory: plan.sourceDirectory,
      destinationDirectory: plan.destinationDirectory + '.verification-placeholder',
    });
    if (JSON.stringify(sourceAfter.entries) !== sourceBefore) {
      throw new Error('Legacy source changed while the data copy was in progress');
    }
    for (const entry of [...plan.entries].filter((item) => item.type === 'directory').reverse()) {
      fsyncDirectory(path.join(plan.destinationDirectory, entry.path));
    }
    fsyncDirectory(plan.destinationDirectory);
    return {
      ...plan,
      verified: true,
      manifest: plan.entries,
    };
  } catch (error) {
    // Deliberately retain an incomplete destination for inspection. Never
    // recursively delete operator data as an automatic error-recovery action.
    throw new Error('Legacy data copy did not complete; source remains untouched and destination may be incomplete at '
      + plan.destinationDirectory + ': ' + error.message);
  }
}

function copyRegularFile(source, destination, expected, uid, gid) {
  const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0);
  const sourceFd = fs.openSync(source, flags);
  let destinationFd;
  try {
    const before = fs.fstatSync(sourceFd);
    if (!before.isFile() || before.size !== expected.size) {
      throw new Error('Source file changed before copy: ' + expected.path);
    }
    const pathStat = fs.lstatSync(source);
    if (pathStat.isSymbolicLink() || pathStat.dev !== before.dev || pathStat.ino !== before.ino) {
      throw new Error('Source file changed during safe open: ' + expected.path);
    }
    destinationFd = fs.openSync(destination, 'wx', 0o600);
    const hash = crypto.createHash('sha256');
    const buffer = Buffer.allocUnsafe(CHUNK_SIZE);
    let position = 0;
    while (true) {
      const bytesRead = fs.readSync(sourceFd, buffer, 0, buffer.length, position);
      if (bytesRead === 0) break;
      hash.update(buffer.subarray(0, bytesRead));
      let written = 0;
      while (written < bytesRead) {
        written += fs.writeSync(destinationFd, buffer, written, bytesRead - written);
      }
      position += bytesRead;
    }
    const after = fs.fstatSync(sourceFd);
    if (after.size !== before.size || after.mtimeMs !== before.mtimeMs || position !== expected.size
        || hash.digest('hex') !== expected.sha256) {
      throw new Error('Source file changed or digest mismatch during copy: ' + expected.path);
    }
    fs.fchownSync(destinationFd, uid, gid);
    fs.fchmodSync(destinationFd, FILE_MODE);
    fs.fsyncSync(destinationFd);
  } finally {
    if (destinationFd !== undefined) fs.closeSync(destinationFd);
    fs.closeSync(sourceFd);
  }
}

function inspectCopiedTree(root, uid, gid) {
  const rootStat = fs.lstatSync(root);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory() || rootStat.uid !== uid
      || rootStat.gid !== gid || (rootStat.mode & 0o777) !== DIRECTORY_MODE) {
    throw new Error('Destination root ownership or permissions differ from policy');
  }
  const entries = [];
  function walk(directory, relative = '') {
    for (const name of fs.readdirSync(directory).sort()) {
      const absolute = path.join(directory, name);
      const rel = relative ? path.join(relative, name) : name;
      const stat = fs.lstatSync(absolute);
      if (stat.isSymbolicLink()) throw new Error('Symlink appeared in destination: ' + rel);
      if (stat.isDirectory()) {
        if (stat.uid !== uid || stat.gid !== gid || (stat.mode & 0o777) !== DIRECTORY_MODE) {
          throw new Error('Destination directory ownership or permissions differ from policy: ' + rel);
        }
        entries.push({ path: rel, type: 'directory', mode: DIRECTORY_MODE });
        walk(absolute, rel);
      } else if (stat.isFile()) {
        if (stat.uid !== uid || stat.gid !== gid || (stat.mode & 0o777) !== FILE_MODE) {
          throw new Error('Destination file ownership or permissions differ from policy: ' + rel);
        }
        entries.push({ path: rel, type: 'file', size: stat.size, sha256: hashRegularFile(absolute, stat), mode: FILE_MODE });
      } else {
        throw new Error('Unsupported destination entry: ' + rel);
      }
    }
  }
  walk(root);
  return entries;
}

function hashRegularFile(filePath, expectedStat) {
  const fd = fs.openSync(filePath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || (expectedStat && (stat.dev !== expectedStat.dev || stat.ino !== expectedStat.ino))) {
      throw new Error('File changed during inspection: ' + filePath);
    }
    const hash = crypto.createHash('sha256');
    const buffer = Buffer.allocUnsafe(CHUNK_SIZE);
    let position = 0;
    while (true) {
      const bytesRead = fs.readSync(fd, buffer, 0, buffer.length, position);
      if (bytesRead === 0) break;
      hash.update(buffer.subarray(0, bytesRead));
      position += bytesRead;
    }
    const after = fs.fstatSync(fd);
    if (after.size !== stat.size || position !== stat.size || after.mtimeMs !== stat.mtimeMs) {
      throw new Error('File changed while hashing: ' + filePath);
    }
    return hash.digest('hex');
  } finally {
    fs.closeSync(fd);
  }
}

function assertSafeDestinationParent(directory) {
  const absolute = path.resolve(directory);
  let current = absolute;
  while (true) {
    const stat = fs.lstatSync(current);
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new Error('Destination parent path must contain only real directories: ' + current);
    }
    const stickyRootTempDirectory = stat.uid === 0 && (stat.mode & 0o1000) !== 0;
    if ((stat.mode & 0o022) !== 0 && !stickyRootTempDirectory) {
      throw new Error('Destination parent directory must not be group- or other-writable: ' + current);
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
}

function isWithin(parent, child) {
  const relative = path.relative(parent, child);
  return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative));
}

function isSymlinkAt(filePath) {
  try { return fs.lstatSync(filePath).isSymbolicLink(); } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

function validateAbsolutePath(value, label) {
  if (typeof value !== 'string' || !path.isAbsolute(value) || /[\r\n\0]/.test(value)) {
    throw new Error(label + ' must be an absolute path without control characters');
  }
  return path.resolve(value);
}

function fsyncDirectory(directory) {
  const fd = fs.openSync(directory, fs.constants.O_RDONLY);
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

function parseArgs(args) {
  const options = {};
  for (let index = 0; index < args.length; index += 1) {
    const option = args[index];
    const value = args[index + 1];
    if (!['--install-root', '--source', '--destination', '--uid', '--gid', '--apply'].includes(option)) {
      throw new Error('Usage: node copy-legacy-data.mjs --install-root <path> --destination <path> --uid <uid> --gid <gid> [--source <path>] [--apply]');
    }
    if (option === '--apply') {
      if (options.apply) throw new Error('Duplicate --apply option');
      options.apply = true;
      continue;
    }
    if (value === undefined || value.startsWith('--')) throw new Error('Missing value for ' + option);
    const key = {
      '--install-root': 'installRoot',
      '--source': 'sourceDirectory',
      '--destination': 'destinationDirectory',
      '--uid': 'uid',
      '--gid': 'gid',
    }[option];
    if (Object.hasOwn(options, key)) throw new Error('Duplicate option: ' + option);
    options[key] = ['uid', 'gid'].includes(key) ? Number(value) : value;
    index += 1;
  }
  if (!options.installRoot || !options.destinationDirectory || !Number.isInteger(options.uid) || !Number.isInteger(options.gid)) {
    throw new Error('Usage: node copy-legacy-data.mjs --install-root <path> --destination <path> --uid <uid> --gid <gid> [--source <path>] [--apply]');
  }
  return options;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const options = parseArgs(process.argv.slice(2));
    const plan = inspectLegacyDataTree(options);
    if (!options.apply) {
      process.stdout.write(JSON.stringify({
        applied: false,
        sourceDirectory: plan.sourceDirectory,
        destinationDirectory: plan.destinationDirectory,
        fileCount: plan.fileCount,
        directoryCount: plan.directoryCount,
        totalBytes: plan.totalBytes,
        manifest: plan.entries,
      }, null, 2) + '\n');
    } else {
      if (typeof process.getuid === 'function' && process.getuid() !== 0) {
        throw new Error('Applying a system-wide data copy requires root privileges');
      }
      const result = copyAndVerifyLegacyData(options);
      process.stdout.write(JSON.stringify({
        applied: true,
        verified: result.verified,
        sourceDirectory: result.sourceDirectory,
        destinationDirectory: result.destinationDirectory,
        fileCount: result.fileCount,
        directoryCount: result.directoryCount,
        totalBytes: result.totalBytes,
        manifest: result.manifest,
      }, null, 2) + '\n');
    }
  } catch (error) {
    process.stderr.write('Error: ' + error.message + '\n');
    process.exit(1);
  }
}
