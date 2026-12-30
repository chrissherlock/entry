/**
 * Existing-Ledger Control-Account Role Inventory & Safe Migration Tooling (#599).
 *
 * Provides:
 * - Read-only inventory of accounts, control metadata, owner keys/GUIDs, and posted journal aggregates
 * - Deterministic exception classification (including #601 Novated code-1260 and residual-asset dispositions)
 * - Independent owner module-instance GUID proof (`proveOwnerModuleGuid`)
 * - Checksummed (`computeLedgerAccountingChecksum`), backed-up (`VACUUM INTO`), forward-only,
 *   repeatable dry-run/apply migration routing every approved write through #611 (`assignRole`).
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import { CANONICAL_MODULE_REGISTRY } from '../shared/module-registry.js';
import {
  createControlAccountRoleRegistry,
} from './control-account-role-registry.js';
import { createControlAccountRoleMutationService } from './control-account-role-mutations.js';
import { runInTransaction } from '../../../packages/shared-runtime/index.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const MIGRATION_EXCEPTION_CLASSES = Object.freeze({
  MISSING_ROLE_ASSIGNMENT: 'MISSING_ROLE_ASSIGNMENT',
  DUPLICATE_CANDIDATE: 'DUPLICATE_CANDIDATE',
  AMBIGUOUS_CANDIDATE: 'AMBIGUOUS_CANDIDATE',
  WRONG_ACCOUNT_TYPE: 'WRONG_ACCOUNT_TYPE',
  INACTIVE_CONTROL_ACCOUNT: 'INACTIVE_CONTROL_ACCOUNT',
  CONFLICTING_OWNER_MODULE: 'CONFLICTING_OWNER_MODULE',
  MISSING_OR_UNPROVEN_OWNER_GUID: 'MISSING_OR_UNPROVEN_OWNER_GUID',
  NOVATED_CODE_1260_DISPOSITION_REQUIRED: 'NOVATED_CODE_1260_DISPOSITION_REQUIRED',
  DEED_SCOPED_MANUAL_SELECTION_REQUIRED: 'DEED_SCOPED_MANUAL_SELECTION_REQUIRED',
});

/**
 * Computes a deterministic SHA-256 checksum over all account presentation/type/control fields
 * and all posted journal line debit/credit sums for a ledger so before/after migration proves
 * zero account recoding, zero type flips, zero balance movement, and zero journal rewrites.
 */
export function computeLedgerAccountingChecksum(db, ledgerId) {
  const resolvedLedgerId = Number(ledgerId);
  const accounts = db
    .prepare(`
      SELECT id, code, name, type, subtype, is_contra, normal_balance, is_active, is_control_account,
             owner_module_key, owner_module_guid, allow_manual_override
      FROM accounts
      WHERE ledger_id = ?
      ORDER BY id ASC
    `)
    .all(resolvedLedgerId);

  const journalSummary = db
    .prepare(`
      SELECT jl.account_id, COUNT(*) AS line_count,
             COALESCE(SUM(jl.debit_cents), 0) AS debit_cents,
             COALESCE(SUM(jl.credit_cents), 0) AS credit_cents
      FROM journal_lines jl
      JOIN accounts a ON a.id = jl.account_id
      WHERE a.ledger_id = ?
      GROUP BY jl.account_id
      ORDER BY jl.account_id ASC
    `)
    .all(resolvedLedgerId);

  return crypto
    .createHash('sha256')
    .update(JSON.stringify({ ledgerId: resolvedLedgerId, accounts, journalSummary }))
    .digest('hex');
}

/**
 * Proves an owner module-instance GUID strictly from authoritative active attached instances.
 * Never invents a GUID from module names or account codes.
 */
