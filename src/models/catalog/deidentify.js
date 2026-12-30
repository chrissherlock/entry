/**
 * Deterministic PII scrubbing for cloned system databases, pseudonymising
 * contacts, employees, users, and free text while stripping attachments
 * and preserving ledger invariants. Copied user credentials are discarded.
 */

import { utcNowIso } from '../../../packages/shared-runtime/index.js';

function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function pad3(n) {
  return String(n).padStart(3, '0');
}

function quoteSqlIdentifier(identifier) {
  return `"${String(identifier).replaceAll('"', '""')}"`;
}

function collectUsernameAttributionValues(db) {
  const tables = db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
  ).all();
  const values = [];
  for (const { name: tableName } of tables) {
    if (tableName === 'audit_logs') continue;
    const quotedTable = quoteSqlIdentifier(tableName);
    const columns = db.prepare(`PRAGMA table_info(${quotedTable})`).all();
    for (const column of columns) {
      if (!String(column.name || '').toLowerCase().endsWith('_username')) continue;
      const quotedColumn = quoteSqlIdentifier(column.name);
      values.push(...db.prepare(
        `SELECT DISTINCT TRIM(CAST(${quotedColumn} AS TEXT)) AS value
         FROM ${quotedTable}
         WHERE ${quotedColumn} IS NOT NULL AND TRIM(CAST(${quotedColumn} AS TEXT)) <> ''`
      ).all().map((row) => String(row.value || '').trim()));
    }
  }
  return values;
}

function pseudonymizeUsernameAttribution(db, userPseudonyms) {
  const tables = db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
  ).all();
  const attributionColumns = [];
  const unknownValues = new Set();
  const preservedSystemActors = new Set(['system', 'anonymous', 'unknown', 'service']);

  for (const { name: tableName } of tables) {
    // Source audit rows are deliberately replaced by one fresh genesis event later.
    if (tableName === 'audit_logs') continue;
    const quotedTable = quoteSqlIdentifier(tableName);
    const columns = db.prepare(`PRAGMA table_info(${quotedTable})`).all();
    for (const column of columns) {
      if (!String(column.name || '').toLowerCase().endsWith('_username')) continue;
      const quotedColumn = quoteSqlIdentifier(column.name);
      const values = db.prepare(
        `SELECT DISTINCT TRIM(CAST(${quotedColumn} AS TEXT)) AS value
         FROM ${quotedTable}
         WHERE ${quotedColumn} IS NOT NULL AND TRIM(CAST(${quotedColumn} AS TEXT)) <> ''`
      ).all();
      attributionColumns.push({ quotedTable, quotedColumn, values });
      for (const row of values) {
        const key = String(row.value || '').trim().toLowerCase();
        if (key && !userPseudonyms.has(key) && !preservedSystemActors.has(key)) unknownValues.add(key);
      }
    }
  }

  const sourceIdentifiers = new Set([...unknownValues, ...userPseudonyms.keys()]);
  let actorPrefix = 'sandbox-actor-';
  let actorSuffix = 0;
  const actorPseudonymCollides = (prefix) => [...unknownValues].some((_, index) =>
    sourceIdentifiers.has(`${prefix}${String(index + 1).padStart(3, '0')}`)
  );
  while (actorPseudonymCollides(actorPrefix)) {
    actorSuffix += 1;
    actorPrefix = `sandbox-clone-actor-${actorSuffix}-`;
  }
  const unknownPseudonyms = new Map(
    [...unknownValues].sort().map((value, index) => [
      value,
      `${actorPrefix}${String(index + 1).padStart(3, '0')}`,
    ])
  );
  let pseudonymisedRows = 0;

  for (const { quotedTable, quotedColumn, values } of attributionColumns) {
    const update = db.prepare(
      `UPDATE ${quotedTable}
       SET ${quotedColumn} = ?
       WHERE LOWER(TRIM(CAST(${quotedColumn} AS TEXT))) = ?`
    );
    for (const row of values) {
      const key = String(row.value || '').trim().toLowerCase();
      const pseudonym = userPseudonyms.get(key) || unknownPseudonyms.get(key);
      if (!pseudonym) continue;
      const result = update.run(pseudonym, key);
      pseudonymisedRows += Number(result.changes || 0);
    }
  }

  return pseudonymisedRows;
}

/**
 * Scrubs emails, phone numbers, tax IDs / ABNs, and known PII names from free-text fields.
 */
