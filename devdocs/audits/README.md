# Audit reports

This directory contains dated, evidence-based audit reports for Entry.

## Organisation

- Create one directory per audit/report date: `YYYY-MM-DD/`.
- Keep each report in Markdown (`.md`) and identify its scope in the filename.
- Record every reviewed area, including areas where no defect was found.
- Link each finding to its GitHub issue.
- Track remediation separately from discovery: add the fixing PR and relevant commit(s) only after implementation work exists. Do not treat the audit branch or an unrelated PR as a fix.
- When an audit continues over multiple batches, update the same dated report and append a dated/batch-stamped review log rather than creating a disconnected report for every batch.
- Record the branch/commit that was audited, the review method, and whether tests were run. A report must not imply that an issue is fixed merely because it has been filed or discussed.

## Audit standard

- [Entry application code-audit specification](audit-methodology-and-specification.md) — whole-application scope, review methodology, evidence standards, issue workflow and reporting requirements.

## Reports

- [2026-12-23 — Catalog audit subsystem](2026-12-23/catalog-audit-report.md)
