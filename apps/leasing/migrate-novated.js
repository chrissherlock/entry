/**
 * Source-aware, account-transactional importer for the two legacy Novated stores.
 * sourceKey must identify the origin database (for example "books" or "apps-leases").
 */

import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

function normalizeLegacyLifecycleStatus(value) {
  return String(value || 'active').trim().toLowerCase();
}

function mapContractStatus(value) {
  const status = normalizeLegacyLifecycleStatus(value);
  if (status === 'quoted') return 'draft';
  if (status === 'written_off') return 'casualty_settled';
  if (status === 'closed') return 'expired';
  // "terminating" is a pending workflow in the legacy application, not proof
  // that the deed has completed settlement or reversion.
  if (status === 'terminating' || status === 'active') return 'active';
  // Unknown legacy values must not become an active contract by default.
  return 'draft';
}

function lifecycleReconciliationStatus(value) {
  return normalizeLegacyLifecycleStatus(value) === 'active' ? 'NOT_REQUIRED' : 'REVIEW_REQUIRED';
}

function mapFbtMethod(value) {
  const fbt = String(value || '').toLowerCase();
  if (fbt === 'ev_exempt') return 'EV_FBT_EXEMPT';
  if (fbt === 'operating_cost') return 'OPERATING_COST';
  return 'ECM_STATUTORY';
}

function mapPoolTxType(value, grossCents = 0) {
  const type = String(value || '').toLowerCase();
  if (type === 'payroll_deduction') return 'DEDUCTION_INFLOW';
  if (type === 'financier_payment') return 'FINANCE_PAYMENT';
  if (type === 'employee_reimbursement') return 'REFUND';
  // Legacy termination settlements store a signed net surplus/shortfall in
  // post_tax_amount. Preserve its direction in the canonical profile pool:
  // surplus is an inflow; shortfall is an outflow.
  if (type === 'write_off_settlement') return Number(grossCents) >= 0 ? 'REFUND' : 'ADMIN_FEE';
  if (type === 'pool_adjustment') return Number(grossCents) >= 0 ? 'REFUND' : 'ADMIN_FEE';
  return 'SERVICING';
}

function hasTable(db, name) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
}

function cents(value) {
  const amount = Number(value || 0);
  if (!Number.isFinite(amount)) throw new Error('Legacy Novated row contains a non-finite monetary amount.');
  const result = Math.round(amount * 100);
  if (!Number.isSafeInteger(result)) throw new Error('Legacy Novated monetary amount exceeds safe integer range.');
  return result;
}

function safeSourceKey(value) {
  const key = String(value || '').trim();
  if (!key || key.length > 200) throw new TypeError('A stable sourceKey (database origin) is required.');
  return key;
}

function getMapping(db, sourceKey, sourceTable, sourceRowId) {
  return db.prepare(
    'SELECT target_table, target_row_id FROM novated_migration_map WHERE source_key = ? AND source_table = ? AND source_row_id = ?'
  ).get(sourceKey, sourceTable, Number(sourceRowId)) || null;
}

function addMapping(db, sourceKey, sourceTable, sourceRowId, targetTable, targetRowId) {
  db.prepare(
    'INSERT INTO novated_migration_map (source_key, source_table, source_row_id, target_table, target_row_id) VALUES (?, ?, ?, ?, ?)'
  ).run(sourceKey, sourceTable, Number(sourceRowId), targetTable, Number(targetRowId));
}

function assertMappedTargetExists(db, mapping, expectedTargetTable) {
  if (mapping.target_table !== expectedTargetTable) {
    throw new Error('Migration map target table mismatch for ' + expectedTargetTable + '.');
  }
  const allowedTables = new Set([
    'novated_packaging_profiles',
    'novated_deeds',
    'packaging_deduction_schedules',
    'packaging_pool_transactions',
  ]);
  if (!allowedTables.has(mapping.target_table)) throw new Error('Migration map contains an unsupported target table.');
  const target = db.prepare('SELECT id FROM ' + mapping.target_table + ' WHERE id = ?')
    .get(Number(mapping.target_row_id));
  if (!target) throw new Error('Migration map points to a missing canonical row in ' + mapping.target_table + '.');
}