export function proveOwnerModuleGuid({ ownerModuleKey, attachedModules = [] }) {
  const cleanKey = String(ownerModuleKey || '').trim();
  if (!cleanKey || !CANONICAL_MODULE_REGISTRY[cleanKey]) {
    return Object.freeze({ proven: false, moduleGuid: null, reason: 'UNKNOWN_OWNER_MODULE' });
  }
  const activeMatches = (Array.isArray(attachedModules) ? attachedModules : []).filter(
    (m) =>
      m &&
      String(m.moduleKey || '').trim() === cleanKey &&
      String(m.status || 'ACTIVE').toUpperCase() === 'ACTIVE' &&
      typeof m.moduleGuid === 'string' &&
      UUID_REGEX.test(m.moduleGuid.trim())
  );
  if (activeMatches.length === 0) {
    return Object.freeze({ proven: false, moduleGuid: null, reason: 'NO_ATTACHED_INSTANCE' });
  }
  if (activeMatches.length > 1) {
    return Object.freeze({ proven: false, moduleGuid: null, reason: 'AMBIGUOUS_MULTIPLE_INSTANCES' });
  }
  return Object.freeze({
    proven: true,
    moduleGuid: activeMatches[0].moduleGuid.trim(),
    reason: 'PROVEN_SINGLE_ACTIVE_INSTANCE',
  });
}

function isLegacyNovatedCode1260Candidate(account) {
  const code = String(account.code || '').trim();
  const lowerName = String(account.name || '').toLowerCase();
  return code === '1260' || /novated.*packaging.*pool/.test(lowerName);
}

function isNovatedResidualCandidate(account) {
  const lowerName = String(account.name || '').toLowerCase();
  return /novated.*residual/.test(lowerName);
}

/**
 * Read-only inventory and deterministic exception classifier for existing ledgers.
 * Never mutates any table in `db`.
 */
