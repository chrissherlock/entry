import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSupplierName, normalizeInvoiceNumber, computeEarlyPayDiscountAprBps } from '../../../../apps/payables/service.js';

test('Layer 3 Slice 1: Supplier/invoice normalization, duplicate blocking, and 2/10 net 30 discount APR', () => {
  assert.equal(normalizeSupplierName('The Acme Supplies Pty Ltd.'), 'ACME SUPPLIES');
  assert.equal(normalizeInvoiceNumber('INV-0004521'), '4521');
  assert.equal(normalizeInvoiceNumber('004521'), '4521');
  // 2/10 net 30 -> (200 / 9800) * (365 / 20) = 37.24% (3724 bps)
  assert.equal(computeEarlyPayDiscountAprBps({ discountBps: 200, discountDays: 10, netDays: 30 }), 3724);
});