function addUnresolved(counts, sourceTable, sourceRowId, reason) {
  const id = Number(sourceRowId);
  if (counts.unresolved.some((row) => row.sourceTable === sourceTable && Number(row.sourceRowId) === id)) return;
  counts.unresolved.push({ sourceTable, sourceRowId: id, reason });
}

function reconcileSourceRows(sourceDb, targetDb, sourceKey, counts) {
  const specifications = [
    ['packaging_accounts', 'novated_packaging_profiles'],
    ['novated_leases', 'novated_deeds'],
    ['lease_deduction_schedules', 'packaging_deduction_schedules'],
    ['lease_ledger_events', 'packaging_pool_transactions'],
  ];
  const reconciliation = {};
  for (const [sourceTable, targetTable] of specifications) {
    if (!hasTable(sourceDb, sourceTable)) {
      reconciliation[sourceTable] = { sourceRows: 0, mappedRows: 0, unresolvedRows: 0, unaccountedRows: 0 };
      continue;
    }
    const sourceRows = sourceDb.prepare('SELECT id FROM ' + sourceTable + ' ORDER BY id').all();
    const unresolvedIds = new Set(counts.unresolved
      .filter((row) => row.sourceTable === sourceTable)
      .map((row) => Number(row.sourceRowId)));
    let mappedRows = 0;
    for (const source of sourceRows) {
      const mapping = getMapping(targetDb, sourceKey, sourceTable, source.id);
      if (mapping) {
        assertMappedTargetExists(targetDb, mapping, targetTable);
        mappedRows++;
      } else if (!unresolvedIds.has(Number(source.id))) {
        addUnresolved(counts, sourceTable, source.id,
          'Source row has no canonical migration mapping after the migration pass.');
        unresolvedIds.add(Number(source.id));
      }
    }
    const unresolvedRows = unresolvedIds.size;
    reconciliation[sourceTable] = {
      sourceRows: sourceRows.length,
      mappedRows,
      unresolvedRows,
      unaccountedRows: sourceRows.length - mappedRows - unresolvedRows,
    };
    if (reconciliation[sourceTable].unaccountedRows !== 0) {
      throw new Error('Novated migration reconciliation failed for ' + sourceTable + '.');
    }
  }
  counts.reconciliation = reconciliation;
}

function ensureProfile(sourceDb, targetDb, sourceKey, account, counts) {
  const mapped = getMapping(targetDb, sourceKey, 'packaging_accounts', account.id);
  if (mapped) {
    assertMappedTargetExists(targetDb, mapped, 'novated_packaging_profiles');
    counts.skippedAlreadyMigrated++;
    return Number(mapped.target_row_id);
  }
  const frequency = String(account.pay_frequency || 'FORTNIGHTLY').toUpperCase();
  const validFrequency = ['WEEKLY', 'FORTNIGHTLY', 'MONTHLY'].includes(frequency) ? frequency : 'FORTNIGHTLY';
  const info = targetDb.prepare(
    'INSERT INTO novated_packaging_profiles ' +
    '(entity_id, ledger_id, employee_name, employer_name, provider_name, account_reference, pay_frequency, pre_tax_admin_fee_cents, notes) ' +
    'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(
    'default',
    Number(account.ledger_id || 1),
    String(account.employee_name || ''),
    String(account.employer_name || ''),
    String(account.provider_name || ''),
    String(account.account_ref || ''),
    validFrequency,
    cents(account.account_admin_fee_pretax || 0),
    String(account.notes || '')
  );
  const id = Number(info.lastInsertRowid);
  addMapping(targetDb, sourceKey, 'packaging_accounts', account.id, 'novated_packaging_profiles', id);
  counts.migratedProfiles++;
  return id;
}

