# Issue #780 CI verification branch

This branch is a temporary CI execution mirror of PR #801's stacked feature branch.

- Source snapshot: `be89c8b08855045bce313bb07063d52e367a1d60`
- Source PR: [#801](https://github.com/chrissherlock/entry/pull/801)
- Purpose: trigger the repository's existing `feature/**` push workflow without retargeting or rewriting the stacked PR.
- No production source changes are introduced by this marker.

The workflow result applies to this exact source snapshot plus this documentation-only marker commit. It does not establish native macOS ACL behaviour.
