# Application Performance Profiling Guide

> **Status:** `In Progress`
> **Owner:** Developer quality and diagnostics
> **Updated:** 2026-12-20
> **Linked Issues:** [#310 — Targeted Node.js and Chromium profiles](https://github.com/chrissherlock/entry/issues/310); [#290 — CI workflow under 40 seconds](https://github.com/chrissherlock/entry/issues/290) (separate objective)

## Purpose and scope

Use this guide when a measured application workflow is slow and request timings alone do not explain the delay. The immediate example is the Receivables debit-memo workbench submit/refresh path: the POST and independent persistence check measured quickly, while browser confirmation and list refresh warranted further breakdown.

Application profiling is distinct from CI wall-clock optimisation. Issue #290 tracks the duration of the complete required CI workflow; this guide and issue #310 concern time spent inside an application workflow.

Start with the least intrusive evidence already available:

1. Request/response timings and correlated server request traces.
2. Browser request waterfall for the same user-action interval.
3. Browser performance timeline for JavaScript, style, layout, paint and long tasks.
4. CPU profiles for the Node.js server process and Chromium page, captured separately.

Do not collect profiles speculatively across the entire CI run. Profile a reproducible, narrowly bounded user action after basic timings identify the interval of interest.

## Recommended visualisations

### 1. CPU flamegraph — primary CPU-cost view

Create separate flamegraphs for the **Node.js server process** and the **Chromium renderer/page**.

A conventional folded-stack flamegraph is a sampled CPU profile:

- Each horizontal block represents a function in a sampled call stack.
- A block's width is proportional to the CPU samples attributed to that function and its descendants within the selected profile.
- The vertical stack shows callers and callees.
- Wide blocks are candidates for investigation, not automatically defects.

Use this to find where CPU time is being spent. Do not interpret width as wall-clock latency or as a percentage of total request duration. CPU profiles do not explain time spent waiting for I/O, timers, locks or the network.

Keep the original raw profile as well as any rendered SVG/HTML. A static image is useful in an issue or PR, but the raw profile is necessary to inspect individual functions and call stacks.

### 2. Browser performance timeline — primary sequencing/rendering view

Capture a timeline over the same interaction window. It should make it possible to distinguish:

- JavaScript execution and long tasks.
- Style recalculation.
- Layout/reflow.
- Paint and compositing.
- Main-thread idle gaps and task ordering.
- Network activity where the selected trace format includes it.

This view answers what the browser was doing and when. It complements, rather than replaces, the Chromium CPU flamegraph.

### 3. Network waterfall — request and dependency view

Show request start/end times, duration, status and overlap for the same action window. Use the request instrumentation already present in the debit-memo browser test (PR #309) where it provides the required detail.

A waterfall can reveal serial requests, redundant refreshes and avoidable waits. It cannot show the CPU cost of the code that handles a response.

## Capture requirements

The implementation tracked by [issue #310](https://github.com/chrissherlock/entry/issues/310) should provide an opt-in focused profiling mode with these outputs:

| Output | Process / source | Required evidence |
|---|---|---|
| Node CPU profile | Entry server process | Raw V8 `.cpuprofile` covering the target request/refresh interval, plus a readable flamegraph/view |
| Browser CPU profile | Chromium page/renderer | Raw CDP CPU profile plus a readable flamegraph/view |
| Browser performance trace | Chromium | Timeline covering the same user action, including scripting and rendering activity where available |
| Request waterfall | Playwright request events / browser trace | Requests correlated to the action window, reusing PR #309 timings where practical |
| Capture metadata | Profiling harness | Commit SHA, scenario, Node and browser versions, capture start/end, and artifact filenames |

### Node.js server profile

The profile must belong to the **server process**, not merely the Playwright runner. Node's `--cpu-prof` flag is useful for a quick whole-process profile, but it normally covers the process lifetime. That can dilute a short request with startup, fixture setup and idle time.

For a narrow interval, use the Node Inspector CPU profiler (V8 `Profiler.enable` / `Profiler.start` / `Profiler.stop`) or an equivalent test-harness-controlled mechanism. Start immediately before the target operation and stop immediately after the measured refresh completes. Coordinate with the server process through a test-only mechanism; do not add a public production profiling endpoint.

### Chromium page profile and trace

Use a Chromium CDP session attached to the page to start and stop the CPU profiler around the same user action. Collect a browser performance trace over that interval as a separate output. Check compatibility with the existing Playwright trace/video configuration before enabling both; profiling must not silently disable existing failure diagnostics.

CDP profiling is Chromium-specific. If another browser is later included, define and validate its equivalent capture separately rather than assuming the Chromium implementation is portable.

### Flamegraph rendering

Prefer standard profile formats and avoid introducing a dependency solely to produce a screenshot:

- Preserve V8/Chrome `.cpuprofile` files.
- Preserve the browser trace in a format that Chrome DevTools can open.
- Use Chrome DevTools or speedscope-compatible tooling to inspect and render the raw profiles.
- Attach a compact SVG/HTML flamegraph or screenshot to the issue/PR when it makes review easier.

A renderer may be selected during implementation once its compatibility with the generated Node and Chromium profile formats has been verified. Do not assume every flamegraph tool accepts every profile format.

## Interpretation workflow

1. Reproduce the same workflow with existing functional assertions enabled.
2. Record baseline request timings, client-stage timings and the exact profiling window.
3. Inspect the network waterfall. Identify whether the delay is request waiting, serial dependencies or response handling.
4. Inspect the browser timeline. Look for long JavaScript tasks, repeated style/layout work, expensive rendering or unexplained main-thread gaps.
5. Inspect the Chromium CPU flamegraph for wide call stacks that overlap the measured interval.
6. Inspect the Node server CPU flamegraph independently. Correlate it with request IDs/timestamps where possible.
7. Separate CPU work from waiting time. If neither CPU profile explains the delay, investigate I/O, queueing, database waits, timers and cross-process boundaries using request traces and explicit spans.
8. Repeat the measurement before accepting a performance conclusion. Record the environment and compare like with like.
9. Make one targeted change, retain the same assertions, and repeat the same capture to establish whether it helped.

Do not add optimisation based only on a visually wide block without checking its relationship to the measured operation. Sampling profiles are statistical evidence and short captures may have limited sample counts.

## CI artifact and privacy requirements

- Profiling is opt-in or restricted to a dedicated focused diagnostic run; normal required CI should not pay profiling overhead by default.
- Upload raw profiles, rendered views, browser traces and a short metadata file as downloadable workflow artifacts.
- Give artifacts a clear name containing the scenario and commit/run identity; apply a documented retention period.
- Keep the artifact useful without embedding it in the issue. Link the run artifact and attach only a small rendered view when appropriate.
- Do not record request bodies, credentials, cookies, access tokens, session identifiers or sensitive business data.
- Inspect generated profile labels, trace events and logs before publishing them. Function names and URLs should be reviewed for accidental sensitive data.
- Do not expose a profiling endpoint or enable unrestricted remote inspector access in production.
- Profiling must not weaken or skip maker/checker, persistence, Books posting, audit or accounting assertions.

## Current investigation

- [PR #308](https://github.com/chrissherlock/entry/pull/308) separated debit-memo POST, client confirmation/list refresh and independent persistence timings.
- [PR #309](https://github.com/chrissherlock/entry/pull/309) adds request-level timing and workbench DOM mutation diagnostics for the refresh interval.
- [Issue #310](https://github.com/chrissherlock/entry/issues/310) tracks Node and Chromium CPU profiles, browser timeline, waterfall correlation and CI artifacts.
- [Issue #290](https://github.com/chrissherlock/entry/issues/290) remains the separate objective for total required CI workflow wall-clock time.

This document describes the intended diagnostic method. It does not claim that CPU profiles, flamegraphs or automated artifact capture are already implemented; track delivery and verification in issue #310.
