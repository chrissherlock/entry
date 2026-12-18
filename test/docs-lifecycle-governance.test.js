import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const ALLOWED_STATUSES = new Set(['Proposed', 'Approved', 'In Progress', 'Implemented', 'Superseded']);

test('#69: Primary entry points (README.md, ARCHITECTURE.md, devdocs/README.md) identify one authoritative Master ERP Roadmap', () => {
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

test('#69: Every active planning document has explicit lifecycle metadata and valid Superseded By links', () => {
  const plansDir = path.join(ROOT, 'devdocs', 'plans');
  const planFiles = fs
    .readdirSync(plansDir)
    .filter((f) => f.endsWith('.md'))
    .map((f) => path.join(plansDir, f));

  // Also check top-level superseded historical spec in devdocs/
  planFiles.push(path.join(ROOT, 'devdocs', '2026-11-20-technical_specification_entry_core_foundation.md'));

  assert.ok(planFiles.length >= 5);

  for (const fullPath of planFiles) {
    const rel = path.relative(ROOT, fullPath);
    const content = fs.readFileSync(fullPath, 'utf8');
    const statusMatch = content.match(/>\s*\*\*Status:\*\*\s*`([^`]+)`/);
    assert.ok(statusMatch, `${rel} is missing standardized Status metadata`);
    assert.ok(
      ALLOWED_STATUSES.has(statusMatch[1]),
      `${rel} has invalid Status "${statusMatch[1]}"`
    );
    assert.match(content, />\\s*\\*\\*Updated:\\*\\*\\s*`?\\d{4}-\\d{2}-\\d{2}`?/, `${rel} is missing Updated date`);
    assert.match(content, />\s*\*\*Owner:\*\*\s*.+/, `${rel} is missing Owner`);

    if (statusMatch[1] === 'Superseded') {
      const supMatch = content.match(/>\s*\*\*Superseded By:\*\*\s*\[[^\]]+\]\(([^)]+)\)/);
      assert.ok(supMatch, `${rel} is marked Superseded but missing a Superseded By link`);
      const target = path.resolve(path.dirname(fullPath), supMatch[1]);
      assert.equal(
        fs.existsSync(target),
        true,
        `${rel} Superseded By target does not exist: ${supMatch[1]}`
      );
    }
  }
});
