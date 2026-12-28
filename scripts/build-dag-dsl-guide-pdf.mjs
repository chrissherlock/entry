#!/usr/bin/env node
/**
 * Reproducible generator for docs/specs/entry-ux-dag-projection-dsl-guide.pdf
 *
 * Normative source of truth: docs/specs/entry-ux-dag-projection-dsl-spec.md
 * Usage: node scripts/build-dag-dsl-guide-pdf.mjs
 *
 * Renders clean HTML5 + inline vector SVGs to A4 PDF via Playwright Chromium.
 * Uses local Google Chrome when Playwright's bundled headless shell is not installed.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');
const require = createRequire(path.join(repoRoot, 'package.json'));
const { chromium } = require('playwright');

const pdfPath = path.join(repoRoot, 'docs', 'specs', 'entry-ux-dag-projection-dsl-guide.pdf');

const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<title>Entry.ERP — Security-Role-Driven UX, Small-Organisation SoD &amp; Design-Time DAG-First Projection DSL Guide</title>
<style>
  @page {
    size: A4;
    margin: 18mm 15mm 18mm 15mm;
  }
  * { box-sizing: border-box; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    color: #1E293B;
    background: #FFFFFF;
    font-size: 9.2pt;
    line-height: 1.48;
    margin: 0;
    padding: 0;
    font-variant-numeric: tabular-nums;
  }

  /* Cover page */
  .cover {
    page-break-after: always;
    display: flex;
    flex-direction: column;
    justify-content: flex-start;
    padding: 2mm 1mm 2mm 1mm;
  }
  .cover-badge {
    display: inline-block;
    background: #ECFDF5;
    color: #065F46;
    border: 1px solid #A7F3D0;
    font-size: 8.2pt;
    font-weight: 700;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    padding: 4px 10px;
    border-radius: 4px;
    margin-bottom: 12px;
  }
  .cover h1 {
    font-size: 20.5pt;
    line-height: 1.14;
    color: #0F172A;
    margin: 0 0 8px 0;
    font-weight: 800;
    letter-spacing: -0.02em;
  }
  .cover-subtitle {
    font-size: 10pt;
    color: #475569;
    margin: 0 0 10px 0;
    line-height: 1.4;
  }
  .cover-meta {
    display: grid;
    grid-template-columns: repeat(2, 1fr);
    gap: 6px 12px;
    background: #F8FAFC;
    border: 1px solid #E2E8F0;
    border-left: 4px solid #047857;
    border-radius: 6px;
    padding: 9px 12px;
    margin: 8px 0 10px 0;
  }
  .meta-item label {
    display: block;
    font-size: 7.2pt;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: #64748B;
    font-weight: 700;
  }
  .meta-item span {
    font-size: 8.7pt;
    color: #0F172A;
    font-weight: 600;
  }
  .toc-box {
    background: #FFFFFF;
    border: 1px solid #E2E8F0;
    border-radius: 6px;
    padding: 9px 14px;
  }
  .toc-box h3 {
    margin: 0 0 5px 0;
    font-size: 8.6pt;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: #047857;
  }
  .toc-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 3px 14px;
    font-size: 8pt;
    color: #334155;
  }

  /* Section typography */
  h2 {
    font-size: 13.5pt;
    color: #0F172A;
    border-bottom: 2px solid #047857;
    padding-bottom: 3px;
    margin: 16px 0 8px 0;
    page-break-after: avoid;
    break-after: avoid;
  }
  h3 {
    font-size: 10.4pt;
    color: #065F46;
    margin: 11px 0 5px 0;
    page-break-after: avoid;
    break-after: avoid;
  }
  p { margin: 0 0 7px 0; }
  ul, ol { margin: 0 0 8px 0; padding-left: 17px; }
  li { margin-bottom: 3.5px; }

  .page-break { page-break-before: always; break-before: page; }
  .avoid-break { page-break-inside: avoid; break-inside: avoid; }

  /* Callouts */
  .callout {
    background: #F8FAFC;
    border: 1px solid #CBD5E1;
    border-left: 4px solid #047857;
    border-radius: 5px;
    padding: 9px 12px;
    margin: 8px 0 10px 0;
    page-break-inside: avoid;
    break-inside: avoid;
  }
  .callout.amber {
    background: #FFFBEB;
    border-color: #FDE68A;
    border-left-color: #B45309;
  }
  .callout.red {
    background: #FEF2F2;
    border-color: #FECACA;
    border-left-color: #DC2626;
  }
  .callout.blue {
    background: #EFF6FF;
    border-color: #BFDBFE;
    border-left-color: #1D4ED8;
  }
  .callout strong { color: #0F172A; }

  /* Tables */
  table {
    width: 100%;
    border-collapse: collapse;
    margin: 6px 0 10px 0;
    font-size: 8.1pt;
  }
  thead { display: table-header-group; }
  tr { page-break-inside: avoid; break-inside: avoid; }
  th {
    background: #F1F5F9;
    color: #0F172A;
    text-align: left;
    padding: 5px 7px;
    border-bottom: 1.5px solid #94A3B8;
    font-weight: 700;
  }
  td {
    padding: 4.5px 7px;
    border-bottom: 1px solid #E2E8F0;
    vertical-align: top;
  }
  tr:nth-child(even) td { background: #FAFBFD; }

  /* Code blocks */
  code {
    font-family: "SF Mono", Menlo, Monaco, Consolas, monospace;
    font-size: 7.9pt;
    background: #F1F5F9;
    color: #0F172A;
    padding: 1px 3.5px;
    border-radius: 3px;
  }
  pre {
    font-family: "SF Mono", Menlo, Monaco, Consolas, monospace;
    font-size: 7.2pt;
    line-height: 1.38;
    background: #0F172A;
    color: #E2E8F0;
    padding: 8px 10px;
    border-radius: 5px;
    overflow-x: hidden;
    white-space: pre-wrap;
    word-break: break-word;
    margin: 5px 0 9px 0;
    page-break-inside: avoid;
    break-inside: avoid;
  }
  pre code { background: none; color: inherit; padding: 0; font-size: inherit; }

  /* SVG figure containers */
  .figure {
    border: 1px solid #E2E8F0;
    background: #FFFFFF;
    border-radius: 6px;
    padding: 8px 9px 7px 9px;
    margin: 8px 0 11px 0;
    page-break-inside: avoid;
    break-inside: avoid;
  }
  .figure svg {
    width: 100%;
    height: auto;
    display: block;
  }
  .figure-caption {
    font-size: 7.8pt;
    color: #475569;
    margin-top: 5px;
    padding-top: 4px;
    border-top: 1px solid #F1F5F9;
  }
  .figure-caption strong { color: #0F172A; }

  .two-col {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 10px;
  }
  .card {
    border: 1px solid #E2E8F0;
    border-radius: 5px;
    padding: 8px 10px;
    background: #FAFBFD;
    margin-bottom: 8px;
    page-break-inside: avoid;
    break-inside: avoid;
  }
  .card-title {
    font-size: 8.6pt;
    font-weight: 700;
    color: #0F172A;
    margin-bottom: 4px;
  }
  .pill {
    display: inline-block;
    font-size: 7.2pt;
    font-weight: 700;
    padding: 1px 6px;
    border-radius: 3px;
    background: #E2E8F0;
    color: #334155;
  }
  .pill.green { background: #DCFCE7; color: #166534; }
  .pill.amber { background: #FEF3C7; color: #92400E; }
  .pill.red { background: #FEE2E2; color: #991B1B; }
  .pill.blue { background: #DBEAFE; color: #1E40AF; }
  .pill.slate { background: #E2E8F0; color: #1E293B; }
</style>
</head>
<body>

<!-- ==================== COVER PAGE ==================== -->
<div class="cover">
  <div>
    <div class="cover-badge">Entry.ERP v2.0 "Daintree" · Architecture &amp; SoD Engineering Guide</div>
    <h1>Security-Role-Driven UX, Small-Organisation SoD &amp;<br/>Design-Time DAG-First Projection DSL</h1>
    <p class="cover-subtitle">
      An explanatory companion guide to <code>docs/specs/entry-ux-dag-projection-dsl-spec.md</code>
      (<code>dsl: 2.0.0</code>; SoD operating-arrangement revision 2026-12-29), covering Entry.ERP's
      identity-aware Permission DAG (<code>G_dep</code> + <code>G_sod</code> + orthogonal <code>access_tier</code>),
      small-organisation operating arrangements, compensating controls, conflict dispositions, and zero-runtime-footprint
      Design-Time Projection DSL for all 16 Canonical Screens.
    </p>

    <div class="cover-meta">
      <div class="meta-item"><label>Normative Source of Truth</label><span>docs/specs/entry-ux-dag-projection-dsl-spec.md (v2.0.2)</span></div>
      <div class="meta-item"><label>Companion UX Plan</label><span>devdocs/plans/2026-12-16-entry-ux-consolidation-usability-plan.md</span></div>
      <div class="meta-item"><label>DSL &amp; SoD Revision</label><span>dsl: 2.0.0 · Identity-Aware SoD Expansion (2026-12-29)</span></div>
      <div class="meta-item"><label>Tracking Programme</label><span>EPIC #1046 · #1050 · PR #1065 (chrissherlock/entry)</span></div>
      <div class="meta-item"><label>Runtime Policy Base</label><span>permission-graph.js · sod-conflict-matrix.js · account-scoping.js</span></div>
      <div class="meta-item"><label>Reproducible Build</label><span>node scripts/build-dag-dsl-guide-pdf.mjs</span></div>
    </div>

    <div class="callout amber" style="margin: 6px 0 8px 0; padding: 7px 10px; font-size: 8.6pt;">
      <strong>Normative Architecture vs. Current Implementation:</strong>
      The runtime Permission DAG base (<code>permission-graph.js</code>, <code>sod-conflict-matrix.js</code>,
      <code>account-scoping.js</code>, and <code>GET /api/v1/me/capabilities</code>) exists in <code>main</code>.
      The design-time DSL toolchain (<code>devdocs/ui-dsl/</code>, <code>tools/</code>) and the expanded
      organisation-size-aware SoD operating-arrangement, natural-person independence, compensating-control,
      and external-reviewer contracts are <strong>normative target specifications</strong> — this guide does
      <strong>not</strong> claim runtime enforcement or database schemas already exist for those new contracts.
    </div>

    <!-- Cover Hero SVG: High-Level Architecture -->
    <div class="figure">
      <svg viewBox="0 0 760 184" xmlns="http://www.w3.org/2000/svg">
        <defs>
          <marker id="arr-g" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M 0 1 L 10 5 L 0 9 z" fill="#047857"/>
          </marker>
          <marker id="arr-b" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M 0 1 L 10 5 L 0 9 z" fill="#1D4ED8"/>
          </marker>
        </defs>
        <!-- Zone 1: Design-Time -->
        <rect x="8" y="6" width="470" height="172" rx="8" fill="#F8FAFC" stroke="#CBD5E1" stroke-dasharray="5,3"/>
        <text x="20" y="23" font-size="9.5" font-weight="700" fill="#047857" letter-spacing="0.4">DESIGN-TIME &amp; CI ZONE (ZERO BROWSER FOOTPRINT)</text>

        <rect x="20" y="37" width="134" height="56" rx="6" fill="#ECFDF5" stroke="#047857" stroke-width="1.4"/>
        <text x="87" y="55" text-anchor="middle" font-size="9" font-weight="700" fill="#065F46">JS Policy Graphs</text>
        <text x="87" y="68" text-anchor="middle" font-size="7.6" fill="#334155">permission-graph.js</text>
        <text x="87" y="80" text-anchor="middle" font-size="7.6" fill="#334155">sod-conflict-matrix.js</text>

        <rect x="20" y="108" width="134" height="58" rx="6" fill="#EFF6FF" stroke="#1D4ED8" stroke-width="1.4"/>
        <text x="87" y="125" text-anchor="middle" font-size="9" font-weight="700" fill="#1E40AF">16 Screen Specs</text>
        <text x="87" y="138" text-anchor="middle" font-size="7.6" fill="#334155">screens/*.ui.dsl</text>
        <text x="87" y="150" text-anchor="middle" font-size="7.4" fill="#334155">roles/*.role + org/SoD</text>

        <line x1="154" y1="65" x2="188" y2="65" stroke="#047857" stroke-width="1.6" marker-end="url(#arr-g)"/>
        <rect x="190" y="37" width="114" height="56" rx="6" fill="#FFFFFF" stroke="#64748B" stroke-width="1.2"/>
        <text x="247" y="55" text-anchor="middle" font-size="8.8" font-weight="700" fill="#0F172A">entry.dag</text>
        <text x="247" y="68" text-anchor="middle" font-size="7.5" fill="#475569">read-only snapshot</text>
        <text x="247" y="80" text-anchor="middle" font-size="7.2" fill="#64748B">tools/export-dag.js</text>

        <line x1="247" y1="93" x2="247" y2="108" stroke="#047857" stroke-width="1.5" marker-end="url(#arr-g)"/>
        <line x1="154" y1="137" x2="188" y2="137" stroke="#1D4ED8" stroke-width="1.6" marker-end="url(#arr-b)"/>

        <rect x="190" y="108" width="114" height="58" rx="6" fill="#FEF3C7" stroke="#B45309" stroke-width="1.4"/>
        <text x="247" y="125" text-anchor="middle" font-size="8.8" font-weight="700" fill="#92400E">projectRoleUi()</text>
        <text x="247" y="138" text-anchor="middle" font-size="7.5" fill="#78350F">check-ui-dsl.js</text>
        <text x="247" y="151" text-anchor="middle" font-size="7.2" fill="#78350F">6 Laws · 17 Checks</text>

        <line x1="304" y1="137" x2="338" y2="137" stroke="#047857" stroke-width="1.6" marker-end="url(#arr-g)"/>
        <rect x="340" y="37" width="124" height="129" rx="6" fill="#FFFFFF" stroke="#047857" stroke-width="1.4"/>
        <text x="402" y="58" text-anchor="middle" font-size="9" font-weight="700" fill="#065F46">Golden Oracles</text>
        <text x="402" y="72" text-anchor="middle" font-size="7.7" fill="#334155">out/&lt;role&gt;.ui</text>
        <text x="402" y="85" text-anchor="middle" font-size="7.3" fill="#475569">+ @omitted-proof</text>
        <text x="402" y="97" text-anchor="middle" font-size="7.1" fill="#B45309">+ SoD dispositions</text>
        <line x1="352" y1="107" x2="452" y2="107" stroke="#E2E8F0"/>
        <text x="402" y="122" text-anchor="middle" font-size="8" font-weight="700" fill="#0F172A">Provenance Gate</text>
        <text x="402" y="135" text-anchor="middle" font-size="7.4" fill="#475569">@ui-dsl-source</text>
        <text x="402" y="148" text-anchor="middle" font-size="7.4" fill="#475569">SHA-256 + Playwright</text>

        <!-- Bridge Arrow -->
        <line x1="478" y1="100" x2="514" y2="100" stroke="#1D4ED8" stroke-width="2" stroke-dasharray="4,2" marker-end="url(#arr-b)"/>

        <!-- Zone 2: Production Runtime -->
        <rect x="516" y="6" width="236" height="172" rx="8" fill="#EFF6FF" stroke="#1D4ED8" stroke-width="1.4"/>
        <text x="528" y="23" font-size="9.5" font-weight="700" fill="#1E40AF" letter-spacing="0.4">PRODUCTION RUNTIME (BROWSER)</text>

        <rect x="530" y="37" width="208" height="48" rx="6" fill="#FFFFFF" stroke="#93C5FD"/>
        <text x="634" y="54" text-anchor="middle" font-size="8.8" font-weight="700" fill="#0F172A">GET /api/v1/me/capabilities</text>
        <text x="634" y="67" text-anchor="middle" font-size="7.4" fill="#475569">Identity-aware DAG + access_tier</text>
        <text x="634" y="78" text-anchor="middle" font-size="7.1" fill="#64748B">No SINGLE_OWNER conflict bypass</text>

        <line x1="634" y1="85" x2="634" y2="103" stroke="#1D4ED8" stroke-width="1.6" marker-end="url(#arr-b)"/>

        <rect x="530" y="105" width="208" height="61" rx="6" fill="#FFFFFF" stroke="#1D4ED8" stroke-width="1.4"/>
        <text x="634" y="123" text-anchor="middle" font-size="9.2" font-weight="700" fill="#1E40AF">16 Plain Canonical Screens</text>
        <text x="634" y="137" text-anchor="middle" font-size="7.7" fill="#334155">CSP-safe HTML · tokens.css · ES Modules</text>
        <text x="634" y="151" text-anchor="middle" font-size="7.4" fill="#047857" font-weight="600">Zero runtime DSL parser · Zero per-role HTML</text>
      </svg>
    </div>

    <div class="toc-box">
      <h3>Contents</h3>
      <div class="toc-grid">
        <div><strong>1.</strong> Design-Time vs. Runtime Separation</div>
        <div><strong>7.</strong> Workflow &amp; Cross-Module Conflict Baselines</div>
        <div><strong>2.</strong> The Permission DAG Foundation (<code>G_dep</code> &amp; <code>G_sod</code>)</div>
        <div><strong>8.</strong> Five Normative Worked Examples (§7.3 A–E)</div>
        <div><strong>3.</strong> Operating Arrangements, Identity &amp; External Reviewers</div>
        <div><strong>9.</strong> Four DSL Artifacts &amp; Deterministic Projection</div>
        <div><strong>4.</strong> Conflict Dispositions &amp; Compensating Controls</div>
        <div><strong>10.</strong> Orthogonal <code>access_tier</code> Masking &amp; 3 Mechanical Bridges</div>
        <div><strong>5.</strong> Sole-Operator Risk Acknowledgement &amp; UX Semantics</div>
        <div><strong>11.</strong> Six Formal Laws &amp; 17-Check Verifier Engine</div>
        <div><strong>6.</strong> Policy Guardrails: What Entry MUST Never Imply</div>
        <div><strong>12.</strong> 4-Wave Delivery Plan, Release Gates &amp; Change History</div>
      </div>
    </div>
  </div>
</div>

<!-- ==================== SECTION 1 & 2 ==================== -->
<h2>1. Core Architectural Premise: Design-Time Only, Zero Runtime Footprint</h2>
<p>
  Entry.ERP deliberately rejects shipping a browser-side UI DSL interpreter. A runtime interpreter introduces
  bundle bloat, debugging opacity, CSP friction, and framework lock-in. Conversely, generating static per-role HTML
  files explodes combinatorially across Entry's <strong>137+ saveable per-module role states</strong> and trillions
  of cross-module combinations.
</p>
<div class="callout">
  <strong>The Entry Design Principle:</strong> Maintain <strong>one canonical policy source of truth</strong>
  (<code>src/models/auth/permission-graph.js</code> + <code>src/models/erp/sod-conflict-matrix.js</code>) driving
  <strong>16 plain, permission-composed Canonical Screens</strong> via <code>GET /api/v1/me/capabilities</code>.
  Run the DAG-First Projection DSL <strong>strictly at design time and in CI</strong> under <code>devdocs/ui-dsl/</code>
  and <code>tools/</code> to mathematically prove every screen, evaluate identity-aware SoD conflicts and
  compensating controls, review role diffs before writing code, stamp SHA-256 provenance onto every UI file,
  and generate golden Playwright/fuzz oracles.
</div>

<h2>2. The Permission DAG Foundation (<code>G_dep</code> &amp; <code>G_sod</code>)</h2>
<p>
  Instead of scattering brittle <code>if (user.role === 'ap_clerk')</code> checks across templates, every
  permission in Entry is modeled as a structured 3-part node <code>module:resource:action</code> tagged with
  <code>kind</code> (<code>lookup | read | write | approve | admin</code>), <code>controlRole</code>
  (<code>maker | checker | releaser | custodian | observer | reconciler | admin</code>), and <code>uiSlots</code>.
  Two overlaid graphs derive automatically over vertex set <code>V</code>:
</p>
<ul>
  <li><strong><code>G_dep</code> (Directed Prerequisite DAG):</strong> Inferred automatically from two compact tables in
    <code>permission-graph.js</code>: <em>(a)</em> intra-resource grammar entailment (<code>ACTION_IMPLIES</code>:
    <code>edit → create → read → lookup</code>, <code>approve → read</code>, <code>release → read</code>), and
    <em>(b)</em> cross-resource foreign-key references (<code>RESOURCES</code>: e.g. <code>payables:bill</code>
    references <code>[payables:supplier, books:tax_code, projects:project]</code>). Granting
    <code>payables:bill:create</code> automatically adds <code>payables:supplier:lookup</code> for form pickers
    <strong>without ever granting <code>payables:supplier:read</code></strong> (keeping the Suppliers management tab
    hidden and vendor bank details inaccessible).
  </li>
  <li><strong><code>G_sod</code> (Identity-Aware Undirected SoD Conflict Graph):</strong> Undirected edge
    <code>{u, v}</code> identifies incompatible activities whenever their effective authority is controlled by the
    <strong>same responsible natural person</strong>. Conflicts are detected independently of <code>governanceMode</code>,
    operating arrangement, and UI projection — <strong>no <code>SINGLE_OWNER</code> conflict bypass is permitted</strong>.
    An organisation-wide grant aggregate may hold both endpoints of an edge only when genuinely distinct natural
    persons perform the respective activities; if the same person holds conflicting capabilities, the conflict remains
    visible and must be governed through an explicit disposition (§4), never erased or presented as separated.
  </li>
</ul>

<!-- Figure 1: Overlaid Permission Graph -->
<div class="figure">
  <svg viewBox="0 0 760 264" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <marker id="dep-arr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto">
        <path d="M 0 1 L 10 5 L 0 9 z" fill="#1D4ED8"/>
      </marker>
      <marker id="fk-arr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto">
        <path d="M 0 1 L 10 5 L 0 9 z" fill="#047857"/>
      </marker>
    </defs>

    <!-- Legend -->
    <rect x="10" y="6" width="740" height="26" rx="5" fill="#F8FAFC" stroke="#E2E8F0"/>
    <line x1="22" y1="19" x2="50" y2="19" stroke="#1D4ED8" stroke-width="1.8" marker-end="url(#dep-arr)"/>
    <text x="56" y="22" font-size="8" fill="#1E293B">G_dep Intra-Resource (ACTION_IMPLIES)</text>
    <line x1="246" y1="19" x2="274" y2="19" stroke="#047857" stroke-width="1.8" stroke-dasharray="4,2" marker-end="url(#fk-arr)"/>
    <text x="280" y="22" font-size="8" fill="#1E293B">G_dep FK :lookup Inheritance (Picker Only)</text>
    <line x1="484" y1="19" x2="512" y2="19" stroke="#DC2626" stroke-width="2" stroke-dasharray="3,3"/>
    <text x="518" y="22" font-size="8" fill="#991B1B" font-weight="600">G_sod Conflict Edge (All Modes — Identity-Aware)</text>

    <!-- Top Row -->
    <rect x="20" y="60" width="150" height="42" rx="6" fill="#EFF6FF" stroke="#1D4ED8" stroke-width="1.5"/>
    <text x="95" y="77" text-anchor="middle" font-size="8.8" font-weight="700" fill="#1E40AF">payables:bill:create</text>
    <text x="95" y="91" text-anchor="middle" font-size="7.6" fill="#334155">kind: write · role: maker</text>

    <rect x="205" y="60" width="155" height="42" rx="6" fill="#FEF3C7" stroke="#B45309" stroke-width="1.5"/>
    <text x="282" y="77" text-anchor="middle" font-size="8.8" font-weight="700" fill="#92400E">payables:bill:approve</text>
    <text x="282" y="91" text-anchor="middle" font-size="7.6" fill="#78350F">kind: approve · role: checker</text>

    <rect x="395" y="60" width="160" height="42" rx="6" fill="#ECFDF5" stroke="#047857" stroke-width="1.5"/>
    <text x="475" y="77" text-anchor="middle" font-size="8.8" font-weight="700" fill="#065F46">payables:batch:release</text>
    <text x="475" y="91" text-anchor="middle" font-size="7.6" fill="#065F46">kind: release · role: releaser</text>

    <rect x="588" y="60" width="155" height="42" rx="6" fill="#F3E8FF" stroke="#7E22CE" stroke-width="1.5"/>
    <text x="665" y="77" text-anchor="middle" font-size="8.8" font-weight="700" fill="#6B21A8">payables:supplier:manage</text>
    <text x="665" y="91" text-anchor="middle" font-size="7.6" fill="#581C87">kind: write · role: custodian</text>

    <!-- SoD Red Conflict Arcs -->
    <path d="M 170 72 Q 187 42 205 72" fill="none" stroke="#DC2626" stroke-width="2" stroke-dasharray="3,3"/>
    <text x="187" y="51" text-anchor="middle" font-size="7.2" font-weight="700" fill="#DC2626">SoD</text>
    <path d="M 360 72 Q 377 42 395 72" fill="none" stroke="#DC2626" stroke-width="2" stroke-dasharray="3,3"/>
    <text x="377" y="51" text-anchor="middle" font-size="7.2" font-weight="700" fill="#DC2626">SoD</text>
    <path d="M 555 72 Q 571 42 588 72" fill="none" stroke="#DC2626" stroke-width="2" stroke-dasharray="3,3"/>
    <text x="571" y="51" text-anchor="middle" font-size="7.2" font-weight="700" fill="#DC2626">SoD</text>

    <!-- Middle Row -->
    <rect x="75" y="140" width="140" height="36" rx="6" fill="#FFFFFF" stroke="#64748B" stroke-width="1.3"/>
    <text x="145" y="156" text-anchor="middle" font-size="8.4" font-weight="700" fill="#0F172A">payables:bill:read</text>
    <text x="145" y="168" text-anchor="middle" font-size="7.3" fill="#475569">unlocks Bills tab</text>

    <rect x="330" y="140" width="150" height="36" rx="6" fill="#FFFFFF" stroke="#64748B" stroke-width="1.3"/>
    <text x="405" y="156" text-anchor="middle" font-size="8.4" font-weight="700" fill="#0F172A">payables:batch:read</text>
    <text x="405" y="168" text-anchor="middle" font-size="7.3" fill="#475569">unlocks Batches tab</text>

    <rect x="590" y="140" width="150" height="36" rx="6" fill="#FFFFFF" stroke="#7E22CE" stroke-width="1.3"/>
    <text x="665" y="156" text-anchor="middle" font-size="8.4" font-weight="700" fill="#6B21A8">payables:supplier:read</text>
    <text x="665" y="168" text-anchor="middle" font-size="7.3" fill="#581C87">unlocks Suppliers tab + bank</text>

    <!-- Dep Arrows -->
    <line x1="95" y1="102" x2="128" y2="138" stroke="#1D4ED8" stroke-width="1.6" marker-end="url(#dep-arr)"/>
    <line x1="255" y1="102" x2="170" y2="138" stroke="#1D4ED8" stroke-width="1.6" marker-end="url(#dep-arr)"/>
    <line x1="455" y1="102" x2="418" y2="138" stroke="#1D4ED8" stroke-width="1.6" marker-end="url(#dep-arr)"/>
    <line x1="665" y1="102" x2="665" y2="138" stroke="#1D4ED8" stroke-width="1.6" marker-end="url(#dep-arr)"/>

    <!-- Bottom Row: Lookup Boundary -->
    <rect x="20" y="206" width="175" height="46" rx="6" fill="#F0FDF4" stroke="#047857" stroke-width="1.3"/>
    <text x="107" y="222" text-anchor="middle" font-size="8.2" font-weight="700" fill="#065F46">books:tax_code:lookup</text>
    <text x="107" y="235" text-anchor="middle" font-size="7.2" fill="#334155">picker only: { id, code, rate }</text>
    <text x="107" y="246" text-anchor="middle" font-size="7" fill="#047857">NEVER opens Tax tab</text>

    <rect x="220" y="206" width="210" height="46" rx="6" fill="#F0FDF4" stroke="#047857" stroke-width="1.3"/>
    <text x="325" y="222" text-anchor="middle" font-size="8.2" font-weight="700" fill="#065F46">payables:supplier:lookup</text>
    <text x="325" y="235" text-anchor="middle" font-size="7.2" fill="#334155">picker only: { id, name, status }</text>
    <text x="325" y="246" text-anchor="middle" font-size="7" fill="#DC2626" font-weight="700">NO bank details · NO Suppliers tab</text>

    <rect x="460" y="206" width="215" height="46" rx="6" fill="#F0FDF4" stroke="#047857" stroke-width="1.3"/>
    <text x="567" y="222" text-anchor="middle" font-size="8.2" font-weight="700" fill="#065F46">treasury:account:lookup</text>
    <text x="567" y="235" text-anchor="middle" font-size="7.2" fill="#334155">picker only: { id, name, currency }</text>
    <text x="567" y="246" text-anchor="middle" font-size="7" fill="#DC2626" font-weight="700">NO balances · NO Treasury tab</text>

    <line x1="65" y1="102" x2="90" y2="204" stroke="#047857" stroke-width="1.5" stroke-dasharray="4,2" marker-end="url(#fk-arr)"/>
    <line x1="125" y1="102" x2="290" y2="204" stroke="#047857" stroke-width="1.5" stroke-dasharray="4,2" marker-end="url(#fk-arr)"/>
    <line x1="295" y1="102" x2="325" y2="204" stroke="#047857" stroke-width="1.5" stroke-dasharray="4,2" marker-end="url(#fk-arr)"/>
    <line x1="505" y1="102" x2="555" y2="204" stroke="#047857" stroke-width="1.5" stroke-dasharray="4,2" marker-end="url(#fk-arr)"/>
    <line x1="635" y1="176" x2="432" y2="218" stroke="#1D4ED8" stroke-width="1.3" marker-end="url(#dep-arr)"/>
  </svg>
  <div class="figure-caption">
    <strong>Figure 1 — Overlaid Permission Graph (<code>G_dep</code> + <code>G_sod</code>) on Entry.Payables.</strong>
    <code>payables:supplier:lookup</code> stays strictly firewalled from <code>payables:supplier:read</code>, while
    red <code>G_sod</code> conflict edges fire for every governance mode whenever one natural person controls both endpoints.
  </div>
</div>

<!-- ==================== SECTION 3 ==================== -->
<h2>3. Operating Arrangements, Natural-Person Independence &amp; External Reviewers</h2>
<p>
  A core principle of the 2026-12-29 SoD specification (§§5.3.1–5.3.3, §5.3.6) is that <strong>governance mode,
  operating arrangement, headcount, natural-person identity, and delegated authority are five distinct concepts</strong>.
  <code>governanceMode</code> selects the policy posture; it MUST NOT be used as a proxy for headcount, trust, legal
  form, or availability of independent reviewers. Entry imposes <strong>no universal minimum employee count</strong> for
  adequate SoD: a larger business may retain centralised owner authority, while a two-person partnership may cleanly
  separate selected workflows. Always evaluate <em>actual responsible-person assignments and evidenced controls</em>,
  not the profile label.
</p>

<h3>3.1 Supported Descriptive Operating Arrangements</h3>
<table>
  <thead>
    <tr><th style="width:24%">Operating Arrangement</th><th style="width:30%">Typical Assignment Pattern</th><th style="width:46%">Normative Treatment (Not an Automatic Adequacy Guarantee)</th></tr>
  </thead>
  <tbody>
    <tr><td><code>SINGLE_OPERATOR</code></td><td>One natural person initiates, maintains master data, processes, approves/releases, and records.</td><td>Detect every incompatible combination; never claim human separation. Preserve usable workflows where policy permits with Review-Before-Commit, limits/alerts, immutable attribution, external review where available, and honest residual-risk disclosure.</td></tr>
    <tr><td><code>TWO_PERSON</code></td><td>Two principals divide selected duties.</td><td>Evaluate actual assignments and shared control; never assume two logins or job titles mean independent people. Expose overlapping duties and require external review or explicit residual-risk treatment.</td></tr>
    <tr><td><code>PARTNERSHIP</code></td><td>Partners hold individual, joint, or reserved powers.</td><td>Model individual vs. joint-approval thresholds, related-party declarations, handoffs, deadlock/absence escalation, and external governance escalation when all principals are conflicted.</td></tr>
    <tr><td><code>OWNER_MANAGED_RESTRICTED_STAFF</code></td><td>Employees perform bounded operational work; owners retain financial authority.</td><td>Enforce least privilege objectively (e.g. invoice/timesheet prep or goods receipt without supplier-bank maintenance, approval, payment release, or reconciliation unless expressly delegated).</td></tr>
    <tr><td><code>EXTERNAL_REVIEW_SUPPORTED</code></td><td>External accountant, bookkeeper, or payroll provider performs defined review or processing.</td><td>Model the outsourced task and reviewer separately; require scope, independence, cadence, evidence, exceptions, and minimum access. Engagement alone is never proof of completed review.</td></tr>
    <tr><td><code>STRUCTURED_TEAM</code></td><td>Separate maker, checker, releaser, custodian, reconciler, and administrator.</td><td>Enforce risk-appropriate separation including cross-module end-to-end chains and privileged-access oversight; job titles alone never prove independence.</td></tr>
  </tbody>
</table>

<h3>3.2 Canonical Responsibility Catalogue, Natural-Person Independence &amp; External Parties</h3>
<ul>
  <li><strong>13 Canonical Responsibilities (§5.3.2):</strong> SoD policy binds to accountable activities, not job titles or screen names:
    <em>initiation</em>, <em>business authorisation</em>, <em>master-data maintenance</em> (supplier/payee/employee/customer),
    <em>verification</em>, <em>transaction processing</em>, <em>posting/commitment</em>, <em>payment preparation</em>,
    <em>payment release &amp; physical custody</em>, <em>reconciliation</em>, <em>register maintenance</em>,
    <em>privileged administration</em>, <em>security oversight</em>, and <em>independent review</em>.
    Every assignment records the natural person or accountable external party, activity/resource scope, entity/module/account scope,
    value/quantity thresholds, effective dates, delegator, and delegation basis. Maker/checker/releaser labels are UI projection
    conveniences, not substitutes for accountable identity assignments.
  </li>
  <li><strong>Natural-Person Independence (§5.3.3):</strong> Independence is evaluated by the <strong>stable natural-person identity</strong>
    who controls or performs the activity — never by login, account, session, API token, service principal, company, or supplier name.
    Multiple accounts, sessions, or service principals controlled by one natural person count as <strong>one person</strong>.
    Shared credentials MUST NEVER be accepted as evidence of independence.
  </li>
  <li><strong>External Reviewers &amp; Service Providers (§5.3.3):</strong> External accountants, bookkeepers, payroll providers, and banks
    are not automatically independent for every activity. Record the accountable organisation, named responsible contact, engagement scope,
    minimum access boundary, conflict disclosures, review frequency/trigger, evidence returned, and escalation route.
    <strong>Outsourced processing is not independent review of that same processing.</strong> External reviewers do not automatically gain
    business approval, director/partner, or bank-signatory authority.
  </li>
</ul>

<!-- Figure 2: Operating Arrangements & Natural-Person Independence -->
<div class="figure">
  <svg viewBox="0 0 760 198" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <marker id="id-arr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto">
        <path d="M 0 1 L 10 5 L 0 9 z" fill="#0F172A"/>
      </marker>
    </defs>

    <!-- Left: Identity Collapse -->
    <rect x="8" y="8" width="240" height="182" rx="6" fill="#FEF2F2" stroke="#DC2626" stroke-width="1.4"/>
    <text x="20" y="25" font-size="8.6" font-weight="700" fill="#991B1B">NATURAL-PERSON ATTRIBUTION</text>
    <rect x="20" y="36" width="110" height="26" rx="4" fill="#FFFFFF" stroke="#FCA5A5"/>
    <text x="75" y="52" text-anchor="middle" font-size="7.4" fill="#0F172A">login: owner@co</text>
    <rect x="20" y="68" width="110" height="26" rx="4" fill="#FFFFFF" stroke="#FCA5A5"/>
    <text x="75" y="84" text-anchor="middle" font-size="7.4" fill="#0F172A">login: checker@co</text>
    <rect x="20" y="100" width="110" height="26" rx="4" fill="#FFFFFF" stroke="#FCA5A5"/>
    <text x="75" y="116" text-anchor="middle" font-size="7.4" fill="#0F172A">svc: api-bot-01</text>

    <line x1="130" y1="49" x2="152" y2="81" stroke="#DC2626" stroke-width="1.4"/>
    <line x1="130" y1="81" x2="152" y2="81" stroke="#DC2626" stroke-width="1.4"/>
    <line x1="130" y1="113" x2="152" y2="81" stroke="#DC2626" stroke-width="1.4"/>

    <rect x="154" y="57" width="84" height="48" rx="5" fill="#991B1B"/>
    <text x="196" y="76" text-anchor="middle" font-size="8" font-weight="700" fill="#FFFFFF">person:01</text>
    <text x="196" y="89" text-anchor="middle" font-size="7" fill="#FEE2E2">1 Natural Person</text>
    <text x="196" y="99" text-anchor="middle" font-size="6.8" fill="#FECACA">NOT independent</text>

    <text x="20" y="148" font-size="7.4" font-weight="700" fill="#991B1B">Rule (§5.3.3):</text>
    <text x="20" y="160" font-size="7.2" fill="#334155">Multiple accounts, sessions, or service</text>
    <text x="20" y="172" font-size="7.2" fill="#334155">principals controlled by 1 person = 1 person.</text>
    <text x="20" y="183" font-size="7.2" fill="#991B1B">Shared credentials never prove independence.</text>

    <!-- Middle: 5 Distinct Inputs -->
    <rect x="262" y="8" width="236" height="182" rx="6" fill="#F8FAFC" stroke="#047857" stroke-width="1.4"/>
    <text x="274" y="25" font-size="8.6" font-weight="700" fill="#065F46">5 SEPARATE POLICY INPUTS (§5.3.1)</text>
    <rect x="274" y="35" width="212" height="24" rx="4" fill="#ECFDF5" stroke="#A7F3D0"/>
    <text x="282" y="50" font-size="7.5" fill="#065F46"><tspan font-weight="700">1. Governance Mode:</tspan> policy posture only</text>
    <rect x="274" y="64" width="212" height="24" rx="4" fill="#EFF6FF" stroke="#BFDBFE"/>
    <text x="282" y="79" font-size="7.5" fill="#1E40AF"><tspan font-weight="700">2. Operating Arrangement:</tspan> 6 context profiles</text>
    <rect x="274" y="93" width="212" height="24" rx="4" fill="#FEF3C7" stroke="#FDE68A"/>
    <text x="282" y="108" font-size="7.5" fill="#92400E"><tspan font-weight="700">3. Natural Persons:</tspan> stable identity refs</text>
    <rect x="274" y="122" width="212" height="24" rx="4" fill="#F3E8FF" stroke="#E9D5FF"/>
    <text x="282" y="137" font-size="7.5" fill="#6B21A8"><tspan font-weight="700">4. Delegated Authority:</tspan> thresholds &amp; joint rules</text>
    <rect x="274" y="151" width="212" height="29" rx="4" fill="#FFFFFF" stroke="#CBD5E1"/>
    <text x="282" y="164" font-size="7.4" fill="#0F172A"><tspan font-weight="700">5. Controls &amp; Evidence:</tspan> active, scoped, current</text>
    <text x="282" y="175" font-size="6.9" fill="#64748B">No universal minimum employee headcount rule</text>

    <!-- Right: External Reviewer Boundary -->
    <rect x="512" y="8" width="240" height="182" rx="6" fill="#EFF6FF" stroke="#1D4ED8" stroke-width="1.4"/>
    <text x="524" y="25" font-size="8.6" font-weight="700" fill="#1E40AF">EXTERNAL REVIEWER BOUNDARY</text>
    <rect x="524" y="36" width="216" height="44" rx="4" fill="#FFFFFF" stroke="#93C5FD"/>
    <text x="532" y="50" font-size="7.6" font-weight="700" fill="#1E40AF">Minimum Scoped Access Only</text>
    <text x="532" y="62" font-size="7.1" fill="#334155">• Named reviewer + firm + engagement scope</text>
    <text x="532" y="73" font-size="7.1" fill="#334155">• Cadence, evidence returned &amp; escalation</text>

    <rect x="524" y="88" width="216" height="44" rx="4" fill="#FFFBEB" stroke="#F59E0B"/>
    <text x="532" y="102" font-size="7.6" font-weight="700" fill="#92400E">Independence Assessed, Not Assumed</text>
    <text x="532" y="114" font-size="7.1" fill="#334155">• Outsourced processing ≠ independent review</text>
    <text x="532" y="125" font-size="7.1" fill="#334155">• Engagement alone ≠ completed review</text>

    <rect x="524" y="140" width="216" height="40" rx="4" fill="#FEF2F2" stroke="#FCA5A5"/>
    <text x="532" y="154" font-size="7.6" font-weight="700" fill="#991B1B">Never Confers Business Authority</text>
    <text x="532" y="166" font-size="7.1" fill="#334155">No automatic payment approval, director,</text>
    <text x="532" y="176" font-size="7.1" fill="#334155">partner, or bank-signatory power.</text>
  </svg>
  <div class="figure-caption">
    <strong>Figure 2 — Identity-Aware Policy Inputs, Natural-Person Attribution &amp; External Reviewer Boundaries (§§5.3.1–5.3.3).</strong>
  </div>
</div>

<!-- ==================== SECTION 4 ==================== -->
<h2>4. Four Conflict Dispositions &amp; Compensating-Control Lifecycle</h2>
<p>
  <strong>Conflict detection and conflict disposition are separate decisions (§5.3.4).</strong>
  The canonical <code>G_sod</code> conflict graph detects incompatible activity pairs or sets regardless of entity size,
  operating arrangement, or intended exception. Default enforcement is <strong>fail closed</strong> for prohibited actions
  and missing/invalid control evidence. An explicit, versioned, testable catalogue of <strong>critical/non-waivable
  conflicts</strong> remains blocked regardless of size, partnership agreement, or risk acceptance — never inferred from a UI label.
</p>

<table>
  <thead>
    <tr><th style="width:16%">Disposition</th><th style="width:44%">Normative Meaning</th><th style="width:40%">Required UI / Governance Treatment</th></tr>
  </thead>
  <tbody>
    <tr><td><span class="pill green">PREVENTED</span></td><td>Incompatible capabilities are not simultaneously exercisable by the same responsible natural person; enforcement blocks the conflicting assignment or action.</td><td>Rendered as <strong>Separated</strong>; shows handoff and accountable identities where authorised.</td></tr>
    <tr><td><span class="pill amber">MITIGATED</span></td><td>The combination remains possible, but approved compensating controls are active, appropriately independent, in scope, and backed by current evidence.</td><td>Rendered as <strong>Mitigated</strong> (amber/non-green — <strong>never</strong> green "SoD compliant"). Underlying conflict stays visible with control owner, next due date, and evidence status.</td></tr>
    <tr><td><span class="pill blue">ACCEPTED</span></td><td>An authorised non-self decision-maker (or, where policy permits for a sole operator, an explicit <strong>accountable-owner acknowledgement</strong>) accepts specified residual risk for a bounded scope and period.</td><td>Rendered as <strong>Accepted</strong> (non-green — <strong>never</strong> "SoD compliant"). Shows approver/acknowledger, rationale, residual-risk rating (<code>low|moderate|high|critical</code>), scope, and expiry/review date.</td></tr>
    <tr><td><span class="pill red">UNCONTROLLED</span></td><td>The conflict exists without sufficient active mitigation or valid acceptance, OR a required control failed, expired, went overdue, lost independence, or lacks evidence.</td><td>Rendered as <strong>Uncontrolled</strong> (red); shows reason, affected activity, risk, and remediation path; blocks actions where policy requires.</td></tr>
  </tbody>
</table>

<h3>4.1 Compensating-Control Contract (§5.3.5)</h3>
<p>
  A compensating control is a <strong>separately identifiable, auditable obligation</strong> — never a free-text note or a
  checkbox saying "we have an accountant". Every control definition/instance must record:
  <strong>(1)</strong> stable ID, version, and purpose;
  <strong>(2)</strong> control type (<code>preventive</code>, <code>detective</code>, or <code>corrective</code>);
  <strong>(3)</strong> exact conflict/risk IDs addressed;
  <strong>(4)</strong> accountable performer and independent reviewer with natural-person identities and independence relationship;
  <strong>(5)</strong> bounded scope (entity, module, activity, account, payee, employee, asset, transaction, value);
  <strong>(6)</strong> trigger or frequency;
  <strong>(7)</strong> required source records and evidence reference (e.g. bank-originated statement);
  <strong>(8)</strong> completion timestamp, performer, result, reviewer, review timestamp, and findings;
  <strong>(9)</strong> exception/escalation owner and remediation deadline; and
  <strong>(10)</strong> effective date, expiry/revalidation date, and status.
  <strong>Detective controls never retroactively prevent the underlying action</strong> and must be labeled accordingly.
  Failure, overdue review, missing evidence, or changed scope automatically triggers reassessment and reverts the conflict
  disposition to <code>UNCONTROLLED</code> until resolved.
</p>

<!-- Figure 3: Conflict Disposition State Machine -->
<div class="figure">
  <svg viewBox="0 0 760 192" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <marker id="st-arr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto">
        <path d="M 0 1 L 10 5 L 0 9 z" fill="#334155"/>
      </marker>
      <marker id="st-red" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto">
        <path d="M 0 1 L 10 5 L 0 9 z" fill="#DC2626"/>
      </marker>
    </defs>

    <!-- Detection Node -->
    <rect x="8" y="52" width="136" height="84" rx="6" fill="#0F172A"/>
    <text x="76" y="72" text-anchor="middle" font-size="8.6" font-weight="700" fill="#34D399">G_sod Detection</text>
    <text x="76" y="87" text-anchor="middle" font-size="7.3" fill="#E2E8F0">All governance modes</text>
    <text x="76" y="99" text-anchor="middle" font-size="7.3" fill="#E2E8F0">By natural person</text>
    <text x="76" y="114" text-anchor="middle" font-size="7.1" font-weight="700" fill="#FCA5A5">NO SINGLE_OWNER</text>
    <text x="76" y="125" text-anchor="middle" font-size="7.1" font-weight="700" fill="#FCA5A5">BYPASS</text>

    <!-- Branch 1: Critical Non-Waivable -->
    <line x1="144" y1="68" x2="188" y2="30" stroke="#DC2626" stroke-width="1.6" marker-end="url(#st-red)"/>
    <rect x="190" y="8" width="176" height="44" rx="6" fill="#7F1D1D"/>
    <text x="278" y="25" text-anchor="middle" font-size="8.2" font-weight="700" fill="#FFFFFF">CRITICAL / NON-WAIVABLE</text>
    <text x="278" y="38" text-anchor="middle" font-size="7.1" fill="#FECACA">Always BLOCKED regardless of size</text>
    <text x="278" y="48" text-anchor="middle" font-size="6.9" fill="#FCA5A5">Cannot be accepted or acknowledged</text>

    <!-- Branch 2: PREVENTED -->
    <line x1="144" y1="86" x2="188" y2="82" stroke="#334155" stroke-width="1.5" marker-end="url(#st-arr)"/>
    <rect x="190" y="62" width="176" height="42" rx="6" fill="#DCFCE7" stroke="#166534" stroke-width="1.4"/>
    <text x="278" y="78" text-anchor="middle" font-size="8.4" font-weight="700" fill="#166534">PREVENTED (Separated)</text>
    <text x="278" y="91" text-anchor="middle" font-size="7.2" fill="#14532D">Distinct natural persons · blocked</text>

    <!-- Branch 3: MITIGATED -->
    <line x1="144" y1="102" x2="188" y2="128" stroke="#334155" stroke-width="1.5" marker-end="url(#st-arr)"/>
    <rect x="190" y="112" width="176" height="36" rx="6" fill="#FEF3C7" stroke="#B45309" stroke-width="1.4"/>
    <text x="278" y="127" text-anchor="middle" font-size="8.4" font-weight="700" fill="#92400E">MITIGATED (Non-Green)</text>
    <text x="278" y="140" text-anchor="middle" font-size="7.1" fill="#78350F">Active, independent, evidenced control</text>

    <!-- Branch 4: ACCEPTED -->
    <line x1="144" y1="118" x2="188" y2="168" stroke="#334155" stroke-width="1.5" marker-end="url(#st-arr)"/>
    <rect x="190" y="154" width="176" height="34" rx="6" fill="#DBEAFE" stroke="#1E40AF" stroke-width="1.4"/>
    <text x="278" y="168" text-anchor="middle" font-size="8.4" font-weight="700" fill="#1E40AF">ACCEPTED (Non-Green)</text>
    <text x="278" y="180" text-anchor="middle" font-size="7" fill="#1E3A8A">Bounded non-self approval / owner ack</text>

    <!-- Arrows to UNCONTROLLED -->
    <line x1="366" y1="128" x2="496" y2="108" stroke="#DC2626" stroke-width="1.5" stroke-dasharray="4,2" marker-end="url(#st-red)"/>
    <line x1="366" y1="168" x2="496" y2="128" stroke="#DC2626" stroke-width="1.5" stroke-dasharray="4,2" marker-end="url(#st-red)"/>
    <text x="428" y="92" text-anchor="middle" font-size="6.9" font-weight="700" fill="#991B1B">Failed / Overdue /</text>
    <text x="428" y="101" text-anchor="middle" font-size="6.9" font-weight="700" fill="#991B1B">Missing Evidence</text>
    <text x="438" y="168" text-anchor="middle" font-size="6.9" font-weight="700" fill="#991B1B">Expired / Revoked /</text>
    <text x="438" y="177" text-anchor="middle" font-size="6.9" font-weight="700" fill="#991B1B">Scope Changed</text>

    <!-- UNCONTROLLED Box -->
    <rect x="498" y="64" width="252" height="100" rx="6" fill="#FEF2F2" stroke="#DC2626" stroke-width="1.6"/>
    <text x="624" y="83" text-anchor="middle" font-size="9" font-weight="700" fill="#991B1B">UNCONTROLLED (Fail Closed)</text>
    <text x="510" y="100" font-size="7.4" fill="#1E293B">• No sufficient active mitigation or valid acceptance</text>
    <text x="510" y="114" font-size="7.4" fill="#1E293B">• Automatically triggered on stale/failed controls</text>
    <text x="510" y="128" font-size="7.4" fill="#1E293B">• Shows reason, affected activity &amp; remediation path</text>
    <text x="510" y="142" font-size="7.4" fill="#1E293B">• Blocks prohibited actions until valid disposition</text>
    <text x="510" y="156" font-size="7.2" font-weight="700" fill="#991B1B">• Escalates if all principals are conflicted</text>
  </svg>
  <div class="figure-caption">
    <strong>Figure 3 — Identity-Aware Conflict Disposition State Machine &amp; Fail-Closed Reversion (§§5.3.4–5.3.5).</strong>
    Both <code>MITIGATED</code> and <code>ACCEPTED</code> remain visible conflicts (never green "SoD compliant") and revert to <code>UNCONTROLLED</code> upon expiry, revocation, or control failure.
  </div>
</div>

<!-- ==================== SECTION 5 & 6 ==================== -->
<h2>5. Sole-Operator Risk Acknowledgement, UX Semantics &amp; Escalation</h2>
<p>
  Where an organisation has <strong>no independent natural person available</strong> (such as a sole operator or sole
  authorised principal), Entry does not pretend segregation exists and does not dead-end or shame the operator:
</p>
<ul>
  <li><strong>Accountable-Owner Acknowledgement vs. Independent Approval (§5.3.4):</strong> The person whose conflict
    is being accepted MUST NEVER be represented as an independent approver of their own exception. Where policy permits,
    a sole operator may record an explicit <strong>accountable-owner acknowledgement</strong> of inherent residual risk
    within their legal/delegated authority. Entry MUST label it distinctly, record that <em>no independent approver was
    available</em>, capture the documented residual-risk rating (<code>low</code>, <code>moderate</code>, <code>high</code>,
    <code>critical</code> — never an unexplained numeric score), set bounded start/end and review dates, and require
    external governance/review where policy or law demands. Critical/non-waivable conflicts can never be owner-acknowledged.
  </li>
  <li><strong>Multi-Principal &amp; Deadlock Escalation:</strong> Where multiple principals exist, conflicted beneficiaries
    cannot approve their own related-party exceptions. If all principals are conflicted or no authorised decision-maker
    exists, Entry exposes the unresolved governance decision and suspends release rather than inventing an approver.
  </li>
  <li><strong>UX, Interactive DAG Explorer &amp; Privacy Boundaries (§5.3.8):</strong> Every SoD-sensitive action and
    Settings/IAM view must distinguish <strong>Separated</strong>, <strong>Mitigated</strong>, <strong>Accepted</strong>,
    and <strong>Uncontrolled</strong>. The Interactive DAG Explorer and audit views must render conflict edges independently
    of role grants, person assignments, control bindings, and disposition so auditors can inspect why a conflict exists,
    who performs each activity, what control applies, evidence due/received, approval authority, expiry, and residual risk.
    Conflict explanations MUST preserve <code>access_tier</code> boundaries so restricted payroll or banking details never leak.
  </li>
</ul>

<h2>6. Normative Policy Guardrails — What Entry MUST Never Imply (§3.3)</h2>
<div class="callout red">
  <strong>Eight Prohibited Implications (Mandatory Across Spec, Guide, UI Copy &amp; Tests):</strong>
  <ol style="margin-top:4px; margin-bottom:0;">
    <li>A sole operator achieves full segregation merely by acknowledging a conflict.</li>
    <li>Two accounts, logins, sessions, or service principals controlled by one natural person create independent maker/checker roles.</li>
    <li>An external accountant, bookkeeper, or payroll provider is automatically independent for every activity (or that engagement alone proves review completion).</li>
    <li>A compensating control automatically prevents the underlying conflict.</li>
    <li>A detective control retroactively prevents an action that already occurred.</li>
    <li>An <code>ACCEPTED</code> conflict is equivalent to a <code>PREVENTED</code> conflict.</li>
    <li>A UI status of <code>MITIGATED</code> or <code>ACCEPTED</code> means the organisation is fully "SoD compliant" (never render green "SoD compliant").</li>
    <li>The revised specification means runtime enforcement or database schemas already exist in production.</li>
  </ol>
</div>

<!-- ==================== SECTION 7 ==================== -->
<h2>7. Workflow-Specific &amp; Cross-Module Conflict Baselines (§5.3.7)</h2>
<p>
  A role that appears safe within a single module can still create a severe end-to-end fraud or error chain when combined
  with another module's capabilities. Entry's policy catalogue and automated test matrix must evaluate all 10 baselines:
</p>
<table>
  <thead>
    <tr><th style="width:20%">Workflow / Domain</th><th style="width:40%">Core Conflicts Evaluated</th><th style="width:40%">Compensating Controls Where Separation Is Unavailable</th></tr>
  </thead>
  <tbody>
    <tr><td><strong>1. Payables / Suppliers</strong></td><td>Supplier creation or bank-detail change vs. invoice processing, payment approval/preparation/release, and bank reconciliation.</td><td>Independent callback to previously verified contact; dual bank release; payment limits/alerts; independent statement reconciliation.</td></tr>
    <tr><td><strong>2. Payroll</strong></td><td>Employee creation/termination and pay/bank changes vs. timesheet approval, payroll calculation/approval/release, and reconciliation.</td><td>Independent employee/pay-change verification; principal approval; external provider/accountant review; bank recon &amp; exception reports.</td></tr>
    <tr><td><strong>3. Treasury</strong></td><td>Transfer initiation/preparation vs. approval/release, credential custody, and bank reconciliation.</td><td>Bank-side dual authorisation; separate read-only statement feed; independent reconciliation and transfer alerts.</td></tr>
    <tr><td><strong>4. Receivables / Cash</strong></td><td>Customer master-data/credit changes, invoice/credit-note creation, receipt custody/application, write-offs/refunds, and reconciliation.</td><td>Independent refund/write-off approval; bank-originated receipt reconciliation; periodic customer master-data review.</td></tr>
    <tr><td><strong>5. Books / Close</strong></td><td>Journal preparation vs. approval/posting, control-account adjustment, period close/reopen, and reconciliation.</td><td>Independent journal/close review; locked periods; immutable adjustment evidence; external period review.</td></tr>
    <tr><td><strong>6. Procurement / Stock</strong></td><td>Purchase approval, supplier maintenance, goods receipt, stock adjustment, invoice matching, and payment.</td><td>Independent receipt evidence; cycle counts; exception-based three-way-match review.</td></tr>
    <tr><td><strong>7. Assets</strong></td><td>Acquisition approval, receipt/custody, register maintenance, depreciation/impairment, stocktake, and disposal/proceeds reconciliation.</td><td>Independent physical verification; disposal approval; proceeds reconciliation and register-change review.</td></tr>
    <tr><td><strong>8. Privileged Admin</strong></td><td>Access request, approval, provisioning, policy change, audit-log administration, and operational/financial approval.</td><td>Separate approval channel; time-bound JIT access; immutable external log export; independent access review; break-glass alert/review.</td></tr>
    <tr><td><strong>9. Tax / Statutory</strong></td><td>Return preparation, adjustment, approval, lodgement, and payment.</td><td>Independent return review; source-to-ledger reconciliation; documented principal authorisation.</td></tr>
    <tr><td><strong>10. Cross-Module Chains</strong></td><td>Upstream master-data or transaction control combined with downstream approval, release, or reconciliation in another module.</td><td>Evaluate end-to-end chain (never module-local only); external review, dual authorisation, or explicit residual-risk disposition.</td></tr>
  </tbody>
</table>

<!-- ==================== SECTION 8 ==================== -->
<h2>8. Five Normative Worked Examples (§7.3 A–E)</h2>
<p>
  These five normative test fixtures exercise §§5.3.1–5.3.8 across real-world organisation structures. They express
  <strong>intended policy outcomes</strong> — not a claim that runtime enforcement already exists.
</p>

<div class="card">
  <div class="card-title">Example A — Single Operator with Independent External Bank Reconciliation (<code>SINGLE_OPERATOR</code>)</div>
  <p style="margin-bottom:3px;">
    <strong>Assignments:</strong> <code>person:owner-01</code> holds supplier maintenance, invoice processing, payment prep/approval/release,
    and Books recording. Independent external accountant <code>person:reviewer-01</code> (<code>external-firm:accountant-01</code>)
    holds monthly <code>bank:reconcile</code> and <code>period:review</code> using bank-originated statements.
  </p>
  <p style="margin-bottom:0;">
    <strong>Outcome:</strong> <code>supplier-maintenance-vs-payment-release</code> → <span class="pill amber">MITIGATED</span>
    (verified bank-change control + payment alerts + monthly independent bank recon); <code>payment-release-vs-bank-reconciliation</code>
    → <span class="pill green">PREVENTED</span> (distinct natural person). <code>self-review: NOT_INDEPENDENT</code>; residual risk
    discloses owner controls the entire transaction chain; Review-Before-Commit and immutable attribution remain mandatory.
    If monthly reconciliation is missed or evidence is absent, disposition reverts to <span class="pill red">UNCONTROLLED</span>.
  </p>
</div>

<div class="card">
  <div class="card-title">Example B — Two-Person Partnership with Employees Restricted to Operational Work (<code>OWNER_MANAGED_RESTRICTED_STAFF</code>)</div>
  <p style="margin-bottom:3px;">
    <strong>Assignments:</strong> <code>employee-01</code> (invoice entry + document attach) and <code>employee-02</code>
    (goods receipt + inventory count) have <code>employee-financial-authority: none</code>. <code>partner-a</code> holds
    supplier maintenance, invoice verification, payment prep; <code>partner-b</code> holds purchase/payment approval and release;
    <code>external:accountant</code> performs bank reconciliation and month-end review.
  </p>
  <p style="margin-bottom:0;">
    <strong>Outcome:</strong> Both <code>supplier-maintenance-vs-payment-release</code> and <code>payment-release-vs-bank-reconciliation</code>
    → <span class="pill green">PREVENTED</span> via distinct principals and independent external reviewer. Employee capability boundaries
    are enforced objectively by the system, not merely stated in an HR policy.
  </p>
</div>

<div class="card">
  <div class="card-title">Example C — Partnership Requiring Dual-Principal Authority for Significant Payments (<code>PARTNERSHIP</code>)</div>
  <p style="margin-bottom:3px;">
    <strong>Authority Rules:</strong> Below threshold: <code>partner-a</code> OR <code>partner-b</code>. At/above threshold:
    <code>partner-a AND partner-b</code>. Related-party payment: non-beneficiary partner only; if all principals are conflicted,
    trigger <code>external-governance-escalation</code>. Deadlock suspends release; absence never permits automatic self-approval
    or expired delegation.
  </p>
  <p style="margin-bottom:0;">
    <strong>Outcome:</strong> <code>payment-preparer-vs-payment-approver</code> and <code>partner-self-approval</code> →
    <span class="pill green">PREVENTED</span>. Dual approval is an authorisation control, not proof both partners independently
    verified every underlying fact. One partner cannot satisfy both approvals via two accounts.
  </p>
</div>

<div class="card">
  <div class="card-title">Example D — Owner-Managed Business with External Accountant for Payroll &amp; Review (<code>EXTERNAL_REVIEW_SUPPORTED</code>)</div>
  <p style="margin-bottom:3px;">
    <strong>Assignments:</strong> <code>payroll-clerk-01</code> prepares payroll and enters timesheets; <code>owner-01</code>
    approves employee master changes, approves payroll, and releases wages; <code>external-accountant-01</code> performs
    triggered payroll-change review and monthly payroll-clearing reconciliation with required source evidence.
  </p>
  <p style="margin-bottom:0;">
    <strong>Outcome:</strong> External accountant's access is strictly scoped to review/reconciliation — they do <strong>not</strong>
    gain authority to approve payroll or release wages. Owner remains accountable for business authorisation.
  </p>
</div>

<div class="card">
  <div class="card-title">Example E — Larger Organisation with Conventional Separation (<code>STRUCTURED_TEAM</code>)</div>
  <p style="margin-bottom:3px;">
    <strong>Assignments:</strong> Distinct natural persons for Buyer, AP Clerk, Goods Receiver, Controller, Treasury Releaser,
    Bank Reconciler, IAM Admin, and Security Reviewer.
  </p>
  <p style="margin-bottom:0;">
    <strong>Outcome:</strong> Required workflow separations and <code>privileged-administration-vs-operational-approval</code>
    → <span class="pill green">PREVENTED</span>. The graph still evaluates actual natural-person identities and cross-module
    combinations — job titles alone never establish independence.
  </p>
</div>

<!-- ==================== SECTION 9 ==================== -->
<h2>9. Four DSL Artifacts (<code>dsl: 2.0.0</code>) &amp; Deterministic Projection</h2>
<p>
  Every Canonical Screen in Entry (16 total: Auth Shell, Home Workbench, 12 Module Workbenches, Tenant Settings/IAM,
  and Platform Catalog Admin Console) is authored in a compact <code>.ui.dsl</code> file backed by four artifacts:
  <strong>(1)</strong> read-only policy snapshot <code>entry.dag</code> exported from JS policy graphs;
  <strong>(2)</strong> role &amp; organisation/control inputs (<code>*.role</code> plus separate natural-person, authority,
  and compensating-control bindings);
  <strong>(3)</strong> versioned screen specs (<code>screens/*.ui.dsl</code> with <code>@meta</code>, <code>@graph-binding</code>,
  <code>@role-projections</code>, <code>@slot-bindings</code>, <code>@craft-per-projection</code>, <code>@custom-region</code>,
  and <code>@verify</code>); and
  <strong>(4)</strong> closed-world materialized blueprints (<code>out/&lt;role&gt;.ui</code> + design-time <code>@omitted-proof</code>).
</p>

<!-- Figure 4: 6-Step Projection Pipeline -->
<div class="figure">
  <svg viewBox="0 0 760 128" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <marker id="p-arr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="5" markerHeight="5" orient="auto">
        <path d="M 0 1 L 10 5 L 0 9 z" fill="#475569"/>
      </marker>
    </defs>
    <rect x="6" y="14" width="114" height="98" rx="6" fill="#EFF6FF" stroke="#1D4ED8" stroke-width="1.3"/>
    <text x="63" y="31" text-anchor="middle" font-size="8" font-weight="700" fill="#1E40AF">1. Plane Partition</text>
    <text x="63" y="47" text-anchor="middle" font-size="7.2" fill="#334155">role.plane == tenant</text>
    <text x="63" y="61" text-anchor="middle" font-size="7" fill="#475569">Drop pre-auth &amp;</text>
    <text x="63" y="73" text-anchor="middle" font-size="7" fill="#475569">catalog screens</text>
    <text x="63" y="99" text-anchor="middle" font-size="6.9" font-weight="700" fill="#047857">PASS: tenant only</text>
    <line x1="120" y1="63" x2="132" y2="63" stroke="#475569" stroke-width="1.4" marker-end="url(#p-arr)"/>

    <rect x="134" y="14" width="114" height="98" rx="6" fill="#ECFDF5" stroke="#047857" stroke-width="1.3"/>
    <text x="191" y="31" text-anchor="middle" font-size="8" font-weight="700" fill="#065F46">2. Closure (↓R)</text>
    <text x="191" y="47" text-anchor="middle" font-size="7.2" fill="#334155">batch:release ⇒</text>
    <text x="191" y="61" text-anchor="middle" font-size="7" fill="#475569">+ batch:read</text>
    <text x="191" y="73" text-anchor="middle" font-size="7" fill="#475569">+ treasury:acct:lookup</text>
    <text x="191" y="99" text-anchor="middle" font-size="6.9" font-weight="700" fill="#047857">3 nodes resolved</text>
    <line x1="248" y1="63" x2="260" y2="63" stroke="#475569" stroke-width="1.4" marker-end="url(#p-arr)"/>

    <rect x="262" y="14" width="114" height="98" rx="6" fill="#FEF2F2" stroke="#DC2626" stroke-width="1.3"/>
    <text x="319" y="31" text-anchor="middle" font-size="8" font-weight="700" fill="#991B1B">3. Identity G_sod</text>
    <text x="319" y="47" text-anchor="middle" font-size="7" fill="#334155">Detect all {u,v} ∈ ↓R</text>
    <text x="319" y="61" text-anchor="middle" font-size="6.9" fill="#475569">Check person, controls</text>
    <text x="319" y="73" text-anchor="middle" font-size="6.9" fill="#475569">&amp; valid disposition</text>
    <text x="319" y="99" text-anchor="middle" font-size="6.8" font-weight="700" fill="#991B1B">No SINGLE_OWNER skip</text>
    <line x1="376" y1="63" x2="388" y2="63" stroke="#475569" stroke-width="1.4" marker-end="url(#p-arr)"/>

    <rect x="390" y="14" width="114" height="98" rx="6" fill="#FFFBEB" stroke="#B45309" stroke-width="1.3"/>
    <text x="447" y="31" text-anchor="middle" font-size="8" font-weight="700" fill="#92400E">4. Lookup Proof</text>
    <text x="447" y="47" text-anchor="middle" font-size="7.1" fill="#334155">Every picker ∈ ↓R</text>
    <text x="447" y="61" text-anchor="middle" font-size="7" fill="#475569">No mgmt tab from</text>
    <text x="447" y="73" text-anchor="middle" font-size="7" fill="#475569">kind: lookup only</text>
    <text x="447" y="99" text-anchor="middle" font-size="6.9" font-weight="700" fill="#047857">PASS: firewall intact</text>
    <line x1="504" y1="63" x2="516" y2="63" stroke="#475569" stroke-width="1.4" marker-end="url(#p-arr)"/>

    <rect x="518" y="14" width="114" height="98" rx="6" fill="#F3E8FF" stroke="#7E22CE" stroke-width="1.3"/>
    <text x="575" y="31" text-anchor="middle" font-size="8" font-weight="700" fill="#6B21A8">5. access_tier</text>
    <text x="575" y="47" text-anchor="middle" font-size="7.1" fill="#334155">tiers: [general]</text>
    <text x="575" y="61" text-anchor="middle" font-size="7" fill="#475569">Mask payroll/bank</text>
    <text x="575" y="73" text-anchor="middle" font-size="7" fill="#475569">across 4 channels</text>
    <text x="575" y="99" text-anchor="middle" font-size="6.9" font-weight="700" fill="#047857">Dr == Cr preserved</text>
    <line x1="632" y1="63" x2="644" y2="63" stroke="#475569" stroke-width="1.4" marker-end="url(#p-arr)"/>

    <rect x="646" y="14" width="108" height="98" rx="6" fill="#0F172A"/>
    <text x="700" y="31" text-anchor="middle" font-size="8" font-weight="700" fill="#34D399">6. Materialize</text>
    <text x="700" y="47" text-anchor="middle" font-size="7.1" fill="#E2E8F0">Collapse empty bars</text>
    <text x="700" y="61" text-anchor="middle" font-size="7" fill="#CBD5E1">Land: #tab=batches</text>
    <text x="700" y="73" text-anchor="middle" font-size="7" fill="#CBD5E1">Emit @omitted-proof</text>
    <text x="700" y="99" text-anchor="middle" font-size="7" font-weight="700" fill="#FBBF24">out/&lt;role&gt;.ui</text>
  </svg>
  <div class="figure-caption">
    <strong>Figure 4 — Deterministic 6-Step <code>projectRoleUi()</code> Pipeline (§6.2).</strong>
    Step 3 detects every direct and transitive conflict across all operating arrangements before applying explicit dispositions.
  </div>
</div>

<!-- Figure 5: 4-Slot Workbench Across 4 Visual Modes -->
<div class="figure">
  <svg viewBox="0 0 760 206" xmlns="http://www.w3.org/2000/svg">
    <rect x="6" y="6" width="180" height="194" rx="6" fill="#FFFFFF" stroke="#1D4ED8" stroke-width="1.4"/>
    <rect x="6" y="6" width="180" height="23" rx="6" fill="#EFF6FF"/>
    <text x="96" y="21" text-anchor="middle" font-size="8.5" font-weight="700" fill="#1E40AF">1. Maker (AP Clerk)</text>
    <text x="16" y="41" font-size="7" font-weight="700" fill="#475569">SLOT 1 · ACTION BAR</text>
    <rect x="16" y="46" width="76" height="17" rx="3" fill="#047857"/>
    <text x="54" y="57" text-anchor="middle" font-size="6.8" font-weight="700" fill="#FFFFFF">+ New Bill</text>
    <rect x="98" y="46" width="78" height="17" rx="3" fill="#F1F5F9" stroke="#CBD5E1"/>
    <text x="137" y="57" text-anchor="middle" font-size="6.8" fill="#334155">Draft Batch</text>
    <text x="16" y="77" font-size="7" font-weight="700" fill="#475569">SLOT 2 · QUEUE STRIP</text>
    <rect x="16" y="82" width="160" height="19" rx="3" fill="#F8FAFC" stroke="#CBD5E1"/>
    <text x="96" y="94" text-anchor="middle" font-size="6.9" fill="#0F172A">Drafts (4) | Rejected (1)</text>
    <text x="16" y="114" font-size="7" font-weight="700" fill="#475569">SLOT 3 · TABS (Lands: Bills)</text>
    <text x="16" y="127" font-size="7.2" font-weight="700" fill="#047857" text-decoration="underline">Bills</text>
    <text x="46" y="127" font-size="7.2" fill="#64748B">Batches</text>
    <text x="16" y="143" font-size="7" font-weight="700" fill="#475569">SLOT 4 · DETAIL DRAWER</text>
    <rect x="16" y="148" width="160" height="43" rx="4" fill="#F8FAFC" stroke="#E2E8F0"/>
    <text x="23" y="161" font-size="6.9" fill="#0F172A">Handoff: "Submit for Approval"</text>
    <text x="23" y="173" font-size="6.7" fill="#DC2626">BANNED: Approve · Release · Void</text>
    <text x="23" y="184" font-size="6.7" fill="#475569">Pickers: supplier:lookup only</text>

    <rect x="195" y="6" width="180" height="194" rx="6" fill="#FFFFFF" stroke="#B45309" stroke-width="1.4"/>
    <rect x="195" y="6" width="180" height="23" rx="6" fill="#FFFBEB"/>
    <text x="285" y="21" text-anchor="middle" font-size="8.5" font-weight="700" fill="#92400E">2. Checker (Approver)</text>
    <text x="205" y="41" font-size="7" font-weight="700" fill="#475569">SLOT 1 · ACTION BAR</text>
    <rect x="205" y="46" width="160" height="17" rx="3" fill="#F1F5F9" stroke="#CBD5E1" stroke-dasharray="3,2"/>
    <text x="285" y="57" text-anchor="middle" font-size="6.8" fill="#64748B">COLLAPSED (0 create grants)</text>
    <text x="205" y="77" font-size="7" font-weight="700" fill="#475569">SLOT 2 · QUEUE STRIP</text>
    <rect x="205" y="82" width="160" height="19" rx="3" fill="#FFFBEB" stroke="#F59E0B"/>
    <text x="285" y="94" text-anchor="middle" font-size="6.9" font-weight="700" fill="#92400E">Awaiting Approval (6)</text>
    <text x="205" y="114" font-size="7" font-weight="700" fill="#475569">SLOT 3 · TABS (Lands: Bills)</text>
    <text x="205" y="127" font-size="7.2" font-weight="700" fill="#B45309" text-decoration="underline">Bills</text>
    <text x="235" y="127" font-size="7.2" fill="#64748B">Batches</text>
    <text x="205" y="143" font-size="7" font-weight="700" fill="#475569">SLOT 4 · DETAIL DRAWER</text>
    <rect x="205" y="148" width="160" height="43" rx="4" fill="#FFFBEB" stroke="#FDE68A"/>
    <text x="212" y="161" font-size="6.9" font-weight="700" fill="#92400E">Pinned: 3-Way Match + Bank Alert</text>
    <text x="212" y="173" font-size="6.7" fill="#0F172A">Approve (Dr/Cr) | Request Changes</text>
    <text x="212" y="184" font-size="6.7" fill="#475569">Soft-SoD: "Request Review"</text>

    <rect x="384" y="6" width="180" height="194" rx="6" fill="#FFFFFF" stroke="#047857" stroke-width="1.4"/>
    <rect x="384" y="6" width="180" height="23" rx="6" fill="#ECFDF5"/>
    <text x="474" y="21" text-anchor="middle" font-size="8.5" font-weight="700" fill="#065F46">3. Releaser (Sparse)</text>
    <text x="394" y="41" font-size="7" font-weight="700" fill="#475569">SLOT 1 · ACTION BAR</text>
    <rect x="394" y="46" width="160" height="17" rx="3" fill="#F1F5F9" stroke="#CBD5E1" stroke-dasharray="3,2"/>
    <text x="474" y="57" text-anchor="middle" font-size="6.8" fill="#64748B">COLLAPSED (0 create grants)</text>
    <text x="394" y="77" font-size="7" font-weight="700" fill="#475569">SLOT 2 · QUEUE STRIP</text>
    <rect x="394" y="82" width="160" height="19" rx="3" fill="#ECFDF5" stroke="#047857"/>
    <text x="474" y="94" text-anchor="middle" font-size="6.9" font-weight="700" fill="#065F46">Ready to Release (2)</text>
    <text x="394" y="114" font-size="7" font-weight="700" fill="#475569">SLOT 3 · TABS (Lands: Batches!)</text>
    <text x="394" y="127" font-size="7.2" font-weight="700" fill="#047857" text-decoration="underline">Payment Batches</text>
    <text x="475" y="127" font-size="6.6" fill="#DC2626">(No Bills/Supp)</text>
    <text x="394" y="143" font-size="7" font-weight="700" fill="#475569">SLOT 4 · BATCH DRAWER</text>
    <rect x="394" y="148" width="160" height="43" rx="4" fill="#F0FDF4" stroke="#BBF7D0"/>
    <text x="401" y="161" font-size="6.9" font-weight="700" fill="#065F46">Primary: "Release Batch"</text>
    <text x="401" y="173" font-size="6.7" fill="#0F172A">Review-Before-Commit + Idem Key</text>
    <text x="401" y="184" font-size="6.7" fill="#475569">Bank: treasury:account:lookup</text>

    <rect x="573" y="6" width="181" height="194" rx="6" fill="#FFFFFF" stroke="#64748B" stroke-width="1.4"/>
    <rect x="573" y="6" width="181" height="23" rx="6" fill="#F1F5F9"/>
    <text x="663" y="21" text-anchor="middle" font-size="8.5" font-weight="700" fill="#334155">4. Read-Only / External Rev.</text>
    <text x="583" y="41" font-size="7" font-weight="700" fill="#475569">SLOT 1 · ACTION BAR</text>
    <rect x="583" y="46" width="161" height="17" rx="3" fill="#F1F5F9" stroke="#CBD5E1" stroke-dasharray="3,2"/>
    <text x="663" y="57" text-anchor="middle" font-size="6.8" fill="#64748B">COLLAPSED (read/review only)</text>
    <text x="583" y="77" font-size="7" font-weight="700" fill="#475569">SLOT 2 · QUEUE STRIP</text>
    <rect x="583" y="82" width="161" height="19" rx="3" fill="#F8FAFC" stroke="#CBD5E1"/>
    <text x="663" y="94" text-anchor="middle" font-size="6.9" fill="#334155">Posted · Review Exceptions</text>
    <text x="583" y="114" font-size="7" font-weight="700" fill="#475569">SLOT 3 · TABS (Scoped Access)</text>
    <text x="583" y="127" font-size="7.2" font-weight="700" fill="#334155" text-decoration="underline">Bills</text>
    <text x="611" y="127" font-size="7.2" fill="#64748B">Batches</text>
    <text x="655" y="127" font-size="7.2" fill="#64748B">Audit Trail</text>
    <text x="583" y="143" font-size="7" font-weight="700" fill="#475569">SLOT 4 · EVIDENCE DRAWER</text>
    <rect x="583" y="148" width="161" height="43" rx="4" fill="#F8FAFC" stroke="#E2E8F0"/>
    <text x="590" y="161" font-size="6.9" fill="#0F172A">Immutable audit + SoD disposition</text>
    <text x="590" y="173" font-size="6.7" fill="#0F172A">CSV / PDF Export in More</text>
    <text x="590" y="184" font-size="6.7" fill="#64748B">0 payment/approval authority</text>
  </svg>
  <div class="figure-caption">
    <strong>Figure 5 — One Canonical Screen (<code>05-payables.ui.dsl</code>), Four Projected Visual Modes.</strong>
    Empty slots collapse cleanly to zero; external reviewers receive minimum scoped evidence access with zero approval authority.
  </div>
</div>

<!-- ==================== SECTION 10 ==================== -->
<h2>10. Orthogonal <code>access_tier</code> Data Masking &amp; Three Mechanical Bridges</h2>
<p>
  Feature RBAC controls <em>which buttons and tabs exist</em>; account confidentiality (<code>accounts.access_tier</code>
  in <code>account-scoping.js</code>) is strictly orthogonal and controls <em>which financial rows and account names are
  visible</em> across four tiers (<code>general</code>, <code>payroll</code>, <code>banking</code>, <code>executive</code>).
  Masking applies uniformly across all four UI channels (Navigation, <code>Cmd+K</code> Search, Home Needs-Attention Counts,
  and Review-Before-Commit Dr/Cr Previews — plus SoD conflict explanations) so zero side-channel leakage occurs and
  <strong>Total Debits always equal Total Credits to the exact cent</strong>.
</p>

<!-- Figure 6: access_tier Balanced Contra-Line Projection -->
<div class="figure">
  <svg viewBox="0 0 760 166" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <marker id="m-arr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto">
        <path d="M 0 1 L 10 5 L 0 9 z" fill="#7E22CE"/>
      </marker>
    </defs>
    <rect x="8" y="6" width="322" height="154" rx="6" fill="#FFFFFF" stroke="#047857" stroke-width="1.4"/>
    <rect x="8" y="6" width="322" height="23" rx="6" fill="#ECFDF5"/>
    <text x="169" y="21" text-anchor="middle" font-size="8.6" font-weight="700" fill="#065F46">Full Access Actor: [general, payroll, banking]</text>
    <text x="18" y="44" font-size="7.4" font-weight="700" fill="#64748B">ACCOUNT (TIER)</text>
    <text x="225" y="44" text-anchor="end" font-size="7.4" font-weight="700" fill="#64748B">DEBIT</text>
    <text x="315" y="44" text-anchor="end" font-size="7.4" font-weight="700" fill="#64748B">CREDIT</text>
    <line x1="16" y1="49" x2="322" y2="49" stroke="#CBD5E1"/>
    <text x="18" y="65" font-size="8" fill="#0F172A">5100 Gross Wages</text>
    <rect x="115" y="56" width="42" height="12" rx="2" fill="#FEE2E2"/><text x="136" y="65" text-anchor="middle" font-size="6.7" font-weight="700" fill="#991B1B">payroll</text>
    <text x="225" y="65" text-anchor="end" font-size="8" fill="#0F172A">$10,000.00</text>
    <text x="315" y="65" text-anchor="end" font-size="8" fill="#94A3B8">—</text>
    <text x="18" y="86" font-size="8" fill="#0F172A">2110 PAYG Withholding</text>
    <rect x="128" y="77" width="42" height="12" rx="2" fill="#E2E8F0"/><text x="149" y="86" text-anchor="middle" font-size="6.7" font-weight="700" fill="#334155">general</text>
    <text x="225" y="86" text-anchor="end" font-size="8" fill="#94A3B8">—</text>
    <text x="315" y="86" text-anchor="end" font-size="8" fill="#0F172A">$2,400.00</text>
    <text x="18" y="107" font-size="8" fill="#0F172A">1000 Operating Bank</text>
    <rect x="118" y="98" width="44" height="12" rx="2" fill="#FEF3C7"/><text x="140" y="107" text-anchor="middle" font-size="6.7" font-weight="700" fill="#92400E">banking</text>
    <text x="225" y="107" text-anchor="end" font-size="8" fill="#94A3B8">—</text>
    <text x="315" y="107" text-anchor="end" font-size="8" fill="#0F172A">$7,600.00</text>
    <line x1="16" y1="120" x2="322" y2="120" stroke="#94A3B8"/>
    <text x="18" y="138" font-size="8.2" font-weight="700" fill="#065F46">Balanced Total</text>
    <text x="225" y="138" text-anchor="end" font-size="8.2" font-weight="700" fill="#065F46">$10,000.00</text>
    <text x="315" y="138" text-anchor="end" font-size="8.2" font-weight="700" fill="#065F46">$10,000.00</text>

    <line x1="332" y1="83" x2="414" y2="83" stroke="#7E22CE" stroke-width="2" marker-end="url(#m-arr)"/>
    <text x="373" y="71" text-anchor="middle" font-size="7.3" font-weight="700" fill="#6B21A8">projectScoped</text>
    <text x="373" y="98" text-anchor="middle" font-size="7" fill="#64748B">JournalEntry()</text>

    <rect x="418" y="6" width="334" height="154" rx="6" fill="#FFFFFF" stroke="#7E22CE" stroke-width="1.4"/>
    <rect x="418" y="6" width="334" height="23" rx="6" fill="#F3E8FF"/>
    <text x="585" y="21" text-anchor="middle" font-size="8.6" font-weight="700" fill="#6B21A8">Scoped Actor: [general] Only (No Payroll / Banking)</text>
    <text x="428" y="44" font-size="7.4" font-weight="700" fill="#64748B">VISIBLE / MASKED ACCOUNT</text>
    <text x="645" y="44" text-anchor="end" font-size="7.4" font-weight="700" fill="#64748B">DEBIT</text>
    <text x="742" y="44" text-anchor="end" font-size="7.4" font-weight="700" fill="#64748B">CREDIT</text>
    <line x1="426" y1="49" x2="744" y2="49" stroke="#CBD5E1"/>
    <text x="428" y="65" font-size="8" fill="#0F172A">2110 PAYG Withholding</text>
    <text x="645" y="65" text-anchor="end" font-size="8" fill="#94A3B8">—</text>
    <text x="742" y="65" text-anchor="end" font-size="8" fill="#0F172A">$2,400.00</text>
    <rect x="426" y="74" width="318" height="37" rx="4" fill="#FAF5FF" stroke="#D8B4FE" stroke-dasharray="3,2"/>
    <text x="434" y="88" font-size="7.6" font-weight="700" fill="#6B21A8">[Restricted Contra — 2 masked]</text>
    <text x="434" y="102" font-size="7" fill="#64748B">Account names, IDs &amp; memos stripped</text>
    <text x="648" y="90" text-anchor="end" font-size="8" font-weight="700" fill="#6B21A8">$10,000.00</text>
    <text x="742" y="90" text-anchor="end" font-size="8" font-weight="700" fill="#6B21A8">$7,600.00</text>
    <line x1="426" y1="120" x2="744" y2="120" stroke="#94A3B8"/>
    <text x="428" y="138" font-size="8.2" font-weight="700" fill="#6B21A8">Balanced Total (Zero Leak)</text>
    <text x="645" y="138" text-anchor="end" font-size="8.2" font-weight="700" fill="#6B21A8">$10,000.00</text>
    <text x="742" y="138" text-anchor="end" font-size="8.2" font-weight="700" fill="#6B21A8">$10,000.00</text>
  </svg>
  <div class="figure-caption">
    <strong>Figure 6 — Orthogonal <code>access_tier</code> Projection.</strong>
    Balances stay exact to the cent without leaking executive salaries or bank details across journals or conflict explanations.
  </div>
</div>

<p>
  <strong>Three Mechanical Bridges to Production UI:</strong>
  <strong>(1) Two-Phase AI &amp; Human Authoring Protocol</strong> (edit <code>screens/*.ui.dsl</code> and review
  <code>out/&lt;role&gt;.ui</code> diffs before writing plain CSP-safe HTML/CSS/ES modules stamped with
  <code>@ui-dsl-source</code> SHA-256 headers);
  <strong>(2) Automated 17-Check Verifier</strong> (<code>tools/check-ui-dsl.js</code> / <code>npm run lint:ui-dsl</code>);
  and <strong>(3) Golden <code>out/&lt;role&gt;.ui</code> Test Oracles</strong> in Playwright and
  <code>test/architecture/ux/ui-capability-fuzz.test.js</code>.
</p>

<!-- ==================== SECTION 11 ==================== -->
<h2>11. Six Formal Laws &amp; Expanded 17-Check Automated Verifier (§6.4 &amp; §8.4)</h2>
<p>
  The 2026-12-29 SoD revision expands <code>tools/check-ui-dsl.js</code> from 10 checks to <strong>17 formal
  verification functions</strong> enforcing all Six Mathematical Laws (Downward-Closure Completeness; Monotonicity &amp;
  Safe Collapse; SoD Disjointness, Identity &amp; Disposition; Strict <code>lookup</code> vs. <code>read</code> Boundary;
  Hard Plane Partition + Orthogonal <code>access_tier</code> Masking; and Governance, Operating Arrangement &amp; Extension
  Isolation):
</p>

<table>
  <thead>
    <tr><th style="width:24%">Verifier Function</th><th style="width:41%">Formal Condition Checked</th><th style="width:35%">Drift / Defect Prevented</th></tr>
  </thead>
  <tbody>
    <tr><td><code>loadPermissionGraph</code></td><td>Reads canonical <code>permission-graph.js</code> + <code>sod-conflict-matrix.js</code></td><td>Hallucinated or misspelled permission keys</td></tr>
    <tr><td><code>enumerateValidIdeals</code></td><td>Enumerates per-person downward-closed order ideals independent in <code>G_sod</code>; separately exercises multi-person assignments &amp; explicit dispositions (no <code>SINGLE_OWNER</code> bypass)</td><td>Untested sparse/hybrid roles and single-owner conflict suppression</td></tr>
    <tr><td><code>verifyDownwardClosure</code></td><td>Every <code>binds-lookup=</code> and preview call inside an action bound to <code>u</code> lies in <code>↓u</code></td><td>Forms triggering 403 when populating pickers</td></tr>
    <tr><td><code>verifyLandingCoverage</code></td><td>Every non-empty valid ideal has <code>&gt;= 1</code> permitted entry in <code>landing-order</code></td><td>Sparse roles hitting a dead screen</td></tr>
    <tr><td><code>verifySodDisjointness</code></td><td>Strict per-person role sets contain no conflict pair; permitted exceptions evaluated via explicit disposition without hiding conflict</td><td>Conflicting actions rendered together or hidden by governance mode</td></tr>
    <tr><td><code>verifyPersonIndependence</code></td><td>Evaluates independence by stable natural-person identity, not accounts, sessions, or service principals</td><td>Same-person multi-account false separation</td></tr>
    <tr><td><code>verifyConflictDisposition</code></td><td>Every detected conflict has one valid disposition and critical/non-waivable conflicts remain blocked</td><td>Silent conflict suppression or unsafe waiver</td></tr>
    <tr><td><code>verifyCompensatingControls</code></td><td>Verifies scope, performer/reviewer independence, cadence, evidence, failure handling, and expiry</td><td>Stale, missing, or ineffective control</td></tr>
    <tr><td><code>verifyRiskAcceptance</code></td><td>Verifies authorised non-self approval (or distinct sole-owner acknowledgement), bounded scope, rationale, residual risk, expiry, and review</td><td>Self-approved or indefinite risk acceptance</td></tr>
    <tr><td><code>verifyExternalReviewer</code></td><td>Verifies external-party scope, access minimisation, actual evidence, and review completion</td><td>Treating an accountant's existence as completed independent review</td></tr>
    <tr><td><code>verifyOperatingArrangements</code></td><td>Exercises all 6 operating-arrangement fixtures (sole operator through structured team)</td><td>Large-enterprise-only assumptions and unusable small-business UX</td></tr>
    <tr><td><code>verifyWorkflowConflictCoverage</code></td><td>Checks all 10 workflow baselines including cross-module end-to-end transaction chains</td><td>Module-local checks missing end-to-end conflicts</td></tr>
    <tr><td><code>verifyLookupBoundary</code></td><td>Zero management tabs or sensitive fields bind solely to <code>kind: lookup</code></td><td>Leaking supplier bank details to picker-only clerks</td></tr>
    <tr><td><code>verifyPlaneIsolation</code></td><td>Zero cross-plane links or keys across <code>pre-auth</code>, <code>tenant</code>, and <code>catalog</code></td><td>Catalog Admin bleeding into tenant UI or vice versa</td></tr>
    <tr><td><code>verifyDataScopeMasking</code></td><td>Ledger/report slots declare Full, Scoped (masked contra / summary), and Empty states</td><td>Out-of-balance journals under restricted <code>access_tier</code></td></tr>
    <tr><td><code>verifyProvenance</code></td><td>Recomputes SHA-256 digest matching <code>registry.json</code> + <code>@ui-dsl-source</code> headers</td><td>Quiet UI-vs-DSL divergence</td></tr>
    <tr><td><code>scanBannedPatterns</code></td><td>Scans outputs for <code>#000000</code>, <code>em</code> fonts, <code>window.confirm</code>, inline handlers, missing <code>&lt;label for&gt;</code>, missing auth <code>autocomplete</code>, missing <code>prefers-reduced-motion</code></td><td>Visual, CSP, and WCAG regressions</td></tr>
  </tbody>
</table>

<!-- ==================== SECTION 12 ==================== -->
<h2>12. 4-Wave Delivery Plan, Five Release Gates &amp; Document History</h2>
<p>
  Before retiring any legacy <code>public/</code> route under the Strangler Fig migration, every Canonical Screen must
  pass all <strong>Five Mandatory Release Gates (§9)</strong>:
  <strong>(1)</strong> Krug's 7-Point Trunk Test;
  <strong>(2)</strong> Nielsen's 10 Usability Heuristics (zero unresolved sev-3/sev-4);
  <strong>(3)</strong> WCAG 2.2 AA conformance + Entry AAA contrast (<code>&gt;= 7:1</code> primary, <code>&gt;= 4.5:1</code>
  tertiary/amber) &amp; <code>&gt;= 44x44 px</code> hit targets;
  <strong>(4)</strong> 3-User "Bite Your Tongue" DIY usability tests explicitly including a <em>single-operator owner,
  two-person/partnership principals, restricted operational employee, and external reviewer</em>; and
  <strong>(5)</strong> DSL Proof, Provenance, CSP &amp; Combinatorial Fuzz Gate.
</p>

<!-- Figure 7: 4-Wave Delivery Roadmap -->
<div class="figure">
  <svg viewBox="0 0 760 138" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <marker id="w-arr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto">
        <path d="M 0 1 L 10 5 L 0 9 z" fill="#475569"/>
      </marker>
    </defs>
    <rect x="6" y="6" width="176" height="126" rx="6" fill="#FEF2F2" stroke="#DC2626" stroke-width="1.4"/>
    <rect x="6" y="6" width="176" height="22" rx="6" fill="#FEE2E2"/>
    <text x="94" y="21" text-anchor="middle" font-size="8.4" font-weight="700" fill="#991B1B">WAVE 1 · FOUNDATIONS</text>
    <text x="15" y="42" font-size="7.3" font-weight="700" fill="#0F172A">#1047 devdocs/ui-dsl + export-dag</text>
    <text x="15" y="57" font-size="7.3" font-weight="700" fill="#0F172A">#1048 project-role + 17-check verifier</text>
    <text x="15" y="72" font-size="7.3" font-weight="700" fill="#0F172A">#1049 Golden specs + AGENTS.md</text>
    <text x="15" y="87" font-size="7.3" font-weight="700" fill="#0F172A">#1050 SoD matrix + org SoD backlog</text>
    <text x="15" y="102" font-size="7.3" font-weight="700" fill="#0F172A">#1051 Cmd+K Search + Drawers</text>
    <text x="15" y="122" font-size="6.9" fill="#991B1B" font-weight="600">Projects: #1 Portfolio · #2 Core · #5 UX</text>

    <line x1="182" y1="69" x2="195" y2="69" stroke="#475569" stroke-width="1.5" marker-end="url(#w-arr)"/>

    <rect x="197" y="6" width="176" height="126" rx="6" fill="#FFFBEB" stroke="#D97706" stroke-width="1.4"/>
    <rect x="197" y="6" width="176" height="22" rx="6" fill="#FEF3C7"/>
    <text x="285" y="21" text-anchor="middle" font-size="8.4" font-weight="700" fill="#92400E">WAVE 2 · CORE 4 MODULES</text>
    <text x="206" y="44" font-size="7.3" font-weight="700" fill="#0F172A">#1052 Entry.Books (03-books)</text>
    <text x="206" y="60" font-size="7.3" font-weight="700" fill="#0F172A">#1053 Entry.Treasury (04-treasury)</text>
    <text x="206" y="76" font-size="7.3" font-weight="700" fill="#0F172A">#1054 Entry.Payables (4 modes)</text>
    <text x="206" y="92" font-size="7.3" font-weight="700" fill="#0F172A">#1055 Entry.Receivables (06-ar)</text>
    <text x="206" y="122" font-size="6.9" fill="#92400E" font-weight="600">Projects: #9, #10, #11, #12 · #5</text>

    <line x1="373" y1="69" x2="386" y2="69" stroke="#475569" stroke-width="1.5" marker-end="url(#w-arr)"/>

    <rect x="388" y="6" width="176" height="126" rx="6" fill="#EFF6FF" stroke="#1D4ED8" stroke-width="1.4"/>
    <rect x="388" y="6" width="176" height="22" rx="6" fill="#DBEAFE"/>
    <text x="476" y="21" text-anchor="middle" font-size="8.4" font-weight="700" fill="#1E40AF">WAVE 3 · 10 MORE SCREENS</text>
    <text x="397" y="42" font-size="7.2" font-weight="700" fill="#0F172A">#1056 Tax · #1057 Assets/Projects</text>
    <text x="397" y="57" font-size="7.2" font-weight="700" fill="#0F172A">#1058 Stock (ext.* drawer cards)</text>
    <text x="397" y="72" font-size="7.2" font-weight="700" fill="#0F172A">#1059 Pay (access_tier masking)</text>
    <text x="397" y="87" font-size="7.2" font-weight="700" fill="#0F172A">#1060 Lease/Loan · #1061 Invest</text>
    <text x="397" y="102" font-size="7.2" font-weight="700" fill="#0F172A">#1062 Home · Settings · Catalog</text>
    <text x="397" y="122" font-size="6.9" fill="#1E40AF" font-weight="600">Projects: #7, #13–#19 · #5, #2</text>

    <line x1="564" y1="69" x2="577" y2="69" stroke="#475569" stroke-width="1.5" marker-end="url(#w-arr)"/>

    <rect x="579" y="6" width="175" height="126" rx="6" fill="#ECFDF5" stroke="#047857" stroke-width="1.4"/>
    <rect x="579" y="6" width="175" height="22" rx="6" fill="#DCFCE7"/>
    <text x="666" y="21" text-anchor="middle" font-size="8.4" font-weight="700" fill="#065F46">WAVE 4 · GATES &amp; RETIRE</text>
    <text x="588" y="44" font-size="7.3" font-weight="700" fill="#0F172A">#1063 Golden &lt;role&gt;.ui Oracles</text>
    <text x="588" y="59" font-size="7" fill="#334155">Playwright + WCAG 2.2 AA/AAA</text>
    <text x="588" y="72" font-size="7" fill="#334155">Trunk Test + Nielsen 10</text>
    <text x="588" y="90" font-size="7.3" font-weight="700" fill="#0F172A">#1064 Small-Org DIY &amp; Retire</text>
    <text x="588" y="104" font-size="7" fill="#334155">Freeze history/ + delete public/</text>
    <text x="588" y="122" font-size="6.9" fill="#065F46" font-weight="600">Projects: #5 UX · #6 FinOps</text>
  </svg>
  <div class="figure-caption">
    <strong>Figure 7 — 4-Wave v2.0 Daintree, Small-Organisation SoD &amp; DAG-First Projection DSL Delivery Roadmap (EPIC #1046).</strong>
  </div>
</div>

<div class="avoid-break">
<h3>Change History</h3>
<table>
  <thead>
    <tr><th style="width:14%">Date</th><th style="width:12%">Revision</th><th style="width:74%">Summary</th></tr>
  </thead>
  <tbody>
    <tr><td><code>2026-12-28</code></td><td><code>2.0.0</code></td><td>Initial visual PDF guide covering the 16 Canonical Screens, Permission DAG (<code>G_dep</code> / <code>G_sod</code>), orthogonal <code>access_tier</code> masking, 4 DSL artifacts, 10-check verifier, and EPIC #1046 4-wave delivery plan.</td></tr>
    <tr><td><code>2026-12-29</code></td><td><code>2.0.2</code></td><td>Aligned 100% with the revised normative specification (PR #1065): added operating arrangements vs. governance mode, natural-person independence, 13-item responsibility catalogue, 4 conflict dispositions, compensating-control contract, sole-operator accountable-owner acknowledgement, 8 prohibited policy implications, 10 workflow/cross-module baselines, all 5 worked examples (§7.3 A–E), 17-function verifier table (§8.4), and checked in reproducible builder <code>scripts/build-dag-dsl-guide-pdf.mjs</code>.</td></tr>
  </tbody>
</table>
</div>

</body>
</html>`;

async function main() {
  const launchOptions = {};
  const macChrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  if (fs.existsSync(macChrome)) {
    launchOptions.executablePath = macChrome;
  }

  const browser = await chromium.launch(launchOptions);
  try {
    const page = await browser.newPage();
    await page.setContent(html, { waitUntil: 'networkidle' });
    await page.pdf({
      path: pdfPath,
      format: 'A4',
      printBackground: true,
      displayHeaderFooter: true,
      headerTemplate:
        '<div style="font-size:7.3pt;color:#64748B;width:100%;padding:0 15mm;display:flex;justify-content:space-between;font-family:-apple-system,sans-serif;"><span>Entry.ERP v2.0 "Daintree" — DAG-First Projection DSL &amp; SoD Guide</span><span>Normative Spec Alignment (dsl: 2.0.0 · 2026-12-29)</span></div>',
      footerTemplate:
        '<div style="font-size:7.3pt;color:#64748B;width:100%;padding:0 15mm;display:flex;justify-content:space-between;font-family:-apple-system,sans-serif;"><span>docs/specs/entry-ux-dag-projection-dsl-spec.md · EPIC #1046 · PR #1065</span><span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span></div>',
      margin: { top: '18mm', right: '14mm', bottom: '18mm', left: '14mm' },
    });
    const stat = fs.statSync(pdfPath);
    process.stdout.write(`Generated PDF: ${pdfPath} (${(stat.size / 1024).toFixed(1)} KB)\n`);
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  process.stderr.write(`Failed to generate PDF: ${err.stack || err.message}\n`);
  process.exitCode = 1;
});
