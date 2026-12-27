#!/usr/bin/env node
/**
 * Transactional immutable release staging, activation and rollback engine (#693, #692, #694).
 *
 * Guarantees:
 *  - Active release (`<installRoot>/current`) is never mutated in place.
 *  - Candidate release is staged under `<installRoot>/releases/<releaseId>` with `npm ci --omit=dev`.
 *  - Candidate validation runs before activation without touching tenant DATA_DIR.
 *  - Activation swaps `<installRoot>/current` atomically via same-filesystem symlink rename.
 *  - Activation/readiness failure deterministically rolls back `current` to the previous release.
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

function assertSafeReleaseId(releaseId) {
  const clean = String(releaseId || '').trim();
  if (!/^[a-zA-Z0-9._-]{1,80}$/.test(clean) || clean === '.' || clean === '..') {
    throw new Error(`Invalid release identifier "${releaseId}".`);
  }
  return clean;
}

export function readCurrentReleaseTarget(installRoot) {
  const currentLink = path.join(installRoot, 'current');
  try {
    const stat = fs.lstatSync(currentLink);
    if (!stat.isSymbolicLink()) {
      throw new Error(`Activation pointer ${currentLink} is not a symbolic link; refusing mutation.`);
    }
    return fs.realpathSync(currentLink);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

export function swapCurrentSymlinkAtomically(installRoot, targetReleaseDir) {
  if (!fs.existsSync(targetReleaseDir)) {
    throw new Error(`Target release directory does not exist: ${targetReleaseDir}`);
  }
  const currentLink = path.join(installRoot, 'current');
  const tmpLink = path.join(installRoot, `.current.tmp.${process.pid}.${Date.now()}`);
  fs.symlinkSync(targetReleaseDir, tmpLink, 'dir');
  try {
    fs.renameSync(tmpLink, currentLink);
  } catch (error) {
    try {
      fs.rmSync(tmpLink, { force: true });
    } catch {
      // ignore
    }
    throw error;
  }
  return fs.realpathSync(currentLink);
}

export function defaultRunNpmCi(stagedDir, { npmBin = 'npm' } = {}) {
  if (!fs.existsSync(path.join(stagedDir, 'package-lock.json'))) {
    throw new Error(`Missing package-lock.json in staged release ${stagedDir}; refusing non-reproducible npm install.`);
  }
  const res = spawnSync(npmBin, ['--prefix', stagedDir, 'ci', '--omit=dev'], {
    encoding: 'utf8',
    stdio: 'pipe',
  });
  if (res.status !== 0) {
    throw new Error(`npm ci --omit=dev failed (exit ${res.status}): ${(res.stderr || res.stdout || '').trim()}`);
  }
}

export function stageCandidateRelease({
  installRoot,
  releaseId,
  populateRelease,
  runNpmCi = defaultRunNpmCi,
  validateCandidate = () => {},
}) {
  const safeId = assertSafeReleaseId(releaseId);
  const releasesDir = path.join(installRoot, 'releases');
  fs.mkdirSync(releasesDir, { recursive: true, mode: 0o755 });
  const stagedDir = path.join(releasesDir, safeId);
  if (fs.existsSync(stagedDir)) {
    throw new Error(`Release directory already exists: ${stagedDir}`);
  }

  fs.mkdirSync(stagedDir, { mode: 0o755 });
  try {
    if (typeof populateRelease === 'function') {
      populateRelease(stagedDir);
    }
    runNpmCi(stagedDir);
    validateCandidate(stagedDir);
    return { releaseId: safeId, stagedDir };
  } catch (error) {
    try {
      fs.rmSync(stagedDir, { recursive: true, force: true });
    } catch {
      // preserve original staging error
    }
    throw error;
  }
}

export function activateReleaseWithRollback({
  installRoot,
  stagedDir,
  stopService = () => {},
  startService = () => {},
  checkHealth = () => true,
}) {
  const previousRelease = readCurrentReleaseTarget(installRoot);
  let swapped = false;

  try {
    stopService();
    swapCurrentSymlinkAtomically(installRoot, stagedDir);
    swapped = true;
    startService();
    const healthy = checkHealth(stagedDir);
    if (healthy === false) {
      throw new Error('Candidate release failed post-activation readiness check.');
    }
    return {
      activated: fs.realpathSync(path.join(installRoot, 'current')),
      previousRelease,
      rolledBack: false,
    };
  } catch (activationError) {
    if (swapped && previousRelease && fs.existsSync(previousRelease)) {
      try {
        stopService();
      } catch {
        // best-effort stop before rollback
      }
      swapCurrentSymlinkAtomically(installRoot, previousRelease);
      try {
        startService();
      } catch {
        // service remains in recoverable stopped state on previous release
      }
    }
    activationError.rolledBack = Boolean(swapped && previousRelease);
    activationError.restoredRelease = previousRelease;
    throw activationError;
  }
}

export function convertInPlaceInstallLayout({
  installRoot,
  externalDataDir = null,
}) {
  const sharedDir = path.join(installRoot, 'shared');
  const runDir = path.join(sharedDir, 'run');
  const releasesDir = path.join(installRoot, 'releases');
  const journalPath = path.join(runDir, 'conversion.json');

  for (const target of [sharedDir, releasesDir]) {
    if (fs.existsSync(target) && !fs.lstatSync(target).isDirectory()) {
      throw new Error(`Conversion collision: ${target} exists and is not a directory.`);
    }
  }
  fs.mkdirSync(runDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(releasesDir, { recursive: true, mode: 0o755 });

  const fd = fs.openSync(journalPath, 'wx', 0o600);
  try {
    fs.writeFileSync(
      fd,
      JSON.stringify({
        version: 1,
        status: 'in_progress',
        startedAt: new Date().toISOString(),
        externalDataDir: externalDataDir ? path.resolve(externalDataDir) : null,
      }) + '\n',
    );
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }

  const inPlaceEnv = path.join(installRoot, '.env');
  const sharedEnv = path.join(sharedDir, '.env');
  if (fs.existsSync(inPlaceEnv) && !fs.existsSync(sharedEnv)) {
    fs.copyFileSync(inPlaceEnv, sharedEnv, fs.constants.COPYFILE_EXCL);
  }

  const completedTmp = path.join(runDir, `.conversion.tmp.${process.pid}`);
  const cfd = fs.openSync(completedTmp, 'wx', 0o600);
  try {
    fs.writeFileSync(
      cfd,
      JSON.stringify({
        version: 1,
        status: 'completed',
        completedAt: new Date().toISOString(),
        externalDataDir: externalDataDir ? path.resolve(externalDataDir) : null,
      }) + '\n',
    );
    fs.fsyncSync(cfd);
  } finally {
    fs.closeSync(cfd);
  }
  fs.renameSync(completedTmp, journalPath);

  return { sharedDir, releasesDir, sharedEnv: fs.existsSync(sharedEnv) ? sharedEnv : null, externalDataDir };
}
