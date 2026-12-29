#!/usr/bin/env node
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const skipPattern = 'PDF text-layer extraction|Tesseract OCR';
const shardCount = positiveInteger(process.env.ENTRY_TEST_SHARDS, 4, 'ENTRY_TEST_SHARDS');
const concurrency = positiveInteger(process.env.ENTRY_TEST_CONCURRENCY, 8, 'ENTRY_TEST_CONCURRENCY');

function positiveInteger(value, fallback, name) {
  if (value === undefined || value === '') return fallback;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new Error(`${name} must be a positive integer.`);
  }
  return parsed;
}

function parseArguments(args) {
  const forwarded = [];
  let shard = null;

  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === '--test-shard') {
      if (shard !== null || !args[index + 1]) {
        throw new Error('--test-shard must be supplied once with a value such as 1/4.');
      }
      shard = args[index + 1];
      index += 1;
      continue;
    }
    if (argument.startsWith('--test-shard=')) {
      if (shard !== null) {
        throw new Error('--test-shard must be supplied only once.');
      }
      shard = argument.slice('--test-shard='.length);
      continue;
    }
    forwarded.push(argument);
  }

  if (shard !== null && !/^[1-9][0-9]*\/[1-9][0-9]*$/.test(shard)) {
    throw new Error('--test-shard must use the form INDEX/TOTAL, for example 1/4.');
  }

  return { shard, forwarded };
}

function runShard(index, total, forwardedArgs) {
  const reporter = process.env.CI === 'true' || process.stdout.isTTY ? 'spec' : 'tap';
  const hasConcurrencyArg = forwardedArgs.some((argument) => argument.startsWith('--test-concurrency'));
  const hasReporterArg = forwardedArgs.some((argument) => argument.startsWith('--test-reporter'));
  const runnerArgs = [
    '--test',
    `--test-skip-pattern=${skipPattern}`,
    ...(hasConcurrencyArg ? [] : [`--test-concurrency=${concurrency}`]),
    ...(hasReporterArg ? [] : [`--test-reporter=${reporter}`]),
    `--test-shard=${index}/${total}`,
    ...forwardedArgs,
  ];

  return new Promise((resolve) => {
    const child = spawn(process.execPath, runnerArgs, {
      cwd: repoRoot,
      env: process.env,
      stdio: ['inherit', 'pipe', 'pipe'],
    });
    const stdout = [];
    const stderr = [];
    let spawnError = null;

    child.stdout.on('data', (chunk) => stdout.push(chunk));
    child.stderr.on('data', (chunk) => stderr.push(chunk));
    child.once('error', (error) => {
      spawnError = error;
    });
    child.once('close', (code, signal) => {
      resolve({
        index,
        total,
        code: code ?? 1,
        signal,
        spawnError,
        stdout: Buffer.concat(stdout),
        stderr: Buffer.concat(stderr),
      });
    });
  });
}

async function main() {
  const { shard, forwarded } = parseArguments(process.argv.slice(2));
  const shards = shard === null
    ? Array.from({ length: shardCount }, (_, index) => index + 1)
    : [Number(shard.split('/')[0])];
  const total = shard === null ? shardCount : Number(shard.split('/')[1]);

  if (shard !== null && total !== shardCount) {
    // CI can choose a different matrix width without changing the developer default.
    // The explicitly requested shard is still delegated unchanged to Node.
  }

  const results = await Promise.all(
    shards.map((index) => runShard(index, total, forwarded)),
  );

  let failed = false;
  for (const result of results) {
    process.stdout.write(`\n=== Node test shard ${result.index}/${result.total} ===\n`);
    if (result.stdout.length > 0) process.stdout.write(result.stdout);
    if (result.stderr.length > 0) process.stderr.write(result.stderr);
    if (result.spawnError) {
      process.stderr.write(`Unable to start test shard ${result.index}/${result.total}: ${result.spawnError.message}\n`);
    }
    if (result.signal) {
      process.stderr.write(`Test shard ${result.index}/${result.total} terminated by ${result.signal}.\n`);
    }
    if (result.code !== 0) failed = true;
  }

  if (failed) process.exitCode = 1;
}

main().catch((error) => {
  process.stderr.write(`${error.stack ?? error.message}\n`);
  process.exitCode = 2;
});
