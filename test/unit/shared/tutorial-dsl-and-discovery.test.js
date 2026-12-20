import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { parseTutorialDsl, serializeTutorialDsl, TutorialDslError } from '../../../src/models/tutorials/tutorial-dsl.js';
import { listAvailableTutorials } from '../../../src/models/tutorials/tutorial-mazo.js';

test('Tutorial DSL parses mazo-resells-y1.tutorial cleanly and enforces compile-time accounting checks', () => {
  // 1. Discover built-in .tutorial files
  const available = listAvailableTutorials();
  assert.ok(available.length >= 1);
  const mazoMeta = available.find((t) => t.id === 'mazo_resells_y1');
  assert.ok(mazoMeta);
  assert.equal(mazoMeta.filename, 'mazo-resells-y1.tutorial');
  assert.equal(mazoMeta.setupStepCount, 5);
  assert.equal(mazoMeta.monthCount, 12);
  assert.equal(mazoMeta.stepCount, 50);
  assert.equal(mazoMeta.quizCount, 4);

  // 2. Parse a custom mini .tutorial script & verify round-trip serialization
  const sampleDsl = `
# Mini Coffee Cart Tutorial
TUTORIAL "Mini Coffee Cart"
  id: mini_coffee
  business: "Mini Coffee Cart"
  founder: "Sam"
  currency: AUD
  fiscal_year: 2026-07-01 .. 2027-06-30

ACCOUNTS
  1000  "Cash at Bank"    asset   cash_bank         bucket=cash
  3000  "Owner's Capital" equity  paid_in_capital   bucket=financing
  4000  "Coffee Sales"    income  operating_revenue bucket=none

SETUP 0.1 "Check Currency"
  open /settings#system
  expect setting defaultCurrency == "AUD" hint "Set currency to AUD."

MONTH 1 "Launch" (Jul 2026) quarter=1
  story: "Sam launches the cart."

  STEP 1.1 "Owner Investment" on 2026-07-01
    concept: "Owner cash is equity."
    DR 1000 500.50
    CR 3000 500.50

QUIZ Q1 after MONTH 1 badge "Coffee Basics"
  topic: "Equity"
  question: "Is owner investment revenue?"
  A: "Yes"
  B*: "No, it is Equity"
  explain: "Investments are equity, not trading sales."
`;
  const parsed = parseTutorialDsl(sampleDsl, 'mini.tutorial');
  assert.equal(parsed.key, 'mini_coffee');
  assert.equal(parsed.steps[0].lines[0].amountCents, 50050);
  assert.equal(parsed.setupSteps[0].expects[0].expected, 'AUD');
  assert.equal(parsed.quizzes[0].correctKey, 'B');

  const roundTripped = parseTutorialDsl(serializeTutorialDsl(parsed), 'roundtrip.tutorial');
  assert.deepEqual(roundTripped.steps, parsed.steps);
  assert.deepEqual(roundTripped.quizzes, parsed.quizzes);

  // 3. Reject unbalanced DR/CR at compile time
  assert.throws(
    () =>
      parseTutorialDsl(
        sampleDsl.replace('CR 3000 500.50', 'CR 3000 400.00'),
        'unbalanced.tutorial'
      ),
    (err) => err instanceof TutorialDslError && /out of balance/i.test(err.message)
  );

  // 4. Reject unknown account code at compile time
  assert.throws(
    () =>
      parseTutorialDsl(
        sampleDsl.replace('CR 3000 500.50', 'CR 9999 500.50'),
        'unknown-acc.tutorial'
      ),
    (err) => err instanceof TutorialDslError && /unknown account code "9999"/i.test(err.message)
  );

  // 5. Reject quiz missing correct option (*)
  assert.throws(
    () =>
      parseTutorialDsl(
        sampleDsl.replace('B*:', 'B:'),
        'no-answer.tutorial'
      ),
    (err) => err instanceof TutorialDslError && /no correct option/i.test(err.message)
  );
});

test('Tutorial DSL supports spotlight: true|false (default true) and per-instruction -> "#selector" targets with round-trip serialization', () => {
  const mazoPath = path.join(process.cwd(), 'tutorials', 'mazo-resells-y1.tutorial');
  const mazo = parseTutorialDsl(fs.readFileSync(mazoPath, 'utf8'), 'mazo-resells-y1.tutorial');
  assert.equal(mazo.spotlightEnabled, true);
  const s01 = mazo.setupSteps.find((s) => s.id === '0.1');
  assert.equal(s01.instructionSteps.length, 3);
  assert.deepEqual(s01.instructionSteps[0].targets, ['#auth-mode-catalog-btn']);
  assert.deepEqual(s01.instructionSteps[1].targets, ['#auth-username', '#auth-password', '#auth-submit-btn']);
  assert.equal(s01.instructionSteps[2].spotlight, false);

  // Verify disabling spotlight globally and per-instruction in a custom DSL
  const customDsl = `
TUTORIAL "No Spotlight Demo"
  id: no_spot
  currency: AUD
  fiscal_year: 2026-07-01 .. 2027-06-30
  spotlight: false

ACCOUNTS
  1000 "Cash" asset cash bucket=cash
  3000 "Capital" equity owner_capital bucket=financing

SETUP 0.1 "Step One"
  open /
  spotlight: false
  instruction: "Click the button." -> "#my-btn"
  instruction: "Done." -> none

MONTH 1 "Opening" (Jul 2026) quarter=1
  STEP 1.1 "Inject" on 2026-07-01
    instruction: "Open Transactions." -> "[data-tab=\\"transactions\\"]"
    DR 1000 100.00
    CR 3000 100.00
`;
  const parsed = parseTutorialDsl(customDsl, 'no-spot.tutorial');
  assert.equal(parsed.spotlightEnabled, false);
  assert.equal(parsed.setupSteps[0].spotlightEnabled, false);
  assert.equal(parsed.setupSteps[0].instructionSteps[0].target, '#my-btn');
  assert.equal(parsed.setupSteps[0].instructionSteps[1].spotlight, false);
  assert.equal(parsed.steps[0].instructionSteps[0].target, '[data-tab="transactions"]');

  const roundTripped = parseTutorialDsl(serializeTutorialDsl(parsed), 'roundtrip.tutorial');
  assert.equal(roundTripped.spotlightEnabled, false);
  assert.deepEqual(roundTripped.setupSteps[0].instructionSteps, parsed.setupSteps[0].instructionSteps);
  assert.deepEqual(roundTripped.steps[0].instructionSteps, parsed.steps[0].instructionSteps);
});

test('Multi-tutorial discovery includes both Mazo Resells and Personal Finances (Year 1) with valid balanced entries', async () => {
  const { listAvailableTutorials } = await import('../../../src/models/tutorials/tutorial-mazo.js');
  const tutorials = listAvailableTutorials();
  const ids = tutorials.map((t) => t.id);
  assert.ok(ids.includes('mazo_resells_y1'));
  assert.ok(ids.includes('personal_finances_y1'));

  const pf = tutorials.find((t) => t.id === 'personal_finances_y1');
  assert.equal(pf.currency, 'AUD');
  assert.equal(pf.monthCount, 12);
  assert.equal(pf.quizCount, 4);
  assert.ok(pf.stepCount >= 20);
  assert.ok(Array.isArray(pf.setupSteps[0].instructionSteps) && pf.setupSteps[0].instructionSteps.length > 0);
});
