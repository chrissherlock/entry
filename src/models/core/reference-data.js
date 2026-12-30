/**
 * `entry.core` Domain D — Evidence Vault, Scaled-Integer FX Rates &
 * Baseline Calibration Confidence (`src/models/core/reference-data.js`).
 */

import crypto from 'node:crypto';
import { utcNowIso } from '../../../packages/shared-runtime/index.js';
import { CoreError } from './db.js';

export const DOC_CATEGORIES = Object.freeze([
  'BANK_STATEMENT',
  'RATE_NOTICE',
  'LOAN_CONTRACT',
  'LEASE_AGREEMENT',
  'INVOICE',
  'RECEIPT',
  'DISPUTE_PACK',
  'OTHER',
]);

export const CONFIDENCE_STATUSES = Object.freeze([
  'VERIFIED',
  'ESTIMATED',
  'NEEDS_RESEARCH',
]);

/**
 * Pure deterministic BigInt half-up integer FX conversion (zero floating point).
 */
export function computeScaledIntegerFxConversion({ amountCents, rateScaledInt, rateScale = 1000000 }) {
  const amt = BigInt(Math.round(Number(amountCents)));
  const rate = BigInt(Math.round(Number(rateScaledInt)));
  const scale = BigInt(Math.round(Number(rateScale)));
  if (rate <= 0n || scale <= 0n) {
    throw new CoreError('rateScaledInt and rateScale must be positive integers.', 400, 'INVALID_FX_RATE');
  }
  const sign = amt < 0n ? -1n : 1n;
  const absAmt = amt < 0n ? -amt : amt;
  const convertedAbs = (absAmt * rate + scale / 2n) / scale;
  return Number(sign * convertedAbs);
}

