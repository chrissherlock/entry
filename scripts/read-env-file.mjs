import fs from 'node:fs';

/**
 * Decode the single-quoted value format emitted by update-env-file.mjs.
 * Embedded single quotes use the exact shell-compatible sequence: '\''.
 * This parser treats all contents as data and never evaluates shell syntax.
 */
export function decodeEnvValue(source, key = 'value') {
  if (typeof source !== 'string' || /[\r\n\0]/.test(source)) {
    throw new Error('Invalid environment value for ' + key + ': control characters are not allowed');
  }

  let index = 0;
  let value = '';
  if (source[index] !== "'") {
    throw new Error('Invalid environment value for ' + key + ': expected a single-quoted value');
  }
  index += 1;
  let segmentClosed = false;

  while (index < source.length) {
    if (source[index] !== "'") {
      value += source[index];
      index += 1;
      continue;
    }

    index += 1;
    segmentClosed = true;
    if (index === source.length) break;
    if (source[index] !== '\\' || source[index + 1] !== "'" || source[index + 2] !== "'") {
      throw new Error('Invalid environment value for ' + key + ': unexpected text after quoted value');
    }
    value += "'";
    index += 3;
    segmentClosed = false;
  }

  if (!segmentClosed) {
    throw new Error('Invalid environment value for ' + key + ': unterminated quote');
  }
  if (!value.trim()) {
    throw new Error('Invalid environment value for ' + key + ': value must not be empty');
  }
  return value;
}

/**
 * Read a small allowlist of legacy settings needed to bootstrap deployment
 * configuration. Unrelated .env entries (especially secrets) are ignored;
 * no shell is invoked.
 */
export function parseEnvSettings(content, keys = ['DATA_DIR', 'HOST', 'PORT', 'NODE_ENV']) {
  if (typeof content !== 'string' || content.includes('\0')) {
    throw new Error('Invalid environment file: expected text without NUL bytes');
  }

  const accepted = new Set(keys.filter((key) => key !== 'DB_PATH'));
  const settings = {};
  const lines = content.split(/\r?\n/);
  for (let lineNumber = 0; lineNumber < lines.length; lineNumber += 1) {
    const match = lines[lineNumber].match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/);
    if (!match || !accepted.has(match[1])) continue;
    const key = match[1];
    if (Object.hasOwn(settings, key)) {
      throw new Error('Invalid environment file: duplicate ' + key + ' assignment on line ' + (lineNumber + 1));
    }
    settings[key] = decodeEnvValue(match[2], key);
  }
  return settings;
}

/** Read only DATA_DIR for persistent application path resolution. */
export function parseEnvPathSettings(content) {
  return parseEnvSettings(content, ['DATA_DIR']);
}

export function readEnvSettings(filePath) {
  let content;
  try {
    content = fs.readFileSync(filePath, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw error;
  }
  return parseEnvSettings(content);
}

export function readEnvPathSettings(filePath) {
  let content;
  try {
    content = fs.readFileSync(filePath, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw error;
  }
  return parseEnvPathSettings(content);
}

if (process.argv[1] && process.argv[1].endsWith('/read-env-file.mjs')) {
  const filePath = process.argv[2];
  if (!filePath) {
    process.stderr.write('Usage: node read-env-file.mjs <env-file>\n');
    process.exit(2);
  }
  try {
    process.stdout.write(JSON.stringify(readEnvPathSettings(filePath)) + '\n');
  } catch (error) {
    process.stderr.write('Error: ' + error.message + '\n');
    process.exit(1);
  }
}
