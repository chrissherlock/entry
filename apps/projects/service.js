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

  function getControlBalanceReconciliation({ asOfDate, ledgerId = null, entityId = null, moduleGuid = null } = {}) {
    const cleanDate = String(asOfDate || new Date().toISOString().slice(0, 10)).slice(0, 10);
    const cleanLedgerId = Number(ledgerId);
    const clauses = ['o.effective_date <= ?'];
    const params = [cleanDate];
    if (Number.isSafeInteger(cleanLedgerId) && cleanLedgerId > 0) {
      clauses.push('o.ledger_id = ?');
      params.push(cleanLedgerId);
    }
    if (entityId) {
      clauses.push('p.book_id = ?');
      params.push(String(entityId).trim());
    }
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
          add('PROJECT_WIP', amount, row.status, row.projectId);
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
      ledgerId: Number.isSafeInteger(cleanLedgerId) && cleanLedgerId > 0 ? cleanLedgerId : null,
      entityId: entityId ? String(entityId).trim() : null,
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
                 budget_total_cents AS budgetTotalCents, status, linked_asset_id AS linkedAssetId
          FROM projects WHERE id = ?
        `)
        .get(Number(id)) || null
    );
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
  } = {}) {
    if (!String(name || '').trim()) throw new ProjectsError('Project name is required.', 400, 'PROJECT_NAME_REQUIRED');
    const code = String(projectCode || `PRJ-${crypto.randomBytes(3).toString('hex').toUpperCase()}`).trim();
    const info = db
      .prepare(`
        INSERT INTO projects (
          book_id, project_code, name, profile_type, accounting_track,
          revenue_method, contract_value_cents, budget_total_cents
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        String(bookId),
        code,
        String(name).trim(),
        String(profileType).toUpperCase(),
        String(accountingTrack).toUpperCase(),
        String(revenueMethod).toUpperCase(),
        Math.max(0, Math.round(Number(contractValueCents || 0))),
        Math.max(0, Math.round(Number(budgetTotalCents || 0)))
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
  } = {}) {
    const project = getProject(projectId);
    if (!project) throw new ProjectsError(`Project #${projectId} not found.`, 404, 'PROJECT_NOT_FOUND');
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
          correction_of_event_id, correction_sequence
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        project.id, wbs.id, cleanCostType, cleanDate, amt,
        isAbnormalRework ? 1 : 0, effectiveTreatment, String(description || ''),
        cleanCurrencyValue, v2 ? String(sourceModuleKey) : 'entry.books', v2 ? String(sourceRecordRef) : `project_cost_entries:${project.id}`,
        v2 ? String(sourceBooksEventId) : '', v2 ? cleanIdem : '', Number(allocationRevision) || 1,
        v2 ? cleanIdem : null, requestHash, correctionOfEventId || null, Number(correctionSequence) || 0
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
      db.prepare('SELECT COALESCE(SUM(amount_cents), 0) AS s FROM project_cost_entries WHERE project_id = ?').get(project.id).s
    );
    const cipCostCents = Number(
      db
        .prepare("SELECT COALESCE(SUM(amount_cents), 0) AS s FROM project_cost_entries WHERE project_id = ? AND effective_treatment = 'CAPITALIZE_TO_CIP'")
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

  return {
    listProjects,
    listOutboxEvents,
    getControlBalanceReconciliation,
    getProject,
    createProject,
    createWbsElement,
    getWbsElement,
    approveCapitalizationGate,
    recordCostEntry,
    accumulateBillableWip,
    releaseBillableWip,
    revaluePercentageOfCompletion,
    computeProjectEvmAndPoc,
    dispatchProjectsOutbox,
  };
}