function ensureDeed(sourceDb, targetDb, sourceKey, legacyLease, account, profileId, counts, unresolved) {
  const mapped = getMapping(targetDb, sourceKey, 'novated_leases', legacyLease.id);
  if (mapped) {
    let deed = targetDb.prepare('SELECT * FROM novated_deeds WHERE id = ?').get(Number(mapped.target_row_id));
    if (!deed) throw new Error('Migration map points to a missing canonical deed.');
    assertMappedTargetExists(targetDb, mapped, 'novated_deeds');
    const existingAgreement = targetDb.prepare(
      'SELECT agreement_id FROM employee_vehicle_agreements WHERE deed_id = ?'
    ).get(deed.id);
    if (!existingAgreement) {
      // Older importer versions stamped the technical lease row with AASB 16.
      // That is not an evidence-backed employee-vehicle assessment.
      targetDb.prepare('UPDATE lease_contracts SET accounting_standard = NULL WHERE id = ?').run(deed.contract_id);
      const agreementId = 'EMP-VEH-' + sourceKey.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 60) + '-' + legacyLease.id;
      targetDb.prepare(
        'INSERT INTO employee_vehicle_agreements (agreement_id, profile_id, deed_id, legal_wrapper_type, jurisdiction, effective_from, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)'
      ).run(
        agreementId, profileId, deed.id,
        String(legacyLease.legal_wrapper_type || 'NOVATED_DEED').toUpperCase(),
        String(legacyLease.jurisdiction || 'AU').toUpperCase(),
        String(legacyLease.lease_start_date || new Date().toISOString().slice(0, 10)),
        'novated-migration:' + sourceKey
      );
    }
    // Upgrade rows created by an earlier importer version. A migration-map hit
    // must not leave the old lossy TERMINATED mapping in place or default the
    // new review fields to NOT_REQUIRED.
    if (!String(deed.legacy_lifecycle_status || '').trim()) {
      const legacyStatus = normalizeLegacyLifecycleStatus(legacyLease.status);
      const contractStatus = mapContractStatus(legacyLease.status);
      targetDb.prepare(
        "UPDATE novated_deeds SET legacy_lifecycle_status = ?, lifecycle_reconciliation_status = ?, status = 'ACTIVE' WHERE id = ?"
      ).run(legacyStatus, lifecycleReconciliationStatus(legacyLease.status), deed.id);
      targetDb.prepare(
        "UPDATE lease_contracts SET status = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE id = ?"
      ).run(contractStatus, deed.contract_id);
      targetDb.prepare(
        "UPDATE lease_assets SET status = ? WHERE contract_id = ?"
      ).run(contractStatus === 'active' ? 'active' : 'disposed', deed.contract_id);
      deed = targetDb.prepare('SELECT * FROM novated_deeds WHERE id = ?').get(deed.id);
    }
    counts.skippedAlreadyMigrated++;
    return deed;
  }

  const marker = 'NOV-MIG-' + sourceKey.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80) + '-' + legacyLease.id;
  const existing = targetDb.prepare('SELECT id FROM lease_contracts WHERE contract_number = ?').get(marker);
  const priorUnscoped = targetDb.prepare('SELECT id FROM lease_contracts WHERE contract_number = ?')
    .get('NOV-MIG-' + legacyLease.id);
  if (existing || priorUnscoped) {
    unresolved.push({
      sourceTable: 'novated_leases',
      sourceRowId: Number(legacyLease.id),
      reason: 'A legacy marker contract exists without a matching source-aware migration-map entry; automatic adoption is unsafe.',
    });
    return null;
  }

  const status = mapContractStatus(legacyLease.status);
  const contractInfo = targetDb.prepare(
    'INSERT INTO lease_contracts (entity_id, ledger_id, role, lease_type, is_master_lease, contract_number, title, ' +
    'counterparty_name, status, currency, primary_start_date, maturity_date, structure_type, arrangement_type, accounting_standard, book_mode) ' +
    "VALUES ('default', ?, 'LESSEE', 'novated', 0, ?, ?, ?, ?, 'AUD', ?, ?, 'TRAC', 'NOVATED', NULL, 'PERSONAL')"
  ).run(
    Number(account.ledger_id || 1), marker,
    String(legacyLease.vehicle_label || 'Novated Vehicle #' + legacyLease.id),
    String(legacyLease.financier_name || account.provider_name || ''),
    status, legacyLease.lease_start_date || null, legacyLease.lease_end_date || null
  );
  const contractId = Number(contractInfo.lastInsertRowid);

  targetDb.prepare(
    'INSERT INTO lease_assets (contract_id, description, unit_cost_cents, quantity, status) VALUES (?, ?, ?, 1, ?)'
  ).run(
    contractId,
    String(legacyLease.vehicle_label || 'Novated Vehicle #' + legacyLease.id),
    cents(legacyLease.fbt_base_cost || 0),
    status === 'active' ? 'active' : 'disposed'
  );

  const deedInfo = targetDb.prepare(
    'INSERT INTO novated_deeds (contract_id, profile_id, employer_entity_id, packaging_provider_entity_id, employee_ref, ' +
    'deed_start_date, deed_end_date, vehicle_label, financier_name, legacy_contract_ref, termination_date, ' +
    'fbt_base_cost_cents, fbt_treatment, statutory_rate_bps, annual_ecm_target_cents, monthly_lease_net_cents, monthly_lease_gst_cents, ' +
    'residual_value_inc_gst_cents, residual_value_ex_gst_cents, residual_is_estimated, ato_minimum_residual_bps, midterm_as_of_date, ' +
    'opening_residual_savings_cents, opening_packaging_pool_cents, opening_journal_entry_id, latest_payout_quote_cents, ' +
    'latest_payout_quote_date, residual_asset_account_id, pool_liability_account_id, settlement_insurer_payout_cents, ' +
    'settlement_contract_payout_cents, settlement_pool_refund_cents, settlement_notes, legacy_lifecycle_status, ' +
    'lifecycle_reconciliation_status, status) ' +
    "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
  ).run(
    contractId, profileId, String(account.employer_name || ''), String(account.provider_name || ''),
    String(account.employee_name || ''), legacyLease.lease_start_date || new Date().toISOString().slice(0, 10),
    legacyLease.lease_end_date || null, String(legacyLease.vehicle_label || ''),
    String(legacyLease.financier_name || ''), String(legacyLease.contract_ref || ''),
    legacyLease.termination_date || null, cents(legacyLease.fbt_base_cost || 0),
    String(legacyLease.fbt_treatment || 'statutory_fraction'),
    Math.round(Number(legacyLease.statutory_rate || 0) * 10000),
    cents(legacyLease.annual_ecm_target || 0), cents(legacyLease.monthly_lease_net || 0),
    cents(legacyLease.monthly_lease_gst || 0), cents(legacyLease.residual_value_inc_gst || 0),
    cents(legacyLease.residual_value_ex_gst || 0), Number(legacyLease.residual_is_estimated || 0),
    legacyLease.ato_minimum_residual_bps ?? null, legacyLease.midterm_as_of_date || null,
    Number(legacyLease.opening_residual_savings_cents || 0), Number(legacyLease.opening_packaging_pool_cents || 0),
    legacyLease.opening_journal_entry_id ?? null,
    legacyLease.latest_payout_quote_cents ?? null, legacyLease.latest_payout_quote_date || null,
    legacyLease.residual_asset_account_id ?? null, legacyLease.pool_liability_account_id ?? null,
    legacyLease.settlement_insurer_payout === null || legacyLease.settlement_insurer_payout === undefined ? null : cents(legacyLease.settlement_insurer_payout),
    legacyLease.settlement_contract_payout === null || legacyLease.settlement_contract_payout === undefined ? null : cents(legacyLease.settlement_contract_payout),
    legacyLease.settlement_pool_refund === null || legacyLease.settlement_pool_refund === undefined ? null : cents(legacyLease.settlement_pool_refund),
    String(legacyLease.settlement_notes || ''), normalizeLegacyLifecycleStatus(legacyLease.status),
    lifecycleReconciliationStatus(legacyLease.status), 'ACTIVE'
  );
  const deedId = Number(deedInfo.lastInsertRowid);
  const agreementId = 'EMP-VEH-' + sourceKey.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 60) + '-' + legacyLease.id;
  targetDb.prepare(
    'INSERT INTO employee_vehicle_agreements (agreement_id, profile_id, deed_id, legal_wrapper_type, jurisdiction, effective_from, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)'
  ).run(
    agreementId, profileId, deedId,
    String(legacyLease.legal_wrapper_type || 'NOVATED_DEED').toUpperCase(),
    String(legacyLease.jurisdiction || 'AU').toUpperCase(),
    String(legacyLease.lease_start_date || new Date().toISOString().slice(0, 10)),
    'novated-migration:' + sourceKey
  );
  addMapping(targetDb, sourceKey, 'novated_leases', legacyLease.id, 'novated_deeds', deedId);
  counts.migratedContracts++;
  counts.migratedDeeds++;

  return targetDb.prepare('SELECT * FROM novated_deeds WHERE id = ?').get(deedId);
}

