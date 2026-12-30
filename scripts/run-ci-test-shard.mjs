#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { CI_TEST_GROUP_IDS, partitionTestFilesByGroup } from './ci-test-groups.mjs';

const repositoryRoot = process.cwd();
const packageJson = JSON.parse(readFileSync(path.join(repositoryRoot, 'package.json'), 'utf8'));
const testCommand = packageJson.scripts?.test;
if (typeof testCommand !== 'string') {
  throw new Error('package.json must define scripts.test');
}

const skipMatch = testCommand.match(/--test-skip-pattern=(?:"([^"]+)"|'([^']+)'|(\S+))/);
const concurrencyMatch = testCommand.match(/--test-concurrency=(\d+)/);
if (!skipMatch || !concurrencyMatch) {
  throw new Error('scripts.test must define --test-skip-pattern and --test-concurrency');
}
const skipPattern = skipMatch[1] ?? skipMatch[2] ?? skipMatch[3];
const concurrency = Number(process.env.ENTRY_TEST_CONCURRENCY || concurrencyMatch[1]);
if (!Number.isSafeInteger(concurrency) || concurrency < 1) {
  throw new Error('ENTRY_TEST_CONCURRENCY must be a positive integer');
}

const args = process.argv.slice(2);
const groupArgument = args.find((argument) => argument.startsWith('--group='));
const shardArgument = args.find((argument) => argument.startsWith('--shard='));
const listOnly = args.includes('--list');

if (groupArgument && shardArgument) {
  throw new Error('Specify either --group=GROUP_ID or --shard=INDEX/TOTAL, not both');
}
if (!groupArgument && !shardArgument) {
  throw new Error(
    'Usage: node scripts/run-ci-test-shard.mjs [--suite=main|erp-identity] (--group=GROUP_ID | --shard=INDEX/TOTAL) [--list]',
  );
}

const weightManifest = JSON.parse(readFileSync(
  path.join(repositoryRoot, 'scripts/ci-test-shard-weights.json'),
  'utf8',
));
const defaultDurationMs = Number(weightManifest.defaultDurationMs);
const durationsMs = weightManifest.durationsMs ?? {};
if (!Number.isFinite(defaultDurationMs) || defaultDurationMs <= 0) {
  throw new Error('The test shard weight manifest needs a positive defaultDurationMs');
}
const durationFor = (file) => Number(durationsMs[file] ?? defaultDurationMs);

const suiteArgument = args.find((argument) => argument.startsWith('--suite='));
const suite = suiteArgument?.slice('--suite='.length) ?? 'main';
if (!['main', 'erp-identity'].includes(suite)) {
  throw new Error('Suite must be main or erp-identity');
}
if (groupArgument && suite !== 'main') {
  throw new Error('--group is only supported for --suite=main');
}

const identityCommand = packageJson.scripts['test:erp-identity'];
if (typeof identityCommand !== 'string') {
  throw new Error('package.json must define scripts.test:erp-identity');
}
const identityFiles = [...identityCommand.matchAll(/(?:^|\s)(test\/[^\s]+\.test\.js)(?=\s|$)/g)]
  .map((match) => match[1]);
if (identityFiles.length === 0) {
  throw new Error('scripts.test:erp-identity must list its test files');
}
const trackedFiles = execFileSync('git', ['ls-files', '-z', '--', 'test'], {
  cwd: repositoryRoot,
  encoding: 'utf8',
});
const trackedTestFiles = trackedFiles
  .split('\0')
  .filter((file) => file.endsWith('.test.js'))
  .sort();
const trackedSet = new Set(trackedTestFiles);
const missingIdentityFiles = identityFiles.filter((file) => !trackedSet.has(file));
if (missingIdentityFiles.length > 0) {
  throw new Error('ERP identity suite references untracked test files: ' + missingIdentityFiles.join(', '));
}
const identitySet = new Set(identityFiles);
const testFiles = suite === 'erp-identity'
  ? [...identitySet].sort()
  : trackedTestFiles.filter((file) => !identitySet.has(file));
if (testFiles.length === 0) {
  throw new Error('No test files were selected for suite ' + suite);
}

const estimateWallMs = (files) => {
  const lanes = Array.from({ length: concurrency }, () => 0);
  for (const file of files) {
    let minLane = 0;
    for (let index = 1; index < lanes.length; index += 1) {
      if (lanes[index] < lanes[minLane]) minLane = index;
    }
    lanes[minLane] += durationFor(file);
  }
  return Math.max(...lanes);
};

let selectedFiles;
let selectionLabel;

