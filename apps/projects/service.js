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

  function getControlBalanceReconciliation({ asOfDate, moduleGuid = null } = {}) {
    const cleanDate = String(asOfDate || new Date().toISOString().slice(0, 10)).slice(0, 10);
    const row = db
      .prepare('SELECT COALESCE(SUM(amount_cents), 0) AS wip, COUNT(DISTINCT project_id) AS cnt FROM project_cost_entries WHERE effective_date <= ?')
      .get(cleanDate);
    const pendRow = db
      .prepare("SELECT COUNT(*) AS cnt FROM project_events_outbox WHERE status IN ('pending', 'failed') AND effective_date <= ?")
      .get(cleanDate);
    const wipCents = Number(row?.wip || 0);
    return {
      asOfDate: cleanDate,
      moduleKey: 'entry.projects',
      moduleGuid,
      balances: [
        {
          controlAccountRole: 'PROJECT_WIP',
          subledgerBalanceCents: wipCents,
          subledgerBalance: Number((wipCents / 100).toFixed(2)),
          activeContractCount: Number(row?.cnt || 0),
          pendingOutboxCount: Number(pendRow?.cnt || 0),
          pendingOutboxNetCents: 0,
          pendingOutboxNetAmount: 0,
        },
      ],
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
  } = {}) {
    const project = getProject(projectId);
    if (!project) throw new ProjectsError(`Project #${projectId} not found.`, 404, 'PROJECT_NOT_FOUND');
    const wbs = getWbsElement(wbsElementId);
    if (!wbs || wbs.projectId !== project.id) {
      throw new ProjectsError(`WBS element #${wbsElementId} not found on project #${projectId}.`, 404, 'WBS_NOT_FOUND');
    }
    const amt = Math.round(Number(amountCents || 0));
    if (amt <= 0) throw new ProjectsError('Cost amountCents must be positive.', 400, 'INVALID_AMOUNT');

    // Abnormal rework/spoilage is NEVER buried inside CIP asset book value
    const effectiveTreatment = isAbnormalRework ? 'EXPENSE_IMMEDIATE' : wbs.costTreatment;
    const cleanDate = String(effectiveDate).slice(0, 10);

    return withTransaction(db, () => {
      const info = db
        .prepare(`
          INSERT INTO project_cost_entries (
            project_id, wbs_element_id, cost_type, effective_date, amount_cents,
            is_abnormal_rework, effective_treatment, description
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          project.id,
          wbs.id,
          String(costType || 'M').toUpperCase(),
          cleanDate,
          amt,
          isAbnormalRework ? 1 : 0,
          effectiveTreatment,
          String(description || '')
        );
      const entryId = Number(info.lastInsertRowid);

      let outboxEvent = null;
      if (emitOutbox) {
        const idem = `prj_cost_${project.id}_${entryId}_${crypto.randomBytes(3).toString('hex')}`;
        const oInfo = db
          .prepare(`
            INSERT INTO project_events_outbox (
              idempotency_key, event_type, project_id, entity_id, ledger_id,
              effective_date, external_ref, description, payload_json
            ) VALUES (?, 'PROJECT_COST_ALLOCATED', ?, ?, ?, ?, ?, ?, ?)
          `)
          .run(
            idem,
            project.id,
            project.bookId,
            Number(ledgerId),
            cleanDate,
            `${project.projectCode}/${wbs.wbsCode}`,
            description || `Job cost [${effectiveTreatment}] on ${project.projectCode}`,
            JSON.stringify({
              projectId: project.id,
              wbsElementId: wbs.id,
              costEntryId: entryId,
              costType: String(costType).toUpperCase(),
              effectiveTreatment,
              amountCents: amt,
            })
          );
        outboxEvent = { outboxEventId: Number(oInfo.lastInsertRowid), idempotencyKey: idem };
        attachOutboxProvenance(db, 'project_events_outbox', outboxEvent.outboxEventId, actor, {
          sourceActionRef: 'projects.cost_entry.record',
          sourceRecordRef: `project_cost_entries:${entryId}`,
          sourceEventRef: `project_events_outbox:${outboxEvent.outboxEventId}`,
          fallbackSystemActorId: 'system:projects.internal',
        });
      }

      return {
        costEntryId: entryId,
        effectiveTreatment,
        amountCents: amt,
        outboxEvent,
      };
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
    computeProjectEvmAndPoc,
    dispatchProjectsOutbox,
  };
}