function migrateScheduleRows(sourceDb, targetDb, sourceKey, accountId, legacyLeaseId, profileId, deedId, counts) {
  if (!hasTable(sourceDb, 'lease_deduction_schedules')) return;
  const rows = sourceDb.prepare(
    'SELECT * FROM lease_deduction_schedules WHERE packaging_account_id = ? AND (novated_lease_id IS NULL OR novated_lease_id = ?) ORDER BY id'
  ).all(Number(accountId), Number(legacyLeaseId));
  for (const row of rows) {
    const mapped = getMapping(targetDb, sourceKey, 'lease_deduction_schedules', row.id);
    if (mapped) {
      assertMappedTargetExists(targetDb, mapped, 'packaging_deduction_schedules');
      counts.skippedAlreadyMigrated++;
      continue;
    }
    const attributedDeedId = row.novated_lease_id === null || row.novated_lease_id === undefined ? null : deedId;
    const taxType = String(row.tax_type || 'pre_tax').toLowerCase();
    const amount = cents(row.amount_per_pay || 0);
    targetDb.prepare(
      'INSERT INTO packaging_deduction_schedules (profile_id, deed_id, component_type, tax_type, amount_per_pay_cents, ' +
      'effective_from, effective_to, pay_frequency, pre_tax_amount_cents, post_tax_ecm_amount_cents, fbt_method, gst_credit_eligible) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(
      profileId, attributedDeedId, String(row.component_type || 'other'),
      taxType === 'post_tax' ? 'post_tax' : 'pre_tax', amount,
      String(row.effective_from), row.effective_to || null,
      String((targetDb.prepare('SELECT pay_frequency FROM novated_packaging_profiles WHERE id = ?').get(profileId) || {}).pay_frequency || 'FORTNIGHTLY'),
      taxType === 'post_tax' ? 0 : amount, taxType === 'post_tax' ? amount : 0,
      attributedDeedId === null ? 'ECM_STATUTORY' :
        mapFbtMethod((sourceDb.prepare('SELECT fbt_treatment FROM novated_leases WHERE id = ?').get(Number(legacyLeaseId)) || {}).fbt_treatment),
      1
    );
    const target = targetDb.prepare('SELECT last_insert_rowid() AS id').get();
    addMapping(targetDb, sourceKey, 'lease_deduction_schedules', row.id, 'packaging_deduction_schedules', Number(target.id));
    counts.migratedSchedules++;
  }
}

