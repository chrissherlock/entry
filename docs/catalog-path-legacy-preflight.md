# Legacy Catalog path-claim preflight

The Catalog exposes a read-only legacy inventory planner through
\`catalog.pathReservations.planLegacyImport()\`. It consumes the deterministic
v1 report produced by the #671 inventory tool. It does not apply claims or
change tenant files.

## Example

\`\`\`js
const plan = catalog.pathReservations.planLegacyImport({
  inventoryId: 'maintainer-data-dir-2026-12-23',
  report: inventoryReport,
});

const repeat = catalog.pathReservations.planLegacyImport({
  inventoryId: 'maintainer-data-dir-2026-12-23',
  report: inventoryReport,
  expectedReportHmac: plan.reportHmac,
});
\`\`\`

The report is validated against its version, counts, opaque references,
relative paths and unkeyed source fingerprints. Every safe relative path is
passed through the shared Catalog canonicalizer. The report's short SHA-256
path fingerprint is retained only as evidence; the planner independently
derives the keyed full-path and component-prefix HMACs.

The planner recomputes the inventory's opaque \`systemRef\` and \`moduleRef\`
against current Catalog \`systems\` and \`erp_modules\` rows. It binds a claim to
real immutable ERP/module GUIDs only when the references resolve uniquely and
the ERP identities agree. Unknown, orphaned or inconsistent ownership is
represented with \`ownerKind: 'unresolved'\` and a null ERP GUID. No synthetic
ERP GUID is generated.

## Preserving mismatches

Catalog-recorded module paths and observed slug-derived cleanup-candidate
paths remain separate claims. A \`module-path-mismatch\` or related finding
marks both sides as \`manual_repair\`; neither path is selected as canonical.
The planner preserves the \`apps/leases/\` and \`apps/leasing/\` paths as distinct
relative paths. It does not merge them because their names look similar.

Filesystem objects that have a safe relative path but are not already covered
by a claimed directory or file are added to the plan as unresolved
\`legacy-orphan-object\` claims. Objects whose path is intentionally omitted
from the inventory (such as attachment descendants) are not reconstructed;
their ancestor directory claim already blocks that subtree.

## Plan semantics

The returned plan includes:
- keyed \`inventoryIdHmac\`, \`reportHmac\`, \`reportIdHmac\` and deterministic
  \`planIdHmac\`;
- intended legacy owner and claim rows, including identity certainty,
  lifecycle state, source role and evidence;
- all original findings, within-report exact/ancestor conflicts, and conflicts
  with existing generation or legacy reservations;
- counts of manual-repair claims and unresolved owners.

\`importEnabled\` is always false in this workflow. Planning is read-only:
legacy import/owner/claim/prefix row counts are unchanged. The caller should
retain \`reportHmac\` and supply it as \`expectedReportHmac\` when retrying the
same inventory ID. A changed report under that ID fails closed.

The additive legacy tables and namespace guards prepare for a later,
explicitly authorized import. New normal reservations are rejected when their
full path or component-prefix fingerprints overlap an active/manual-repair
legacy claim. Legacy claims may overlap each other so the inventory can
preserve conflicting evidence without choosing a winner.

## Reviewed #671 findings

The reviewed maintainer inventory contains 1 system, 12 active modules, 103
path claims, 33 filesystem objects and 11 \`module-path-mismatch\` findings.
The preflight must preserve both stored \`apps/<module>/default.db\` paths and
observed slug-derived candidates. It must not touch SQLite databases or WAL,
SHM or journal sidecars. No production Catalog data or tenant filesystem
mutation is part of this planner.
