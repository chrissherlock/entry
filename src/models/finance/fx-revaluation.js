/**
 * Multi-Currency FX Phase 2 — Realized FX Gain/Loss & Period-End Unrealized
 * FX Revaluation (`src/models/finance/fx-revaluation.js`).
 *
 * Uses integer-cent arithmetic on `books.db` v4 transaction-currency `journal_lines`
 * (`tx_currency`, `tx_amount_cents`, `fx_rate`) to compute realized settlement
 * variances and period-end unrealized FX revaluations with optional journal posting.
 */

import { LedgerError } from '../ledger/ledger.js';

/**
 * Compute realized FX gain/loss in functional currency cents on settlement of a
 * foreign-currency receivable or payable.
 * Positive = FX Gain; Negative = FX Loss.
 */
export function computeRealizedFxGainLoss({
  txAmountCents,
  bookingFxRate,
  settlementFxRate,
  direction = 'RECEIVABLE',
}) {
  const txAbs = Math.abs(Math.round(Number(txAmountCents || 0)));
  const bookRate = Number(bookingFxRate);
  const settleRate = Number(settlementFxRate);
  if (txAbs <= 0 || !Number.isFinite(bookRate) || bookRate <= 0 || !Number.isFinite(settleRate) || settleRate <= 0) {
    throw new LedgerError('Positive txAmountCents, bookingFxRate, and settlementFxRate are required.', 400);
  }
  const bookedFunctionalCents = Math.round(txAbs * bookRate);
  const settledFunctionalCents = Math.round(txAbs * settleRate);
  const dir = String(direction || 'RECEIVABLE').toUpperCase();
  // Receivable: higher settlement rate = more functional cash received = FX gain
  // Payable: higher settlement rate = more functional cash paid = FX loss
  const realizedFxGainLossCents =
    dir === 'PAYABLE'
      ? bookedFunctionalCents - settledFunctionalCents
      : settledFunctionalCents - bookedFunctionalCents;

  return {
    direction: dir,
    txAmountCents: txAbs,
    bookingFxRate: bookRate,
    settlementFxRate: settleRate,
    bookedFunctionalCents,
    settledFunctionalCents,
    realizedFxGainLossCents,
  };
}

/**
 * Run period-end unrealized FX revaluation across open foreign-currency monetary
 * balances (`asset` / `liability` lines where `tx_currency != baseCurrency`).
 */
export function runUnrealizedFxRevaluation(
  db,
  ledger,
  ledgerId = 1,
  {
    asOfDate = new Date().toISOString().slice(0, 10),
    baseCurrency = 'AUD',
    closingRates = {},
    fxGainLossAccountId = null,
    post = false,
    actor = null,
  } = {}
) {
  const cleanDate = String(asOfDate || new Date().toISOString().slice(0, 10)).slice(0, 10);
  const base = String(baseCurrency || 'AUD').trim().toUpperCase();

  const rows = db
    .prepare(
      `SELECT jl.account_id, a.code, a.name, a.type, UPPER(jl.tx_currency) AS tx_currency,
              SUM(CASE WHEN jl.debit_cents > 0 THEN jl.tx_amount_cents ELSE -jl.tx_amount_cents END) AS net_tx_cents,
              SUM(jl.debit_cents - jl.credit_cents) AS net_functional_cents
       FROM journal_lines jl
       JOIN journal_entries je ON je.id = jl.entry_id
       JOIN accounts a ON a.id = jl.account_id
       WHERE je.ledger_id = ?
         AND je.voided_by_entry_id IS NULL
         AND COALESCE(je.approval_status, 'approved') != 'pending'
         AND substr(je.entry_date, 1, 10) <= ?
         AND jl.tx_currency IS NOT NULL
         AND UPPER(jl.tx_currency) != ?
         AND a.type IN ('asset', 'liability')
       GROUP BY jl.account_id, a.code, a.name, a.type, UPPER(jl.tx_currency)
       HAVING net_tx_cents != 0`
    )
    .all(Number(ledgerId), cleanDate, base);

  const items = [];
  let totalUnrealizedGainLossCents = 0;

  for (const r of rows) {
    const cur = r.tx_currency;
    const closeRate = Number(closingRates[cur] ?? closingRates[cur.toLowerCase()]);
    if (!Number.isFinite(closeRate) || closeRate <= 0) {
      throw new LedgerError(`Missing positive closing FX rate for currency "${cur}".`, 400);
    }
    const netTxCents = Number(r.net_tx_cents || 0);
    const carryingFunctionalCents = Number(r.net_functional_cents || 0);
    const remeasuredFunctionalCents = Math.round(netTxCents * closeRate);
    // Positive delta increases net debit (asset increase or liability decrease) => FX gain
    const unrealizedGainLossCents = remeasuredFunctionalCents - carryingFunctionalCents;
    totalUnrealizedGainLossCents += unrealizedGainLossCents;

    items.push({
      accountId: Number(r.account_id),
      accountCode: r.code,
      accountName: r.name,
      accountType: r.type,
      txCurrency: cur,
      closingFxRate: closeRate,
      netTxCents,
      carryingFunctionalCents,
      remeasuredFunctionalCents,
      unrealizedGainLossCents,
    });
  }

  let postedJournalEntry = null;
  if (post && items.some((i) => i.unrealizedGainLossCents !== 0)) {
    const gainLossAccId = Number(fxGainLossAccountId);
    if (!Number.isInteger(gainLossAccId) || gainLossAccId <= 0) {
      throw new LedgerError('fxGainLossAccountId is required when post: true.', 400);
    }
    const journalLines = [];
    for (const item of items) {
      if (item.unrealizedGainLossCents === 0) continue;
      const absDelta = Math.abs(item.unrealizedGainLossCents);
      if (item.unrealizedGainLossCents > 0) {
        journalLines.push({ accountId: item.accountId, debitCents: absDelta, creditCents: 0 });
        journalLines.push({ accountId: gainLossAccId, debitCents: 0, creditCents: absDelta });
      } else {
        journalLines.push({ accountId: gainLossAccId, debitCents: absDelta, creditCents: 0 });
        journalLines.push({ accountId: item.accountId, debitCents: 0, creditCents: absDelta });
      }
    }
    postedJournalEntry = ledger.createJournalEntry(
      {
        entryDate: cleanDate,
        description: `Unrealized FX Revaluation as of ${cleanDate}`,
        lines: journalLines,
      },
      ledgerId,
      actor
    );
  }

  return {
    asOfDate: cleanDate,
    baseCurrency: base,
    revaluedAccountCount: items.length,
    totalUnrealizedGainLossCents,
    items,
    postedJournalEntry,
  };
}
