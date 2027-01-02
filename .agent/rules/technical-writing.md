# Technical writing standard

Load this file when editing documentation, user-facing text, error messages, help content or AI directives. For specification work, also read [Specification Authority and Conformance Standard](../../docs/specs/specification-authority-standard.md) and the applicable subject-specific standard.

<!-- ste-writing:start -->
## 10. Simplified Technical English writing standard (80% target)

This repository uses an **80% ASD-STE100-informed writing standard**. This is an internal writing target. It is not official ASD-STE100 certification. Never claim official ASD-STE100 certification.

### Scope
Apply this standard to all user-facing UI microcopy, error messages, inline help, `/manual/`, `docs/`, and `devdocs/` prose. Apply it to other user-facing text when you edit that text. Do not rewrite historical material outside the task scope.

### Structure and grammar
- Keep each procedural step to **20 words maximum**. Use one action per sentence unless actions occur at the same time.
- Keep each descriptive sentence to **25 words maximum**. Keep each paragraph to **six sentences maximum**.
- Use the imperative mood for procedures. Use active voice throughout. Use passive voice in descriptions only when the actor is unknown.
- Use only infinitive, imperative, simple present, simple past and simple future verb forms. Avoid progressive `-ing` verb forms.
- Do not use vague modals such as `should`, `would` or `might` for hard rules. State hard rules directly.
- Use no more than three consecutive nouns in a noun cluster.
- Use one canonical term for each concept. Do not rotate synonyms such as `check`, `verify`, `confirm` and `ensure`.
- Keep articles: use `the`, `a` and `an` where grammar requires them.
- Put the command or condition first in a hazard statement. State the risk after it.

### Bans
- Do not use semicolons in prose.
- Do not use em-dashes in UI copy.
- Do not use marketing language or conversational filler.
- Do not use AI filler terms such as `delve`, `leverage`, `seamless`, `robust`, `utilize` or `streamline`.

### Vocabulary and protected content
- Follow the canonical vocabulary and replacement map in `.ste-dictionary.yaml`.
- Do not alter code blocks, identifiers, API paths, CLI commands, SQL, version strings or quoted error text.
- Do not invent facts or remove qualifiers such as `if`, `unless` and `only`.
- Preserve uncertainty. Do not change `may` into `is`.
- Do not expose internal plumbing terms in user-facing copy when the dictionary bans them.

### Verification
After you edit documentation, user-facing copy or AI directives, run:

```sh
npm run lint:ste && npm run lint:ai-directives
```

Fix new findings in the changed content. Report existing findings as baseline findings. Do not mass-rewrite unrelated historical files.
<!-- ste-writing:end -->
