/**
 * Entry.Projects Core Service (`apps/projects/service.js`).
 *
 * Implements:
 * - Three Accounting Tracks (`INTERNAL_CAPEX`, `INTERNAL_OPEX`, `CLIENT_BILLABLE_WIP`)
 * - Hybrid-Project WBS Control Account Capitalization Gate (AASB 116 / AASB 138)
 * - Automatic abnormal-rework override (`is_abnormal_rework` -> `EXPENSE_IMMEDIATE`)
 * - Exact integer-cent EVM (`PV`, `EV`, `AC`, `CPI`, `SPI`, `EAC`) & PoC WIP
 *   (Underbillings Contract Asset vs. Overbillings Contract Liability + immediate loss accrual)
 * - Transactional outbox dispatch to Entry.Books (`POST /api/v1/ledger-events`)
 */

import crypto from 'node:crypto';
import { dispatchSharedOutbox, attachOutboxProvenance } from '../../packages/shared-outbox/index.js';
import { withTransaction, utcNowIso } from '../../packages/shared-runtime/index.js';
import {
  CROSS_MODULE_ENVELOPE_HEADER,
  assertTrustedServiceUrl,
  signCrossModuleEnvelope,
  signModuleDispatchHeader,
} from '../../packages/shared-config/index.js';
import {
  PROJECT_STOCK_MATERIAL_CONTRACT_VERSION,
  validateProjectMaterialRequestPayload,
  validateStockProjectMaterialCostPayload,
} from '../../src/models/shared/cross-module-contracts.js';

