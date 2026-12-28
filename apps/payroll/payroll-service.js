/**
 * Payroll service public facade (#923).
 *
 * Preserves the stable `createPayroll(db, ledger, options)` and `parsePayrollCsv`
 * exports while delegating to cohesive workflow owners:
 * - `./csv-parser.js` — pure RFC-4180 CSV parsing
 * - `./calculation-batch-service.js` — calculation-batch preparation & idempotency
 * - `./run-lifecycle-service.js` — payroll run recording, Books posting & obligation correlation
 * - `./accounting-configuration.js` — Payroll account role mappings
 * - `./obligation-subledger.js` — durable Payroll obligation & settlement lifecycle
 */

import { runInTransaction } from '../../packages/shared-runtime/index.js';
import { LedgerError } from '../../src/models/ledger/ledger.js';
import { actorHasPermission } from '../../src/models/auth/permissions.js';
import { assertPayrollSettlementCurrencyMatch, normalizePayrollCurrency } from './payroll-currency.js';
import {
  listPayrollAccountRoleMappingHistory,
  resolvePayrollAccountRoleMappings,
  savePayrollAccountRoleMappings,
} from './accounting-configuration.js';
import {
  confirmPayrollSettlementBooksCommit,
  listPayrollObligations as listPayrollObligationsFromDb,
  reconcilePayrollObligations as reconcilePayrollObligationsFromDb,
  recordPayrollSettlementEvent as recordPayrollSettlementEventInDb,
} from './obligation-subledger.js';
import { parsePayrollCsv } from './csv-parser.js';
import { createPayrollCalculationBatchService } from './calculation-batch-service.js';
import { createPayrollRunLifecycleService } from './run-lifecycle-service.js';

export { parsePayrollCsv };

/**
 * Create the Entry.Payroll service facade coordinating calculation batches, payroll runs, obligations, and Books posting.
 *
 * @param {import('node:sqlite').DatabaseSync} db - Payroll module SQLite database handle.
 * @param {{ resolveLedger: Function, postEntry?: Function }} ledger - Books ledger facade for currency verification and posting.
 * @param {{
 *   entryDb?: import('node:sqlite').DatabaseSync,
 *   accountingCommands?: Record<string, Function>|null,
 * }} [options={}] - Optional Books database handle and accounting command adapter.
 * @returns {Record<string, Function>} Payroll service API (batches, runs, obligations, settlements, and account role mappings).
 * @throws {LedgerError} When payroll currency, period, posting, or permission invariants fail.
 */
export function createPayroll(db, ledger, { entryDb = db, accountingCommands = null } = {}) {
  function resolveActiveLedger(ledgerId) {
    return ledger.resolveLedger(ledgerId);
  }

  function requireLedgerCurrency(activeLedger) {
    const currency = normalizePayrollCurrency(activeLedger?.currency);
    if (!currency) {
      throw new LedgerError('The resolved Books ledger has no verified functional currency.', 409, 'PAYROLL_LEDGER_CURRENCY_UNAVAILABLE');
    }
    return currency;
  }

  function assertCurrencyMatch(sourceCurrency, targetCurrency) {
    try {
      return assertPayrollSettlementCurrencyMatch({ sourceCurrency, targetCurrency });
    } catch (error) {
      throw new LedgerError(error.message, 409, error.code || 'PAYROLL_CURRENCY_MISMATCH');
    }
  }

  const calculationBatches = createPayrollCalculationBatchService({
    db,
    resolveActiveLedger,
    requireLedgerCurrency,
    assertCurrencyMatch,
  });

  function resolvePayrollAccountMappings(roles, effectiveDate, ledgerId = null) {
    const activeLedger = resolveActiveLedger(ledgerId);
    return resolvePayrollAccountRoleMappings(db, entryDb, activeLedger, effectiveDate, roles);
  }

  const runLifecycle = createPayrollRunLifecycleService({
    db,
    entryDb,
    ledger,
    accountingCommands,
    resolveActiveLedger,
    requireLedgerCurrency,
    assertCurrencyMatch,
    getPayrollCalculationBatch: calculationBatches.getPayrollCalculationBatch,
    resolvePayrollAccountMappings,
  });

  function listPayrollAccountMappings(ledgerId = null) {
    const activeLedger = resolveActiveLedger(ledgerId);
    return listPayrollAccountRoleMappingHistory(db, activeLedger.id);
  }

  function savePayrollAccountMappings(payload, ledgerId = null, actor = null) {
    const canConfigure = actor && (
      actor.activeDuty === 'admin' || actor.role === 'admin' || actor.role === 'owner' ||
      actorHasPermission(actor, 'settings.system')
    );
    if (!canConfigure) throw new LedgerError('Administrator or Owner privileges are required to modify Payroll accounting configuration.', 403);
    const activeLedger = resolveActiveLedger(ledgerId);
    return savePayrollAccountRoleMappings(db, entryDb, activeLedger, payload, actor);
  }

  function listPayrollObligations(ledgerId = null, options = {}) {
    const activeLedger = resolveActiveLedger(ledgerId);
    return listPayrollObligationsFromDb(db, activeLedger.id, options);
  }

  function recordPayrollSettlementEvent(payload, ledgerId = null) {
    const activeLedger = resolveActiveLedger(ledgerId);
    return runInTransaction(db, () => recordPayrollSettlementEventInDb(db, { ...payload, activeLedger }));
  }

  function confirmPayrollSettlementCommit(payload, ledgerId = null) {
    const activeLedger = resolveActiveLedger(ledgerId);
    return runInTransaction(db, () => confirmPayrollSettlementBooksCommit(db, { ...payload, ledgerId: activeLedger.id }));
  }

  function reconcilePayrollObligations(options = {}, ledgerId = null) {
    return reconcilePayrollObligationsFromDb(db, entryDb, ledger, { ...options, ledgerId: ledgerId ?? options.ledgerId ?? null });
  }

  return {
    listPayrollRuns: runLifecycle.listPayrollRuns,
    createPayrollRun: runLifecycle.createPayrollRun,
    createPayrollRunFromCalculationBatch: runLifecycle.createPayrollRunFromCalculationBatch,
    createPayrollCalculationBatch: calculationBatches.createPayrollCalculationBatch,
    getPayrollCalculationBatch: calculationBatches.getPayrollCalculationBatch,
    listPayrollAccountMappings,
    savePayrollAccountMappings,
    resolvePayrollAccountMappings,
    listPayrollObligations,
    recordPayrollSettlementEvent,
    confirmPayrollSettlementCommit,
    reconcilePayrollObligations,
  };
}