export function scrubPiiText(text, replacements = []) {
  if (typeof text !== 'string' || !text) return text || '';
  let out = text;

  // Replace known real names (longest first to avoid partial collisions)
  for (const [pattern, replacement] of replacements) {
    out = out.replace(pattern, replacement);
  }

  // Redact email addresses
  out = out.replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, '[redacted-email]');

  // Redact phone numbers (international or local >= 8 digits)
  out = out.replace(/(?:\+?\d[\d\s\-()]{7,}\d)/g, (match) => {
    const digits = match.replace(/\D/g, '');
    // Preserve ISO dates like 2025-07-01 (8 digits with YYYY-MM-DD)
    if (/^\d{4}-\d{2}-\d{2}$/.test(match.trim())) return match;
    if (digits.length >= 8 && digits.length <= 15) return '[redacted-number]';
    return match;
  });

  return out;
}

/**
 * Deterministically de-identifies PII, credentials, sessions, and attachments inside
 * a cloned SQLite system database while preserving 100% of double-entry balance invariants.
 */
/**
 * Disable copied external principals and webhook endpoints before a cloned or
 * restored Books database can be activated. Secret material is discarded, not
 * merely hidden behind an inactive flag.
 */
export function invalidateExternalIntegrationState(db) {
  const tables = new Set(db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"
  ).all().map((row) => row.name));
  const nowIso = utcNowIso();
  const result = { integrationsDisabled: 0, webhookSubscriptionsDisabled: 0, webhookSecretsCleared: 0 };

  if (tables.has('integrations')) {
    const columns = new Set(db.prepare('PRAGMA table_info("integrations")').all().map((row) => row.name));
    if (columns.has('is_disabled')) {
      const updated = columns.has('updated_at')
        ? db.prepare('UPDATE integrations SET is_disabled = 1, updated_at = ? WHERE is_disabled != 1').run(nowIso)
        : db.prepare('UPDATE integrations SET is_disabled = 1 WHERE is_disabled != 1').run();
      result.integrationsDisabled = Number(updated.changes || 0);
    }
  }

  if (tables.has('webhook_subscriptions')) {
    const columns = new Set(db.prepare('PRAGMA table_info("webhook_subscriptions")').all().map((row) => row.name));
    const assignments = [];
    if (columns.has('is_active')) assignments.push('is_active = 0');
    if (columns.has('signing_secret')) assignments.push("signing_secret = ''");
    if (columns.has('previous_signing_secret')) assignments.push("previous_signing_secret = ''");
    if (columns.has('updated_at')) assignments.push('updated_at = ?');
    if (assignments.length) {
      const params = assignments.includes('updated_at = ?') ? [nowIso] : [];
      const updated = db.prepare(`UPDATE webhook_subscriptions SET ${assignments.join(', ')} WHERE ${[
        columns.has('is_active') ? 'is_active != 0' : null,
        columns.has('signing_secret') ? "signing_secret != ''" : null,
        columns.has('previous_signing_secret') ? "previous_signing_secret != ''" : null,
      ].filter(Boolean).join(' OR ') || '1 = 0'}`).run(...params);
      result.webhookSubscriptionsDisabled = columns.has('is_active') ? Number(updated.changes || 0) : 0;
      result.webhookSecretsCleared = Number(updated.changes || 0);
    }
  }
  return result;
}

