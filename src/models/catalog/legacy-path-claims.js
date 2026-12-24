import crypto from 'node:crypto';
import { deriveCatalogPathFingerprints } from '../../security/file-hardening.js';

const MAX_REPORT_BYTES = 20 * 1024 * 1024;
const OPAQUE_REF = /^[a-z][a-z0-9-]*-[a-f0-9]{24}$/;

function plannerError(code, message, status = 400) {
  const error = new Error(message);
  error.name = 'CatalogLegacyPathPlanError';
  error.code = code;
  error.status = status;
  return error;
}

function shaFingerprint(value) {
  return crypto.createHash('sha256').update(String(value), 'utf8').digest('hex').slice(0, 24);
}

function opaqueRef(kind, value) {
  return kind + '-' + shaFingerprint(kind + ':' + value);
}

function stableJson(value) {
  if (Array.isArray(value)) return '[' + value.map(stableJson).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map((key) => JSON.stringify(key) + ':' + stableJson(value[key])).join(',') + '}';
  }
  return JSON.stringify(value);
}

function keyed(secret, purpose, value) {
  return crypto.createHmac('sha256', Buffer.from(secret, 'hex'))
    .update(purpose, 'utf8').update('\0').update(value, 'utf8').digest('hex');
}

function readSecret(db) {
  const secret = db.prepare('SELECT path_claim_hmac_secret FROM catalog_settings WHERE id = 1').get()?.path_claim_hmac_secret;
  if (typeof secret !== 'string' || !/^[a-f0-9]{64}$/i.test(secret)) {
    throw plannerError('PATH_CLAIM_KEY_UNAVAILABLE', 'Catalog path-claim key is missing or invalid; refusing to plan legacy claims.', 500);
  }
  return secret;
}

function validateInventoryReport(report, secret) {
  if (!report || typeof report !== 'object' || Array.isArray(report) ||
      report.formatVersion !== 1 ||
      !['clean', 'conflicts'].includes(report.status) ||
      !report.counts || typeof report.counts !== 'object' ||
      !Array.isArray(report.systems) || !Array.isArray(report.modules) ||
      !Array.isArray(report.claims) || !Array.isArray(report.objects) ||
      !Array.isArray(report.findings)) {
    throw plannerError('INVENTORY_REPORT_INVALID', 'Inventory report does not match the supported Catalog inventory v1 contract.');
  }

  const expectedCounts = {
    systems: report.systems.length,
    modules: report.modules.length,
    pathClaims: report.claims.length,
    filesystemObjects: report.objects.length,
    findings: report.findings.length,
  };
  for (const [key, value] of Object.entries(expectedCounts)) {
    if (!Number.isSafeInteger(report.counts[key]) || report.counts[key] !== value) {
      throw plannerError('INVENTORY_REPORT_INVALID', 'Inventory report count mismatch for ' + key + '.');
    }
  }
  if (report.claims.length > 100000 || report.objects.length > 100000 || report.findings.length > 100000) {
    throw plannerError('INVENTORY_REPORT_TOO_LARGE', 'Inventory report exceeds the supported item limit.', 413);
  }

  for (const system of report.systems) {
    if (!system || typeof system.systemRef !== 'string' || !OPAQUE_REF.test(system.systemRef) ||
        typeof system.isArchived !== 'boolean' || !/^[a-f0-9]{24}$/.test(system.slugFingerprint) ||
        (system.erpGuidFingerprint !== null && !/^[a-f0-9]{24}$/.test(system.erpGuidFingerprint))) {
      throw plannerError('INVENTORY_REPORT_INVALID', 'Inventory report contains an invalid system identity reference.');
    }
  }

  for (const module of report.modules) {
    if (!module || typeof module.moduleRef !== 'string' || !OPAQUE_REF.test(module.moduleRef) ||
        typeof module.ownerRef !== 'string' || !OPAQUE_REF.test(module.ownerRef) ||
        typeof module.moduleType !== 'string' || typeof module.status !== 'string' ||
        typeof module.pathFingerprint !== 'string' || !/^[a-f0-9]{24}$/.test(module.pathFingerprint)) {
      throw plannerError('INVENTORY_REPORT_INVALID', 'Inventory report contains an invalid module identity reference.');
    }
  }

  for (const claim of report.claims) {
    if (!claim || typeof claim.relativePath !== 'string' || !claim.relativePath ||
        typeof claim.role !== 'string' || !claim.role || claim.role.length > 128 ||
        typeof claim.ownerRef !== 'string' || !OPAQUE_REF.test(claim.ownerRef) ||
        (claim.moduleRef !== null && claim.moduleRef !== undefined &&
          (typeof claim.moduleRef !== 'string' || !OPAQUE_REF.test(claim.moduleRef))) ||
        typeof claim.pathFingerprint !== 'string' || claim.pathFingerprint !== shaFingerprint(claim.relativePath) ||
        !['present', 'missing', 'symlink', 'unexpected-type', 'uninspectable'].includes(claim.state) ||
        typeof claim.required !== 'boolean' || !['file', 'directory'].includes(claim.expectedType)) {
      throw plannerError('INVENTORY_REPORT_INVALID', 'Inventory report contains an invalid or mismatched path claim.');
    }
    try {
      deriveCatalogPathFingerprints(claim.relativePath, secret);
    } catch (error) {
      throw plannerError('INVENTORY_REPORT_UNSAFE_PATH', 'Inventory report contains a path rejected by the shared canonicalizer: ' + error.message);
    }
  }

  for (const object of report.objects) {
    if (!object || typeof object.pathFingerprint !== 'string' || !/^[a-f0-9]{24}$/.test(object.pathFingerprint) ||
        (object.relativePath !== undefined &&
          (typeof object.relativePath !== 'string' || object.pathFingerprint !== shaFingerprint(object.relativePath)))) {
      throw plannerError('INVENTORY_REPORT_INVALID', 'Inventory report contains an invalid filesystem object record.');
    }
    if (object.relativePath !== undefined) {
      try {
        deriveCatalogPathFingerprints(object.relativePath, secret);
      } catch (error) {
        throw plannerError('INVENTORY_REPORT_UNSAFE_PATH', 'Inventory report contains an unsafe filesystem object path: ' + error.message);
      }
    }
  }

  for (const finding of report.findings) {
    if (!finding || typeof finding.type !== 'string' || !finding.type ||
        (finding.moduleRef !== undefined && finding.moduleRef !== null && !OPAQUE_REF.test(finding.moduleRef)) ||
        (finding.ownerRef !== undefined && finding.ownerRef !== null && !OPAQUE_REF.test(finding.ownerRef)) ||
        (finding.ownerRefs !== undefined && (!Array.isArray(finding.ownerRefs) || finding.ownerRefs.some((ref) => !OPAQUE_REF.test(ref)))) ||
        ['pathFingerprint', 'storedPathFingerprint', 'expectedPathFingerprint'].some((key) =>
          finding[key] !== undefined && finding[key] !== null && !/^[a-f0-9]{24}$/.test(finding[key]))) {
      throw plannerError('INVENTORY_REPORT_INVALID', 'Inventory report contains an invalid finding record.');
    }
  }

  if ((report.findings.length === 0) !== (report.status === 'clean')) {
    throw plannerError('INVENTORY_REPORT_INVALID', 'Inventory report status does not agree with its finding count.');
  }

  const serialized = stableJson(report);
  if (Buffer.byteLength(serialized, 'utf8') > MAX_REPORT_BYTES) {
    throw plannerError('INVENTORY_REPORT_TOO_LARGE', 'Inventory report exceeds the supported size limit.', 413);
  }
  return serialized;
}


