/**
 * Idempotent Migrator: Legacy Novated Leases (`packaging_accounts`,
 * `novated_leases`, `lease_deduction_schedules`, `lease_ledger_events`)
 * -> Unified `erp.leasing` `NOVATED_PACKAGING` Schema (`lease_contracts`,
 * `lease_assets`, `novated_deeds`, `packaging_deduction_schedules`,
 * `packaging_pool_transactions`).
 */

import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

function mapStatus(legacyStatus) {
  const s = String(legacyStatus || 'active').toLowerCase();
  if (s === 'quoted') return 'draft';
  if (s === 'written_off') return 'casualty_settled';
  if (s === 'terminating') return 'terminated_early';
  if (s === 'closed') return 'expired';
  return 'active';
}

function mapDeedStatus(legacyStatus) {
  const s = String(legacyStatus || 'active').toLowerCase();
  if (s === 'closed' || s === 'written_off' || s === 'terminating') return 'TERMINATED';
  return 'ACTIVE';
}

function mapFbtMethod(legacyFbt) {
  const f = String(legacyFbt || '').toLowerCase();
  if (f === 'ev_exempt') return 'EV_FBT_EXEMPT';
  if (f === 'operating_cost') return 'OPERATING_COST';
  return 'ECM_STATUTORY';
}

function mapPoolTxType(legacyType) {
  const t = String(legacyType || '').toLowerCase();
  if (t === 'payroll_deduction') return 'DEDUCTION_INFLOW';
  if (t === 'financier_payment') return 'FINANCE_PAYMENT';
  if (t === 'employee_reimbursement') return 'REFUND';
  return 'SERVICING';
}

function hasTable(db, tableName) {
  const row = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(tableName);
  return Boolean(row);
}

