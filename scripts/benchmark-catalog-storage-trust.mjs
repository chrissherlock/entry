#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { createCatalogStorageTrustAuditor } from './catalog-storage-trust.mjs';

export const BENCHMARK_PROFILES = Object.freeze({
  baseline: Object.freeze({ systems: 100, totalObjects: 25_000, attachments: 10_000, depth: 16 }),
  large: Object.freeze({ systems: 5_000, totalObjects: 1_000_000, attachments: 500_000, depth: 32 }),
  boundary: Object.freeze({ systems: 10_000, totalObjects: 2_000_000, attachments: 1_000_000, depth: 64 }),
});

export function calculateFixturePlan(profile) {
  if (!profile || !Number.isSafeInteger(profile.systems) || profile.systems < 1
    || !Number.isSafeInteger(profile.totalObjects) || profile.totalObjects < 1
    || !Number.isSafeInteger(profile.attachments) || profile.attachments < 0
    || !Number.isSafeInteger(profile.depth) || profile.depth < 4) {
    throw new Error('A valid system, object, attachment and depth profile is required.');
  }
  const fixedObjects = 4 + (profile.systems * (profile.depth + 2)) + profile.attachments;
  const auxiliaryFileCount = profile.totalObjects - fixedObjects;
  if (auxiliaryFileCount < 0) {
    throw new Error('The requested object budget is too small for the selected systems, attachments and depth.');
  }
  return Object.freeze({
    ...profile,
    fixedObjects,
    auxiliaryFileCount,
    expectedObjectCount: fixedObjects + auxiliaryFileCount,
  });
}

export function parseBenchmarkArgs(args) {
  const options = { profileName: 'baseline', inspectionMode: 'batch', keep: false, help: false };
  for (let index = 0; index < args.length; index += 1) {
    const option = args[index];
    if (option === '--help' || option === '-h') {
      options.help = true;
      continue;
    }
    if (option === '--keep') {
      options.keep = true;
      continue;
    }
    if (option === '--inspection-mode') {
      const value = args[index + 1];
      if (!['single', 'batch'].includes(value)) throw new Error('--inspection-mode requires single or batch.');
      options.inspectionMode = value;
      index += 1;
      continue;
    }
    if (option === '--profile') {
      const value = args[index + 1];
      if (!value || value.startsWith('--')) throw new Error('--profile requires baseline, large or boundary.');
      options.profileName = value;
      index += 1;
      continue;
    }
    throw new Error('Unknown benchmark option: ' + option);
  }
  if (!Object.hasOwn(BENCHMARK_PROFILES, options.profileName)) {
    throw new Error('Unknown benchmark profile: ' + options.profileName);
  }
  return Object.freeze(options);
}

function createEmptyFile(target) {
  const descriptor = fs.openSync(target, 'wx', 0o600);
  fs.closeSync(descriptor);
}

function distributedCount(total, index, count) {
  return Math.floor(total / count) + (index < total % count ? 1 : 0);
}

/**
 * Build an exact-count synthetic Catalog-shaped tree.
 * The audited root plus systems/, erps/ and apps/ account for four objects.
 * Each system contributes its Books DB, nested attachments directory chain,
 * ERP directory/database and module directory. Attachment and auxiliary files
 * fill the remaining object budget without changing the requested profile.
 */
export function createBenchmarkFixture(dataDir, profile) {
  if (typeof dataDir !== 'string' || !path.isAbsolute(dataDir) || !fs.statSync(dataDir).isDirectory()) {
    throw new Error('The benchmark DATA_DIR must be an existing absolute directory.');
  }
  const plan = calculateFixturePlan(profile);
  const systemsRoot = path.join(dataDir, 'systems');
  const erpsRoot = path.join(dataDir, 'erps');
  const appsRoot = path.join(dataDir, 'apps');
  fs.mkdirSync(systemsRoot, { mode: 0o700 });
  fs.mkdirSync(erpsRoot, { mode: 0o700 });
  fs.mkdirSync(appsRoot, { mode: 0o700 });

  const nestedComponents = Array.from({ length: plan.depth - 4 }, (_, index) => 'depth-' + String(index + 1).padStart(2, '0'));
  let attachmentsCreated = 0;
  let auxiliaryFilesCreated = 0;

  for (let index = 0; index < plan.systems; index += 1) {
    const slug = 'system-' + String(index + 1).padStart(5, '0');
    const systemDir = path.join(systemsRoot, slug);
    const attachmentLeaf = path.join(systemDir, 'attachments', ...nestedComponents);
    const erpDir = path.join(erpsRoot, slug);
    const moduleDir = path.join(appsRoot, slug);

    fs.mkdirSync(systemDir, { mode: 0o700 });
    fs.mkdirSync(attachmentLeaf, { recursive: true, mode: 0o700 });
    fs.mkdirSync(erpDir, { mode: 0o700 });
    fs.mkdirSync(moduleDir, { mode: 0o700 });
    createEmptyFile(path.join(systemDir, 'books.sqlite'));
    createEmptyFile(path.join(erpDir, 'erp.sqlite'));

    const attachmentCount = distributedCount(plan.attachments, index, plan.systems);
    for (let item = 0; item < attachmentCount; item += 1) {
      const filename = (item === 0 ? 'attachment with spaces-' : 'attachment-')
        + String(item + 1).padStart(6, '0') + '.bin';
      createEmptyFile(path.join(attachmentLeaf, filename));
      attachmentsCreated += 1;
    }

    const auxiliaryCount = distributedCount(plan.auxiliaryFileCount, index, plan.systems);
    for (let item = 0; item < auxiliaryCount; item += 1) {
      const filename = 'module-' + String(item + 1).padStart(6, '0') + '.sqlite';
      createEmptyFile(path.join(moduleDir, filename));
      auxiliaryFilesCreated += 1;
    }
  }

  return Object.freeze({
    ...plan,
    attachmentsCreated,
    auxiliaryFilesCreated,
    roots: Object.freeze([systemsRoot, erpsRoot, appsRoot]),
  });
}