function isStructuralSharedDirectory(relativePath) {
  if (['systems', 'erps', 'apps'].includes(relativePath)) return true;
  const parts = relativePath.split('/');
  return parts.length === 2 && parts[0] === 'apps';
}

function readCatalogIdentityMaps(db) {
  const systemRows = db.prepare('SELECT id, erp_guid, slug, is_archived FROM systems').all();
  const moduleRows = db.prepare('SELECT module_guid, erp_guid, module_type, status, db_filename FROM erp_modules').all();
  const systems = new Map();
  for (const row of systemRows) {
    const ref = opaqueRef('system', row.id);
    if (!systems.has(ref)) systems.set(ref, []);
    systems.get(ref).push(row);
  }
  const modules = new Map();
  for (const row of moduleRows) {
    const ref = opaqueRef('module', row.module_guid);
    if (!modules.has(ref)) modules.set(ref, []);
    modules.get(ref).push(row);
  }
  return { systems, modules, systemRows, moduleRows };
}

function sameMultiset(left, right) {
  if (left.length !== right.length) return false;
  const counts = new Map();
  for (const value of left) counts.set(value, (counts.get(value) || 0) + 1);
  for (const value of right) {
    const count = counts.get(value) || 0;
    if (count === 0) return false;
    if (count === 1) counts.delete(value);
    else counts.set(value, count - 1);
  }
  return counts.size === 0;
}

function validateReportMatchesCatalog(report, maps) {
  const systemSignatures = maps.systemRows.map((system) => JSON.stringify([
    opaqueRef('system', system.id),
    Boolean(system.is_archived),
    shaFingerprint(system.slug ?? ''),
    system.erp_guid ? shaFingerprint(String(system.erp_guid)) : null,
  ]));
  const reportedSystemSignatures = report.systems.map((system) => JSON.stringify([
    system.systemRef,
    system.isArchived,
    system.slugFingerprint,
    system.erpGuidFingerprint,
  ]));
  if (!sameMultiset(systemSignatures, reportedSystemSignatures)) {
    throw plannerError('INVENTORY_CATALOG_SNAPSHOT_MISMATCH', 'Inventory system identities or path metadata no longer match the current Catalog.', 409);
  }

  const moduleSignatures = maps.moduleRows.map((module) => {
    const erpGuid = String(module.erp_guid || '');
    const matchingSystems = erpGuid
      ? maps.systemRows.filter((system) => String(system.erp_guid || '') === erpGuid)
      : [];
    const ownerRef = matchingSystems.length === 1
      ? opaqueRef('system', matchingSystems[0].id)
      : opaqueRef('orphan-erp', erpGuid);
    return JSON.stringify([
      opaqueRef('module', module.module_guid),
      ownerRef,
      String(module.module_type ?? ''),
      String(module.status ?? ''),
      shaFingerprint(module.db_filename ?? ''),
    ]);
  });
  const reportedModuleSignatures = report.modules.map((module) => JSON.stringify([
    module.moduleRef,
    module.ownerRef,
    module.moduleType,
    module.status,
    module.pathFingerprint,
  ]));
  if (!sameMultiset(moduleSignatures, reportedModuleSignatures)) {
    throw plannerError('INVENTORY_CATALOG_SNAPSHOT_MISMATCH', 'Inventory module identities or stored paths no longer match the current Catalog.', 409);
  }
}

