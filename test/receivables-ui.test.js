import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Script } from 'node:vm';
import test from 'node:test';

const appSource = readFileSync(new URL('../apps/receivables/public/app.js', import.meta.url), 'utf8');
const pageSource = readFileSync(new URL('../apps/receivables/public/index.html', import.meta.url), 'utf8');

test('Receivables invoice composer exposes multiple tax-coded lines and parses cleanly', () => {
  assert.doesNotThrow(() => new Script(appSource), 'Receivables browser script must remain valid JavaScript');
  assert.match(pageSource, /id="invoiceLines"/);
  assert.match(pageSource, /id="addInvoiceLine"/);
  assert.match(pageSource, /id="invoiceSubtotal"/);
  assert.match(pageSource, /id="invoiceTax"/);
  assert.match(pageSource, /id="invoiceTotal"/);
  assert.match(appSource, /requestBooks\('\/tax\/config'\)/);
  assert.match(appSource, /data-line-field="taxCode"/);
  assert.match(appSource, /BigInt\(taxableSubtotalCents\)/);
  assert.doesNotMatch(pageSource, /name="taxCents"/, 'Tax must be calculated from the classified invoice lines, not typed as an invoice-wide amount');
});
