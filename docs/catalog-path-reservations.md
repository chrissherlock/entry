# Catalog path reservation API

The Catalog owns one reservation API exposed as \`catalog.pathReservations\`.
Provisioning, restore and cleanup code must use this API rather than writing
path-generation or claim tables directly.

## Acquire a complete target manifest

\`\`\`js
const generation = catalog.pathReservations.acquire({
  operationKey: 'create-system-request-123',
  erpGuid: 'immutable-erp-guid',
  targets: [
    {
      targetRole: 'books-database',
      relativePath: 'systems/acme/books.db',
    },
    {
      targetRole: 'attachments-directory',
      relativePath: 'systems/acme/attachments',
    },
    {
      targetRole: 'module-database',
      moduleGuid: 'immutable-module-guid',
      moduleType: 'payroll',
      relativePath: 'apps/payroll/acme.db',
    },
  ],
});
\`\`\`

Acquisition runs in one Catalog \`BEGIN IMMEDIATE\` transaction. It canonicalizes
all paths and derives all HMACs internally, creates the generation and all
claims/prefixes, and records the operation idempotency HMAC. Any late conflict
rolls back the entire operation. Exact and ancestor/descendant overlaps with
other generations are rejected; nested claims within one generation are
permitted.

The operation key is stored only as a keyed HMAC. Retrying the same key with
the same ERP identity and complete canonical target manifest returns the
existing generation. Reusing it with a different identity or manifest fails
with \`IDEMPOTENCY_KEY_REUSED\`.

The API returns opaque generation/claim IDs, roles, immutable module identity,
relative paths and lifecycle states. It never returns absolute DATA_DIR paths
or tenant file contents.

## Read and transition

- \`read({ generationId, erpGuid })\` returns the generation only when both
  opaque generation ID and ERP identity match.
- \`transition({ generationId, erpGuid, action })\` supports
  \`activate\`, \`cleanup_pending\`, and \`manual_repair\`.
- \`transition({ generationId, erpGuid, action: 'retire', cleanupProof })\`
  retires a cleanup-pending/manual-repair generation only after complete
  terminal-cleanup evidence is supplied.
- \`releaseProvisioning({ generationId, erpGuid, cleanupProof })\` releases
  only a provisioning generation after rollback has removed or quarantined
  every target.

### Lifecycle

\`\`\`text
provisioning --activate--> active
provisioning/active --cleanup_pending--> cleanup_pending
provisioning/active/cleanup_pending --manual_repair--> manual_repair
cleanup_pending/manual_repair --verified terminal cleanup--> retired + tombstones
provisioning --verified rollback cleanup--> retired + released claims
\`\`\`

Cleanup-pending and manual-repair claims continue to block reuse. Terminal
cleanup changes claims to tombstones: raw relative paths are cleared, but
full-path and component-prefix HMACs remain permanently blocking. A verified
provisioning rollback instead marks its claims released, allowing safe reuse.
Neither operation deletes claim or operation records.

### Cleanup evidence

Release and retirement require an evidence object containing:

- \`proofId\` and \`evidenceRef\`: bounded opaque identifiers, not filesystem
  paths;
- \`verifiedAt\`: parseable timestamp;
- \`outcome\`: \`removed\` or \`quarantined\` for provisioning rollback, or
  \`terminally_resolved\` for retirement;
- \`verifiedClaimIds\`: every claim ID in the generation exactly once.

The API validates evidence shape and complete claim coverage. It does not
inspect the filesystem itself; the calling cleanup/rollback coordinator is
responsible for producing truthful evidence after verifying the targets.

Repeated acquire, same-state transition, retirement and release operations are
idempotent only when their identity, manifest and evidence match. Stale or
mismatched transitions fail closed with structured error codes.

## Boundary

This API only manages Catalog reservation state. It does not create, move,
replace or delete tenant files. Integration into create/clone/restore belongs
to #782; cleanup and restore-overwrite fencing belongs to #783.