function resolveOwner(claim, maps) {
  const systemRows = maps.systems.get(claim.ownerRef) || [];
  const moduleRows = claim.moduleRef ? (maps.modules.get(claim.moduleRef) || []) : [];
  const system = systemRows.length === 1 ? systemRows[0] : null;
  const module = moduleRows.length === 1 ? moduleRows[0] : null;
  let ownerRef = claim.ownerRef;
  let erpGuid = null;
  let moduleGuid = null;
  let moduleType = null;
  let identityConflict = systemRows.length > 1 || moduleRows.length > 1;

  if (system && system.erp_guid) erpGuid = String(system.erp_guid);
  if (module && module.erp_guid) {
    const moduleErpGuid = String(module.erp_guid);
    if (erpGuid && erpGuid !== moduleErpGuid) {
      identityConflict = true;
      ownerRef = 'legacy-identity-' + shaFingerprint(claim.ownerRef + ':' + claim.moduleRef);
      erpGuid = null;
    } else {
      erpGuid = moduleErpGuid;
      moduleGuid = String(module.module_guid);
      moduleType = String(module.module_type);
    }
  } else if (claim.moduleRef) {
    identityConflict = true;
  }

  if (systemRows.length > 1) {
    ownerRef = 'legacy-identity-' + shaFingerprint(claim.ownerRef + ':ambiguous-system');
    erpGuid = null;
    moduleGuid = null;
    moduleType = null;
  }
  if (identityConflict) {
    moduleGuid = null;
    moduleType = null;
  }
  return {
    ownerRef,
    ownerKind: erpGuid ? 'erp' : 'unresolved',
    erpGuid,
    moduleGuid,
    moduleType,
    identityConflict,
  };
}

function indexBy(items, keyName) {
  const index = new Map();
  for (const item of items) {
    const key = item[keyName];
    if (!index.has(key)) index.set(key, []);
    index.get(key).push(item);
  }
  return index;
}

function compatibleLegacyClaims(left, right, exact) {
  const sameErpOwner = left.ownerKind === 'erp' && right.ownerKind === 'erp' &&
    left.erpGuid === right.erpGuid && left.ownerRef === right.ownerRef;
  const sameUnresolvedOwner = left.ownerKind === 'unresolved' && right.ownerKind === 'unresolved' &&
    left.ownerRef === right.ownerRef;
  const exactSameIdentity = left.moduleGuid
    ? left.moduleGuid === right.moduleGuid && left.moduleType === right.moduleType
    : left.targetRole === right.targetRole && right.moduleGuid === null;
  return (sameErpOwner && (!exact || exactSameIdentity)) ||
    (sameUnresolvedOwner && (!exact || left.targetRole === right.targetRole));
}

function plannedNamespaceConflicts(plannedClaims) {
  const fullPaths = new Map();
  const prefixes = new Map();
  const conflicts = [];
  const seen = new Set();

  function record(left, right, exact) {
    if (compatibleLegacyClaims(left, right, exact)) return;
    const pair = [left.claimId, right.claimId].sort();
    const key = pair.join(':');
    if (seen.has(key)) return;
    seen.add(key);
    conflicts.push({
      leftClaimId: pair[0],
      rightClaimId: pair[1],
      reason: exact ? 'exact-path' : 'ancestor-descendant',
    });
  }

  for (const claim of plannedClaims) {
    for (const other of fullPaths.get(claim.comparisonKey) || []) record(claim, other, true);
    for (const other of prefixes.get(claim.comparisonKey) || []) record(claim, other, false);
    for (const fingerprint of claim.prefixFingerprints) {
      for (const other of fullPaths.get(fingerprint) || []) record(claim, other, fingerprint === claim.comparisonKey);
    }

    if (!fullPaths.has(claim.comparisonKey)) fullPaths.set(claim.comparisonKey, []);
    fullPaths.get(claim.comparisonKey).push(claim);
    for (const fingerprint of claim.prefixFingerprints) {
      if (!prefixes.has(fingerprint)) prefixes.set(fingerprint, []);
      prefixes.get(fingerprint).push(claim);
    }
  }
  return conflicts;
}

