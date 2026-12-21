/**
 * Regression test for GitHub Issue #33:
 * Verify tutorial left-hand pane (.split-left-scroll) scrolls cleanly to top
 * on step changes and sub-step transitions (next / prev / jump).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

test('Issue #33: Tutorial left-hand pane resets scroll to top on step and sub-step transitions', () => {
  const src = fs.readFileSync(path.resolve('public/tutorial-shell.js'), 'utf8');
  assert.ok(
    src.includes('function scrollTutorialPaneToTop()'),
    'tutorial-shell.js must define scrollTutorialPaneToTop()'
  );
  assert.match(
    src,
    /if \(stepKey !== activeSubStepKey\)[\s\S]{0,160}scrollTutorialPaneToTop\(\)/,
    'renderInteractiveSubSteps must call scrollTutorialPaneToTop() on step transitions'
  );
  assert.match(
    src,
    /data-tut-substep-next[\s\S]{0,300}scrollTutorialPaneToTop\(\)/,
    'Next Sub-Step handler must call scrollTutorialPaneToTop()'
  );
  assert.match(
    src,
    /data-tut-substep-prev[\s\S]{0,300}scrollTutorialPaneToTop\(\)/,
    'Prev Sub-Step handler must call scrollTutorialPaneToTop()'
  );
  assert.match(
    src,
    /data-tut-substep-jump[\s\S]{0,300}scrollTutorialPaneToTop\(\)/,
    'Sub-step jump handler must call scrollTutorialPaneToTop()'
  );
});
