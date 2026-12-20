import test from 'node:test';
import assert from 'node:assert/strict';
import { openCoreDatabase } from '../../../src/models/core/db.js';
import { createCoreGovernanceService } from '../../../src/models/core/governance.js';
import {
  computeScaledIntegerFxConversion,
  createCoreReferenceDataService,
} from '../../../src/models/core/reference-data.js';

test('entry.core Domain D (Spec Tests 4, 5, 6): Evidence Vault provenance, exact integer FX conversion, and baseline NEEDS_RESEARCH -> VERIFIED lifecycle', () => {
  let db = null;
  try {
    db = openCoreDatabase(':memory:');
    const gov = createCoreGovernanceService(db);
    const auditRecords = [];
    const ref = createCoreReferenceDataService(db, {
      auditService: { appendAuditEntry: (entry) => auditRecords.push(entry) },
    });

    gov.createBook({ bookId: 'book_01', name: 'Test Book', baseCurrency: 'AUD', profileMode: 'MULTI_USER_SOD' });

    // Spec Test 4: Evidence Vault provenance
    const sha = '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08';
    const doc = ref.registerEvidenceDocument({
      bookId: 'book_01',
      docCategory: 'BANK_STATEMENT',
      title: 'Loan & Offset Statement Feb 2027',
      storageUri: 's3://entry-evidence/book_01/2027/03/stmt_feb_2027.pdf',
      mimeType: 'application/pdf',
      fileSizeBytes: 482910,
      sha256Hex: sha,
      documentDate: '2027-03-01',
      uploadedByActorId: 'alice',
    });
    assert.equal(doc.sha256Hex, sha);
    assert.equal(ref.getEvidenceDocument('book_01', doc.evidenceDocId).title, doc.title);

    // Spec Test 5: Exact integer FX conversion (10000 cents * 1523400 / 1000000 = 15234 cents)
    assert.equal(
      computeScaledIntegerFxConversion({ amountCents: 10000, rateScaledInt: 1523400, rateScale: 1000000 }),
      15234
    );
    ref.upsertFxRate({
      bookId: 'book_01',
      fromCurrency: 'USD',
      toCurrency: 'AUD',
      rateDate: '2027-03-01',
      rateScaledInt: 1523400,
      rateScale: 1000000,
      sourceLabel: 'RBA_DAILY',
      evidenceDocId: doc.evidenceDocId,
    });
    const conv = ref.convertCurrencyInteger({
      bookId: 'book_01',
      amountCents: 10000,
      fromCurrency: 'USD',
      toCurrency: 'AUD',
      conversionDate: '2027-03-05',
    });
    assert.equal(conv.convertedCents, 15234);
    assert.equal(conv.appliedRateDate, '2027-03-01');

    // Spec Test 6: Baseline item NEEDS_RESEARCH -> open queue -> VERIFIED with evidence + audit
    const item = ref.createBaselineItem({
      bookId: 'book_01',
      targetModule: 'entry.loan',
      targetEntityType: 'loan_principal',
      targetEntityRef: 'LOAN-001',
      baselineDate: '2027-03-01',
      amountCents: 45000000,
      currencyCode: 'AUD',
      confidenceStatus: 'NEEDS_RESEARCH',
      researchNotes: 'Awaiting Feb 2027 lender statement',
    });
    assert.equal(ref.listOpenBaselineItems('book_01').length, 1);

    const verified = ref.verifyBaselineItem({
      bookId: 'book_01',
      baselineItemId: item.baselineItemId,
      evidenceDocId: doc.evidenceDocId,
      verifiedAmountCents: 44850000,
      actorId: 'alice',
      requestId: 'req_bsl_1',
    });
    assert.equal(verified.confidenceStatus, 'VERIFIED');
    assert.equal(verified.amountCents, 44850000);
    assert.equal(verified.evidenceDocId, doc.evidenceDocId);
    assert.ok(verified.resolvedAt);
    assert.equal(ref.listOpenBaselineItems('book_01').length, 0);
    assert.equal(auditRecords.length, 1);
    assert.equal(auditRecords[0].actionType, 'VERIFY');
  } finally {
    db?.close();
  }
});