function existingReservationConflicts(db, plannedClaims) {
  const liveClaims = db.prepare("SELECT claim_id, generation_id, erp_guid, comparison_key FROM catalog_path_claims WHERE claim_state <> 'released'").all();
  const livePrefixes = db.prepare("SELECT prefix.claim_id, prefix.prefix_hmac FROM catalog_path_claim_prefixes prefix JOIN catalog_path_claims claim ON claim.claim_id = prefix.claim_id WHERE claim.claim_state <> 'released'").all();
  const legacyClaims = db.prepare("SELECT claim_id, owner_ref, comparison_key FROM catalog_path_legacy_claims WHERE claim_state IN ('active', 'manual_repair')").all();
  const legacyPrefixes = db.prepare("SELECT prefix.claim_id, prefix.prefix_hmac FROM catalog_path_legacy_claim_prefixes prefix JOIN catalog_path_legacy_claims claim ON claim.claim_id = prefix.claim_id WHERE claim.claim_state IN ('active', 'manual_repair')").all();
  const liveFullIndex = indexBy(liveClaims, 'comparison_key');
  const livePrefixIndex = indexBy(livePrefixes, 'prefix_hmac');
  const legacyFullIndex = indexBy(legacyClaims, 'comparison_key');
  const legacyPrefixIndex = indexBy(legacyPrefixes, 'prefix_hmac');

  const conflicts = [];
  for (const candidate of plannedClaims) {
    const liveMatches = [...new Map([
      ...(liveFullIndex.get(candidate.comparisonKey) || []),
      ...(livePrefixIndex.get(candidate.comparisonKey) || []),
      ...candidate.prefixFingerprints.flatMap((fingerprint) => liveFullIndex.get(fingerprint) || []),
    ].map((claim) => [claim.claim_id, claim])).values()];
    const legacyMatches = [...new Map([
      ...(legacyFullIndex.get(candidate.comparisonKey) || []),
      ...(legacyPrefixIndex.get(candidate.comparisonKey) || []),
      ...candidate.prefixFingerprints.flatMap((fingerprint) => legacyFullIndex.get(fingerprint) || []),
    ].map((claim) => [claim.claim_id, claim])).values()];
    for (const claim of liveMatches) {
      conflicts.push({
        plannedClaimId: candidate.claimId,
        existingKind: 'generation',
        existingClaimId: claim.claim_id,
        existingGenerationId: claim.generation_id,
      });
    }
    for (const claim of legacyMatches) {
      conflicts.push({
        plannedClaimId: candidate.claimId,
        existingKind: 'legacy',
        existingClaimId: claim.claim_id,
      });
    }
  }
  return conflicts;
}

/**
 * Additive Catalog schema for a future reviewed legacy-claim import.
 * This creates only empty schema; the planner below is strictly read-only.
 */
