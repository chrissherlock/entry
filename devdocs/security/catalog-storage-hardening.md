# Catalog Storage Security Hardening

> **Document type:** Living security design and implementation record  
> **Status:** Implemented for the supported cross-UID threat model; same-UID and privileged-actor races remain explicitly out of scope  
> **Last updated:** 2026-12-24  
> **Primary tracking:** [#672 — Enforce tenant storage-root containment for Catalog filesystem paths](https://github.com/chrissherlock/entry/issues/672)  
> **Related:** [#672](https://github.com/chrissherlock/entry/issues/672), [#673](https://github.com/chrissherlock/entry/issues/673), [#780](https://github.com/chrissherlock/entry/issues/780), [#782](https://github.com/chrissherlock/entry/issues/782), [#783](https://github.com/chrissherlock/entry/issues/783), [#805](https://github.com/chrissherlock/entry/issues/805), [PR #675](https://github.com/chrissherlock/entry/pull/675), [PR #792](https://github.com/chrissherlock/entry/pull/792), and Catalog lifecycle work [#656](https://github.com/chrissherlock/entry/issues/656), [#657](https://github.com/chrissherlock/entry/issues/657), [#659](https://github.com/chrissherlock/entry/issues/659), [#661](https://github.com/chrissherlock/entry/issues/661).

This is the durable design and evidence record for hardening Entry's Catalog-managed storage against path substitution and cross-UID interference. Implementation and verification are now recorded below and in the linked issues. This document deliberately does not claim atomic filesystem-object identity or general TOCTOU elimination.

---

## Current disposition — 24 December 2026

[#780](https://github.com/chrissherlock/entry/issues/780) is complete and closed. Its Linux/macOS object-trust inspectors, bounded recursive descendant audit, restrictive runtime creation policy, complete destructive-target manifests, fail-closed preflight and post-close revalidation are merged through [PR #675](https://github.com/chrissherlock/entry/pull/675), [PR #800](https://github.com/chrissherlock/entry/pull/800) and [PR #801](https://github.com/chrissherlock/entry/pull/801).

[#673](https://github.com/chrissherlock/entry/issues/673) is closed as **not planned** under the current supported deployment threat model. The permission and descendant-trust controls prevent a different, untrusted UID from replacing protected path components or inserting symlinks within the verified boundary. A native directory-handle adapter was not introduced because it would add a native build/distribution surface without protecting against the trusted Entry process UID, root or privileged administrators, all of whom are explicitly outside the supported threat model. The existing resolver and operation preflight remain path-based; they narrow race windows but do not provide atomic object-identity binding or general TOCTOU elimination.

[#672](https://github.com/chrissherlock/entry/issues/672) is closed completed after its containment, Catalog call-site and cross-UID trust acceptance work was merged. [#673](https://github.com/chrissherlock/entry/issues/673) is closed as not planned under the supported threat model. #780 completes cross-UID descendant trust and destructive-operation preflight. #782 completes generation-bound create/clone/restore-as-new provisioning. #783 remains open for cleanup and restore-overwrite generation fencing; #805 tracks exhaustive provisioning mutation-boundary fault injection. None of these issues claims atomic filesystem-object identity or general TOCTOU elimination.

## Current generation-bound provisioning disposition — 24 December 2026

[#782](https://github.com/chrissherlock/entry/issues/782) is completed and closed; [PR #792](https://github.com/chrissherlock/entry/pull/792) merged as `0d9e5699c507e111265fcf21e5a59e0ec4cac73a`. The implementation adds a durable generation reservation before ordinary create, full/structure-only clone and restore-as-new mutate tenant paths. The complete manifest covers system and attachments directories, Books and ERP databases, satellite module databases, the `leases` compatibility alias and SQLite sidecars. `systems` and `erp_modules` bind to immutable generation and ERP/module identities; ordinary registration requires a validated reservation capability; lazy provisioning verifies the active generation and exact target claim.

Failed initial provisioning removes only targets recorded as created by that operation. It releases only its own claims after verifying target paths and Catalog identity rows are absent; ambiguous cleanup preserves claims and moves the generation to `manual_repair`. Canonical request fingerprints are HMAC-bound to idempotency records. The implementation reuses the shared `resolveCatalogStoragePath()` containment helper; it does not add a competing path canonicalizer.

Exact tested head `27fc946605ea51f0c3b5e84250d6c86d26336737` passed [CI run #51503226004](https://github.com/chrissherlock/entry/actions/runs/51503226004) (all eight jobs) and [Node.js profiling #51503226099](https://github.com/chrissherlock/entry/actions/runs/51503226099). Focused local provisioning/reservation/inventory tests passed 27/27. The Receivables lifecycle suite passed in hosted CI but was not run locally because the local environment lacked `express`.

**Boundary and remaining work:** restore-overwrite and deletion cleanup are not generation-fenced by #782; #783 owns that work. Exhaustive process-kill injection at every individual filesystem mutation boundary is separately tracked by #805. #782 covers critical registration, post-satellite, lazy-module, restore-preflight, idempotency, concurrency and restart cases. Eleven legacy module-path mismatches remain for explicit operator disposition; no import, path rewrite, move, rename or deletion was performed. The implementation does not claim general TOCTOU elimination or same-UID/privileged-actor protection.

## Catalog restore identity and recovery boundary — 26 December 2026

The restore-specific contract is maintained in [Catalog Restore Failure and Recovery Protocol](../architecture/catalog-restore-failure-recovery-protocol.md). That protocol is authoritative for explicit backup/clone/restore identity semantics, archive provenance, immutable target plans, recovery snapshots, generation/claim fencing, persisted journal phases, startup quarantine and operator status disclosure. This storage-hardening record remains authoritative for the cross-UID path-trust model; it does not replace or broaden the restore protocol.

The restore implementation does not infer authority from a backup archive. The v3 `backup_snapshot` marker describes provenance only; `clone_as_new` is a separate Catalog clone operation; restore requests explicitly select `restore_as_new` or `overwrite_same_tenant`. The restore journal and read-only status projection expose allowlisted lifecycle information without returning archive/recovery digests, absolute paths, plans or payload contents. Interrupted operations that cannot be proven safe remain fenced for manual repair. See the protocol and [Catalog administration guide](../../docs/manual/07-catalog-and-system-administration.html#restore-from-backup) for the detailed contract and operator guidance.

Verification is recorded in [#645](https://github.com/chrissherlock/entry/issues/645), including exact-head CI evidence. The documented assurance limit remains: durable phase-boundary process termination is tested, but exhaustive SIGKILL injection inside every individual filesystem writer is not claimed; that separate work remains tracked by [#805](https://github.com/chrissherlock/entry/issues/805).

## 1. Purpose

Entry stores tenant accounting data and related files beneath a configured data root. Catalog operations create, clone, restore, reset, and delete parts of this storage. A path that is lexically inside the data root is not necessarily safe: a descendant may be a symlink, a writable directory, an object owned by an untrusted account, or an object with ACL permissions that allow another UID to interfere.

The hardening work must establish more than string/path containment. It must establish that the filesystem objects Entry is about to trust or mutate are protected by an appropriate cross-UID trust boundary, and that this boundary is checked before destructive work begins.

Goals:

1. Prevent a different, untrusted UID from substituting or modifying Catalog storage paths.
2. Reject unsafe existing descendants rather than silently changing their ownership, modes, or ACLs.
3. Apply restrictive permissions to newly created runtime storage.
4. Ensure destructive operations preflight their complete target set before the first mutation.
5. Preserve clear, testable platform-specific policy for Linux and macOS.
6. Document the limits of the guarantee, especially same-UID and privileged actors.

This complements canonical path containment; it does not replace it.

## 2. Scope and non-goals

### In scope

- Configured Catalog data root and its existing ancestor chain.
- Runtime-created Catalog directories and files.
- Existing Books databases, SQLite sidecars, module databases, ERP storage, attachments, and other Catalog-managed descendants.
- Destructive or replacing operations: system deletion, tutorial reset, restore-overwrite, and recursive removal/recreation of attachment or ERP storage.
- Linux ownership, POSIX mode, access/default ACL policy.
- macOS ownership, POSIX mode, ACL ACE policy.
- Fail-closed behaviour when filesystem, identity, group, or ACL information is unavailable or incomplete.
- Tests and operator documentation for both supported platform policies.

### Out of scope

- A malicious process running as the same effective UID as Entry.
- Root, administrators with equivalent privilege, kernel compromise, or other privileged actors.
- A claim of complete race-free filesystem access while ordinary path-based filesystem APIs are used. A check followed by later path-based use can retain a time-of-check/time-of-use race against actors outside the stated threat model.
- Automatic repair, recursive chmod/chown, or ACL rewriting of existing operator data.
- Replacing the existing durable cleanup-job lifecycle with a second cleanup queue.

## 3. Threat model and invariants

### 3.1 Protected adversary

The primary adversary is a different, untrusted local UID that can interact with filesystem locations through permissions or ACLs available to that UID. Examples include another local service account or a user able to write to a shared ancestor or descendant.

Policy must account for:

- ownership by the service account, root, and other local accounts;
- primary and supplementary group membership;
- group- and other-writable POSIX modes;
- named-user and named-group ACL grants;
- inherited ACL entries on macOS;
- Linux access ACLs on files and directories and default ACLs on directories;
- symlinks, non-directory ancestors, special files, and incomplete inspection.

### 3.2 Required invariants

1. **Containment:** every target is resolved under the canonical configured data root using existing path-containment rules.
2. **Trusted ancestry:** every existing ancestor from the trusted root through the target's parent is inspected and accepted before traversal or mutation.
3. **No unsafe descent:** the auditor never enumerates children of an untrusted or uninspectable directory.
4. **Object-aware checks:** directories and regular files are checked according to their distinct permission semantics.
5. **Complete preflight:** destructive operations build and validate the complete relevant target manifest before the first destructive mutation.
6. **No silent repair:** an unsafe existing object causes a clear failure with path-specific remediation. Entry does not silently chmod, chown, or rewrite ACLs.
7. **Fail closed:** missing tools, malformed output, unknown principals, incomplete NSS/group data, unreadable objects, unsupported types, and ambiguous inspection results are not treated as safe.
8. **Restrictive creation:** Entry establishes a restrictive process umask before persistent writes and verifies effective permissions where required.
9. **Consistent lifecycle:** cleanup and restore use the same trust and ownership model as provisioning; this work does not create a parallel cleanup-job system.
10. **Honest boundary:** documentation does not claim same-UID protection or general TOCTOU elimination.

## 4. Existing implementation and evidence

This section records evidence observed during the 23–24 December 2026 review. Update it when implementation changes.

### 4.1 Path containment

The existing Catalog path-security helper provides canonical/lexical containment and checks existing components for symlinks and unexpected types. Its implementation explicitly does not claim to eliminate check/use races.

Containment is necessary but does not establish that an existing directory or regular file is protected from another UID through ownership, POSIX mode, or ACL policy.

### 4.2 Restrictive process umask

At the reviewed PR #675 head, be8ab801040148e1b8b3700a97cb010aa139c9fc:

- The direct Node entrypoint sets process umask 077 before normal application startup.
- The start-entry launcher sets shell umask 077 before creating managed data directories.
- systemd service templates and launchd configuration route startup through the launcher.
- Catalog code has recursive directory-creation sites that rely on the process umask rather than specifying a mode at every call site.

The restrictive umask is an important baseline safeguard.

**Runtime verification (24 December 2026):** Isolated child-process regressions explicitly set umask `000` before dynamically importing Catalog modules, then inspect actual filesystem modes. Coverage includes mandatory-trust and non-mandatory direct factory/opener paths, tenant and module provisioning, and a real legacy `ledger.db` migration. The migration test checks the resulting tree, including the published pre-split backup. The user confirms the focused `node --test test/scripts/catalog-runtime-umask.test.js` and full `npm test` suite passed locally on exact #801 feature-branch HEAD `ffe7e9fd350e1f14d7bf8b524a8ff83fbfdc64de`. The migration fixture disables first-run setup-token creation to isolate migration-created objects. This is user-run macOS evidence, not GitHub Actions CI; exact totals, duration and environment versions were not supplied. Native Linux host-policy and integrated Linux CI evidence remain outstanding.

### 4.3 Platform DATA_DIR verifiers

The current platform verifiers are:

- scripts/verify-linux-data-path-trust.mjs
- scripts/verify-macos-data-path-trust.mjs

The Linux verifier considers ownership, group membership, POSIX modes, sticky ancestor policy, and ACL information obtained through `getfacl`. It fails closed when required identity/group or ACL inspection is incomplete.

The macOS verifier now exposes the reusable `inspectMacOSDataPathObject()` policy for both directories and regular files. The `verifyMacOSDataPathTrust()` DATA_DIR wrapper uses that same directory policy for each existing ancestor and the configured root. The object-level policy is:

- **Owner UID:** only root (UID 0) or the current Entry process UID is trusted. Symlinks and objects of the wrong type are rejected.
- **POSIX mode bits:** other-writable objects are rejected. Group-writable objects are accepted only when the owning GID resolves to the explicitly trusted `admin` or `wheel` group; unresolved or other group names are rejected. The only other-write exception is a root-owned sticky directory at the explicitly approved `/private/tmp` or `/private/var/tmp` ancestor path. The exception cannot be applied to a leaf target or regular file.
- **ACL principals:** the `owner` principal, the current user, and root are trusted for user ACEs. Only `admin` and `wheel` are trusted for group ACEs. Other named users/groups and `everyone` are treated as untrusted for mutation grants; unresolved named users do not become trusted.
- **Directory ACEs:** untrusted `allow` ACEs granting directory mutation (including `write`, `append`, `delete`, `delete_child`, `add_file`, `add_subdirectory`, and security/metadata changes) are rejected.
- **Regular-file ACEs:** untrusted `allow` ACEs granting content modification, append, deletion, or security/metadata changes are rejected. Directory-child permissions are not incorrectly treated as regular-file content-write grants.
- **Inherited ACEs:** the parser accepts the macOS `inherited` marker and evaluates inherited grants using the same object-specific dangerous-permission policy as explicit ACEs. An inherited untrusted write grant is therefore rejected on the child object.
- **Fail-closed inspection:** command failures, unrecognised `ls -lde` output, an ACL marker without parseable entries, malformed ACEs, empty/unknown permission sets, and unresolved group policy do not produce a verified result. Deny-only ACEs are not treated as grants; the implementation conservatively rejects any untrusted dangerous allow ACE rather than attempting to calculate a permissive effective ACL from ACE ordering.

The DATA_DIR wrapper validates the configured root and its existing ancestor chain. The shared recursive auditor uses the object-level inspector for descendants; the completeness of each caller's target manifest and preflight remains a separate Catalog integration requirement. The verifier does not change existing ownership, modes, ACLs, or directory contents.

### 4.4 Catalog operation paths reviewed

The source review identified relevant operation paths in the Catalog model:

- startup and storage provisioning directory creation;
- clone target attachment and nested directory creation;
- cleanupSystemFilesAndModules and its callers, including system deletion and tutorial reset;
- restore planning and restore-overwrite writes/removals, including Books DB, SQLite sidecars, attachments, ERP and module DB paths.

The current implementation includes a shared recursive descendant trust audit and operation-target preflight. `scripts/catalog-storage-trust.mjs` composes the platform-specific inspectors with bounded traversal and immutable manifests; Catalog destructive operations use complete target plans and revalidate after closing relevant contexts before the first mutation. This is permission-boundary assurance for the supported different-UID attacker class, not a kernel-level race-free filesystem API.

Cleanup must remain coordinated with the durable cleanup lifecycle tracked in #656 and related issues.

### 4.5 Current implementation status

| Area | Evidence/status |
|---|---|
| Canonical path containment and existing symlink checks | Implemented; existing tests cover important path and restore cases |
| Linux DATA_DIR ancestor and descendant object trust policy | Implemented; Linux policy, ACL parsing, recursive traversal and destructive-operation integration covered by CI runs recorded in #780 |
| macOS DATA_DIR ancestor and descendant object trust policy | Implemented; native macOS ACL ACE tests and full native macOS suite verified as recorded in #780 |
| Restrictive launcher, Node process and Catalog factory/opener umask | Implemented; hostile-umask runtime tests cover mandatory/non-mandatory factory/opener, tenant/module provisioning and legacy migration including pre-split backup. Focused and full native macOS suite passed; integrated Linux CI passed on the merged #801 stack |
| Recursive audit of existing Catalog descendants | Implemented in `scripts/catalog-storage-trust.mjs`; bounded traversal inspects directories before descent and regular files individually, rejects symlinks/special objects, and fails closed on incomplete inspection; merged-stack Linux CI and native macOS verification are recorded in #780 |
| Reusable macOS directory and regular-file owner/mode/ACL inspection | Implemented; mocked policy CI and native macOS ACL execution verified (AC-02.4); native Linux policy verification remains separate |
| Complete immutable target manifest before destructive mutation | Implemented for Catalog operation plans; exact target/optional sets, frozen entries, scope and post-close revalidation are enforced; broader path-race guarantees remain outside this claim |
| Delete/reset/restore-overwrite integration with recursive trust preflight | Implemented in #801; merged-stack Linux CI and native macOS focused/full-suite evidence are recorded in #780 |
| Native macOS live ACL ACE/inherited-ACE parser tests | Passed on macOS 27.2.1 on exact tested commit `e49062be22e2d89ee1073140afd775c761b821f7` (AC-02.4) |
| Native macOS end-to-end hostile-umask and descendant tests | Verified in the user-confirmed native full-suite run recorded in #780 |
| Operator remediation documentation for unsafe descendants | Documented in §5.8: exact path/reason, stop the blocked operation, inspect the owning component and apply only an explicitly reviewed operator change; no recursive chmod/chown or ACL rewrite |

Verification is recorded in the consolidated #780 closure summary and progress dashboard. The current supported cross-UID trust/preflight scope is complete; the residual same-UID and privileged-actor race limitation remains explicit and is not represented as fixed.

## 5. Proposed architecture

Separate platform-specific object policy from shared Catalog traversal and operation orchestration.

### 5.1 Platform trust context

Each platform verifier should build a per-invocation trust context once. It should contain the service identity, trusted UID/GID information, relevant group membership data, filesystem/command adapters, and platform-specific inspection dependencies.

Do not repeat expensive NSS or group enumeration for every descendant.

### 5.2 Object-level inspectors

Extract reusable inspectors that accept an lstat result and an explicit object kind. Preserve existing public DATA_DIR verifier entrypoints and their result shapes for current callers.

The inspectors should return structured decisions (or structured failures), including at least path, object kind, owner, mode, and ACL decision. Reject symlinks and unsupported object types before treating an object as trusted.

**Linux**

- Preserve the existing DATA_DIR ancestor policy and approved sticky-ancestor handling.
- Inspect directory POSIX mode and ownership, and validate access and default ACL policy.
- Inspect regular-file POSIX mode and ownership, and validate access ACL policy. Default ACLs are directory inheritance policy and should not be treated as regular-file ACL entries.
- Preserve fail-closed handling for incomplete NSS/group membership and malformed or unavailable getfacl output.
- Prefer conservative policy over silently interpreting ambiguous ACL masks or named entries as safe. Any relaxation requires a documented decision and tests.

**macOS**

- Split directory mutation permissions from regular-file content/metadata permissions.
- Directory policy must account for permissions such as adding files/subdirectories and deleting children.
- Regular-file policy must account for content write/append and relevant metadata/security mutation permissions.
- Preserve inherited ACE handling and fail closed on malformed or unknown ACL output.
- Keep the approved sticky-ancestor exception restricted to the existing directory-ancestor use case. It must not apply to a regular file or the DATA_DIR target.
- Preserve current group trust policy unless a separately reviewed change explicitly revises it. Define and test regular-file group policy rather than silently broadening trusted groups.

### 5.3 Shared recursive descendant auditor

The shared auditor should consume platform object-inspection callbacks. It should not contain Linux NSS or macOS ACL parsing logic.

Expected behaviour:

1. Validate the canonical trusted root and its existing ancestor chain.
2. Use lstat for each object; reject symlinks, special files, unexpected types, and incomplete inspection.
3. Inspect a directory before enumerating its children.
4. Never descend through an untrusted or uninspectable directory.
5. Inspect regular files individually; do not infer file safety solely from a trusted parent.
6. Bound traversal and handle errors deterministically. An unreadable directory or incomplete walk is a failed preflight, not a partial success.
7. Return a complete, frozen inventory/manifest containing paths and metadata needed by validation and execution.
8. Require the caller to validate the complete manifest before any destructive mutation.

The manifest should be operation-specific. Delete/recursive removal must cover the full subtree it will remove. Restore-overwrite must cover every existing target it may replace, truncate, rename, or remove, including relevant SQLite sidecars and attachment descendants.

### 5.4 Important distinction: file permissions versus directory permissions

Permission checks must reflect the operation:

- Creating, replacing, renaming, or unlinking a directory entry is governed primarily by the containing directory's permissions and ACLs.
- Writing or truncating an existing regular file is governed by the file's own permissions and ACLs as well as the safety of its parent path.
- Recursive deletion requires trusted parent directories throughout traversal. File mode alone does not prevent an actor with sufficient parent-directory rights from unlinking or replacing that file.
- A regular file's ownership/mode/ACL still matters when Entry opens it for content or metadata mutation, and when determining whether an untrusted actor can alter its contents.

Therefore inspect both directory chains and file objects relevant to the operation. A file-only check is not a substitute for parent-directory trust; a parent-only check is not a substitute for file-object checks.

### 5.5 Destructive-operation protocol

For each destructive or replacing operation:

1. Resolve the target set from trusted Catalog state and validated immutable identifiers/manifests.
2. Apply canonical path containment to every target.
3. Build the complete existing-object inventory without following symlinks.
4. Apply platform object trust checks to every relevant ancestor, directory, and regular file.
5. Confirm that the inventory is complete and matches the operation's expected target set.
6. Only then begin the first destructive mutation.
7. If any check fails, abort without partial deletion or overwrite and retain the state/reservation required by the existing lifecycle protocol.
8. Keep cleanup retries and durable job state within the existing cleanup architecture; do not create a second queue as part of this hardening.

This protocol narrows cross-UID substitution opportunities but does not eliminate every path-based TOCTOU race. If a later threat-model revision requires protection against same-UID or stronger concurrent actors, revisit descriptor-relative/no-follow operations and stable object identity.

## 6. Runtime creation policy

- Set restrictive umask before persistent storage creation in every supported startup path.
- Keep launcher and direct Node entrypoint safeguards aligned.
- Audit all Catalog directory/file creation paths, including nested attachment, ERP and module paths.
- Where practical, pass explicit restrictive creation modes rather than relying solely on ambient umask.
- Verify effective modes after creation when required by the platform contract.
- Never chmod/chown or rewrite ACLs on pre-existing operator-owned data as an implicit side effect.
- Add an adversarial regression test that launches the real relevant entrypoint path with permissive inherited umask (for example 000), creates representative nested Catalog paths, and inspects resulting directory and file modes.

## 7. Testing and verification strategy

### Layer A — platform object policy

Linux and macOS tests for trusted/untrusted owners; group and other write modes; regular files and directories; named-user/group ACL grants; inherited macOS ACEs; malformed, missing, or incomplete ACL inspection; sticky temporary ancestors; symlink and special-object rejection; incomplete account/group identity data.

### Layer B — shared recursive auditor

Tests for nested safe trees; unsafe directories at multiple depths; unsafe regular files; symlinks and special files; unreadable/uninspectable directories; late-discovered unsafe descendants; traversal interruption and incomplete inventory; bounded traversal; deterministic failure reporting; frozen complete manifest output.

### Layer C — Catalog integration

For delete, reset and restore-overwrite:

- Put an unsafe descendant late in the target traversal.
- Verify preflight rejects the operation before any earlier target is mutated.
- Verify Books DB, WAL/SHM/journal files, attachments, ERP/module files and outside-root sentinels remain unchanged.
- Verify Catalog state is not incorrectly advanced to completed cleanup/restore.
- Verify reservations and durable cleanup state remain consistent with the existing lifecycle contract.

### Layer D — platform execution

- Run relevant unit and integration suites in Linux CI.
- Run platform-specific ACL and filesystem tests natively on supported macOS.
- Record exact commands, OS version, architecture, Node version, and pass/fail counts for native results.
- Do not infer native macOS coverage from Linux CI or from a different macOS test suite.

## 8. Operator experience

A failed trust check should identify the exact path/component, reason (owner, mode, ACL principal/permission, symlink, object type, unreadable state, or incomplete inspection), blocked operation, and safe remediation path.

Messages must not recommend blindly applying recursive chmod/chown. Existing data may intentionally have operator-specific ownership or access policy. The operator must review and explicitly remediate it.

## 9. Architectural decisions and open questions

| ID | Decision/question | Current position |
|---|---|---|
| D-01 | Separate platform object inspection from shared traversal? | Yes. Preserve public DATA_DIR wrappers and extract reusable object inspectors. |
| D-02 | Inspect regular files as well as directories? | Yes. Parent-directory and file-object checks protect different operations. |
| D-03 | What does partial traversal mean? | Failure. Partial inventory must never authorize mutation. |
| D-04 | Automatically repair unsafe existing descendants? | No. Fail closed with path-specific operator remediation. |
| D-05 | Does this eliminate TOCTOU races? | No. Path-based check/use races remain outside the stated cross-UID guarantee. |
| D-06 | Create a new cleanup queue? | No. Integrate with the existing durable cleanup lifecycle. |
| D-07 | Relax conservative ACL interpretation? | Only after explicit review, platform semantics analysis, and adversarial tests. |
| D-08 | Require descriptor-relative operations? | Not in current cross-UID scope. Revisit if the threat model expands. |

Add newly discovered questions here, then resolve them with a dated decision and supporting source evidence or tests.

## 10. Acceptance status

The detailed implementation acceptance criteria remain in [issue #780](https://github.com/chrissherlock/entry/issues/780).

- [x] Canonical path containment and existing symlink/path-type checks exist.
- [x] Restrictive umask safeguards exist in launcher and direct Node entrypoint.
- [ ] Runtime-created Catalog paths have explicit/effectively verified safe modes across relevant creation paths.
- [ ] Reusable Linux and macOS object-level trust inspectors cover directories and regular files.
- [ ] Shared recursive auditor validates relevant descendants and produces a complete manifest.
- [ ] Delete/reset/restore-overwrite preflight the complete manifest before first mutation.
- [ ] Adversarial Linux and native macOS tests cover unsafe descendants, files, ACLs, ownership and inherited permissions.
- [ ] Operator documentation explains failures and safe remediation without silently modifying existing data.
- [ ] Final threat-model and residual-risk review is complete.

A checked item means the capability is evidenced by implementation and appropriate tests, not merely proposed here. The two checked items describe existing source-level controls; they do not imply the overall hardening effort is complete.

## 11. Change log

### 2026-12-24 — Initial living design

- Consolidated path-containment, DATA_DIR trust, restrictive-umask, recursive-descendant, object-level ACL and destructive-operation findings from the #672/#673/#675/#780 review.
- Recorded the separation between platform-specific object inspection and shared recursive traversal.
- Added the distinction between parent-directory permissions (entry creation/removal) and regular-file permissions (content/metadata mutation).
- Recorded the complete-manifest-before-first-mutation requirement and same-UID/privileged-actor/TOCTOU limitations.
- No additional implementation or test completion is claimed by this document.


## 13. Linux object-level inspector implementation checkpoint — 24 December 2026

A first implementation slice for #780 has been added on branch `fix/780-linux-object-trust-inspector`:

- Extracted `inspectLinuxDataPathObject()` from the DATA_DIR verifier's inline component loop.
- The existing `verifyLinuxDataPathTrust()` wrapper now delegates each ancestor/target directory to that inspector, preserving its public arguments and result shape.
- The inspector accepts an already-`lstat`ed object and explicit `directory` or `file` type, plus the per-invocation service identity/group-trust context. This is intended to let the future recursive auditor reuse the policy without repeating NSS enumeration for every descendant.
- Regular-file inspection applies ownership, POSIX group/other-write and access-ACL checks. Default ACL entries are rejected on regular files; directory default-ACL handling remains in the directory path.
- Sticky shared temporary-directory exceptions remain limited to approved directory ancestors and cannot be used for regular files.

Focused Linux tests were added for a private regular file, unsafe mode bits, untrusted ownership, an untrusted named-user ACL grant, and invalid default ACL entries on files. Existing DATA_DIR tests remain in place.

**Evidence status:** source and tests have been changed, but no local test execution is claimed in this environment. The implementation is therefore `implemented, unverified` pending focused Linux tests and CI. This slice does not implement the macOS inspector, recursive traversal, complete manifests, or destructive-operation preflight. No #780 acceptance criterion is marked complete by this checkpoint.


## 14. macOS object-level inspector implementation checkpoint — 24 December 2026

The #780 implementation branch now also extracts `inspectMacOSDataPathObject()`:

- The existing `verifyMacOSDataPathTrust()` DATA_DIR wrapper delegates directory-component mode, ownership and ACL checks to the object inspector while retaining its public result shape.
- ACL policy is now explicit by object type. Directory checks include child-entry mutation permissions; regular-file checks include content, append, deletion and metadata/security modification permissions.
- The approved sticky temporary-ancestor exception remains limited to directory ancestors and cannot be passed for a regular file.
- The existing root/current-user ownership policy and admin/wheel group policy are retained for both object types.
- Added tests for private files, unsafe file mode bits, untrusted file ownership, inherited file write/append ACEs, and the distinction between file and directory ACL permissions.

**Evidence status:** these macOS tests are authored but have not been executed natively on macOS in this environment. They are not evidence of native platform verification. CI results must be recorded separately, and native macOS execution remains required. The shared recursive auditor, complete manifest and destructive-operation preflight remain outstanding. No #780 acceptance criterion is marked complete.


## 15. Shared recursive descendant auditor implementation checkpoint — 24 December 2026

Added `scripts/audit-catalog-descendant-trust.mjs` as a platform-neutral traversal layer:

- Requires a canonical absolute root and an injected platform object inspector.
- Uses `lstat` and rejects symbolic links and unsupported filesystem object types.
- Inspects each directory before enumerating its children; a rejected directory is never descended into.
- Fails closed on enumeration errors, invalid entry names, incomplete inspector results, and configured depth/object-count limits.
- Traverses entries in deterministic lexical order.
- Returns a frozen manifest containing each path, object type, owner, group, mode and available filesystem identity/timestamp metadata.

Focused tests cover nested traversal/order, unsafe-directory stop-before-descent, symlink rejection/outside sentinel preservation, unsupported objects, enumeration errors, bounds and non-canonical roots.

**Important boundary:** this is a traversal primitive, not yet the complete #780 control. The platform-specific inspectors are not yet wired into a production caller; the caller must also verify the external ancestor chain, and destructive operations still need to validate the complete immutable target manifest before the first mutation. Path-based traversal does not claim same-UID or privileged-actor race protection. Tests have been authored but not yet executed. No acceptance criterion is marked complete.


## 16. Linux trust-context extraction — 24 December 2026

The Linux implementation now exports `createLinuxDataPathTrustContext()`. It resolves the configured service UID/GID, enumerates local accounts and supplementary group memberships, and establishes the NSS completeness check once per audit invocation. The returned frozen context exposes an `inspectObject()` callback that reuses the existing object-level policy for each directory or regular file.

The DATA_DIR wrapper now uses this same context, preserving its public contract. A focused test verifies that a single context can inspect a regular-file descendant. This provides the adapter required for the shared recursive auditor without repeating NSS/group discovery per object.

The recursive auditor is still not connected to the platform context by a production-facing orchestration function, and macOS context wiring plus destructive-operation preflight remain outstanding. No test execution is claimed by this document update.


## 17. CI test-fixture correction — 24 December 2026

The first full CI run for the object-inspector/recursive-auditor snapshot exposed a defect in the new non-canonical-root test fixture: the test constructed its supposed alias with `path.join()`, which normalised the path back to the canonical root before the assertion. The auditor correctly accepted the canonical value; the test therefore failed because it did not supply the case it claimed to test.

The fixture now supplies an explicit `/.` suffix so that `realpathSync()` returning that value differs from the canonical root. This is a test correction, not a change to the auditor's trust policy. The initial run is recorded as failed; a rerun against the corrected source is required before verification status can be advanced.


## 18. Sticky-ancestor exception validation tightened — 24 December 2026

Review of the newly reusable object-inspector API identified that its sticky-ancestor boolean could otherwise be supplied by a future caller without proving the path was one of the narrowly approved system temporary directories. Both Linux and macOS inspectors now independently validate the exception: it is accepted only for a root-owned directory with the sticky bit set and an exact path in that platform's approved ancestor set. It is rejected for regular files and arbitrary directories even if a caller passes the flag.

Regression tests cover attempted use of the exception on arbitrary Linux and macOS directories. This is a defence-in-depth API-contract correction; existing DATA_DIR wrappers already calculated the exception from the approved path set. Verification is pending CI and native macOS testing.


## 19. Preserve DATA_DIR verifier error compatibility — 24 December 2026

The first rerun after correcting the canonical-root fixture exposed two existing macOS verifier tests that assert the prior directory-path error wording. The extracted inspector had changed the message while preserving the fail-closed behaviour. Both platform inspectors now retain the original directory-path error contract for symlink/non-directory components, while using separate regular-file wording for invalid file objects. This avoids an unnecessary compatibility regression for existing callers/tests. The second CI run failed on the macOS message assertions; a further run is required after this correction.


## 20. Destructive-operation ordering refinement — 24 December 2026

A fresh source trace of `src/models/catalog/catalog.js` at the PR #675 base identified a required ordering constraint for #780:

- `cleanupSystemFilesAndModules(sys)` validates path containment for its targets, then closes the system context and removes Books DB/sidecars, the system directory, ERP directory, and satellite module DBs/sidecars.
- `deleteSystem()` currently closes/notifies and commits deletion of the Catalog `systems` and `erp_modules` rows **before** it calls `cleanupSystemFilesAndModules()`.
- Therefore, adding a trust preflight only inside the cleanup helper would be too late for system deletion: a failed filesystem trust check could leave persistent tenant files without their Catalog identity/record.
- `resetTutorialSystems()` invokes the cleanup helper before deleting the Catalog rows, but it still requires the complete trust preflight before the helper closes contexts or performs any filesystem mutation.
- Restore-overwrite builds a restore plan, then closes the context and begins backup/sidecar/database/attachment/ERP/module writes. Its full trust preflight must occur after the immutable plan is built and before the close or first write/remove/copy operation.

Implementation requirement: separate construction of the destructive target plan from execution. Build and trust-check the complete target manifest before closing contexts, notifying listeners, mutating Catalog rows, or changing filesystem contents. For `deleteSystem()`, the preflight must precede the Catalog transaction that deletes the system identity. The execution phase should consume the exact preflighted plan; it must not silently rebuild a different target set. Preserve the existing cleanup lifecycle and do not add a parallel queue.

This is a source-grounded integration requirement, not a newly implemented control. No acceptance criterion is marked complete.


## 21. CI verification checkpoint — 24 December 2026

The corrected object-inspector and recursive-auditor source/test snapshot at commit `deac9cb84f775d6076a46991e93b19872593fe90` passed GitHub Actions CI run [#51420068451](https://github.com/chrissherlock/entry/actions/runs/51420068451):

- Node.js test shards 1–4: passed.
- Playwright browser acceptance: passed.
- PDF receipt text extraction integration: passed.
- Tesseract receipt OCR integration: passed.
- Dependency security audit: passed.

The run exercised Linux CI and the macOS verifier's mocked/unit tests. It is **not** native macOS platform verification. No production Catalog integration, recursive trust-preflight integration, immutable destructive-target manifest, or no-partial-mutation proof is included in this slice. Those remain outstanding; the green CI result must not be interpreted as completion of #780.


## 22. Platform-aware target orchestration — 24 December 2026

A first orchestration layer has been added in `scripts/catalog-storage-trust.mjs` on the #780 follow-on branch.

The new `createCatalogStorageTrustAuditor()` factory:

- Verifies the canonical DATA_DIR and its external ancestor chain with the existing Linux or macOS verifier.
- Selects the matching platform object inspector (Linux reuses a per-invocation identity/group trust context; macOS uses the existing object-level ACL and POSIX policy).
- Accepts the complete set of absolute destructive targets for one operation.
- Rejects targets outside DATA_DIR, symlinked or special targets, and unsafe existing intermediate directories.
- Recursively audits existing directory targets and inspects existing regular-file targets, including explicit database/sidecar paths.
- Permits missing target leaves because cleanup manifests can legitimately contain absent database files or sidecars.
- Returns a frozen, deterministically ordered metadata manifest; it does not mutate the filesystem.

The caller must supply all targets for the operation in one call and must not begin any mutation unless the call returns successfully. This is a preflight primitive, not yet production integration. It does not close handles, execute cleanup, or protect against same-UID/root actors or path races by privileged actors.

**Review caveats / next steps:**

1. Add focused tests for target containment, nested parent checks, missing leaves, recursive target directories, unsafe late targets and frozen manifest behaviour.
2. Review the Linux context construction cost and ensure identity/NSS discovery is not repeated unnecessarily.
3. Connect the orchestrator to the existing cleanup plan without duplicating #656/#657/#661 lifecycle handling.
4. Ensure delete preflight runs before the Catalog transaction; reset and restore-overwrite preflight must run before context closure or any filesystem mutation.
5. Add fault-injection tests proving that an unsafe late target leaves all earlier targets and Catalog rows unchanged.
6. Run native macOS tests separately from Linux CI.

No destructive Catalog caller is wired to this orchestrator yet. No #780 acceptance criterion is marked complete by this addition, and no test execution is claimed here.


### Orchestration test design added — 24 December 2026

Added `test/scripts/catalog-storage-trust.test.js` with focused cases for:
- a target file plus its existing directory ancestors and a recursively audited target directory;
- absent sidecar leaves;
- frozen, deterministically ordered manifests;
- a late unsafe target aborting the complete preflight while earlier target contents remain unchanged;
- targets outside DATA_DIR and symlinked intermediate directories.

These tests have been added but have **not yet been executed**. They do not exercise the platform-specific factory against native Linux/macOS ACL tooling, nor do they prove production Catalog callers consume the manifest. Verification status remains pending.


## 23. Catalog destructive-operation integration checkpoint — 24 December 2026

The #780 orchestration branch now contains an initial integration in `src/models/catalog/catalog.js`:

- `buildSystemCleanupPlan()` creates a frozen plan containing the Books database and sidecars, the system directory, ERP directory, and all satellite database/sidecar targets.
- `preflightSystemCleanupPlan()` invokes the injected `options.storageTrustAuditor.auditTargets()` against the complete plan before cleanup.
- Under #661, `deleteSystem()` builds and preflights the immutable plan, then atomically retires Catalog registrations and identities while persisting a PENDING cleanup job and path-free manifest. It does not remove tenant files; context closure and deletion notifications occur only after commit.
- Under #661, `resetTutorialSystems()` preflights every selected tutorial under the same transaction before committing any target, then persists one PENDING cleanup job per target. A later unsafe tutorial aborts the complete batch; physical file removal is deferred to the #656 worker.
- Restore-overwrite constructs a target set covering Books DB/sidecars, the pre-restore backup destination, attachments, ERP DB/sidecars and satellite destinations, and invokes the same injected auditor before context closure or the first write.
- `requireStorageTrust: true` makes destructive cleanup fail closed when no auditor is injected.

Tests added to `test/integration/catalog/system-cleanup.test.js` assert that failed deletion preflight leaves the Catalog row, database file and listeners unchanged, and that a failure on the second tutorial preflight leaves both tutorial systems untouched.

**Critical deployment limitation:** the Catalog factory currently accepts the auditor through `options.storageTrustAuditor`; this branch has not yet wired construction of the platform auditor into the production bootstrap or enabled `requireStorageTrust` by default. Without that injection, legacy operation remains possible and descendant trust is not enforced. The integration tests use injected faulting auditors; they do not prove real Linux/macOS ACL policy execution. This is therefore not yet production security enforcement.

**Remaining integration work:**

1. Verify the production bootstrap's effective service identity/group handling on supported Linux and macOS service configurations.
2. Add real platform-policy tests and fault injection using an actual recursive auditor, not only injected throw stubs.
3. Review restore-overwrite execution against the exact preflighted manifest and verify every destructive path, including directory creation and replacement, is covered.
4. Review and decide whether direct `createCatalog()` callers must also be required to inject an auditor, or are explicitly test/development-only.
5. Run the focused integration tests and full CI; record native macOS evidence separately.

No #780 completion claim is made. The current changes establish ordering hooks and testable preflight boundaries, but do not yet provide a production-enforced trust gate.


### Production bootstrap wiring and remaining assurance — 24 December 2026

The #780 branch now wires `createCatalogStorageTrustAuditor()` into `src/index.js` before Catalog migration/open. The bootstrap:
- creates the DATA_DIR leaf under the process's restrictive umask;
- establishes the current service username and effective UID;
- on Linux, resolves the effective primary GID through `getent group` and rejects unresolved/mismatched identity data;
- constructs the Linux/macOS auditor and passes it through `openOrMigrateCatalog()` to `createCatalog()`;
- sets `requireStorageTrust: true`, so destructive cleanup and restore-overwrite cannot silently proceed without an immutable complete manifest.

The Linux verifier now accepts a previously constructed trust context so startup does not repeat the expensive account/group enumeration when verifying the external DATA_DIR ancestor chain.

Additional fault-injection tests cover restore-overwrite: when the destination auditor rejects the plan, the target Catalog row, database bytes, deletion listener state and pre-restore backup destination remain unchanged.

**Verification remains pending.** The code has been written through the GitHub repository integration; no local test execution is available in this work session. The production path is now wired in source, but it is not yet verified on Linux or macOS. Confirm platform-specific runtime identity behaviour, ensure the app's supported deployment environments provide the expected identity tools, and run the full focused test set before treating the enforcement as established.


### Documentation consistency note — 24 December 2026

The production bootstrap wiring described in Section 23 supersedes the earlier pre-integration caveat in Section 23's first draft. The normal `src/index.js` startup path now constructs and injects the auditor with mandatory trust checks. Direct factory callers remain an explicit gap unless they inject an auditor and set `requireStorageTrust: true`. Runtime/test evidence remains pending.


### 2026-12-24 — Exact destructive-target manifest enforcement

A source review identified that the initial orchestration could treat a missing intermediate directory as an absent target leaf, silently collapse duplicate normalized target paths in its manifest, and return a manifest that recorded only inspected objects. The Catalog lifecycle also checked only manifest frozen-ness and target count; it did not prove that the manifest represented the exact immutable cleanup plan.

The follow-on implementation now:
- rejects a missing intermediate directory while continuing to represent an absent final target explicitly;
- rejects duplicate target paths after normalization;
- returns frozen, sorted `targetPaths` and `missingTargets` alongside inspected object metadata;
- requires production cleanup preflight and execution to validate exact normalized target-set equality, complete per-target representation, unique paths and frozen manifest entries;
- adds regression tests for the missing-parent/absent-leaf distinction, duplicate normalized paths, explicit absent-target recording and rejection of an incomplete cleanup manifest.

These are source and test additions only. They have not yet been executed. Missing-target policy still needs a separate allowlist decision so that absence is accepted only for operation targets that are genuinely optional (for example SQLite sidecars), rather than every requested path. The metadata manifest is not a descriptor-relative capability and does not eliminate path races; the documented same-UID/privileged-actor limitation remains.


### 2026-12-24 — Explicit optional-target policy and execution-time revalidation

The follow-on implementation closes the previously open missing-target policy gap. The auditor now accepts an explicit `optionalTargets` list, verifies that it is a duplicate-free subset of the complete operation target set, and rejects any absent final target not on that list. Existing optional targets are still inspected normally. The frozen manifest records the normalized optional-target policy as well as requested, missing and inspected paths.

Catalog cleanup plans now classify only known optional storage roots and sidecars as optional:
- the primary Books database and system directory remain required;
- Books SQLite sidecars may be absent;
- the ERP directory may be absent where that system has not provisioned ERP storage;
- satellite application directories may be absent, but if present their complete contents are recursively inspected.

Satellite databases are covered by their application directory tree rather than by separately listing files beneath potentially absent application directories. Restore-overwrite uses the same directory-root strategy for attachments, ERP and satellite destinations; new attachment paths are path-contained and are written only under the preflighted attachment root.

The Catalog validator now checks the exact normalized requested and optional target lists, requires missing paths to be a subset of the explicit optional list, rejects duplicate/overlapping/unrepresented entries, and validates manifest entry scope. Entries distinguish inspected ancestors, requested targets and recursive descendants; an unrelated extra path cannot be smuggled in as a descendant of a merely inspected ancestor.

For deletion and tutorial reset, Catalog contexts are closed and all target sets are re-audited before the first destructive action. Tutorial reset refreshes every plan before deleting the first system. Restore-overwrite similarly re-audits after closing the target context and before creating the safety backup or replacing files. This narrows the interval between inspection and mutation but does not eliminate path-based TOCTOU races.

Regression tests have been authored for explicit optional classification, absent required targets, duplicate/out-of-plan optional paths, present optional targets, manifest scope, exact Catalog validation, post-close revalidation, failure preservation and restore-overwrite revalidation. These tests have not yet been executed; no runtime or CI pass is claimed.


### 2026-12-24 — Aggregate traversal resource bounds and manifest scope

A further review found that the recursive object limit was being applied independently to each directory root, allowing a multi-root operation to exceed the intended total object budget. Target-list duplicate detection also used quadratic scans, and the path-depth limit did not include the requested root's depth below DATA_DIR.

The auditor now validates positive object/depth bounds and target-count limits before traversal, uses set-based duplicate detection, applies one aggregate object budget across ancestors and every recursively audited root, and accounts for the target's DATA_DIR-relative depth when setting each recursive walk's remaining depth. Manifest ordering now uses deterministic code-point ordering rather than locale-sensitive comparison. Each entry is scoped as an inspected ancestor, requested target or recursive descendant, allowing Catalog to validate the relationship between extra manifest entries and the exact requested directory roots.

New regression tests cover aggregate multi-root object exhaustion, excessive target path depth, and operation target lists exceeding the configured object budget. These tests are authored but not executed.

### 2026-12-24 — Review correction: traversal order and aggregate budget enforcement

A focused source review found two gaps in the first aggregate-bounds implementation:

- The final manifest used code-point ordering, but the recursive directory walker still sorted child names with locale-sensitive `String.localeCompare()`. The traversal sequence could therefore vary with the host locale even though the final manifest array was sorted.
- The top-level auditor checked the aggregate manifest size while adding results, but each recursive root still received the full `maxObjects` limit. A later root could be traversed beyond the remaining aggregate budget before the manifest insertion check rejected it.

The follow-up now uses locale-independent code-unit ordering in the recursive walker and passes only the remaining aggregate object budget into each new recursive root. A regression test makes `String.prototype.localeCompare()` unusable during traversal; another asserts that the later root stops at the remaining aggregate budget rather than being fully inspected.

These changes are source/test-authorship evidence only. The updated tests have not yet been executed; no CI or native macOS verification is claimed.

### 2026-12-24 — Production factory fail-closed policy

A direct-factory review found that normal `src/index.js` startup required the platform auditor, but `createCatalog()` itself could still be called from a production process without either an auditor or mandatory enforcement. The factory now rejects `requireStorageTrust: true` when no auditor is supplied, and rejects every production factory call unless both a storage trust auditor and `requireStorageTrust: true` are present. It trims and lowercases `NODE_ENV` before the production decision, matching runtime configuration parsing. The guard runs before DATA_DIR creation or Catalog database opening. Non-production test/development factory use remains available; it is not evidence of production trust enforcement.

A regression test asserts that an unguarded production factory call fails before creating DATA_DIR. The test is authored but not executed; production policy acceptance remains pending exact-head CI and runtime verification.

### 2026-12-24 — Verify the parent before creating a missing DATA_DIR

A startup-order review found that \`src/index.js\` created a missing DATA_DIR recursively before the platform trust auditor checked its ancestors. Although the restrictive umask and new leaf mode limited access to the created directory, this still performed a persistent filesystem mutation beneath a parent whose trust had not yet been established.

The bootstrap now calls \`ensureCatalogDataDirectory()\` before creating the leaf. For Linux it verifies the existing immediate parent and its ancestor chain with the Linux trust policy; for macOS it invokes the existing missing-target verifier with \`allowMissingTarget: true\`. Only after that check succeeds does it create the DATA_DIR leaf with mode \`0700\`, without recursive parent creation. The normal auditor then verifies the newly created DATA_DIR itself before Catalog open/migration. Missing or uninspectable parent paths fail closed without creating the leaf.

Regression tests cover Linux and macOS verifier invocation, owner-only leaf mode, and preservation of the absent leaf when parent verification fails. These tests are authored but not executed; exact-head CI and native macOS verification remain outstanding.

The factory's mandatory-trust path also now requires DATA_DIR to exist as a non-symlink directory before it proceeds; it does not recursively create DATA_DIR when `requireStorageTrust: true`. This prevents a direct caller from bypassing the pre-creation parent check by supplying an auditor and asking the factory to create an unverified path. A regression test asserts that a missing DATA_DIR remains absent. The test remains unexecuted.

The mandatory-trust factory also binds the injected auditor to the exact canonical DATA_DIR: `storageTrustAuditor.dataDir` must equal the directory `createCatalog()` is opening. This prevents a correctly constructed auditor for one root from being reused while opening a different root. A regression test supplies a mismatched root and asserts rejection before the Catalog database is created. The test remains unexecuted.

### 2026-12-24 — Guard the Catalog migration opener before filesystem mutation

A source audit found that the exported `openOrMigrateCatalog()` path in `src/models/catalog/migrate-to-catalog.js` called `fs.mkdirSync(resolvedDataDir, { recursive: true })` before invoking the guarded Catalog factory. In production, a direct opener call without mandatory trust options could therefore create DATA_DIR before `createCatalog()` rejected the call. If a legacy `ledger.db` existed, the migration path could proceed to create a durable migration marker and working/backup artifacts before reaching the factory guard.

The opener now applies the production trust requirement at its own entry boundary, before any filesystem mutation. With mandatory trust enabled it:
- requires an existing, non-symlink DATA_DIR (the normal process bootstrap must verify/create it first);
- requires the auditor to be bound to the exact canonical DATA_DIR;
- audits the complete existing DATA_DIR tree before reading or migrating legacy data;
- validates that the root audit returns a frozen manifest containing the DATA_DIR root; and
- applies owner-only umask before creating migration working files.

The non-production legacy path retains its existing recursive directory-creation behaviour when mandatory trust is not requested. The normal `src/index.js` startup already establishes the directory and passes the auditor; this change closes the separate exported migration-opener entry point.

Regression tests were added for refusal before creating a missing DATA_DIR and for rejection of an unsafe existing legacy database before migration marker, snapshot or backup creation. These changes are authored but **not yet executed**. They do not establish native macOS behaviour or eliminate path-based TOCTOU races.
### 2026-12-24 — Deployment-scale limits require workload evidence

The current recursive auditor defaults in `scripts/catalog-storage-trust.mjs` are `maxObjects = 100_000` and `maxDepth = 128`. These are safety bounds, not yet demonstrated deployment-capacity figures. The source review also identified Books attachment limits in `src/models/ledger/ledger.js`: 10 MiB per attachment and at most 20 attachments per journal entry. Those local caps do not, by themselves, establish a global per-tenant file/object ceiling.

AC-15 is expanded to require an inventory of bounded and unbounded workload dimensions, approved baseline/large/boundary deployment profiles, Linux/macOS traversal benchmarks (duration and peak resource use), and an evidence-based limit/configuration policy with actionable fail-closed diagnostics and boundary tests.

The maintainer has since approved baseline, large and boundary workload profiles, recorded below under AC-15.6. The approved profiles are benchmark targets, not demonstrated capacity. AC-15.6 is accepted; AC-15.7 platform benchmarking and AC-15.8 evidence-based limit policy are deferred to [issue #803](https://github.com/chrissherlock/entry/issues/803). The current 100,000-object and depth-128 defaults remain defensive fail-closed bounds, not validated deployment-capacity figures. Do not claim that the million-object profile is supported until full-path Linux and macOS benchmark evidence and a limit-policy decision exist.
### 2026-12-24 — Initial Catalog workload/object inventory (AC-15.5)

The current #780 cleanup and restore paths touch or recursively inspect these storage classes:

| Storage class | Current path shape / contents | Known workload bound |
|---|---|---|
| Catalog database | `DATA_DIR/catalog.db` and SQLite WAL/SHM/journal sidecars | No object-count bound established by this review. |
| Books system database | `DATA_DIR/systems/<dbFilename>` and SQLite sidecars | One primary Books DB per Catalog system; Catalog system count is not capped in the reviewed `createSystem()` path. |
| Books attachments | `DATA_DIR/systems/<slug>/attachments/**` (system metadata may supply the attachment directory name) | 10 MiB per file and 20 attachments per journal entry; no global per-system/per-Catalog attachment count was established. |
| ERP storage | `DATA_DIR/erps/<erpGuid>/**`, including `erp.db` and sidecars | One ERP root may be associated with a system; no total descendant-object cap established. |
| Satellite module storage | `DATA_DIR/apps/<module>/<systemSlug>.db` and sidecars across 12 module directory names | Per-system DB paths are bounded by the module registry list; total system count and files across each shared module directory are not bounded here. |
| Backup and migration artifacts | Pre-restore backup destinations, legacy migration state, snapshots, working databases and working attachment trees | Operation-specific artifacts; no general object-count quota established. |

The current cleanup plan recursively audits each existing system directory, ERP directory and each of the 12 shared satellite application directories. Consequently, a single system deletion preflight may inspect files belonging to other systems within shared application directories; capacity planning must model the full shared directory, not only the selected system's DB files.

The source review also traced Catalog-level files and operation artifacts: `catalog.db` and its SQLite sidecars; `.first-run-setup-token`; promotion and pre-restore backup files under `backups/`; system backup archives containing Books, ERP, module and attachment content; and SQLite snapshot files staged under the OS temporary directory. Database paths may have `-wal`, `-shm` and `-journal` sidecars. Unsupported/special filesystem object types and symlinks are rejected by the trust auditor rather than accepted as workload content.

The shared auditor defaults to 100,000 inspected objects and depth 128. Books attachment code enforces 10 MiB per file and 20 attachments per journal entry. No global Catalog system count, per-system or aggregate attachment count, ERP/module descendant count, backup count or total DATA_DIR object quota was found in the reviewed implementation. The finite set of 12 satellite directory names does not bound the number of per-system database files or total descendants in those shared directories. These are fixed fail-closed traversal defaults and local attachment constraints, not a validated deployment-capacity envelope. This completes the source-grounded object/cap inventory for AC-15.5; representative deployment scale and measured capacity remain separate AC-15.6–15.8 questions.
### 2026-12-24 — Restore-as-new destination preflight and collision protection

A source trace of restore Mode B (`restoreSystemFromZip()` without `overwriteSystemId`) found that it wrote the new Books database and then called `writeAttachments()`, which recursively removed the destination attachment directory before recreating it. The mode did not audit the current DATA_DIR tree or reject stale destination directories/files first. It also removed ERP/satellite sidecars before writing new module databases. A stale path left by a prior failed operation or created outside Catalog could therefore be deleted or overwritten during a supposedly new isolated restore.

Restore-as-new now performs a complete DATA_DIR trust audit before its first Catalog filesystem write when mandatory trust is enabled. It rejects any pre-existing new-system directory, Books DB/sidecar, attachment root, ERP root/database/sidecar, or satellite DB/sidecar. New-mode writes use exclusive file creation (`wx`) and do not remove existing attachment directories or sidecars. Missing directory components are created non-recursively beneath directories present in the audited manifest; if a path appears after preflight, creation fails rather than adopting it. Only directories created by the failed attempt are eligible for empty-directory rollback.

`createCatalog()` now also strengthens the process umask to at least `0077` whenever mandatory storage trust is enabled, covering direct factory use outside `src/index.js` before it creates `systems/` and `backups/` or later runtime paths.

Regression coverage now includes the trusted backup/restore round-trip, root-audit failure before restore-as-new mutation, stale destination preservation, and actual directory modes under a permissive inherited umask. These tests are authored but **not yet executed**. The implementation remains path-based and does not claim to eliminate same-UID or privileged-actor races.
#### Restore-as-new rollback refinement

New-restore rollback now tracks each file successfully created with exclusive `wx` creation and removes only those tracked files. It removes the attachment root recursively only when that directory was created by the current restore attempt, then attempts to remove only the other directories recorded as created by that attempt and only when empty. ERP and satellite file creation now completes before the Catalog system row is published. The trusted round-trip integration fixture also exercises mandatory-trust factory umask enforcement under a permissive inherited mask.

This narrows partial-state and collision risks; it does not claim descriptor-relative operations or complete protection from same-UID/privileged races.
### 2026-12-24 — Mandatory-trust factory must audit DATA_DIR itself

A further direct-caller review found that `createCatalog()` required an auditor and exact DATA_DIR binding but did not invoke the auditor before creating `systems/`, `backups/`, the Catalog database or diagnostics storage. A direct production caller could therefore satisfy the factory's dependency check while skipping the complete existing-tree audit performed by the normal migration opener.

Mandatory-trust `createCatalog()` now calls `storageTrustAuditor.auditTargets([canonicalDataDir])` and validates the complete frozen root manifest before changing the process umask or creating/opening any Catalog-managed storage. This protects direct factory callers as well as the normal bootstrap. The migration opener retains its earlier audit because legacy migration must be protected before it reads or writes migration artifacts; the factory performs a second audit after migration and before opening Catalog storage.

Regression coverage proves an auditor failure leaves `catalog.db`, `systems/`, `backups/` and diagnostics storage absent. Existing trusted restore and cleanup integration fixtures now supply a valid root manifest at factory construction. These tests are authored but not executed.
### 2026-12-24 — New system creation and full-data clone destination controls

A source review of `createSystem()` found that `generateUniqueSlug()` considered the Catalog row and Books DB filename but not a stale system directory or attachment root. `createDatabase()` recursively creates the DB parent and attachment directory and opens the DB path, so a stale destination could be adopted. The creation path now audits the complete DATA_DIR tree under mandatory trust, rejects any existing system directory, Books DB/sidecar or attachment root, creates directories one component at a time beneath verified parents, and reserves the Books DB with exclusive `wx` creation before SQLite opens it. Failure rollback removes only tracked files and empty directories created by the current attempt.

A source review of the full-data `cloneSystem()` path found recursive target directory creation and non-exclusive DB/attachment copies, followed by recursive deletion of the selected system directory on failure. The clone path now uses the same root trust preflight and destination collision checks, creates directories beneath verified parents, copies the Books DB and attachment files with exclusive destination semantics, and tracks created files/directories for bounded rollback. Source attachment entries are rechecked immediately before copying; existing symlink and unsupported-object rejection remains in place.

Structure-only cloning inherits the hardened `createSystem()` path. De-identified and full-unmasked clones retain their different attachment semantics: de-identified clones do not copy source attachments; full-unmasked clones copy validated attachment trees.

New integration tests cover root-audit refusal before tenant writes, stale directory preservation, trusted de-identified clone creation, and trusted full-unmasked attachment copying. Existing attachment-symlink tests cover file/directory and nested link rejection. These tests are authored but not executed. The implementation remains path-based and does not claim to eliminate same-UID or privileged-actor races.
### 2026-12-24 — ERP database and satellite provisioning destinations

Further caller tracing showed that `createSystem()` also creates `erps/<erpGuid>/erp.db` through `attachErpStoreToContext()`, and its default enabled-module set provisions satellite DBs under shared `apps/<module>/<slug>.db` directories. These targets were not included in the earlier new-system destination set. A stale satellite DB could therefore be adopted even after the Books DB and attachment paths had passed preflight.

`createSystem()` now allocates the ERP GUID before filesystem mutation and includes the ERP directory/database/sidecars plus every initially provisioned satellite DB/sidecar in its trust and collision preflight. It creates the ERP and shared module directories beneath verified parents and reserves all new DB files exclusively before opening them. Existing shared module directories are allowed when present in the audited manifest; existing target DB files are not.

Direct `provisionErpModules()` calls now audit the complete DATA_DIR before `getSystemContext()` or any module opener runs. The preflight requires an existing regular Books DB, safely ensures the attachments and ERP directories, reserves a missing ERP DB and requested satellite DBs exclusively, and validates existing DB/sidecar objects as regular non-symlink files. If provisioning fails, only newly reserved DBs, sidecars absent at preflight, and empty directories created by the attempt are eligible for rollback. Existing trusted module DBs are opened in place to preserve idempotent repeat provisioning.

Integration tests cover stale initial satellite DB refusal, module-provisioning trust-audit failure before satellite DB creation, successful creation of a missing module DB, repeat provisioning preserving a seeded leasing record, partial reservation rollback, missing-Books refusal, and lazy-context audit failure before Books/sidecar mutation. The user subsequently confirmed that the full macOS `npm test` suite passed after the required-leaf fixture correction. The confirmation did not include terminal pass/skip counts or the exact tested SHA; therefore this records user-run full-suite success without claiming an exact run identity or Linux-host execution. Linux-only host-policy tests remain skipped on macOS and require Linux CI. Same-UID/privileged races remain outside the guarantee.
#### Full-data clone ERP database destination

Full-data clone also creates a per-system ERP database when `attachErpStoreToContext()` runs after Books DB registration. The clone path now allocates its ERP GUID and ERP database filename before filesystem mutation, includes the ERP directory/database and WAL/SHM/journal sidecars in the same root-trust and collision preflight, creates the ERP directory beneath verified parents, and reserves the ERP DB exclusively before opening it. Failure cleanup closes the cloned ERP handle and removes the tracked ERP DB/sidecars and empty operation-owned directories. The trusted clone integration test asserts that the resulting ERP DB exists.
#### Lazy tenant context opening

`getSystemContext()` is also a filesystem entrypoint: before `createDatabase()` opens Books storage or creates an attachment directory, it now audits the complete DATA_DIR and validates the existing Books DB plus its sidecars. A missing Books DB fails closed rather than being silently recreated. The same preflight ensures the attachment and ERP directories and reserves a missing ERP DB before `attachErpStoreToContext()` opens it. Cached contexts that need a lazy ERP attachment also pass through the ERP preflight. If opening fails, newly created ERP DBs/sidecars/directories are rolled back and partially opened Books/ERP handles are closed.
### 2026-12-24 — Promotion and restore safety-backup destinations

The promotion path writes a pre-promotion ZIP into `DATA_DIR/backups/`; this was a direct file write without a fresh DATA_DIR trust audit or exclusive-create semantics. It now validates a complete root manifest, confirms the backup parent is a non-symlink directory present in that manifest, rejects an existing destination, and writes through an exclusive `wx` file descriptor with owner-only mode. A failed write removes only the file created by that attempt.

Restore-overwrite also creates a pre-restore Books DB safety backup. The path is now checked for collision during the initial preflight, before closing the target context, checked again immediately before copying, and copied with `COPYFILE_EXCL` so a path that appears after preflight is not overwritten.

Regression tests now force deterministic promotion and restore backup-name collisions and assert that operator sentinel files survive. The existing promotion and restore round-trip tests continue to assert successful safety-backup creation. Tests are authored but not executed.
### 2026-12-24 — Catalog startup directories and first-run setup token

`createCatalog()` now creates missing `systems/` and `backups/` directories one path component at a time beneath the previously audited DATA_DIR, rather than using recursive `mkdirSync()` after the root audit. Existing directories must be non-symlink directories represented in the root trust manifest when mandatory trust is enabled.

The first-run setup token was another direct filesystem write. It now uses the same complete-root-manifest and verified-parent check as promotion backups, refuses an existing token path, and creates the token with exclusive `wx` semantics and owner-only mode. This prevents a stale or operator-owned token from being silently overwritten. A deterministic regression test preserves a pre-existing token sentinel.
#### First-run setup-token removal

`completeFirstRunSetup()` now preflights the setup-token file before committing the initial Catalog Administrator transaction. If the token file exists, it must be a regular non-symlink file under the canonical DATA_DIR; mandatory trust requires a complete root manifest covering that file. The code captures root and token device/inode, mode, owner/group and a SHA-256 content digest. After the transaction, it rechecks those values and unlinks only the same unchanged token file with `unlinkSync`; it never recursively removes the path. A replaced symlink or changed file is preserved and the removal is refused.

Regression coverage replaces the token with a symlink to an external sentinel before setup completion and proves the sentinel and symlink remain untouched.
### 2026-12-24 — Restore-overwrite directory recreation and target revalidation

Restore-overwrite previously removed/recreated the attachment root and recursively created nested attachment, ERP and satellite directories after its trust preflight. The write helpers now use component-by-component directory creation under the refreshed manifest for both restore modes. A path that appears after preflight but is not in the manifest or owned by the current operation is rejected rather than adopted.

Before overwrite, attachment roots must still be non-symlink directories; existing attachment files, Books/ERP/satellite databases and SQLite sidecars must still be regular non-symlink files. Missing files use exclusive creation. The new-restore rollback also removes only tracked files and then attempts to remove tracked directories when empty; it no longer recursively removes a newly created attachment root.

### 2026-12-24 — Explicit object-inspection attestation

The shared descendant and operation-target auditors now require every platform object inspector to return an explicit `verified: true` attestation. A non-null object, empty object, unrelated result, false attestation or missing result is not evidence of a successful trust inspection and aborts the audit. Linux and macOS object inspectors return the attestation only after their ownership, mode and ACL checks complete. Regression tests cover malformed and absent inspector results at both traversal layers. The tests are authored but remain unexecuted on the current PR head.

#### Destructive-cleanup composition regression

Added an integration regression that uses the production-shaped operation-target auditor during mandatory-trust Catalog cleanup, then makes the platform inspector return `verified: false` for the planned Books database. The deletion must abort before Catalog rows, the database file, or deletion listeners change. This demonstrates that malformed object-inspection results are rejected at the shared audit boundary and remain fail-closed when composed with the existing cleanup preflight. The test is authored; execution remains pending.

### AC-32.4 — Verification and ownership reconciliation — 24 December 2026

The AC-32.2 explicit inspector-attestation contract and AC-32.3 cleanup-composition regression are present in source and tests at PR #801 head `c8c1adc2b24c025732e444cf3ec853014515434e`. This review was performed through the GitHub repository integration; no local runtime or native macOS environment was available, so no test execution is claimed. The exact-head pull-request workflow query returned no runs, and the commit combined-status query returned no statuses. PR #801 is stacked on a non-`main` base; its documented workflow trigger conditions do not schedule CI for this branch/base combination. This absence is not a pass.

#780-owned evidence is limited to source-level inspector result validation and destructive-operation trust-preflight composition. Tenant-root containment and symlink-race guarantees remain with #672/#673; durable cleanup/recovery and deletion-intent transactions remain with #656/#657/#661; path reuse and generation fencing remain with #659/#783. These dependency guarantees are not verified by this change. Native Linux execution, full integrated CI after integration onto a CI-triggering branch, and native macOS execution remain required before AC-32.4 or AC-32 can be accepted. Path-based checks do not eliminate general TOCTOU races.

### 2026-12-24 — Cross-platform test corrections after first execution

The first user-run `npm test` exposed a malformed regular-expression literal in `scripts/catalog-storage-trust.mjs` (`assertContainedTarget()`), which prevented Node from parsing the Catalog trust module. The literal is corrected to reject carriage return, newline and NUL characters without embedding a source newline in the regular expression.

The same run exposed that Linux host-policy tests were being executed on macOS even though `verifyLinuxDataPathTrust()` intentionally refuses non-Linux execution. Those host-policy tests now skip on non-Linux platforms; the explicit test proving the Linux verifier refuses a non-Linux platform remains active. The Catalog path unit test now compares against the canonical real path, accounting for macOS `/var` to `/private/var` resolution.

The initial run also reported missing `express` modules. This is an environment/dependency-installation failure, not evidence of a passing or failing application assertion; install the locked dependencies with `npm ci` before rerunning. Source and test corrections are committed on the PR #801 branch, but no rerun has yet been observed. All affected execution gates remain IMPLEMENTED / UNVERIFIED until focused and full-suite results are reviewed.

### 2026-12-24 — Canonical temporary DATA_DIR fixtures

A subsequent focused macOS run showed that several destructive-cleanup fixtures supplied the raw `mkdtemp()` path as the auditor binding, while `createCatalog()` correctly binds mandatory trust to `fs.realpathSync(DATA_DIR)`. The shared `makeTempDir()` test helper now returns the canonical real path. This also makes the cleanup target-path assertions compare paths in the same canonical namespace as the production cleanup plan. This is a test-fixture correction; the exact canonical DATA_DIR binding in production remains enforced. The five reported failures have not yet been rerun after this correction, so they are not considered resolved by test evidence.


### 2026-12-24 — Full-suite macOS fixture portability follow-up

The subsequent full user-run `npm test` completed with 1,029 tests: 906 passed, 92 failed and 31 were skipped. The failure list was concentrated in temporary-directory fixtures across Catalog backup/restore, change-package promotion, new-system/clone, cleanup, descendant/storage trust, legacy-data migration/copy, runtime/deployment switching, service access, systemd migration and external-data-directory validation. The common failure mode was that macOS `os.tmpdir()` paths were supplied through the `/var` alias while the hardened filesystem checks correctly reject symlinked/non-canonical ancestors; the tests now canonicalize freshly-created temporary roots with `fs.realpathSync()`. The AC-32 cleanup regression fixtures also now create the required `apps` ancestor before exercising the negative inspector-attestation path, so the test reaches the intended trust failure rather than failing earlier on an incomplete fixture tree. These changes are test-harness portability corrections; production canonical-path and fail-closed checks have not been relaxed. The full suite has not yet been rerun against these corrections, so no gates are promoted to VERIFIED and the overall verified count remains 10/179 (5.6%).


### 2026-12-24 — Full-suite macOS follow-up and regression-fixture corrections

The next user-run full `npm test` completed with 1,029 tests: 988 passed, 10 failed and 31 were skipped. The uploaded log did not print the tested Git commit SHA, so this result is recorded as user-run macOS evidence but not attributed to an exact commit. It is not a passing run.

Review of the ten failures identified test-fixture and assertion assumptions exposed by the expanded preflight coverage: the backup test referenced an internal `backupsDir` property that is not part of the Catalog API; several fault-injection tests used absolute auditor callback counts even though system creation/context opening now perform additional legitimate audits; the setup-token tests skipped the explicit first-run initialisation step; the cleanup negative-manifest test began returning its malformed manifest during system creation rather than deletion; the optional-sidecar test omitted its required database fixture; and the aggregate-limit assertion expected wording different from the descendant auditor's actual error.

Regression tests have been corrected to assert the intended operation boundary: restore/clone failure injection is activated only after fixture setup; repeated complete target-set audits are checked by target-set identity rather than brittle global callback totals; setup-token tests explicitly initialise the first-run token; cleanup manifest failure is activated immediately before deletion; the backup directory is resolved from the canonical DATA_DIR; and trust-auditor fixtures/assertions now match their documented required/optional-target and aggregate-limit contracts. No production trust enforcement or canonical-path check was relaxed.

These corrections are authored on PR #801 branch head `b8572ebb6122fb749b78947e259a32a589ae7803` across the Catalog backup/restore, new-system/clone, cleanup and storage-trust tests. They have not yet been executed. The exact-head workflow query returned no runs and the commit-status list was empty; this stacked PR's non-`main` base does not trigger the repository's current PR CI workflow. Rerun the focused and full macOS suites, capture the exact SHA/environment, and obtain integrated Linux CI before promoting any additional gates. Verified progress remains 10/179 (5.6%).


### 2026-12-24 — Near-clean full macOS suite and required-leaf test correction

The latest user-run full `npm test` completed with 1,029 tests: 997 passed, 1 failed and 31 were skipped (12,611 ms). The remaining failure was `test/scripts/catalog-storage-trust.test.js:146`, “requires explicit optional-target classification for absent leaves”. The test fixture itself wrote `required.db` and then incorrectly expected auditing that existing file to throw “required destructive target is missing”. Production behaviour was correct; the negative assertion was testing the wrong path. The regression now uses a separate, deliberately absent `missing-required.db` for the required-leaf rejection, while retaining the existing `required.db` for the subsequent optional-WAL classification case. No production trust logic was changed or weakened.

Correction committed on PR #801 branch as `5a88b08c8bb608691e5badc848f71014c8f0fc96`. This test fix has not yet been rerun. The 997 passing tests and 31 skips are recorded as user-run macOS evidence only; the remaining failure means the suite is not yet passing. Do not promote gates on this run. Verified progress remains 10/179 (5.6%). Rerun the focused storage-trust test and full suite against the corrected commit, recording the exact tested SHA and environment.


### 2026-12-24 — Full macOS test suite passes after required-leaf fixture correction

The user confirms that the subsequent full `npm test` run completed with all tests passing after commit `5a88b08c8bb608691e5badc848f71014c8f0fc96` corrected the required-missing-leaf regression fixture. This supersedes the prior 1,029-test result with one failure. The confirmation did not include the terminal summary (pass/skip counts) or an explicit tested SHA, so those details are not inferred. The branch head at the time of this record is `0dadf7c0e90ed9d43d8bc0927f6e74d2e5198c5c`; confirm the tested SHA against the local checkout before attributing exact evidence. This is user-run full-suite evidence, not Linux CI or independent native-platform review. No acceptance gates are promoted until the exact run summary/SHA/environment are recorded and integrated Linux CI is completed; verified progress remains 10/179 (5.6%).


### 2026-12-24 — AC-02.4 macOS owner/group, mode and ACL evidence review

The AC-02.4 review corrected the earlier §4.3 description, which predated the object-level macOS inspector. Current source `scripts/verify-macos-data-path-trust.mjs` (reviewed SHA `8fba973651d7a4233a8be35b7a6f37bdf3eddbde`) enforces root/current-UID ownership, rejects symlinks and wrong object types, rejects other-write and untrusted group-write mode bits, and permits group-write only for GIDs resolving to `admin` or `wheel`. The narrowly scoped sticky exception is limited to root-owned `/private/tmp` and `/private/var/tmp` directory ancestors.

ACL policy is object-aware: directory ACEs are checked for directory mutation rights; regular-file ACEs are checked for file modification, append, deletion and metadata/security changes. The parser recognizes inherited ACEs and applies the same object-specific checks to inherited grants. Only current-user/root/owner user principals and `admin`/ `wheel` group principals are trusted for dangerous allow ACEs. Unknown permissions, malformed or incomplete ACL output, command failures and unresolved group policy fail closed. Deny-only ACEs do not create grants; untrusted dangerous allow ACEs are rejected conservatively without calculating an allow/deny ordering exception.

Existing unit tests exercise policy through injected filesystem and command adapters. To close the gap between mocked output and actual macOS ACL formatting, three Darwin-only tests have now been added to `test/scripts/verify-macos-data-path-trust.test.js` (file SHA `ad3f8fe816f668bbd8985149cacf417636b283ef`): a real untrusted directory ACE, a real regular-file write ACE, and an inherited regular-file write ACE created using `chmod +a` and inspected using real `ls -le` output. These tests are authored but have **not yet been executed** on macOS. The previously confirmed full-suite macOS pass predates these three new host-ACL tests and lacks an exact tested SHA and terminal summary; it is not evidence for these new cases. AC-02.4 therefore remains IMPLEMENTED / UNVERIFIED pending the focused native tests, a full-suite result with exact SHA/OS/Node/npm metadata, and review of the resulting evidence. No live ACL behaviour or native ACL test pass is claimed here.


### 2026-12-24 — AC-02.4 native macOS ACL and full-suite verification

The user executed the focused Darwin-only ACL tests successfully on macOS, including real directory, regular-file and inherited regular-file ACEs created with `chmod +a` and inspected with `ls -le`. The full `npm test` suite passed on exact PR #801 commit `e49062be22e2d89ee1073140afd775c761b821f7`: 1,032 tests across 11 suites; 1,001 passed, 0 failed, 0 cancelled, 31 skipped, 0 todo; duration 12,575.696958 ms. Environment: macOS 27.2.1, Node.js v26.15.0, npm 11.21.3. This supersedes the preceding AC-02.4 note that native ACL execution and exact full-suite evidence were pending. AC-02.4.1–.4.4 are VERIFIED. The skipped tests are not treated as passing platform checks; Linux-native host-policy verification and integrated Linux CI remain outstanding. No general TOCTOU elimination is claimed.


### 2026-12-24 — AC-03.4 object-type and traversal verification

The recursive Catalog storage auditor in `scripts/catalog-storage-trust.mjs` performs `lstat`-based object classification, validates directory ancestors before descent, inspects regular files individually, rejects symlinks and unsupported/special objects, and fails closed on incomplete metadata, enumeration, or inspector results. Focused traversal/object-type regression coverage in `test/scripts/catalog-storage-trust.test.js` includes symlinked ancestors, missing intermediate directories, target containment, recursive roots and aggregate traversal limits. The full user-run macOS `npm test` passed on exact PR #801 code commit `e49062be22e2d89ee1073140afd775c761b821f7`: 1,032 tests / 11 suites, 1,001 passed, 0 failed, 0 cancelled, 31 skipped, 0 todo; 12,575.696958 ms. Environment: macOS 27.2.1, Node.js v26.15.0, npm 11.21.3. The focused Linux recursive-auditor regression suite is also represented by earlier CI run [#51420068451](https://github.com/chrissherlock/entry/actions/runs/51420068451) on snapshot `deac9cb84f775d6076a46991e93b19872593fe90`. The Catalog subsystem and global security programme now reflect the implemented traversal/object-type contract and distinguish it from outstanding integrated Linux CI and broader path-race work. AC-03.4 is VERIFIED. No general TOCTOU elimination is claimed.


### 5.8 Unsafe existing data: diagnostics and operator remediation

Trust inspection is read-only. The Linux and macOS object inspectors obtain filesystem metadata and ACL information; they do not call `chmod`, `chown`, `setfacl`, or any ACL-writing command. The recursive/target auditors use metadata and directory enumeration only. A failed inspection must stop the requested operation; Entry must not attempt to repair the object and retry.

Errors identify the path/component and the failed policy class where available (untrusted owner UID, writable mode/group, ACL principal or permission, symlink, unsupported object type, malformed/incomplete ACL, missing inspection utility, unreadable metadata, or incomplete directory enumeration). The caller must preserve the original error and abort before destructive mutation. Preflight regressions verify that a later unsafe target aborts the complete plan and that earlier pre-existing file contents and metadata (mode, UID and GID) remain unchanged.

Operator remediation is an explicit administrative decision, not an Entry side effect:

1. Stop and retain the failed operation; do not retry with weaker trust settings.
2. Use the reported path to identify the exact unsafe component and inspect its owner, group, mode and ACL using platform-native read-only tools.
3. Confirm the intended service identity and any shared-user/group requirements with the system owner before changing access.
4. Apply a narrowly scoped, reviewed ownership/mode/ACL change outside Entry, preserving required operator access and backups/audit records.
5. Re-run the relevant trust check and then retry the original operation only after the path passes.

Do not recommend blind recursive `chmod`, `chown`, or ACL replacement. A parent-directory issue and a regular-file issue have different permission semantics and must be remediated at the specific reported object. This policy does not eliminate path-based races or grant protection against same-UID/root/privileged actors.


### 2026-12-24 — AC-04.3 no-repair metadata-preservation regression verification

The user ran the focused `node --test test/scripts/catalog-storage-trust.test.js` test and the full `npm test` suite successfully in a detached worktree pinned to PR #801 commit `04365c3f50914bd154113d984f1d0e422367bb0a`. The strengthened later-target preflight regression snapshots pre-existing file contents, mode, UID and GID, then confirms all remain unchanged when the complete preflight rejects a later unsafe target. This verifies the no-automatic-repair/preservation behaviour under the tested scenario. Exact terminal pass/skip totals, duration and OS/Node/npm versions were not supplied and are not inferred. This is user-run macOS evidence only; it does not establish native Linux host-policy verification, integrated Linux CI, protection against same-UID/root/privileged actors, or general elimination of path-based TOCTOU races. AC-04.3.2 and AC-04.3 are VERIFIED.

### Mandatory-trust factory umask regression — 24 December 2026

The dedicated runtime-umask regression now launches an isolated Node child process and explicitly calls `process.umask(0o000)` at the start of its script, before dynamically importing the Catalog modules. It invokes the real mandatory-trust `createCatalog()` factory with a test auditor and inspects actual filesystem modes for `systems/`, `backups/` and `catalog.db`. Expected effective modes are `0700`, `0700` and `0600`, respectively; the factory must raise the child process umask to at least `0077`. The child-process spawn options do not configure umask; the child script establishes and asserts the hostile condition itself.

This closes the prior static-only test-design gap in the authored regression. **Execution is pending**: do not treat the runtime-mode criterion as verified until the focused test and relevant full suite pass on the exact tested commit, with environment and totals recorded. The test exercises the factory directly, outside `src/index.js`; it does not replace native Linux service-manager or launchd integration verification.

### Direct non-production entrypoint umask coverage — 24 December 2026

The creation contract also applies to direct non-production/test factory and migration-opener calls. Both `createCatalog()`'s non-mandatory-trust branch and `openOrMigrateCatalog()`'s non-mandatory-trust branch now strengthen the process umask to at least `0077` before recursively creating DATA_DIR. This complements the mandatory-trust branch, which waits until the canonical root manifest has passed before changing process state or creating/opening Catalog storage.

A second isolated child-process regression now explicitly sets its own umask to `000` before dynamically importing the modules, then exercises both direct non-mandatory entrypoints, including creation of a previously absent DATA_DIR. It inspects DATA_DIR, `systems/`, `backups/` and `catalog.db` modes. This test is authored but **not yet executed**; no runtime acceptance is claimed.

The mandatory-trust hostile-umask child test now creates a real tenant system and provisions its Books, ERP, attachment and satellite-module storage before inspecting effective modes. It checks `systems/`, `backups/`, the tenant and attachment directories, `erps/` and the tenant ERP directory, `apps/` and the leasing/loans/stock/payroll directories, plus the Catalog, Books, ERP and satellite database files. Directory expectations are `0700`; regular database expectations are `0600`. The test remains authored but unexecuted.


### Verification provenance correction — 24 December 2026

The previously recorded user confirmation that the focused runtime-umask test and full `npm test` passed was subsequently clarified: those commands were run from the `main` worktree, not the #801 feature-branch worktree. Main was at `f9e9e3731e4dcfd3dd80f02a36828ba11485b12c`; #801 was at `a692fc39fe3a60a1696b70db1b7649484e940e82`. The successful main-branch run is not evidence for the feature-branch hostile-umask regression or implementation. AC-05.6 and AC-06.3 remain IMPLEMENTED / UNVERIFIED pending execution from the #801 branch. No runtime verification is claimed by this record.


### Hostile-umask test assertion correction — 24 December 2026

The first feature-branch execution exposed a test-harness assertion error: `process.umask(0o000)` returns the *previous* process umask, which on the user's macOS host was decimal 18 (`0o022`), not the newly set value. The child scripts now call `process.umask(0o000)` and then read the active mask with `process.umask()` before importing Catalog modules. This verifies that the child actually runs with umask `000`. The two runtime regressions and full suite must be rerun on the updated branch head; no runtime acceptance gate is promoted by the correction.

### Legacy migration hostile-umask regression fixture correction — 24 December 2026

The first user-run execution of the new migration regression failed before reaching the mode assertions: the migration's first-run setup path attempted to create `.first-run-setup-token` when that destination already existed. This was a fixture/setup-token lifecycle collision, not evidence of an unsafe filesystem mode. The isolated migration test now passes `writeSetupTokenFile: false` to keep setup-token file creation outside this migration-mode test while still exercising the legacy database snapshot, backup publication, Catalog database, systems tree and tenant migration. The revised test is authored at branch commit `4cb78ec3d2b91e88953382fb57494926846b0f83`; focused and full-suite reruns are required. AC-05.3.3 remains unverified.


### AC-05 creation-contract verification — 24 December 2026

Source review confirms the canonical launcher applies shell `umask 077` before DATA_DIR creation and Node execution (`scripts/start-entry.sh`); the direct Node entrypoint applies `process.umask(0o077)` before Catalog initialization (`src/index.js)); and direct Catalog factory/opener entrypoints strengthen the process mask to at least `0077`. Mandatory-trust factory and migration-opener paths validate the existing canonical DATA_DIR and complete frozen root manifest before changing process umask or creating/opening Catalog storage. Non-mandatory direct paths strengthen umask before creating a missing DATA_DIR.

Failure-path regressions in `test/scripts/catalog-storage-trust.test.js` prove that production migration rejects missing trust configuration before creating DATA_DIR or intermediate parents, rejects an auditor bound to another DATA_DIR without invoking it, and aborts on an unsafe existing root before creating migration state or backups while preserving the legacy database. The corresponding factory tests require an auditor, canonical DATA_DIR binding and a complete root manifest before Catalog storage creation. The runtime suite in `test/scripts/catalog-runtime-umask.test.js` verifies effective modes under umask `000` for launcher/server ordering, direct factory/opener paths, tenant/module provisioning and legacy migration.

The user confirms the focused runtime-umask test and full `npm test` suite passed locally on exact #801 feature-branch HEAD `ffe7e9fd350e1f14d7bf8b524a8ff83fbfdc64de`. This is local macOS evidence, not GitHub Actions CI. Exact test totals, duration and OS/Node/npm versions were not supplied and are not inferred. The migration test sets `writeSetupTokenFile: false` to keep the separate setup-token lifecycle outside its migration-mode assertion. AC-05.1, AC-05.2 and AC-05.3 are VERIFIED. Documentation has been reconciled for AC-05.4, but that gate remains IMPLEMENTED / UNVERIFIED until the user supplies the macOS, Node.js and npm versions for the exact tested environment. Native Linux host-policy and integrated Linux CI verification remain outstanding. This evidence does not claim protection against same-UID/root/privileged actors or general elimination of path-based TOCTOU races.


### AC-32 current-head review addendum — 24 December 2026

At PR #801 head `b1c6890ff07b51288b02aead6ee6ce78b266763f`, source review confirms both trust auditors require explicit `verified: true`. The operation-target auditor regression at `test/scripts/catalog-storage-trust.test.js` rejects a false attestation for an intermediate directory before inspecting later path components. The recursive auditor regression at `test/scripts/audit-catalog-descendant-trust.test.js` rejects a false attestation for a nested directory before enumerating it and confirms its sentinel file remains unchanged.

The mandatory-trust cleanup composition regression at `test/integration/catalog/system-cleanup.test.js` exercises the real `auditCatalogStorageTargets()` path. A false attestation for the planned Books database must abort `deleteSystem()` while the Catalog row and database remain present and the deletion listener remains uncalled. These tests are authored and source-reviewed, but neither the focused tests nor the full suite have been executed on this current head. AC-32.2 and AC-32.3 therefore remain IMPLEMENTED / UNVERIFIED. The exact-head GitHub Actions query returned zero workflow runs and the combined status query returned zero statuses. PR #801 remains draft and stacked on the non-`main` PR #800 branch; no CI success is implied. AC-32.4 documentation records the boundary between #780 trust/preflight and the separate containment, race, durable cleanup and generation-fencing dependencies. No general TOCTOU elimination is claimed.


### AC-32 current-head follow-up — 24 December 2026

At PR #801 head `be89c8b08855045bce313bb07063d52e367a1d60`, the operation-target and recursive descendant auditors require explicit `verified: true` inspector attestations. Regression coverage rejects a false attestation on an intermediate operation-target directory before later components are inspected, and rejects a false attestation on a nested recursive directory before it is enumerated; the latter also preserves its sentinel file. The mandatory-trust `deleteSystem()` integration regression uses the real operation-target auditor and asserts a negative Books-database attestation leaves the Catalog row and database present and does not notify deletion listeners.

Additional source review confirms tutorial reset preflights all target plans and refreshes all manifests before the first deletion. Restore-overwrite audits the complete target set before closing the target context, repeats the audit after closure, validates the exact manifest and backup collision, and creates the safety backup exclusively before replacing existing regular-file targets. Existing regressions cover failed-preflight preservation, exact post-close revalidation and backup-collision sentinel preservation.

**Linux execution evidence:** Run [#51467222751](https://github.com/chrissherlock/entry/actions/runs/51467222751) executed code/test snapshot `be89c8b08855045bce313bb07063d52e367a1d60` (run marker `9c268bdb510bb994b8e5fcc3c5902179ae480add` adds only a CI documentation marker). All four Node.js test shards passed: 1,037 tests, 1,030 passed, 0 failed and 7 skipped on GitHub-hosted Ubuntu 24.04 with Node v26.13.1. The logs explicitly confirm both new auditor-attestation regressions, the intermediate-directory regression, the mandatory-trust cleanup integration regression, and the cleanup/reset/restore preflight and revalidation regressions passed. PDF text extraction, Tesseract OCR and dependency-audit jobs also passed. The overall workflow failed in the separate Playwright job because its configured webServer process exited with code 1 before browser tests began; this is not represented as a full CI pass. AC-32.2 and AC-32.3 are VERIFIED for this tested code/test snapshot. Native macOS verification remains separate. The frozen trust manifest remains a metadata snapshot; path-based revalidation narrows but does not eliminate TOCTOU races. Dependency ownership remains with #672/#673, #656/#657/#659/#661 and #783.


### AC-32 Linux CI verification update — 24 December 2026

The earlier Playwright startup failure was diagnosed from the uploaded `playwright-diagnostics` artifact: `entry-server.log` showed Linux trust verification failing because the disposable DATA_DIR parent `.tmp` did not exist. Production trust enforcement was not weakened. `scripts/playwright-server.sh` now creates only the disposable parent directory with mode 0700 before launching Entry; Entry remains responsible for creating and auditing the DATA_DIR leaf. `test/scripts/playwright-server.test.js` verifies the parent is private and the leaf is not pre-created.

The corrected snapshot `bb4e5f897ab16a7f0e18bd97782ba49c9957075b` was executed by Linux CI run [#51468681976](https://github.com/chrissherlock/entry/actions/runs/51468681976), triggered on marker commit `6229a399df18e32420548b8dbb55c3dda1f011a0` (marker-only documentation). The complete workflow passed: all four Node shards (1,038 tests, 1,031 passed, 0 failed, 7 skipped), PDF extraction, Tesseract OCR, dependency audit and Playwright browser acceptance (6/6). Environment: GitHub-hosted Ubuntu 24.04, Node v26.13.1. The new Playwright parent-directory regression passed in Node shard 1. AC-32.2 and AC-32.3 remain VERIFIED for this exact tested code/test snapshot. AC-32.4 remains open pending exact native macOS execution evidence for the current code/test snapshot. The metadata manifest remains a snapshot, and path-based revalidation does not eliminate general TOCTOU races.


### AC-06 runtime-mode acceptance evidence — 24 December 2026

**VERIFIED on native macOS.** The user ran the full `npm test` suite at exact PR #801 HEAD `1aa00f23bf96697dc9be9bee4673bc9c29adc4a0`: 1,038 tests across 11 suites, 1,007 passed, 0 failed, 31 skipped, 0 cancelled, 0 todo (13,229.05175 ms). Environment: macOS 27.2.1, Node.js v26.15.0, npm 11.21.3. The suite includes `test/scripts/catalog-runtime-umask.test.js`, whose isolated child processes explicitly establish and read back inherited umask `000`, then inspect actual filesystem modes after mandatory-trust factory creation, non-mandatory direct factory/opener creation, tenant and module provisioning, and a real legacy migration. Expected directory modes are `0700`; regular database/file modes are `0600`. It also includes `test/scripts/catalog-storage-trust.test.js` failure-path checks proving missing or mismatched production trust and unsafe root state abort before DATA_DIR/migration-state creation or Catalog writes. The canonical launcher and direct server entrypoint ordering are source-checked. This is user-run native macOS evidence, not GitHub Actions CI. It does not establish native Linux service-manager behaviour or eliminate path-based TOCTOU races.


### AC-06 runtime-mode acceptance evidence — 24 December 2026

**VERIFIED on native macOS.** The user ran the full `npm test` suite at exact PR #801 HEAD `1aa00f23bf96697dc9be9bee4673bc9c29adc4a0`: 1,038 tests across 11 suites, 1,007 passed, 0 failed, 31 skipped, 0 cancelled, 0 todo (13,229.05175 ms). Environment: macOS 27.2.1, Node.js v26.15.0, npm 11.21.3. The suite includes `test/scripts/catalog-runtime-umask.test.js`, whose isolated child processes explicitly establish and read back inherited umask `000`, then inspect actual filesystem modes after mandatory-trust factory creation, non-mandatory direct factory/opener creation, tenant and module provisioning, and a real legacy migration. Expected directory modes are `0700`; regular database/file modes are `0600`. It also includes `test/scripts/catalog-storage-trust.test.js` failure-path checks proving missing or mismatched production trust and unsafe root state abort before DATA_DIR/migration-state creation or Catalog writes. The canonical launcher and direct server entrypoint ordering are source-checked. This is user-run native macOS evidence, not GitHub Actions CI. It does not establish native Linux service-manager behaviour or eliminate path-based TOCTOU races.


### AC-07 verified-root traversal — 24 December 2026

The production-facing `createCatalogStorageTrustAuditor()` requires an existing canonical absolute DATA_DIR, constructs the platform trust context, and verifies the DATA_DIR plus its external ancestor chain before exposing the operation auditor. On Linux this uses the reusable identity-aware verifier; on macOS it uses the DATA_DIR verifier and ACL-aware object inspector. `auditCatalogStorageTargets()` independently requires `realpath(DATA_DIR) === path.resolve(DATA_DIR)`, rejects non-contained targets, and inspects each intermediate directory ancestor before processing the target. Directory targets are passed to `auditCatalogDescendants()`, which again requires a canonical root, uses `lstat`, rejects links/special objects, obtains an explicit `{ verified: true }` inspection result for the root before calling `readdirSync(root)`, and repeats that inspect-before-enumerate order for every nested directory. An inspection error, malformed/non-attesting result, failed `lstat`, or failed enumeration aborts the traversal; no partial manifest is returned for authorization. The new direct-root rejection regression in `test/scripts/audit-catalog-descendant-trust.test.js` asserts that a root inspector returning `{ verified: false }` prevents even the root's first enumeration and leaves a sentinel untouched. Existing tests cover non-canonical roots, nested unsafe directories, symlinks, unsupported objects, malformed attestation, enumeration errors and traversal bounds. The root regression and the full integrated Linux CI run passed. GitHub Actions run [#51470072056](https://github.com/chrissherlock/entry/actions/runs/51470072056), exact run head `f44ebfeade90a086d24d0ce06e9cfe55405cd5ab`, tested the same production code and test tree as PR #801 commit `0e74e69e1b1c5dc79c11272d5f3dff0b3de0415a` (the run head differs only by a temporary CI-trigger marker file outside the production code/test tree). All eight jobs passed: four Node test shards (1,039 tests, 1,032 passed, 0 failed, 7 skipped), PDF text extraction, Tesseract OCR, dependency audit and Playwright browser acceptance. The new root-attestation regression passed in shard 1. Environment: GitHub-hosted Ubuntu 24.04, Node.js v26.13.1. AC-07.4 Linux integrated execution is VERIFIED. The full native macOS suite had already passed at `1aa00f23bf96697dc9be9bee4673bc9c29adc4a0`; no Darwin-specific implementation changed for this platform-neutral walker regression. This remains path-based verification and does not claim protection from same-UID/privileged races.


## AC-08 — Recursive destructive-tree coverage (24 December 2026)

The shared `auditCatalogStorageTargets()` orchestration recursively audits each directory target through `auditCatalogDescendants()`. The destructive cleanup plan includes the complete system directory (including nested attachments), ERP directory, satellite-app directories, Books database and SQLite sidecars. Each directory is explicitly attested before enumeration and each regular file is independently inspected. Symlinks, special objects, malformed or negative inspector attestations, enumeration failures and traversal-bound exhaustion fail closed. Existing regressions cover nested attachment files, ERP and satellite DB cleanup, recursive traversal, unsafe descendants and preservation of data on failed preflight. Full Linux CI run [#51470072056](https://github.com/chrissherlock/entry/actions/runs/51470072056) passed all eight jobs on source/test snapshot `f44ebfeade90a086d24d0ce06e9cfe55405cd5ab` (Ubuntu 24.04, Node v26.13.1): 1,039 tests, 1,032 passed, 0 failed, 7 skipped; PDF extraction, OCR, dependency audit and Playwright also passed. The traversal remains path-based and does not claim general TOCTOU elimination.


## AC-09 — Missing-path semantics (24 December 2026)

`auditCatalogStorageTargets()` validates each intermediate path component with `lstatSync()` and explicit directory trust attestation before handling descendants. A missing intermediate directory fails closed unless that directory is itself an explicit, duplicate-free optional target in the complete operation target list. This narrow exception supports operations such as restore that must recreate a planned directory: the absent directory is recorded in the immutable manifest before its descendants are considered, and is revalidated before publication. Every descendant target beneath it must also be explicitly optional; a missing required descendant or an unlisted missing ancestor still fails closed. An absent final target is likewise permitted only when its normalized path is explicitly present in the `optionalTargets` subset. Existing optional targets are still inspected; optional classification is not an inspection bypass. The immutable manifest separately records requested target paths, optional paths and permitted missing targets. Regression tests cover unlisted missing-intermediate rejection, explicitly optional missing directory ancestors and descendants, optional missing final leaves, required missing-leaf rejection, inspection of present optional leaves, duplicate normalized optional paths and optional targets outside the complete plan.

Full Linux CI run [#51470072056](https://github.com/chrissherlock/entry/actions/runs/51470072056) passed all eight jobs on source/test snapshot `f44ebfeade90a086d24d0ce06e9cfe55405cd5ab` (GitHub-hosted Ubuntu 24.04, Node v26.13.1): 1,039 tests, 1,032 passed, 0 failed, 7 skipped; PDF extraction, Tesseract OCR, dependency audit and Playwright passed. The AC-09 source/test tree is included in that snapshot; later PR #801 changes are documentation-only. This verifies the shared missing-path policy and does not replace native platform inspector verification.


## AC-10 — Exact operation target set (24 December 2026)

The shared trust auditor requires canonical `DATA_DIR`, normalizes every target, rejects outside-root paths and duplicate normalized paths, and requires the optional-target set to be a duplicate-free subset of the complete target set. The immutable Catalog cleanup plan enumerates the system directory, ERP directory when present, every configured satellite-app directory, Books DB and SQLite sidecars; the optional subset is frozen separately. `hasCompleteStorageTrustManifest()` checks exact target and optional-set equality against that immutable plan, requires every non-missing planned target to be inspected, restricts missing targets to explicitly optional paths, and rejects unplanned target entries or descendants outside planned directory roots. The exact plan is re-audited before and after closing the system context. Regression tests cover outside-root targets, normalized duplicates, out-of-plan optional targets, omitted manifest targets and exact-plan revalidation.

Full Linux CI run [#51470072056](https://github.com/chrissherlock/entry/actions/runs/51470072056) passed all eight jobs on source/test snapshot `f44ebfeade90a086d24d0ce06e9cfe55405cd5ab` (GitHub-hosted Ubuntu 24.04, Node v26.13.1): 1,039 tests, 1,032 passed, 0 failed, 7 skipped; PDF extraction, Tesseract OCR, dependency audit and Playwright passed. The AC-10 source/test tree is included in that snapshot; subsequent PR #801 changes are documentation-only. This evidence does not claim general TOCTOU elimination.


## AC-11 — Optional-target policy (24 December 2026)

The shared Catalog storage auditor normalizes the complete target set and optional subset against canonical DATA_DIR, rejects duplicate normalized paths in either list, and rejects optional paths not present in the complete operation plan. An absent final target is permitted only when explicitly classified optional; absent required targets fail closed. Existing optional targets are not exempt from trust checks: they pass through the same object-inspection policy as required targets and are represented in the inspected manifest. Optional and missing paths are recorded separately in frozen manifest arrays. Catalog cleanup passes its immutable optional subset for both preflight and post-close refresh, while complete-manifest validation checks exact optional-set equality and allows missing entries only for explicitly optional targets. Regression tests cover missing required targets, missing optional sidecars, out-of-plan optional paths, duplicate normalized optional paths and inspection of present optional targets.

Full Linux CI run [#51470072056](https://github.com/chrissherlock/entry/actions/runs/51470072056) passed all eight jobs on source/test snapshot `f44ebfeade90a086d24d0ce06e9cfe55405cd5ab` (GitHub-hosted Ubuntu 24.04, Node v26.13.1): 1,039 tests, 1,032 passed, 0 failed, 7 skipped; PDF extraction, Tesseract OCR, dependency audit and Playwright passed. The AC-11 source/test tree is included in that snapshot; subsequent PR #801 changes are documentation-only. This evidence does not claim general TOCTOU elimination.


## AC-12 — Manifest scope (24 December 2026)

The shared Catalog storage auditor records inspected intermediate directories as `ancestor`, each requested target root as `target`, and recursively enumerated content beneath requested directory roots as `descendant`. Recursive directory roots are inspected before descendants are admitted. Complete-manifest validation rejects malformed or duplicate entries, requires every non-missing requested target to be inspected, limits missing entries to explicitly optional targets, verifies ancestor relationships against requested targets, and permits descendants only beneath a requested directory root. Regression coverage asserts the three scope labels for an inspected ancestor, requested system directory, nested attachment file and requested Books database, with additional recursive traversal, depth and aggregate-object-budget tests.

Linux CI [#51470072056](https://github.com/chrissherlock/entry/actions/runs/51470072056) passed all eight jobs on snapshot `f44ebfeade90a086d24d0ce06e9cfe55405cd5ab` (GitHub-hosted Ubuntu 24.04, Node v26.13.1): 1,039 tests, 1,032 passed, 0 failed, 7 skipped; PDF extraction, Tesseract OCR, dependency audit and Playwright passed. The shared auditor, Catalog validator and regression-test file have identical Git blob SHAs at the tested snapshot and PR #801 head `ccc65ae20f0345dc9f61e9fc35e0b677c4e6e063`. This evidence does not claim general TOCTOU elimination.


## AC-13 — Manifest validation (24 December 2026)

The shared auditor returns a frozen manifest, frozen sorted target/optional/missing arrays and individually frozen entries. Catalog validation checks frozen structures and object counts; exact normalized target and optional sets; duplicate-free paths; allowed object types and scope values; missing-path uniqueness and optional-only membership; coverage of every non-missing target; and ancestor/descendant containment. Destructive cleanup validates the immutable plan at preflight, reruns the auditor after closing the tenant context, and validates the refreshed manifest again at execution. Tutorial reset preflights every plan before mutation and refreshes each before execution. Restore-overwrite validates its destination manifest before closing the context and revalidates after close before replacement. Regression coverage includes frozen structures, omitted targets, optional-set tampering, scope validation, and preflight/post-close failure paths that preserve Catalog rows and files.

Linux CI [#51470072056](https://github.com/chrissherlock/entry/actions/runs/51470072056) passed all eight jobs on snapshot `f44ebfeade90a086d24d0ce06e9cfe55405cd5ab` (GitHub-hosted Ubuntu 24.04, Node v26.13.1): 1,039 tests, 1,032 passed, 0 failed, 7 skipped; PDF extraction, Tesseract OCR, dependency audit and Playwright passed. The relevant Catalog source, shared auditor, unit test and integration test blobs at PR #801 head `8291e7113e20b0e802e5e2d91022fffe9aafd4ff` match the tested snapshot. Path-based revalidation narrows race windows but does not eliminate all TOCTOU races.


## AC-14 — Bounded traversal and deterministic ordering (24 December 2026)

The operation auditor validates safe-integer object/depth bounds and rejects malformed limits or target lists larger than the object budget. Target path depth is calculated relative to canonical DATA_DIR before traversal. One aggregate object budget is shared across all target roots: each recursive audit receives only the remaining budget, and the walker checks its count and depth before inspecting the next object. Duplicate normalized targets and optional targets are detected with `Set`; manifest entries are indexed by path in a `Map`. Directory entries and final manifest paths use explicit UTF-16 code-unit comparison rather than locale-sensitive collation. Regression tests exercise aggregate limits across separate roots, exact cutoff before an over-budget inspection, target-depth rejection, oversized target lists and locale-independent traversal (the test makes `String.prototype.localeCompare` throw and confirms traversal still succeeds).

The recursive walker, shared auditor and both regression-test files have identical Git blob SHAs at PR #801 head `0d8b4c6e61d057ddb09fb3e0e7882c6e793e0ed7` and Linux CI snapshot `f44ebfeade90a086d24d0ce06e9cfe55405cd5ab`. Linux CI [#51470072056](https://github.com/chrissherlock/entry/actions/runs/51470072056) passed all eight jobs (GitHub-hosted Ubuntu 24.04, Node.js v26.13.1): 1,039 tests, 1,032 passed, 0 failed, 7 skipped; PDF extraction, Tesseract OCR, dependency audit and Playwright passed. This does not claim general TOCTOU elimination.


## AC-15 — Approved deployment-scale profiles (24 December 2026)

The maintainer approved the following representative workloads for Catalog storage-trust benchmarking. These profiles are workload targets, not measured performance claims.

| Dimension | Baseline | Large target | Boundary |
|---|---:|---:|---:|
| Catalog systems | 100 | **5,000** | 10,000 |
| Total filesystem objects | 25,000 | **1,000,000** | 2,000,000 |
| Attachment files (included in total objects) | 10,000 | **500,000** | 1,000,000 |
| Average attachments per system | 100 | 100 | 100 |
| Maximum relative directory depth | 16 | **32** | 64 |

Total filesystem objects include directories, Books databases, SQLite sidecars, ERP databases, satellite-module databases, attachments and other files inspected by the trust audit. Attachment counts are a subset of the total, not additive. Per-file and per-journal-entry attachment rules remain application-level constraints and are not aggregate filesystem limits.

The proposed large-profile audit objective is 10 seconds or less on reference hardware whose CPU, memory, storage and OS details are recorded with the benchmark. This is not an established performance result. Benchmark both supported Linux and macOS environments and record traversal duration and peak memory. For the boundary profile, establish a separate upper time budget or require clean rejection at the configured object limit. Exercise just-below, exact-limit and just-above cases; an interrupted or over-budget traversal must never yield an accepted partial manifest. AC-15.6 profile approval is complete; platform benchmarks (AC-15.7) and evidence-based defaults/operator bounds (AC-15.8) remain outstanding. Existing 100,000-object and 128-component limits are not thereby validated against these profiles.


### 2026-12-24 — AC-15.7 benchmark design: production ACL inspection cost

Source review confirms that the benchmark must exercise the real platform inspectors, not only the recursive walker. The Linux object inspector runs `getfacl -c -p -n -E -- <path>` for each object; the macOS object inspector runs `ls -lde <path>` for each object. The shared production auditor invokes these inspectors for every inspected directory and regular file, in addition to filesystem metadata and traversal operations. A benchmark with a mocked inspector or walker-only timing would therefore understate the real deployment cost.

The approved large and boundary profiles imply approximately one million and two million object-level ACL inspections respectively. No full-path Linux or macOS benchmark has yet been executed; no duration or peak-memory results are available. The proposed large-profile 10-second objective remains unverified. AC-15.7 evidence must record exact commit, OS/version, reference hardware, Node version, object/depth/attachment profile, elapsed time, peak RSS and inspector invocation count on both platforms. Any optimisation must preserve fail-closed ACL semantics and be covered by regression tests. Do not raise the current 100,000-object default or claim the approved profiles are supported until benchmark evidence informs AC-15.8.


### 2026-12-24 — AC-15.5 workload inventory completed

Completed source review of the Catalog-managed filesystem object classes and existing workload bounds. The inventory includes Catalog DB/sidecars, system and Books DB/sidecars, attachment trees, ERP roots/DBs/sidecars, the 12 satellite app directory names and their per-system DBs, backup/promotion/pre-restore artifacts, first-run setup token, and OS-temp SQLite snapshots. Confirmed local Books attachment limits of 10 MiB per file and 20 attachments per journal entry, plus shared trust traversal defaults of 100,000 objects and depth 128. No global system, attachment, ERP/module descendant, backup or total DATA_DIR object quota was found. The inventory explicitly distinguishes finite module-directory names from unbounded populations beneath them. AC-15.5 is complete; these source findings do not establish capacity at the approved large/boundary profiles.


### AC-15.1–AC-15.4 — current bounded-policy implementation and verification (24 December 2026)

The current shared trust-audit policy retains a maximum of 100,000 inspected objects and maximum depth of 128. These are defensive fail-closed bounds, not validated deployment-capacity figures. The operation auditor validates object/depth limits, shares one aggregate object budget across all requested roots, and stops before inspecting an object beyond the configured budget. The recursive walker rejects invalid limits, missing required targets, unsafe ancestors, symlinks, unsupported filesystem objects, failed or non-explicit inspector attestations, enumeration errors, and depth/object-budget exhaustion. A partial or interrupted traversal cannot produce an accepted complete trust manifest.

Regression coverage exercises aggregate object limits across roots, the exact inspection cutoff, and depth/target boundaries in `test/scripts/catalog-storage-trust.test.js`. Linux CI run [#51470072056](https://github.com/chrissherlock/entry/actions/runs/51470072056) passed all eight jobs on Ubuntu 24.04 / Node.js v26.13.1 (1,039 tests, 1,032 passed, 0 failed, 7 skipped). Native macOS full-suite evidence at exact code/test SHA `1aa00f23bf96697dc9be9bee4673bc9c29adc4a0`: 1,038 tests, 1,007 passed, 0 failed, 31 skipped; macOS 27.2.1 / Node.js v26.15.0 / npm 11.21.3. These results verify the current bounded fail-closed policy and its regression coverage only. They do not demonstrate that the current bounds accommodate the approved large or boundary deployment profiles; AC-15.7/.8 benchmarking and evidence-based limit selection remain tracked in issue #803.

### AC-16.1–AC-16.8 — mutation-target coverage and restore-as-new verification (24 December 2026)

Source review of `src/models/catalog/catalog.js` (Git blob `b3700afc7f5b05e199a98d7bff845a0a30ff707d`) confirms the restore plan covers the Books database and SQLite sidecars, pre-restore backup destination, attachment root and extracted attachment paths, ERP database and sidecars, and satellite database destinations and sidecars. Restore-overwrite builds the complete target set, audits it before closing the target context, repeats the audit after closure, validates the refreshed manifest, checks existing destinations for regular non-symlink object types, and uses exclusive creation for a previously absent safety-backup path. Promotion and restore backup destinations use exclusive creation/copy semantics.

Restore-as-new performs a complete DATA_DIR root audit before its first Catalog filesystem write when mandatory trust is enabled. It enumerates the new system directory, Books DB and sidecars, attachment root, ERP directory/database/sidecars, and each satellite database/sidecar as collision targets. Any pre-existing destination is rejected without deleting stale content. New directories are created one component at a time beneath directories present in the verified manifest or created by the current operation; new Books, attachment, ERP and satellite files use exclusive creation. Rollback tracks operation-created files and directories rather than recursively adopting or deleting pre-existing paths.

Regression coverage in `test/integration/catalog/catalog-backup-restore.test.js` (Git blob `53dbb4232162a0e5545f88799e41d52dcbd259bf`) includes a mandatory-trust backup/restore round trip covering Books data, attachment bytes and satellite DB data; restore-as-new root-audit failure preservation; stale destination collision preservation; restore-overwrite preflight failure preservation; post-close revalidation of the same target set; and pre-restore backup collision preservation. `test/integration/catalog/catalog-restore-path-preflight.test.js` (Git blob `1400e623eb2cd220f9fd211739dde709e2086ec4`) adds malicious attachment-path and module DB/sidecar symlink preflight regressions. Both test files and the Catalog implementation have identical Git blob SHAs at native macOS tested commit `1aa00f23bf96697dc9be9bee4673bc9c29adc4a0` and Linux CI snapshot `f44ebfeade90a086d24d0ce06e9cfe55405cd5ab`. Native macOS full-suite evidence: 1,038 tests, 1,007 passed, 0 failed, 31 skipped; macOS 27.2.1 / Node.js v26.15.0 / npm 11.21.3. Linux CI run [#51470072056](https://github.com/chrissherlock/entry/actions/runs/51470072056) passed all eight jobs on Ubuntu 24.04 / Node.js v26.13.1 (1,039 tests, 1,032 passed, 0 failed, 7 skipped; PDF, OCR, dependency audit and Playwright also passed).

AC-16.1–AC-16.8 are verified against the recorded source and test snapshots. AC-16.9 remains open: although the current source implements component-by-component recreation and object-type rechecks for restore-overwrite, a focused regression proving the post-removal directory-recreation behaviour and its failure preservation is still required. No general TOCTOU elimination is claimed.

**AC-16.9 regression authored (24 December 2026; execution pending):** Added `Issue #780 AC-16.9: restore-overwrite recreates removed attachment and satellite directories component-by-component` to `test/integration/catalog/catalog-backup-restore.test.js` (commit `0fc1ea1edae5daa9961413e0fa2a0921a7753e76`). The test creates a trusted backup containing a nested attachment and Leasing DB, removes the target attachment tree and optional satellite destination directory, performs restore-overwrite, and asserts nested attachment bytes, recreated attachment parents, recreated satellite DB/directory, and restrictive directory mode. No GitHub Actions run or local execution result is available yet; AC-16.9 remains IMPLEMENTED / UNVERIFIED until the focused test and relevant suite pass.

**AC-16.9 verification update (24 December 2026):** The focused restore-overwrite regression in `test/integration/catalog/catalog-backup-restore.test.js` passed on PR #801 HEAD `136eaeabf60360aa8cf1cea1a8aba44fabf1a8c7` (test blob `3fb8660a16be7319fc637485dcf02c6123a1118e`). User-run command: `node --test test/integration/catalog/catalog-backup-restore.test.js`; 7 tests, 7 passed, 0 failed, 0 skipped, 0 cancelled, 0 todo; 801.331292 ms. The focused case verifies nested attachment parent recreation and byte preservation after overwrite removes the old tree, plus recreation of the satellite directory/database and private directory mode. This is local test evidence; OS/runtime versions were not supplied and no new CI run is claimed. AC-16 is now 9/9 verified and its parent acceptance is complete.

### AC-17 — System deletion and tutorial reset review (24 December 2026)

Source review at PR #801 head `d2e8c186231daa0bc3ff265a8d76b4243c73c4da` confirms that `buildSystemCleanupPlan()` constructs a frozen operation plan containing the Books database and SQLite sidecars, system directory, optional ERP directory, all configured satellite database paths and shared satellite directory roots. The plan arrays and combined target set are frozen. The shared trust manifest is checked against the exact normalized target/optional sets and must cover every required target.

`deleteSystem()` builds and audits the plan, closes the tenant context and refreshes the trust manifest before beginning the Catalog transaction. Catalog rows are deleted only after both audits succeed; listeners and filesystem cleanup run later through `executeSystemCleanupPlan()` using that same plan. `resetTutorialSystems()` constructs and initially audits every tutorial plan, closes/refreshes every target, and only then begins deleting the first system. The executor removes only the selected system's satellite DB and sidecars, not the shared application directories or other tenants' module databases.

Focused integration regressions exist for initial preflight failure preservation, late tutorial preflight failure, exact manifest coverage, optional-target classification, post-close refresh failure preservation, all-target tutorial refresh ordering, successful cleanup and malformed inspector attestation. **These are source/test review findings only at this checkpoint: no test execution is claimed for the current code/test SHA.** AC-17 remains unverified pending focused execution, broader verification and evidence capture. This trust preflight does not implement durable cleanup jobs, retry/recovery, path-reuse fencing or generation claims; those remain with #656/#657/#659/#661/#783. Path-based revalidation narrows but does not eliminate TOCTOU races.

### AC-17 focused native macOS regression evidence (24 December 2026)

User-executed on exact branch HEAD `1e5f15a8e5183f003831171bfdeb401d7820f09f` after a successful fast-forward pull. Command: `node --test test/integration/catalog/system-cleanup.test.js`. Result: 14 tests, 14 passed, 0 failed, 0 skipped, 0 cancelled, 0 todo; 833.018667 ms. The run includes the AC-17 regression proving deletion of one system removes only its satellite DB while preserving another system's DB, WAL, shared directory and Catalog row. It also exercises initial preflight failure preservation, malformed/incomplete manifest rejection, post-close refresh failure preservation, multi-system tutorial preflight/refresh ordering, successful cleanup and malformed inspector attestation. User supplied macOS runtime/OS versions were not included, so no version details are asserted. This is focused native test evidence only; no full-suite or new CI pass is claimed.

AC-17.1.1, AC-17.1.2 and AC-17.2.1 are source-review verified. AC-17.2.2 and AC-17.3.1 through AC-17.3.3 are supported by the focused passing regression suite and source review. AC-17.4.2 documentation/dependency boundary is recorded here and in the global security program. AC-17.4.1 is verified by the user-confirmed local full CI pass on exact executable source/test SHA `1e5f15a8e5183f003831171bfdeb401d7820f09f`; full-suite totals and runtime-version strings were not supplied, so they are not inferred. The AC-17 parent is accepted (12/12 gates verified).


**AC-17.4.1 verification update (24 December 2026):** User confirms the local CI/full verification run passed on native macOS with the worktree at exact HEAD `1e5f15a8e5183f003831171bfdeb401d7820f09f`, matching `origin/fix/780-catalog-storage-trust-orchestration`. The focused cleanup suite on that same SHA passed 14/14 tests (0 failed, 0 skipped/cancelled/todo; 833.018667 ms). The full local CI pass is recorded as user-confirmed; its detailed full-suite totals, duration and OS/Node/npm version strings were not supplied in the confirmation and are not inferred. This is local macOS evidence, not GitHub Actions. The current PR #801 head is documentation-only after this executable source/test SHA. AC-17.4.1 is VERIFIED. Linux-native host-policy verification and the separately tracked lifecycle/generation-fencing work remain distinct. The path-based checks narrow but do not eliminate TOCTOU races.


**AC-17 parent acceptance (24 December 2026):** All implementation, failure-handling, regression and verification/documentation gates are verified. The immutable cleanup plan is reused across initial audit, post-close refresh and execution; deletion/reset preflight precedes Catalog-row mutation, notifications and filesystem cleanup; focused native macOS tests passed on exact source/test SHA `1e5f15a8e5183f003831171bfdeb401d7820f09f`. AC-17.1–AC-17.4 and AC-17 parent outcome are accepted. This does not claim durable cleanup/recovery, path-reuse blocking or generation fencing; those remain with #656/#657/#659/#661/#783. Path-based revalidation narrows but does not eliminate TOCTOU races.


### AC-18 — Tutorial reset (24 December 2026)

Tutorial reset constructs an immutable cleanup plan for every selected tutorial system and completes the initial trust preflight for every plan before closing any context. It then closes each target context and refreshes that plan's trust manifest while assembling the complete execution list. The full list must be prepared before the first system is deleted. A failure during either the initial preflight pass or the post-close refresh pass aborts before deletion begins, preserving all selected Catalog rows and their filesystem targets. The operation then executes the same plans and accepted manifests.

Regression coverage in `test/integration/catalog/system-cleanup.test.js` includes a late initial-preflight failure, a late post-close-refresh failure, and a successful two-system reset that asserts both systems and their Books databases still exist through the final refresh and are removed only after all four audits complete. The successful multi-system regression and the source comment clarifying per-target close/refresh ordering were added on PR #801; execution remains pending on the updated code/test head. AC-18 is therefore IMPLEMENTED / UNVERIFIED pending focused native macOS execution and applicable full verification. AC-17's previously recorded 14/14 run predates this additional regression and is not evidence that the new test passes. Durable cleanup/recovery, path-reuse blocking and generation fencing remain with #656/#657/#659/#661/#783. Path-based revalidation narrows but does not eliminate TOCTOU races.


**AC-18 focused native macOS verification (24 December 2026):** User pulled PR #801 through exact HEAD `ef988ee9c56988461b8d835eb03b997369a9abe9` and ran `node --test test/integration/catalog/system-cleanup.test.js`. All 15 tests passed; 0 failed, skipped, cancelled or todo; duration 919.328333 ms. This includes the successful two-system tutorial-reset regression, which confirms both systems and Books databases remain present through the final post-close trust refresh and are removed only after the full preflight/refresh sequence. The run verifies the expanded focused cleanup suite on the exact source/test SHA. Full-suite totals, duration and OS/Node/npm versions were not supplied and are not inferred; broader AC-18.4.1 verification remains open. This is native local macOS evidence, not GitHub Actions. No general TOCTOU elimination is claimed.


**AC-18 integrated CI verification (24 December 2026):** User confirmed that CI passed on exact commit `ef988ee9c56988461b8d835eb03b997369a9abe9`. This is the same executable source/test commit on which the expanded native macOS cleanup suite passed 15/15 (0 failed/skipped/cancelled/todo; 919.328333 ms). CI is recorded as user-confirmed for this exact commit; no workflow URL, job breakdown, or additional environment details were supplied, so none are inferred. Combined with the focused regression evidence and completed documentation, AC-18.4.1 and AC-18.4 are VERIFIED. The implementation's path-based revalidation narrows but does not eliminate TOCTOU exposure; durable cleanup, generation fencing and deletion-lifecycle guarantees remain owned by their linked workstreams.


### AC-19 — Restore-overwrite preflight and mutation ordering (24 December 2026)

The restore-overwrite path now constructs the complete restore target plan before mutation. The target set includes the Books database and SQLite sidecars, the generated pre-restore backup path, attachment root and extracted attachment destinations, ERP database and sidecars, and satellite database destinations and sidecars. The first trust audit runs before the target context is closed. An existing pre-restore backup destination is rejected. The target context is then closed and the same complete target set is audited again; the refreshed manifest must pass exact target/optional-set validation before the safety backup is created or any destination is replaced or removed. The backup uses exclusive copy semantics, and existing DB/sidecar objects are checked as regular non-symlink files immediately before replacement/removal.

Regression tests in `test/integration/catalog/catalog-backup-restore.test.js` cover (1) a failed initial preflight preserving the target Catalog row and database, avoiding listener invalidation and avoiding backup creation; (2) re-auditing the same complete target set after context closure; and (3) refusing an existing pre-restore backup path without changing target data. Current source blob: `2b18333bbb61f24155fe3241085528c1804f301a`; test blob: `3fb8660a16be7319fc637485dcf02c6123a1118e`. This is source/test review, not a current-head test result. The test file's blob matches the earlier AC-16 native macOS focused restore-suite run, but the current source blob has since changed; rerun `node --test test/integration/catalog/catalog-backup-restore.test.js` on the current branch head before accepting AC-19.1–AC-19.3. No current-head CI or native macOS pass is claimed. Path-based checks and post-close revalidation narrow but do not eliminate TOCTOU races.


### AC-20 — Destructive cleanup no-partial-mutation evidence (24 December 2026)

Catalog system deletion and tutorial reset build immutable cleanup plans and audit the complete target set before mutation. Deletion closes the tenant context and refreshes the same target manifest before the Catalog transaction, deletion notifications or filesystem removal. Tutorial reset prepares and refreshes every selected system's plan before executing the first deletion. Exact-manifest validation rejects missing required targets, duplicate/overlapping or out-of-plan entries, incorrect optional-target classification and unverified object-inspector results. These are path-based checks and revalidation: they narrow but do not eliminate TOCTOU races, and do not replace the separately tracked durable cleanup/recovery and generation-fencing workstreams.

Regression coverage in `test/integration/catalog/system-cleanup.test.js` includes late-target preflight rejection, incomplete and tampered manifests, post-close refresh failure, multi-system tutorial preflight/refresh ordering, successful all-target refresh before deletion, negative inspector attestation, and an outside-DATA_DIR sentinel. The sentinel test also asserts that every planned cleanup target is beneath DATA_DIR and that the sentinel bytes, Catalog row and Books database remain unchanged after the injected failure. The complete focused suite passed on native macOS at PR #801 executable source/test HEAD `122f33dc48f6b26729b5f0ce045c70a38cd6d801`: 16 tests, 16 passed, 0 failed/cancelled/skipped/todo; 960.588166 ms. This is focused native macOS evidence, not a claim of a new full-suite or Linux CI run.


### AC-21 — Exact cleanup plan and residual object-identity boundary (24 December 2026)

System deletion and tutorial reset execute only the paths held by the immutable cleanup plan. The plan freezes its target arrays; the mandatory-trust path validates the canonical, duplicate-free target and optional-target sets, requires exact target coverage, rejects missing required targets and out-of-plan/overlapping manifest entries, and requires frozen per-object records with valid scope/type. The same plan is audited before and after tenant-context closure. The refreshed manifest is passed to execution, where exact plan/manifest completeness is checked again before any cleanup path is used. Execution does not derive additional deletion paths from untrusted manifest data.

The manifest is a path-and-metadata snapshot, not a descriptor-relative capability: the implementation does not pin each inspected inode/file ID with an open descriptor through deletion. The accepted residual-risk rationale for the stated cross-UID threat model is the enforced permission boundary on every relevant ancestor, target and recursively removed descendant. The Linux policy rejects untrusted owners, other-writable objects, and group-writable objects unless complete local account/group enumeration proves the group is not shared with an untrusted UID; incomplete NSS/group data fails closed. The macOS policy rejects untrusted owners and other-writable objects, permits group mutation only for the explicitly trusted `admin`/`wheel` groups, and rejects untrusted named-user/group and `everyone` mutation ACEs, including inherited grants. With those checks intact, an ordinary untrusted UID should not have the directory-entry or object-write rights needed to replace or alter the audited cleanup targets between the post-close audit and path-based execution. The approved sticky temporary-directory ancestor exception is constrained to the documented system temporary ancestors and does not make DATA_DIR or a cleanup leaf writable by other users.

This is a threat-model argument based on the inspected ownership/mode/ACL state, not an atomic kernel guarantee. Root/privileged actors, the Entry process UID, trusted administrative principals, privilege escalation, external filesystem changes and same-UID compromise are outside this boundary. Path-based operations retain residual race exposure; no general TOCTOU elimination or stable object-identity binding is claimed. If the threat model expands to concurrent trusted/privileged actors or requires protection against same-UID compromise, descriptor-relative/no-follow operations and stable object identity must be reconsidered.

Regression coverage in `test/integration/catalog/system-cleanup.test.js` exercises exact target-set re-auditing before and after context closure, exact required/optional target classification, incomplete and tampered manifest rejection, post-close audit failure preservation, and successful multi-system reset only after all audits complete. Native macOS focused evidence on executable source/test HEAD `122f33dc48f6b26729b5f0ce045c70a38cd6d801`: 16/16 passed, 0 failed/cancelled/skipped/todo; 960.588166 ms. This evidence is focused native macOS testing, not a new full-suite or Linux CI result.


### AC-22 — Production startup and migration-opener trust ordering (24 December 2026)

The supported server entrypoint `src/index.js` sets restrictive process umask before runtime storage work, resolves the effective service identity, verifies/creates a missing DATA_DIR leaf only after its existing parent chain is checked, constructs the platform-aware storage auditor for the canonical root, and passes that auditor with `requireStorageTrust: true` into `openOrMigrateCatalog()`. Linux startup verifies real/effective UID consistency and resolves the primary service group before trust setup. The DATA_DIR helper does not recursively create unverified intermediate parents; the new leaf is created owner-only.

The exported migration opener independently enforces the production trust requirement at function entry, before directory creation, migration-state markers, snapshots, backups or other writes. Mandatory-trust mode requires an existing non-symlink canonical DATA_DIR and an auditor bound to that exact root, audits the complete existing DATA_DIR tree before reading legacy data or creating migration artifacts, validates the frozen root manifest, and strengthens umask to owner-only before migration writes. Missing-root, mismatched-auditor and unsafe-existing-root paths fail closed. The migration opener's non-mandatory compatibility path also strengthens umask before creating its DATA_DIR.

AC-22 source/test verification was executed as part of the user-run full native macOS suite at commit `1aa00f23bf96697dc9be9bee4673bc9c29adc4a0`: 1,038 tests across 11 suites; 1,007 passed, 0 failed, 31 skipped, 0 cancelled, 0 todo; 13,229.05175 ms; macOS 27.2.1, Node.js v26.15.0, npm 11.21.3. The AC-22-specific source and test blobs are byte-identical between that tested commit and the current #801 branch: `src/index.js` `4d2de057bebb6f6f523fffc71830e82edcbe503d`; `src/models/catalog/migrate-to-catalog.js` `5795df4dfab33ad160a9cbbfb04ebbc39fbe29b1`; `scripts/catalog-storage-trust.mjs` `c7ebe57983eaecb6dc7e902e95ed5c0170319eb4`; `test/scripts/catalog-storage-trust.test.js` `5b3547e5117a238b3c1e6badc7109f6e8bede128`; and `test/scripts/catalog-runtime-umask.test.js` `f8927c635aa1c95311aa7e7116ac20fa4b734f6d`. The tests cover Linux/macOS parent-verification ordering, owner-only DATA_DIR creation, failure leaving the leaf absent, production migration refusing a missing root, unsafe legacy-tree rejection before marker/snapshot/backup creation, exact auditor binding, root-manifest validation and owner-only migration umask. The exact full-suite run is at the earlier commit; no new full-suite run on the later #801 head is claimed. This verification does not establish native Linux service-manager behaviour or eliminate path-based TOCTOU races.


## Exact-manifest auditor and direct-factory verification — 24 December 2026

The user executed the focused native macOS Catalog trust and cleanup regression batch against PR #801 executable source/test HEAD `b3cf716f536b8a40e004be962dc00f5154d704d0`. The combined run reported 41 tests, 41 passed, 0 failed, 0 cancelled, 0 skipped and 0 todo (976.660417 ms). The batch includes the Catalog cleanup integration cases and the storage-trust auditor cases for exact target manifests, optional/missing leaves, normalized duplicates, ancestor/target/descendant scope, outside-root and symlink rejection, aggregate multi-root object budgets, target/depth bounds, explicit inspector attestation, and startup parent verification. It also exercises direct `createCatalog()` production-mode normalization, missing-root refusal, exact auditor-root binding and root-audit-before-storage-creation.

This is user-run native macOS focused evidence, not a full-suite or GitHub Actions CI result. The platform-specific Linux and macOS inspectors are not both validated as native host policies by this batch; mocked platform handoff tests do not substitute for native Linux verification. The existing defensive defaults (100,000 objects and depth 128) remain unvalidated capacity limits; deployment-scale benchmarking and evidence-based policy remain tracked separately under AC-15.7/.8 and issue #803. Path-based checks do not claim general TOCTOU elimination.


### 2026-12-24 — Native macOS Catalog destructive-operation integration verification

The user ran the combined Catalog integration batch on exact PR #801 HEAD `bf261745f03a6afa4c44e81a775e92f552b4ae79`:

```sh
node --test \
  test/integration/catalog/system-cleanup.test.js \
  test/integration/catalog/catalog-tutorial-reset.test.js \
  test/integration/catalog/catalog-backup-restore.test.js
```

Result: 24 tests, 24 passed, 0 failed, 0 cancelled, 0 skipped, 0 todo; 1,058.348458 ms. The run covered system cleanup and tutorial reset, including complete preflight before mutation, outside-root sentinel preservation, failed post-close refresh, all-targets-before-first-delete ordering, exact/optional manifest enforcement and preservation of unrelated business systems. Backup/restore coverage included round-trip DB/attachments, restore-as-new root-preflight and stale-destination preservation, restore-overwrite preflight preservation, post-close exact-manifest revalidation, pre-restore backup collision preservation, and component-by-component recreation of removed attachment/satellite directories. The standalone tutorial-reset suite also verified that only tutorial databases are removed and real business systems are preserved.

This is focused user-run native macOS evidence on the exact branch HEAD above; it is not a full `npm test` run, GitHub Actions CI, or native Linux host-policy verification. Path-based revalidation narrows the preflight-to-mutation interval but does not eliminate general TOCTOU races. Durable cleanup/recovery, deletion-intent and generation/path-reuse fencing remain with their separately tracked dependency issues.


### 2026-12-24 — Full Linux GitHub Actions CI on PR #801

The complete repository CI workflow passed on GitHub-hosted Linux runners against the exact PR #801 executable and documentation snapshot `db826c8248d59375a42f813d6f9d95e9b0f7c5c4`. Workflow run: [CI #51481502709](https://github.com/chrissherlock/entry/actions/runs/51481502709). Event: `push`; workflow: `.github/workflows/ci.yml`; conclusion: `success`; all eight jobs completed successfully.

The four Node.js test shards reported 1,043 tests total: 1,036 passed, 0 failed and 7 skipped (shard totals: 234/234 passed; 255 passed + 3 skipped; 260 passed + 1 skipped; 287 passed + 3 skipped). Playwright browser acceptance smoke tests passed. Tesseract receipt OCR integration passed (2 tests); PDF receipt text extraction integration passed (1 test). Dependency security audit passed and reported 0 vulnerabilities. The workflow's eight jobs were: Node.js shards 1/4 through 4/4, Playwright browser acceptance smoke tests, Tesseract receipt OCR integration, PDF receipt text extraction integration, and Dependency security audit.

This is hosted Linux CI evidence for the repository's CI workflow and exact tested commit; it is not a native macOS run, and it does not prove native Linux service-manager behaviour or eliminate filesystem TOCTOU races. The 7 skipped Node tests remain skipped as configured/reported by the test runner; no failures were reported.


### 2026-12-24 — Final documented PR-head CI rerun

After the CI result above was documented, the final PR #801 head `83bd9b0f70ced4db1ec41f1cad5fb438392b68a4` was independently tested by full hosted Linux workflow [#51481697508](https://github.com/chrissherlock/entry/actions/runs/51481697508). All eight jobs succeeded. Four Node.js shards: 1,043 tests, 1,036 passed, 0 failed, 7 skipped (234/234; 255/258 with 3 skipped; 260/261 with 1 skipped; 287/290 with 3 skipped). Playwright: 6 passed. Tesseract OCR: 2 passed. PDF extraction: 1 passed. Dependency security audit: 0 vulnerabilities. The final CI run was triggered against the exact then-current PR head; subsequent changes to these documents are documentation-only and do not alter executable source or tests.


### 2026-12-24 — Native macOS Catalog integration verification

The user executed the following focused integration batch on native macOS in worktree `entry-macos-trust-test-latest`, branch `fix/780-catalog-storage-trust-orchestration`, against executable/test HEAD `bf261745f03a6afa4c44e81a775e92f552b4ae79`:

```sh
node --test \
  test/integration/catalog/catalog-backup-restore.test.js \
  test/integration/catalog/catalog-tutorial-reset.test.js \
  test/integration/catalog/system-cleanup.test.js
```

Result: 24 tests, 24 passed, 0 failed, 0 cancelled, 0 skipped, 0 todo; 1,058.348458 ms. Coverage included backup/restore round-trip and failure preservation, stale/colliding restore destinations, exact manifest revalidation after target close, tutorial-only reset and real-system preservation, complete multi-target cleanup preflight before mutation, outside-root sentinel preservation, post-close refresh failure, and shared satellite-directory preservation. The native macOS environment was identified by the user's macOS terminal session; the same session's reported runtime was macOS 27.2.1, Node.js v26.15.0 and npm 11.21.3.

A separate focused native macOS trust/auditor regression batch at executable/test HEAD `b3cf716f536b8a40e004be962dc00f5154d704d0` reported 41/41 passed (0 failed/cancelled/skipped/todo; 976.660417 ms), covering exact target manifests, optional/missing leaves, normalized duplicates, scope boundaries, outside-root and symlink rejection, aggregate object budgets, depth bounds, inspector attestation, startup parent verification and direct-factory production guards.

The current PR #801 head is later than the tested executable snapshots only because of documentation commits: comparing `bf261745f03a6afa4c44e81a775e92f552b4ae79` to the current head shows changes only to `devdocs/security/catalog-storage-hardening.md` and `devdocs/security/security-hardening-program.md`; no source or test files changed. This is native macOS evidence and is separate from the hosted Linux CI runs. It does not establish native Linux service-manager behaviour or eliminate filesystem TOCTOU races.


### 2026-12-24 — AC-30 new-system destination assurance

Reviewed `createSystem()` and its storage helpers in `src/models/catalog/catalog.js` (final tested blob recorded by commit `f4fff85888b71a4aebe1fe8fe13b124d449ac212`). Before creating tenant storage, the operation inventories the Books DB and sidecars, ERP DB and sidecars, system and attachment directories, and initially provisioned satellite DBs/sidecars/directories; performs mandatory complete DATA_DIR trust audit; refuses existing target paths; creates directory components individually beneath verified parents; reserves Books/ERP DBs with exclusive `wx` creation; and rolls back only tracked operation-created files and directories.

The first added collision regression exposed a gap: `generateUniqueSlug()` silently skipped a stale Books DB and selected a suffixed slug, rather than letting the destination preflight reject the requested path. The implementation was corrected so slug generation checks Catalog registrations only; filesystem collisions are rejected by `preflightNewSystemDestinations()`. The added regression now proves both stale Books DB and WAL-sidecar collisions fail closed and preserve the operator-owned bytes. A second added regression forces a late Books initialization failure after destination creation, then verifies the attempt-owned Books/ERP paths are removed while a pre-existing operator-owned file in the shared satellite directory survives.

Full hosted Linux CI passed on exact PR #801 source/test commit `b56d8afa780406875db32aa556a602dbe8688937`: [workflow run #51482436784](https://github.com/chrissherlock/entry/actions/runs/51482436784). All eight jobs succeeded. Node.js shards: 1,045 tests total, 1,038 passed, 0 failed, 7 skipped (289/292 with 3 skipped; 255/258 with 3 skipped; 260/261 with 1 skipped; 234/234). Playwright: 6 passed. Tesseract OCR: 2 passed. PDF extraction: 1 passed. Dependency audit: 0 vulnerabilities. The new collision and late-failure rollback tests both passed in shard 1. The earlier run [#51482236165](https://github.com/chrissherlock/entry/actions/runs/51482236165) failed on the first collision test and directly identified the slug-selection issue fixed before the successful rerun.


### 2026-12-24 — AC-31 full-data clone destination assurance

Full-unmasked clone now inventories the complete nested attachment source tree and corresponding destination paths before the first clone write. Inventory uses lstat-based classification and rejects symlinks and unsupported filesystem objects; all nested target directories and files are included in destination collision preflight. Directories are created beneath verified parents, Books is copied with exclusive destination semantics, ERP is reserved with `wx`, and attachment files are copied with `COPYFILE_EXCL`. Source directory and file objects are revalidated before their target creation/copy. Clone rollback removes only files/directories explicitly recorded as created by the clone; it does not infer ownership from a sidecar merely existing after failure.

Regression coverage includes root-audit refusal before clone writes, stale destination sentinel preservation, successful de-identified and full-unmasked clones, nested attachment copy, file/directory/nested symlink refusal, and a forced attachment-copy failure after Books/ERP/target directory creation. That failure regression also creates a concurrent operator-owned Books WAL sidecar after preflight and proves rollback preserves it, the shared operator sentinel, and the source system while removing clone-owned paths.

Full hosted Linux CI [#51483237108](https://github.com/chrissherlock/entry/actions/runs/51483237108) passed against exact source/test commit `26ce54702a047cd257cb5d8a34321b775f4f27fe`: all eight jobs succeeded; Node.js shards 1–4, 1,046 tests (1,039 passed, 0 failed, 7 skipped); Playwright 6/6; Tesseract OCR 2/2; PDF extraction 1/1; dependency audit 0 vulnerabilities. The forced rollback regression passed in shard 1. Source blob `e7778504e0f3cfffda3adb7f523842c9b5a94c67`; attachment security test blob `f56a69a39b21f0f9cdd2535721600f445279db13`. The run also validates the previously added symlink and nested attachment tests.


### 2026-12-24 — AC-34 direct satellite provisioning assurance

Direct `provisionErpModules()` now audits the complete DATA_DIR before lazy context acquisition or module openers, validates existing Books/ERP/requested satellite DBs and SQLite sidecars as regular non-symlink files, creates missing directories beneath verified parents, and reserves missing ERP/satellite DBs with exclusive `wx` semantics. On failure it closes a context opened by the operation and removes only explicitly tracked database reservations and empty directories. It no longer infers sidecar ownership from post-preflight existence: a sidecar that appears concurrently is preserved rather than treated as operation-owned.

Regression coverage includes audit-before-open ordering; missing Books refusal; partial-preflight rollback; exclusive satellite DB creation; repeat provisioning preserving a business record; invalid existing Books DB directory, ERP DB symlink, satellite DB directory and Books WAL symlink rejection; and a forced opener failure after reservation where a concurrent operator-owned WAL sidecar appears after preflight. The failure test proves the reserved DB is removed while the external sidecar and its non-empty parent directory survive.

Full hosted Linux CI [#51483870699](https://github.com/chrissherlock/entry/actions/runs/51483870699) passed on source/test commit `ad8502c9f7a18c4f31b9caccd7485edf2fa66941`: all eight jobs succeeded; four Node shards, 1,048 tests (1,041 passed, 0 failed, 7 skipped); Playwright 6/6; Tesseract OCR 2/2; PDF extraction 1/1; dependency audit 0 vulnerabilities. The new existing-object matrix and concurrent-sidecar rollback regressions passed in shard 1. Source blob `7f190ede4f8416df911128f918b0e9c3e5fa1494`; test blob `70af056db44c7e30f536c11d8c1d7f133f21e050`.


### 2026-12-24 — AC-34 direct satellite provisioning verification

Source `src/models/catalog/catalog.js` blob `7f190ede4f8416df911128f918b0e9c3e5fa1494` audits complete DATA_DIR before lazy context acquisition/module openers, validates existing Books/ERP/satellite DBs and SQLite sidecars as regular non-symlink files, exclusively reserves missing ERP/satellite DBs, and creates directories beneath verified parents. Failure rollback closes an operation-created context and removes only explicitly tracked DB reservations and directories; it does not infer sidecar ownership from post-preflight existence.

Regression file `test/integration/catalog/catalog-new-system-clone-trust.test.js` blob `70af056db44c7e30f536c11d8c1d7f133f21e050` covers root-audit ordering, missing Books refusal, partial-preflight rollback, exclusive satellite DB creation, repeat provisioning with existing business data, invalid Books/ERP/satellite/sidecar object rejection, and an opener failure after preflight with a concurrently created operator-owned WAL sidecar. The final test proves the reserved DB is removed while the external sidecar and its non-empty parent directory survive.

Full hosted Linux CI [#51483870699](https://github.com/chrissherlock/entry/actions/runs/51483870699) passed on source/test commit `ad8502c9f7a18c4f31b9caccd7485edf2fa66941`: all eight jobs; 1,048 Node tests (1,041 passed, 0 failed, 7 skipped); Playwright 6/6; Tesseract OCR 2/2; PDF extraction 1/1; dependency audit 0 vulnerabilities. The new existing-object and concurrent-sidecar rollback regressions passed in shard 1.


### 2026-12-24 — AC-35 backup artifact and first-run token assurance

Promotion backups are written beneath the Catalog backups directory only after a complete DATA_DIR trust audit and verified non-symlink parent check; `writeNewCatalogFile()` rejects pre-existing destinations and uses exclusive `wx` creation with mode `0600`, removing only a file created by a failed write. Restore-overwrite includes the pre-restore Books DB backup path in its complete trust/destination plan, rejects collisions before closing the target context, repeats trust validation after close, and copies the safety backup with `COPYFILE_EXCL`. Catalog startup creates `systems/` and `backups/` component-by-component beneath the factory root trust manifest. First-run setup-token creation uses the same audited exclusive owner-only writer. Setup completion captures DATA_DIR/token device and inode, token mode/owner/group and SHA-256 digest before the transaction, then rechecks identity and content before unlinking only that exact regular token file.

Regression coverage includes promotion backup collision sentinel preservation and successful DEV→TEST→PROD backups, with explicit mode-`0600` assertions; restore-overwrite backup collision preservation and successful restore/backup round-trip; pre-existing setup-token collision refusal; mandatory-trust token creation with complete root audit and mode `0600`; and replacement of the setup-token path with a symlink, proving neither link nor external sentinel is unlinked.

Full hosted Linux CI [#51484500035](https://github.com/chrissherlock/entry/actions/runs/51484500035) passed on source/test commit `07302f9a9e585650fc184e3ae109aff5f3555c36`: all eight jobs succeeded; Node.js shards 1–4, 1,049 tests (1,042 passed, 0 failed, 7 skipped); Playwright 6/6; Tesseract OCR 2/2; PDF extraction 1/1; dependency audit 0 vulnerabilities. Promotion backup, restore-overwrite collision, token collision, private token creation and symlink-replacement regressions all passed. Relevant test blobs: promotion `a63062629ef370e62c9ac96474f890c5ca6d4bc9`; setup/trust `3b9178a30aeacc463961f1b28b455a430e08fcaa`; restore `3fb8660a16be7319fc637485dcf02c6123a1118e`.


### 2026-12-24 — AC-24 Linux policy and traversal verification

Linux trust inspector source `scripts/verify-linux-data-path-trust.mjs` (blob `ce68ea9eef6d33b83a9a3c9d9722cd1cdcb9cdd4`) and policy tests `test/scripts/verify-linux-data-path-trust.test.js` (blob `3fba0d8faab77be463cf339e6191b5732170d6bf`) cover real filesystem ownership/mode checks plus ACL-output policy parsing: untrusted UID/GID sharing, named and default ACL write grants, malformed/incomplete/duplicate ACL output, missing `getfacl`, and sticky-ancestor boundaries. Shared target and recursive auditors cover complete nested traversal, required/optional missing leaves, normalized duplicates, symlink/special-object rejection, enumeration failure and depth/object-budget cutoffs. Runtime-umask child-process tests verify private directory/file modes under inherited umask `000`.

Full hosted Linux CI [#51484500035](https://github.com/chrissherlock/entry/actions/runs/51484500035) passed against source/test commit `07302f9a9e585650fc184e3ae109aff5f3555c36` on GitHub-hosted Ubuntu 24.04: all eight jobs; Node.js shards 1–4, 1,049 tests (1,042 passed, 0 failed, 7 skipped); Playwright 6/6; OCR 2/2; PDF 1/1; dependency audit 0 vulnerabilities. Logs explicitly show Linux private-path/ACL policy tests, nested traversal, symlink and special-object rejection, traversal failure/bounds, and inherited-umask regressions passing. ACL parser tests use deterministic getfacl output fixtures; this CI result does not claim a separate setfacl-based mutation test of the host filesystem.

### 2026-12-24 — AC-25 native macOS policy and ACL verification

macOS trust inspector source `scripts/verify-macos-data-path-trust.mjs` (blob `8fba973651d7a4233a8be35b7a6f37bdf3eddbde`) and tests `test/scripts/verify-macos-data-path-trust.test.js` (blob `3177000b514d44d954156ea92ec37b8732f034b3`) were unchanged between the native tested SHA `1aa00f23bf96697dc9be9bee4673bc9c29adc4a0` and the current PR source/test branch. The suite includes real `chmod +a` ACL ACE tests for directory mutation rights, regular-file write ACEs and inherited file-write ACEs, alongside POSIX ownership/mode, group membership, missing/optional leaf, symlink/non-directory ancestor, and malformed/unparseable ACL cases. Shared target/descendant and runtime-umask tests in the same native full-suite snapshot were also unchanged.

The user ran the full `npm test` suite on native macOS 27.2.1, Node.js v26.15.0 and npm 11.21.3 at exact HEAD `1aa00f23bf96697dc9be9bee4673bc9c29adc4a0`: 1,038 tests across 11 suites; 1,007 passed, 0 failed, 31 skipped, 0 cancelled, 0 todo; 13,229.05175 ms. The three native ACL ACE tests are gated to run on Darwin and were included in that passing full-suite execution. The native run is distinct from hosted Linux CI; it does not establish Linux host ACL enforcement. The later recursive-descendant test file gained a separate attestation regression after this macOS snapshot; that later test is covered by the hosted Linux CI run, not claimed as part of this native macOS run.

## 23. Generation-bound Catalog provisioning — 24 December 2026

PR #792 integrates the durable path-generation registry with Catalog create, clone, restore-as-new, direct registration and lazy module provisioning. The complete target manifest is acquired before filesystem mutation and is bound to immutable system/module identities. The database schema enforces generation/identity consistency; request idempotency is HMAC-bound to canonical request fingerprints. Failed initial provisioning is operation-scoped and releases claims only after complete cleanup verification; ambiguous states remain blocked for manual repair.

Verification: exact tested head `27fc946605ea51f0c3b5e84250d6c86d26336737`; CI #51503226004 passed 8/8 jobs and profiling #51503226099 passed. Focused local provisioning/reservation/inventory suites passed 27/27. Merge commit `0d9e5699c507e111265fcf21e5a59e0ec4cac73a`.

Residual ownership: #783 implements cleanup/restore-overwrite fencing; #805 expands fault injection to every filesystem mutation boundary and process-kill/restart points. Existing #672/#673 threat boundaries remain: cross-UID protection under the supported deployment model is not a claim of generic TOCTOU or same-UID/privileged-actor resistance. No legacy paths were migrated or rewritten.


## 24. Durable Catalog deletion-intent boundary — 25 December 2026

The #661 implementation changes the request-side lifecycle for ordinary system deletion and tutorial factory reset. This section supersedes earlier descriptions in this document that imply these request paths remove tenant files synchronously.

- The request builds the complete immutable #660 generation cleanup plan and performs the storage-trust preflight and refresh for every selected target inside one BEGIN IMMEDIATE transaction, before the first Catalog mutation.
- It validates the authenticated actor and exact selector again under the transaction. Tutorial self-service remains bound to the authenticated active tutorial system; Catalog Administrator batch reset rechecks the complete selected tutorial set. Archived targets require explicit confirmation/inclusion.
- Each target's transaction moves its #660 generation and claims to cleanup_pending, deletes only the operational systems / erp_modules registrations, tombstones the #648 ERP/module identities, records a target-specific audit event, and creates a durable PENDING #656 cleanup job with an immutable, path-free manifest and initial per-claim progress.
- The operation row stores a principal-scoped Idempotency-Key hash, a canonical fingerprint over the operation kind and stable target identity set, and the exact selector/target binding. Replaying the same key and selector returns the committed operation; reuse with a different selector is rejected.
- The transaction is all-or-nothing across the operation row, path transition, operational rows, identity tombstones, audit event, job, manifest and initial progress. A failure at any point rolls back all Catalog writes.
- Only after commit does the request close tenant contexts and notify deletion listeners. Listener or optional worker-wakeup failures are logged; the PENDING job remains durable and discoverable.
- **The request does not remove Books, ERP, attachments or satellite files.** Physical cleanup belongs to the #656 worker. Until that worker claims and completes a job, the generation remains cleanup_pending and its files remain present. Unsafe targets must be quarantined by that worker rather than removed by the request.
- The #648 identity-registry migration remains an explicit operator action. Catalog startup can proceed before it is applied, but deletion-intent commits fail closed until both identity registry tables are present. No real Catalog migration was run as part of this implementation.

### Bounded tutorial-reset batches — 25 December 2026

The integrated #655 lifecycle contract sets a fixed maximum of **16 eligible Tutorial Systems** for one explicit Catalog Administrator `allTutorials` request.

- The limit applies only to the all-tutorials selector. Explicit single-system administrator reset and the one-system tutorial self-service path are unchanged.
- The selected set is never truncated or split into partial commits. A request above the limit fails closed before per-target cleanup-plan construction, storage-trust preflight or deletion-intent writes, with stable error code `TUTORIAL_RESET_BATCH_TOO_LARGE`.
- The same maximum and complete-set identity are rechecked inside the shared write transaction. A concurrent change cannot cause a larger or partial batch to commit.
- The value is fixed in code, not controlled by request input or an environment setting. Sixteen is a conservative administrative resource/transaction bound, not a measured throughput or deployment-capacity claim. It keeps the selected-ID SQL parameter list well below SQLite's long-standing 999-variable default.
- [#857](https://github.com/chrissherlock/entry/issues/857) owns enforcement and boundary regressions. Until that issue's PR is merged, the policy is accepted at the contract level but is not present in the main-branch implementation.

The #661 implementation was merged in [PR #856](https://github.com/chrissherlock/entry/pull/856) as `108776b19c27d4ded3156524262d1bd36bfa7bc9`; exact-head CI and profiling passed. No real Catalog migration or tenant filesystem deletion was performed.
