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

For issue work, `AGENTS.md` and the canonical issue-tracking standard require one independently testable behaviour per acceptance criterion. If two behaviours can pass or fail separately, agents must create separate criteria and checkboxes. This applies to all agents, including Claude, Gemini, GitHub Copilot, Cursor, Cline, Windsurf and Antigravity. Agents must audit existing criteria for over-bundling before implementation.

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

## Parallel work based on dependencies

The main rule is in `AGENTS.md`. The issue standard uses the same approach. Keep one testable behaviour in each acceptance criterion. Independent gates can run at the same time.

1. Map gates and child issues. List real blockers, shared files, owners, branches and final checks.
2. Work on independent, ready tasks at the same time when safe. Use separate branches and PRs where practical.
3. Run tasks in order only when one needs another or they need the same file or resource.
4. Keep each gate's ID, pass rule, check box and proof separate, even when work or tests run in batches.
5. Update issue progress as each gate passes its own checks. Report each completed gate or PR. Do not wait for unrelated work.
6. Run CI for each PR's exact head. Independent PRs can run CI at the same time. Run affected checks again after a rebase or base change.
7. After merge, run the combined regression, accounting, compatibility and full test suites. Accept parent outcomes only after these checks pass.
8. If a task fails, is cancelled or has flaky tests, stop it and its dependants. Find and fix the cause. Get green CI for the new exact head. Other isolated tasks can continue.

Report progress as work completes. Do not expand scope, combine independent behaviours, create conflicting edits to shared files, bypass blockers or mark a gate VERIFIED without its own evidence.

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