export function ensureCatalogPathLegacySchema(db) {
  db.exec(String.raw`
    CREATE TABLE IF NOT EXISTS catalog_path_legacy_imports (
      report_id_hmac TEXT PRIMARY KEY CHECK (length(report_id_hmac) = 64 AND report_id_hmac NOT GLOB '*[^0-9a-f]*'),
      inventory_id_hmac TEXT NOT NULL UNIQUE CHECK (length(inventory_id_hmac) = 64 AND inventory_id_hmac NOT GLOB '*[^0-9a-f]*'),
      report_hmac TEXT NOT NULL CHECK (length(report_hmac) = 64 AND report_hmac NOT GLOB '*[^0-9a-f]*'),
      report_version INTEGER NOT NULL CHECK (report_version = 1),
      import_state TEXT NOT NULL CHECK (import_state IN ('planned', 'applied')),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS catalog_path_legacy_owners (
      owner_id TEXT PRIMARY KEY,
      report_id_hmac TEXT NOT NULL REFERENCES catalog_path_legacy_imports(report_id_hmac) ON DELETE RESTRICT,
      owner_ref TEXT NOT NULL,
      owner_kind TEXT NOT NULL CHECK (owner_kind IN ('erp', 'unresolved')),
      erp_guid TEXT,
      owner_state TEXT NOT NULL CHECK (owner_state IN ('active', 'manual_repair')),
      evidence_json TEXT NOT NULL DEFAULT '{}',
      UNIQUE (report_id_hmac, owner_ref),
      CHECK ((owner_kind = 'erp' AND erp_guid IS NOT NULL) OR
             (owner_kind = 'unresolved' AND erp_guid IS NULL))
    );

    CREATE TABLE IF NOT EXISTS catalog_path_legacy_claims (
      claim_id TEXT PRIMARY KEY,
      report_id_hmac TEXT NOT NULL REFERENCES catalog_path_legacy_imports(report_id_hmac) ON DELETE RESTRICT,
      owner_id TEXT NOT NULL REFERENCES catalog_path_legacy_owners(owner_id) ON DELETE RESTRICT,
      owner_ref TEXT NOT NULL,
      module_guid TEXT,
      module_type TEXT,
      target_role TEXT NOT NULL,
      canonical_relative_path TEXT NOT NULL,
      comparison_key TEXT NOT NULL CHECK (length(comparison_key) = 64 AND comparison_key NOT GLOB '*[^0-9a-f]*'),
      component_depth INTEGER NOT NULL CHECK (component_depth > 0),
      claim_state TEXT NOT NULL CHECK (claim_state IN ('active', 'manual_repair')),
      evidence_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      CHECK ((module_guid IS NULL) = (module_type IS NULL))
    );

    CREATE INDEX IF NOT EXISTS idx_catalog_path_legacy_claims_comparison
      ON catalog_path_legacy_claims(comparison_key, claim_state);
    CREATE INDEX IF NOT EXISTS idx_catalog_path_legacy_claims_owner
      ON catalog_path_legacy_claims(owner_id);

    CREATE TABLE IF NOT EXISTS catalog_path_legacy_claim_prefixes (
      claim_id TEXT NOT NULL REFERENCES catalog_path_legacy_claims(claim_id) ON DELETE RESTRICT,
      component_depth INTEGER NOT NULL CHECK (component_depth > 0),
      prefix_hmac TEXT NOT NULL CHECK (length(prefix_hmac) = 64 AND prefix_hmac NOT GLOB '*[^0-9a-f]*'),
      PRIMARY KEY (claim_id, component_depth)
    );
    CREATE INDEX IF NOT EXISTS idx_catalog_path_legacy_prefix_fingerprint
      ON catalog_path_legacy_claim_prefixes(prefix_hmac, component_depth);
  `);

  db.exec(String.raw`
    CREATE TRIGGER IF NOT EXISTS trg_catalog_path_claims_no_legacy_overlap_insert
    BEFORE INSERT ON catalog_path_claims
    WHEN NEW.claim_state <> 'released'
    BEGIN
      SELECT CASE WHEN EXISTS (
        SELECT 1 FROM catalog_path_legacy_claims legacy
        WHERE legacy.claim_state IN ('active', 'manual_repair')
          AND legacy.comparison_key = NEW.comparison_key
      ) OR EXISTS (
        SELECT 1 FROM catalog_path_legacy_claim_prefixes prefix
        JOIN catalog_path_legacy_claims legacy ON legacy.claim_id = prefix.claim_id
        WHERE legacy.claim_state IN ('active', 'manual_repair')
          AND prefix.prefix_hmac = NEW.comparison_key
      )
      THEN RAISE(ABORT, 'Catalog path claim overlaps a legacy reservation') END;
    END;

    CREATE TRIGGER IF NOT EXISTS trg_catalog_path_prefixes_no_legacy_overlap_insert
    BEFORE INSERT ON catalog_path_claim_prefixes
    BEGIN
      SELECT CASE WHEN EXISTS (
        SELECT 1 FROM catalog_path_claims candidate
        JOIN catalog_path_legacy_claims legacy
          ON legacy.comparison_key = NEW.prefix_hmac
        WHERE candidate.claim_id = NEW.claim_id
          AND candidate.claim_state <> 'released'
          AND legacy.claim_state IN ('active', 'manual_repair')
      ) OR EXISTS (
        SELECT 1 FROM catalog_path_claims candidate
        JOIN catalog_path_legacy_claim_prefixes legacy_prefix
          ON legacy_prefix.prefix_hmac = candidate.comparison_key
        JOIN catalog_path_legacy_claims legacy ON legacy.claim_id = legacy_prefix.claim_id
        WHERE candidate.claim_id = NEW.claim_id
          AND candidate.claim_state <> 'released'
          AND legacy.claim_state IN ('active', 'manual_repair')
      )
      THEN RAISE(ABORT, 'Catalog path claim overlaps a legacy reservation') END;
    END;

    CREATE TRIGGER IF NOT EXISTS trg_catalog_path_claims_no_legacy_overlap_update
    BEFORE UPDATE OF generation_id, comparison_key, claim_state ON catalog_path_claims
    WHEN NEW.claim_state <> 'released'
    BEGIN
      SELECT CASE WHEN EXISTS (
        SELECT 1 FROM catalog_path_legacy_claims legacy
        WHERE legacy.claim_state IN ('active', 'manual_repair')
          AND legacy.comparison_key = NEW.comparison_key
      ) OR EXISTS (
        SELECT 1 FROM catalog_path_legacy_claim_prefixes prefix
        JOIN catalog_path_legacy_claims legacy ON legacy.claim_id = prefix.claim_id
        WHERE legacy.claim_state IN ('active', 'manual_repair')
          AND prefix.prefix_hmac = NEW.comparison_key
      ) OR EXISTS (
        SELECT 1 FROM catalog_path_claim_prefixes own_prefix
        JOIN catalog_path_legacy_claims legacy
          ON legacy.comparison_key = own_prefix.prefix_hmac
        WHERE own_prefix.claim_id = NEW.claim_id
          AND legacy.claim_state IN ('active', 'manual_repair')
      )
      THEN RAISE(ABORT, 'Catalog path claim overlaps a legacy reservation') END;
    END;

    CREATE TRIGGER IF NOT EXISTS trg_catalog_path_legacy_claims_owner_identity_insert
    BEFORE INSERT ON catalog_path_legacy_claims
    BEGIN
      SELECT CASE WHEN NOT EXISTS (
        SELECT 1 FROM catalog_path_legacy_owners owner
        WHERE owner.owner_id = NEW.owner_id
          AND owner.report_id_hmac = NEW.report_id_hmac
          AND owner.owner_ref = NEW.owner_ref
      ) THEN RAISE(ABORT, 'Legacy path claim owner identity does not match its report') END;
    END;

    CREATE TRIGGER IF NOT EXISTS trg_catalog_path_legacy_claims_immutable
    BEFORE UPDATE ON catalog_path_legacy_claims
    BEGIN
      SELECT RAISE(ABORT, 'Legacy path claims are immutable pending explicit disposition');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_catalog_path_legacy_owners_immutable
    BEFORE UPDATE ON catalog_path_legacy_owners
    BEGIN
      SELECT RAISE(ABORT, 'Legacy path owner identity is immutable');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_catalog_path_legacy_owners_retained
    BEFORE DELETE ON catalog_path_legacy_owners
    BEGIN
      SELECT RAISE(ABORT, 'Legacy path owners must be retained');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_catalog_path_legacy_imports_retained
    BEFORE DELETE ON catalog_path_legacy_imports
    BEGIN
      SELECT RAISE(ABORT, 'Legacy path import identity must be retained');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_catalog_path_legacy_imports_identity_immutable
    BEFORE UPDATE OF report_id_hmac, inventory_id_hmac, report_hmac, report_version, created_at
    ON catalog_path_legacy_imports
    BEGIN
      SELECT RAISE(ABORT, 'Legacy path import identity is immutable');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_catalog_path_legacy_imports_state_guard
    BEFORE UPDATE OF import_state ON catalog_path_legacy_imports
    WHEN OLD.import_state <> 'planned' OR NEW.import_state <> 'applied'
    BEGIN
      SELECT RAISE(ABORT, 'Legacy path import state may only advance from planned to applied');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_catalog_path_legacy_prefixes_retained
    BEFORE DELETE ON catalog_path_legacy_claim_prefixes
    BEGIN
      SELECT RAISE(ABORT, 'Legacy path prefix fingerprints must be retained');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_catalog_path_legacy_prefixes_validate_insert
    BEFORE INSERT ON catalog_path_legacy_claim_prefixes
    BEGIN
      SELECT CASE WHEN NOT EXISTS (
        SELECT 1 FROM catalog_path_legacy_claims claim
        WHERE claim.claim_id = NEW.claim_id
          AND NEW.component_depth <= claim.component_depth
      ) THEN RAISE(ABORT, 'Legacy path prefix does not match its claim') END;
    END;

    CREATE TRIGGER IF NOT EXISTS trg_catalog_path_legacy_prefixes_match_full_path
    BEFORE INSERT ON catalog_path_legacy_claim_prefixes
    WHEN NEW.component_depth = (
      SELECT component_depth FROM catalog_path_legacy_claims WHERE claim_id = NEW.claim_id
    )
    BEGIN
      SELECT CASE WHEN NEW.prefix_hmac <> (
        SELECT comparison_key FROM catalog_path_legacy_claims WHERE claim_id = NEW.claim_id
      ) THEN RAISE(ABORT, 'Final legacy path prefix must match its full-path fingerprint') END;
    END;

    CREATE TRIGGER IF NOT EXISTS trg_catalog_path_legacy_prefixes_immutable
    BEFORE UPDATE ON catalog_path_legacy_claim_prefixes
    BEGIN
      SELECT RAISE(ABORT, 'Legacy path prefix fingerprints are immutable');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_catalog_path_legacy_claims_retained
    BEFORE DELETE ON catalog_path_legacy_claims
    BEGIN
      SELECT RAISE(ABORT, 'Legacy path claims must be retained pending explicit disposition');
    END;
  `);

  const currentVersion = Number(db.prepare('SELECT MAX(version) AS version FROM catalog_path_schema_migrations').get()?.version || 0);
  if (currentVersion > 6) {
    throw new Error('Catalog legacy path schema version ' + currentVersion + ' is newer than this application supports.');
  }
  db.prepare('INSERT OR IGNORE INTO catalog_path_schema_migrations (version, applied_at) VALUES (3, ?)')
    .run(new Date().toISOString());
}