if (groupArgument) {
  const groupId = groupArgument.slice('--group='.length);
  if (!CI_TEST_GROUP_IDS.includes(groupId)) {
    throw new Error(
      `Unknown CI test group "${groupId}". Expected one of: ${CI_TEST_GROUP_IDS.join(', ')}`,
    );
  }
  // Always partition the entire main suite so any unclassified test fails fast
  // in every domain job rather than being silently skipped.
  const buckets = partitionTestFilesByGroup(testFiles);
  selectedFiles = [...buckets.get(groupId)].sort((left, right) => (
    durationFor(right) - durationFor(left) || left.localeCompare(right)
  ));
  if (selectedFiles.length === 0) {
    throw new Error(`CI test group "${groupId}" matched zero test files`);
  }
  selectionLabel = `${suite} group=${groupId}`;
} else {
  const shardMatch = shardArgument?.match(/^--shard=(\d+)\/(\d+)$/);
  if (!shardMatch) {
    throw new Error('Usage: node scripts/run-ci-test-shard.mjs --shard=INDEX/TOTAL');
  }
  const shardIndex = Number(shardMatch[1]);
  const shardCount = Number(shardMatch[2]);
  if (shardIndex < 1 || shardIndex > shardCount || shardCount < 1) {
    throw new Error('Shard index must be between 1 and the total shard count');
  }

  const shards = Array.from({ length: shardCount }, () => ({
    lanes: Array.from({ length: concurrency }, () => ({ durationMs: 0 })),
    files: [],
  }));

  // Longest-processing-time-first scheduling. Each shard models the four workers
  // used by node --test; files are passed to Node in descending duration order so
  // its worker pool follows the same greedy scheduling strategy.
  const orderedFiles = [...testFiles].sort((left, right) => (
    durationFor(right) - durationFor(left) || left.localeCompare(right)
  ));
  for (const file of orderedFiles) {
    let selectedShardIndex = 0;
    for (let index = 1; index < shards.length; index += 1) {
      const candidate = shards[index];
      const selected = shards[selectedShardIndex];
      const candidateMax = Math.max(...candidate.lanes.map((lane) => lane.durationMs));
      const selectedMax = Math.max(...selected.lanes.map((lane) => lane.durationMs));
      const candidateTotal = candidate.lanes.reduce((sum, lane) => sum + lane.durationMs, 0);
      const selectedTotal = selected.lanes.reduce((sum, lane) => sum + lane.durationMs, 0);
      if (candidateMax < selectedMax || (
        candidateMax === selectedMax && candidateTotal < selectedTotal
      )) {
        selectedShardIndex = index;
      }
    }

    const selectedShard = shards[selectedShardIndex];
    let selectedLaneIndex = 0;
    for (let index = 1; index < selectedShard.lanes.length; index += 1) {
      if (
        selectedShard.lanes[index].durationMs
        < selectedShard.lanes[selectedLaneIndex].durationMs
      ) {
        selectedLaneIndex = index;
      }
    }
    selectedShard.lanes[selectedLaneIndex].durationMs += durationFor(file);
    selectedShard.files.push(file);
  }

  for (const shard of shards) {
    shard.files.sort((left, right) => (
      durationFor(right) - durationFor(left) || left.localeCompare(right)
    ));
  }
  selectedFiles = shards[shardIndex - 1].files;
  selectionLabel = `${suite} ${shardIndex}/${shardCount}`;
}

const estimatedWallMs = estimateWallMs(selectedFiles);
const unprofiledFiles = selectedFiles.filter((file) => !Object.hasOwn(durationsMs, file));
console.log(
  '[ci-test-shard] ' + selectionLabel + ': '
  + selectedFiles.length + '/' + testFiles.length + ' files; estimated '
  + (estimatedWallMs / 1000).toFixed(2) + 's at concurrency ' + concurrency + '; '
  + unprofiledFiles.length + ' files use the ' + defaultDurationMs + 'ms fallback weight.',
);

if (listOnly) {
  for (const file of selectedFiles) {
    console.log(file);
  }
  process.exit(0);
}

const result = spawnSync(process.execPath, [
  '--test',
  '--test-skip-pattern=' + skipPattern,
  '--test-concurrency=' + concurrency,
  ...selectedFiles,
], {
  cwd: repositoryRoot,
  env: process.env,
  stdio: 'inherit',
});
if (result.error) throw result.error;
if (result.signal) {
  console.error('[ci-test-shard] Node test runner terminated by ' + result.signal);
  process.exitCode = 1;
} else {
  process.exitCode = result.status ?? 1;
}
