import test from 'node:test';
import assert from 'node:assert/strict';
import {
  renderWorkflowProgressTracker,
  renderExpandableWorkflowRow,
} from '../../../packages/shared-ui/workflow-tracker.js';

test('renderWorkflowProgressTracker renders accessible ordered milestone steps with aria-current and HTML escaping', () => {
  const html = renderWorkflowProgressTracker({
    label: 'Supplier Bill Approval',
    heading: 'Request status',
    summary: 'Bill <INV-1> is approved and awaiting payment release.',
    steps: [
      { label: 'Submitted', meta: 'Jun 19, 2026', state: 'completed' },
      { label: 'Approved', meta: 'Jun 20, 2026 · J. Patel', state: 'current' },
      { label: 'Posted to Books', meta: 'Scheduled Jun 29', state: 'pending' },
    ],
  });

  assert.match(html, /<ol class="entry-wf-steps" role="list">/);
  assert.match(html, /aria-current="step"/);
  assert.match(html, /entry-wf-node--completed/);
  assert.match(html, /entry-wf-node--current/);
  assert.match(html, /entry-wf-node--pending/);
  assert.match(html, /&lt;INV-1&gt;/);
  assert.doesNotMatch(html, /\sonclick=|\sonchange=/i);
});

test('renderExpandableWorkflowRow renders native <details> accordion with status tag, tracker, details list, and CTA', () => {
  const html = renderExpandableWorkflowRow({
    reference: 'BILL-2026-0412',
    subject: 'Acme Industrial Pty Ltd',
    date: 'June 19, 2026',
    metric: '14 days',
    status: 'Completed',
    statusTone: 'success',
    heading: 'Workflow status',
    summary: 'Bill was approved and posted to Entry.Books.',
    steps: [
      { label: 'Created', meta: 'June 19, 2026', state: 'completed' },
      { label: 'Approved', meta: 'June 20, 2026', state: 'completed' },
      { label: 'Posted to Books', meta: 'June 29, 2026', state: 'completed' },
    ],
    detailsHeading: 'Posting details',
    details: [
      { label: 'Journal Ref', value: 'JRN-00842' },
      { label: 'Total', value: '$1,250.00 AUD' },
    ],
    action: { label: 'View in Entry.Books →', href: '#books' },
    expanded: true,
  });

  assert.match(html, /<details class="entry-wf-row" open>/);
  assert.match(html, /entry-wf-status--success/);
  assert.match(html, /BILL-2026-0412/);
  assert.match(html, /<dl class="entry-wf-dl">/);
  assert.match(html, /JRN-00842/);
  assert.match(html, /href="#books"/);
  assert.doesNotMatch(html, /\sonclick=|\sonchange=/i);
});
