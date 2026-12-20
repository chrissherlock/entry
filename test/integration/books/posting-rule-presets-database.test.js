import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { seedDefaultPostingRulesForModules } from '../../../src/models/accounting/posting-rule-presets.js';

describe('Posting Rule Presets Engine — Database Integration Tests', () => {
  let tmpDir;
  let db;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-pr-presets-'));
    db = createDatabase(path.join(tmpDir, 'books.db'));
  });

  afterEach(() => {
    try {
      db?.close();
    } finally {
      if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
      db = null;
      tmpDir = null;
    }
  });

  it('seeds Personal (non-GST) posting rules non-destructively, creates missing standard accounts, and is idempotent on re-run', () => {
    const first = seedDefaultPostingRulesForModules(db, {
      ledgerId: 1,
      modules: ['leases', 'loans', 'investments'],
      gstRegistered: false,
      actor: 'admin',
    });

    assert.deepEqual(first.modulesProcessed, ['leases', 'loans', 'investments']);
    assert.ok(first.rulesCreated >= 10, `Expected >= 10 rules created, got ${first.rulesCreated}`);
    assert.equal(first.rulesSkippedExisting, 0);
    assert.ok(first.accountsCreated.some((a) => a.code === '1450'), 'Should auto-create Investment Holdings (1450)');

    // No GST rules should be seeded when gstRegistered === false
    const gstRules = db.prepare("SELECT COUNT(*) AS c FROM posting_rules WHERE tax_treatment = 'TAX_INCLUSIVE'").get().c;
    assert.equal(gstRules, 0);

    // Re-running is 100% idempotent (0 created, all skipped, 0 accounts created)
    const second = seedDefaultPostingRulesForModules(db, {
      ledgerId: 1,
      modules: ['leases', 'loans', 'investments'],
      gstRegistered: false,
      actor: 'admin',
    });
    assert.equal(second.rulesCreated, 0);
    assert.equal(second.rulesSkippedExisting, first.rulesCreated);
    assert.equal(second.accountsCreated.length, 0);
  });

  it('seeds AU 10% GST (TAX_INCLUSIVE, 1000 bps) rules when gstRegistered === true without overwriting custom Admin rules', () => {
    // Seed payables with gstRegistered = true
    const seeded = seedDefaultPostingRulesForModules(db, {
      ledgerId: 1,
      modules: ['payables'],
      gstRegistered: true,
      actor: 'admin',
    });
    assert.equal(seeded.rulesCreated, 3); // bill_posted NONE, bill_posted TAX_INCLUSIVE, bill_paid NONE

    const gstRule = db
      .prepare("SELECT id, tax_rate_bps AS bps, description_template AS tpl FROM posting_rules WHERE event_type = 'payables.bill_posted' AND tax_treatment = 'TAX_INCLUSIVE'")
      .get();
    assert.ok(gstRule);
    assert.equal(gstRule.bps, 1000);

    // Admin customizes the description_template on that rule
    db.prepare("UPDATE posting_rules SET description_template = 'Custom AP Rule' WHERE id = ?").run(gstRule.id);

    // Re-seeding must NOT overwrite the Admin's customized rule
    seedDefaultPostingRulesForModules(db, {
      ledgerId: 1,
      modules: ['payables'],
      gstRegistered: true,
      actor: 'admin',
    });
    const after = db.prepare('SELECT description_template AS tpl FROM posting_rules WHERE id = ?').get(gstRule.id);
    assert.equal(after.tpl, 'Custom AP Rule');
  });
});
