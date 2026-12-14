import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDatabase } from '../src/models/ledger/db.js';
import { createCatalog } from '../src/models/catalog/catalog.js';
import { createApp } from '../src/app.js';
import { seedDefaultPostingRulesForModules } from '../src/models/accounting/posting-rule-presets.js';

describe('Posting Rule Presets Engine — Unit Tests', () => {
  let tmpDir;
  let db;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-pr-presets-'));
    db = createDatabase(path.join(tmpDir, 'books.db'));
  });

  afterEach(() => {
    db?.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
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


describe('Posting Rule Presets — Auto-Seeding & HTTP Integration Tests', () => {
  it('auto-seeds default Posting Rules on createSystem, on enabling a new module, and via POST /api/v1/posting-rules/seed-defaults', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-pr-http-'));
    const catalog = createCatalog(tmpDir, {
      initialAdmin: { username: 'sysadmin', password: 'CatalogPassword123!' },
    });

    const sys = catalog.createSystem(
      {
        name: 'Preset ERP',
        currency: 'AUD',
        environment: 'prod',
        initialAdmin: {
          username: 'erp.admin',
          givenName: 'Alex',
          familyName: 'Admin',
          password: 'ErpAdminPassword123!',
          adminRole: 'admin',
        },
      },
      'sysadmin'
    );

    const ctx = catalog.getSystemContext(sys.slug);
    // 1. Auto-seeded on createSystem for default active modules (leases, loans, stock, payroll)
    const initialCount = ctx.db.prepare('SELECT COUNT(*) AS c FROM posting_rules').get().c;
    assert.ok(initialCount >= 10, `Expected >= 10 auto-seeded rules on createSystem, got ${initialCount}`);

    // 2. Enabling/provisioning Entry.Investments automatically seeds investment.* rules
    catalog.provisionErpModules(sys.id, ['investments'], 'sysadmin');
    const invRules = ctx.db.prepare("SELECT COUNT(*) AS c FROM posting_rules WHERE module_key = 'entry.investments'").get().c;
    assert.equal(invRules, 4);

    // 3. HTTP POST /api/v1/posting-rules/seed-defaults under Admin Duty
    const app = createApp(catalog, { erpDataDir: tmpDir });
    const server = app.listen(0);
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
      const loginRes = await fetch(`${base}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: 'erp.admin',
          password: 'ErpAdminPassword123!',
          duty: 'admin',
          systemSlug: sys.slug,
        }),
      });
      assert.equal(loginRes.status, 200);
      const cookie = loginRes.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');

      const seedRes = await fetch(`${base}/api/v1/posting-rules/seed-defaults`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: cookie },
        body: JSON.stringify({ modules: ['treasury'] }),
      });
      assert.equal(seedRes.status, 200);
      const seedBody = await seedRes.json();
      assert.equal(seedBody.rulesCreated, 3);
      assert.deepEqual(seedBody.modulesProcessed, ['treasury']);
    } finally {
      server.close();
      catalog.closeAll?.();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
