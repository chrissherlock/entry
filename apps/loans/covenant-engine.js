/**
 * Loan Automated Covenant Engine & Compliance Certificate Generator (#922).
 *
 * Owns `loan_covenant_rules` and `loan_covenant_checks`.
 */

import { LedgerError } from '../../src/models/ledger/ledger.js';

export function ensureLoanCovenantSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS loan_covenant_rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      facility_id INTEGER NOT NULL,
      covenant_code TEXT NOT NULL,
      metric_type TEXT NOT NULL CHECK (metric_type IN ('MAX_LEVERAGE', 'MIN_INTEREST_COVERAGE', 'MIN_NET_WORTH')),
      threshold_value REAL NOT NULL,
      test_frequency TEXT NOT NULL DEFAULT 'QUARTERLY',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS loan_covenant_checks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      facility_id INTEGER NOT NULL,
      rule_id INTEGER NOT NULL,
      as_of_date TEXT NOT NULL,
      actual_value REAL NOT NULL,
      threshold_value REAL NOT NULL,
      headroom REAL NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('COMPLIANT', 'BREACH')),
      certified_by TEXT NOT NULL DEFAULT 'system',
      created_at TEXT NOT NULL
    );
  `);
}

export function addCovenantRule(db, facilityId, { covenantCode, metricType, thresholdValue, testFrequency = 'QUARTERLY' } = {}) {
  ensureLoanCovenantSchema(db);
  const fid = Number(facilityId);
  const metric = String(metricType || '').toUpperCase();
  if (!['MAX_LEVERAGE', 'MIN_INTEREST_COVERAGE', 'MIN_NET_WORTH'].includes(metric)) {
    throw new LedgerError(`Unsupported covenant metricType "${metricType}".`, 400);
  }
  const thresh = Number(thresholdValue);
  if (!Number.isFinite(thresh)) throw new LedgerError('Numeric thresholdValue is required.', 400);
  const now = new Date().toISOString();
  const res = db
    .prepare(
      `INSERT INTO loan_covenant_rules (facility_id, covenant_code, metric_type, threshold_value, test_frequency, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(fid, String(covenantCode || metric), metric, thresh, String(testFrequency || 'QUARTERLY').toUpperCase(), now);

  return {
    id: Number(res.lastInsertRowid),
    facilityId: fid,
    covenantCode: String(covenantCode || metric),
    metricType: metric,
    thresholdValue: thresh,
    testFrequency: String(testFrequency || 'QUARTERLY').toUpperCase(),
  };
}

export function evaluateFacilityCovenants(
  db,
  facilityId,
  { asOfDate = new Date().toISOString().slice(0, 10), metrics = {}, actor = 'system' } = {}
) {
  ensureLoanCovenantSchema(db);
  const fid = Number(facilityId);
  const rules = db.prepare('SELECT * FROM loan_covenant_rules WHERE facility_id = ? ORDER BY id ASC').all(fid);
  const cleanDate = String(asOfDate).slice(0, 10);
  const now = new Date().toISOString();

  const netDebt = Number(metrics.netDebtCents || 0);
  const ebitda = Number(metrics.ebitdaCents || 0);
  const intExp = Number(metrics.interestExpenseCents || 0);
  const netWorth = Number(metrics.netWorthCents || 0);

  let anyBreach = false;
  const results = rules.map((r) => {
    let actual = 0;
    let headroom = 0;
    let compliant = true;
    if (r.metric_type === 'MAX_LEVERAGE') {
      actual = ebitda > 0 ? Number((netDebt / ebitda).toFixed(4)) : Infinity;
      headroom = Number((Number(r.threshold_value) - actual).toFixed(4));
      compliant = actual <= Number(r.threshold_value);
    } else if (r.metric_type === 'MIN_INTEREST_COVERAGE') {
      actual = intExp > 0 ? Number((ebitda / intExp).toFixed(4)) : Infinity;
      headroom = Number((actual - Number(r.threshold_value)).toFixed(4));
      compliant = actual >= Number(r.threshold_value);
    } else {
      actual = netWorth;
      headroom = actual - Number(r.threshold_value);
      compliant = actual >= Number(r.threshold_value);
    }
    const status = compliant ? 'COMPLIANT' : 'BREACH';
    if (!compliant) anyBreach = true;

    db.prepare(
      `INSERT INTO loan_covenant_checks
        (facility_id, rule_id, as_of_date, actual_value, threshold_value, headroom, status, certified_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(fid, r.id, cleanDate, Number.isFinite(actual) ? actual : 9999, Number(r.threshold_value), Number.isFinite(headroom) ? headroom : -9999, status, String(actor), now);

    return {
      ruleId: Number(r.id),
      covenantCode: r.covenant_code,
      metricType: r.metric_type,
      thresholdValue: Number(r.threshold_value),
      actualValue: actual,
      headroom,
      status,
    };
  });

  try {
    db.prepare('UPDATE loan_master_facilities SET covenant_breach_active = ? WHERE id = ?').run(anyBreach ? 1 : 0, fid);
  } catch {
    // ignore if facility table absent
  }

  return {
    facilityId: fid,
    asOfDate: cleanDate,
    overallStatus: anyBreach ? 'BREACH' : 'COMPLIANT',
    triggersAasb101ReclassificationToCurrent: anyBreach,
    certifiedBy: String(actor),
    certifiedAt: now,
    covenants: results,
  };
}
