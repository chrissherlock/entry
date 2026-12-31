/**
 * Entry.ERP Shared UI — Workflow Progress Tracker & Expandable Workflow Row
 * (`packages/shared-ui/workflow-tracker.js`)
 *
 * CSP-safe, zero-dependency, WCAG 2.2 AA/AAA reusable primitives inspired by
 * clean milestone workflow trackers:
 * - `renderWorkflowProgressTracker(...)`: connected horizontal milestone stepper
 *   (desktop) that reflows automatically to a vertical timeline (<= 640px).
 * - `renderExpandableWorkflowRow(...)`: native `<details>` expandable workflow
 *   card combining a summary row, plain-language status narrative, milestone
 *   progress tracker, key-value detail grid, and contextual next-action link.
 */

const VALID_STEP_STATES = new Set(['completed', 'current', 'pending', 'warning', 'failed']);
const VALID_STATUS_TONES = new Set(['neutral', 'info', 'success', 'warning', 'danger']);

function esc(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function stepIconSvg(state) {
  if (state === 'completed') {
    return '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"></polyline></svg>';
  }
  if (state === 'warning') {
    return '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="8" x2="12" y2="13"></line><circle cx="12" cy="17" r="1"></circle></svg>';
  }
  if (state === 'failed') {
    return '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>';
  }
  if (state === 'current') {
    return '<span class="entry-wf-node-dot" aria-hidden="true"></span>';
  }
  return '';
}

function stateSrLabel(state) {
  switch (state) {
    case 'completed':
      return 'Completed';
    case 'current':
      return 'Current step';
    case 'warning':
      return 'Attention required';
    case 'failed':
      return 'Failed';
    default:
      return 'Pending';
  }
}

/**
 * Renders a connected horizontal -> vertical milestone progress tracker.
 *
 * @param {object} options
 * @param {string} [options.label='Workflow progress'] Accessible label for `<ol>`
 * @param {string} [options.heading] Optional section heading (e.g. "Approval status")
 * @param {string} [options.summary] Optional 1-sentence plain-language narrative
 * @param {Array<{label: string, meta?: string, state?: 'completed'|'current'|'pending'|'warning'|'failed'}>} options.steps
 * @returns {string} Escaped HTML string
 */
export function renderWorkflowProgressTracker({
  label = 'Workflow progress',
  heading = '',
  summary = '',
  steps = [],
} = {}) {
  const safeSteps = Array.isArray(steps) ? steps : [];
  if (safeSteps.length === 0) return '';

  const itemsHtml = safeSteps
    .map((step, index) => {
      const state = VALID_STEP_STATES.has(step?.state) ? step.state : 'pending';
      const isLast = index === safeSteps.length - 1;
      const nextStep = !isLast ? safeSteps[index + 1] : null;
      const nextState = nextStep && VALID_STEP_STATES.has(nextStep.state) ? nextStep.state : 'pending';
      const connectorDone = state === 'completed' && (nextState === 'completed' || nextState === 'current' || nextState === 'warning');
      const alignClass =
        safeSteps.length > 1 && index === 0
          ? 'entry-wf-step--start'
          : safeSteps.length > 1 && isLast
            ? 'entry-wf-step--end'
            : 'entry-wf-step--mid';

      return `<li class="entry-wf-step entry-wf-step--${state} ${alignClass}"${state === 'current' ? ' aria-current="step"' : ''}>
        <div class="entry-wf-step-track">
          <span class="entry-wf-node entry-wf-node--${state}">${stepIconSvg(state)}</span>
          ${!isLast ? `<span class="entry-wf-connector${connectorDone ? ' entry-wf-connector--done' : ''}" aria-hidden="true"></span>` : ''}
        </div>
        <div class="entry-wf-step-copy">
          <span class="entry-wf-step-title">${esc(step?.label || '')}</span>
          <span class="v2-sr-only"> (${stateSrLabel(state)})</span>
          ${step?.meta ? `<span class="entry-wf-step-meta">${esc(step.meta)}</span>` : ''}
        </div>
      </li>`;
    })
    .join('');

  return `<section class="entry-wf-tracker" aria-label="${esc(label)}">
    ${heading ? `<h4 class="entry-wf-heading">${esc(heading)}</h4>` : ''}
    ${summary ? `<p class="entry-wf-summary">${esc(summary)}</p>` : ''}
    <ol class="entry-wf-steps" role="list">${itemsHtml}</ol>
  </section>`;
}

/**
 * Renders an Incogni-inspired native `<details>` expandable workflow row.
 * Zero inline JS required for expand/collapse; keyboard & screen-reader native.
 *
 * @param {object} options
 * @param {string} options.reference Short code/ID (e.g. "BILL-2026-0412")
 * @param {string} options.subject Counterparty or record name
 * @param {string} [options.date] Formatted primary date
 * @param {string} [options.metric] Elapsed/SLA indicator (e.g. "14 days")
 * @param {string} options.status Status label (e.g. "In progress", "Posted to Books")
 * @param {'neutral'|'info'|'success'|'warning'|'danger'} [options.statusTone='neutral']
 * @param {string} [options.heading='Workflow status']
 * @param {string} [options.summary] Plain-language narrative
 * @param {Array} [options.steps] Milestone steps for `renderWorkflowProgressTracker`
 * @param {string} [options.detailsHeading] Optional heading above key-value list
 * @param {Array<{label: string, value: string}>} [options.details] Structured key-value details
 * @param {{label: string, href?: string, dataAction?: string}} [options.action] Optional right-aligned CTA
 * @param {{label: string, href?: string, dataAction?: string}} [options.secondaryAction] Optional bottom-left link
 * @param {boolean} [options.expanded=false] Whether `<details>` starts open
 * @returns {string} Escaped HTML string
 */
export function renderExpandableWorkflowRow({
  reference = '',
  subject = '',
  date = '',
  metric = '',
  status = '',
  statusTone = 'neutral',
  heading = 'Workflow status',
  summary = '',
  steps = [],
  detailsHeading = '',
  details = [],
  action = null,
  secondaryAction = null,
  expanded = false,
} = {}) {
  const tone = VALID_STATUS_TONES.has(statusTone) ? statusTone : 'neutral';
  const trackerHtml = renderWorkflowProgressTracker({
    label: `${reference || subject || 'Workflow'} progress`,
    heading,
    summary,
    steps,
  });

  const safeDetails = Array.isArray(details) ? details : [];
  const detailsHtml =
    safeDetails.length > 0
      ? `<dl class="entry-wf-dl">
          ${safeDetails
            .map(
              (item) => `<div class="entry-wf-dl-row">
                <dt class="entry-wf-dt">${esc(item?.label || '')}</dt>
                <dd class="entry-wf-dd">${esc(item?.value || '')}</dd>
              </div>`,
            )
            .join('')}
        </dl>`
      : '';

  const renderLinkOrBtn = (cta, cls) => {
    if (!cta || !cta.label) return '';
    if (cta.href) {
      return `<a href="${esc(cta.href)}" class="${cls}">${esc(cta.label)}</a>`;
    }
    return `<button type="button" class="${cls}"${cta.dataAction ? ` data-wf-action="${esc(cta.dataAction)}"` : ''}>${esc(cta.label)}</button>`;
  };

  return `<details class="entry-wf-row"${expanded ? ' open' : ''}>
    <summary class="entry-wf-row-summary">
      <span class="entry-wf-chevron" aria-hidden="true">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"></polyline></svg>
      </span>
      <span class="entry-wf-ref">${esc(reference)}</span>
      <span class="entry-wf-subject">${esc(subject)}</span>
      ${date ? `<span class="entry-wf-date">${esc(date)}</span>` : '<span></span>'}
      ${metric ? `<span class="entry-wf-metric">${esc(metric)}</span>` : '<span></span>'}
      <span class="entry-wf-status entry-wf-status--${tone}">
        <span class="entry-wf-status-dot" aria-hidden="true"></span>
        <span>${esc(status)}</span>
      </span>
    </summary>
    <div class="entry-wf-row-body">
      ${trackerHtml}
      ${
        detailsHtml || action
          ? `<div class="entry-wf-details-bar">
              ${detailsHeading ? `<h5 class="entry-wf-details-heading">${esc(detailsHeading)}</h5>` : '<span></span>'}
              ${renderLinkOrBtn(action, 'entry-wf-action-link')}
            </div>`
          : ''
      }
      ${detailsHtml}
      ${secondaryAction ? `<div class="entry-wf-secondary-foot">${renderLinkOrBtn(secondaryAction, 'entry-wf-action-link')}</div>` : ''}
    </div>
  </details>`;
}
