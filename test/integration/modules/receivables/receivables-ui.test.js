import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Script } from 'node:vm';
import test from 'node:test';

const appSource = readFileSync(new URL('../../../../apps/receivables/public/app.js', import.meta.url), 'utf8');
const pageSource = readFileSync(new URL('../../../../apps/receivables/public/index.html', import.meta.url), 'utf8');

test('Receivables invoice composer exposes multiple tax-coded lines and parses cleanly', () => {
  assert.doesNotThrow(() => new Script(appSource), 'Receivables browser script must remain valid JavaScript');
  assert.match(pageSource, /id="invoiceLines"/);
  assert.match(pageSource, /id="addInvoiceLine"/);
  assert.match(pageSource, /id="invoiceSubtotal"/);
  assert.match(pageSource, /id="invoiceTax"/);
  assert.match(pageSource, /id="invoiceTotal"/);
  assert.match(appSource, /requestBooks\('\/tax\/config' \+ query\)/);
  assert.match(appSource, /effectiveDate=\' \+ encodeURIComponent\(effectiveDate\)/);
  assert.match(appSource, /elements\.issueDate\.addEventListener\('change'/);
  assert.match(appSource, /data-line-field="taxCode"/);
  assert.match(appSource, /BigInt\(taxableSubtotalCents\)/);
  assert.doesNotMatch(pageSource, /name="taxCents"/, 'Tax must be calculated from the classified invoice lines, not typed as an invoice-wide amount');
});


test('credit memo composer uses persisted source-line allocations and inherited Books tax codes', () => {
  assert.doesNotThrow(() => new Script(appSource), 'Receivables browser script must remain valid JavaScript');
  assert.match(pageSource, /id="creditMemoComposer"/);
  assert.match(pageSource, /id="creditMemoReview"/);
  assert.match(pageSource, /name="creditMemoNumber"/);
  assert.match(pageSource, /name="memoDate"/);
  assert.match(pageSource, /name="reason"/);
  assert.match(appSource, /\/credit-memo-source/);
  assert.match(appSource, /originalLineId: line\.originalLineId/);
  assert.match(appSource, /amountCents: line\.amountCents/);
  assert.match(appSource, /approvalStatus/);
  assert.match(appSource, /availableToCreditCents/);
  assert.match(appSource, /cumulativeTaxCents/);
  assert.match(appSource, /creditedTaxCents/);
  assert.match(appSource, /pendingCredit/);
  assert.match(appSource, /CREDIT_MEMO_EXCEEDS_BALANCE|available invoice balance/);
  assert.doesNotMatch(pageSource, /data-credit-line-field="taxCode"/,
    'Credit memo tax classifications must not be editable in the browser');
});


test('Receivables browser client attaches and retains idempotency keys for POST retries', () => {
  assert.doesNotThrow(() => new Script(appSource), 'Receivables browser script must remain valid JavaScript');
  assert.match(appSource, /pendingIdempotencyKeys/);
  assert.match(appSource, /crypto\.subtle\.digest\('SHA-256'/);
  assert.match(appSource, /localStorage\.setItem\(IDEMPOTENCY_STORAGE_PREFIX/);
  assert.match(appSource, /localStorage\.getItem\(IDEMPOTENCY_STORAGE_PREFIX/);
  assert.match(appSource, /localStorage\.removeItem\(IDEMPOTENCY_STORAGE_PREFIX/);
  assert.match(appSource, /headers\['Idempotency-Key'\] = pendingKey/);
  assert.match(appSource, /pendingIdempotencyKeys\.delete\(fingerprint\)/);
  assert.match(appSource, /if \(response\.ok && pendingKey && fingerprint\)/);
});
