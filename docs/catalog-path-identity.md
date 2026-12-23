# Catalog path identity contract

Catalog path reservations use a single shared lexical identity contract from
\`src/security/file-hardening.js\`. Do not derive reservation keys with
\`path.normalize()\`, SQLite \`LOWER()\`, locale-sensitive casing, raw string
prefixes, or a second caller-specific resolver.

## Canonical relative paths

\`canonicalizeCatalogRelativePath(value)\` accepts a non-empty relative path
and returns an NFC display path, a deterministic comparison path, its
components, and component depth.

- Both slash and backslash are accepted as separators and canonical output
  uses forward slashes.
- Absolute, drive-qualified, UNC, ADS/colon, empty-component, dot and
  dot-dot paths are rejected.
- Ill-formed UTF-16, NUL, control/format characters, Windows-invalid filename
  characters, and compatibility-normalized separators are rejected.
- Display components use Unicode NFC. Comparison components use NFKC followed
  by locale-independent Unicode upper/lower expansion and NFKC again. This is
  deliberately conservative and can treat some names as equivalent even on a
  filesystem that would distinguish them.
- Windows reserved device stems (including COM/LPT superscript digit aliases)
  and components ending in a dot or space are rejected on every platform.

The canonicalizer is a namespace identity function. It does not inspect the
filesystem and does not provide same-UID or privileged-actor TOCTOU protection.

## Keyed fingerprints

\`deriveCatalogPathFingerprints(value, secret)\` canonicalizes the input itself
and derives HMAC-SHA-256 fingerprints using the Catalog's stable 32-byte
\`path_claim_hmac_secret\`.

It returns the canonical display path, a full-path comparison key, component
depth, and one HMAC fingerprint for every non-empty component prefix. The
last prefix fingerprint is the full-path key. That invariant supports
ancestor/descendant comparisons without storing raw tombstone paths.

Callers must pass the raw relative path and Catalog-held secret to this
helper. They must not supply comparison keys, prefix fingerprints, or
pre-canonicalized path identity as authority. The secret is separate from the
package-signing secret, must survive Catalog backup/restore, and must never be
silently regenerated if existing claims depend on it. Missing or invalid key
material is a fail-closed condition.

This contract intentionally does not perform filesystem mutation, path
allocation, reservation state transitions, or cleanup. Those belong to the
Catalog reservation API and its callers.
