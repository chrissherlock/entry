const DATABASE_SIDECAR_SUFFIXES = Object.freeze(['-wal', '-shm', '-journal']);
const immutableRestorePlans = new WeakSet();

function cloneAndFreeze(value, seen = new Map()) {
  if (value === null || typeof value !== 'object') return value;
  if (Buffer.isBuffer(value) || ArrayBuffer.isView(value)) {
    throw new TypeError('Restore plans must describe payloads, not retain mutable binary data.');
  }
  if (seen.has(value)) throw new TypeError('Restore plans must not contain cyclic references.');
  const prototype = Object.getPrototypeOf(value);
  if (!Array.isArray(value) && prototype !== Object.prototype && prototype !== null) {
    throw new TypeError('Restore plans may contain only plain objects and arrays.');
  }
  const copy = Array.isArray(value) ? [] : {};
  seen.set(value, copy);
  if (Array.isArray(value)) {
    for (const item of value) copy.push(cloneAndFreeze(item, seen));
  } else {
    for (const [key, item] of Object.entries(value)) {
      if (item !== undefined) copy[key] = cloneAndFreeze(item, seen);
    }
  }
  seen.delete(value);
  return Object.freeze(copy);
}

function requireText(value, label) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new TypeError('Restore plan requires ' + label + '.');
  }
  return value;
}

function assertUnique(values, label) {
  if (new Set(values).size !== values.length) {
    throw new TypeError('Restore plan contains duplicate ' + label + '.');
  }
}

/**
 * Validate and detach the complete restore inventory from mutable caller data.
 * Payload bytes remain in the operation's private staging variables; the plan
 * contains only immutable identities, paths, digests, metadata and ownership.
 */
