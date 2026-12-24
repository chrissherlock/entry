#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { createCatalogStorageTrustAuditor } from './catalog-storage-trust.mjs';

export const CATALOG_TRUST_BENCHMARK_PROFILES = Object.freeze({
  baseline: Object.freeze({ systems: 100, objects: 25_000, attachments: 10_000, maxDepth: 32 }),
  large: Object.freeze({ systems: 5_000, objects: 1_000_000, attachments: 500_000, maxDepth: 32 }),
  boundary: Object.freeze({ systems: 10_000, objects: 2_000_000, attachments: 1_000_000, maxDepth: 64 }),
});

export function validateBenchmarkProfile(profile) {
  const { systems, objects, attachments, maxDepth } = profile ?? {};
  if (![systems, objects, attachments, maxDepth].every(Number.isSafeInteger)
    || systems < 1 || objects < 2 || attachments < 0 || maxDepth < 2
    || attachments > objects - systems - 1) {
    throw new Error('Benchmark profile requires valid systems, objects, attachments and depth; object count includes the DATA_DIR root and system directories.');
  }
  return Object.freeze({ systems, objects, attachments, maxDepth, otherFiles: objects - systems - 1 - attachments });
}

export function createCatalogTrustBenchmarkFixture({ dataDir, systems, attachments, otherFiles, fsApi = fs } = {}) {
  if (typeof dataDir !== 'string' || !path.isAbsolute(dataDir)
    || ![systems, attachments, otherFiles].every(Number.isSafeInteger)
    || systems < 1 || attachments < 0 || otherFiles < 0) {
    throw new Error('A canonical absolute benchmark DATA_DIR and non-negative object counts are required.');
  }
  fsApi.mkdirSync(dataDir, { mode: 0o700 });
  const buckets = Array.from({ length: systems }, (_, index) =>
    path.join(dataDir, 'system-' + String(index).padStart(5, '0')));
  for (const bucket of buckets) fsApi.mkdirSync(bucket, { mode: 0o700 });
  const createFiles = (count, prefix, offset = 0) => {
    for (let index = 0; index < count; index += 1) {
      const systemIndex = (offset + index) % systems;
      const localIndex = Math.floor((offset + index) / systems);
      const target = path.join(buckets[systemIndex], prefix + '-' + String(localIndex).padStart(8, '0'));
      const fd = fsApi.openSync(target, 'wx', 0o600);
      fsApi.closeSync(fd);
    }
  };
  createFiles(attachments, 'attachment');
  createFiles(otherFiles, 'object', attachments);
  return Object.freeze({
    dataDir,
    systems,
    attachments,
    otherFiles,
    expectedObjects: 1 + systems + attachments + otherFiles,
  });
}

export function runCatalogTrustBenchmark({ profileName, profile, platform = process.platform, dataDir } = {}) {
  if (!['linux', 'darwin'].includes(platform)) {
    throw new Error('Catalog trust benchmark supports Linux and macOS only.');
  }
  const selected = validateBenchmarkProfile(profile);
  const temporaryRoot = dataDir ? null : fs.mkdtempSync(path.join(os.tmpdir(), 'entry-catalog-trust-benchmark-'));
  const root = dataDir ?? path.join(temporaryRoot, 'catalog');
  let result;
  try {
    const fixtureStarted = performance.now();
    const fixture = createCatalogTrustBenchmarkFixture({
      dataDir: root,
      systems: selected.systems,
      attachments: selected.attachments,
      otherFiles: selected.otherFiles,
    });
    const fixtureDurationMs = performance.now() - fixtureStarted;
    const username = os.userInfo().username;
    let serviceGroup;
    if (platform === 'linux') {
      const group = spawnSync('id', ['-gn', username], { encoding: 'utf8' });
      if (group.error || group.status !== 0 || !group.stdout.trim()) {
        throw new Error('Cannot resolve the benchmark runner primary group.');
      }
      serviceGroup = group.stdout.trim();
    }
    const auditor = createCatalogStorageTrustAuditor({
      dataDir: root,
      platform,
      ...(platform === 'linux' ? { serviceUser: username, serviceGroup } : {}),
      maxObjects: selected.objects,
      maxDepth: selected.maxDepth,
    });
    const rssBefore = process.resourceUsage().maxRSS;
    const auditStarted = performance.now();
    const manifest = auditor.auditTargets([root]);
    const auditDurationMs = performance.now() - auditStarted;
    const rssAfter = process.resourceUsage().maxRSS;
    if (manifest.inspectedObjectCount !== selected.objects) {
      throw new Error('Benchmark fixture/audit count mismatch: expected ' + selected.objects
        + ', inspected ' + manifest.inspectedObjectCount + '.');
    }
    result = {
      benchmark: 'entry-catalog-storage-trust',
      profile: profileName ?? 'custom',
      platform,
      platformRelease: os.release(),
      architecture: process.arch,
      node: process.version,
      username,
      ...fixture,
      maxDepth: selected.maxDepth,
      inspectorInvocations: manifest.inspectedObjectCount,
      fixtureDurationMs: Number(fixtureDurationMs.toFixed(3)),
      auditDurationMs: Number(auditDurationMs.toFixed(3)),
      maxRssKilobytes: rssAfter,
      maxRssBeforeAuditKilobytes: rssBefore,
      auditPeakRssIncreaseKilobytes: Math.max(0, rssAfter - rssBefore),
      completedAt: new Date().toISOString(),
    };
  } finally {
    if (temporaryRoot) fs.rmSync(temporaryRoot, { recursive: true, force: true });
  }
  return Object.freeze(result);
}

function parseArgs(args) {
  const values = new Map();
  for (let index = 0; index < args.length; index += 1) {
    const key = args[index];
    if (key === '--help') return { help: true };
    if (!key.startsWith('--') || index + 1 >= args.length) throw new Error('Invalid argument: ' + key);
    values.set(key.slice(2), args[++index]);
  }
  const name = values.get('profile') ?? 'baseline';
  const profile = CATALOG_TRUST_BENCHMARK_PROFILES[name];
  if (!profile) throw new Error('Unknown profile: ' + name);
  return { profileName: name, profile, dataDir: values.get('data-dir') };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  try {
    const args = parseArgs(process.argv.slice(2));
    if (args.help) {
      process.stdout.write('Usage: node scripts/benchmark-catalog-storage-trust.mjs [--profile baseline|large|boundary] [--data-dir ABSOLUTE_PATH]\\n');
    } else {
      process.stdout.write(JSON.stringify(runCatalogTrustBenchmark(args), null, 2) + '\\n');
    }
  } catch (error) {
    process.stderr.write(String(error?.stack ?? error) + '\\n');
    process.exitCode = 1;
  }
}
