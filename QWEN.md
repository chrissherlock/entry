@AGENTS.md

For issue work, keep one independently testable behaviour per acceptance criterion. Use the dependency graph to run independent unblocked gates in parallel; serialize only genuine dependencies or shared-resource conflicts. Follow exact-head CI and per-gate evidence rules in AGENTS.md and the canonical issue-tracking standard.

Per-gate live issue-text evidence update (mandatory): Update the live GitHub issue body after each verified acceptance gate. Record a concise explanation of what changed and the executed evidence under that acceptance gate. Tick the gate checkbox, progress row, current status and update log in the same edit. Re-fetch and confirm the saved evidence before starting the next gate. Do not defer gate explanations until closure.