export class ProjectsError extends Error {
  constructor(message, status = 400, code = 'PROJECTS_ERROR', details = null) {
    super(message);
    this.name = 'ProjectsError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function roundHalfUpBigInt(num, den) {
  const neg = num < 0n;
  const abs = neg ? -num : num;
  const q = abs / den;
  const r = abs % den;
  const out = r * 2n >= den ? q + 1n : q;
  return neg ? -out : out;
}

/**
 * Create the Entry.Projects domain service bound to a project SQLite database.
 *
 * @param {import('node:sqlite').DatabaseSync} db - Projects module SQLite database handle.
 * @returns {Record<string, Function>} Projects service API (CRUD, cost posting, EVM, reconciliation, and outbox dispatch).
 * @throws {ProjectsError} When validation, WBS capitalization, or reconciliation invariants fail.
 */
export function createProjectsService(db) {
  function listProjects() {
    return db.prepare('SELECT * FROM projects ORDER BY id DESC').all();
  }

  function listOutboxEvents({ ledgerId, status = '', limit = 50 }) {
    const cleanStatus = String(status || '').trim();
    const cleanLimit = Math.min(100, Math.max(1, Number(limit) || 50));
    return db.prepare(`
      SELECT * FROM project_events_outbox
      WHERE ledger_id = ? AND (? = '' OR status = ?)
      ORDER BY id DESC LIMIT ?
    `).all(ledgerId, cleanStatus, cleanStatus, cleanLimit);
  }

  function getControlBalanceReconciliation({ asOfDate, ledgerId = null, entityId = null, bookId = null, moduleGuid = null } = {}) {
    const cleanDate = String(asOfDate || new Date().toISOString().slice(0, 10)).slice(0, 10);
    const cleanLedgerId = Number(ledgerId);
    const cleanBookId = String(bookId || entityId || '').trim();
    if (!Number.isSafeInteger(cleanLedgerId) || cleanLedgerId <= 0) {
      throw new ProjectsError('An explicit authorized ledgerId is required for Projects reconciliation.', 400, 'PROJECTS_SCOPE_REQUIRED');
    }
    if (!cleanBookId) {
      throw new ProjectsError('An explicit bookId or entityId scope is required for Projects reconciliation.', 400, 'PROJECTS_SCOPE_REQUIRED');
    }
    const clauses = ['o.effective_date <= ?', 'o.ledger_id = ?', 'p.book_id = ?'];
    const params = [cleanDate, cleanLedgerId, cleanBookId];
    const rows = db.prepare(`
      SELECT o.id, o.event_type AS eventType, o.status, o.payload_json AS payloadJson,
             o.project_id AS projectId, o.effective_date AS effectiveDate
      FROM project_events_outbox o
      JOIN projects p ON p.id = o.project_id
      WHERE ${clauses.join(' AND ')}
      ORDER BY o.id ASC
    `).all(...params);

    const balances = {
      PROJECT_WIP: { cents: 0, pendingCents: 0, pendingCount: 0, projects: new Set() },
      PROJECT_CONTRACT_LIABILITY: { cents: 0, pendingCents: 0, pendingCount: 0, projects: new Set() },
    };
    const add = (role, cents, status, projectId) => {
      if (!Number.isSafeInteger(cents) || cents === 0) return;
      const bucket = balances[role];
      if (!bucket) return;
      bucket.cents += cents;
      bucket.projects.add(Number(projectId));
      if (status !== 'posted') {
        bucket.pendingCents += cents;
        bucket.pendingCount += 1;
      }
    };
    for (const row of rows) {
      if (row.status === 'dead_letter') continue;
      if (!['posted', 'pending', 'failed'].includes(row.status)) continue;
      let payload = {};
      try { payload = JSON.parse(row.payloadJson || '{}'); } catch { payload = {}; }
      const amount = Math.round(Number(payload.amountCents || 0));
      if (row.eventType === 'PROJECT_COST_ALLOCATED') {
        if (['CAPITALIZE_TO_CIP', 'ACCUMULATE_CLIENT_WIP'].includes(payload.effectiveTreatment)) {
          const refText = `${payload.allocationIdentity || ''} ${payload.sourceRecordRef || ''}`;
          const isSupplierCostReversal = Boolean(payload.originalEventId) && (
            (payload.sourceModuleKey === 'entry.books.ap' && /(^|:)ap_rev_/.test(refText)) ||
            (payload.sourceModuleKey === 'entry.stock' && /stock_return_/.test(refText))
          );
          add('PROJECT_WIP', isSupplierCostReversal ? -amount : amount, row.status, row.projectId);
        }
      } else if (row.eventType === 'PROJECT_BILLABLE_WIP_ACCUMULATED') {
        add('PROJECT_WIP', amount, row.status, row.projectId);
      } else if (row.eventType === 'PROJECT_BILLABLE_WIP_RELEASED') {
        add('PROJECT_WIP', -amount, row.status, row.projectId);
      } else if (row.eventType === 'PROJECT_POC_REVALUED') {
        const net = Number(payload.contractAssetCents || 0) - Number(payload.contractLiabilityCents || 0);
        if (net > 0) add('PROJECT_WIP', net, row.status, row.projectId);
        else if (net < 0) add('PROJECT_CONTRACT_LIABILITY', -net, row.status, row.projectId);
      }
    }
    return {
      asOfDate: cleanDate,
      ledgerId: cleanLedgerId,
      entityId: cleanBookId,
      bookId: cleanBookId,
      moduleKey: 'entry.projects',
      moduleGuid,
      balances: ['PROJECT_WIP', 'PROJECT_CONTRACT_LIABILITY'].map((role) => {
        const b = balances[role];
        return {
          controlAccountRole: role,
          subledgerBalanceCents: b.cents,
          subledgerBalance: Number((b.cents / 100).toFixed(2)),
          activeContractCount: b.projects.size,
          pendingOutboxCount: b.pendingCount,
          pendingOutboxNetCents: b.pendingCents,
          pendingOutboxNetAmount: Number((b.pendingCents / 100).toFixed(2)),
        };
      }),
    };
  }

  function getProject(id) {
    return (
      db
        .prepare(`
          SELECT id, book_id AS bookId, project_code AS projectCode, name,
                 profile_type AS profileType, accounting_track AS accountingTrack,
                 revenue_method AS revenueMethod, contract_value_cents AS contractValueCents,
                 budget_total_cents AS budgetTotalCents, status, linked_asset_id AS linkedAssetId,
                 ledger_id AS ledgerId
          FROM projects WHERE id = ?
        `)
        .get(Number(id)) || null
    );
  }

  const PROJECT_STATUS_TRANSITIONS = Object.freeze({
    INITIATED: ['PLANNING', 'ACTIVE', 'CANCELLED'],
    PLANNING: ['BASELINED', 'ACTIVE', 'CANCELLED'],
    BASELINED: ['ACTIVE', 'ON_HOLD', 'CANCELLED'],
    ACTIVE: ['ON_HOLD', 'SUBSTANTIALLY_COMPLETE', 'CANCELLED'],
    ON_HOLD: ['ACTIVE', 'CANCELLED'],
    SUBSTANTIALLY_COMPLETE: ['ACTIVE', 'CLOSED', 'CAPITALIZED'],
    CAPITALIZED: ['SUBSTANTIALLY_COMPLETE', 'CLOSED'],
    CLOSED: [],
    CANCELLED: [],
  });

  function assertProjectMutable(project) {
    const status = String(project?.status || '').toUpperCase();
    if (['CLOSED', 'CANCELLED'].includes(status)) {
      throw new ProjectsError(`Project #${project.id} is ${status} and cannot accept new operational facts.`, 409, 'PROJECT_STATUS_NOT_MUTABLE');
    }
  }

  function getProjectStatusHistory(projectId) {
    return db.prepare(`
      SELECT id, project_id AS projectId, from_status AS fromStatus, to_status AS toStatus,
             reason, changed_by AS changedBy, created_at AS createdAt
      FROM project_status_history WHERE project_id = ? ORDER BY id ASC
    `).all(Number(projectId));
  }

  function amendProject({ projectId, name = null, contractValueCents = null, budgetTotalCents = null, actor = null } = {}) {
    const project = getProject(projectId);
    if (!project) throw new ProjectsError(`Project #${projectId} not found.`, 404, 'PROJECT_NOT_FOUND');
    assertProjectMutable(project);
    const updates = [];
    const params = [];
    if (name !== null && name !== undefined) {
      const cleanName = String(name).trim();
      if (!cleanName) throw new ProjectsError('Project name cannot be blank.', 400, 'PROJECT_NAME_REQUIRED');
      updates.push('name = ?');
      params.push(cleanName);
    }
    if (contractValueCents !== null && contractValueCents !== undefined) {
      const cents = Math.round(Number(contractValueCents));
      if (!Number.isSafeInteger(cents) || cents < 0) throw new ProjectsError('contractValueCents must be a non-negative integer.', 400, 'INVALID_PROJECT_AMOUNT');
      updates.push('contract_value_cents = ?');
      params.push(cents);
    }
    if (budgetTotalCents !== null && budgetTotalCents !== undefined) {
      const cents = Math.round(Number(budgetTotalCents));
      if (!Number.isSafeInteger(cents) || cents < 0) throw new ProjectsError('budgetTotalCents must be a non-negative integer.', 400, 'INVALID_PROJECT_AMOUNT');
      updates.push('budget_total_cents = ?');
      params.push(cents);
    }
    if (updates.length === 0) throw new ProjectsError('At least one amendment field is required.', 400, 'PROJECT_AMENDMENT_EMPTY');
    params.push(project.id);
    db.prepare(`UPDATE projects SET ${updates.join(', ')} WHERE id = ?`).run(...params);
    return getProject(project.id);
  }

  function amendWbsElement({
    wbsElementId,
    name = null,
    baselineBudgetCents = null,
    percentCompleteBps = null,
    actor = null,
  } = {}) {
    const wbs = getWbsElement(wbsElementId);
    if (!wbs) throw new ProjectsError(`WBS element #${wbsElementId} not found.`, 404, 'WBS_NOT_FOUND');
    const project = getProject(wbs.projectId);
    assertProjectMutable(project);
    if (wbs.capitalizationGateStatus === 'COMMISSIONED') {
      throw new ProjectsError('A commissioned WBS element cannot be amended.', 409, 'WBS_COMMISSIONED_NOT_MUTABLE');
    }
    const updates = [];
    const params = [];
    if (name !== null && name !== undefined) {
      const cleanName = String(name).trim();
      if (!cleanName) throw new ProjectsError('WBS name cannot be blank.', 400, 'WBS_NAME_REQUIRED');
      updates.push('name = ?');
      params.push(cleanName);
    }
    if (baselineBudgetCents !== null && baselineBudgetCents !== undefined) {
      const cents = Math.round(Number(baselineBudgetCents));
      if (!Number.isSafeInteger(cents) || cents < 0) throw new ProjectsError('baselineBudgetCents must be a non-negative integer.', 400, 'INVALID_WBS_BUDGET');
      updates.push('baseline_budget_cents = ?');
      params.push(cents);
    }
    if (percentCompleteBps !== null && percentCompleteBps !== undefined) {
      const bps = Math.round(Number(percentCompleteBps));
      if (!Number.isSafeInteger(bps) || bps < 0 || bps > 10000) throw new ProjectsError('percentCompleteBps must be between 0 and 10000.', 400, 'INVALID_PERCENT_COMPLETE');
      updates.push('percent_complete_bps = ?');
      params.push(bps);
    }
    if (updates.length === 0) throw new ProjectsError('At least one WBS amendment field is required.', 400, 'WBS_AMENDMENT_EMPTY');
    params.push(wbs.id);
    db.prepare(`UPDATE wbs_elements SET ${updates.join(', ')} WHERE id = ?`).run(...params);
    return getWbsElement(wbs.id);
  }

  function transitionProjectStatus({
    projectId,
    toStatus,
    reason = '',
    changedBy = null,
  } = {}) {
    const project = getProject(projectId);
    if (!project) throw new ProjectsError(`Project #${projectId} not found.`, 404, 'PROJECT_NOT_FOUND');
    const current = String(project.status || '').toUpperCase();
    const target = String(toStatus || '').toUpperCase();
    if (!Object.hasOwn(PROJECT_STATUS_TRANSITIONS, target)) {
      throw new ProjectsError(`Unknown project status "${toStatus}".`, 400, 'PROJECT_STATUS_UNKNOWN');
    }
    if (current === target) {
      return { project, historyId: null, idempotentReplay: true };
    }
    if (target === 'CAPITALIZED') {
      throw new ProjectsError('CAPITALIZED status is set only through approved CIP commissioning.', 409, 'PROJECT_STATUS_MANUAL_TRANSITION_FORBIDDEN');
    }
    const allowed = PROJECT_STATUS_TRANSITIONS[current] || [];
    if (!allowed.includes(target)) {
      throw new ProjectsError(`Project status transition ${current} → ${target} is not allowed.`, 409, 'PROJECT_STATUS_TRANSITION_INVALID');
    }
    const cleanReason = String(reason || '').trim();
    if (['CLOSED', 'CANCELLED'].includes(target) && !cleanReason) {
      throw new ProjectsError('A reason is required to close or cancel a project.', 400, 'PROJECT_STATUS_REASON_REQUIRED');
    }
    const actorName = String(changedBy || 'system').trim();
    return withTransaction(db, () => {
      db.prepare('UPDATE projects SET status = ? WHERE id = ?').run(target, project.id);
      const info = db.prepare(`
        INSERT INTO project_status_history (project_id, from_status, to_status, reason, changed_by)
        VALUES (?, ?, ?, ?, ?)
      `).run(project.id, current, target, cleanReason, actorName);
      return { project: getProject(project.id), historyId: Number(info.lastInsertRowid), idempotentReplay: false };
    });
  }

  function createProject({
    bookId = 'default',
    projectCode,
    name,
    profileType = 'BUSINESS',
    accountingTrack = 'INTERNAL_OPEX',
    revenueMethod = 'NONE',
    contractValueCents = 0,
    budgetTotalCents = 0,
    ledgerId = 1,
  } = {}) {
    if (!String(name || '').trim()) throw new ProjectsError('Project name is required.', 400, 'PROJECT_NAME_REQUIRED');
    const code = String(projectCode || `PRJ-${crypto.randomBytes(3).toString('hex').toUpperCase()}`).trim();
    const cleanLedgerId = Number(ledgerId);
    if (!Number.isSafeInteger(cleanLedgerId) || cleanLedgerId <= 0) {
      throw new ProjectsError('A valid ledgerId is required for a project.', 400, 'INVALID_LEDGER_ID');
    }
    const info = db
      .prepare(`
        INSERT INTO projects (
          book_id, project_code, name, profile_type, accounting_track,
          revenue_method, contract_value_cents, budget_total_cents, ledger_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        String(bookId),
        code,
        String(name).trim(),
        String(profileType).toUpperCase(),
        String(accountingTrack).toUpperCase(),
        String(revenueMethod).toUpperCase(),
        Math.max(0, Math.round(Number(contractValueCents || 0))),
        Math.max(0, Math.round(Number(budgetTotalCents || 0))),
        cleanLedgerId
      );
    return getProject(Number(info.lastInsertRowid));
  }

  function createWbsElement({
    projectId,
    parentId = null,
    wbsCode,
    name,
    elementKind = 'CONTROL_ACCOUNT',
    costTreatment = 'EXPENSE_IMMEDIATE',
    capitalizationGateStatus = 'NOT_APPLICABLE',
    baselineBudgetCents = 0,
    percentCompleteBps = 0,
  } = {}) {
    const project = getProject(projectId);
    if (!project) throw new ProjectsError(`Project #${projectId} not found.`, 404, 'PROJECT_NOT_FOUND');
    assertProjectMutable(project);
    const cleanTreatment = String(costTreatment).toUpperCase();
    const cleanGate = String(capitalizationGateStatus).toUpperCase();
    if (cleanTreatment === 'CAPITALIZE_TO_CIP' && cleanGate === 'RESEARCH_EXPENSE') {
      throw new ProjectsError(
        'AASB 138 violation: cannot capitalize WBS element while capitalizationGateStatus is RESEARCH_EXPENSE. Approve capitalization gate first.',
        422,
        'CAPITALIZATION_GATE_REQUIRED'
      );
    }
    const info = db
      .prepare(`
        INSERT INTO wbs_elements (
          project_id, parent_id, wbs_code, name, element_kind,
          cost_treatment, capitalization_gate_status, baseline_budget_cents, percent_complete_bps
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        project.id,
        parentId ? Number(parentId) : null,
        String(wbsCode || '1.0').trim(),
        String(name || '').trim(),
        String(elementKind).toUpperCase(),
        cleanTreatment,
        cleanGate,
        Math.max(0, Math.round(Number(baselineBudgetCents || 0))),
        Math.min(10000, Math.max(0, Math.round(Number(percentCompleteBps || 0))))
      );
    return getWbsElement(Number(info.lastInsertRowid));
  }

  function getWbsElement(id) {
    return (
      db
        .prepare(`
          SELECT id, project_id AS projectId, parent_id AS parentId, wbs_code AS wbsCode,
                 name, element_kind AS elementKind, cost_treatment AS costTreatment,
                 capitalization_gate_status AS capitalizationGateStatus,
                 gate_attestation_by AS gateAttestationBy,
                 baseline_budget_cents AS baselineBudgetCents,
                 percent_complete_bps AS percentCompleteBps
          FROM wbs_elements WHERE id = ?
        `)
        .get(Number(id)) || null
    );
  }

  function approveCapitalizationGate({ wbsElementId, attestedBy, notes = '' } = {}) {
    const wbs = getWbsElement(wbsElementId);
    if (!wbs) throw new ProjectsError(`WBS element #${wbsElementId} not found.`, 404, 'WBS_NOT_FOUND');
    if (!String(attestedBy || '').trim()) {
      throw new ProjectsError('attestedBy is required to approve AASB 138 capitalization gate.', 400, 'ATTESTATION_REQUIRED');
    }
    db.prepare(`
      UPDATE wbs_elements
      SET cost_treatment = 'CAPITALIZE_TO_CIP',
          capitalization_gate_status = 'GATE_APPROVED_CAPEX',
          gate_attestation_by = ?,
          gate_attestation_notes = ?
      WHERE id = ?
    `).run(String(attestedBy).trim(), String(notes || ''), wbs.id);
    return getWbsElement(wbs.id);
  }

  /**
   * Record job cost entry (`M/L/S/E/O`). Enforces the Hybrid-Project Rule:
   * abnormal rework ALWAYS overrides CAPITALIZE_TO_CIP -> EXPENSE_IMMEDIATE!
   */
  function stableHash(value) {
    return crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
  }

  function cleanCurrency(value) {
    const currency = String(value || 'AUD').trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) throw new ProjectsError('currency must be a 3-letter ISO code.', 400, 'INVALID_CURRENCY');
    return currency;
  }

  function cleanDateOnly(value, code = 'INVALID_DATE') {
    const date = String(value || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new ProjectsError('A valid YYYY-MM-DD date is required.', 400, code);
    return date;
  }

  function requireSourceFields({ sourceModuleKey, sourceRecordRef, sourceBooksEventId, operationIdentity, operationRevision }) {
    if (!String(sourceModuleKey || '').trim() || !String(sourceRecordRef || '').trim() || !String(sourceBooksEventId || '').trim()) {
      throw new ProjectsError('sourceModuleKey, sourceRecordRef and sourceBooksEventId are required for the approved production contract.', 400, 'PROJECT_SOURCE_CONTRACT_REQUIRED');
    }
    if (!String(operationIdentity || '').trim() || !Number.isSafeInteger(Number(operationRevision)) || Number(operationRevision) <= 0) {
      throw new ProjectsError('operationIdentity and positive operationRevision are required.', 400, 'PROJECT_OPERATION_IDENTITY_REQUIRED');
    }
  }

  function insertOutboxFact({
    idempotencyKey,
    eventType,
    eventVersion,
    project,
    wbsCode,
    ledgerId,
    effectiveDate,
    description,
    payload,
    actor,
    sourceActionRef,
    sourceRecordRef,
  }) {
    const info = db.prepare(`
      INSERT INTO project_events_outbox (
        idempotency_key, event_type, event_version, project_id, entity_id, ledger_id,
        effective_date, external_ref, description, payload_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      idempotencyKey,
      eventType,
      Number(eventVersion || 1),
      project.id,
      project.bookId,
      Number(ledgerId),
      effectiveDate,
      `${project.projectCode}/${wbsCode || 'PROJECT'}`,
      description,
      JSON.stringify(payload)
    );
    const outboxEvent = { outboxEventId: Number(info.lastInsertRowid), idempotencyKey };
    attachOutboxProvenance(db, 'project_events_outbox', outboxEvent.outboxEventId, actor, {
      sourceActionRef,
      sourceRecordRef,
      sourceEventRef: `project_events_outbox:${outboxEvent.outboxEventId}`,
      fallbackSystemActorId: 'system:projects.internal',
    });
    return outboxEvent;
  }

  function assertCorrectionTarget(correctionOfEventId, correctionSequence) {
    if (!correctionOfEventId) return;
    if (Number(correctionSequence) < 1) {
      throw new ProjectsError('correctionSequence must be positive for a correction/reversal fact.', 422, 'CORRECTION_SEQUENCE_REQUIRED');
    }
    const original = db.prepare(
      'SELECT id FROM project_events_outbox WHERE CAST(id AS TEXT) = ? OR idempotency_key = ?'
    ).get(String(correctionOfEventId), String(correctionOfEventId));
    if (!original) {
      throw new ProjectsError('Correction target event was not found in the Projects outbox.', 404, 'CORRECTION_ORIGINAL_NOT_FOUND');
    }
  }

  function replayOrConflictWorkpaper({ idempotencyKey, requestHash, eventType }) {
    const existing = db.prepare('SELECT * FROM project_wip_workpapers WHERE idempotency_key = ?').get(idempotencyKey);
    if (!existing) return null;
    if (existing.event_type !== eventType) {
      throw new ProjectsError('Idempotency key already used for a different Projects event type.', 409, 'PROJECT_IDEMPOTENCY_CONFLICT');
    }
    const existingHash = stableHash(JSON.parse(existing.details_json));
    if (existingHash !== requestHash) {
      throw new ProjectsError('Idempotency key was already used with a different payload.', 409, 'PROJECT_IDEMPOTENCY_CONFLICT');
    }
    return { replay: true, workpaperId: Number(existing.id), amountCents: Number(existing.amount_cents) };
  }

  function recordCostEntry({
    projectId,
    wbsElementId,
    costType = 'M',
    effectiveDate = utcNowIso().slice(0, 10),
    amountCents,
    isAbnormalRework = false,
    description = '',
    emitOutbox = true,
    ledgerId = 1,
    actor = null,
    idempotencyKey = '',
    currency = 'AUD',
    sourceModuleKey = '',
    sourceRecordRef = '',
    sourceBooksEventId = '',
    allocationRevision = 1,
    correctionOfEventId = null,
    correctionSequence = 0,
    isReversal = false,
  } = {}) {
    const project = getProject(projectId);
    if (!project) throw new ProjectsError(`Project #${projectId} not found.`, 404, 'PROJECT_NOT_FOUND');
    assertProjectMutable(project);
    const wbs = getWbsElement(wbsElementId);
    if (!wbs || wbs.projectId !== project.id) {
      throw new ProjectsError(`WBS element #${wbsElementId} not found on project #${projectId}.`, 404, 'WBS_NOT_FOUND');
    }
    const amt = Math.round(Number(amountCents || 0));
    if (amt <= 0) throw new ProjectsError('Cost amountCents must be positive.', 400, 'INVALID_AMOUNT');
    const cleanCurrencyValue = cleanCurrency(currency);
    const cleanDate = cleanDateOnly(effectiveDate);
    const cleanIdem = String(idempotencyKey || '').trim();
    const v2 = Boolean(cleanIdem) || Boolean(sourceBooksEventId) || Boolean(sourceModuleKey) || Boolean(sourceRecordRef);
    if (v2) {
      if (!cleanIdem) throw new ProjectsError('Idempotency-Key header is required for the v2 project-cost allocation contract.', 400, 'IDEMPOTENCY_KEY_REQUIRED');
      requireSourceFields({
        sourceModuleKey,
        sourceRecordRef,
        sourceBooksEventId,
        operationIdentity: cleanIdem,
        operationRevision: allocationRevision,
      });
    }
    // Abnormal rework/spoilage is NEVER buried inside CIP asset book value
    const effectiveTreatment = isAbnormalRework ? 'EXPENSE_IMMEDIATE' : wbs.costTreatment;
    const cleanCostType = String(costType || 'M').toUpperCase();
    if (v2) assertCorrectionTarget(correctionOfEventId, correctionSequence);
    const requestHash = v2 ? stableHash({
      projectId: project.id, wbsElementId: wbs.id, costType: cleanCostType, effectiveDate: cleanDate,
      amountCents: amt, isAbnormalRework: Boolean(isAbnormalRework), description: String(description || ''),
      currency: cleanCurrencyValue, sourceModuleKey, sourceRecordRef, sourceBooksEventId,
      allocationRevision: Number(allocationRevision), correctionOfEventId: correctionOfEventId || null,
      correctionSequence: Number(correctionSequence) || 0,
    }) : null;
    if (v2) {
      const existing = db.prepare('SELECT * FROM project_cost_entries WHERE idempotency_key = ?').get(cleanIdem);
      if (existing) {
        if (existing.request_hash !== requestHash) throw new ProjectsError('Idempotency key was already used with a different project-cost payload.', 409, 'PROJECT_COST_IDEMPOTENCY_CONFLICT');
        const outboxRow = db.prepare('SELECT * FROM project_events_outbox WHERE idempotency_key = ?').get(cleanIdem);
        return {
          costEntryId: Number(existing.id), effectiveTreatment: existing.effective_treatment, amountCents: Number(existing.amount_cents),
          idempotentReplay: true,
          outboxEvent: outboxRow ? { outboxEventId: Number(outboxRow.id), idempotencyKey: outboxRow.idempotency_key } : null,
        };
      }
    }
    return withTransaction(db, () => {
      const info = db.prepare(`
        INSERT INTO project_cost_entries (
          project_id, wbs_element_id, cost_type, effective_date, amount_cents,
          is_abnormal_rework, effective_treatment, description,
          currency, source_module_key, source_record_ref, source_books_event_id,
          allocation_identity, allocation_revision, idempotency_key, request_hash,
          correction_of_event_id, correction_sequence, is_reversal
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        project.id, wbs.id, cleanCostType, cleanDate, amt,
        isAbnormalRework ? 1 : 0, effectiveTreatment, String(description || ''),
        cleanCurrencyValue, v2 ? String(sourceModuleKey) : 'entry.books', v2 ? String(sourceRecordRef) : `project_cost_entries:${project.id}`,
        v2 ? String(sourceBooksEventId) : '', v2 ? cleanIdem : '', Number(allocationRevision) || 1,
        v2 ? cleanIdem : null, requestHash, correctionOfEventId || null, Number(correctionSequence) || 0,
        isReversal ? 1 : 0
      );
      const entryId = Number(info.lastInsertRowid);
      let outboxEvent = null;
      if (emitOutbox) {
        const idem = v2 ? cleanIdem : `prj_cost_${project.id}_${entryId}_${crypto.randomBytes(3).toString('hex')}`;
        const payload = v2 ? {
          projectId: project.id, wbsElementId: wbs.id, costEntryId: entryId, costType: cleanCostType,
          effectiveTreatment, amountCents: amt, currency: cleanCurrencyValue, effectiveDate: cleanDate,
          sourceModuleKey: String(sourceModuleKey), sourceRecordRef: String(sourceRecordRef),
          sourceBooksEventId: String(sourceBooksEventId), allocationIdentity: cleanIdem,
          allocationRevision: Number(allocationRevision) || 1,
          ...(correctionOfEventId ? { originalEventId: String(correctionOfEventId), correctionSequence: Number(correctionSequence) || 1 } : {}),
        } : {
          projectId: project.id, wbsElementId: wbs.id, costEntryId: entryId,
          costType: cleanCostType, effectiveTreatment, amountCents: amt,
        };
        outboxEvent = insertOutboxFact({
          idempotencyKey: idem,
          eventType: 'PROJECT_COST_ALLOCATED',
          eventVersion: v2 ? 2 : 1,
          project,
          wbsCode: wbs.wbsCode,
          ledgerId,
          effectiveDate: cleanDate,
          description: description || `Job cost [${effectiveTreatment}] on ${project.projectCode}`,
          payload,
          actor,
          sourceActionRef: 'projects.cost_entry.record',
          sourceRecordRef: `project_cost_entries:${entryId}`,
        });
      }
      return { costEntryId: entryId, effectiveTreatment, amountCents: amt, outboxEvent };
    });
  }

  function createWipWorkpaperFact({
    eventType, projectId, wbsElementId, costEntryId, amountCents, effectiveDate, ledgerId = 1,
    idempotencyKey, operationIdentity, operationRevision = 1, currency = 'AUD',
    sourceModuleKey, sourceRecordRef, sourceBooksEventId, valuationPeriod = '', asOfDate = '',
    correctionOfEventId = null, correctionSequence = 0, details, actor = null, emitOutbox = true,
  }) {
    const cleanIdem = String(idempotencyKey || '').trim();
    if (!cleanIdem) throw new ProjectsError('Idempotency-Key header is required.', 400, 'IDEMPOTENCY_KEY_REQUIRED');
    const project = getProject(projectId);
    if (!project) throw new ProjectsError(`Project #${projectId} not found.`, 404, 'PROJECT_NOT_FOUND');
    assertProjectMutable(project);
    const wbs = wbsElementId ? getWbsElement(wbsElementId) : null;
    if (wbs && wbs.projectId !== project.id) throw new ProjectsError('WBS element does not belong to project.', 422, 'WBS_PROJECT_MISMATCH');
    const amt = Math.round(Number(amountCents || 0));
    const cleanDate = cleanDateOnly(effectiveDate);
    const cleanCurrencyValue = cleanCurrency(currency);
    const cleanOpId = String(operationIdentity || cleanIdem).trim();
    const cleanRevision = Number(operationRevision);
    const cleanSourceRef = String(sourceRecordRef || `project_wip_workpapers:${cleanIdem}`).trim();
    requireSourceFields({ sourceModuleKey, sourceRecordRef: cleanSourceRef, sourceBooksEventId, operationIdentity: cleanOpId, operationRevision: cleanRevision });
    assertCorrectionTarget(correctionOfEventId, correctionSequence);
    const requestHash = stableHash({ ...details, eventType, projectId: project.id, wbsElementId: wbs?.id || null, costEntryId: costEntryId || null, amountCents: amt, effectiveDate: cleanDate, currency: cleanCurrencyValue, sourceModuleKey, sourceRecordRef: cleanSourceRef, sourceBooksEventId, operationIdentity: cleanOpId, operationRevision: cleanRevision, valuationPeriod, asOfDate, correctionOfEventId: correctionOfEventId || null, correctionSequence: Number(correctionSequence) || 0 });
    return withTransaction(db, () => {
      const replay = replayOrConflictWorkpaper({ idempotencyKey: cleanIdem, requestHash, eventType });
      if (replay) {
        const outboxRow = db.prepare('SELECT * FROM project_events_outbox WHERE idempotency_key = ?').get(cleanIdem);
        return { ...replay, outboxEvent: outboxRow ? { outboxEventId: Number(outboxRow.id), idempotencyKey: outboxRow.idempotency_key } : null };
      }
      const wInfo = db.prepare(`
        INSERT INTO project_wip_workpapers (
          project_id, wbs_element_id, cost_entry_id, event_type, idempotency_key,
          operation_identity, operation_revision, valuation_period, as_of_date,
          amount_cents, details_json, correction_of_event_id, correction_sequence
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(project.id, wbs?.id || null, costEntryId ? Number(costEntryId) : null, eventType, cleanIdem, cleanOpId, cleanRevision,
        String(valuationPeriod || ''), String(asOfDate || ''), amt, JSON.stringify(details), correctionOfEventId || null, Number(correctionSequence) || 0);
      let outboxEvent = null;
      if (emitOutbox) {
        const commonIdentity = {
          projectId: project.id,
          ...(wbs ? { wbsElementId: wbs.id } : {}),
          ...(costEntryId ? { costEntryId: Number(costEntryId) } : {}),
          currency: cleanCurrencyValue,
          effectiveDate: cleanDate,
          ...(correctionOfEventId ? { originalEventId: String(correctionOfEventId), correctionSequence: Number(correctionSequence) || 1 } : {}),
        };
        const payload = eventType === 'PROJECT_POC_REVALUED'
          ? {
              ...commonIdentity,
              ...details,
              amountCents: amt,
              operationIdentity: cleanOpId,
            }
          : {
              ...commonIdentity,
              ...details,
              amountCents: amt,
              sourceModuleKey: String(sourceModuleKey),
              sourceRecordRef: cleanSourceRef,
              sourceBooksEventId: String(sourceBooksEventId),
              operationIdentity: cleanOpId,
              operationRevision: cleanRevision,
            };
        outboxEvent = insertOutboxFact({
          idempotencyKey: cleanIdem, eventType, eventVersion: 1, project, wbsCode: wbs?.wbsCode || 'PROJECT',
          ledgerId, effectiveDate: cleanDate,
          description: `${eventType} on ${project.projectCode}`,
          payload, actor, sourceActionRef: 'projects.' + eventType.toLowerCase(), sourceRecordRef: `project_wip_workpapers:${Number(wInfo.lastInsertRowid)}`,
        });
      }
      return { workpaperId: Number(wInfo.lastInsertRowid), amountCents: amt, outboxEvent };
    });
  }

  function accumulateBillableWip({ projectId, wbsElementId, costEntryId, amountCents, effectiveDate, ledgerId = 1, idempotencyKey, sourceModuleKey, sourceRecordRef, sourceBooksEventId, currency = 'AUD', actor = null, emitOutbox = true } = {}) {
    const costEntry = db.prepare('SELECT * FROM project_cost_entries WHERE id = ? AND project_id = ?').get(Number(costEntryId), Number(projectId));
    if (!costEntry) throw new ProjectsError('Project cost entry not found.', 404, 'COST_ENTRY_NOT_FOUND');
    if (Number(costEntry.wbs_element_id) !== Number(wbsElementId)) throw new ProjectsError('Cost entry does not belong to the specified WBS element.', 422, 'COST_WBS_MISMATCH');
    if (costEntry.effective_treatment !== 'ACCUMULATE_CLIENT_WIP') throw new ProjectsError('Only ACCUMULATE_CLIENT_WIP cost entries are eligible for billable WIP accumulation.', 422, 'WIP_ACCUMULATION_INELIGIBLE');
    const amt = Math.round(Number(amountCents || costEntry.amount_cents));
    const already = Number(db.prepare("SELECT COALESCE(SUM(amount_cents), 0) AS s FROM project_wip_workpapers WHERE event_type = 'PROJECT_BILLABLE_WIP_ACCUMULATED' AND cost_entry_id = ?").get(Number(costEntryId)).s);
    const replay = idempotencyKey ? db.prepare('SELECT id FROM project_wip_workpapers WHERE idempotency_key = ?').get(String(idempotencyKey).trim()) : null;
    if (!replay && already + amt > Number(costEntry.amount_cents)) throw new ProjectsError('Billable WIP accumulation exceeds eligible source cost.', 422, 'WIP_ACCUMULATION_EXCEEDS_COST');
    return createWipWorkpaperFact({
      eventType: 'PROJECT_BILLABLE_WIP_ACCUMULATED', projectId, wbsElementId, costEntryId, amountCents: amt,
      effectiveDate: effectiveDate || costEntry.effective_date, ledgerId, idempotencyKey, operationIdentity: idempotencyKey,
      operationRevision: 1, currency: currency || costEntry.currency, sourceModuleKey, sourceRecordRef, sourceBooksEventId,
      details: {}, actor, emitOutbox,
    });
  }

  function releaseBillableWip({ projectId, wbsElementId, costEntryId, accumulationReference, amountCents, effectiveDate, ledgerId = 1, idempotencyKey, sourceModuleKey, sourceRecordRef, sourceBooksEventId, currency = 'AUD', actor = null, emitOutbox = true } = {}) {
    const ref = String(accumulationReference || '').trim();
    const accumulation = db.prepare("SELECT * FROM project_wip_workpapers WHERE event_type = 'PROJECT_BILLABLE_WIP_ACCUMULATED' AND (operation_identity = ? OR idempotency_key = ? OR CAST(id AS TEXT) = ?)").get(ref, ref, ref);
    if (!accumulation) throw new ProjectsError('Billable WIP accumulation not found.', 404, 'WIP_ACCUMULATION_NOT_FOUND');
    if (Number(accumulation.project_id) !== Number(projectId)) throw new ProjectsError('Accumulation belongs to a different project.', 422, 'WIP_ACCUMULATION_SCOPE_MISMATCH');
    const amt = Math.round(Number(amountCents || 0));
    if (amt <= 0) throw new ProjectsError('Release amountCents must be positive.', 400, 'INVALID_AMOUNT');
    const released = Number(db.prepare("SELECT COALESCE(SUM(amount_cents), 0) AS s FROM project_wip_workpapers WHERE event_type = 'PROJECT_BILLABLE_WIP_RELEASED' AND cost_entry_id = ? AND valuation_period = ?").get(Number(accumulation.cost_entry_id), String(accumulation.operation_identity)).s);
    const replay = idempotencyKey ? db.prepare('SELECT id FROM project_wip_workpapers WHERE idempotency_key = ?').get(String(idempotencyKey).trim()) : null;
    if (!replay && released + amt > Number(accumulation.amount_cents)) throw new ProjectsError('Billable WIP release exceeds the accumulated amount.', 422, 'WIP_RELEASE_EXCEEDS_ACCUMULATED');
    return createWipWorkpaperFact({
      eventType: 'PROJECT_BILLABLE_WIP_RELEASED', projectId, wbsElementId: wbsElementId || accumulation.wbs_element_id,
      costEntryId: costEntryId || accumulation.cost_entry_id, amountCents: amt,
      effectiveDate: effectiveDate || utcNowIso().slice(0, 10), ledgerId, idempotencyKey,
      operationIdentity: idempotencyKey, operationRevision: 1, currency,
      sourceModuleKey, sourceRecordRef, sourceBooksEventId,
      details: { accumulationReference: ref }, actor, emitOutbox,
      valuationPeriod: String(accumulation.operation_identity),
    });
  }

  function revaluePercentageOfCompletion({ projectId, valuationPeriod, asOfDate, eligibleCostCents, estimatedTotalCostCents, transactionPriceCents, cumulativeBillingsCents = 0, effectiveDate, ledgerId = 1, idempotencyKey, sourceModuleKey, sourceRecordRef, sourceBooksEventId, currency = 'AUD', correctionOfEventId = null, correctionSequence = 0, actor = null, emitOutbox = true } = {}) {
    const project = getProject(projectId);
    if (!project) throw new ProjectsError(`Project #${projectId} not found.`, 404, 'PROJECT_NOT_FOUND');
    if (project.revenueMethod !== 'PERCENTAGE_OF_COMPLETION') throw new ProjectsError('PoC revaluation requires a PERCENTAGE_OF_COMPLETION revenue method project.', 422, 'PROJECT_POC_INELIGIBLE');
    const period = String(valuationPeriod || '').trim();
    const asOf = cleanDateOnly(asOfDate, 'INVALID_PROJECT_POC_DATE');
    if (!/^\d{4}-\d{2}$/.test(period) || !asOf.startsWith(period)) throw new ProjectsError('valuationPeriod must be YYYY-MM and match asOfDate.', 422, 'INVALID_PROJECT_POC_PERIOD');
    const eligible = Math.round(Number(eligibleCostCents || 0));
    const estimated = Math.round(Number(estimatedTotalCostCents || 0));
    const price = Math.round(Number(transactionPriceCents || project.contractValueCents || 0));
    const billings = Math.max(0, Math.round(Number(cumulativeBillingsCents || 0)));
    if (!Number.isSafeInteger(eligible) || eligible < 0 || !Number.isSafeInteger(estimated) || estimated <= 0 || !Number.isSafeInteger(price) || price < 0) throw new ProjectsError('Invalid PoC valuation amounts.', 422, 'INVALID_PROJECT_POC_AMOUNTS');
    const earned = Number(roundHalfUpBigInt(BigInt(Math.min(eligible, estimated)) * BigInt(price), BigInt(estimated)));
    const contractAssetCents = Math.max(0, earned - billings);
    const contractLiabilityCents = Math.max(0, billings - earned);
    if (contractAssetCents === 0 && contractLiabilityCents === 0) throw new ProjectsError('PoC valuation has a zero contract position.', 422, 'INVALID_PROJECT_POC_ZERO_POSITION');
    const priorRevision = Number(db.prepare('SELECT COALESCE(MAX(operation_revision), 0) AS r FROM project_wip_workpapers WHERE event_type = ? AND project_id = ? AND valuation_period = ?').get('PROJECT_POC_REVALUED', project.id, period).r);
    const revision = correctionOfEventId ? Math.max(1, priorRevision) : priorRevision + 1;
    const details = {
      valuationPeriod: period, asOfDate: asOf, measurementMethod: 'COST_TO_COST', eligibleCostCents: eligible,
      estimatedTotalCostCents: estimated, transactionPriceCents: price, cumulativeEarnedRevenueCents: earned,
      cumulativeBillingsCents: billings, contractAssetCents, contractLiabilityCents, valuationRevision: revision,
    };
    return createWipWorkpaperFact({
      eventType: 'PROJECT_POC_REVALUED', projectId, amountCents: contractAssetCents || contractLiabilityCents,
      effectiveDate: effectiveDate || asOf, ledgerId, idempotencyKey, operationIdentity: idempotencyKey,
      operationRevision: revision, currency, sourceModuleKey, sourceRecordRef, sourceBooksEventId,
      valuationPeriod: period, asOfDate: asOf, correctionOfEventId, correctionSequence, details, actor, emitOutbox,
    });
  }

  /**
   * Compute Earned Value Management (EVM) & Percentage-of-Completion (PoC) WIP metrics.
   */
  function computeProjectEvmAndPoc({
    projectId,
    plannedValueCents = null,
    billedToDateCents = 0,
    estimatedRemainingCostCents = null,
  } = {}) {
    const project = getProject(projectId);
    if (!project) throw new ProjectsError(`Project #${projectId} not found.`, 404, 'PROJECT_NOT_FOUND');

    const wbsRows = db
      .prepare('SELECT baseline_budget_cents AS budget, percent_complete_bps AS pct FROM wbs_elements WHERE project_id = ?')
      .all(project.id);
    const actualCostCents = Number(
      db.prepare(`
        SELECT COALESCE(SUM(amount_cents), 0) AS s FROM project_cost_entries
        WHERE project_id = ? AND is_reversal = 0 AND reversed_by_cost_entry_id IS NULL
      `).get(project.id).s
    );
    const cipCostCents = Number(
      db
        .prepare(`
          SELECT COALESCE(SUM(amount_cents), 0) AS s FROM project_cost_entries
          WHERE project_id = ? AND effective_treatment = 'CAPITALIZE_TO_CIP'
            AND is_reversal = 0 AND reversed_by_cost_entry_id IS NULL
        `)
        .get(project.id).s
    );

    const bacCents =
      project.budgetTotalCents > 0
        ? project.budgetTotalCents
        : wbsRows.reduce((s, r) => s + Number(r.budget || 0), 0);

    // Earned Value from WBS progress if present, else cost-to-cost ratio
    let evCents = 0;
    if (wbsRows.some((r) => Number(r.pct) > 0 && Number(r.budget) > 0)) {
      for (const r of wbsRows) {
        evCents += Number(roundHalfUpBigInt(BigInt(r.budget) * BigInt(r.pct), 10000n));
      }
    } else if (bacCents > 0) {
      evCents = Math.min(bacCents, actualCostCents);
    }

    const pvCents = plannedValueCents !== null && plannedValueCents !== undefined ? Math.round(Number(plannedValueCents)) : bacCents;
    const cpiBps = actualCostCents > 0 ? Number(roundHalfUpBigInt(BigInt(evCents) * 10000n, BigInt(actualCostCents))) : 10000;
    const spiBps = pvCents > 0 ? Number(roundHalfUpBigInt(BigInt(evCents) * 10000n, BigInt(pvCents))) : 10000;

    // Estimate at Completion (EAC)
    const eacCents =
      estimatedRemainingCostCents !== null && estimatedRemainingCostCents !== undefined
        ? actualCostCents + Math.max(0, Math.round(Number(estimatedRemainingCostCents)))
        : cpiBps > 0
          ? Number(roundHalfUpBigInt(BigInt(bacCents) * 10000n, BigInt(cpiBps)))
          : bacCents;

    const percentCompleteBps =
      eacCents > 0 ? Math.min(10000, Number(roundHalfUpBigInt(BigInt(actualCostCents) * 10000n, BigInt(eacCents)))) : 0;

    const earnedRevenueCents =
      project.contractValueCents > 0
        ? Number(roundHalfUpBigInt(BigInt(project.contractValueCents) * BigInt(percentCompleteBps), 10000n))
        : 0;
    const billed = Math.max(0, Math.round(Number(billedToDateCents || 0)));
    const underbillingAssetCents = Math.max(0, earnedRevenueCents - billed);
    const overbillingLiabilityCents = Math.max(0, billed - earnedRevenueCents);
    // AASB 15 / ASC 606 onerous contract rule: 100% of expected loss recognized immediately
    const expectedContractLossCents =
      project.contractValueCents > 0 && eacCents > project.contractValueCents
        ? eacCents - project.contractValueCents
        : 0;

    return {
      projectId: project.id,
      projectCode: project.projectCode,
      accountingTrack: project.accountingTrack,
      bacCents,
      pvCents,
      evCents,
      actualCostCents,
      cipCostCents,
      cpiBps,
      spiBps,
      eacCents,
      percentCompleteBps,
      earnedRevenueCents,
      billedToDateCents: billed,
      underbillingAssetCents,
      overbillingLiabilityCents,
      expectedContractLossCents,
    };
  }

  async function dispatchProjectsOutbox({ erpBooksBaseUrl, authHeaders = {}, moduleGuid = null, fetchImpl = globalThis.fetch, limit = 25, requestTracing = null, traceContext = null, ledgerId = null } = {}) {
    return dispatchSharedOutbox(db, {
      tableName: 'project_events_outbox',
      sourceSystem: 'entry.projects',
      requestPrefix: 'req_prj',
      erpBooksBaseUrl,
      authHeaders,
      moduleGuid,
      fetchImpl,
      limit,
      requestTracing,
      traceContext,
      ledgerId,
    });
  }

  function parseJsonArray(value) {
    try {
      const parsed = JSON.parse(value || '[]');
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function mapCipCommissioning(row) {
    if (!row) return null;
    return {
      id: Number(row.id),
      projectId: Number(row.project_id),
      bookId: row.book_id,
      ledgerId: Number(row.ledger_id),
      idempotencyKey: row.idempotency_key,
      requestHash: row.request_hash,
      wbsElementIds: parseJsonArray(row.wbs_element_ids_json).map(Number),
      sourceCostEntryIds: parseJsonArray(row.source_cost_entry_ids_json).map(Number),
      sourceCostHash: row.source_cost_hash,
      sourceCostVersion: Number(row.source_cost_version),
      totalCipCents: Number(row.total_cip_cents),
      currency: row.currency,
      inServiceDate: row.in_service_date,
      assetName: row.asset_name,
      assetClass: row.asset_class,
      assetCode: row.asset_code,
      usefulLifeMonths: Number(row.useful_life_months),
      residualValueCents: Number(row.residual_value_cents),
      status: row.status,
      requestedBy: row.requested_by,
      requestedAt: row.requested_at,
      approvedBy: row.approved_by,
      approvedAt: row.approved_at,
      approvalNotes: row.approval_notes,
      rejectedBy: row.rejected_by,
      rejectedAt: row.rejected_at,
      rejectionReason: row.rejection_reason,
      assetsAssetId: row.assets_asset_id ? Number(row.assets_asset_id) : null,
      outboxEventId: row.outbox_event_id ? Number(row.outbox_event_id) : null,
      attempts: Number(row.attempts || 0),
      lastError: row.last_error || '',
      commissionedAt: row.commissioned_at,
      createdAt: row.created_at,
    };
  }

  function getCipCommissioning(id) {
    return mapCipCommissioning(db.prepare('SELECT * FROM project_cip_commissionings WHERE id = ?').get(Number(id)));
  }

  function listCipCommissionings({ projectId = null } = {}) {
    const rows = projectId
      ? db.prepare('SELECT * FROM project_cip_commissionings WHERE project_id = ? ORDER BY id DESC').all(Number(projectId))
      : db.prepare('SELECT * FROM project_cip_commissionings ORDER BY id DESC').all();
    return rows.map(mapCipCommissioning);
  }

  function computeEligibleCipSnapshot(projectId, wbsElementIds = null) {
    const project = getProject(projectId);
    if (!project) throw new ProjectsError(`Project #${projectId} not found.`, 404, 'PROJECT_NOT_FOUND');
    if (String(project.accountingTrack || '').toUpperCase() !== 'INTERNAL_CAPEX') {
      throw new ProjectsError('Only INTERNAL_CAPEX projects with approved CIP WBS elements can be commissioned.', 422, 'PROJECT_CIP_NOT_ELIGIBLE');
    }
    let selectedWbs;
    if (Array.isArray(wbsElementIds) && wbsElementIds.length > 0) {
      const ids = [...new Set(wbsElementIds.map((id) => Number(id)))];
      if (ids.some((id) => !Number.isSafeInteger(id) || id <= 0)) {
        throw new ProjectsError('wbsElementIds must contain positive integer ids.', 400, 'INVALID_WBS_ID');
      }
      selectedWbs = ids.map((id) => {
        const wbs = getWbsElement(id);
        if (!wbs || Number(wbs.projectId) !== Number(project.id)) {
          throw new ProjectsError(`WBS element #${id} does not belong to project #${project.id}.`, 422, 'WBS_PROJECT_MISMATCH');
        }
        if (wbs.costTreatment !== 'CAPITALIZE_TO_CIP' || wbs.capitalizationGateStatus !== 'GATE_APPROVED_CAPEX') {
          throw new ProjectsError(`WBS element #${id} is not an approved CAPITALIZE_TO_CIP element.`, 422, 'WBS_CIP_GATE_NOT_APPROVED');
        }
        return wbs;
      });
    } else {
      selectedWbs = db.prepare(`
        SELECT id, project_id AS projectId, parent_id AS parentId, wbs_code AS wbsCode,
               name, element_kind AS elementKind, cost_treatment AS costTreatment,
               capitalization_gate_status AS capitalizationGateStatus,
               gate_attestation_by AS gateAttestationBy,
               baseline_budget_cents AS baselineBudgetCents,
               percent_complete_bps AS percentCompleteBps
        FROM wbs_elements
        WHERE project_id = ? AND cost_treatment = 'CAPITALIZE_TO_CIP'
          AND capitalization_gate_status = 'GATE_APPROVED_CAPEX'
        ORDER BY id ASC
      `).all(Number(project.id));
    }
    if (selectedWbs.length === 0) {
      throw new ProjectsError('No approved CAPITALIZE_TO_CIP WBS elements are available for commissioning.', 422, 'PROJECT_CIP_NOT_ELIGIBLE');
    }
    const wbsIds = selectedWbs.map((w) => Number(w.id));
    const placeholders = wbsIds.map(() => '?').join(',');
    const entries = db.prepare(`
      SELECT id, project_id AS projectId, wbs_element_id AS wbsElementId, cost_type AS costType,
             effective_date AS effectiveDate, amount_cents AS amountCents, effective_treatment AS effectiveTreatment,
             description
      FROM project_cost_entries
      WHERE project_id = ? AND effective_treatment = 'CAPITALIZE_TO_CIP'
        AND is_reversal = 0 AND reversed_by_cost_entry_id IS NULL
        AND wbs_element_id IN (${placeholders})
      ORDER BY id ASC
    `).all(Number(project.id), ...wbsIds);
    if (entries.length === 0) {
      throw new ProjectsError('No eligible CAPITALIZE_TO_CIP cost entries exist for the selected WBS elements.', 422, 'PROJECT_CIP_NOT_ELIGIBLE');
    }
    const totalCipCents = entries.reduce((sum, entry) => sum + Number(entry.amountCents), 0);
    if (!Number.isSafeInteger(totalCipCents) || totalCipCents <= 0) {
      throw new ProjectsError('The approved CIP balance must be a positive integer-cent amount.', 422, 'PROJECT_CIP_NOT_ELIGIBLE');
    }
    const sourceCostEntryIds = entries.map((entry) => Number(entry.id));
    const sourceCostVersion = Math.max(...sourceCostEntryIds);
    const sourceCostHash = stableHash({
      projectId: Number(project.id),
      wbsElementIds: wbsIds,
      entries: entries.map((entry) => ({
        id: Number(entry.id),
        wbsElementId: Number(entry.wbsElementId),
        amountCents: Number(entry.amountCents),
        effectiveDate: entry.effectiveDate,
        effectiveTreatment: entry.effectiveTreatment,
      })),
    });
    return { project, wbsElements: selectedWbs, entries, wbsElementIds: wbsIds, sourceCostEntryIds, sourceCostVersion, sourceCostHash, totalCipCents };
  }

  function requestCipCommissioning({
    projectId,
    inServiceDate,
    assetName = null,
    assetClass = 'PPE',
    assetCode = null,
    usefulLifeMonths = 60,
    residualValueCents = 0,
    wbsElementIds = null,
    currency = 'AUD',
    ledgerId = 1,
    idempotencyKey = '',
    actor = null,
  } = {}) {
    const project = getProject(projectId);
    if (!project) throw new ProjectsError(`Project #${projectId} not found.`, 404, 'PROJECT_NOT_FOUND');
    if (project.linkedAssetId || String(project.status || '').toUpperCase() === 'CAPITALIZED') {
      throw new ProjectsError('Project CIP has already been commissioned into an asset.', 409, 'PROJECT_ALREADY_COMMISSIONED');
    }
    if (['CANCELLED', 'CLOSED'].includes(String(project.status || '').toUpperCase())) {
      throw new ProjectsError('A closed or cancelled project cannot be commissioned.', 409, 'PROJECT_STATUS_NOT_COMMISSIONABLE');
    }
    const cleanDate = cleanDateOnly(inServiceDate, 'INVALID_IN_SERVICE_DATE');
    const cleanAssetName = String(assetName || project.name || '').trim();
    if (!cleanAssetName) throw new ProjectsError('assetName is required.', 400, 'ASSET_NAME_REQUIRED');
    const cleanAssetClass = String(assetClass || 'PPE').trim().toUpperCase();
    const cleanAssetCode = String(assetCode || `CIP-${project.projectCode}`).trim().toUpperCase();
    const life = Math.round(Number(usefulLifeMonths || 60));
    if (!Number.isSafeInteger(life) || life <= 0) throw new ProjectsError('usefulLifeMonths must be a positive integer.', 400, 'INVALID_USEFUL_LIFE');
    const residual = Math.round(Number(residualValueCents || 0));
    if (!Number.isSafeInteger(residual) || residual < 0) throw new ProjectsError('residualValueCents must be a non-negative integer.', 400, 'INVALID_RESIDUAL_VALUE');
    const normalizedCurrency = cleanCurrency(currency);
    const cleanLedgerId = Number(ledgerId);
    if (!Number.isSafeInteger(cleanLedgerId) || cleanLedgerId <= 0) throw new ProjectsError('A positive ledgerId is required for CIP commissioning.', 400, 'INVALID_LEDGER_ID');
    const snapshot = computeEligibleCipSnapshot(project.id, wbsElementIds);
    if (residual > snapshot.totalCipCents) throw new ProjectsError('Residual value cannot exceed the approved CIP balance.', 422, 'INVALID_RESIDUAL_VALUE');
    const requestHash = stableHash({
      projectId: Number(project.id),
      wbsElementIds: snapshot.wbsElementIds,
      sourceCostHash: snapshot.sourceCostHash,
      sourceCostVersion: snapshot.sourceCostVersion,
      totalCipCents: snapshot.totalCipCents,
      inServiceDate: cleanDate,
      assetName: cleanAssetName,
      assetClass: cleanAssetClass,
      assetCode: cleanAssetCode,
      usefulLifeMonths: life,
      residualValueCents: residual,
      currency: normalizedCurrency,
      ledgerId: cleanLedgerId,
    });
    const cleanIdem = String(idempotencyKey || '').trim() || `prj_cip_${project.id}_${requestHash.slice(0, 16)}`;
    const existingByKey = db.prepare('SELECT * FROM project_cip_commissionings WHERE idempotency_key = ?').get(cleanIdem);
    if (existingByKey) {
      if (existingByKey.request_hash !== requestHash) {
        throw new ProjectsError('Idempotency key was already used with a different CIP commissioning payload.', 409, 'PROJECT_COMMISSIONING_IDEMPOTENCY_CONFLICT');
      }
      return { commissioning: mapCipCommissioning(existingByKey), idempotentReplay: true };
    }
    const existingActive = db.prepare(`
      SELECT * FROM project_cip_commissionings
      WHERE project_id = ? AND status IN ('PENDING_APPROVAL', 'APPROVED', 'COMMISSIONED')
      ORDER BY id DESC LIMIT 1
    `).get(Number(project.id));
    if (existingActive) {
      throw new ProjectsError('An active CIP commissioning already exists for this project.', 409, 'PROJECT_COMMISSIONING_EXISTS', { commissioningId: Number(existingActive.id) });
    }
    const requestedBy = String(actor?.username || actor?.id || 'system').trim();
    const now = utcNowIso();
    const info = db.prepare(`
      INSERT INTO project_cip_commissionings (
        project_id, book_id, ledger_id, idempotency_key, request_hash,
        wbs_element_ids_json, source_cost_entry_ids_json, source_cost_hash, source_cost_version,
        total_cip_cents, currency, in_service_date, asset_name, asset_class, asset_code,
        useful_life_months, residual_value_cents, requested_by, requested_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      Number(project.id),
      String(project.bookId || 'default'),
      cleanLedgerId,
      cleanIdem,
      requestHash,
      JSON.stringify(snapshot.wbsElementIds),
      JSON.stringify(snapshot.sourceCostEntryIds),
      snapshot.sourceCostHash,
      snapshot.sourceCostVersion,
      snapshot.totalCipCents,
      normalizedCurrency,
      cleanDate,
      cleanAssetName,
      cleanAssetClass,
      cleanAssetCode,
      life,
      residual,
      requestedBy,
      now
    );
    return { commissioning: getCipCommissioning(Number(info.lastInsertRowid)), idempotentReplay: false };
  }

  function approveCipCommissioning({ commissioningId, approvedBy, notes = '' } = {}) {
    const row = db.prepare('SELECT * FROM project_cip_commissionings WHERE id = ?').get(Number(commissioningId));
    if (!row) throw new ProjectsError(`CIP commissioning #${commissioningId} not found.`, 404, 'PROJECT_COMMISSIONING_NOT_FOUND');
    const approver = String(approvedBy || '').trim();
    if (!approver) throw new ProjectsError('approvedBy is required.', 400, 'APPROVER_REQUIRED');
    if (row.status === 'REJECTED') throw new ProjectsError('A rejected CIP commissioning cannot be approved.', 409, 'PROJECT_COMMISSIONING_NOT_PENDING');
    if (row.status === 'APPROVED' || row.status === 'COMMISSIONED') {
      if (String(row.approved_by) === approver) return { commissioning: mapCipCommissioning(row), idempotentReplay: true };
      throw new ProjectsError('CIP commissioning is already approved.', 409, 'PROJECT_COMMISSIONING_ALREADY_APPROVED');
    }
    if (String(row.requested_by).toLowerCase() === approver.toLowerCase()) {
      throw new ProjectsError('The requester cannot approve their own CIP commissioning.', 409, 'PROJECT_COMMISSIONING_SELF_APPROVAL');
    }
    const project = getProject(row.project_id);
    if (!project) throw new ProjectsError(`Project #${row.project_id} not found.`, 404, 'PROJECT_NOT_FOUND');
    if (project.linkedAssetId || String(project.status || '').toUpperCase() === 'CAPITALIZED') {
      throw new ProjectsError('Project CIP has already been commissioned into an asset.', 409, 'PROJECT_ALREADY_COMMISSIONED');
    }
    let snapshot;
    try {
      snapshot = computeEligibleCipSnapshot(project.id, parseJsonArray(row.wbs_element_ids_json).map(Number));
    } catch (err) {
      db.prepare('UPDATE project_cip_commissionings SET last_error = ? WHERE id = ?').run(String(err?.message || 'CIP source changed.'), row.id);
      throw new ProjectsError('Approved CIP source costs are no longer eligible for this commissioning request.', 409, 'PROJECT_CIP_SOURCE_STALE');
    }
    const storedVersion = Number(row.source_cost_version);
    const storedIds = parseJsonArray(row.source_cost_entry_ids_json).map(Number);
    if (
      snapshot.sourceCostHash !== row.source_cost_hash ||
      snapshot.sourceCostVersion !== storedVersion ||
      snapshot.totalCipCents !== Number(row.total_cip_cents) ||
      snapshot.sourceCostEntryIds.join(',') !== storedIds.join(',')
    ) {
      db.prepare('UPDATE project_cip_commissionings SET last_error = ? WHERE id = ?').run('Source CIP costs changed after commissioning request.', row.id);
      throw new ProjectsError('Approved CIP source costs changed after the commissioning request was created.', 409, 'PROJECT_CIP_SOURCE_STALE');
    }
    const now = utcNowIso();
    db.prepare(`
      UPDATE project_cip_commissionings
      SET status = 'APPROVED', approved_by = ?, approved_at = ?, approval_notes = ?, last_error = ''
      WHERE id = ?
    `).run(approver, now, String(notes || ''), row.id);
    return { commissioning: getCipCommissioning(row.id), idempotentReplay: false };
  }

  function rejectCipCommissioning({ commissioningId, rejectedBy, reason = '' } = {}) {
    const row = db.prepare('SELECT * FROM project_cip_commissionings WHERE id = ?').get(Number(commissioningId));
    if (!row) throw new ProjectsError(`CIP commissioning #${commissioningId} not found.`, 404, 'PROJECT_COMMISSIONING_NOT_FOUND');
    const rejector = String(rejectedBy || '').trim();
    if (!rejector) throw new ProjectsError('rejectedBy is required.', 400, 'REJECTOR_REQUIRED');
    const cleanReason = String(reason || '').trim();
    if (!cleanReason) throw new ProjectsError('A rejection reason is required.', 400, 'REJECTION_REASON_REQUIRED');
    if (row.status === 'REJECTED') return { commissioning: mapCipCommissioning(row), idempotentReplay: true };
    if (row.status !== 'PENDING_APPROVAL') {
      throw new ProjectsError('Only a pending CIP commissioning request can be rejected.', 409, 'PROJECT_COMMISSIONING_NOT_PENDING');
    }
    const now = utcNowIso();
    db.prepare(`
      UPDATE project_cip_commissionings
      SET status = 'REJECTED', rejected_by = ?, rejected_at = ?, rejection_reason = ?, last_error = ''
      WHERE id = ?
    `).run(rejector, now, cleanReason, row.id);
    return { commissioning: getCipCommissioning(row.id), idempotentReplay: false };
  }

  function dispatchCipCommissionings(assetsService, { actor = null } = {}) {
    if (!assetsService || typeof assetsService.capitalizeProjectCipAsset !== 'function') {
      throw new ProjectsError('A valid Entry.Assets service with capitalizeProjectCipAsset is required.', 503, 'ASSETS_COMMISSIONING_SERVICE_UNAVAILABLE');
    }
    const rows = db.prepare("SELECT * FROM project_cip_commissionings WHERE status = 'APPROVED' ORDER BY id ASC").all();
    const commissioned = [];
    const failed = [];
    for (const row of rows) {
      const project = getProject(row.project_id);
      const storedWbsIds = parseJsonArray(row.wbs_element_ids_json).map(Number);
      const storedEntryIds = parseJsonArray(row.source_cost_entry_ids_json).map(Number);
      let assetResult;
      try {
        if (!project) throw new ProjectsError(`Project #${row.project_id} not found.`, 404, 'PROJECT_NOT_FOUND');
        const snapshot = computeEligibleCipSnapshot(project.id, storedWbsIds);
        if (
          snapshot.sourceCostHash !== row.source_cost_hash ||
          snapshot.sourceCostVersion !== Number(row.source_cost_version) ||
          snapshot.totalCipCents !== Number(row.total_cip_cents) ||
          snapshot.sourceCostEntryIds.join(',') !== storedEntryIds.join(',')
        ) {
          throw new ProjectsError('Approved CIP source costs changed before commissioning dispatch.', 409, 'PROJECT_CIP_SOURCE_STALE');
        }
        assetResult = assetsService.capitalizeProjectCipAsset({
          sourceSystem: 'entry.projects',
          sourceRecordId: `project_cip:${project.id}`,
          sourceVersion: Number(row.source_cost_version),
          sourceEventId: `project_cip_commissioning:${row.id}`,
          bookId: String(row.book_id || project.bookId || 'default'),
          ledgerId: Number(row.ledger_id || 1),
          assetCode: row.asset_code,
          name: row.asset_name,
          assetClass: row.asset_class,
          acquisitionDate: row.in_service_date,
          costCents: Number(row.total_cip_cents),
          residualValueCents: Number(row.residual_value_cents || 0),
          usefulLifeMonths: Number(row.useful_life_months),
          sourceProjectId: project.id,
        });
        const assetId = Number(assetResult?.asset?.id);
        if (!Number.isSafeInteger(assetId) || assetId <= 0) {
          throw new ProjectsError('Entry.Assets did not return a fixed-asset identity.', 502, 'ASSETS_COMMISSIONING_ACK_INVALID');
        }
        const outboxId = withTransaction(db, () => {
          const fresh = db.prepare('SELECT * FROM project_cip_commissionings WHERE id = ?').get(row.id);
          if (!fresh || fresh.status !== 'APPROVED') {
            throw new ProjectsError('CIP commissioning status changed during dispatch.', 409, 'PROJECT_COMMISSIONING_STATE_CHANGED');
          }
          if (project.linkedAssetId && Number(project.linkedAssetId) !== assetId) {
            throw new ProjectsError('Project is already linked to a different fixed asset.', 409, 'PROJECT_LINKED_TO_DIFFERENT_ASSET');
          }
          db.prepare("UPDATE projects SET linked_asset_id = ?, status = 'CAPITALIZED' WHERE id = ?").run(assetId, project.id);
          if (storedWbsIds.length > 0) {
            const placeholders = storedWbsIds.map(() => '?').join(',');
            db.prepare(`
              UPDATE wbs_elements SET capitalization_gate_status = 'COMMISSIONED'
              WHERE project_id = ? AND id IN (${placeholders})
            `).run(project.id, ...storedWbsIds);
          }
          const eventIdem = `prj_cip_${row.id}`;
          let outboxRow = db.prepare('SELECT id FROM project_events_outbox WHERE idempotency_key = ?').get(eventIdem);
          if (!outboxRow) {
            const payload = {
              projectId: Number(project.id),
              commissioningId: Number(row.id),
              assetId,
              amountCents: Number(row.total_cip_cents),
              costCents: Number(row.total_cip_cents),
              currency: row.currency,
              inServiceDate: row.in_service_date,
              assetClass: row.asset_class,
              assetCode: row.asset_code,
              sourceProjectId: Number(project.id),
              sourceCostVersion: Number(row.source_cost_version),
              sourceCostHash: row.source_cost_hash,
              sourceCostEntryIds: storedEntryIds,
              wbsElementIds: storedWbsIds,
            };
            const outboxEvent = insertOutboxFact({
              idempotencyKey: eventIdem,
              eventType: 'PROJECT_ASSET_CAPITALIZED',
              eventVersion: 1,
              project,
              wbsCode: 'CIP',
              ledgerId: Number(row.ledger_id || 1),
              effectiveDate: row.in_service_date,
              description: `Commission project CIP into fixed asset ${row.asset_code}`,
              payload,
              actor,
              sourceActionRef: 'projects.cip_commissioning.dispatch',
              sourceRecordRef: `project_cip_commissionings:${row.id}`,
            });
            outboxRow = { id: outboxEvent.outboxEventId };
          }
          const now = utcNowIso();
          db.prepare(`
            UPDATE project_cip_commissionings
            SET status = 'COMMISSIONED', assets_asset_id = ?, outbox_event_id = ?,
                commissioned_at = ?, attempts = attempts + 1, last_error = ''
            WHERE id = ?
          `).run(assetId, Number(outboxRow.id), now, row.id);
          return Number(outboxRow.id);
        });
        commissioned.push({
          commissioningId: Number(row.id),
          projectId: Number(project.id),
          assetId,
          outboxEventId: outboxId,
          sourceCostVersion: Number(row.source_cost_version),
          idempotentReplay: Boolean(assetResult.idempotentReplay),
        });
      } catch (err) {
        db.prepare(`
          UPDATE project_cip_commissionings SET attempts = attempts + 1, last_error = ? WHERE id = ?
        `).run(String(err?.message || 'Projects CIP commissioning failed.').slice(0, 1000), row.id);
        failed.push({
          commissioningId: Number(row.id),
          projectId: Number(row.project_id),
          errorCode: err?.code || 'PROJECTS_CIP_COMMISSIONING_FAILED',
          error: err?.message || 'Projects CIP commissioning failed.',
        });
      }
    }
    return {
      processedCount: rows.length,
      commissionedCount: commissioned.length,
      failedCount: failed.length,
      commissioned,
      failed,
    };
  }

  function mapSupplierCostLink(row) {
    if (!row) return null;
    return {
      id: Number(row.id),
      sourceSystem: row.source_system,
      sourceAllocationId: row.source_allocation_id,
      sourceVersion: Number(row.source_version),
      sourceInvoiceId: row.source_invoice_id,
      sourceLineId: row.source_line_id,
      sourceBooksEventId: row.source_books_event_id,
      projectId: Number(row.project_id),
      wbsElementId: Number(row.wbs_element_id),
      bookId: row.book_id,
      ledgerId: Number(row.ledger_id),
      amountCents: Number(row.amount_cents),
      currency: row.currency,
      taxTreatment: row.tax_treatment,
      effectiveDate: row.effective_date,
      isAbnormalRework: Boolean(row.is_abnormal_rework),
      description: row.description,
      payloadHash: row.payload_hash,
      costEntryId: Number(row.cost_entry_id),
      outboxEventId: Number(row.outbox_event_id),
      status: row.status,
      reversalSourceAllocationId: row.reversal_source_allocation_id || null,
      reversalCostEntryId: row.reversal_cost_entry_id ? Number(row.reversal_cost_entry_id) : null,
      reversalOutboxEventId: row.reversal_outbox_event_id ? Number(row.reversal_outbox_event_id) : null,
      reversalReason: row.reversal_reason || '',
      reversedAt: row.reversed_at || null,
      createdAt: row.created_at,
    };
  }

  function receiveSupplierInvoiceCost(input = {}) {
    const {
      sourceSystem,
      sourceAllocationId,
      sourceVersion = 1,
      sourceInvoiceId,
      sourceLineId,
      sourceBooksEventId,
      projectId,
      wbsElementId,
      amountCents,
      currency = 'AUD',
      taxTreatment = 'NONE',
      effectiveDate,
      description = '',
      isAbnormalRework = false,
      bookId = 'default',
      ledgerId = 1,
      actor = null,
    } = input || {};
    const cleanSource = String(sourceSystem || '').trim();
    const cleanAllocation = String(sourceAllocationId || '').trim();
    const cleanVersion = Number(sourceVersion);
    const cleanInvoiceId = String(sourceInvoiceId ?? '').trim();
    const cleanLineId = String(sourceLineId ?? '').trim();
    const cleanBooksEvent = String(sourceBooksEventId ?? '').trim();
    if (cleanSource !== 'entry.books.ap') {
      throw new ProjectsError('Supplier invoice cost facts require sourceSystem entry.books.ap.', 422, 'PROJECT_SUPPLIER_COST_SOURCE_INVALID');
    }
    if (!cleanAllocation || !Number.isSafeInteger(cleanVersion) || cleanVersion <= 0) {
      throw new ProjectsError('sourceAllocationId and positive sourceVersion are required.', 400, 'PROJECT_SUPPLIER_COST_IDENTITY_REQUIRED');
    }
    if (!cleanInvoiceId || !cleanLineId || !cleanBooksEvent) {
      throw new ProjectsError('sourceInvoiceId, sourceLineId and sourceBooksEventId are required.', 400, 'PROJECT_SUPPLIER_COST_SOURCE_REQUIRED');
    }
    const cleanProjectId = Number(projectId);
    const cleanWbsId = Number(wbsElementId);
    const amt = Number(amountCents);
    if (!Number.isSafeInteger(cleanProjectId) || cleanProjectId <= 0 || !Number.isSafeInteger(cleanWbsId) || cleanWbsId <= 0) {
      throw new ProjectsError('projectId and wbsElementId must be positive integers.', 400, 'INVALID_PROJECT_WBS');
    }
    if (!Number.isSafeInteger(amt) || amt <= 0) {
      throw new ProjectsError('Supplier invoice cost amountCents must be a positive integer.', 400, 'INVALID_AMOUNT');
    }
    const cleanCurrencyValue = cleanCurrency(currency);
    const cleanTaxTreatment = String(taxTreatment || 'NONE').trim().toUpperCase();
    if (!['NONE', 'GST_FREE', 'TAX_EXCLUSIVE'].includes(cleanTaxTreatment)) {
      throw new ProjectsError('taxTreatment must be NONE, GST_FREE or TAX_EXCLUSIVE.', 400, 'INVALID_TAX_TREATMENT');
    }
    const cleanDate = cleanDateOnly(effectiveDate);
    const cleanBookId = String(bookId || 'default').trim();
    const cleanLedgerId = Number(ledgerId);
    if (!cleanBookId) throw new ProjectsError('bookId is required.', 400, 'PROJECT_BOOK_REQUIRED');
    if (!Number.isSafeInteger(cleanLedgerId) || cleanLedgerId <= 0) {
      throw new ProjectsError('ledgerId must be a positive integer.', 400, 'INVALID_LEDGER_ID');
    }
    const abnormal = Boolean(isAbnormalRework);
    const requestHash = stableHash({
      sourceSystem: cleanSource,
      sourceAllocationId: cleanAllocation,
      sourceVersion: cleanVersion,
      sourceInvoiceId: cleanInvoiceId,
      sourceLineId: cleanLineId,
      sourceBooksEventId: cleanBooksEvent,
      projectId: cleanProjectId,
      wbsElementId: cleanWbsId,
      amountCents: amt,
      currency: cleanCurrencyValue,
      taxTreatment: cleanTaxTreatment,
      effectiveDate: cleanDate,
      description: String(description || ''),
      isAbnormalRework: abnormal,
      bookId: cleanBookId,
      ledgerId: cleanLedgerId,
    });
    const existing = db.prepare(
      'SELECT * FROM project_supplier_cost_links WHERE source_system = ? AND source_allocation_id = ?'
    ).get(cleanSource, cleanAllocation);
    if (existing) {
      if (existing.payload_hash !== requestHash) {
        throw new ProjectsError('Source allocation was already received with a different payload.', 409, 'PROJECT_SUPPLIER_COST_IDEMPOTENCY_CONFLICT');
      }
      return {
        link: mapSupplierCostLink(existing),
        costEntryId: Number(existing.cost_entry_id),
        outboxEvent: { outboxEventId: Number(existing.outbox_event_id), idempotencyKey: `${cleanSource}:${cleanAllocation}` },
        idempotentReplay: true,
      };
    }
    const project = getProject(cleanProjectId);
    if (!project) throw new ProjectsError(`Project #${cleanProjectId} not found.`, 404, 'PROJECT_NOT_FOUND');
    assertProjectMutable(project);
    if (String(project.bookId) !== cleanBookId) {
      throw new ProjectsError('Source allocation book does not match the project book.', 409, 'PROJECT_BOOK_MISMATCH');
    }
    if (Number(project.ledgerId) !== cleanLedgerId) {
      throw new ProjectsError('Source allocation ledger does not match the project ledger.', 409, 'PROJECT_LEDGER_MISMATCH');
    }
    const wbs = getWbsElement(cleanWbsId);
    if (!wbs) throw new ProjectsError(`WBS element #${cleanWbsId} not found.`, 404, 'WBS_NOT_FOUND');
    if (Number(wbs.projectId) !== Number(project.id)) {
      throw new ProjectsError('WBS element does not belong to the project.', 422, 'WBS_PROJECT_MISMATCH');
    }
    if (wbs.capitalizationGateStatus === 'COMMISSIONED') {
      throw new ProjectsError('A commissioned WBS element cannot receive supplier costs.', 409, 'WBS_COMMISSIONED_NOT_MUTABLE');
    }
    if (wbs.costTreatment === 'CAPITALIZE_TO_CIP' && wbs.capitalizationGateStatus !== 'GATE_APPROVED_CAPEX') {
      throw new ProjectsError('CAPITALIZE_TO_CIP WBS requires an approved CapEx gate.', 422, 'WBS_CAPEX_GATE_NOT_APPROVED');
    }
    const idempotencyKey = `${cleanSource}:${cleanAllocation}`;
    return withTransaction(db, () => {
      const costResult = recordCostEntry({
        projectId: project.id,
        wbsElementId: wbs.id,
        costType: 'M',
        effectiveDate: cleanDate,
        amountCents: amt,
        isAbnormalRework: abnormal,
        description: String(description || `Supplier invoice ${cleanInvoiceId} line ${cleanLineId}`),
        ledgerId: cleanLedgerId,
        actor,
        idempotencyKey,
        currency: cleanCurrencyValue,
        sourceModuleKey: cleanSource,
        sourceRecordRef: `payables_project_cost_allocations:${cleanAllocation}`,
        sourceBooksEventId: cleanBooksEvent,
        allocationRevision: cleanVersion,
      });
      const outboxEventId = Number(costResult?.outboxEvent?.outboxEventId);
      if (!Number.isSafeInteger(outboxEventId) || outboxEventId <= 0) {
        throw new ProjectsError('Projects did not create a supplier cost outbox event.', 500, 'PROJECT_SUPPLIER_COST_OUTBOX_MISSING');
      }
      const info = db.prepare(`
        INSERT INTO project_supplier_cost_links (
          source_system, source_allocation_id, source_version, source_invoice_id, source_line_id,
          source_books_event_id, project_id, wbs_element_id, book_id, ledger_id, amount_cents,
          currency, tax_treatment, effective_date, is_abnormal_rework, description, payload_hash,
          cost_entry_id, outbox_event_id, status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE')
      `).run(
        cleanSource, cleanAllocation, cleanVersion, cleanInvoiceId, cleanLineId, cleanBooksEvent,
        project.id, wbs.id, cleanBookId, cleanLedgerId, amt, cleanCurrencyValue, cleanTaxTreatment,
        cleanDate, abnormal ? 1 : 0, String(description || ''), requestHash,
        Number(costResult.costEntryId), outboxEventId
      );
      const linkRow = db.prepare('SELECT * FROM project_supplier_cost_links WHERE id = ?').get(Number(info.lastInsertRowid));
      return {
        link: mapSupplierCostLink(linkRow),
        costEntryId: Number(costResult.costEntryId),
        effectiveTreatment: costResult.effectiveTreatment,
        outboxEvent: costResult.outboxEvent,
        idempotentReplay: Boolean(costResult.idempotentReplay),
      };
    });
  }

  function reverseSupplierInvoiceCost(input = {}) {
    const {
      sourceSystem,
      sourceAllocationId,
      reversalAllocationId,
      sourceBooksEventId = '',
      reason,
      effectiveDate,
      actor = null,
    } = input || {};
    const cleanSource = String(sourceSystem || '').trim();
    const cleanAllocation = String(sourceAllocationId || '').trim();
    const cleanReversal = String(reversalAllocationId || '').trim();
    const cleanReason = String(reason || '').trim();
    if (cleanSource !== 'entry.books.ap') {
      throw new ProjectsError('Supplier invoice cost reversal requires sourceSystem entry.books.ap.', 422, 'PROJECT_SUPPLIER_COST_SOURCE_INVALID');
    }
    if (!cleanAllocation || !cleanReversal || !cleanReason) {
      throw new ProjectsError('sourceAllocationId, reversalAllocationId and reason are required.', 400, 'PROJECT_SUPPLIER_COST_REVERSAL_REQUIRED');
    }
    const link = db.prepare(
      'SELECT * FROM project_supplier_cost_links WHERE source_system = ? AND source_allocation_id = ?'
    ).get(cleanSource, cleanAllocation);
    if (!link) {
      throw new ProjectsError(`Supplier cost allocation ${cleanAllocation} not found.`, 404, 'PROJECT_SUPPLIER_COST_LINK_NOT_FOUND');
    }
    if (link.status === 'REVERSED') {
      return {
        link: mapSupplierCostLink(link),
        reversalCostEntryId: link.reversal_cost_entry_id ? Number(link.reversal_cost_entry_id) : null,
        costEntryId: link.reversal_cost_entry_id ? Number(link.reversal_cost_entry_id) : null,
        outboxEvent: link.reversal_outbox_event_id
          ? { outboxEventId: Number(link.reversal_outbox_event_id), idempotencyKey: `${cleanSource}:${link.reversal_source_allocation_id}` }
          : null,
        idempotentReplay: true,
      };
    }
    const originalOutbox = db.prepare('SELECT * FROM project_events_outbox WHERE id = ?').get(Number(link.outbox_event_id));
    if (!originalOutbox) {
      throw new ProjectsError('Original Projects supplier cost outbox event was not found.', 404, 'PROJECT_SUPPLIER_COST_ORIGINAL_EVENT_NOT_FOUND');
    }
    const originalEntry = db.prepare('SELECT * FROM project_cost_entries WHERE id = ?').get(Number(link.cost_entry_id));
    if (!originalEntry) {
      throw new ProjectsError('Original Projects supplier cost entry was not found.', 404, 'PROJECT_SUPPLIER_COST_ENTRY_NOT_FOUND');
    }
    const cleanDate = cleanDateOnly(effectiveDate || link.effective_date);
    const reversalIdempotencyKey = `${cleanSource}:${cleanReversal}`;
    return withTransaction(db, () => {
      const reversalResult = recordCostEntry({
        projectId: Number(link.project_id),
        wbsElementId: Number(link.wbs_element_id),
        costType: originalEntry.cost_type,
        effectiveDate: cleanDate,
        amountCents: Number(originalEntry.amount_cents),
        isAbnormalRework: Boolean(originalEntry.is_abnormal_rework),
        description: `Reversal: ${cleanReason}`,
        ledgerId: Number(link.ledger_id),
        actor,
        idempotencyKey: reversalIdempotencyKey,
        currency: originalEntry.currency || link.currency,
        sourceModuleKey: cleanSource,
        sourceRecordRef: `payables_project_cost_allocations:${cleanReversal}`,
        sourceBooksEventId: String(sourceBooksEventId || link.source_books_event_id),
        allocationRevision: Number(link.source_version) + 1,
        correctionOfEventId: originalOutbox.idempotency_key,
        correctionSequence: 1,
        isReversal: true,
      });
      const reversalOutboxId = Number(reversalResult?.outboxEvent?.outboxEventId);
      if (!Number.isSafeInteger(reversalOutboxId) || reversalOutboxId <= 0) {
        throw new ProjectsError('Projects did not create a supplier cost reversal outbox event.', 500, 'PROJECT_SUPPLIER_COST_OUTBOX_MISSING');
      }
      db.prepare(`
        UPDATE project_cost_entries SET reversed_by_cost_entry_id = ? WHERE id = ? AND reversed_by_cost_entry_id IS NULL
      `).run(Number(reversalResult.costEntryId), Number(link.cost_entry_id));
      const now = utcNowIso();
      db.prepare(`
        UPDATE project_supplier_cost_links
        SET status = 'REVERSED', reversal_source_allocation_id = ?, reversal_cost_entry_id = ?,
            reversal_outbox_event_id = ?, reversal_reason = ?, reversed_at = ?
        WHERE id = ? AND status = 'ACTIVE'
      `).run(cleanReversal, Number(reversalResult.costEntryId), reversalOutboxId, cleanReason, now, Number(link.id));
      const updated = db.prepare('SELECT * FROM project_supplier_cost_links WHERE id = ?').get(Number(link.id));
      return {
        link: mapSupplierCostLink(updated),
        reversalCostEntryId: Number(reversalResult.costEntryId),
        costEntryId: Number(reversalResult.costEntryId),
        outboxEvent: reversalResult.outboxEvent,
        idempotentReplay: Boolean(reversalResult.idempotentReplay),
      };
    });
  }

  function mapMaterialRequest(row) {
    if (!row) return null;
    const lines = db.prepare(
      'SELECT * FROM project_material_request_lines WHERE request_id = ? ORDER BY line_no ASC'
    ).all(Number(row.id)).map((line) => ({
      id: Number(line.id),
      lineNo: Number(line.line_no),
      sku: line.sku,
      quantity: Number(line.quantity),
      uom: line.uom,
      warehouseCode: line.warehouse_code,
      description: line.description || '',
    }));
    return {
      id: Number(row.id),
      idempotencyKey: row.idempotency_key,
      projectId: Number(row.project_id),
      wbsElementId: Number(row.wbs_element_id),
      bookId: row.book_id,
      ledgerId: Number(row.ledger_id),
      entityId: row.entity_id,
      projectCode: row.project_code,
      wbsCode: row.wbs_code,
      requiredDate: row.required_date,
      description: row.description || '',
      status: row.status,
      stockRequestId: row.stock_request_id ? Number(row.stock_request_id) : null,
      attempts: Number(row.attempts || 0),
      lastError: row.last_error || '',
      deliveredAt: row.delivered_at || null,
      lines,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  function createMaterialRequest(input = {}) {
    const {
      projectId,
      wbsElementId,
      requiredDate,
      description = '',
      lines = [],
      ledgerId = 1,
      entityId = 'default',
      idempotencyKey = '',
      actor = null,
    } = input || {};
    const cleanProjectId = Number(projectId);
    const cleanWbsId = Number(wbsElementId);
    const cleanLedgerId = Number(ledgerId);
    const cleanEntityId = String(entityId || 'default').trim() || 'default';
    const cleanKey = String(idempotencyKey || '').trim();
    if (cleanKey.length < 6) {
      throw new ProjectsError('A stable Idempotency-Key of at least 6 characters is required for a material request.', 400, 'PROJECT_MATERIAL_REQUEST_IDEMPOTENCY_REQUIRED');
    }
    if (!Number.isSafeInteger(cleanProjectId) || cleanProjectId <= 0 || !Number.isSafeInteger(cleanWbsId) || cleanWbsId <= 0) {
      throw new ProjectsError('projectId and wbsElementId must be positive integers.', 400, 'INVALID_PROJECT_WBS');
    }
    if (!Number.isSafeInteger(cleanLedgerId) || cleanLedgerId <= 0) {
      throw new ProjectsError('ledgerId must be a positive integer.', 400, 'INVALID_LEDGER_ID');
    }
    const cleanDate = cleanDateOnly(requiredDate, 'INVALID_REQUIRED_DATE');
    if (!Array.isArray(lines) || lines.length === 0) {
      throw new ProjectsError('A material request requires at least one line.', 400, 'PROJECT_MATERIAL_REQUEST_LINES_REQUIRED');
    }
    const normalizedLines = [];
    const lineNos = new Set();
    const skus = new Set();
    for (const rawLine of lines) {
      if (!rawLine || typeof rawLine !== 'object' || Array.isArray(rawLine)) {
        throw new ProjectsError('Each material request line must be an object.', 400, 'PROJECT_MATERIAL_REQUEST_LINE_INVALID');
      }
      const lineNo = rawLine.lineNo === undefined ? normalizedLines.length + 1 : Number(rawLine.lineNo);
      const sku = String(rawLine.sku || '').trim().toUpperCase();
      const qty = Number(rawLine.quantity);
      if (!Number.isSafeInteger(lineNo) || lineNo <= 0 || lineNos.has(lineNo)) {
        throw new ProjectsError('Each material request lineNo must be a unique positive integer.', 400, 'PROJECT_MATERIAL_REQUEST_LINE_NO_INVALID');
      }
      if (!sku || skus.has(sku)) {
        throw new ProjectsError('Each material request line requires a unique non-empty SKU.', 400, 'PROJECT_MATERIAL_REQUEST_SKU_INVALID');
      }
      if (!Number.isFinite(qty) || qty <= 0) {
        throw new ProjectsError('Each material request line requires a positive quantity.', 400, 'PROJECT_MATERIAL_REQUEST_QUANTITY_INVALID');
      }
      lineNos.add(lineNo);
      skus.add(sku);
      normalizedLines.push({
        lineNo,
        sku,
        quantity: qty,
        uom: String(rawLine.uom || 'EA').trim().toUpperCase() || 'EA',
        warehouseCode: String(rawLine.warehouseCode || 'MAIN').trim().toUpperCase() || 'MAIN',
        description: String(rawLine.description || '').trim(),
      });
    }
    const normalized = {
      projectId: cleanProjectId,
      wbsElementId: cleanWbsId,
      entityId: cleanEntityId,
      ledgerId: cleanLedgerId,
      requiredDate: cleanDate,
      description: String(description || '').trim(),
      lines: normalizedLines,
    };
    const requestHash = stableHash(normalized);
    const existing = db.prepare('SELECT * FROM project_material_requests WHERE idempotency_key = ?').get(cleanKey);
    if (existing) {
      if (existing.request_hash !== requestHash) {
        throw new ProjectsError('Idempotency-Key was already used for a different material request.', 409, 'PROJECT_MATERIAL_REQUEST_IDEMPOTENCY_CONFLICT');
      }
      return { request: mapMaterialRequest(existing), idempotentReplay: true };
    }
    const project = getProject(cleanProjectId);
    if (!project) throw new ProjectsError(`Project #${cleanProjectId} not found.`, 404, 'PROJECT_NOT_FOUND');
    assertProjectMutable(project);
    if (Number(project.ledgerId) !== cleanLedgerId) {
      throw new ProjectsError('Material request ledger does not match the project ledger.', 409, 'PROJECT_LEDGER_MISMATCH');
    }
    const wbs = getWbsElement(cleanWbsId);
    if (!wbs) throw new ProjectsError(`WBS element #${cleanWbsId} not found.`, 404, 'WBS_NOT_FOUND');
    if (Number(wbs.projectId) !== Number(project.id)) {
      throw new ProjectsError('WBS element does not belong to the project.', 422, 'WBS_PROJECT_MISMATCH');
    }
    if (wbs.capitalizationGateStatus === 'COMMISSIONED') {
      throw new ProjectsError('A commissioned WBS element cannot request material.', 409, 'WBS_COMMISSIONED_NOT_MUTABLE');
    }
    return withTransaction(db, () => {
      const now = utcNowIso();
      const info = db.prepare(`
        INSERT INTO project_material_requests (
          idempotency_key, request_hash, project_id, wbs_element_id, book_id, ledger_id,
          entity_id, project_code, wbs_code, required_date, description, payload_json,
          status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '{}', 'PENDING', ?, ?)
      `).run(
        cleanKey, requestHash, project.id, wbs.id, project.bookId, cleanLedgerId,
        cleanEntityId, project.projectCode, wbs.wbsCode, cleanDate, normalized.description, now, now
      );
      const requestId = Number(info.lastInsertRowid);
      for (const line of normalizedLines) {
        db.prepare(`
          INSERT INTO project_material_request_lines (
            request_id, line_no, sku, quantity, uom, warehouse_code, description
          ) VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(requestId, line.lineNo, line.sku, line.quantity, line.uom, line.warehouseCode, line.description);
      }
      const payload = {
        contractVersion: PROJECT_STOCK_MATERIAL_CONTRACT_VERSION,
        eventType: 'PROJECT_MATERIAL_REQUESTED',
        sourceSystem: 'entry.projects',
        idempotencyKey: cleanKey,
        entityId: cleanEntityId,
        bookId: project.bookId,
        ledgerId: cleanLedgerId,
        projectRequestId: requestId,
        projectId: Number(project.id),
        wbsElementId: Number(wbs.id),
        projectCode: project.projectCode,
        wbsCode: wbs.wbsCode,
        requiredDate: cleanDate,
        description: normalized.description,
        lines: normalizedLines,
      };
      const check = validateProjectMaterialRequestPayload(payload);
      if (!check.valid) {
        throw new ProjectsError(`Invalid project material request payload: ${check.errors.join(' ')}`, 422, 'PROJECT_MATERIAL_REQUEST_INVALID', { errors: check.errors });
      }
      db.prepare('UPDATE project_material_requests SET payload_json = ? WHERE id = ?').run(JSON.stringify(payload), requestId);
      return {
        request: mapMaterialRequest(db.prepare('SELECT * FROM project_material_requests WHERE id = ?').get(requestId)),
        idempotentReplay: false,
      };
    });
  }

  function listMaterialRequests({ projectId = null, status = '' } = {}) {
    const rows = db.prepare(`
      SELECT * FROM project_material_requests
      WHERE (? IS NULL OR project_id = ?)
        AND (? = '' OR status = ?)
      ORDER BY id DESC
    `).all(
      projectId === null || projectId === undefined ? null : Number(projectId),
      projectId === null || projectId === undefined ? null : Number(projectId),
      String(status || '').trim().toUpperCase(),
      String(status || '').trim().toUpperCase()
    );
    return rows.map(mapMaterialRequest);
  }

  async function dispatchMaterialRequests({
    stockBaseUrl,
    moduleGuid = null,
    tenantErpGuid = null,
    authHeaders = {},
    fetchImpl = globalThis.fetch,
    limit = 25,
    ledgerId = null,
    maxAttempts = 5,
  } = {}) {
    const cleanOrigin = assertTrustedServiceUrl(stockBaseUrl, { allowLoopback: true });
    const parsedPath = new URL(String(stockBaseUrl).trim()).pathname.replace(/\/+$/, '');
    const endpoint = `${cleanOrigin}${parsedPath}/api/v1/internal/project-material-requests`;
    const rows = db.prepare(`
      SELECT * FROM project_material_requests
      WHERE status IN ('PENDING', 'FAILED') AND attempts < ?
        AND (? IS NULL OR ledger_id = ?)
      ORDER BY id ASC LIMIT ?
    `).all(
      Number(maxAttempts),
      ledgerId === null || ledgerId === undefined ? null : Number(ledgerId),
      ledgerId === null || ledgerId === undefined ? null : Number(ledgerId),
      Number(limit)
    );
    let delivered = 0;
    let failed = 0;
    let rejected = 0;
    const results = [];
    for (const row of rows) {
      const cleanGuid = moduleGuid ? String(moduleGuid).trim().toLowerCase() : '';
      const hmacHeader = signModuleDispatchHeader({
        moduleKey: 'entry.projects',
        moduleGuid: cleanGuid,
        idempotencyKey: row.idempotency_key,
      });
      const securityEnvelope = signCrossModuleEnvelope({
        producerModule: 'entry.projects',
        producerGuid: cleanGuid,
        recipientModule: 'entry.stock',
        capability: 'stock:material_request:consume',
        idempotencyKey: row.idempotency_key,
        tenantErpGuid: String(tenantErpGuid || row.entity_id || 'default').trim().toLowerCase(),
        ledgerId: Number(row.ledger_id),
        transport: 'async',
      });
      try {
        const resp = await fetchImpl(endpoint, {
          method: 'POST',
          headers: {
            ...authHeaders,
            'Content-Type': 'application/json',
            'X-Requested-With': 'fetch',
            'Idempotency-Key': row.idempotency_key,
            'X-Entry-Module-Auth': hmacHeader,
            [CROSS_MODULE_ENVELOPE_HEADER]: securityEnvelope,
            ...(cleanGuid ? { 'X-Module-Guid': cleanGuid } : {}),
          },
          body: row.payload_json,
        });
        let body = null;
        try { body = await resp.json(); } catch { body = null; }
        const stockRequestId = Number(body?.stockRequest?.id || body?.stockRequestId);
        if (resp.ok && Number.isSafeInteger(stockRequestId) && stockRequestId > 0) {
          const now = utcNowIso();
          db.prepare(`
            UPDATE project_material_requests
            SET status = 'DELIVERED', stock_request_id = ?, attempts = attempts + 1,
                last_error = '', delivered_at = ?, updated_at = ?
            WHERE id = ?
          `).run(stockRequestId, now, now, Number(row.id));
          delivered += 1;
          results.push({ requestId: Number(row.id), status: 'DELIVERED', stockRequestId, idempotentReplay: Boolean(body?.idempotentReplay) });
        } else {
          const errMsg = String(body?.error?.message || body?.error || `HTTP ${resp.status}`).slice(0, 1000);
          const permanent = resp.status >= 400 && resp.status < 500 && resp.status !== 408 && resp.status !== 429;
          const nextStatus = permanent ? 'REJECTED' : 'FAILED';
          db.prepare(`
            UPDATE project_material_requests
            SET status = ?, attempts = attempts + 1, last_error = ?, updated_at = ?
            WHERE id = ?
          `).run(nextStatus, errMsg, utcNowIso(), Number(row.id));
          if (permanent) rejected += 1; else failed += 1;
          results.push({ requestId: Number(row.id), status: nextStatus, error: errMsg });
        }
      } catch (err) {
        const errMsg = String(err?.message || err).slice(0, 1000);
        db.prepare(`
          UPDATE project_material_requests
          SET status = 'FAILED', attempts = attempts + 1, last_error = ?, updated_at = ?
          WHERE id = ?
        `).run(errMsg, utcNowIso(), Number(row.id));
        failed += 1;
        results.push({ requestId: Number(row.id), status: 'FAILED', error: errMsg });
      }
    }
    return { processed: rows.length, delivered, failed, rejected, results };
  }

  function mapStockCostLink(row) {
    if (!row) return null;
    return {
      id: Number(row.id),
      sourceSystem: row.source_system,
      sourceAllocationId: row.source_allocation_id,
      sourceVersion: Number(row.source_version),
      eventType: row.event_type,
      sourceStockMovementId: Number(row.source_stock_movement_id),
      originalStockMovementId: row.original_stock_movement_id ? Number(row.original_stock_movement_id) : null,
      sourceStockRequestId: Number(row.source_stock_request_id),
      projectRequestId: Number(row.project_request_id),
      stockRequestLineId: Number(row.stock_request_line_id),
      projectId: Number(row.project_id),
      wbsElementId: Number(row.wbs_element_id),
      stockItemId: Number(row.stock_item_id),
      sku: row.sku,
      quantity: Number(row.quantity),
      unitCostCents: Number(row.unit_cost_cents),
      amountCents: Number(row.amount_cents),
      costingMethod: row.costing_method,
      warehouseCode: row.warehouse_code,
      bookId: row.book_id,
      ledgerId: Number(row.ledger_id),
      sourceBooksEventId: row.source_books_event_id,
      journalEntryId: Number(row.journal_entry_id),
      payloadHash: row.payload_hash,
      costEntryId: Number(row.cost_entry_id),
      outboxEventId: Number(row.outbox_event_id),
      status: row.status,
      reversalSourceAllocationId: row.reversal_source_allocation_id || null,
      reversalCostEntryId: row.reversal_cost_entry_id ? Number(row.reversal_cost_entry_id) : null,
      reversalOutboxEventId: row.reversal_outbox_event_id ? Number(row.reversal_outbox_event_id) : null,
      reversalReason: row.reversal_reason || '',
      reversedAt: row.reversed_at || null,
      createdAt: row.created_at,
    };
  }

  function receiveStockMaterialCost(input = {}) {
    const check = validateStockProjectMaterialCostPayload(input);
    if (!check.valid) {
      throw new ProjectsError(`Invalid Stock material cost payload: ${check.errors.join(' ')}`, 422, 'PROJECT_STOCK_COST_CONTRACT_INVALID', { errors: check.errors });
    }
    const eventType = String(input.eventType);
    const movementId = Number(input.stockMovementId);
    const cleanAllocationId = String(input.sourceAllocationId || (eventType === 'STOCK_PROJECT_MATERIAL_ISSUED' ? `stock_issue_${movementId}` : `stock_return_${movementId}`)).trim();
    const cleanProjectId = Number(input.projectId);
    const cleanWbsId = Number(input.wbsElementId);
    const cleanLedgerId = Number(input.ledgerId);
    const cleanBookId = String(input.bookId || '').trim();
    const cleanSku = String(input.sku || '').trim().toUpperCase();
    const cleanQuantity = Number(input.quantity);
    const cleanUnitCostCents = Number(input.unitCostCents);
    const cleanAmountCents = Number(input.amountCents);
    const cleanCostingMethod = String(input.costingMethod || '').trim().toLowerCase();
    const cleanCurrencyValue = cleanCurrency(input.currency || 'AUD');
    const cleanEffectiveDate = cleanDateOnly(input.effectiveDate);
    const cleanSourceAllocationId = cleanAllocationId;
    const cleanOriginalMovementId = input.originalMovementId == null ? null : Number(input.originalMovementId);
    const cleanReason = String(input.reason || '').trim();
    const requestHash = stableHash({
      eventType,
      sourceSystem: 'entry.stock',
      sourceAllocationId: cleanSourceAllocationId,
      sourceVersion: 1,
      projectRequestId: Number(input.projectRequestId),
      stockRequestId: Number(input.stockRequestId),
      projectId: cleanProjectId,
      wbsElementId: cleanWbsId,
      stockMovementId: movementId,
      originalMovementId: cleanOriginalMovementId,
      stockItemId: Number(input.stockItemId),
      sku: cleanSku,
      quantity: cleanQuantity,
      unitCostCents: cleanUnitCostCents,
      amountCents: cleanAmountCents,
      costingMethod: cleanCostingMethod,
      warehouseCode: String(input.warehouseCode || '').trim().toUpperCase(),
      bookId: cleanBookId,
      ledgerId: cleanLedgerId,
      sourceBooksEventId: String(input.sourceBooksEventId),
      journalEntryId: Number(input.journalEntryId),
      currency: cleanCurrencyValue,
      effectiveDate: cleanEffectiveDate,
      reason: cleanReason,
    });
    const existing = db.prepare(
      "SELECT * FROM project_stock_cost_links WHERE source_system = 'entry.stock' AND source_allocation_id = ?"
    ).get(cleanSourceAllocationId);
    if (existing) {
      if (existing.payload_hash !== requestHash) {
        throw new ProjectsError('Stock material cost was already received with a different payload.', 409, 'PROJECT_STOCK_COST_IDEMPOTENCY_CONFLICT');
      }
      return {
        link: mapStockCostLink(existing),
        costEntryId: Number(existing.cost_entry_id),
        reversalCostEntryId: existing.event_type === 'STOCK_PROJECT_MATERIAL_RETURNED' ? Number(existing.cost_entry_id) : null,
        outboxEvent: { outboxEventId: Number(existing.outbox_event_id), idempotencyKey: `entry.stock:${cleanSourceAllocationId}` },
        idempotentReplay: true,
      };
    }
    if (eventType === 'STOCK_PROJECT_MATERIAL_RETURNED') {
      if (!Number.isSafeInteger(cleanOriginalMovementId) || cleanOriginalMovementId <= 0) {
        throw new ProjectsError('A returned Stock material cost requires originalMovementId.', 400, 'PROJECT_STOCK_COST_ORIGINAL_REQUIRED');
      }
      const original = db.prepare(
        "SELECT * FROM project_stock_cost_links WHERE source_system = 'entry.stock' AND source_allocation_id = ?"
      ).get(`stock_issue_${cleanOriginalMovementId}`);
      if (!original) {
        throw new ProjectsError(`Original Stock material cost for movement #${cleanOriginalMovementId} not found.`, 404, 'PROJECT_STOCK_COST_LINK_NOT_FOUND');
      }
      if (original.status === 'REVERSED') {
        return {
          link: mapStockCostLink(original),
          costEntryId: Number(original.cost_entry_id),
          reversalCostEntryId: original.reversal_cost_entry_id ? Number(original.reversal_cost_entry_id) : null,
          outboxEvent: original.reversal_outbox_event_id
            ? { outboxEventId: Number(original.reversal_outbox_event_id), idempotencyKey: `entry.stock:${original.reversal_source_allocation_id}` }
            : null,
          idempotentReplay: true,
        };
      }
      if (
        Number(original.project_id) !== cleanProjectId ||
        Number(original.wbs_element_id) !== cleanWbsId ||
        Number(original.stock_item_id) !== Number(input.stockItemId) ||
        original.sku !== cleanSku ||
        Math.abs(Number(original.quantity) - cleanQuantity) > 1e-9 ||
        Number(original.amount_cents) !== cleanAmountCents
      ) {
        throw new ProjectsError('Stock material return does not match the original cost allocation.', 422, 'PROJECT_STOCK_COST_REVERSAL_MISMATCH');
      }
      const originalOutbox = db.prepare('SELECT * FROM project_events_outbox WHERE id = ?').get(Number(original.outbox_event_id));
      if (!originalOutbox) {
        throw new ProjectsError('Original Stock material cost outbox event was not found.', 404, 'PROJECT_STOCK_COST_ORIGINAL_EVENT_NOT_FOUND');
      }
      return withTransaction(db, () => {
        const reversalResult = recordCostEntry({
          projectId: Number(original.project_id),
          wbsElementId: Number(original.wbs_element_id),
          costType: 'M',
          effectiveDate: cleanEffectiveDate,
          amountCents: Number(original.amount_cents),
          isAbnormalRework: false,
          description: `Stock material return: ${cleanReason}`,
          ledgerId: Number(original.ledger_id),
          actor: input.actor || null,
          idempotencyKey: `entry.stock:${cleanSourceAllocationId}`,
          currency: cleanCurrencyValue,
          sourceModuleKey: 'entry.stock',
          sourceRecordRef: `stock_inventory_movements:${movementId}`,
          sourceBooksEventId: String(input.sourceBooksEventId),
          allocationRevision: 2,
          correctionOfEventId: originalOutbox.idempotency_key,
          correctionSequence: 1,
          isReversal: true,
        });
        const reversalOutboxId = Number(reversalResult?.outboxEvent?.outboxEventId);
        if (!Number.isSafeInteger(reversalOutboxId) || reversalOutboxId <= 0) {
          throw new ProjectsError('Projects did not create a Stock material reversal outbox event.', 500, 'PROJECT_STOCK_COST_OUTBOX_MISSING');
        }
        db.prepare(`
          UPDATE project_cost_entries SET reversed_by_cost_entry_id = ? WHERE id = ? AND reversed_by_cost_entry_id IS NULL
        `).run(Number(reversalResult.costEntryId), Number(original.cost_entry_id));
        const now = utcNowIso();
        const linkInfo = db.prepare(`
          INSERT INTO project_stock_cost_links (
            source_system, source_allocation_id, source_version, event_type,
            source_stock_movement_id, original_stock_movement_id, source_stock_request_id,
            project_request_id, stock_request_line_id, project_id, wbs_element_id,
            stock_item_id, sku, quantity, unit_cost_cents, amount_cents, costing_method,
            warehouse_code, book_id, ledger_id, source_books_event_id, journal_entry_id,
            payload_hash, cost_entry_id, outbox_event_id, status
          ) VALUES ('entry.stock', ?, 1, 'STOCK_PROJECT_MATERIAL_RETURNED', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE')
        `).run(
          cleanSourceAllocationId, movementId, cleanOriginalMovementId, Number(original.source_stock_request_id),
          Number(original.project_request_id), Number(original.stock_request_line_id), Number(original.project_id),
          Number(original.wbs_element_id), Number(original.stock_item_id), cleanSku, cleanQuantity,
          cleanUnitCostCents, cleanAmountCents, cleanCostingMethod, String(input.warehouseCode || '').trim().toUpperCase(),
          cleanBookId, cleanLedgerId, String(input.sourceBooksEventId), Number(input.journalEntryId),
          requestHash, Number(reversalResult.costEntryId), reversalOutboxId
        );
        db.prepare(`
          UPDATE project_stock_cost_links
          SET status = 'REVERSED', reversal_source_allocation_id = ?, reversal_cost_entry_id = ?,
              reversal_outbox_event_id = ?, reversal_reason = ?, reversed_at = ?
          WHERE id = ? AND status = 'ACTIVE'
        `).run(cleanSourceAllocationId, Number(reversalResult.costEntryId), reversalOutboxId, cleanReason, now, Number(original.id));
        const returnLink = db.prepare('SELECT * FROM project_stock_cost_links WHERE id = ?').get(Number(linkInfo.lastInsertRowid));
        return {
          link: mapStockCostLink(returnLink),
          costEntryId: Number(reversalResult.costEntryId),
          reversalCostEntryId: Number(reversalResult.costEntryId),
          outboxEvent: reversalResult.outboxEvent,
          idempotentReplay: Boolean(reversalResult.idempotentReplay),
        };
      });
    }
    const project = getProject(cleanProjectId);
    if (!project) throw new ProjectsError(`Project #${cleanProjectId} not found.`, 404, 'PROJECT_NOT_FOUND');
    assertProjectMutable(project);
    if (String(project.bookId) !== cleanBookId) {
      throw new ProjectsError('Stock material book does not match the project book.', 409, 'PROJECT_BOOK_MISMATCH');
    }
    if (Number(project.ledgerId) !== cleanLedgerId) {
      throw new ProjectsError('Stock material ledger does not match the project ledger.', 409, 'PROJECT_LEDGER_MISMATCH');
    }
    const wbs = getWbsElement(cleanWbsId);
    if (!wbs) throw new ProjectsError(`WBS element #${cleanWbsId} not found.`, 404, 'WBS_NOT_FOUND');
    if (Number(wbs.projectId) !== Number(project.id)) {
      throw new ProjectsError('WBS element does not belong to the project.', 422, 'WBS_PROJECT_MISMATCH');
    }
    if (wbs.capitalizationGateStatus === 'COMMISSIONED') {
      throw new ProjectsError('A commissioned WBS element cannot receive Stock material costs.', 409, 'WBS_COMMISSIONED_NOT_MUTABLE');
    }
    if (wbs.costTreatment === 'CAPITALIZE_TO_CIP' && wbs.capitalizationGateStatus !== 'GATE_APPROVED_CAPEX') {
      throw new ProjectsError('CAPITALIZE_TO_CIP WBS requires an approved CapEx gate.', 422, 'WBS_CAPEX_GATE_NOT_APPROVED');
    }
    return withTransaction(db, () => {
      const costResult = recordCostEntry({
        projectId: Number(project.id),
        wbsElementId: Number(wbs.id),
        costType: 'M',
        effectiveDate: cleanEffectiveDate,
        amountCents: cleanAmountCents,
        isAbnormalRework: false,
        description: String(input.description || `Stock material ${cleanSku} qty ${cleanQuantity} (movement #${movementId})`),
        ledgerId: cleanLedgerId,
        actor: input.actor || null,
        idempotencyKey: `entry.stock:${cleanSourceAllocationId}`,
        currency: cleanCurrencyValue,
        sourceModuleKey: 'entry.stock',
        sourceRecordRef: `stock_inventory_movements:${movementId}`,
        sourceBooksEventId: String(input.sourceBooksEventId),
        allocationRevision: 1,
      });
      const outboxEventId = Number(costResult?.outboxEvent?.outboxEventId);
      if (!Number.isSafeInteger(outboxEventId) || outboxEventId <= 0) {
        throw new ProjectsError('Projects did not create a Stock material cost outbox event.', 500, 'PROJECT_STOCK_COST_OUTBOX_MISSING');
      }
      const info = db.prepare(`
        INSERT INTO project_stock_cost_links (
          source_system, source_allocation_id, source_version, event_type,
          source_stock_movement_id, original_stock_movement_id, source_stock_request_id,
          project_request_id, stock_request_line_id, project_id, wbs_element_id,
          stock_item_id, sku, quantity, unit_cost_cents, amount_cents, costing_method,
          warehouse_code, book_id, ledger_id, source_books_event_id, journal_entry_id,
          payload_hash, cost_entry_id, outbox_event_id, status
        ) VALUES ('entry.stock', ?, 1, 'STOCK_PROJECT_MATERIAL_ISSUED', ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE')
      `).run(
        cleanSourceAllocationId, movementId, Number(input.stockRequestId), Number(input.projectRequestId),
        Number(input.stockRequestLineId || 0), Number(project.id), Number(wbs.id), Number(input.stockItemId),
        cleanSku, cleanQuantity, cleanUnitCostCents, cleanAmountCents, cleanCostingMethod,
        String(input.warehouseCode || '').trim().toUpperCase(), cleanBookId, cleanLedgerId,
        String(input.sourceBooksEventId), Number(input.journalEntryId), requestHash,
        Number(costResult.costEntryId), outboxEventId
      );
      const linkRow = db.prepare('SELECT * FROM project_stock_cost_links WHERE id = ?').get(Number(info.lastInsertRowid));
      return {
        link: mapStockCostLink(linkRow),
        costEntryId: Number(costResult.costEntryId),
        effectiveTreatment: costResult.effectiveTreatment,
        outboxEvent: costResult.outboxEvent,
        idempotentReplay: Boolean(costResult.idempotentReplay),
      };
    });
  }

  return {
    listProjects,
    listOutboxEvents,
    getControlBalanceReconciliation,
    getProject,
    createProject,
    amendProject,
    createWbsElement,
    amendWbsElement,
    getWbsElement,
    getProjectStatusHistory,
    transitionProjectStatus,
    approveCapitalizationGate,
    recordCostEntry,
    accumulateBillableWip,
    releaseBillableWip,
    revaluePercentageOfCompletion,
    computeProjectEvmAndPoc,
    dispatchProjectsOutbox,
    getCipCommissioning,
    listCipCommissionings,
    requestCipCommissioning,
    approveCipCommissioning,
    rejectCipCommissioning,
    dispatchCipCommissionings,
    receiveSupplierInvoiceCost,
    reverseSupplierInvoiceCost,
    mapSupplierCostLink,
    createMaterialRequest,
    listMaterialRequests,
    dispatchMaterialRequests,
    receiveStockMaterialCost,
    mapStockCostLink,
  };
}