function migrateEventRows(sourceDb, targetDb, sourceKey, accountId, legacyLeaseId, profileId, deedId, counts) {
  if (!hasTable(sourceDb, 'lease_ledger_events')) return;
  const rows = sourceDb.prepare(
    'SELECT * FROM lease_ledger_events WHERE packaging_account_id = ? AND (novated_lease_id IS NULL OR novated_lease_id = ?) ORDER BY event_date, id'
  ).all(Number(accountId), Number(legacyLeaseId));
  for (const row of rows) {
    const mapped = getMapping(targetDb, sourceKey, 'lease_ledger_events', row.id);
    if (mapped) {
      assertMappedTargetExists(targetDb, mapped, 'packaging_pool_transactions');
      counts.skippedAlreadyMigrated++;
      continue;
    }
    const attributedDeedId = row.novated_lease_id === null || row.novated_lease_id === undefined ? null : deedId;
    const preTax = cents(row.pre_tax_amount || 0);
    const postTax = cents(row.post_tax_amount || 0);
    const signedAmount = preTax + postTax;
    const eventType = String(row.event_type || '').toLowerCase();
    const isSignedAdjustment = eventType === 'write_off_settlement' || eventType === 'pool_adjustment';
    const gross = isSignedAdjustment ? Math.abs(signedAmount) : signedAmount;
    const gst = cents(row.gst_credit_amount || 0);
    const txType = mapPoolTxType(row.event_type, signedAmount);
    const net = isSignedAdjustment ? signedAmount - gst : gross - gst;
    const txInfo = targetDb.prepare(
      'INSERT INTO packaging_pool_transactions (profile_id, deed_id, tx_date, tx_type, source_event_type, gross_amount_cents, ' +
      'gst_amount_cents, net_amount_cents, pre_tax_amount_cents, post_tax_amount_cents, journal_entry_id, memo, external_ref) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(
      profileId, attributedDeedId, String(row.event_date), txType, String(row.event_type || ''),
      gross, gst, net, preTax, postTax, row.journal_entry_id ?? null,
      String(row.memo || ''), 'LEGACY-' + sourceKey + '-' + row.id
    );
    const targetId = Number(txInfo.lastInsertRowid);
    addMapping(targetDb, sourceKey, 'lease_ledger_events', row.id, 'packaging_pool_transactions', targetId);
    counts.migratedTransactions++;
  }
}