export function inventoryLedgerControlAccounts(db, { ledgerId = null, attachedModules = [] } = {}) {
  const registry = createControlAccountRoleRegistry(db);
  const ledgers =
    ledgerId !== null && ledgerId !== undefined
      ? db.prepare('SELECT id, name FROM ledgers WHERE id = ? ORDER BY id ASC').all(Number(ledgerId))
      : db.prepare('SELECT id, name FROM ledgers ORDER BY id ASC').all();

  const ledgerReports = [];

  for (const ledger of ledgers) {
    const lid = Number(ledger.id);
    const checksum = computeLedgerAccountingChecksum(db, lid);
    const accounts = db
      .prepare(`
        SELECT a.id, a.ledger_id AS ledgerId, a.code, a.name, a.type, a.is_contra AS isContra,
               a.is_active AS isActive, a.is_control_account AS isControlAccount,
               a.owner_module_key AS ownerModuleKey, a.owner_module_guid AS ownerModuleGuid,
               COALESCE(j.line_count, 0) AS postedLineCount,
               COALESCE(j.debit_cents, 0) AS debitCents,
               COALESCE(j.credit_cents, 0) AS creditCents
        FROM accounts a
        LEFT JOIN (
          SELECT account_id, COUNT(*) AS line_count,
                 SUM(debit_cents) AS debit_cents, SUM(credit_cents) AS credit_cents
          FROM journal_lines
          GROUP BY account_id
        ) j ON j.account_id = a.id
        WHERE a.ledger_id = ?
        ORDER BY a.id ASC
      `)
      .all(lid)
      .map((row) => ({
        ...row,
        id: Number(row.id),
        ledgerId: Number(row.ledgerId),
        isContra: Boolean(row.isContra),
        isActive: Boolean(row.isActive),
        isControlAccount: Boolean(row.isControlAccount),
        postedLineCount: Number(row.postedLineCount),
        debitCents: Number(row.debitCents),
        creditCents: Number(row.creditCents),
        netBalanceCents: Number(row.debitCents) - Number(row.creditCents),
      }));

    const activeAssignments = registry.listLedgerRoleAssignments(lid, { activeOnly: true });
    const assignmentsByAccount = new Map();
    for (const a of activeAssignments) {
      if (!assignmentsByAccount.has(a.accountId)) assignmentsByAccount.set(a.accountId, []);
      assignmentsByAccount.get(a.accountId).push(a);
    }

    const allRoles = registry.listRoleDefinitions();
    const exceptions = [];
    const candidateRoleCounts = new Map();

    // First pass: detect duplicate single-cardinality template hints among unassigned control accounts
    for (const acc of accounts) {
      if (!acc.isControlAccount || assignmentsByAccount.has(acc.id)) continue;
      const matchingRoles = allRoles.filter(
        (r) =>
          r.canonicalOwner === acc.ownerModuleKey &&
          r.accountType === String(acc.type).toLowerCase() &&
          r.isContra === acc.isContra
      );
      if (matchingRoles.length === 1 && matchingRoles[0].cardinality === '1') {
        const rid = matchingRoles[0].roleId;
        candidateRoleCounts.set(rid, (candidateRoleCounts.get(rid) || 0) + 1);
      }
    }

    for (const acc of accounts) {
      const assigned = assignmentsByAccount.get(acc.id) || [];
      const accExceptions = [];

      // Explicit #601 Novated code-1260 disposition check (never auto-flipped or auto-assigned)
      if (isLegacyNovatedCode1260Candidate(acc)) {
        accExceptions.push({
          exceptionClass: MIGRATION_EXCEPTION_CLASSES.NOVATED_CODE_1260_DISPOSITION_REQUIRED,
          disposition: 'UNRESOLVED_OPERATOR_REVIEW',
          detail:
            'Legacy code 1260 / NOVATED_PACKAGING_POOL candidate detected; reconcile against #601 without flipping account type or moving balances.',
        });
        if (String(acc.type).toLowerCase() === 'asset') {
          accExceptions.push({
            exceptionClass: MIGRATION_EXCEPTION_CLASSES.WRONG_ACCOUNT_TYPE,
            disposition: 'UNRESOLVED_OPERATOR_REVIEW',
            detail:
              'Seeded as asset; Payroll pre-tax packaging clearing requires liability while opening pool asset is distinct per #601.',
          });
        }
      }

      if (isNovatedResidualCandidate(acc) && assigned.length === 0) {
        accExceptions.push({
          exceptionClass: MIGRATION_EXCEPTION_CLASSES.DEED_SCOPED_MANUAL_SELECTION_REQUIRED,
          disposition: 'UNRESOLVED_OPERATOR_REVIEW',
          detail: 'Deed-scoped Novated residual asset requires explicit deed scopeKey selection per #601.',
        });
      }

      if (acc.isControlAccount) {
        if (!acc.isActive) {
          accExceptions.push({
            exceptionClass: MIGRATION_EXCEPTION_CLASSES.INACTIVE_CONTROL_ACCOUNT,
            disposition: 'UNRESOLVED_OPERATOR_REVIEW',
            detail: 'Control account is inactive and cannot be assigned an active canonical role.',
          });
        }

        if (!acc.ownerModuleKey || !CANONICAL_MODULE_REGISTRY[acc.ownerModuleKey]) {
          accExceptions.push({
            exceptionClass: MIGRATION_EXCEPTION_CLASSES.CONFLICTING_OWNER_MODULE,
            disposition: 'UNRESOLVED_OPERATOR_REVIEW',
            detail: `Owner module key "${acc.ownerModuleKey || 'EMPTY'}" is missing or not in CANONICAL_MODULE_REGISTRY.`,
          });
        }

        if (assigned.length === 0) {
          accExceptions.push({
            exceptionClass: MIGRATION_EXCEPTION_CLASSES.MISSING_ROLE_ASSIGNMENT,
            disposition: 'UNRESOLVED_OPERATOR_REVIEW',
            detail: 'Control account has no active canonical role assignment.',
          });

          const matchingRoles = allRoles.filter(
            (r) =>
              r.canonicalOwner === acc.ownerModuleKey &&
              r.accountType === String(acc.type).toLowerCase() &&
              r.isContra === acc.isContra
          );
          if (matchingRoles.length === 0 && acc.ownerModuleKey && CANONICAL_MODULE_REGISTRY[acc.ownerModuleKey]) {
            accExceptions.push({
              exceptionClass: MIGRATION_EXCEPTION_CLASSES.WRONG_ACCOUNT_TYPE,
              disposition: 'UNRESOLVED_OPERATOR_REVIEW',
              detail: `No canonical role for owner "${acc.ownerModuleKey}" matches type="${acc.type}" isContra=${acc.isContra}.`,
            });
          } else if (matchingRoles.length > 1) {
            accExceptions.push({
              exceptionClass: MIGRATION_EXCEPTION_CLASSES.AMBIGUOUS_CANDIDATE,
              disposition: 'UNRESOLVED_OPERATOR_REVIEW',
              detail: `Multiple canonical roles (${matchingRoles.map((r) => r.roleId).join(', ')}) match owner/type; explicit Admin-Duty approval required.`,
            });
          } else if (matchingRoles.length === 1) {
            const role = matchingRoles[0];
            if (role.cardinality === '1' && (candidateRoleCounts.get(role.roleId) || 0) > 1) {
              accExceptions.push({
                exceptionClass: MIGRATION_EXCEPTION_CLASSES.DUPLICATE_CANDIDATE,
                disposition: 'UNRESOLVED_OPERATOR_REVIEW',
                detail: `Multiple unassigned control accounts compete for single-cardinality role "${role.roleId}".`,
              });
            }
            if (role.moduleInstanceGuidRequired) {
              const hasValidGuid = typeof acc.ownerModuleGuid === 'string' && UUID_REGEX.test(acc.ownerModuleGuid);
              const proof = proveOwnerModuleGuid({ ownerModuleKey: acc.ownerModuleKey, attachedModules });
              if (!hasValidGuid && !proof.proven) {
                accExceptions.push({
                  exceptionClass: MIGRATION_EXCEPTION_CLASSES.MISSING_OR_UNPROVEN_OWNER_GUID,
                  disposition: 'UNRESOLVED_OPERATOR_REVIEW',
                  detail: `Role "${role.roleId}" requires ownerModuleGuid; proof status: ${proof.reason}.`,
                });
              }
            }
          }
        }
      }

      if (accExceptions.length > 0) {
        exceptions.push({
          ledgerId: lid,
          accountId: acc.id,
          code: acc.code,
          name: acc.name,
          type: acc.type,
          netBalanceCents: acc.netBalanceCents,
          postedLineCount: acc.postedLineCount,
          exceptions: accExceptions,
        });
      }
    }

    ledgerReports.push({
      ledgerId: lid,
      ledgerName: ledger.name,
      checksum,
      accountCount: accounts.length,
      controlAccountCount: accounts.filter((a) => a.isControlAccount).length,
      activeAssignmentCount: activeAssignments.length,
      unresolvedExceptionCount: exceptions.length,
      accounts,
      activeAssignments,
      exceptions,
    });
  }

  return {
    generatedAt: new Date().toISOString(),
    ledgerCount: ledgerReports.length,
    ledgers: ledgerReports,
  };
}

