#!/usr/bin/env node
/**
 * Read-only command reference. Every npm script is discovered from package.json.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const defaultRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const descriptions = {
  start: 'Start Entry using the saved runtime mode.',
  dev: 'Run Entry in the foreground with Node watch mode.',
  'app:start': 'Start the managed Entry service.',
  'app:stop': 'Stop the managed Entry service.',
  'app:restart': 'Restart the managed Entry service.',
  'app:status': 'Show managed service status.',
  'app:logs': 'View managed service logs.',
  'mode:dev': 'Switch this checkout to development mode.',
  'mode:production': 'Switch this checkout to non-development mode.',
  'mode:status': 'Show the saved runtime mode and safeguards.',
  'dev:reset': 'DESTRUCTIVE: erase local Entry data and recreate a blank DEV system.',
  test: 'Run the Node.js test suite.',
  'test:accounting': 'Run accounting correctness tests.',
  'check:compatibility': 'Check compatibility-matrix drift.',
  'test:e2e': 'Run Playwright end-to-end tests.',
  'test:e2e:ui': 'Open the Playwright test UI.',
  'test:profile': 'Profile the Node.js test suite.',
  'test:profile:cpu': 'Capture CPU profiles for slow tests.',
  'test:profile:full': 'Capture full-suite profiling artifacts.',
  'test:mode': 'Run runtime-mode and reset-wrapper tests.',
  'test:reset': 'Run reset safety and integration tests using temporary data.',
  'test:help': 'Smoke-test the read-only help output.',
};

function readRuntimeMode(root) {
  const file = path.join(root, '.entry-runtime-mode');
  if (!fs.existsSync(file)) return 'production (default; no mode file)';
  const value = fs.readFileSync(file, 'utf8').trim();
  return ['development', 'production'].includes(value)
    ? value
    : `INVALID VALUE: ${JSON.stringify(value)}`;
}

export function renderHelp(root = defaultRoot) {
  const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const scripts = Object.entries(packageJson.scripts || {}).filter(([name]) => name !== 'help');
  const mode = readRuntimeMode(root);
  const groups = [
    ['APPLICATION', name => name === 'start' || name === 'dev' || name.startsWith('app:')],
    ['RUNTIME MODE', name => name.startsWith('mode:')],
    ['DATABASE RESET', name => name === 'dev:reset'],
    ['TESTING AND PROFILING', name => name.startsWith('test') || name.startsWith('check:')],
    ['OTHER SCRIPTS', name => !['start', 'dev', 'dev:reset'].includes(name)
      && !name.startsWith('app:') && !name.startsWith('mode:')
      && !name.startsWith('test') && !name.startsWith('check:')],
  ];

  const lines = [
    `${packageJson.name || 'Entry'} — command help`,
    packageJson.description || 'Entry accounting and ERP application',
    '',
    `Runtime mode: ${mode}`,
    `Destructive reset guard: ${mode === 'development' ? 'enabled (explicit reset confirmation still required)' : 'disabled'}`,
    'Release channel is configured separately from runtime mode.',
    '',
  ];

  for (const [heading, include] of groups) {
    const entries = scripts.filter(([name]) => include(name));
    if (!entries.length) continue;
    lines.push(heading);
    for (const [name] of entries) {
      const invocation = name === 'start' ? 'npm start' : `npm run ${name}`;
      const description = descriptions[name] || `Run the "${name}" npm script.`;
      lines.push(`  ${invocation.padEnd(38)} ${description}`);
    }
    lines.push('');
  }

  lines.push(
    'DATABASE RESET SAFETY',
    '  npm run dev:reset -- --include-prod',
    '  npm run dev:reset -- --include-prod --yes',
    '  WARNING: reset permanently deletes the Catalog, every system database',
    '  (including PROD-stage systems), attachments and trace data, then creates',
    '  a blank default DEV system. It requires explicit development mode,',
    '  --include-prod and interactive confirmation (or deliberate --yes).',
    '',
    'Run "npm run help" any time to display this reference.',
  );
  return lines.join('\n');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(renderHelp());
}