export function createImmutableRestorePlan(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new TypeError('A restore plan object is required.');
  }
  const operation = requireText(input.operation, 'an explicit operation');
  if (!['restore_as_new', 'overwrite_same_tenant'].includes(operation)) {
    throw new TypeError('Restore plan operation is not supported.');
  }
  requireText(input.operationId, 'an operation ID');
  requireText(input.source?.archiveSha256, 'the source archive digest');
  requireText(input.source?.erpGuid, 'the source ERP identity');
  requireText(input.target?.slug, 'the target slug');
  requireText(input.target?.erpGuid, 'the target ERP identity');
  if (!input.metadata?.target || typeof input.metadata.target !== 'object') {
    throw new TypeError('Restore plan requires the intended Catalog metadata state.');
  }
  if (input.operation === 'overwrite_same_tenant') {
    requireText(input.metadata?.recoveryPath, 'the metadata recovery destination');
    if (!input.metadata.before || typeof input.metadata.before !== 'object') {
      throw new TypeError('Overwrite restore requires a snapshot of the pre-restore Catalog metadata.');
    }
  }

  if (!Array.isArray(input.databases) || !Array.isArray(input.claimInventory)
    || !Array.isArray(input.rollbackTargets) || !Array.isArray(input.trustTargets)
    || !Array.isArray(input.optionalTrustTargets) || !Array.isArray(input.recoveryDestinations)) {
    throw new TypeError('Restore plan resource inventories must be explicit arrays.');
  }
  const books = input.databases.filter((item) => item?.moduleType === 'books');
  const erp = input.databases.filter((item) => item?.moduleType === 'erp');
  if (books.length !== 1 || erp.length !== 1) {
    throw new TypeError('Restore plan must contain exactly one Books and one ERP database target.');
  }

  const databaseIds = [];
  const databasePaths = [];
  const moduleTypes = [];
  for (const database of input.databases) {
    requireText(database.id, 'a database resource ID');
    requireText(database.targetPath, 'a database target path');
    requireText(database.targetRole, 'a database target role');
    if (!Array.isArray(database.sidecars) || database.sidecars.length !== DATABASE_SIDECAR_SUFFIXES.length) {
      throw new TypeError('Every database target must inventory WAL, SHM and journal sidecars.');
    }
    databaseIds.push(database.id);
    databasePaths.push(database.targetPath);
    if (database.moduleType !== 'books' && database.moduleType !== 'erp') {
      requireText(database.moduleType, 'a satellite module type');
      moduleTypes.push(database.moduleType);
    }
    const sidecarSuffixes = database.sidecars.map((sidecar) => sidecar.suffix);
    if (DATABASE_SIDECAR_SUFFIXES.some((suffix) => !sidecarSuffixes.includes(suffix))) {
      throw new TypeError('Every database target must inventory each supported SQLite sidecar.');
    }
    for (const sidecar of database.sidecars) {
      requireText(sidecar.targetPath, 'a sidecar target path');
      requireText(sidecar.targetRole, 'a sidecar target role');
      if (!sidecar.targetPath.endsWith(sidecar.suffix)) {
        throw new TypeError('A sidecar target path does not match its declared suffix.');
      }
      databasePaths.push(sidecar.targetPath);
    }
  }
  assertUnique(databaseIds, 'database resource IDs');
  assertUnique(databasePaths, 'database and sidecar target paths');
  assertUnique(moduleTypes, 'satellite module types');

  const claimsById = new Map();
  const claimsByPath = new Map();
  for (const claim of input.claimInventory) {
    requireText(claim.claimId, 'a path claim ID');
    requireText(claim.targetRole, 'a path claim role');
    requireText(claim.absolutePath, 'a resolved path claim target');
    if (claimsById.has(claim.claimId) || claimsByPath.has(claim.absolutePath)) {
      throw new TypeError('Restore plan contains duplicate path-generation claims.');
    }
    claimsById.set(claim.claimId, claim);
    claimsByPath.set(claim.absolutePath, claim);
  }
  const requiredClaim = (role, moduleType = null) => {
    const claim = [...claimsById.values()].find((item) =>
      item.targetRole === role && (item.moduleType || null) === moduleType
    );
    if (!claim) throw new TypeError('Restore plan is missing a generation claim for ' + role + '.');
    return claim;
  };
  const requiredDatabaseClaims = [
    requiredClaim('books-database', 'books'),
    requiredClaim('erp-database', null),
  ];
  for (const moduleType of Object.keys(input.source.moduleGuidsByType || {}).filter((type) => type !== 'books')) {
    requiredDatabaseClaims.push(requiredClaim('module-database', moduleType));
  }
  for (const claim of requiredDatabaseClaims) {
    for (const suffix of DATABASE_SIDECAR_SUFFIXES) {
      requiredClaim(claim.targetRole + suffix, claim.moduleType || null);
    }
  }
  requiredClaim('system-directory');
  requiredClaim('attachments-directory');
  requiredClaim('erp-directory');
  for (const database of input.databases) {
    const claim = claimsById.get(database.claimId);
    if (!claim || claim.absolutePath !== database.targetPath || claim.targetRole !== database.targetRole) {
      throw new TypeError('A restore database target does not match its immutable generation claim.');
    }
    for (const sidecar of database.sidecars) {
      const sidecarClaim = claimsById.get(sidecar.claimId);
      if (!sidecarClaim || sidecarClaim.absolutePath !== sidecar.targetPath
        || sidecarClaim.targetRole !== sidecar.targetRole) {
        throw new TypeError('A restore sidecar target does not match its immutable generation claim.');
      }
    }
  }

  if (!input.attachments || typeof input.attachments !== 'object'
    || !Array.isArray(input.attachments.files)) {
    throw new TypeError('Restore plan must inventory the attachment root and files.');
  }
  requireText(input.attachments.rootPath, 'the attachments root');
  const attachmentPaths = input.attachments.files.map((file) => {
    requireText(file.relativePath, 'an attachment relative path');
    requireText(file.targetPath, 'an attachment target path');
    if (file.relativePath.startsWith('/') || file.relativePath.split(/[\\/]/).some((part) => part === '..' || part === '')) {
      throw new TypeError('Restore plan contains an unsafe attachment relative path.');
    }
    return file.targetPath;
  });
  assertUnique(attachmentPaths, 'attachment target paths');
  if (attachmentPaths.some((targetPath) => databasePaths.includes(targetPath))) {
    throw new TypeError('An attachment target collides with a database or sidecar target.');
  }

  const recoveryPaths = input.recoveryDestinations.map((item) => requireText(item.recoveryPath, 'a recovery destination'));
  assertUnique(recoveryPaths, 'recovery destinations');
  if (input.operation === 'overwrite_same_tenant') {
    if (!input.recovery?.rootPath) throw new TypeError('Overwrite restore requires a planned recovery root.');
    const requiredRecoveryTargets = [
      ...input.claimInventory
        .filter((claim) => !['system-directory', 'attachments-directory', 'erp-directory'].includes(claim.targetRole))
        .map((claim) => claim.absolutePath),
      input.attachments.rootPath,
    ];
    const recoveryTargetPaths = new Set(input.recoveryDestinations.map((item) => item.targetPath));
    if (requiredRecoveryTargets.some((targetPath) => !recoveryTargetPaths.has(targetPath))
      || !input.recoveryDestinations.some((item) => item.kind === 'metadata'
        && item.recoveryPath === input.metadata.recoveryPath)) {
      throw new TypeError('Overwrite recovery inventory is incomplete for database, sidecar, attachment or metadata targets.');
    }
  } else {
    const rollbackTargets = new Set(input.rollbackTargets);
    if (!input.rollbackTargets.length
      || input.claimInventory.some((claim) => !rollbackTargets.has(claim.absolutePath))) {
      throw new TypeError('Restore-as-new requires a complete operation-owned rollback inventory.');
    }
  }

  const trustTargets = new Set(input.trustTargets);
  if (input.claimInventory.some((claim) => !trustTargets.has(claim.absolutePath))
    || input.optionalTrustTargets.some((targetPath) => !trustTargets.has(targetPath))) {
    throw new TypeError('Every generation claim and optional target must appear in the complete restore trust target list.');
  }

  const plan = cloneAndFreeze({
    version: 1,
    ...input,
    databases: input.databases,
    attachments: input.attachments,
    metadata: input.metadata,
    recovery: input.recovery || { rootPath: null },
  });
  immutableRestorePlans.add(plan);
  return plan;
}

export function isImmutableRestorePlan(value) {
  return Boolean(value && typeof value === 'object' && immutableRestorePlans.has(value));
}
