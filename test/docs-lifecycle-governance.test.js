import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const PLANS_ROOT = path.join(ROOT, 'devdocs', 'plans');
const ALLOWED_STATUSES = new Set(['Proposed', 'Approved', 'In Progress', 'Implemented', 'Superseded']);
const LEGACY_COMPLETED_WITHOUT_METADATA = new Set([
  // Historical completion records predate the lifecycle standard. Keep this
  // explicit migration list until each record is annotated; new files cannot
  // silently join the legacy set.
  '2026-11-08-control_account_enforcement_implementation_plan.md',
  '2026-11-20-entry_tax_mini_spec.md',
  '2026-11-30-phase-1-account-taxonomy-contra-accounts-archiving-and-cost-centers.md',
  '2026-11-30-phase-10-enterprise-controls-inventory-and-payroll.md',
  '2026-11-30-phase-2-financial-statements-and-as-of-trial-balance.md',
  '2026-11-30-phase-3-bank-and-credit-card-reconciliation.md',
  '2026-11-30-phase-4-budgeting-and-variance-analysis.md',
  '2026-11-30-phase-5-adjusting-entries-auto-reversals-and-recurring-templates.md',
  '2026-11-30-phase-6-monthly-fiscal-periods-and-closing-checklist.md',
  '2026-11-30-phase-7-fixed-assets-depreciation-and-amortization-schedules.md',
  '2026-11-30-phase-8-contacts-and-accounts-payable-subledger.md',
  '2026-11-30-phase-9-accounts-receivable-subledger-and-statements.md',
  '2026-11-30-user-manual-and-accountancy-training-plan.md',
  '2026-12-04-home-loan-offset-daily-interest-audit-module-plan.md',
  '2026-12-04-novated_lease_tax_savings_implementation_plan.md',
  '2026-12-04-optional-business-metadata-for-expenses-implementation_plan.md',
  '2026-12-04-public-api-first-and-hardening.md',
  '2026-12-04-tax-deductible-giving-implementation_plan.md',
  '2026-12-06-application_logging_and_error_surfacing_plan.md',
  '2026-12-06-multi-currency-foreign-exchange-plan.md',
  '2026-12-07-unified_erp_module_architecture_plan.md',
  '2026-12-08-entry_books_gap_analysis_priority_roadmap.md',
  '2026-12-08-entry_leasing_module_implementation_plan.md',
  '2026-12-08-erp-rearchitecture-plan.md'
]);

function markdownFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return markdownFiles(full);
    return entry.isFile() && entry.name.endsWith('.md') ? [full] : [];
  });
}

function validateLifecycle(fullPath, { allowLegacy = false } = {}) {
  const rel = path.relative(ROOT, fullPath);
  const content = fs.readFileSync(fullPath, 'utf8');
  const statusMatch = content.match(/>\\s*\\*\\*Status:\\*\\*\\s*`([^`]+)`/);
  if (!statusMatch && allowLegacy && LEGACY_COMPLETED_WITHOUT_METADATA.has(path.basename(fullPath))) return;
  assert.ok(statusMatch, `${rel} is missing standardized Status metadata`);
  assert.ok(ALLOWED_STATUSES.has(statusMatch[1]), `${rel} has invalid Status "${statusMatch[1]}"`);
  assert.match(content, />\\s*\\*\\*Updated:\\*\\*\\s*`?\\d{4}-\\d{2}-\\d{2}`?/, `${rel} is missing Updated date`);
  assert.match(content, />\\s*\\*\\*Owner:\\*\\*\\s*.+/, `${rel} is missing Owner`);
  if (statusMatch[1] === 'Superseded') {
    const supMatch = content.match(/>\\s*\\*\\*Superseded By:\\*\\*\\s*\\[[^\\]]+\\]\\(([^)]+)\\)/);
    assert.ok(supMatch, `${rel} is marked Superseded but missing a Superseded By link`);
    const target = path.resolve(path.dirname(fullPath), supMatch[1]);
    assert.equal(fs.existsSync(target), true, `${rel} Superseded By target does not exist: ${supMatch[1]}`);
  }
}

test('#69: Primary entry points identify one authoritative Master ERP Roadmap', () => {
  const masterRel = 'devdocs/plans/2026-12-10-entry_erp_unified_roadmap.md';
  assert.equal(fs.existsSync(path.join(ROOT, masterRel)), true);
  for (const doc of ['README.md', 'ARCHITECTURE.md']) {
    const content = fs.readFileSync(path.join(ROOT, doc), 'utf8');
    assert.ok(content.includes(masterRel), `${doc} must link to the authoritative Master ERP Roadmap`);
  }
  const devdocsReadme = fs.readFileSync(path.join(ROOT, 'devdocs', 'README.md'), 'utf8');
  assert.ok(devdocsReadme.includes('2026-12-10-entry_erp_unified_roadmap.md'));
  assert.ok(devdocsReadme.includes('Six-Level Documentation Hierarchy'));
});

test('#69: Active and completed plans follow lifecycle metadata governance', () => {
  const active = markdownFiles(PLANS_ROOT).filter((p) => !p.includes(path.join('plans', 'completed') + path.sep) && !p.includes(path.join('plans', 'misc') + path.sep));
  const completed = markdownFiles(path.join(PLANS_ROOT, 'completed'));
  assert.ok(active.length >= 3);
  assert.ok(completed.length >= 20);
  for (const fullPath of active) validateLifecycle(fullPath);
  for (const fullPath of completed) validateLifecycle(fullPath, { allowLegacy: true });
});

test('#157: Planning-document repository path references resolve', () => {
  const docs = markdownFiles(PLANS_ROOT);
  const repoRoots = new Set(['docs', 'devdocs', 'src', 'apps', 'test', 'tests', 'packages', 'scripts', 'public', 'tutorials', 'examples']);
  const pathPattern = /`((?:docs|devdocs|src|apps|test|tests|packages|scripts|public|tutorials|examples)\\/[^`<>|]+?\\.[a-zA-Z0-9]+)`/g;
  const markdownLinkPattern = /\\[[^\\]]+\\]\\(([^)]+\\.md)(?:#[^)]+)?\\)/g;
  for (const fullPath of docs) {
    const content = fs.readFileSync(fullPath, 'utf8');
    const candidates = new Set();
    for (const match of content.matchAll(pathPattern)) candidates.add(match[1]);
    for (const match of content.matchAll(markdownLinkPattern)) candidates.add(match[1]);
    for (const raw of candidates) {
      if (/^(https?:|mailto:|#)/i.test(raw) || raw.includes('*') || raw.includes('{')) continue;
      const target = raw.startsWith([...repoRoots].find((root) => raw.startsWith(root + '/')) + '/')
        ? path.resolve(ROOT, raw)
        : path.resolve(path.dirname(fullPath), raw);
      assert.equal(fs.existsSync(target), true, `${path.relative(ROOT, fullPath)} references missing repository path: ${raw}`);
    }
  }
});
