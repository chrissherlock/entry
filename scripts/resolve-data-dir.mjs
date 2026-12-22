import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readEnvPathSettings } from './read-env-file.mjs';

/**
 * Resolve the application data directory using the same precedence and path
 * base as src/index.js. The application runs with the repository root as cwd.
 */
export function resolveDataDirectory({
  installDir,
  envSettings = {},
  dataDirOverride,
  systemWide = false,
} = {}) {
  if (typeof installDir !== 'string' || !installDir.trim() || /[\r\n\0]/.test(installDir)) {
    throw new Error('A valid install directory is required');
  }
  const baseDir = path.resolve(installDir);

  let selected;
  let source;
  if (dataDirOverride !== undefined) {
    selected = validatePathValue(dataDirOverride, '--data-dir');
    source = '--data-dir';
  } else if (Object.hasOwn(envSettings, 'DATA_DIR')) {
    selected = validatePathValue(envSettings.DATA_DIR, 'DATA_DIR');
    source = 'DATA_DIR';
  } else if (Object.hasOwn(envSettings, 'DB_PATH')) {
    const dbPath = validatePathValue(envSettings.DB_PATH, 'DB_PATH');
    selected = path.dirname(path.resolve(baseDir, dbPath));
    source = 'DB_PATH';
  } else if (systemWide) {
    selected = '/var/lib/entry';
    source = 'system-wide default';
  } else {
    // Mirrors DEFAULT_DATA_DIR in src/models/catalog/catalog.js:
    // path.resolve(__dirname, '..', '..', 'data') => <repo>/src/data.
    selected = path.join(baseDir, 'src', 'data');
    source = 'application default';
  }

  const resolved = path.resolve(baseDir, selected);
  if (resolved === path.parse(resolved).root) {
    throw new Error(`Refusing unsafe data directory from ${source}: filesystem root is not a valid data directory`);
  }
  return resolved;
}

function validatePathValue(value, name) {
  if (typeof value !== 'string' || !value.trim() || /[\r\n\0]/.test(value)) {
    throw new Error(`Invalid ${name}: path must be a non-empty value without control characters`);
  }
  return value;
}

function parseArgs(args) {
  const options = {};
  for (let index = 0; index < args.length; index += 1) {
    const option = args[index];
    if (!['--install-dir', '--environment-file', '--data-dir', '--system-wide'].includes(option)) {
      throw new Error(`Unknown option: ${option}`);
    }
    if (option === '--system-wide') {
      if (Object.hasOwn(options, 'systemWide')) throw new Error('Duplicate option: --system-wide');
      options.systemWide = true;
      continue;
    }
    const value = args[index + 1];
    if (value === undefined || value.startsWith('--')) {
      throw new Error(`Missing value for ${option}`);
    }
    const key = { '--install-dir': 'installDir', '--environment-file': 'envFile', '--data-dir': 'dataDirOverride' }[option];
    if (Object.hasOwn(options, key)) throw new Error(`Duplicate option: ${option}`);
    options[key] = value;
    index += 1;
  }
  if (!options.installDir || !options.envFile) {
    throw new Error('Usage: node resolve-data-dir.mjs --install-dir <path> --environment-file <path> [--data-dir <path>] [--system-wide]');
  }
  return options;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const options = parseArgs(process.argv.slice(2));
    const envSettings = readEnvPathSettings(options.envFile);
    const resolved = resolveDataDirectory({
      installDir: options.installDir,
      envSettings,
      ...(Object.hasOwn(options, 'dataDirOverride') ? { dataDirOverride: options.dataDirOverride } : {}),
      systemWide: options.systemWide === true,
    });
    process.stdout.write(`${resolved}\n`);
  } catch (error) {
    process.stderr.write(`Error: ${error.message}\n`);
    process.exit(1);
  }
}