export function createCoreReferenceDataService(db, { auditService = null } = {}) {
  function registerEvidenceDocument({
    bookId,
    partyId = null,
    docCategory,
    title,
    storageUri,
    mimeType,
    fileSizeBytes,
    sha256Hex,
    documentDate = null,
    uploadedByActorId,
    requestId = null,
  }) {
    const cat = String(docCategory || '').trim().toUpperCase();
    if (!DOC_CATEGORIES.includes(cat)) {
      throw new CoreError(`Invalid docCategory "${docCategory}".`, 400, 'INVALID_DOC_CATEGORY');
    }
    const cleanHash = String(sha256Hex || '').trim().toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(cleanHash)) {
      throw new CoreError('sha256Hex must be a valid 64-character hex digest.', 400, 'INVALID_SHA256');
    }
    const docId = `evd_${crypto.randomBytes(6).toString('hex')}`;
    const now = utcNowIso();
    db.prepare(`
      INSERT INTO evidence_documents (
        evidence_doc_id, book_id, party_id, doc_category, title, storage_uri,
        mime_type, file_size_bytes, sha256_hex, document_date, uploaded_by_actor_id,
        request_id, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      docId,
      String(bookId),
      partyId ? String(partyId) : null,
      cat,
      String(title || '').trim(),
      String(storageUri || '').trim(),
      String(mimeType || 'application/octet-stream').trim(),
      Math.max(0, Math.round(Number(fileSizeBytes || 0))),
      cleanHash,
      documentDate ? String(documentDate).slice(0, 10) : null,
      String(uploadedByActorId || 'system'),
      requestId ? String(requestId) : null,
      now
    );
    return getEvidenceDocument(bookId, docId);
  }

  function getEvidenceDocument(bookId, evidenceDocId) {
    return (
      db
        .prepare(`
          SELECT evidence_doc_id AS evidenceDocId, book_id AS bookId, party_id AS partyId,
                 doc_category AS docCategory, title, storage_uri AS storageUri,
                 mime_type AS mimeType, file_size_bytes AS fileSizeBytes,
                 sha256_hex AS sha256Hex, document_date AS documentDate,
                 uploaded_by_actor_id AS uploadedByActorId, request_id AS requestId,
                 created_at AS createdAt
          FROM evidence_documents WHERE book_id = ? AND evidence_doc_id = ?
        `)
        .get(String(bookId), String(evidenceDocId)) || null
    );
  }

  function listEvidenceDocuments(bookId, { docCategory = null } = {}) {
    if (docCategory) {
      return db
        .prepare(`
          SELECT evidence_doc_id AS evidenceDocId, book_id AS bookId, party_id AS partyId,
                 doc_category AS docCategory, title, storage_uri AS storageUri,
                 mime_type AS mimeType, file_size_bytes AS fileSizeBytes,
                 sha256_hex AS sha256Hex, document_date AS documentDate,
                 uploaded_by_actor_id AS uploadedByActorId, created_at AS createdAt
          FROM evidence_documents WHERE book_id = ? AND doc_category = ?
          ORDER BY created_at DESC
        `)
        .all(String(bookId), String(docCategory).toUpperCase());
    }
    return db
      .prepare(`
        SELECT evidence_doc_id AS evidenceDocId, book_id AS bookId, party_id AS partyId,
               doc_category AS docCategory, title, storage_uri AS storageUri,
               mime_type AS mimeType, file_size_bytes AS fileSizeBytes,
               sha256_hex AS sha256Hex, document_date AS documentDate,
               uploaded_by_actor_id AS uploadedByActorId, created_at AS createdAt
        FROM evidence_documents WHERE book_id = ? ORDER BY created_at DESC
      `)
      .all(String(bookId));
  }

  function upsertFxRate({
    bookId,
    fromCurrency,
    toCurrency,
    rateDate,
    rateScaledInt,
    rateScale = 1000000,
    sourceLabel = 'MANUAL',
    evidenceDocId = null,
  }) {
    const fromCcy = String(fromCurrency || '').trim().toUpperCase();
    const toCcy = String(toCurrency || '').trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(fromCcy) || !/^[A-Z]{3}$/.test(toCcy) || fromCcy === toCcy) {
      throw new CoreError('fromCurrency and toCurrency must be distinct ISO-4217 codes.', 400, 'INVALID_CURRENCY_PAIR');
    }
    const scaled = Math.round(Number(rateScaledInt || 0));
    const scale = Math.round(Number(rateScale || 1000000));
    if (scaled <= 0 || scale <= 0) {
      throw new CoreError('rateScaledInt and rateScale must be positive integers.', 400, 'INVALID_FX_RATE');
    }
    const cleanDate = String(rateDate || '').slice(0, 10);
    const cleanSource = String(sourceLabel || 'MANUAL').trim();
    const now = utcNowIso();
    const existing = db
      .prepare(`
        SELECT fx_rate_id AS fxRateId FROM fx_rates
        WHERE book_id = ? AND from_currency = ? AND to_currency = ? AND rate_date = ? AND source_label = ?
      `)
      .get(String(bookId), fromCcy, toCcy, cleanDate, cleanSource);

    if (existing) {
      db.prepare(`
        UPDATE fx_rates SET rate_scaled_int = ?, rate_scale = ?, evidence_doc_id = ? WHERE fx_rate_id = ?
      `).run(scaled, scale, evidenceDocId ? String(evidenceDocId) : null, existing.fxRateId);
      return { fxRateId: existing.fxRateId, bookId, fromCurrency: fromCcy, toCurrency: toCcy, rateDate: cleanDate, rateScaledInt: scaled, rateScale: scale, sourceLabel: cleanSource };
    }

    const fxRateId = `fxr_${crypto.randomBytes(6).toString('hex')}`;
    db.prepare(`
      INSERT INTO fx_rates (
        fx_rate_id, book_id, from_currency, to_currency, rate_date,
        rate_scaled_int, rate_scale, source_label, evidence_doc_id, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(fxRateId, String(bookId), fromCcy, toCcy, cleanDate, scaled, scale, cleanSource, evidenceDocId ? String(evidenceDocId) : null, now);

    return { fxRateId, bookId, fromCurrency: fromCcy, toCurrency: toCcy, rateDate: cleanDate, rateScaledInt: scaled, rateScale: scale, sourceLabel: cleanSource };
  }

  function convertCurrencyInteger({
    bookId,
    amountCents,
    fromCurrency,
    toCurrency,
    conversionDate,
  }) {
    const fromCcy = String(fromCurrency || '').trim().toUpperCase();
    const toCcy = String(toCurrency || '').trim().toUpperCase();
    const cleanAmt = Math.round(Number(amountCents || 0));
    if (fromCcy === toCcy) {
      return {
        amountCents: cleanAmt,
        convertedCents: cleanAmt,
        fromCurrency: fromCcy,
        toCurrency: toCcy,
        conversionDate: String(conversionDate || '').slice(0, 10),
        rateScaledInt: 1000000,
        rateScale: 1000000,
        sourceLabel: 'IDENTITY',
      };
    }

    const asOf = String(conversionDate || '').slice(0, 10);
    const rate = db
      .prepare(`
        SELECT fx_rate_id AS fxRateId, rate_date AS rateDate,
               rate_scaled_int AS rateScaledInt, rate_scale AS rateScale,
               source_label AS sourceLabel
        FROM fx_rates
        WHERE book_id = ? AND from_currency = ? AND to_currency = ? AND rate_date <= ?
        ORDER BY rate_date DESC, created_at DESC
        LIMIT 1
      `)
      .get(String(bookId), fromCcy, toCcy, asOf);

    if (!rate) {
      throw new CoreError(
        `No FX rate found for ${fromCcy} -> ${toCcy} on or before ${asOf}.`,
        404,
        'FX_RATE_NOT_FOUND'
      );
    }

    const convertedCents = computeScaledIntegerFxConversion({
      amountCents: cleanAmt,
      rateScaledInt: rate.rateScaledInt,
      rateScale: rate.rateScale,
    });

    return {
      amountCents: cleanAmt,
      convertedCents,
      fromCurrency: fromCcy,
      toCurrency: toCcy,
      conversionDate: asOf,
      appliedRateDate: rate.rateDate,
      fxRateId: rate.fxRateId,
      rateScaledInt: Number(rate.rateScaledInt),
      rateScale: Number(rate.rateScale),
      sourceLabel: rate.sourceLabel,
    };
  }

  function createBaselineItem({
    bookId,
    targetModule,
    targetEntityType,
    targetEntityRef = null,
    baselineDate,
    amountCents,
    currencyCode = 'AUD',
    confidenceStatus = 'NEEDS_RESEARCH',
    researchNotes = null,
    evidenceDocId = null,
  }) {
    const status = String(confidenceStatus || 'NEEDS_RESEARCH').trim().toUpperCase();
    if (!CONFIDENCE_STATUSES.includes(status)) {
      throw new CoreError(`Invalid confidenceStatus "${confidenceStatus}".`, 400, 'INVALID_CONFIDENCE_STATUS');
    }
    const id = `bsl_${crypto.randomBytes(6).toString('hex')}`;
    const now = utcNowIso();
    const resolvedAt = status === 'VERIFIED' ? now : null;
    db.prepare(`
      INSERT INTO baseline_items (
        baseline_item_id, book_id, target_module, target_entity_type, target_entity_ref,
        baseline_date, amount_cents, currency_code, confidence_status, research_notes,
        evidence_doc_id, resolved_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      String(bookId),
      String(targetModule),
      String(targetEntityType),
      targetEntityRef ? String(targetEntityRef) : null,
      String(baselineDate).slice(0, 10),
      Math.round(Number(amountCents || 0)),
      String(currencyCode || 'AUD').trim().toUpperCase(),
      status,
      researchNotes ? String(researchNotes) : null,
      evidenceDocId ? String(evidenceDocId) : null,
      resolvedAt,
      now,
      now
    );
    return getBaselineItem(bookId, id);
  }

  function getBaselineItem(bookId, baselineItemId) {
    return (
      db
        .prepare(`
          SELECT baseline_item_id AS baselineItemId, book_id AS bookId, target_module AS targetModule,
                 target_entity_type AS targetEntityType, target_entity_ref AS targetEntityRef,
                 baseline_date AS baselineDate, amount_cents AS amountCents, currency_code AS currencyCode,
                 confidence_status AS confidenceStatus, research_notes AS researchNotes,
                 evidence_doc_id AS evidenceDocId, resolved_at AS resolvedAt,
                 created_at AS createdAt, updated_at AS updatedAt
          FROM baseline_items WHERE book_id = ? AND baseline_item_id = ?
        `)
        .get(String(bookId), String(baselineItemId)) || null
    );
  }

  function listOpenBaselineItems(bookId) {
    return db
      .prepare(`
        SELECT baseline_item_id AS baselineItemId, book_id AS bookId, target_module AS targetModule,
               target_entity_type AS targetEntityType, target_entity_ref AS targetEntityRef,
               baseline_date AS baselineDate, amount_cents AS amountCents, currency_code AS currencyCode,
               confidence_status AS confidenceStatus, research_notes AS researchNotes,
               evidence_doc_id AS evidenceDocId, resolved_at AS resolvedAt,
               created_at AS createdAt, updated_at AS updatedAt
        FROM baseline_items
        WHERE book_id = ? AND confidence_status IN ('NEEDS_RESEARCH', 'ESTIMATED')
        ORDER BY created_at ASC
      `)
      .all(String(bookId));
  }

  function verifyBaselineItem({
    bookId,
    baselineItemId,
    evidenceDocId,
    verifiedAmountCents = null,
    researchNotes = null,
    actorId = 'system',
    profileMode = 'MULTI_USER_SOD',
    requestId = 'req_verify',
  }) {
    const before = getBaselineItem(bookId, baselineItemId);
    if (!before) throw new CoreError(`Baseline item "${baselineItemId}" not found.`, 404, 'BASELINE_NOT_FOUND');
    if (!evidenceDocId) {
      throw new CoreError('evidenceDocId is required to verify a baseline item.', 400, 'EVIDENCE_REQUIRED');
    }
    const now = utcNowIso();
    const nextAmt = verifiedAmountCents !== null && verifiedAmountCents !== undefined
      ? Math.round(Number(verifiedAmountCents))
      : before.amountCents;

    db.prepare(`
      UPDATE baseline_items
      SET confidence_status = 'VERIFIED', amount_cents = ?, evidence_doc_id = ?,
          research_notes = COALESCE(?, research_notes), resolved_at = ?, updated_at = ?
      WHERE book_id = ? AND baseline_item_id = ?
    `).run(nextAmt, String(evidenceDocId), researchNotes, now, now, String(bookId), String(baselineItemId));

    const after = getBaselineItem(bookId, baselineItemId);
    if (auditService?.appendAuditEntry) {
      auditService.appendAuditEntry({
        bookId,
        actorId,
        profileMode,
        moduleKey: 'entry.core',
        actionType: 'VERIFY',
        entityType: 'baseline_item',
        entityId: baselineItemId,
        requestId,
        beforeState: before,
        afterState: after,
      });
    }
    return after;
  }

  return {
    registerEvidenceDocument,
    getEvidenceDocument,
    listEvidenceDocuments,
    upsertFxRate,
    convertCurrencyInteger,
    createBaselineItem,
    getBaselineItem,
    listOpenBaselineItems,
    verifyBaselineItem,
  };
}
