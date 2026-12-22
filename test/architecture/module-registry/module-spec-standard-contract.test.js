import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { CANONICAL_MODULE_REGISTRY } from '../../../src/models/shared/module-registry.js';

const ROOT = path.resolve(import.meta.dirname, '../../..');
const SPEC_STANDARD_PATH = path.join(ROOT, 'docs/specs/module-specification-standard.md');
const SPEC_ENTRIES = Object.values(CANONICAL_MODULE_REGISTRY).filter((entry) => entry.moduleSpecPath);

const REQUIRED_METADATA_LABELS = [
  'Document Level',
  'Spec Standard',
  'Canonical Module Key',
  'Last Source Audit',
];

const REQUIRED_MERMAID_TYPES = [
  { name: 'Component / Actor-Use-Case (flowchart LR)', pattern: /```mermaid\s*\n\s*flowchart\s+LR/ },
  { name: 'Process Workflow / Activity (flowchart TD)', pattern: /```mermaid\s*\n\s*flowchart\s+TD/ },
  { name: 'Lifecycle State Machine (stateDiagram-v2)', pattern: /```mermaid\s*\n\s*stateDiagram-v2/ },
  { name: 'ER / Domain Class (erDiagram)', pattern: /```mermaid\s*\n\s*erDiagram/ },
  { name: 'Cross-Module Sequence (sequenceDiagram)', pattern: /```mermaid\s*\n\s*sequenceDiagram/ },
];

test('module-specification-standard.md exists as the normative Level 4 meta-specification', () => {
  assert.ok(fs.existsSync(SPEC_STANDARD_PATH), 'docs/specs/module-specification-standard.md must exist');
  const content = fs.readFileSync(SPEC_STANDARD_PATH, 'utf8');
  assert.match(content, /Module Specification Standard/i);
  assert.match(content, /^\| Metadata \| Details \|\n\| :--- \| :--- \|/m);
  assert.match(content, /^\| Version \| Date \| Summary of Changes \| Reference \|\n\| :--- \| :--- \| :--- \| :--- \|/m);
});

test('all 12 canonical module specs conform to the 16-section standard metadata, heading order, and Document History', () => {
  assert.equal(SPEC_ENTRIES.length, 12, 'Expected 12 canonical module specs in CANONICAL_MODULE_REGISTRY');

  for (const entry of SPEC_ENTRIES) {
    const absPath = path.join(ROOT, entry.moduleSpecPath);
    assert.ok(fs.existsSync(absPath), `Missing spec file: ${entry.moduleSpecPath}`);
    const content = fs.readFileSync(absPath, 'utf8');

    assert.match(
      content,
      /^\| Metadata \| Details \|\n\| :--- \| :--- \|/m,
      `${entry.moduleSpecPath} must begin with the standardized Markdown metadata table`
    );

    for (const label of REQUIRED_METADATA_LABELS) {
      const rowPattern = new RegExp(`^\\| \\*\\*${label}\\*\\* \\| .+ \\|$`, 'm');
      assert.match(
        content,
        rowPattern,
        `${entry.moduleSpecPath} metadata table is missing required row "| **${label}** | ... |"`
      );
    }

    let previousIndex = -1;
    for (let section = 1; section <= 16; section += 1) {
      const headingRegex = new RegExp(`^## ${section}\\.\\s+.+$`, 'm');
      const match = headingRegex.exec(content);
      assert.ok(
        match,
        `${entry.moduleSpecPath} is missing mandatory section heading "## ${section}. ..."`
      );
      assert.ok(
        match.index > previousIndex,
        `${entry.moduleSpecPath} section "## ${section}." is out of ascending order`
      );
      previousIndex = match.index;
    }

    assert.match(
      content,
      /^## 16\.\s+Document History\s*\n\s*\n\| Version \| Date \| Summary of Changes \| Reference \|\n\| :--- \| :--- \| :--- \| :--- \|\n\| `[^`]+` \| `\d{4}-\d{2}-\d{2}` \| .+ \| .+ \|/m,
      `${entry.moduleSpecPath} must include a populated "## 16. Document History" table`
    );
  }
});

