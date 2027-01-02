/**
 * Standalone `erp.leasing` Domain Service (`apps/leasing/service.js`).
 *
 * Manages generic LESSOR & LESSEE contracts (single & master leases), assets,
 * schedules, casualty/termination values, and atomic local transactional outbox
 * event enqueueing inside `withTransaction`.
 */

import crypto from 'node:crypto';
import { HttpError, withTransaction, utcNowIso  } from '../../packages/shared-runtime/index.js';
import { attachOutboxProvenance } from '../../packages/shared-outbox/index.js';
import { assertNoLegacyCallerProtectedFields, assertValidLeasingProducerEvent } from './event-contract.js';
import { resolveCanonicalLedgerEventType } from '../../src/models/shared/books-ledger-event-types.js';
/**
 * Create the standalone `erp.leasing` domain service bound to a leasing SQLite database.
 *
 * @param {import('node:sqlite').DatabaseSync} db - Leasing module SQLite database handle.
 * @returns {Record<string, Function>} Leasing service API (contracts, assets, schedules, events, and outbox enqueueing).
 * @throws {HttpError} When contract, schedule, or accounting-event invariants fail.
 */
export function createLeasingService(db) {
  function mapContract(row) {
    if (!row) return null;
    const assets = db
      .prepare(`
        SELECT id, contract_id AS contractId, asset_tag AS assetTag, description,
               serial_number AS serialNumber, location, unit_cost_cents AS unitCostCents,
               quantity, soft_costs_cents AS softCostsCents, delivery_date AS deliveryDate,
               acceptance_date AS acceptanceDate, ownership_marking AS ownershipMarking,
               waiver_ref AS waiverRef, lien_filing_ref AS lienFilingRef, status, created_at AS createdAt
        FROM lease_assets WHERE contract_id = ? ORDER BY id ASC
      `)
      .all(row.id);

    const schedules = db
      .prepare(`
        SELECT id, contract_id AS contractId, asset_id AS assetId, effective_from AS effectiveFrom,
               effective_to AS effectiveTo, frequency, timing, payment_structure AS paymentStructure,
               amount_cents AS amountCents, rate_adjustment_clause AS rateAdjustmentClause,
               tax_adjustment_clause AS taxAdjustmentClause, grace_period_days AS gracePeriodDays,
               late_fee_pct AS lateFeePct, novated_pre_tax_cents AS novatedPreTaxCents,
               novated_post_tax_cents AS novatedPostTaxCents, fbt_treatment AS fbtTreatment
        FROM lease_schedules WHERE contract_id = ? ORDER BY effective_from ASC, id ASC
      `)
      .all(row.id);

    const lossSchedules = db
      .prepare(`
        SELECT id, contract_id AS contractId, period_number AS periodNumber,
               effective_date AS effectiveDate,
               stipulated_loss_value_cents AS stipulatedLossValueCents,
               termination_value_cents AS terminationValueCents,
               insurance_offset_cents AS insuranceOffsetCents
        FROM lease_loss_schedules WHERE contract_id = ? ORDER BY period_number ASC, id ASC
      `)
      .all(row.id);

    return {
      ...row,
      id: Number(row.id),
      ledgerId: Number(row.ledgerId),
      isMasterLease: Boolean(row.isMasterLease),
      rofrEnabled: Boolean(row.rofrEnabled),
      subleaseAllowed: Boolean(row.subleaseAllowed),
      periodicPaymentCents: Number(row.periodicPaymentCents || 0),
      paymentFrequency: row.paymentFrequency || 'monthly',
      annualRateBps: Number(row.annualRateBps || 0),
      principalCents: Number(row.principalCents || 0),
      taxTreatment: row.taxTreatment || 'NONE',
      debitAccountId: row.debitAccountId ? Number(row.debitAccountId) : null,
      creditAccountId: row.creditAccountId ? Number(row.creditAccountId) : null,
      assets,
      schedules,
      lossSchedules,
    };
  }

  const CONTRACT_SELECT = `
    SELECT id, entity_id AS entityId, ledger_id AS ledgerId, role, lease_type AS leaseType,
           is_master_lease AS isMasterLease, parent_master_id AS parentMasterId,
           contract_number AS contractNumber, title, counterparty_name AS counterpartyName,
           status, currency, interim_start_date AS interimStartDate,
           primary_start_date AS primaryStartDate, maturity_date AS maturityDate,
           commitment_fee_cents AS commitmentFeeCents,
           nonutilization_fee_cents AS nonutilizationFeeCents,
           purchase_option_type AS purchaseOptionType,
           purchase_option_cents AS purchaseOptionCents,
           renewal_option_notes AS renewalOptionNotes, rofr_enabled AS rofrEnabled,
           upgrade_rights_notes AS upgradeRightsNotes, sublease_allowed AS subleaseAllowed,
           lessor_put_notes AS lessorPutNotes, default_remedies_notes AS defaultRemediesNotes,
           periodic_payment_cents AS periodicPaymentCents,
           payment_frequency AS paymentFrequency,
           annual_rate_bps AS annualRateBps,
           principal_cents AS principalCents,
           tax_treatment AS taxTreatment,
           debit_account_id AS debitAccountId,
           credit_account_id AS creditAccountId,
           created_at AS createdAt, updated_at AS updatedAt
    FROM lease_contracts
  `;

  function getContract(id) {
    const row = db.prepare(`${CONTRACT_SELECT} WHERE id = ?`).get(Number(id));
    if (!row) throw new HttpError(`Lease contract #${id} not found.`, 404);
    return mapContract(row);
  }

  function listContracts({ entityId = null, ledgerId = null } = {}) {
    const clauses = [];
    const params = [];
    if (entityId) {
      clauses.push('entity_id = ?');
      params.push(String(entityId));
    }
    if (ledgerId) {
      clauses.push('ledger_id = ?');
      params.push(Number(ledgerId));
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = db.prepare(`${CONTRACT_SELECT} ${where} ORDER BY id DESC`).all(...params);
    return rows.map(mapContract);
  }

  function createContract(body = {}) {
    const title = String(body.title || '').trim();
    if (!title) throw new HttpError('Contract title is required.', 400);
    const role = String(body.role || 'LESSEE').toUpperCase();
    if (!['LESSOR', 'LESSEE'].includes(role)) {
      throw new HttpError('role must be LESSOR or LESSEE.', 400);
    }
    const leaseType = String(body.leaseType || 'finance').toLowerCase();
    if (!['finance', 'operating', 'service', 'novated'].includes(leaseType)) {
      throw new HttpError('leaseType must be finance, operating, service, or novated.', 400);
    }
    const periodicPaymentCents = Math.max(0, Math.round(Number(body.periodicPaymentCents || 0)));
    const paymentFrequency = ['weekly', 'fortnightly', 'monthly', 'quarterly', 'annually'].includes(
      String(body.paymentFrequency || 'monthly').toLowerCase()
    )
      ? String(body.paymentFrequency || 'monthly').toLowerCase()
      : 'monthly';
    const annualRateBps = Math.max(0, Math.round(Number(body.annualRateBps || 0)));
    const principalCents = Math.max(0, Math.round(Number(body.principalCents || 0)));
    const taxTreatment = String(body.taxTreatment || 'NONE').toUpperCase();
    const debitAccountId = body.debitAccountId ? Number(body.debitAccountId) : null;
    const creditAccountId = body.creditAccountId ? Number(body.creditAccountId) : null;
    const now = utcNowIso();
    const id = withTransaction(db, () => {
      const info = db
        .prepare(`
          INSERT INTO lease_contracts (
            entity_id, ledger_id, role, lease_type, is_master_lease, parent_master_id,
            contract_number, title, counterparty_name, status, currency,
            interim_start_date, primary_start_date, maturity_date,
            commitment_fee_cents, nonutilization_fee_cents,
            purchase_option_type, purchase_option_cents,
            renewal_option_notes, rofr_enabled, upgrade_rights_notes,
            sublease_allowed, lessor_put_notes, default_remedies_notes,
            periodic_payment_cents, payment_frequency, annual_rate_bps,
            principal_cents, tax_treatment, debit_account_id, credit_account_id,
            created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          String(body.entityId || 'default'),
          Number(body.ledgerId || 1),
          role,
          leaseType,
          body.isMasterLease ? 1 : 0,
          body.parentMasterId ? Number(body.parentMasterId) : null,
          String(body.contractNumber || '').trim(),
          title,
          String(body.counterpartyName || '').trim(),
          String(body.currency || 'AUD').trim().toUpperCase(),
          body.interimStartDate || null,
          body.primaryStartDate || null,
          body.maturityDate || null,
          Number(body.commitmentFeeCents || 0),
          Number(body.nonutilizationFeeCents || 0),
          body.purchaseOptionType || 'none',
          Number(body.purchaseOptionCents || 0),
          String(body.renewalOptionNotes || ''),
          body.rofrEnabled ? 1 : 0,
          String(body.upgradeRightsNotes || ''),
          body.subleaseAllowed ? 1 : 0,
          String(body.lessorPutNotes || ''),
          String(body.defaultRemediesNotes || ''),
          periodicPaymentCents,
          paymentFrequency,
          annualRateBps,
          principalCents,
          taxTreatment,
          debitAccountId,
          creditAccountId,
          now,
          now
        );
      const newId = Number(info.lastInsertRowid);
      if (periodicPaymentCents > 0) {
        db.prepare(`
          INSERT INTO lease_schedules (
            contract_id, effective_from, effective_to, frequency, timing,
            payment_structure, amount_cents
          ) VALUES (?, ?, ?, ?, 'advance', 'level', ?)
        `).run(
          newId,
          body.primaryStartDate || now.slice(0, 10),
          body.maturityDate || null,
          paymentFrequency,
          periodicPaymentCents
        );
      }
      return newId;
    });
    return getContract(id);
  }

  function updateContract(contractId, body = {}) {
    const existing = getContract(contractId);
    const title = body.title !== undefined ? String(body.title || '').trim() : existing.title;
    if (!title) throw new HttpError('Contract title is required.', 400);
    const role = body.role !== undefined ? String(body.role).toUpperCase() : existing.role;
    if (!['LESSOR', 'LESSEE'].includes(role)) throw new HttpError('role must be LESSOR or LESSEE.', 400);
    const leaseType = body.leaseType !== undefined ? String(body.leaseType).toLowerCase() : existing.leaseType;
    if (!['finance', 'operating', 'service', 'novated'].includes(leaseType)) {
      throw new HttpError('leaseType must be finance, operating, service, or novated.', 400);
    }
    const periodicPaymentCents =
      body.periodicPaymentCents !== undefined
        ? Math.max(0, Math.round(Number(body.periodicPaymentCents || 0)))
        : existing.periodicPaymentCents;
    const paymentFrequency =
      body.paymentFrequency !== undefined
        ? String(body.paymentFrequency || 'monthly').toLowerCase()
        : existing.paymentFrequency;
    const annualRateBps =
      body.annualRateBps !== undefined
        ? Math.max(0, Math.round(Number(body.annualRateBps || 0)))
        : existing.annualRateBps;
    const principalCents =
      body.principalCents !== undefined
        ? Math.max(0, Math.round(Number(body.principalCents || 0)))
        : existing.principalCents;
    const taxTreatment =
      body.taxTreatment !== undefined
        ? String(body.taxTreatment || 'NONE').toUpperCase()
        : existing.taxTreatment;
    const debitAccountId =
      body.debitAccountId !== undefined
        ? body.debitAccountId
          ? Number(body.debitAccountId)
          : null
        : existing.debitAccountId;
    const creditAccountId =
      body.creditAccountId !== undefined
        ? body.creditAccountId
          ? Number(body.creditAccountId)
          : null
        : existing.creditAccountId;

    withTransaction(db, () => {
      db.prepare(`
        UPDATE lease_contracts
        SET title = ?, contract_number = ?, counterparty_name = ?, role = ?, lease_type = ?,
            primary_start_date = ?, maturity_date = ?, purchase_option_type = ?,
            periodic_payment_cents = ?, payment_frequency = ?, annual_rate_bps = ?,
            principal_cents = ?, tax_treatment = ?, debit_account_id = ?, credit_account_id = ?,
            updated_at = ?
        WHERE id = ?
      `).run(
        title,
        body.contractNumber !== undefined ? String(body.contractNumber || '').trim() : existing.contractNumber,
        body.counterpartyName !== undefined ? String(body.counterpartyName || '').trim() : existing.counterpartyName,
        role,
        leaseType,
        body.primaryStartDate !== undefined ? body.primaryStartDate || null : existing.primaryStartDate,
        body.maturityDate !== undefined ? body.maturityDate || null : existing.maturityDate,
        body.purchaseOptionType !== undefined ? body.purchaseOptionType || 'none' : existing.purchaseOptionType,
        periodicPaymentCents,
        paymentFrequency,
        annualRateBps,
        principalCents,
        taxTreatment,
        debitAccountId,
        creditAccountId,
        utcNowIso(),
        existing.id
      );
    });
    return getContract(existing.id);
  }

  function listContractEvents(contractId) {
    const contract = getContract(contractId);
    const rows = db
      .prepare(`
        SELECT id, idempotency_key AS idempotencyKey, contract_id AS contractId,
               event_type AS eventType, effective_date AS effectiveDate,
               external_ref AS externalRef, description, payload_json AS payloadJson,
               status, attempts, last_error AS lastError,
               journal_entry_id AS journalEntryId, ledger_event_id AS ledgerEventId, request_id AS requestId,
               reversed_by_outbox_id AS reversedByOutboxId,
               posted_at AS postedAt, created_at AS createdAt
        FROM outbox_events
        WHERE contract_id = ?
        ORDER BY id DESC
      `)
      .all(contract.id);
    return rows.map((r) => {
      let payload = {};
      try { payload = JSON.parse(r.payloadJson || '{}'); } catch { /* ignore */ }
      return {
        ...r,
        id: Number(r.id),
        journalEntryId: r.journalEntryId ? Number(r.journalEntryId) : null,
        ledgerEventId: r.ledgerEventId ? Number(r.ledgerEventId) : null,
        reversedByOutboxId: r.reversedByOutboxId ? Number(r.reversedByOutboxId) : null,
        amountCents: Number(payload.amountCents || 0),
        payload,
      };
    });
  }

  function markOutboxReversed(outboxId, reversalOutboxId) {
    db.prepare('UPDATE outbox_events SET reversed_by_outbox_id = ? WHERE id = ?').run(
      Number(reversalOutboxId),
      Number(outboxId)
    );
  }

  function addAsset(contractId, body = {}) {
    const contract = getContract(contractId);
    const description = String(body.description || '').trim();
    if (!description) throw new HttpError('Asset description is required.', 400);
    withTransaction(db, () => {
      db.prepare(`
        INSERT INTO lease_assets (
          contract_id, asset_tag, description, serial_number, location,
          unit_cost_cents, quantity, soft_costs_cents, delivery_date, acceptance_date,
          ownership_marking, waiver_ref, lien_filing_ref, status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        contract.id,
        String(body.assetTag || ''),
        description,
        String(body.serialNumber || ''),
        String(body.location || ''),
        Number(body.unitCostCents || 0),
        Number(body.quantity || 1),
        Number(body.softCostsCents || 0),
        body.deliveryDate || null,
        body.acceptanceDate || null,
        String(body.ownershipMarking || ''),
        String(body.waiverRef || ''),
        String(body.lienFilingRef || ''),
        body.status || 'ordered',
        utcNowIso()
      );
    });
    return getContract(contract.id);
  }

  function addSchedule(contractId, body = {}) {
    const contract = getContract(contractId);
    if (!body.effectiveFrom) throw new HttpError('effectiveFrom is required.', 400);
    withTransaction(db, () => {
      db.prepare(`
        INSERT INTO lease_schedules (
          contract_id, asset_id, effective_from, effective_to, frequency, timing,
          payment_structure, amount_cents, rate_adjustment_clause, tax_adjustment_clause,
          grace_period_days, late_fee_pct, novated_pre_tax_cents, novated_post_tax_cents,
          fbt_treatment, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        contract.id,
        body.assetId ? Number(body.assetId) : null,
        body.effectiveFrom,
        body.effectiveTo || null,
        body.frequency || 'monthly',
        body.timing || 'advance',
        body.paymentStructure || 'level',
        Number(body.amountCents || 0),
        String(body.rateAdjustmentClause || ''),
        String(body.taxAdjustmentClause || ''),
        Number(body.gracePeriodDays ?? 5),
        Number(body.lateFeePct || 0),
        Number(body.novatedPreTaxCents || 0),
        Number(body.novatedPostTaxCents || 0),
        String(body.fbtTreatment || ''),
        utcNowIso()
      );
    });
    return getContract(contract.id);
  }

  function addLossSchedule(contractId, body = {}) {
    const contract = getContract(contractId);
    withTransaction(db, () => {
      db.prepare(`
        INSERT INTO lease_loss_schedules (
          contract_id, period_number, effective_date,
          stipulated_loss_value_cents, termination_value_cents, insurance_offset_cents
        ) VALUES (?, ?, ?, ?, ?, ?)
      `).run(
        contract.id,
        Number(body.periodNumber || 1),
        body.effectiveDate || utcNowIso().slice(0, 10),
        Number(body.stipulatedLossValueCents || 0),
        Number(body.terminationValueCents || 0),
        Number(body.insuranceOffsetCents || 0)
      );
    });
    return getContract(contract.id);
  }

  function enqueueOutboxEvent(contract, {
    eventType,
    effectiveDate,
    description = '',
    payload = {},
    idempotencyKey = '',
    requestId = '',
    actor = null,
  }) {
    const effDate = effectiveDate || utcNowIso().slice(0, 10);
    const fullPayload = {
      ...payload,
      role: contract.role,
      leaseType: contract.leaseType,
      contractId: contract.id,
      contractNumber: contract.contractNumber || `LEASE-${contract.id}`,
    };
    assertValidLeasingProducerEvent({ eventType, payload: fullPayload, effectiveDate: effDate });
    const deterministicDigest = crypto
      .createHash('sha256')
      .update(`${contract.id}|${eventType}|${effDate}|${description}|${JSON.stringify(fullPayload)}`)
      .digest('hex')
      .slice(0, 16);
    const key = String(idempotencyKey || '').trim() || `leasing-${contract.id}-${eventType}-${deterministicDigest}`;
    const info = db
      .prepare(`
        INSERT INTO outbox_events (
          idempotency_key, contract_id, event_type, entity_id, ledger_id,
          effective_date, external_ref, description, payload_json, status,
          request_id, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)
      `)
      .run(
        key,
        contract.id,
        eventType,
        contract.entityId,
        contract.ledgerId,
        effDate,
        contract.contractNumber || `LEASE-${contract.id}`,
        description || `${contract.title} · ${eventType}`,
        JSON.stringify(fullPayload),
        String(requestId || ''),
        utcNowIso()
      );
    const outboxId = Number(info.lastInsertRowid);
    attachOutboxProvenance(db, 'outbox_events', outboxId, actor, {
      sourceActionRef: `leasing.${String(eventType || 'event').toLowerCase()}`,
      sourceRecordRef: `lease_contracts:${contract.id}`,
      sourceEventRef: `outbox_events:${outboxId}`,
      fallbackSystemActorId: 'system:leasing.internal',
    });
    return outboxId;
  }

  function transitionAndEmitEvent(contractId, {
    nextStatus = null,
    eventType,
    effectiveDate,
    amountCents,
    debitAccountId = null,
    creditAccountId = null,
    description = '',
    extraPayload = {},
    idempotencyKey = '',
    requestId = '',
    actor = null,
  } = {}) {
    const contract = getContract(contractId);
    if (!Number.isInteger(Number(amountCents)) || Number(amountCents) <= 0) {
      throw new HttpError('Positive amountCents is required to emit a financial event.', 400);
    }
    assertNoLegacyCallerProtectedFields(extraPayload, contract);
    const canonicalEventType = resolveCanonicalLedgerEventType(eventType);
    if (canonicalEventType === 'LEASE_ACCEPTED' && contract.status !== 'draft') {
      throw new HttpError(`Lease acceptance requires draft status (current status "${contract.status}").`, 409, 'LEASING_EVENT_STATUS_TRANSITION_INVALID');
    }
    if (canonicalEventType === 'LEASE_COMMENCED' && !['draft', 'accepted'].includes(contract.status)) {
      throw new HttpError(`Lease commencement is not valid from status "${contract.status}".`, 409, 'LEASING_EVENT_STATUS_TRANSITION_INVALID');
    }
    const effDate = effectiveDate || utcNowIso().slice(0, 10);
    assertValidLeasingProducerEvent({
      eventType: canonicalEventType,
      effectiveDate: effDate,
      payload: {
        ...extraPayload,
        amountCents: Number(amountCents),
        debitAccountId: debitAccountId === null || debitAccountId === undefined ? undefined : Number(debitAccountId),
        creditAccountId: creditAccountId === null || creditAccountId === undefined ? undefined : Number(creditAccountId),
        role: contract.role,
        leaseType: contract.leaseType,
        contractId: contract.id,
        contractNumber: contract.contractNumber || `LEASE-${contract.id}`,
      },
    });
    return withTransaction(db, () => {
      if (nextStatus) {
        db.prepare('UPDATE lease_contracts SET status = ?, updated_at = ? WHERE id = ?').run(
          nextStatus,
          utcNowIso(),
          contract.id
        );
      }
      const outboxEventId = enqueueOutboxEvent(contract, {
        eventType: canonicalEventType,
        effectiveDate,
        description,
        idempotencyKey,
        requestId,
        actor,
        payload: {
          ...extraPayload,
          amountCents: Number(amountCents),
          debitAccountId: debitAccountId ? Number(debitAccountId) : undefined,
          creditAccountId: creditAccountId ? Number(creditAccountId) : undefined,
        },
      });
      return {
        contract: getContract(contract.id),
        outboxEventId,
      };
    });
  }

  function listOutboxEvents({ status = null, limit = 50 } = {}) {
    const max = Math.min(200, Math.max(1, Number(limit || 50)));
    const rows = status
      ? db
          .prepare(`
            SELECT id, idempotency_key AS idempotencyKey, contract_id AS contractId,
                   event_type AS eventType, entity_id AS entityId, ledger_id AS ledgerId,
                   effective_date AS effectiveDate, external_ref AS externalRef,
                   description, payload_json AS payloadJson, status, attempts,
                   next_retry_at AS nextRetryAt, last_error AS lastError,
                   journal_entry_id AS journalEntryId, request_id AS requestId,
                   posted_at AS postedAt, created_at AS createdAt
            FROM outbox_events WHERE status = ? ORDER BY id DESC LIMIT ?
          `)
          .all(status, max)
      : db
          .prepare(`
            SELECT id, idempotency_key AS idempotencyKey, contract_id AS contractId,
                   event_type AS eventType, entity_id AS entityId, ledger_id AS ledgerId,
                   effective_date AS effectiveDate, external_ref AS externalRef,
                   description, payload_json AS payloadJson, status, attempts,
                   next_retry_at AS nextRetryAt, last_error AS lastError,
                   journal_entry_id AS journalEntryId, request_id AS requestId,
                   posted_at AS postedAt, created_at AS createdAt
            FROM outbox_events ORDER BY id DESC LIMIT ?
          `)
          .all(max);
    return rows.map((r) => ({
      ...r,
      id: Number(r.id),
      payload: (() => { try { return JSON.parse(r.payloadJson); } catch { return {}; } })(),
    }));
  }

  return {
    createContract,
    updateContract,
    listContracts,
    getContract,
    addAsset,
    addSchedule,
    addLossSchedule,
    transitionAndEmitEvent,
    listOutboxEvents,
    listContractEvents,
    markOutboxReversed,
  };
}
