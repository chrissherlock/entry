@AGENTS.md

For issue work, keep one independently testable behaviour per acceptance criterion. Use the dependency graph to run independent unblocked gates in parallel; serialize only genuine dependencies or shared-resource conflicts. Follow exact-head CI and per-gate evidence rules in AGENTS.md and the canonical issue-tracking standard.

Per-gate live issue-text evidence update (mandatory): Update the live GitHub issue body after each verified acceptance gate. Record a concise explanation of what changed and the executed evidence under that gate's own completed-work/evidence item, not only in the gate-evidence table. Tick the gate checkbox, progress row, current status and update log in the same edit. Re-fetch and confirm the saved evidence before starting the next gate. Do not defer gate explanations until closure.

AC-00 governance gate (mandatory): Whenever an issue contains AC-00, tick it and record its completed-work/evidence item as soon as the progress dashboard and AC-00 contract are in place. Include AC-00 in the same live issue edit as the first verified gate or dashboard verification. AC-00 remains excluded from the meter but must never remain unchecked at completion.
