/**
 * Entry.Loan Tier 2 & Phase 6 Treasury Remediation Suite Facade (#922).
 *
 * Preserves the stable public exports for `apps/loans/app.js` and tests while
 * delegating domain ownership and schema creation to cohesive modules:
 * - `./covenant-engine.js` (`loan_covenant_rules`, `loan_covenant_checks`)
 * - `./hedge-and-collateral.js` (`loan_hedge_links`, `loan_collateral_links`)
 * - `./valuation-and-tax-tools.js` (FX, ITAA 1997 s 25-25 tax, intercompany, refinance)
 * - `./benchmark-and-period-batch.js` (`loan_benchmark_rates`, resets, period-end, alerts)
 * - `./facility-document-vault.js` (`loan_documents`)
 */

import { ensureLoanCovenantSchema, addCovenantRule, evaluateFacilityCovenants } from './covenant-engine.js';
import {
  ensureLoanHedgeCollateralSchema,
  linkTrancheToHedge,
  getFixedVsFloatingExposure,
  registerCollateralLink,
  listCollateralLinks,
} from './hedge-and-collateral.js';
import {
  remeasureForeignCurrencyTranche,
  computeBorrowingCostTaxWorkpaper,
  computeIntercompanyLoanElimination,
  simulateLoanRefinance,
} from './valuation-and-tax-tools.js';
import {
  ensureLoanBenchmarkSchema,
  upsertBenchmarkRate,
  lookupBenchmarkRate,
  runFloatingRateResetBatch,
  runLoanPeriodEndBatch,
  getLoanCriticalDateAlerts,
} from './benchmark-and-period-batch.js';
import { ensureLoanDocumentSchema, attachLoanDocument, listLoanDocuments } from './facility-document-vault.js';

export function ensureLoanTier2Schema(db) {
  ensureLoanCovenantSchema(db);
  ensureLoanHedgeCollateralSchema(db);
  ensureLoanBenchmarkSchema(db);
  ensureLoanDocumentSchema(db);
}

export {
  addCovenantRule,
  evaluateFacilityCovenants,
  linkTrancheToHedge,
  getFixedVsFloatingExposure,
  registerCollateralLink,
  listCollateralLinks,
  remeasureForeignCurrencyTranche,
  computeBorrowingCostTaxWorkpaper,
  computeIntercompanyLoanElimination,
  simulateLoanRefinance,
  upsertBenchmarkRate,
  lookupBenchmarkRate,
  runFloatingRateResetBatch,
  runLoanPeriodEndBatch,
  getLoanCriticalDateAlerts,
  attachLoanDocument,
  listLoanDocuments,
};