test('all 12 canonical module specs include the mandatory 6-diagram UML-informed Mermaid suite', () => {
  for (const entry of SPEC_ENTRIES) {
    const absPath = path.join(ROOT, entry.moduleSpecPath);
    const content = fs.readFileSync(absPath, 'utf8');

    const mermaidBlocks = content.match(/```mermaid[\s\S]*?```/g) || [];
    assert.ok(
      mermaidBlocks.length >= 6,
      `${entry.moduleSpecPath} must contain at least 6 Mermaid diagrams (found ${mermaidBlocks.length})`
    );

    for (const req of REQUIRED_MERMAID_TYPES) {
      assert.match(
        content,
        req.pattern,
        `${entry.moduleSpecPath} is missing required UML Mermaid diagram: ${req.name}`
      );
    }

    for (const block of mermaidBlocks) {
      if (/^```mermaid\s*\n\s*stateDiagram-v2/.test(block)) {
        const badLines = block
          .split('\n')
          .filter((line) => /-->.*:\s*"|-->.*\\n|-->.*;/.test(line));
        assert.deepEqual(
          badLines,
          [],
          `${entry.moduleSpecPath} has invalid stateDiagram-v2 transition syntax (avoid quotes, \\n, or semicolons): ${badLines.join(' | ')}`
        );
      }
    }
  }
});

test('all 12 canonical module specs have zero broken relative markdown file links', () => {
  const linkPattern = /\[[^\]]+\]\(([^)]+)\)/g;

  for (const entry of SPEC_ENTRIES) {
    const absPath = path.join(ROOT, entry.moduleSpecPath);
    const dir = path.dirname(absPath);
    const content = fs.readFileSync(absPath, 'utf8');

    for (const match of content.matchAll(linkPattern)) {
      const rawTarget = match[1].trim();
      if (
        rawTarget.startsWith('http://') ||
        rawTarget.startsWith('https://') ||
        rawTarget.startsWith('mailto:') ||
        rawTarget.startsWith('#')
      ) {
        continue;
      }

      const [filePart] = rawTarget.split('#');
      if (!filePart) continue;
      const resolved = path.resolve(dir, filePart);
      assert.ok(
        fs.existsSync(resolved),
        `${entry.moduleSpecPath} contains broken relative link "${rawTarget}" (resolved to ${resolved})`
      );
    }
  }
});

test('all 12 canonical module specs embed a valid, GitHub-safe, accessible SVG wireframe', () => {
  const svgImgPattern = /!\[[^\]]+\]\((wireframes\/[^)]+\.svg)\)/g;

  for (const entry of SPEC_ENTRIES) {
    const absPath = path.join(ROOT, entry.moduleSpecPath);
    const dir = path.dirname(absPath);
    const content = fs.readFileSync(absPath, 'utf8');

    const matches = [...content.matchAll(svgImgPattern)];
    assert.ok(
      matches.length >= 1,
      `${entry.moduleSpecPath} must embed at least one SVG wireframe under wireframes/`
    );

    for (const match of matches) {
      const svgPath = path.resolve(dir, match[1]);
      assert.ok(fs.existsSync(svgPath), `${entry.moduleSpecPath} references missing SVG: ${match[1]}`);
      const svg = fs.readFileSync(svgPath, 'utf8');
      assert.match(svg, /<svg\b[^>]*viewBox="0 0 1200 720"/, `${match[1]} must use canonical 1200x720 viewBox`);
      assert.match(svg, /<title\b[^>]*>[\s\S]+?<\/title>/, `${match[1]} must include an accessible <title>`);
      assert.match(svg, /<desc\b[^>]*>[\s\S]+?<\/desc>/, `${match[1]} must include an accessible <desc>`);
      assert.doesNotMatch(svg, /<script\b/i, `${match[1]} must not contain forbidden <script> elements`);
      assert.doesNotMatch(svg, /<foreignObject\b/i, `${match[1]} must not contain forbidden <foreignObject> elements`);
    }
  }
});