export function migrateLegacyNovatedToLeasing(sourceDb, targetLeasingDb, sourceKey) {
  const origin = safeSourceKey(sourceKey);
  const counts = {
    sourceKey: origin,
    migratedProfiles: 0,
    migratedContracts: 0,
    migratedDeeds: 0,
    migratedSchedules: 0,
    migratedTransactions: 0,
    lifecycleReviewRequired: 0,
    skippedAlreadyMigrated: 0,
    unresolved: [],
    source: {},
    target: {},
  };
  if (!sourceDb || !targetLeasingDb) return counts;
  if (!hasTable(sourceDb, 'packaging_accounts') || !hasTable(sourceDb, 'novated_leases')) return counts;

  const accounts = sourceDb.prepare('SELECT * FROM packaging_accounts ORDER BY id').all();
  const leases = sourceDb.prepare('SELECT * FROM novated_leases ORDER BY id').all();
  counts.source = {
    packagingAccounts: accounts.length,
    novatedLeases: leases.length,
    schedules: hasTable(sourceDb, 'lease_deduction_schedules')
      ? Number(sourceDb.prepare('SELECT COUNT(*) AS c FROM lease_deduction_schedules').get().c) : 0,
    events: hasTable(sourceDb, 'lease_ledger_events')
      ? Number(sourceDb.prepare('SELECT COUNT(*) AS c FROM lease_ledger_events').get().c) : 0,
  };

  const accountIds = new Set(accounts.map((account) => Number(account.id)));
  for (const lease of leases) {
    if (!accountIds.has(Number(lease.packaging_account_id))) {
      addUnresolved(counts, 'novated_leases', lease.id,
        'The source lease references a missing packaging account.');
    }
  }

  const leasesByAccount = new Map();
  for (const lease of leases) {
    const key = Number(lease.packaging_account_id);
    const list = leasesByAccount.get(key) || [];
    list.push(lease);
    leasesByAccount.set(key, list);
  }

  for (const account of accounts) {
    targetLeasingDb.exec('BEGIN IMMEDIATE;');
    try {
      const profileId = ensureProfile(sourceDb, targetLeasingDb, origin, account, counts);
      const accountLeases = leasesByAccount.get(Number(account.id)) || [];
      for (const lease of accountLeases) {
        const deed = ensureDeed(sourceDb, targetLeasingDb, origin, lease, account, profileId, counts, counts.unresolved);
        if (!deed) {
          addUnresolved(counts, 'novated_leases', lease.id,
            'A canonical deed could not be safely adopted or created; its deed-attributed child rows remain unresolved.');
          continue;
        }
        migrateScheduleRows(sourceDb, targetLeasingDb, origin, account.id, lease.id, profileId, deed.id, counts);
        migrateEventRows(sourceDb, targetLeasingDb, origin, account.id, lease.id, profileId, deed.id, counts);
      }
      // Account-level rows are selected exactly once, even when the account has several deeds.
      if (accountLeases.length === 0) {
        migrateScheduleRows(sourceDb, targetLeasingDb, origin, account.id, -1, profileId, null, counts);
        migrateEventRows(sourceDb, targetLeasingDb, origin, account.id, -1, profileId, null, counts);
      } else {
        migrateScheduleRows(sourceDb, targetLeasingDb, origin, account.id, -1, profileId, null, counts);
        migrateEventRows(sourceDb, targetLeasingDb, origin, account.id, -1, profileId, null, counts);
      }
      targetLeasingDb.exec('COMMIT;');
    } catch (error) {
      try { targetLeasingDb.exec('ROLLBACK;'); } catch { /* preserve original failure */ }
      throw error;
    }
  }

  counts.lifecycleReviewRequired = Number(targetLeasingDb.prepare(
    "SELECT COUNT(*) AS c FROM novated_deeds WHERE lifecycle_reconciliation_status = 'REVIEW_REQUIRED' " +
    "AND contract_id IN (SELECT target_row_id FROM novated_migration_map WHERE source_key = ? AND source_table = 'novated_leases')"
  ).get(origin).c);

  // Recompute the profile-wide running balance in stable business-date/row order.
  const profileIds = targetLeasingDb.prepare(
    'SELECT target_row_id FROM novated_migration_map WHERE source_key = ? AND source_table = ? ORDER BY source_row_id'
  ).all(origin, 'packaging_accounts').map((row) => Number(row.target_row_id));
  const rowsForBalance = targetLeasingDb.prepare(
    'SELECT id, tx_type, gross_amount_cents FROM packaging_pool_transactions WHERE profile_id = ? ORDER BY tx_date, id'
  );
  const updateBalance = targetLeasingDb.prepare('UPDATE packaging_pool_transactions SET running_pool_balance_cents = ? WHERE id = ?');
  for (const profileId of profileIds) {
    let balance = 0;
    for (const row of rowsForBalance.all(profileId)) {
      balance += (row.tx_type === 'DEDUCTION_INFLOW' || row.tx_type === 'REFUND' ? 1 : -1) * Number(row.gross_amount_cents || 0);
      updateBalance.run(balance, row.id);
    }
  }

  // Every source row must be represented by a verified mapping or an explicit
  // unresolved record. This catches orphaned child rows and deed rows skipped
  // after an unsafe marker collision instead of reporting a misleading success.
  reconcileSourceRows(sourceDb, targetLeasingDb, origin, counts);

  counts.target = {
    profiles: Number(targetLeasingDb.prepare('SELECT COUNT(*) AS c FROM novated_packaging_profiles').get().c),
    deeds: Number(targetLeasingDb.prepare('SELECT COUNT(*) AS c FROM novated_deeds').get().c),
    schedules: Number(targetLeasingDb.prepare('SELECT COUNT(*) AS c FROM packaging_deduction_schedules').get().c),
    transactions: Number(targetLeasingDb.prepare('SELECT COUNT(*) AS c FROM packaging_pool_transactions').get().c),
  };
  counts.complete = counts.unresolved.length === 0 && counts.lifecycleReviewRequired === 0 &&
    Object.values(counts.reconciliation).every((row) => row.unaccountedRows === 0);
  return counts;
}

export function migrateLegacyNovatedFileIfExists(sourceDbPath, targetLeasingDb, sourceKey) {
  if (!sourceDbPath || sourceDbPath === ':memory:' || !fs.existsSync(sourceDbPath)) {
    return { sourceKey: safeSourceKey(sourceKey), migratedProfiles: 0, migratedContracts: 0, migratedDeeds: 0,
      migratedSchedules: 0, migratedTransactions: 0, lifecycleReviewRequired: 0, skippedAlreadyMigrated: 0, unresolved: [], source: {}, target: {} };
  }
  const src = new DatabaseSync(sourceDbPath, { readOnly: true });
  try {
    return migrateLegacyNovatedToLeasing(src, targetLeasingDb, sourceKey);
  } finally {
    try { src.close(); } catch { /* ignore */ }
  }
}