/**
 * Safe forward-only, repeatable, backed-up, checksummed migration runner.
 * Routes every approved mapping through #611 (`assignRole`), preserving Admin Duty,
 * SoD non-zero-balance attestation, immutable history, and atomic governance audit intents.
 */
export function applyControlAccountRoleMigration(
  db,
  {
    ledgerId,
    approvedMappings = [],
    attachedModules = [],
    actor,
    activeDuty,
    reason,
    erpStore = null,
    accountingScope = null,
    dryRun = true,
    backupPath = null,
  } = {}
) {
  const resolvedLedgerId = Number(ledgerId);
  const beforeChecksum = computeLedgerAccountingChecksum(db, resolvedLedgerId);
  const registry = createControlAccountRoleRegistry(db);
  const mutations = createControlAccountRoleMutationService(db);

  let backupCreatedPath = null;
  if (!dryRun && backupPath) {
    if (fs.existsSync(backupPath)) fs.unlinkSync(backupPath);
    const escapedPath = String(backupPath).replace(/'/g, "''");
    db.exec(`VACUUM INTO '${escapedPath}'`);
    backupCreatedPath = backupPath;
  }

  const results = {
    ledgerId: resolvedLedgerId,
    dryRun: Boolean(dryRun),
    backupPath: backupCreatedPath,
    beforeChecksum,
    afterChecksum: beforeChecksum,
    checksumPreserved: true,
    applied: [],
    alreadyAssigned: [],
    skippedUnprovenGuid: [],
    rejected: [],
  };

  const executeMappings = () => {
    for (const mapping of approvedMappings) {
      const roleId = String(mapping.roleId || '').trim();
      const accountId = Number(mapping.accountId);
      const scopeKey = String(mapping.scopeKey || '').trim();
      const effectiveFrom = String(mapping.effectiveFrom || '2026-01-01').trim();
      const evidence = String(mapping.evidence || '').trim();

      if (!evidence) {
        results.rejected.push({ roleId, accountId, code: 'MIGRATION_EVIDENCE_REQUIRED', error: 'Explicit source evidence is required for every approved mapping.' });
        continue;
      }

      // Repeatability check: skip if identical ACTIVE assignment already exists
      const existing = registry
        .listLedgerRoleAssignments(resolvedLedgerId, { roleId, activeOnly: true })
        .find((a) => a.scopeKey === scopeKey && a.accountId === accountId);
      if (existing) {
        results.alreadyAssigned.push({ roleId, accountId, scopeKey, assignmentRef: existing.assignmentRef });
        continue;
      }

      const roleDef = registry.getRoleDefinition(roleId);
      if (!roleDef) {
        results.rejected.push({ roleId, accountId, code: 'UNKNOWN_CANONICAL_ROLE', error: `Unknown role "${roleId}".` });
        continue;
      }

      // Owner GUID proof check when role requires moduleInstanceGuidRequired
      let resolvedGuid = mapping.ownerModuleGuid ?? null;
      if (roleDef.moduleInstanceGuidRequired && !resolvedGuid) {
        const proof = proveOwnerModuleGuid({ ownerModuleKey: roleDef.canonicalOwner, attachedModules });
        if (!proof.proven) {
          results.skippedUnprovenGuid.push({ roleId, accountId, ownerModuleKey: roleDef.canonicalOwner, reason: proof.reason });
          continue;
        }
        resolvedGuid = proof.moduleGuid;
      }

      if (dryRun) {
        try {
          registry.validateRoleAssignmentCandidate({
            ledgerId: resolvedLedgerId,
            roleId,
            accountId,
            ownerModuleKey: mapping.ownerModuleKey || roleDef.canonicalOwner,
            ownerModuleGuid: resolvedGuid,
            scopeKey,
            effectiveFrom,
          });
          results.applied.push({ roleId, accountId, scopeKey, ownerModuleGuid: resolvedGuid, dryRun: true });
        } catch (err) {
          results.rejected.push({ roleId, accountId, code: err?.code || 'VALIDATION_FAILED', error: String(err?.message || err) });
        }
      } else {
        const out = mutations.assignRole({
          ledgerId: resolvedLedgerId,
          roleId,
          accountId,
          ownerModuleKey: mapping.ownerModuleKey || roleDef.canonicalOwner,
          ownerModuleGuid: resolvedGuid,
          scopeKey,
          effectiveFrom,
          actor,
          activeDuty,
          reason: `${reason || 'Approved control-account role migration'} [evidence: ${evidence}]`,
          accountingScope,
          erpStore,
          confirmNonZeroBalance: Boolean(mapping.confirmNonZeroBalance),
          reconciliationAttestation: mapping.reconciliationAttestation || null,
        });
        results.applied.push({
          roleId,
          accountId,
          scopeKey,
          ownerModuleGuid: resolvedGuid,
          assignmentRef: out.assignment.assignmentRef,
          sourceEventId: out.auditIntent.sourceEventId,
          dryRun: false,
        });
      }
    }
  };

  if (dryRun) {
    executeMappings();
  } else {
    runInTransaction(db, executeMappings);
  }

  const afterChecksum = computeLedgerAccountingChecksum(db, resolvedLedgerId);
  results.afterChecksum = afterChecksum;
  results.checksumPreserved = afterChecksum === beforeChecksum;
  if (!results.checksumPreserved) {
    throw new Error('Ledger accounting checksum changed during role migration.');
  }

  return results;
}
