import fs from 'node:fs';

/**
 * Decode the single-quoted value format emitted by update-env-file.mjs.
 * The only supported quote escape is the shell sequence '\\''.
 * This parser never evaluates shell syntax.
 */
export function decodeEnvValue(source, key = 'value') {
  if (typeof source !== 'string' || /[\\r\\n\\0]/.test(source)) {
    throw new Error(`Invalid environment value for ${key}: control characters are not allowed`);
  }

  let index = 0;
  let value = '';
  if (source[index] !== "'") {
    throw new Error(`Invalid environment value for ${key}: expected a single-quoted value`);
  }

  while (index < source.length) {
    if (source[index] !== "'") {
      throw new Error(`Invalid environment value for ${key}: malformed quoted value`);
    }
    index += 1;
    let closed = false;
    while (index < source.length) {
      if (source[index] === "'") {
        index += 1;
        closed = true;
        break;
      }
      value += source[index];
      index += 1;
    }
    if (!closed) {
      throw new Error(`Invalid environment value for ${key}: unterminated quote`);
    }
    if (index === source.length) break;
    if (source.slice(index, index + 3) !== String.raw\`\\'\'\`) {
      throw new Error(`Invalid environment value for ${key}: unexpected text after quoted value`);
    }
    value += "'";
    index += 3;
  }

  if (!value.trim()) {
    throw new Error(`Invalid environment value for ${key}: value must not be empty`);
  }
  if (/[\\r\\n\\0]/.test(value)) {
    throw new Error(`Invalid environment value for ${key}: control characters are not allowed`);
  }
  return value;
}

/**
 * Read only the path settings needed by the system-wide installer.
 * Unrelated .env entries are ignored; no shell is invoked.
 */
export function parseEnvPathSettings(content) {
  if (typeof content !== 'string' || content.includes('\\0')) {
    throw new Error('Invalid environment file: expected text without NUL bytes');
  }

  const settings = {};
  const wanted = new Set(['DATA_DIR', 'DB_PATH']);
  const lines = content.split(/\\r?\\n/);
  for (let lineNumber = 0; lineNumber < lines.length; lineNumber += 1) {
    const line = lines[lineNumber];
    const match = line.match(/^\\s*(?:export\\s+)?(DATA_DIR|DB_PATH)\\s*=(.*)$/);
    if (!match) continue;
    const [, key, rawValue] = match;
    if (Object.hasOwn(settings, key)) {
      throw new Error(`Invalid environment file: duplicate ${key} assignment on line ${lineNumber + 1}`);
    }
    settings[key] = decodeEnvValue(rawValue, key);
  }
  return settings;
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
  const [, , filePath] = process.argv;
  if (!filePath) {
    process.stderr.write('Usage: node read-env-file.mjs <env-file>\\n');
    process.exit(2);
  }
  try {
    process.stdout.write(`${JSON.stringify(readEnvPathSettings(filePath))}\\n`);
  } catch (error) {
    process.stderr.write(`Error: ${error.message}\\n`);
    process.exit(1);
  }
}
