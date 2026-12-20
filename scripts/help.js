#!/usr/bin/env node
/**
 * Read-only command reference for the local Entry checkout.
 * Script names are read from package.json so this list stays aligned with npm.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const packageJson = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
const modeFile = path.join(repoRoot, '.entry-runtime-mode');

const descriptions = {
  start: 'Start Entry using the saved runtime mode.',
  dev: 'Run Entry in the foreground with Node watch mode (development).',
  'app:start': 'Start the managed Entry service.',
  'app:stop': 'Stop the managed Entry service.',
  'app:restart': 'Restart the managed Entry service.',
  'app:status': 'Show managed service status.',
  'app:logs': 'Tail managed service logs.',
  'mode:dev': 'Switch this checkout to development mode.',
  'mode:production': 'Switch this checkout to non-development mode.',
  'mode:status': 'Show the saved runtime mode and its safeguards.',
  'dev:reset': 'DESTROYS all local Entry data and recreates a blank DEV system.',
  test: 'Run the Node.js test suite.',
  'test:accounting': 'Run accounting correctness tests.',
  'check:compatibility': 'Check compatibility-matrix drift.',
  'test:e2e': 'Run Playwright end-to-end tests.',
  'test:e2e:ui': 'Open the Playwright test UI.',
  'test:profile': 'Profile the Node.js test suite.',
  'test:profile:cpu': 'Capture CPU profiling for slow tests.',
  'test:profile:full': 'Run full test-suite profiling.',
  'test:reset': 'Run destructive-reset safety and integration tests (temporary data only).',
  'test:mode': 'Run runtime-mode and reset-wrapper tests.',
};

function runtimeMode() {
  if (!fs.existsSync(modeFile)) return 'production (default; no mode file)';
  const mode = fs.readFileSync(modeFile, 'utf8').trim();
  return ['development', 'production'].includes(mode)
    ? mode
    : `INVALID VALUE: ${JSON.stringify(mode)}`;
}

console.log(`${packageJson.name || 'Entry'} — command help`);
console.log(packageJson.description || 'Entry accounting and ERP application');
console.log('');
console.log(`Runtime mode: ${runtimeMode()}`);
console.log('Release channel is configured separately from runtime mode.');
console.log('');
console.log('APPLICATION');
console.log('  npm start                         Start using the saved runtime mode');
console.log('  npm run dev                       Foreground development server with watch');
console.log('  npm run app:start                 Start the managed Entry service');
console.log('  npm run app:status                Show managed service status');
console.log('  npm run app:logs                  View managed service logs');
console.log('  npm run app:stop                  Stop the managed service');
console.log('  npm run app:restart               Restart the managed service');
console.log('');
console.log('RUNTIME MODE');
console.log('  npm run mode:status               Show the saved mode');
console.log('  npm run mode:dev                  Enable development mode');
console.log('  npm run mode:production           Enable non-development mode');
console.log('');
console.log('DATABASE RESET');
console.log('  npm run dev:reset -- --include-prod');
console.log('                                    Reset the entire local data directory');
console.log('  npm run dev:reset -- --include-prod --yes');
console.log('                                    Same reset, without interactive confirmation');
console.log('  WARNING: reset permanently deletes the Catalog, every system database');
console.log('  (including PROD-stage systems), attachments and trace data, then creates');
console.log('  a blank default DEV system. It is available only in explicit development');
console.log('  mode and requires --include-prod plus confirmation (or --yes).');
console.log('');
console.log('TESTING AND PROFILING');
for (const [name, command] of Object.entries(packageJson.scripts || {})) {
  if (name === 'help') continue;
  if (!descriptions[name] || !name.startsWith('test') && !name.startsWith('check') && !name.startsWith('dev:reset')) continue;
  console.log(`  npm run ${name.padEnd(23)} ${descriptions[name]}`);
}
console.log('');
console.log('Run "npm run help" any time to display this reference.');