function createCountedRunner(counter) {
  return (command, args, options) => {
    const isAclInspector = command === 'getfacl' || (command === 'ls' && args?.[0] === '-lde');
    const startedAt = isAclInspector ? performance.now() : 0;
    if (isAclInspector) counter.aclInspectorInvocations += 1;
    try {
      return spawnSync(command, args, options);
    } finally {
      if (isAclInspector) counter.aclInspectorDurationMs += performance.now() - startedAt;
    }
  };
}

function resolveLinuxServiceIdentity() {
  const username = os.userInfo().username;
  const group = spawnSync('id', ['-gn', username], { encoding: 'utf8' });
  if (group.error || group.status !== 0 || !String(group.stdout || '').trim()) {
    throw new Error('Cannot resolve the current Linux primary group for the real trust auditor.');
  }
  return { serviceUser: username, serviceGroup: String(group.stdout).trim() };
}

export function runCatalogStorageTrustBenchmark({ profileName = 'baseline', inspectionMode = 'batch', keep = false } = {}) {
  const profile = BENCHMARK_PROFILES[profileName];
  if (!profile) throw new Error('Unknown benchmark profile: ' + profileName);
  if (!['single', 'batch'].includes(inspectionMode)) throw new Error('Unknown inspection mode: ' + inspectionMode);
  const plan = calculateFixturePlan(profile);
  const previousUmask = process.umask(0o077);
  const startedAt = performance.now();
  let dataDir = null;
  try {
    dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-catalog-trust-benchmark-')));
    const fixtureStartedAt = performance.now();
    const fixture = createBenchmarkFixture(dataDir, profile);
    const fixtureCreationMs = Number((performance.now() - fixtureStartedAt).toFixed(3));

    const counter = { aclInspectorInvocations: 0, aclInspectorDurationMs: 0 };
    const fsMetrics = { lstatCalls: 0, lstatDurationMs: 0, readdirCalls: 0, readdirDurationMs: 0 };
    const fsApi = {
      ...fs,
      realpathSync: (...args) => fs.realpathSync(...args),
      lstatSync: (...args) => {
        const startedAt = performance.now();
        try { return fs.lstatSync(...args); }
        finally { fsMetrics.lstatCalls += 1; fsMetrics.lstatDurationMs += performance.now() - startedAt; }
      },
      readdirSync: (...args) => {
        const startedAt = performance.now();
        try { return fs.readdirSync(...args); }
        finally { fsMetrics.readdirCalls += 1; fsMetrics.readdirDurationMs += performance.now() - startedAt; }
      },
    };
    const phaseMetrics = { directoryEntrySortMs: 0, directorySortCalls: 0, manifestSortMs: 0 };
    const onTiming = (timing) => {
      if (timing.phase === 'directory-entry-sort') {
        phaseMetrics.directoryEntrySortMs += timing.durationMs;
        phaseMetrics.directorySortCalls += 1;
      } else if (timing.phase === 'manifest-sort') {
        phaseMetrics.manifestSortMs += timing.durationMs;
      }
    };
    const runner = createCountedRunner(counter);
    const platform = process.platform;
    const effectiveInspectionMode = ['linux', 'darwin'].includes(platform) ? inspectionMode : 'single';
    let auditor;
    if (platform === 'linux') {
      auditor = createCatalogStorageTrustAuditor({
        dataDir,
        platform,
        fsApi,
        ...resolveLinuxServiceIdentity(),
        runner,
        maxObjects: plan.totalObjects,
        maxDepth: plan.depth,
        batchInspection: inspectionMode === 'batch',
      });
    } else if (platform === 'darwin') {
      auditor = createCatalogStorageTrustAuditor({
        dataDir,
        platform,
        fsApi,
        uid: process.getuid(),
        username: os.userInfo().username,
        runner,
        maxObjects: plan.totalObjects,
        maxDepth: plan.depth,
        batchInspection: inspectionMode === 'batch',
      });
    } else {
      throw new Error('The production Catalog storage trust benchmark supports Linux and macOS only.');
    }

    const auditStartedAt = performance.now();
    const audit = auditor.auditTargets([dataDir], { onTiming });
    const auditDurationMs = Number((performance.now() - auditStartedAt).toFixed(3));
    if (audit.inspectedObjectCount !== plan.totalObjects) {
      throw new Error('Benchmark fixture/auditor object-count mismatch: expected '
        + plan.totalObjects + ', inspected ' + audit.inspectedObjectCount + '.');
    }

    const usage = process.resourceUsage();
    const report = Object.freeze({
      schemaVersion: 1,
      benchmark: 'catalog-storage-trust-full-path',
      createdAt: new Date().toISOString(),
      commitSha: process.env.GITHUB_SHA || process.env.GIT_COMMIT || null,
      runnerName: process.env.RUNNER_NAME || process.env.GITHUB_RUNNER_NAME || 'local',
      profile: profileName,
      inspectionMode: effectiveInspectionMode,
      requestedInspectionMode: inspectionMode,
      platform,
      osType: os.type(),
      osRelease: os.release(),
      osVersion: os.version(),
      architecture: os.arch(),
      nodeVersion: process.version,
      cpuModel: os.cpus()[0]?.model || 'unknown',
      cpuCount: os.cpus().length,
      totalMemoryBytes: os.totalmem(),
      systems: plan.systems,
      totalFilesystemObjects: plan.totalObjects,
      attachments: plan.attachments,
      maximumPathDepth: plan.depth,
      auxiliaryFiles: fixture.auxiliaryFilesCreated,
      inspectedObjectCount: audit.inspectedObjectCount,
      aclInspectorInvocations: counter.aclInspectorInvocations,
      aclInspectorDurationMs: Number(counter.aclInspectorDurationMs.toFixed(3)),
      lstatCalls: fsMetrics.lstatCalls,
      lstatDurationMs: Number(fsMetrics.lstatDurationMs.toFixed(3)),
      readdirCalls: fsMetrics.readdirCalls,
      readdirDurationMs: Number(fsMetrics.readdirDurationMs.toFixed(3)),
      directoryEntrySortCalls: phaseMetrics.directorySortCalls,
      directoryEntrySortMs: Number(phaseMetrics.directoryEntrySortMs.toFixed(3)),
      manifestSortMs: Number(phaseMetrics.manifestSortMs.toFixed(3)),
      fixtureCreationMs,
      auditDurationMs,
      totalDurationMs: Number((performance.now() - startedAt).toFixed(3)),
      peakRssBytes: usage.maxRSS * 1024,
      rssBytesAfterAudit: process.memoryUsage().rss,
      fixtureRetained: keep,
      dataDir,
      notes: 'Uses the production createCatalogStorageTrustAuditor and real platform ACL inspector. Linux single mode invokes getfacl once per object; batch mode batches already-lstat-ed siblings after each parent directory has been inspected. macOS batch mode groups already-lstat-ed objects into bounded ls -lde calls; single mode retains one process per object. The benchmark explicitly raises maxObjects only for this measurement; it does not change the production default of 100,000.',
    });
    return report;
  } finally {
    if (dataDir && !keep) fs.rmSync(dataDir, { recursive: true, force: true });
    process.umask(previousUmask);
  }
}

function printUsage() {
  process.stdout.write(
    'Usage: node scripts/benchmark-catalog-storage-trust.mjs [--profile baseline|large|boundary] [--inspection-mode single|batch] [--keep]\n'
    + 'Profiles: baseline=100 systems/25,000 objects/10,000 attachments/depth 16; '
    + 'large=5,000/1,000,000/500,000/depth 32; '
    + 'boundary=10,000/2,000,000/1,000,000/depth 64.\n'
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const options = parseBenchmarkArgs(process.argv.slice(2));
    if (options.help) printUsage();
    else process.stdout.write(JSON.stringify(runCatalogStorageTrustBenchmark(options), null, 2) + '\n');
  } catch (error) {
    process.stderr.write('Catalog storage trust benchmark failed: ' + error.message + '\n');
    process.exitCode = 1;
  }
}