export function createCatalogLegacyPathPlanner({ catalogDb }) {
  if (!catalogDb) throw new TypeError('Legacy path planner requires the Catalog database.');

  function planLegacyImportInSnapshot({ inventoryId, report, expectedReportHmac } = {}) {
    if (typeof inventoryId !== 'string' || !/^[A-Za-z0-9._:-]{1,200}$/.test(inventoryId)) {
      throw plannerError('INVENTORY_ID_INVALID', 'Inventory ID must be a bounded opaque identifier.');
    }
    const secret = readSecret(catalogDb);
    const serialized = validateInventoryReport(report, secret);
    const reportHmac = keyed(secret, 'catalog-legacy-report-v1', serialized);
    const inventoryIdHmac = keyed(secret, 'catalog-legacy-inventory-id-v1', inventoryId);
    if (expectedReportHmac !== undefined && expectedReportHmac !== reportHmac) {
      throw plannerError('INVENTORY_REPORT_CHANGED', 'Inventory ID was reused with different report contents.', 409);
    }
    const existingImport = catalogDb.prepare('SELECT report_id_hmac, report_hmac, import_state FROM catalog_path_legacy_imports WHERE inventory_id_hmac = ?')
      .get(inventoryIdHmac);
    if (existingImport && existingImport.report_hmac !== reportHmac) {
      throw plannerError('INVENTORY_ID_REUSED', 'This inventory ID is already bound to a different report.', 409);
    }

    const reportIdHmac = keyed(secret, 'catalog-legacy-report-id-v1', inventoryIdHmac + ':' + reportHmac);
    if (existingImport && existingImport.report_id_hmac !== reportIdHmac) {
      throw plannerError('LEGACY_IMPORT_RECORD_INCONSISTENT', 'Legacy import identity does not match its inventory/report binding.', 500);
    }
    const planIdHmac = keyed(secret, 'catalog-legacy-plan-v1', inventoryIdHmac + ':' + reportHmac);
    const maps = readCatalogIdentityMaps(catalogDb);
    validateReportMatchesCatalog(report, maps);
    const findingModuleRefs = new Set();
    const findingModuleTypes = new Set();
    const findingOwnerRefs = new Set();
    const findingOwnerRoleKeys = new Set();
    const findingPathFingerprints = new Set();
    let hasUnscopedFinding = false;

    for (const finding of report.findings) {
      if (finding.moduleRef) {
        findingModuleRefs.add(finding.moduleRef);
        const matchedModule = report.modules.find((module) => module.moduleRef === finding.moduleRef);
        if (matchedModule?.moduleType) findingModuleTypes.add(matchedModule.moduleType);
      }
      if (finding.moduleType) findingModuleTypes.add(finding.moduleType);
      if (finding.ownerRef && finding.role) {
        const role = finding.role === 'attachment-content' ? 'attachments-directory'
          : finding.role === 'erp-content' || finding.role === 'unclassified-erp-entry' ? 'erp-directory'
            : finding.role === 'unclassified-system-entry' ? 'system-directory' : finding.role;
        findingOwnerRoleKeys.add(finding.ownerRef + ':' + role);
      }
      if (finding.type === 'duplicate-erp-identity' || finding.type === 'case-insensitive-path-collision') {
        if (finding.ownerRef) findingOwnerRefs.add(finding.ownerRef);
        for (const ownerRef of finding.ownerRefs || []) findingOwnerRefs.add(ownerRef);
      }
      for (const key of ['pathFingerprint', 'storedPathFingerprint', 'expectedPathFingerprint']) {
        if (finding[key]) findingPathFingerprints.add(finding[key]);
      }
      if (!finding.moduleRef && !finding.ownerRef && !(finding.ownerRefs || []).length &&
          !finding.pathFingerprint && !finding.storedPathFingerprint && !finding.expectedPathFingerprint) {
        hasUnscopedFinding = true;
      }
    }

    const plannedClaims = [];
    const ownerCandidates = new Map();
    const sourceClaims = report.claims.map((claim, index) => ({
      source: 'inventory-claim',
      sourceIndex: index,
      relativePath: claim.relativePath,
      pathFingerprint: claim.pathFingerprint,
      role: claim.role,
      ownerRef: claim.ownerRef,
      moduleRef: claim.moduleRef || null,
      expectedType: claim.expectedType || null,
      required: Boolean(claim.required),
      filesystemState: claim.state || null,
      actualType: claim.actualType || null,
      metadata: claim.metadata || null,
    }));

    const claimedPaths = report.claims.map((claim) => deriveCatalogPathFingerprints(claim.relativePath, secret));
    for (const object of report.objects) {
      if (!object.relativePath || isStructuralSharedDirectory(object.relativePath)) continue;
      const objectPath = deriveCatalogPathFingerprints(object.relativePath, secret);
      const covered = claimedPaths.some((claimPath) =>
        objectPath.prefixFingerprints.includes(claimPath.comparisonKey));
      if (!covered) {
        sourceClaims.push({
          source: 'filesystem-object',
          sourceIndex: sourceClaims.length,
          relativePath: object.relativePath,
          pathFingerprint: object.pathFingerprint,
          role: 'legacy-orphan-object',
          ownerRef: 'legacy-object-' + object.pathFingerprint,
          moduleRef: null,
          expectedType: null,
          required: false,
          filesystemState: object.type === 'symlink' ? 'symlink' : 'present',
          actualType: object.type || null,
          metadata: {
            sizeBytes: object.sizeBytes ?? null,
            mode: object.mode ?? null,
            uid: object.uid ?? null,
            gid: object.gid ?? null,
          },
        });
        claimedPaths.push(objectPath);
      }
    }

    for (const source of sourceClaims) {
      const fingerprintSet = deriveCatalogPathFingerprints(source.relativePath, secret);
      const resolution = source.source === 'filesystem-object'
        ? { ownerRef: source.ownerRef, ownerKind: 'unresolved', erpGuid: null, moduleGuid: null, moduleType: null, identityConflict: false }
        : resolveOwner(source, maps);
      if (!ownerCandidates.has(resolution.ownerRef)) ownerCandidates.set(resolution.ownerRef, new Set());
      if (resolution.erpGuid) ownerCandidates.get(resolution.ownerRef).add(resolution.erpGuid);

      const roleModuleType = source.role.startsWith('module-db:') || source.role.startsWith('module-cleanup-candidate:')
        ? source.role.slice(source.role.indexOf(':') + 1)
        : null;
      const relatedFinding = hasUnscopedFinding ||
        findingModuleRefs.has(source.moduleRef) ||
        (roleModuleType && findingModuleTypes.has(roleModuleType)) ||
        findingOwnerRefs.has(source.ownerRef) ||
        findingOwnerRoleKeys.has(source.ownerRef + ':' + source.role) ||
        findingPathFingerprints.has(source.pathFingerprint) ||
        resolution.identityConflict ||
        resolution.ownerKind === 'unresolved' ||
        ['symlink', 'unexpected-type', 'uninspectable'].includes(source.filesystemState) ||
        (source.required && source.filesystemState !== 'present');
      const claimState = relatedFinding ? 'manual_repair' : 'active';
      const claimId = keyed(secret, 'catalog-legacy-claim-id-v1',
        reportIdHmac + ':' + source.source + ':' + source.sourceIndex + ':' + source.ownerRef + ':' + source.role + ':' + fingerprintSet.comparisonKey);

      plannedClaims.push({
        claimId,
        ownerRef: resolution.ownerRef,
        ownerKind: resolution.ownerKind,
        erpGuid: resolution.erpGuid,
        moduleGuid: resolution.moduleGuid,
        moduleType: resolution.moduleType,
        targetRole: source.role,
        canonicalRelativePath: fingerprintSet.canonicalRelativePath,
        comparisonKey: fingerprintSet.comparisonKey,
        componentDepth: fingerprintSet.componentDepth,
        prefixFingerprints: [...fingerprintSet.prefixFingerprints],
        claimState,
        evidence: {
          source: source.source,
          sourceIndex: source.sourceIndex,
          inventoryOwnerRef: source.ownerRef,
          moduleRef: source.moduleRef,
          reportedRelativePath: source.relativePath,
          pathFingerprint: source.pathFingerprint,
          expectedType: source.expectedType,
          required: source.required,
          filesystemState: source.filesystemState,
          actualType: source.actualType,
          metadata: source.metadata,
          identityConflict: resolution.identityConflict,
        },
      });
    }

    for (const claim of plannedClaims) {
      const erpCandidates = ownerCandidates.get(claim.ownerRef) || new Set();
      if (erpCandidates.size > 1) {
        claim.ownerKind = 'unresolved';
        claim.erpGuid = null;
        claim.moduleGuid = null;
        claim.moduleType = null;
        claim.claimState = 'manual_repair';
        claim.evidence.identityConflict = true;
      }
    }

    const ownerMap = new Map();
    for (const claim of plannedClaims) {
      if (!ownerMap.has(claim.ownerRef)) {
        const ownerId = keyed(secret, 'catalog-legacy-owner-id-v1', reportIdHmac + ':' + claim.ownerRef);
        ownerMap.set(claim.ownerRef, {
          ownerId,
          ownerRef: claim.ownerRef,
          ownerKind: claim.ownerKind,
          erpGuid: claim.ownerKind === 'erp' ? claim.erpGuid : null,
          ownerState: claim.claimState === 'manual_repair' ? 'manual_repair' : 'active',
          evidence: { source: 'catalog-inventory-v1', inventoryIdHmac },
        });
      } else {
        const owner = ownerMap.get(claim.ownerRef);
        if (owner.ownerKind !== claim.ownerKind || owner.erpGuid !== (claim.ownerKind === 'erp' ? claim.erpGuid : null)) {
          owner.ownerKind = 'unresolved';
          owner.erpGuid = null;
          owner.ownerState = 'manual_repair';
        }
        if (claim.claimState === 'manual_repair') owner.ownerState = 'manual_repair';
      }
      claim.ownerId = ownerMap.get(claim.ownerRef).ownerId;
    }
    for (const claim of plannedClaims) {
      const owner = ownerMap.get(claim.ownerRef);
      if (owner.ownerKind === 'unresolved') {
        claim.ownerKind = 'unresolved';
        claim.erpGuid = null;
        claim.moduleGuid = null;
        claim.moduleType = null;
        claim.claimState = 'manual_repair';
      }
    }

    const plannedConflicts = plannedNamespaceConflicts(plannedClaims);

    const existingConflicts = existingReservationConflicts(catalogDb, plannedClaims);
    const unresolvedOwnerCount = [...ownerMap.values()].filter((owner) => owner.ownerKind === 'unresolved').length;
    const manualRepairClaimCount = plannedClaims.filter((claim) => claim.claimState === 'manual_repair').length;
    const requiresOperatorDisposition = report.findings.length > 0 ||
      unresolvedOwnerCount > 0 || plannedConflicts.length > 0 || existingConflicts.length > 0;
    const importState = existingImport?.import_state || 'not_imported';

    return Object.freeze({
      planVersion: 1,
      planIdHmac,
      inventoryIdHmac,
      reportIdHmac,
      reportHmac,
      importState,
      importEnabled: false,
      requiresOperatorDisposition,
      counts: Object.freeze({
        owners: ownerMap.size,
        claims: plannedClaims.length,
        manualRepairClaims: manualRepairClaimCount,
        unresolvedOwners: unresolvedOwnerCount,
        reportFindings: report.findings.length,
        plannedConflicts: plannedConflicts.length,
        existingReservationConflicts: existingConflicts.length,
      }),
      owners: Object.freeze([...ownerMap.values()].map((owner) => Object.freeze(owner))),
      claims: Object.freeze(plannedClaims.map((claim) => Object.freeze(claim))),
      findings: Object.freeze(report.findings.map((finding) => Object.freeze(finding))),
      plannedConflicts: Object.freeze(plannedConflicts),
      existingReservationConflicts: Object.freeze(existingConflicts),
    });
  }

  function planLegacyImport(args = {}) {
    catalogDb.exec('BEGIN;');
    try {
      const plan = planLegacyImportInSnapshot(args);
      catalogDb.exec('COMMIT;');
      return plan;
    } catch (error) {
      try { catalogDb.exec('ROLLBACK;'); } catch { /* preserve the original error */ }
      throw error;
    }
  }

  return Object.freeze({ planLegacyImport });
}
