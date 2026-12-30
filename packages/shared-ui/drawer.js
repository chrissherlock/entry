/**
 * Reusable Slide-Over Detail Drawer & Review-Before-Commit Dr/Cr Drawer
 * (`packages/shared-ui/drawer.js`)
 *
 * Implements Entry UX Architecture Spec Sections 2.4 & 4.2:
 * - Keyboard-accessible (Escape to close, focus restoration to triggering element)
 * - Inline control-evidence cards with colored left accent borders
 * - Soft-SoD self-authored record state ("Request Review" instead of disabled Approve)
 * - Review-Before-Commit preview with exact resulting Entry.Books Dr/Cr lines
 *   and Cancel focused as the safe default; solid red strictly on final destructive confirm
 */

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function fmtMoney(cents, currency = 'AUD') {
  const num = Number(cents || 0) / 100;
  return `${currency} ${num.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function validateBalancedJournalPreview(journalLines = []) {
  if (!Array.isArray(journalLines) || journalLines.length === 0) {
    return { valid: false, totalDebitCents: 0, totalCreditCents: 0, reason: 'EMPTY_JOURNAL_PREVIEW' };
  }
  let totalDebitCents = 0;
  let totalCreditCents = 0;
  for (const line of journalLines) {
    const dr = Number(line?.debitCents || 0);
    const cr = Number(line?.creditCents || 0);
    if (!Number.isSafeInteger(dr) || dr < 0 || !Number.isSafeInteger(cr) || cr < 0) {
      return { valid: false, totalDebitCents, totalCreditCents, reason: 'INVALID_LINE_AMOUNT' };
    }
    totalDebitCents += dr;
    totalCreditCents += cr;
  }
  if (totalDebitCents <= 0 || totalDebitCents !== totalCreditCents) {
    return { valid: false, totalDebitCents, totalCreditCents, reason: 'UNBALANCED_JOURNAL_PREVIEW' };
  }
  return { valid: true, totalDebitCents, totalCreditCents, reason: null };
}

export async function openLiveReviewBeforeCommitDrawer({
  fetchPreview,
  title = 'Review Before Commit',
  subtitle = '',
  currency = 'AUD',
  reversibility = '',
  confirmLabel = 'Confirm & Post',
  confirmDestructive = false,
  onConfirm = null,
  onRequestReview = null,
} = {}) {
  if (typeof fetchPreview !== 'function') {
    throw new Error('fetchPreview function is required for live Review-Before-Commit drawer.');
  }
  const preview = await fetchPreview();
  const journalLines = Array.isArray(preview?.journalLines) ? preview.journalLines : [];
  const validation = validateBalancedJournalPreview(journalLines);
  const evidence = Array.isArray(preview?.controlEvidence) ? [...preview.controlEvidence] : [];
  if (!validation.valid) {
    evidence.unshift({
      severity: 'warning',
      text: `Live accounting preview is not balanced (${validation.reason}); commit is blocked until resolved.`,
    });
  }
  return {
    validation,
    preview,
    drawer:
      typeof document !== 'undefined'
        ? openDrawer({
            title,
            subtitle,
            controlEvidence: evidence,
            bodyHtml: preview?.summaryHtml || '',
            journalLines,
            currency: preview?.currency || currency,
            reversibility: preview?.reversibility || reversibility,
            softSodNotice: preview?.softSodNotice || null,
            confirmLabel: validation.valid ? confirmLabel : '',
            confirmDestructive,
            onConfirm: validation.valid ? onConfirm : null,
            onRequestReview,
          })
        : null,
  };
}

export function buildJournalPreviewHtml(journalLines = [], currency = 'AUD') {
  if (!Array.isArray(journalLines) || journalLines.length === 0) {
    return '<p class="v2-muted">No accounting lines previewed.</p>';
  }
  let totalDr = 0;
  let totalCr = 0;
  const rows = journalLines
    .map((line) => {
      const dr = Number(line.debitCents || 0);
      const cr = Number(line.creditCents || 0);
      totalDr += dr;
      totalCr += cr;
      return `<tr>
        <td>${esc(line.accountName || line.accountCode || 'Account')}</td>
        <td class="entry-num">${dr ? esc(fmtMoney(dr, currency)) : '—'}</td>
        <td class="entry-num">${cr ? esc(fmtMoney(cr, currency)) : '—'}</td>
      </tr>`;
    })
    .join('');

  const balanced = totalDr === totalCr;
  return `<table class="v2-table" aria-label="Resulting Entry.Books Journal Preview">
    <thead><tr><th scope="col">Account</th><th scope="col" class="entry-num">Debit</th><th scope="col" class="entry-num">Credit</th></tr></thead>
    <tbody>${rows}</tbody>
    <tfoot>
      <tr>
        <th scope="row">Total (${balanced ? 'Balanced' : 'Unbalanced'})</th>
        <td class="entry-num"><strong>${esc(fmtMoney(totalDr, currency))}</strong></td>
        <td class="entry-num"><strong>${esc(fmtMoney(totalCr, currency))}</strong></td>
      </tr>
    </tfoot>
  </table>`;
}

export function openDrawer({
  title = 'Details',
  subtitle = '',
  controlEvidence = [],
  bodyHtml = '',
  journalLines = null,
  currency = 'AUD',
  reversibility = '',
  softSodNotice = null,
  confirmLabel = '',
  confirmDestructive = false,
  onConfirm = null,
  onRequestReview = null,
} = {}) {
  const previousFocus = typeof document !== 'undefined' ? document.activeElement : null;
  document.getElementById('entry-v2-drawer-backdrop')?.remove();

  const backdrop = document.createElement('div');
  backdrop.id = 'entry-v2-drawer-backdrop';
  backdrop.className = 'v2-drawer-backdrop';

  const evidenceHtml = (controlEvidence || [])
    .map(
      (ev) =>
        `<div class="entry-control-evidence ${ev.severity === 'warning' ? 'entry-control-evidence--warning' : ''}">${esc(ev.text)}</div>`
    )
    .join('');

  const journalSection = journalLines
    ? `<section class="v2-drawer-section">
        <h3>Resulting Entry.Books Journal</h3>
        ${reversibility ? `<p class="v2-muted">${esc(reversibility)}</p>` : ''}
        ${buildJournalPreviewHtml(journalLines, currency)}
      </section>`
    : '';

  const softSodHtml = softSodNotice
    ? `<div class="entry-control-evidence entry-control-evidence--warning" role="status">
        <strong>Second Approver Required:</strong> ${esc(softSodNotice)}
      </div>`
    : '';

  const footerActions = softSodNotice
    ? `<button type="button" class="v2-btn v2-btn--secondary" id="v2-drawer-cancel">Cancel</button>
       <button type="button" class="v2-btn v2-btn--primary" id="v2-drawer-request-review">Request Review</button>`
    : confirmLabel
      ? `<button type="button" class="v2-btn v2-btn--secondary" id="v2-drawer-cancel">Cancel</button>
         <button type="button" class="v2-btn ${confirmDestructive ? 'v2-btn--danger' : 'v2-btn--primary'}" id="v2-drawer-confirm">${esc(confirmLabel)}</button>`
      : `<button type="button" class="v2-btn v2-btn--secondary" id="v2-drawer-cancel">Close</button>`;

  backdrop.innerHTML = `<aside class="v2-drawer" role="dialog" aria-modal="true" aria-labelledby="v2-drawer-title">
    <header class="v2-drawer-header">
      <div>
        <h2 id="v2-drawer-title">${esc(title)}</h2>
        ${subtitle ? `<p class="v2-muted">${esc(subtitle)}</p>` : ''}
      </div>
      <button type="button" class="v2-btn v2-btn--ghost" id="v2-drawer-close-x" aria-label="Close drawer">✕</button>
    </header>
    <div class="v2-drawer-body">
      ${evidenceHtml}
      ${softSodHtml}
      ${bodyHtml}
      ${journalSection}
    </div>
    <footer class="v2-drawer-footer">${footerActions}</footer>
  </aside>`;

  document.body.appendChild(backdrop);

  const close = () => {
    document.removeEventListener('keydown', onKeyDown);
    backdrop.remove();
    if (previousFocus && typeof previousFocus.focus === 'function') {
      previousFocus.focus();
    }
  };

  const onKeyDown = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    }
  };

  document.addEventListener('keydown', onKeyDown);
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) close();
  });
  backdrop.querySelector('#v2-drawer-close-x')?.addEventListener('click', close);
  const cancelBtn = backdrop.querySelector('#v2-drawer-cancel');
  cancelBtn?.addEventListener('click', close);

  backdrop.querySelector('#v2-drawer-confirm')?.addEventListener('click', async () => {
    if (typeof onConfirm === 'function') await onConfirm();
    close();
  });

  backdrop.querySelector('#v2-drawer-request-review')?.addEventListener('click', async () => {
    if (typeof onRequestReview === 'function') await onRequestReview();
    close();
  });

  // Safe default focus: Cancel/Close button
  cancelBtn?.focus();
  return { close };
}
