# Catalog path-generation provisioning

## Purpose

Catalog provisioning reserves the complete tenant path namespace before it creates, copies, extracts, or registers a new system. The reservation is durable in `catalog.db` and is bound to immutable ERP and module identities. Mutable system names and slugs are not ownership identities.

This contract applies to ordinary system creation, full cloning, structure-only cloning (through ordinary creation), restore-as-new, and lazy ERP/module database provisioning. Restore-overwrite is handled separately by #783.

## Operational identity binding

The Catalog schema adds `path_generation_id` to `systems` and `erp_modules`.

- A system row is bound to one immutable generation ID and ERP GUID.
- Every module row is bound to the same generation and its immutable module GUID/type.
- Database triggers reject inserts or legacy binding updates unless the generation and matching path claims exist.
- Once bound, generation IDs, ERP/module identities, and path-defining metadata are immutable.
- Legacy rows retain an empty generation ID until a reviewed import and operator disposition are completed. Startup may backfill missing ERP/module identity metadata, but it does not allocate paths or create tenant files.

## Reserved target manifest

A new generation reserves the complete set of known targets in one Catalog transaction before filesystem mutation:

- `systems/<slug>` — system directory.
- `systems/<slug>/attachments` — attachments directory and descendants.
- `systems/<slug>.db` — Books database and `-wal`, `-shm`, `-journal` sidecars.
- `erps/<erp-guid>` — ERP directory.
- `erps/<erp-guid>/erp.db` — ERP database and SQLite sidecars.
- `apps/<module>/<slug>.db` — each satellite module database and SQLite sidecars.
- `apps/leases/<slug>.db` — reserved compatibility alias for the canonical `apps/leasing` module path.

The canonical module filename is derived from the selected slug and module type, never from archive paths, display labels, or a `default.db` fallback. Books and satellite module claims include their immutable module GUID/type. The legacy `leases` alias is a separate claim; it is not the canonical module database path.

Directory claims and their descendant file claims may coexist within one generation. Claims from different generations may not overlap by exact, ancestor, or descendant path.

## Lifecycle

1. `acquire` atomically creates a `provisioning` generation and all path claims.
2. The caller creates or copies only the paths named in that reservation.
3. Catalog system and module identity rows are inserted together and database triggers verify their claims.
4. Books, ERP and requested satellite databases are initialized under their claims.
5. The generation transitions to `active` only after the operation has completed and its final system record can be read.
6. A failed initial provisioning operation removes only paths recorded as created by that operation. A reserved path that appears after preflight but is not in the operation's ownership record is preserved; it prevents release. The generation is released only after every claim path is verified absent and its Catalog identity rows are gone.
7. If cleanup cannot be proven complete, including when an externally-created target remains, the generation transitions to `manual_repair`; claims remain blocking.
8. A later lazy module-provisioning failure on an active system also moves the generation to `manual_repair` rather than freeing or reusing paths.

Tombstones and manual-repair claims remain blocking. A released claim is reserved for a proven-safe rollback, not ordinary tenant deletion. HTTP create, clone, and restore-as-new routes accept `Idempotency-Key`; its request fingerprint is canonicalised and HMAC-bound to the reservation record. Raw keys and request payloads are not stored. Replays return the completed result only when the request fingerprint matches.

## Legacy disposition gate

New path allocation is intentionally blocked while any operational `systems` or `erp_modules` row remains unbound. This is a fail-closed gate: the read-only legacy inventory and its operator disposition must be completed, and approved legacy claims must be imported before new allocations are enabled.

Existing legacy systems may continue opening existing Books/ERP files where those files and their attachments directory already exist. They may not create missing Books, ERP, attachments, or satellite database targets without a generation. Lazy module provisioning requires a bound generation.

The inventory planner remains read-only. This implementation does not move, rename, rewrite, delete, or automatically claim any production tenant file.

## Shared path-hardening boundary

Catalog provisioning uses the shared path-hardening resolver and path fingerprint implementation. It does not introduce a second canonicalizer. All path resolution uses `resolveCatalogStoragePath()` from `src/security/catalog-paths.js`, which inspects existing path components with `lstat` and rejects symlinks/junctions. This is a lexical and existing-object containment check, not a same-UID TOCTOU guarantee. The provisioning integration must be merged after the completed #672 containment implementation so the shared helper is supplied by the default branch.

## Related issues

- #671 — read-only legacy path inventory and reservation migration preflight.
- #672 — tenant storage-root containment.
- #781 — durable Catalog path-generation registry.
- #784 — generation and claim schema.
- #785 — atomic reservation lifecycle API.
- #782 — provisioning and restore-as-new integration.
- #783 — cleanup and restore-overwrite fencing.