/**
 * Authoritative Node.js runtime support contract for Entry.ERP (#689, #690).
 *
 * Production code requires `node:sqlite` `DatabaseSync` and online `backup()`,
 * introduced in Node.js v22.16.0.
 */

export const MIN_NODE_VERSION = '22.16.0';
export const SUPPORTED_NODE_RANGE = `>=${MIN_NODE_VERSION}`;

export function parseSemverTuple(versionString) {
  const clean = String(versionString || '').trim().replace(/^v/i, '').split('-')[0];
  const parts = clean.split('.').map((part) => Number(part));
  if (parts.length < 3 || parts.slice(0, 3).some((n) => !Number.isInteger(n) || n < 0)) {
    return null;
  }
  return [parts[0], parts[1], parts[2]];
}

export function compareSemver(a, b) {
  const ta = parseSemverTuple(a);
  const tb = parseSemverTuple(b);
  if (!ta || !tb) {
    throw new Error(`Invalid semantic version comparison: "${a}" vs "${b}".`);
  }
  for (let i = 0; i < 3; i += 1) {
    if (ta[i] !== tb[i]) return ta[i] - tb[i];
  }
  return 0;
}

export function assertSupportedNodeRuntime({
  version = process.versions.node,
  sqliteModule = null,
} = {}) {
  const parsed = parseSemverTuple(version);
  if (!parsed) {
    throw new Error(`Unable to parse Node.js runtime version "${version}". Entry.ERP requires Node.js ${SUPPORTED_NODE_RANGE}.`);
  }
  if (compareSemver(version, MIN_NODE_VERSION) < 0) {
    throw new Error(
      `Unsupported Node.js runtime v${parsed.join('.')}. Entry.ERP requires Node.js ${SUPPORTED_NODE_RANGE} (with node:sqlite DatabaseSync and backup()).`
    );
  }
  if (sqliteModule) {
    if (typeof sqliteModule.DatabaseSync !== 'function' || typeof sqliteModule.backup !== 'function') {
      throw new Error(
        `Node.js runtime v${parsed.join('.')} does not provide required node:sqlite DatabaseSync and backup() APIs. Entry.ERP requires Node.js ${SUPPORTED_NODE_RANGE}.`
      );
    }
  }
  return {
    ok: true,
    version: parsed.join('.'),
    minimum: MIN_NODE_VERSION,
    range: SUPPORTED_NODE_RANGE,
  };
}