export function deidentifySystemDatabase(
  db,
  {
    sourceName = 'Production',
    actorUsername = 'admin',
  } = {}
) {
  const nowIso = utcNowIso();

  const summary = {
    contactsScrubbed: 0,
    employeesScrubbed: 0,
    usersScrubbed: 0,
    usernameAttributionsPseudonymised: 0,
    attachmentsStripped: 0,
    sessionsWiped: 0,
    revokedApiTokens: 0,
    integrationsDisabled: 0,
    webhookSubscriptionsDisabled: 0,
    webhookSecretsCleared: 0,
    textRecordsScrubbed: 0,
  };

  const replacementPairs = [];
  const addReplacement = (realValue, pseudo) => {
    const clean = String(realValue || '').trim();
    if (clean.length >= 3) {
      replacementPairs.push([clean, pseudo]);
    }
  };

  db.exec('BEGIN IMMEDIATE');
  try {
    // 1. Wipe all active sessions
    const sessInfo = db.prepare('DELETE FROM sessions').run();
    summary.sessionsWiped = Number(sessInfo.changes || 0);
    const apiTokenTable = db.prepare(
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'api_tokens'"
    ).get();
    if (apiTokenTable) {
      const tokenInfo = db.prepare('DELETE FROM api_tokens').run();
      summary.revokedApiTokens = Number(tokenInfo.changes || 0);
    }

    Object.assign(summary, invalidateExternalIntegrationState(db));

    // 2. Strip all receipt / PDF attachment metadata (binary directory is never copied)
    const attInfo = db.prepare('DELETE FROM entry_attachments').run();
    summary.attachmentsStripped = Number(attInfo.changes || 0);

    // 3. Pseudonymise Contacts (Vendors / Customers)
    const contacts = db
      .prepare('SELECT id, contact_type AS contactType, name FROM contacts ORDER BY id ASC')
      .all();
    let vendorIdx = 0;
    let customerIdx = 0;
    let otherIdx = 0;
    const updateContact = db.prepare(
      `UPDATE contacts
       SET name = ?, email = ?, phone = '', tax_id = '', address = 'Redacted Address', notes = ''
       WHERE id = ?`
    );
    for (const c of contacts) {
      let pseudo;
      if (c.contactType === 'vendor') {
        vendorIdx += 1;
        pseudo = `Vendor ${pad3(vendorIdx)}`;
      } else if (c.contactType === 'customer') {
        customerIdx += 1;
        pseudo = `Customer ${pad3(customerIdx)}`;
      } else {
        otherIdx += 1;
        pseudo = `Contact ${pad3(otherIdx)}`;
      }
      addReplacement(c.name, pseudo);
      const pseudoEmail = `contact${pad3(c.id)}@redacted.invalid`;
      updateContact.run(pseudo, pseudoEmail, c.id);
      summary.contactsScrubbed += 1;
    }

    // 4. Pseudonymise Payroll Employee Names (deterministic per distinct employee name)
    const payrollRows = db
      .prepare('SELECT id, employee_name AS employeeName FROM payroll_lines ORDER BY id ASC')
      .all();
    const employeeMap = new Map();
    const updatePayrollLine = db.prepare('UPDATE payroll_lines SET employee_name = ? WHERE id = ?');
    for (const row of payrollRows) {
      const key = String(row.employeeName || '').trim().toLowerCase();
      if (!employeeMap.has(key)) {
        const pseudo = `Employee ${pad3(employeeMap.size + 1)}`;
        employeeMap.set(key, pseudo);
        addReplacement(row.employeeName, pseudo);
      }
      updatePayrollLine.run(employeeMap.get(key), row.id);
      summary.employeesScrubbed += 1;
    }

    // 5. Pseudonymise users and discard copied credentials before the target can activate.
    const users = db
      .prepare(
        `SELECT id, username, email, given_name AS givenName, family_name AS familyName,
                full_name AS fullName, display_name AS displayName,
                admin_role AS adminRole
         FROM users ORDER BY id ASC`
      )
      .all();
    const userPseudonyms = new Map();
    const sourceIdentityValues = new Set(
      [
        ...users.flatMap((user) => [user.username, user.email]),
        ...collectUsernameAttributionValues(db),
      ].map((value) => String(value || '').trim().toLowerCase()).filter(Boolean)
    );
    let pseudonymPrefix = 'sandbox-user-';
    let pseudonymSuffix = 0;
    const pseudonymCollidesWithSource = (prefix) => users.some((user) => {
      const suffix = String(user.id).padStart(6, '0');
      return sourceIdentityValues.has(`${prefix}${suffix}`.toLowerCase()) ||
        sourceIdentityValues.has(`${prefix}${suffix}@redacted.invalid`.toLowerCase());
    });
    while (pseudonymCollidesWithSource(pseudonymPrefix)) {
      pseudonymSuffix += 1;
      pseudonymPrefix = `sandbox-clone-user-${pseudonymSuffix}-`;
    }

    const originalUsernames = new Set(
      users.map((user) => String(user.username || '').trim().toLowerCase()).filter(Boolean)
    );
    let temporaryPrefix = 'entry-deidentify-pending-';
    let temporarySuffix = 0;
    while (users.some((user) => originalUsernames.has(
      `${temporaryPrefix}${user.id}`.toLowerCase()
    ))) {
      temporarySuffix += 1;
      temporaryPrefix = `entry-deidentify-pending-${temporarySuffix}-`;
    }
    const setTemporaryUsername = db.prepare('UPDATE users SET username = ? WHERE id = ?');
    for (const user of users) {
      setTemporaryUsername.run(`${temporaryPrefix}${user.id}`, user.id);
    }
    const updateUser = db.prepare(
      `UPDATE users
       SET username = ?,
           email = ?,
           title = '',
           given_name = ?,
           middle_names = '',
           family_name = ?,
           suffix = '',
           full_name = ?,
           display_name = ?,
           password_hash = '',
           admin_password_hash = '',
           has_default_password = 0,
           must_change_password = 1,
           is_disabled = 1,
           pending_admin_confirmation = 0
       WHERE id = ?`
    );
    users.forEach((u) => {
      const num = String(u.id).padStart(6, '0');
      const pseudoUsername = `${pseudonymPrefix}${num}`;
      const pseudoEmail = `${pseudonymPrefix}${num}@redacted.invalid`;
      const pseudoGiven = 'Sandbox';
      const pseudoFamily = `User ${pad3(u.id)}`;
      const pseudoFull = `Sandbox User ${pad3(u.id)}`;
      const usernameKey = String(u.username || '').trim().toLowerCase();
      if (usernameKey) userPseudonyms.set(usernameKey, pseudoUsername);
      const emailKey = String(u.email || '').trim().toLowerCase();
      if (emailKey && !userPseudonyms.has(emailKey)) userPseudonyms.set(emailKey, pseudoUsername);
      addReplacement(u.username, pseudoUsername);
      addReplacement(u.email, pseudoEmail);
      addReplacement(u.fullName, pseudoFull);
      addReplacement(u.displayName, pseudoFull);
      updateUser.run(
        pseudoUsername,
        pseudoEmail,
        pseudoGiven,
        pseudoFamily,
        pseudoFull,
        pseudoFull,
        u.id
      );
      summary.usersScrubbed += 1;
    });
    summary.usernameAttributionsPseudonymised = pseudonymizeUsernameAttribution(db, userPseudonyms);

    // 6. Redact Tax ID / ABN in tax_settings
    db.prepare(
      `UPDATE tax_settings
       SET tax_id_number = CASE WHEN tax_id_number != '' THEN '00 000 000 000' ELSE '' END,
           updated_at = ?`
    ).run(nowIso);

    // Compile regex replacements (longest strings first)
    replacementPairs.sort((a, b) => b[0].length - a[0].length);
    const compiledReplacements = replacementPairs.map(([real, pseudo]) => [
      new RegExp(escapeRegExp(real), 'gi'),
      pseudo,
    ]);

    // 7. Scrub free-text fields across transactional tables while preserving all amounts & dates
    const scrubTableFields = (table, idCol, cols) => {
      const rows = db.prepare(`SELECT ${idCol} AS id, ${cols.join(', ')} FROM ${table}`).all();
      if (!rows.length) return;
      const setClause = cols.map((c) => `${c} = ?`).join(', ');
      const stmt = db.prepare(`UPDATE ${table} SET ${setClause} WHERE ${idCol} = ?`);
      for (const row of rows) {
        let changed = false;
        const vals = cols.map((c) => {
          const orig = row[c];
          if (typeof orig !== 'string' || !orig) return orig ?? '';
          const scrubbed = scrubPiiText(orig, compiledReplacements);
          if (scrubbed !== orig) changed = true;
          return scrubbed;
        });
        if (changed) {
          stmt.run(...vals, row.id);
          summary.textRecordsScrubbed += 1;
        }
      }
    };

    // Temporarily suspend journal description immutability trigger on this de-identified clone
    db.exec('DROP TRIGGER IF EXISTS trg_journal_entries_immutable_core;');
    scrubTableFields('journal_entries', 'id', ['description', 'merchant', 'void_reason']);
    db.exec(`
      CREATE TRIGGER IF NOT EXISTS trg_journal_entries_immutable_core
      BEFORE UPDATE ON journal_entries
      WHEN OLD.entry_date != NEW.entry_date
        OR OLD.description != NEW.description
        OR OLD.entry_type != NEW.entry_type
        OR OLD.ledger_id != NEW.ledger_id
      BEGIN
        SELECT RAISE(ABORT, 'Posted journal entry core fields (date, description, type, ledger) are immutable.');
      END;
    `);
    scrubTableFields('journal_lines', 'id', ['memo']);
    scrubTableFields('bills', 'id', ['description']);
    scrubTableFields('invoices', 'id', ['description']);
    scrubTableFields('purchase_orders', 'id', ['description']);
    scrubTableFields('credit_memos', 'id', ['reason']);
    scrubTableFields('receipt_items', 'id', ['item_name', 'notes']);

    // 8. Replace production audit logs with a single de-identified genesis audit record
    db.prepare('DELETE FROM audit_logs').run();
    db.prepare(
      `INSERT INTO audit_logs (actor_user_id, actor_username, actor_duty, actor_role, action, target_type, target_id, target_label, details_json, created_at)
       VALUES (NULL, ?, 'system', 'catalog_admin', 'system.deidentify_clone', 'system', '', ?, ?, ?)`
    ).run(
      actorUsername,
      `De-identified sandbox clone created from "${sourceName}"`,
      JSON.stringify(summary),
      nowIso
    );

    db.exec('COMMIT');
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore
    }
    throw err;
  }

  return summary;
}
