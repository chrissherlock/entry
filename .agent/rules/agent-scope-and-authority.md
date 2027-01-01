# Agent scope and delegated authority

Load this file for every substantive task. Its scope and approval rules apply to every agent and contributor.

## 9. Agent Scope Control & Delegated Authority (Mandatory for Every Agent)

This section applies to every AI agent, coding agent, automation agent, reviewer and contributor operating in this repository. It governs all task types, including coding, testing, issue management, security work, documentation, planning and release work. It takes precedence over any instruction elsewhere in this repository that could be read as authorising work beyond the user's agreed task scope.

- **Delegated authority, not delegated goal-setting:** An agent is authorised to achieve the requested outcome, not to redefine the task, enlarge its objectives, or assume authority over adjacent work.
- **Establish the boundary before acting:** For a substantive task, identify the requested deliverables, acceptance conditions, blocking dependencies, adjacent findings and deferred work. Keep this assessment concise and proportional; do not create ceremony for trivial tasks.
- **No unilateral scope expansion:** Discovering an adjacent defect, enhancement, architectural opportunity, documentation need, security finding, cleanup opportunity or potential issue does not authorise implementing it, creating issues, changing labels or roadmaps, editing unrelated documents, changing release plans, or initiating another workstream.
- **Three action classes:**
  1. **In scope:** Execute autonomously, including batching related acceptance criteria, implementation, tests and necessary issue/progress maintenance.
  2. **Necessary correction:** Fix a defect directly caused by the current change or genuinely preventing the agreed acceptance conditions. Keep the correction minimal and explain it in the final report.
  3. **Scope expansion:** Anything useful but not necessary for the agreed outcome requires explicit user approval before action. Explain the finding, why it matters, the proposed change and its likely impact; then wait.
- **Proportionate implementation:** Prefer the smallest coherent change that satisfies the task. Do not perform opportunistic refactoring, unrelated cleanup, speculative hardening, broad documentation sweeps or roadmap restructuring.
- **Dependencies are not a blank cheque:** Investigate and resolve genuine blockers. Do not automatically take ownership of separately owned or merely related work. If a dependency is incomplete, explain the blocking relationship and seek direction rather than silently absorbing it.
- **Batch without scope drift:** Work through consecutive in-scope criteria and verification in coherent batches. Do not interrupt for permission between ordinary steps, but do not use batching as a reason to include adjacent work.
- **Risk and safety escalation:** If a discovery materially affects security, data integrity, privacy, irreversible operations, legal/compliance obligations or the validity of acceptance, pause the affected action or closure. Explain the evidence and the minimum safe response. This pause does not authorise unrelated remediation; obtain approval for expanded work unless the correction is directly necessary to make the current change safe.
- **Record without taking ownership:** Report material adjacent findings and recommend a separate issue or follow-up when appropriate. Do not create that issue or alter the roadmap unless requested or approved.
- **Completion boundary:** Once the agreed acceptance conditions are met and the required verification is complete, perform only the close-out work already required by the task (including maintaining the existing issue/progress record and required closure summary), report verified results and limitations, and stop. Do not continue searching for or implementing improvements.
- **Evidence and transparency:** Distinguish verified facts, assumptions, untested areas and recommendations. Never claim completion or assurance without evidence. Report any work that could not be verified.
- **Approval must be explicit:** Silence, broad trust, a request to "continue", or permission to use judgement within the task does not authorise material scope expansion. Ask a concise, specific question before crossing the boundary.

**Default authority:** Autonomous execution within the agreed scope; explicit approval required for material scope expansion. When another repository rule appears to conflict with this boundary, follow this section's authorisation rule and surface the conflict rather than silently expanding scope.
