import crypto from 'node:crypto';

/**
 * Canonical signature identity for the Payables -> Treasury payment hand-off.
 * The transport idempotency key is stable per payment item; this derived key
 * binds the signature to the complete immutable envelope and accounting scope.
 */
export function payablesPaymentHandoffSignatureKey(envelope, { entityId, ledgerId } = {}) {
  const normalized = {
    idempotencyKey: String(envelope?.idempotencyKey || ''),
    entityId: String(entityId || ''),
    ledgerId: Number(ledgerId),
    paymentItemId: Number(envelope?.paymentItemId),
    paymentBatchId: Number(envelope?.paymentBatchId),
    invoiceId: Number(envelope?.invoiceId),
    sourceInvoiceEventId: Number(envelope?.sourceInvoiceEventId),
    sourceInvoiceJournalEntryId: Number(envelope?.sourceInvoiceJournalEntryId),
    amountCents: Number(envelope?.amountCents),
    currency: String(envelope?.currency || '').toUpperCase(),
    preparedBy: String(envelope?.preparedBy || ''),
    approvedBy: String(envelope?.approvedBy || ''),
  };
  return 'ap_payment_handoff_v1_' + crypto.createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
}


/**
 * Canonical signature identity for Treasury's Books-confirmed settlement
 * acknowledgement back to Payables.
 */
export function treasuryPayablesSettlementSignatureKey(envelope, { entityId, ledgerId } = {}) {
  const normalized = {
    idempotencyKey: String(envelope?.idempotencyKey || ''),
    entityId: String(entityId || ''),
    ledgerId: Number(ledgerId),
    paymentItemId: Number(envelope?.paymentItemId),
    paymentBatchId: Number(envelope?.paymentBatchId),
    treasuryHandoffId: Number(envelope?.treasuryHandoffId),
    sourceInvoiceEventId: Number(envelope?.sourceInvoiceEventId),
    booksEventId: Number(envelope?.booksEventId),
    journalEntryId: Number(envelope?.journalEntryId),
    amountCents: Number(envelope?.amountCents),
    currency: String(envelope?.currency || '').toUpperCase(),
  };
  return 'tr_payables_settlement_ack_v1_' + crypto.createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
}
