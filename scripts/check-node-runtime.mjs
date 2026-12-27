#!/usr/bin/env node
import * as sqlite from 'node:sqlite';
import { assertSupportedNodeRuntime } from '../src/utils/node-runtime-contract.js';

try {
  const result = assertSupportedNodeRuntime({
    version: process.versions.node,
    sqliteModule: sqlite,
  });
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify(result));
  }
} catch (error) {
  console.error(`[runtime error] ${error.message}`);
  process.exit(1);
}
