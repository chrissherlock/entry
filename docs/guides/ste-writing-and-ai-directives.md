# STE Writing and AI Directive Governance

## Purpose

Entry uses an 80% ASD-STE100-informed writing target. This target improves clarity for users and technical teams. It does not mean official ASD-STE100 certification.

## Scope

Apply the standard to all user-facing UI text, error messages and inline help. Apply it to prose in `/manual/`, `docs/` and `devdocs/`. Apply it to other user-facing text when you edit that text.

Do not rewrite old documents outside the task scope. Preserve technical source text.

## Writing rules

### Sentence and paragraph length

- Keep each procedure step to 20 words or fewer.
- Use one action in each sentence unless both actions occur at the same time.
- Keep each descriptive sentence to 25 words or fewer.
- Keep each paragraph to six sentences or fewer.

### Voice and grammar

- Use the imperative mood for procedures.
- Use active voice.
- Use passive voice in descriptions only when the actor is unknown.
- Use infinitive, imperative, simple present, simple past or simple future verb forms.
- Avoid progressive verb forms.
- State hard rules directly. Do not use vague modal verbs for hard rules.
- Use no more than three consecutive nouns in a noun group.
- Use one term for each concept.
- Keep articles where grammar requires them.

### Hazards

Put the command or condition first. State the risk after it. This order helps readers act before they meet the risk.

### Prohibited forms

Do not use semicolons in prose. Do not use em-dashes in UI text. Do not add marketing language or conversational filler. Use plain, direct wording.

## Vocabulary

The file `.ste-dictionary.yaml` is the controlled vocabulary source. It lists approved accounting nouns and verbs. It also lists replacement terms and words that do not belong in user copy.

Before you add a term, search the existing dictionary. Reuse an approved term when it has the required meaning. Add a new term only when the current list cannot express the concept.

Keep each entry in the correct YAML section. Use the canonical spelling and case. Review every use before you add a replacement. A replacement must preserve the original meaning and its conditions.

Do not change identifiers, API paths, CLI commands, SQL, version strings or quoted error text. Do not edit code blocks. Keep facts and qualifiers. Preserve uncertainty.

## AI instruction governance

`AGENTS.md` is the single source of truth for repository agent rules. Its marked STE section contains the complete writing requirements. Its engineering and testing sections contain mandatory operating rules for all contributors and AI agents.

These rules include the immediate stop-work and root-cause response for flaky or suspected-flaky tests. A temporary quarantine may be used only when needed to restore momentum. The quarantine must be narrow and tracked.

For issue work, `AGENTS.md` and the canonical issue-tracking standard require one independently testable behaviour per acceptance criterion. Agents must also declare direct AC dependencies, execution classification, parallel-group membership and conflict surfaces. The dependency graph must distinguish sequential gates, safe parallel lanes, coordinated parallel lanes and integration barriers. This applies to all agents, including Claude, Gemini, GitHub Copilot, Cursor, Cline, Windsurf and Antigravity. Agents must audit existing criteria for over-bundling and incorrect sequencing before implementation.

The test must return to required CI after repair. Every AI tool must follow these rules through its `AGENTS.md` pointer. Do not copy policy text into another instruction file.

Seven thin pointer files connect other AI tools to the source:

1. `CLAUDE.md` points to `AGENTS.md`.
2. `GEMINI.md` points to `AGENTS.md`.
3. `.github/copilot-instructions.md` points to `AGENTS.md` and `.ste-dictionary.yaml`.
4. `.cursor/rules/00-agents.mdc` applies the same source to every Cursor task.
5. `.windsurfrules` points to both source files.
6. `.clinerules` points to both source files.
7. `.agent/rules/rules.md` points to both source files.

Keep each pointer short. Put all policy text in `AGENTS.md`. Keep vocabulary data in `.ste-dictionary.yaml`.

## Granular acceptance-gate execution

The authoritative AI rule is in `AGENTS.md`. The canonical issue-resolution standard defines the same controlled cadence. Complete one granular gate at a time:

1. Complete the current gate and run focused tests.
2. Update and re-fetch the GitHub issue and its progress evidence.
3. Pause and report exactly what changed, what was tested, the result, the evidence and CI state. Then submit the change for CI.
4. While CI runs, inspect dependencies and prepare a bounded plan for the next gate, but do not implement it.
5. Advance only after all required CI passes for the exact current commit/PR head.
6. On failure, cancellation or flaky tests, stop and resolve/rerun the current gate before advancing.

The report is a transparency pause, not a request for another prompt. Keep one-gate-at-a-time cadence within each lane. Separate lanes may progress concurrently only when the issue declares them parallel-safe, the user authorises concurrency, and branches/worktrees and shared-resource ownership are isolated. Each lane requires independent exact-head CI. Integration gates wait for every declared prerequisite. Parallel CI jobs may also validate the same unchanged commit.
## Checks

Run both checks after edits to documentation, user-facing text or AI directives.

1. Run `npm run lint:ste` to scan the documentation directories.
2. Run `npm run lint:ai-directives` to check the source section, dictionary, scripts and pointers.
3. Run `node scripts/check-ai-directives.js --fix` to restore the committed STE section, dictionary and STE checker, and to repair pointer files and package scripts.

The direct checker command can scan one file:

```sh
node scripts/check-ste.js docs/guides/ste-writing-and-ai-directives.md
```

The check reports each finding with a file and line. Fix findings in changed content. Record existing findings as baseline results. Do not rewrite unrelated historical files without approval.

## CI and maintenance

CI runs both checks on each pull request and push that uses the repository CI workflow. Keep the checks free of external packages.

Update this guide when the governance process changes. Update the actual rules only in `AGENTS.md`. Update vocabulary only in `.ste-dictionary.yaml`.
