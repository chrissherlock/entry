import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..', '..', '..');

test('#124: every ADR markdown file in docs/adr/ is indexed in docs/adr/README.md', () => {
  const adrDir = path.join(ROOT, 'docs', 'adr');
  const indexText = fs.readFileSync(path.join(adrDir, 'README.md'), 'utf8');
  const adrFiles = fs.readdirSync(adrDir)
    .filter((name) => /^\d{4}-.+\.md$/.test(name))
    .sort();

  assert.ok(adrFiles.length >= 26, `Expected at least 26 ADRs, found ${adrFiles.length}`);
  for (const file of adrFiles) {
    assert.ok(
      indexText.includes(`(${file})`),
      `docs/adr/README.md is missing an index link for ${file}`
    );
  }
});

test('#124: README.md and ARCHITECTURE.md link to authoritative topology, persistence ADR and devdocs', () => {
  const requiredTargets = [
    'docs/architecture/deployment-database-and-identity-topology.md',
    'docs/adr/0026-sqlite-persistence-profile-and-boundary.md',
    'devdocs/plans/2026-12-10-entry_erp_unified_roadmap.md'
  ];

  for (const rel of requiredTargets) {
    assert.equal(fs.existsSync(path.join(ROOT, rel)), true, `Required canonical doc missing: ${rel}`);
  }

  for (const entryDoc of ['README.md', 'ARCHITECTURE.md']) {
    const text = fs.readFileSync(path.join(ROOT, entryDoc), 'utf8');
    assert.ok(
      text.includes('docs/architecture/deployment-database-and-identity-topology.md'),
      `${entryDoc} must link to docs/architecture/deployment-database-and-identity-topology.md`
    );
    assert.ok(
      text.includes('devdocs/README.md'),
      `${entryDoc} must link to devdocs/README.md`
    );
  }
});

test('#124: docs/specs/modules/README.md lists all 12 canonical module specs in one unbroken table', () => {
  const text = fs.readFileSync(path.join(ROOT, 'docs', 'specs', 'modules', 'README.md'), 'utf8');
  const tableRows = text.split('\n').filter((line) => /^\|\s*\d+\s*\|/.test(line));
  assert.equal(tableRows.length, 12, `Expected 12 module spec rows, found ${tableRows.length}`);
  assert.equal(
    /\|\s*11\s*\|[^\n]*\n\n\|\s*12\s*\|/.test(text),
    false,
    'docs/specs/modules/README.md table must not be split by a blank line between rows 11 and 12'
  );
});
