#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const SATELLITE_APP_DIRS = [
  'leasing', 'leases', 'loans', 'stock', 'payroll', 'treasury',
  'payables', 'receivables', 'tax', 'assets', 'projects', 'investments',
];
const RESERVED_DEVICE_STEM = /^(?:con|prn|aux|nul|clock[$]|conin[$]|conout[$]|com[1-9¹²³]|lpt[1-9¹²³])$/i;
const SQLITE_SIDECARS = ['-wal', '-shm', '-journal'];

function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function fingerprint(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex').slice(0, 24);
}

function opaqueRef(kind, value) {
  return kind + '-' + fingerprint(kind + ':' + value);
}

function parseRelativePath(value) {
  if (typeof value !== 'string' || !value || value !== value.trim()
    || /[\0\r\n]/.test(value) || value.includes('\\')
    || path.posix.isAbsolute(value) || path.win32.isAbsolute(value)
    || /^[a-zA-Z]:/.test(value)) {
    return null;
  }
  const parts = value.split('/');
  if (parts.some((part) => {
    if (!part || part === '.' || part === '..' || part.includes(':') || /[. ]$/.test(part)) return true;
    return RESERVED_DEVICE_STEM.test(part.split('.')[0].replace(/[. ]+$/, ''));
  })) return null;
  return parts.join('/');
}

function filesystemType(stat) {
  if (stat.isFile()) return 'file';
  if (stat.isDirectory()) return 'directory';
  if (stat.isSymbolicLink()) return 'symlink';
  if (stat.isBlockDevice()) return 'block-device';
  if (stat.isCharacterDevice()) return 'character-device';
  if (stat.isFIFO()) return 'fifo';
  if (stat.isSocket()) return 'socket';
  return 'unknown';
}

function inspectRelativeTarget(root, relativePath, expectedType, fsApi) {
  let current = root;
  const parts = relativePath.split('/');
  for (let index = 0; index < parts.length; index += 1) {
    current = path.join(current, parts[index]);
    let stat;
    try {
      stat = fsApi.lstatSync(current);
    } catch (error) {
      if (error.code === 'ENOENT') return { state: 'missing', actualType: null, metadata: null };
      if (error.code === 'ENOTDIR') return { state: 'unexpected-type', actualType: 'non-directory-ancestor', metadata: null };
      return { state: 'uninspectable', actualType: null, metadata: null };
    }
    const actualType = filesystemType(stat);
    const metadata = {
      sizeBytes: Number(stat.size),
      mode: (stat.mode & 0o7777).toString(8).padStart(4, '0'),
      uid: Number.isSafeInteger(stat.uid) ? stat.uid : null,
      gid: Number.isSafeInteger(stat.gid) ? stat.gid : null,
    };
    if (actualType === 'symlink') return { state: 'symlink', actualType, metadata };
    if (index < parts.length - 1 && actualType !== 'directory') {
      return { state: 'unexpected-type', actualType, metadata };
    }
    if (index === parts.length - 1 && expectedType && actualType !== expectedType) {
      return { state: 'unexpected-type', actualType, metadata };
    }
    if (index === parts.length - 1) return { state: 'present', actualType, metadata };
  }
  return { state: 'missing', actualType: null, metadata: null };
}

