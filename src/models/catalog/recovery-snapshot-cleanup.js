/**
 * Safe, explicitly authorised cleanup of Catalog restore recovery snapshots (#875).
 *
 * Never deletes active recovery manifests, symlinks, or paths outside the
 * configured containment root. Always requires explicit operator, reason,
 * and confirm: true for destructive cleanup.
 */

import fs from 'node:fs';
import path from 'node:path';

export class SnapshotCleanupError extends Error {
  constructor(message, status = 400, code = 'SNAPSHOT_CLEANUP_ERROR') {
    super(message);
    this.name = 'SnapshotCleanupError';
    this.status = status;
    this.code = code;
  }
}

function assertContained(rootDir, targetPath) {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(targetPath);
  if (resolvedTarget === resolvedRoot || !resolvedTarget.startsWith(resolvedRoot + path.sep)) {
    throw new SnapshotCleanupError(`Path "${targetPath}" escapes containment root "${resolvedRoot}".`, 403, 'PATH_ESCAPE_DENIED');
  }
  return resolvedTarget;
}

export function planRecoverySnapshotCleanup({ rootDir, maxAgeMs = 7 * 24 * 60 * 60 * 1000, nowMs = Date.now(), activeSnapshotNames = [] } = {}) {
  const resolvedRoot = path.resolve(rootDir);
  if (!fs.existsSync(resolvedRoot)) {
    return { rootDir: resolvedRoot, eligible: [], skipped: [] };
  }
  const activeSet = new Set(activeSnapshotNames);
  const eligible = [];
  const skipped = [];

  for (const entry of fs.readdirSync(resolvedRoot)) {
    if (!entry.includes('.pre-v') && !entry.endsWith('.bak') && !entry.startsWith('restore-recovery-')) {
      continue;
    }
    const full = assertContained(resolvedRoot, path.join(resolvedRoot, entry));
    const stat = fs.lstatSync(full);
    if (stat.isSymbolicLink()) {
      skipped.push({ name: entry, path: full, reason: 'SYMLINK_REFUSED' });
      continue;
    }
    if (activeSet.has(entry)) {
      skipped.push({ name: entry, path: full, reason: 'ACTIVE_RECOVERY_JOURNAL' });
      continue;
    }
    const ageMs = nowMs - stat.mtimeMs;
    if (ageMs < maxAgeMs) {
      skipped.push({ name: entry, path: full, reason: 'WITHIN_RETENTION_WINDOW' });
      continue;
    }
    eligible.push({ name: entry, path: full, sizeBytes: stat.size, ageMs });
  }
  return { rootDir: resolvedRoot, eligible, skipped };
}

export function executeRecoverySnapshotCleanup({ rootDir, operator, reason, confirm = false, maxAgeMs = 7 * 24 * 60 * 60 * 1000, nowMs = Date.now(), activeSnapshotNames = [] } = {}) {
  if (!operator || !String(operator).trim() || !reason || !String(reason).trim()) {
    throw new SnapshotCleanupError('Explicit operator and reason are required for recovery snapshot cleanup.', 400, 'AUDIT_METADATA_REQUIRED');
  }
  const plan = planRecoverySnapshotCleanup({ rootDir, maxAgeMs, nowMs, activeSnapshotNames });
  if (!confirm) {
    return { mode: 'dry-run', operator: String(operator).trim(), reason: String(reason).trim(), deleted: [], ...plan };
  }
  const deleted = [];
  for (const item of plan.eligible) {
    assertContained(plan.rootDir, item.path);
    const st = fs.lstatSync(item.path);
    if (st.isSymbolicLink()) continue;
    fs.rmSync(item.path, { recursive: st.isDirectory(), force: false });
    deleted.push(item);
  }
  return {
    mode: 'executed',
    operator: String(operator).trim(),
    reason: String(reason).trim(),
    deleted,
    skipped: plan.skipped,
    executedAt: new Date(nowMs).toISOString(),
  };
}