export function migrateLegacyNovatedToLeasing(sourceDb, targetLeasingDb) {
  if (!sourceDb || !targetLeasingDb) return { migratedContracts: 0, migratedSchedules: 0, migratedTransactions: 0 };
  if (!hasTable(sourceDb, 'packaging_accounts') || !hasTable(sourceDb, 'novated_leases')) {
    return { migratedContracts: 0, migratedSchedules: 0, migratedTransactions: 0 };
  }

  const accountsById = new Map(
    sourceDb.prepare('SELECT * FROM packaging_accounts').all().map((a) => [Number(a.id), a])
  );
  const legacyLeases = sourceDb.prepare('SELECT * FROM novated_leases ORDER BY id ASC').all();
  if (!legacyLeases.length) {
    return { migratedContracts: 0, migratedSchedules: 0, migratedTransactions: 0 };
  }

  let migratedContracts = 0;
  let migratedSchedules = 0;
  let migratedTransactions = 0;

  for (const nl of legacyLeases) {
    const markerContractNo = `NOV-MIG-${nl.id}`;
    const existing = targetLeasingDb
      .prepare('SELECT id FROM lease_contracts WHERE contract_number = ?')
      .get(markerContractNo);
    if (existing) continue;

    const acct = accountsById.get(Number(nl.packaging_account_id)) || {};
    const status = mapStatus(nl.status);
    const fbtMethod = mapFbtMethod(nl.fbt_treatment);
    const payFreq = String(acct.pay_frequency || 'fortnightly').toUpperCase();

    const cInfo = targetLeasingDb
      .prepare(
        `INSERT INTO lease_contracts (
           entity_id, ledger_id, role, lease_type, is_master_lease,
           contract_number, title, counterparty_name, status, currency,
           primary_start_date, maturity_date, structure_type, arrangement_type,
           accounting_standard, book_mode
         ) VALUES ('default', ?, 'LESSEE', 'novated', 0, ?, ?, ?, ?, 'AUD', ?, ?, 'TRAC', 'NOVATED', 'AASB16_IFRS16', 'PERSONAL')`
      )
      .run(
        Number(acct.ledger_id || 1),
        markerContractNo,
        nl.vehicle_label || `Novated Vehicle #${nl.id}`,
        nl.financier_name || acct.provider_name || '',
        status,
        nl.lease_start_date || null,
        nl.lease_end_date || null
      );
    const contractId = Number(cInfo.lastInsertRowid);

    targetLeasingDb
      .prepare(
        `INSERT INTO lease_assets (
           contract_id, description, unit_cost_cents, quantity, status
         ) VALUES (?, ?, ?, 1, ?)`
      )
      .run(
        contractId,
        nl.vehicle_label || `Novated Vehicle #${nl.id}`,
        Math.round(Number(nl.fbt_base_cost || 0) * 100),
        status === 'active' ? 'active' : 'disposed'
      );

    const dInfo = targetLeasingDb
      .prepare(
        `INSERT INTO novated_deeds (
           contract_id, employer_entity_id, packaging_provider_entity_id, employee_ref,
           deed_start_date, deed_end_date, residual_value_inc_gst_cents, status
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        contractId,
        acct.employer_name || '',
        acct.provider_name || '',
        acct.employee_name || '',
        nl.lease_start_date || new Date().toISOString().slice(0, 10),
        nl.lease_end_date || null,
        Math.round(Number(nl.residual_value_inc_gst || 0) * 100),
        mapDeedStatus(nl.status)
      );
    const deedId = Number(dInfo.lastInsertRowid);
    migratedContracts++;

    // Migrate grouped deduction schedules (pre-tax & post-tax ECM per effective window)
    if (hasTable(sourceDb, 'lease_deduction_schedules')) {
      const schedRows = sourceDb
        .prepare(
          `SELECT effective_from, effective_to, tax_type, SUM(amount_per_pay) AS totalAmt
           FROM lease_deduction_schedules
           WHERE novated_lease_id = ? OR (novated_lease_id IS NULL AND packaging_account_id = ?)
           GROUP BY effective_from, effective_to, tax_type
           ORDER BY effective_from ASC`
        )
        .all(nl.id, nl.packaging_account_id);

      const byWindow = new Map();
      for (const sr of schedRows) {
        const key = `${sr.effective_from}|${sr.effective_to || ''}`;
        const cur = byWindow.get(key) || {
          effectiveFrom: sr.effective_from,
          effectiveTo: sr.effective_to || null,
          preTaxCents: 0,
          postTaxCents: 0,
        };
        const cents = Math.round(Number(sr.totalAmt || 0) * 100);
        if (sr.tax_type === 'pre_tax') cur.preTaxCents += cents;
        else cur.postTaxCents += cents;
        byWindow.set(key, cur);
      }

      const insSched = targetLeasingDb.prepare(
        `INSERT INTO packaging_deduction_schedules (
           deed_id, effective_from, effective_to, pay_frequency,
           pre_tax_amount_cents, post_tax_ecm_amount_cents, fbt_method, gst_credit_eligible
         ) VALUES (?, ?, ?, ?, ?, ?, ?, 1)`
      );
      for (const w of byWindow.values()) {
        insSched.run(deedId, w.effectiveFrom, w.effectiveTo, payFreq, w.preTaxCents, w.postTaxCents, fbtMethod);
        migratedSchedules++;
      }
    }

    // Migrate historical ledger events into packaging_pool_transactions
    if (hasTable(sourceDb, 'lease_ledger_events')) {
      const evRows = sourceDb
        .prepare(
          `SELECT * FROM lease_ledger_events
           WHERE novated_lease_id = ? OR (novated_lease_id IS NULL AND packaging_account_id = ?)
           ORDER BY event_date ASC, id ASC`
        )
        .all(nl.id, nl.packaging_account_id);
      let runningBal = 0;
      const insTx = targetLeasingDb.prepare(
        `INSERT INTO packaging_pool_transactions (
           deed_id, tx_date, tx_type, gross_amount_cents, gst_amount_cents,
           net_amount_cents, running_pool_balance_cents, external_ref
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const ev of evRows) {
        const txType = mapPoolTxType(ev.event_type);
        const gross = Math.round((Number(ev.pre_tax_amount || 0) + Number(ev.post_tax_amount || 0)) * 100);
        const gst = Math.round(Number(ev.gst_credit_amount || 0) * 100);
        const net = Math.max(0, gross - gst);
        const isInflow = txType === 'DEDUCTION_INFLOW' || txType === 'REFUND';
        runningBal = isInflow ? runningBal + gross : runningBal - gross;
        insTx.run(
          deedId,
          ev.event_date,
          txType,
          gross,
          gst,
          net,
          runningBal,
          ev.memo || `MIG-EV-${ev.id}`
        );
        migratedTransactions++;
      }
    }
  }

  return { migratedContracts, migratedSchedules, migratedTransactions };
}

export function migrateLegacyNovatedFileIfExists(sourceDbPath, targetLeasingDb) {
  if (!sourceDbPath || sourceDbPath === ':memory:' || !fs.existsSync(sourceDbPath)) {
    return { migratedContracts: 0, migratedSchedules: 0, migratedTransactions: 0 };
  }
  const src = new DatabaseSync(sourceDbPath, { readOnly: true });
  try {
    return migrateLegacyNovatedToLeasing(src, targetLeasingDb);
  } finally {
    try {
      src.close();
    } catch {
      // ignore
    }
  }
}