function tableExists(db, name) {
  return Boolean(db.prepare("SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
}

function readRows(db, table) {
  return db.prepare('SELECT * FROM "' + table + '" ORDER BY id').all();
}

function addFinding(findings, type, detail) {
  findings.push({ type, ...detail });
}

export function inventoryCatalogPaths({
  dataDir,
  fsApi = fs,
  DatabaseSyncClass = DatabaseSync,
} = {}) {
  if (typeof dataDir !== 'string' || !dataDir.trim() || !path.isAbsolute(dataDir)) {
    throw new Error('DATA_DIR must be supplied as an absolute path.');
  }
  const root = path.resolve(dataDir);
  const rootStat = fsApi.lstatSync(root);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new Error('DATA_DIR must be an existing, non-symlink directory.');
  }
  if (fsApi.realpathSync(root) !== root) {
    throw new Error('DATA_DIR or one of its ancestors is a symlink or non-canonical path.');
  }

  const catalogDbPath = path.join(root, 'catalog.db');
  const catalogStat = fsApi.lstatSync(catalogDbPath);
  if (catalogStat.isSymbolicLink() || !catalogStat.isFile()) {
    throw new Error('catalog.db must be an existing, regular, non-symlink file.');
  }
  for (const suffix of ['-wal', '-shm', '-journal']) {
    try {
      fsApi.lstatSync(catalogDbPath + suffix);
      throw new Error('Catalog database sidecar catalog.db' + suffix + ' exists; stop Catalog writers and close the database cleanly before inventory.');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }

  const catalogDbUrl = pathToFileURL(catalogDbPath);
  catalogDbUrl.searchParams.set('mode', 'ro');
  catalogDbUrl.searchParams.set('immutable', '1');
  const db = new DatabaseSyncClass(catalogDbUrl, { readOnly: true });
  try {
    db.exec('PRAGMA query_only = ON;');
    if (!tableExists(db, 'systems')) throw new Error('Catalog database does not contain the systems table.');
    const systems = readRows(db, 'systems');
    const hasModules = tableExists(db, 'erp_modules');
    const modules = hasModules ? readRows(db, 'erp_modules') : [];
    const findings = [];
    if (!hasModules) addFinding(findings, 'schema-table-missing', { table: 'erp_modules' });

    const claims = [];
    const systemInventory = [];
    const ownedRoots = [];
    const systemsByErpGuid = new Map();

    function addClaim(rawRelativePath, role, ownerRef, expectedType, required, moduleRef = null) {
      const parsed = parseRelativePath(rawRelativePath);
      if (!parsed) {
        addFinding(findings, 'unsafe-path', {
          role,
          ownerRef,
          moduleRef,
          pathFingerprint: fingerprint(rawRelativePath),
        });
        return null;
      }
      const inspection = inspectRelativeTarget(root, parsed, expectedType, fsApi);
      const claim = {
        relativePath: parsed,
        pathFingerprint: fingerprint(parsed),
        role,
        ownerRef,
        moduleRef,
        expectedType,
        required: Boolean(required),
        state: inspection.state,
        actualType: inspection.actualType,
        metadata: inspection.metadata,
      };
      claims.push(claim);
      if (inspection.state === 'symlink') {
        addFinding(findings, 'symlink', { relativePath: parsed, pathFingerprint: claim.pathFingerprint, role, ownerRef, moduleRef });
      } else if (inspection.state === 'unexpected-type') {
        addFinding(findings, 'unexpected-type', { relativePath: parsed, pathFingerprint: claim.pathFingerprint, role, ownerRef, moduleRef, actualType: inspection.actualType });
      } else if (inspection.state === 'uninspectable') {
        addFinding(findings, 'uninspectable-path', { relativePath: parsed, pathFingerprint: claim.pathFingerprint, role, ownerRef, moduleRef });
      } else if (inspection.state === 'missing' && required) {
        addFinding(findings, 'missing-required-path', { relativePath: parsed, pathFingerprint: claim.pathFingerprint, role, ownerRef, moduleRef });
      }
      return parsed;
    }

    function addDatabaseClaims(relativePath, role, ownerRef, required, moduleRef = null) {
      const parsed = addClaim(relativePath, role, ownerRef, 'file', required, moduleRef);
      if (!parsed) return;
      for (const suffix of SQLITE_SIDECARS) {
        addClaim(parsed + suffix, role + suffix, ownerRef, 'file', false, moduleRef);
      }
    }

    for (const system of systems) {
      const systemRef = opaqueRef('system', system.id);
      const slug = system.slug;
      const systemErpGuid = String(system.erp_guid ?? '');
      systemInventory.push({
        systemRef,
        isArchived: Boolean(system.is_archived),
        slugFingerprint: fingerprint(slug ?? ''),
        erpGuidFingerprint: systemErpGuid ? fingerprint(systemErpGuid) : null,
      });
      addClaim('systems/' + String(slug ?? ''), 'system-directory', systemRef, 'directory', true);
      const booksPath = addClaim('systems/' + String(system.db_filename ?? ''), 'books-db', systemRef, 'file', true);
      if (booksPath) {
        for (const suffix of SQLITE_SIDECARS) addClaim(booksPath + suffix, 'books-db' + suffix, systemRef, 'file', false);
      }
      const attachmentsPath = addClaim('systems/' + String(system.attachments_dirname ?? ''), 'attachments-directory', systemRef, 'directory', true);
      if (attachmentsPath) ownedRoots.push({ relativePath: attachmentsPath, ownerRef: systemRef, role: 'attachment-content' });

      const erpGuid = systemErpGuid;
      if (erpGuid) {
        if (!systemsByErpGuid.has(erpGuid)) systemsByErpGuid.set(erpGuid, []);
        systemsByErpGuid.get(erpGuid).push(systemRef);
        const erpDir = addClaim('erps/' + erpGuid, 'erp-directory', systemRef, 'directory', false);
        if (erpDir) ownedRoots.push({ relativePath: erpDir, ownerRef: systemRef, role: 'erp-content' });
        const erpDbRelativePath = String(system.erp_db_filename || ('erps/' + erpGuid + '/erp.db'));
        addDatabaseClaims(erpDbRelativePath, 'erp-db', systemRef, Boolean(system.erp_db_filename || erpGuid));
      }

      for (const appDir of SATELLITE_APP_DIRS) {
        const moduleType = appDir === 'leasing' ? 'leases' : appDir;
        const moduleRows = modules.filter((module) => module.erp_guid === erpGuid && module.module_type === moduleType);
        const moduleRef = moduleRows.length === 1
          ? opaqueRef('module', moduleRows[0].module_guid)
          : opaqueRef('module-derived', String(system.id) + ':' + moduleType);
        const candidate = 'apps/' + appDir + '/' + String(slug ?? '') + '.db';
        addDatabaseClaims(candidate, 'module-cleanup-candidate:' + moduleType, systemRef, false, moduleRef);
      }
    }

    const moduleInventory = [];
    for (const module of modules) {
      const moduleErpGuid = String(module.erp_guid ?? '');
      const matchingSystems = moduleErpGuid ? (systemsByErpGuid.get(moduleErpGuid) || []) : [];
      const ownerRef = matchingSystems.length === 1
        ? matchingSystems[0]
        : opaqueRef('orphan-erp', moduleErpGuid);
      const moduleRef = opaqueRef('module', module.module_guid);
      const moduleType = String(module.module_type ?? '');
      const relativePath = String(module.db_filename ?? '');
      moduleInventory.push({
        moduleRef,
        ownerRef,
        moduleType,
        status: String(module.status ?? ''),
        pathFingerprint: fingerprint(relativePath),
      });
      if (matchingSystems.length !== 1) {
        addFinding(findings, 'ambiguous-module-owner', {
          moduleRef,
          erpGuidFingerprint: fingerprint(module.erp_guid ?? ''),
          matchingSystemCount: matchingSystems.length,
        });
      }
      if (!relativePath) {
        addFinding(findings, 'missing-module-path', { moduleRef, ownerRef, moduleType });
      } else if (moduleType !== 'books') {
        addDatabaseClaims(relativePath, 'module-db:' + moduleType, ownerRef, false, moduleRef);
        const system = matchingSystems.length === 1
          ? systems.find((row) => String(row.erp_guid ?? '') === moduleErpGuid)
          : null;
        if (system) {
          const expectedFolder = moduleType === 'leases' ? 'leasing' : moduleType;
          const canonicalPath = 'apps/' + expectedFolder + '/' + String(system.slug ?? '') + '.db';
          if (parseRelativePath(relativePath) !== canonicalPath) {
            addFinding(findings, 'module-path-mismatch', {
              moduleRef,
              ownerRef,
              moduleType,
              storedPathFingerprint: fingerprint(relativePath),
              expectedPathFingerprint: fingerprint(canonicalPath),
            });
          }
        }
      }
    }

    for (const [erpGuid, refs] of systemsByErpGuid) {
      if (refs.length > 1) {
        addFinding(findings, 'duplicate-erp-identity', {
          erpGuidFingerprint: fingerprint(erpGuid),
          ownerRefs: [...refs].sort(),
        });
      }
    }

    const claimsByFoldedPath = new Map();
    const claimsByExactPath = new Map();
    for (const claim of claims) {
      const folded = claim.relativePath.toLowerCase();
      if (!claimsByFoldedPath.has(folded)) claimsByFoldedPath.set(folded, []);
      claimsByFoldedPath.get(folded).push(claim);
      if (!claimsByExactPath.has(claim.relativePath)) claimsByExactPath.set(claim.relativePath, []);
      claimsByExactPath.get(claim.relativePath).push(claim);
    }
    for (const [foldedPath, pathClaims] of claimsByFoldedPath) {
      const distinctPaths = new Set(pathClaims.map((claim) => claim.relativePath));
      const distinctOwners = new Set(pathClaims.map((claim) => claim.ownerRef + ':' + (claim.moduleRef || '')));
      if (distinctPaths.size > 1) {
        addFinding(findings, 'case-insensitive-path-collision', {
          pathFingerprint: fingerprint(foldedPath),
          ownerRefs: [...new Set(pathClaims.map((claim) => claim.ownerRef))].sort(),
        });
      } else if (distinctOwners.size > 1) {
        addFinding(findings, 'path-collision', {
          relativePath: pathClaims[0].relativePath,
          pathFingerprint: pathClaims[0].pathFingerprint,
          ownerRefs: [...new Set(pathClaims.map((claim) => claim.ownerRef))].sort(),
          moduleRefs: [...new Set(pathClaims.map((claim) => claim.moduleRef).filter(Boolean))].sort(),
        });
      }
    }

    const objects = [];
    function scanDirectory(relativeDir) {
      const absoluteDir = relativeDir ? path.join(root, ...relativeDir.split('/')) : root;
      let entries;
      try {
        entries = fsApi.readdirSync(absoluteDir, { withFileTypes: true }).sort((a, b) => compareText(a.name, b.name));
      } catch (error) {
        if (error.code === 'ENOENT') return;
        addFinding(findings, 'uninspectable-directory', { relativePath: relativeDir || '.', pathFingerprint: fingerprint(relativeDir || '.') });
        return;
      }
      for (const entry of entries) {
        const relativePath = relativeDir ? relativeDir + '/' + entry.name : entry.name;
        const absolutePath = path.join(root, ...relativePath.split('/'));
        let stat;
        try {
          stat = fsApi.lstatSync(absolutePath);
        } catch {
          addFinding(findings, 'uninspectable-entry', { pathFingerprint: fingerprint(relativePath) });
          continue;
        }
        const type = filesystemType(stat);
        const exactClaims = claimsByExactPath.get(relativePath) || [];
        const foldedClaims = claimsByFoldedPath.get(relativePath.toLowerCase()) || [];
        const effectiveClaims = exactClaims.length ? exactClaims : foldedClaims;
        const ownerRoot = ownedRoots
          .filter((candidate) => relativePath.startsWith(candidate.relativePath + '/'))
          .sort((a, b) => b.relativePath.length - a.relativePath.length)[0] || null;
        const systemContainer = claims.find((claim) => claim.role === 'system-directory' && claim.relativePath === relativePath);
        const erpContainer = claims.find((claim) => claim.role === 'erp-directory' && claim.relativePath === relativePath);
        const systemContainerRoot = claims
          .filter((claim) => claim.role === 'system-directory' && relativePath.startsWith(claim.relativePath + '/'))
          .sort((a, b) => b.relativePath.length - a.relativePath.length)[0] || null;
        const structuralAppDirectory = relativePath.split('/').length === 2
          && relativePath.startsWith('apps/')
          && SATELLITE_APP_DIRS.includes(relativePath.split('/')[1]);
        const structuralRoot = ['systems', 'erps', 'apps'].includes(relativePath);
        let ownerRef = effectiveClaims[0]?.ownerRef || ownerRoot?.ownerRef || systemContainer?.ownerRef
          || erpContainer?.ownerRef || systemContainerRoot?.ownerRef || null;
        let role = exactClaims[0]?.role || (foldedClaims.length ? 'case-insensitive-path-alias' : null) || ownerRoot?.role
          || (systemContainer ? 'system-directory' : erpContainer ? 'erp-directory'
            : systemContainerRoot ? 'unclassified-system-entry'
              : structuralAppDirectory ? 'module-directory' : null);
        const underSystemContainer = Boolean(systemContainerRoot);
        const underErpContainer = Boolean(ownerRoot && ownerRoot.role === 'erp-content');
        if (!role && underSystemContainer) role = 'unclassified-system-entry';
        if (!role && underErpContainer) role = 'unclassified-erp-entry';
        const isAttachmentEntry = Boolean(ownerRoot && ownerRoot.role === 'attachment-content'
          && relativePath !== ownerRoot.relativePath);
        const object = {
          ...(isAttachmentEntry ? {} : { relativePath }),
          pathFingerprint: fingerprint(relativePath),
          type,
          sizeBytes: Number(stat.size),
          mode: (stat.mode & 0o7777).toString(8).padStart(4, '0'),
          uid: Number.isSafeInteger(stat.uid) ? stat.uid : null,
          gid: Number.isSafeInteger(stat.gid) ? stat.gid : null,
          ownerRef,
          role,
        };
        objects.push(object);
        if (type === 'symlink') {
          addFinding(findings, 'symlink', {
            ...(isAttachmentEntry ? {} : { relativePath }),
            pathFingerprint: object.pathFingerprint,
            ownerRef,
            role,
          });
          continue;
        }
        if (!exactClaims.length && foldedClaims.length) {
          addFinding(findings, 'case-insensitive-path-collision', {
            pathFingerprint: object.pathFingerprint,
            ownerRefs: [...new Set(foldedClaims.map((claim) => claim.ownerRef))].sort(),
          });
        } else if (!exactClaims.length && !ownerRoot && !systemContainer && !erpContainer
          && !systemContainerRoot && !structuralRoot && !structuralAppDirectory) {
          addFinding(findings, 'orphan-path', { relativePath, pathFingerprint: object.pathFingerprint, actualType: type });
        } else if (!exactClaims.length && ((underSystemContainer && !ownerRoot) || underErpContainer)) {
          addFinding(findings, 'unclassified-owned-entry', { relativePath, pathFingerprint: object.pathFingerprint, ownerRef, role, actualType: type });
        }
        if (type === 'directory') scanDirectory(relativePath);
      }
    }

    for (const rootName of ['systems', 'erps', 'apps']) {
      const rootPath = path.join(root, rootName);
      try {
        const stat = fsApi.lstatSync(rootPath);
        if (stat.isSymbolicLink()) {
          addFinding(findings, 'symlink', { relativePath: rootName, pathFingerprint: fingerprint(rootName), role: 'storage-root' });
          objects.push({ relativePath: rootName, pathFingerprint: fingerprint(rootName), type: 'symlink', sizeBytes: Number(stat.size), mode: (stat.mode & 0o7777).toString(8).padStart(4, '0'), uid: Number(stat.uid), gid: Number(stat.gid), ownerRef: null, role: 'storage-root' });
        } else if (!stat.isDirectory()) {
          addFinding(findings, 'unexpected-type', { relativePath: rootName, pathFingerprint: fingerprint(rootName), role: 'storage-root', actualType: filesystemType(stat) });
        } else {
          scanDirectory(rootName);
        }
      } catch (error) {
        if (error.code !== 'ENOENT') addFinding(findings, 'uninspectable-directory', { relativePath: rootName, pathFingerprint: fingerprint(rootName) });
      }
    }

    const uniqueFindings = [...new Map(findings.map((finding) => [JSON.stringify(finding), finding])).values()];
    uniqueFindings.sort((a, b) => compareText(JSON.stringify(a), JSON.stringify(b)));
    claims.sort((a, b) => compareText(a.relativePath, b.relativePath) || compareText(a.role, b.role) || compareText(a.ownerRef, b.ownerRef));
    objects.sort((a, b) => compareText(a.relativePath || a.pathFingerprint, b.relativePath || b.pathFingerprint));
    moduleInventory.sort((a, b) => compareText(a.moduleRef, b.moduleRef));
    systemInventory.sort((a, b) => compareText(a.systemRef, b.systemRef));

    return {
      formatVersion: 1,
      status: uniqueFindings.length ? 'conflicts' : 'clean',
      counts: {
        systems: systems.length,
        modules: modules.length,
        pathClaims: claims.length,
        filesystemObjects: objects.length,
        findings: uniqueFindings.length,
      },
      systems: systemInventory,
      modules: moduleInventory,
      claims,
      objects,
      findings: uniqueFindings,
    };
  } finally {
    db.close();
  }
}

function parseArgs(args) {
  let dataDir = '';
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === '--data-dir' && args[index + 1] && !args[index + 1].startsWith('--')) {
      if (dataDir) throw new Error('Duplicate --data-dir option.');
      dataDir = args[++index];
    } else if (args[index] === '--help' || args[index] === '-h') {
      return { help: true };
    } else {
      throw new Error('Usage: node scripts/inventory-catalog-paths.mjs --data-dir <absolute-path>');
    }
  }
  if (!dataDir) throw new Error('Usage: node scripts/inventory-catalog-paths.mjs --data-dir <absolute-path>');
  return { dataDir };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const options = parseArgs(process.argv.slice(2));
    if (options.help) {
      process.stdout.write('Usage: node scripts/inventory-catalog-paths.mjs --data-dir <absolute-path>\n');
    } else {
      const report = inventoryCatalogPaths(options);
      process.stdout.write(JSON.stringify(report, null, 2) + '\n');
      if (report.findings.length) process.exitCode = 2;
    }
  } catch (error) {
    process.stderr.write('Catalog path inventory failed: ' + error.message + '\n');
    process.exitCode = 1;
  }
}
