/**
 * Effective Access & Separation of Duties Explorer (Admin Duty Only)
 * (`packages/shared-ui/permission-dag-explorer.js`)
 *
 * Translates server-resolved capability closures and SoD rules into
 * plain-English access summaries for ERP Administrators, with an optional
 * expandable technical details section for auditors.
 */

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const ROLE_LABELS = Object.freeze({
  none: 'No Access',
  viewer: 'Viewer',
  operator: 'Operator',
  approver: 'Approver',
  owner: 'Owner',
});

const ACCESS_SUMMARY = Object.freeze({
  direct_post: 'Full Access (Direct Posting)',
  checker_or_releaser: 'Full Access & Approvals',
  maker_handoff: 'Create & Submit (Needs Approval)',
  read_only: 'View Only',
});

export function renderPermissionDagExplorer(container, capPayload) {
  if (!container || !capPayload) return;
  const modules = capPayload.modules || {};
  const workbenches = capPayload.ui?.workbenches || {};
  const sodConflicts = capPayload.sodConflicts || [];
  const capabilities = capPayload.capabilities || [];

  const govLabel =
    capPayload.governanceMode === 'SINGLE_OWNER'
      ? 'Personal (Single Owner)'
      : 'Business (Maker / Checker)';
  const viewLabel =
    capPayload.uiProfile === 'SIMPLIFIED_PERSONAL' ? 'Personal View' : 'Business View';

  const moduleEntries = Object.entries(modules);
  const visibleCount = moduleEntries.filter(([k]) => workbenches[k]?.visible).length;

  const moduleRows = moduleEntries
    .map(([modKey, mod]) => {
      const wb = workbenches[modKey] || { visible: false, actions: [], handoffMode: 'read_only' };
      const roleKey = String(mod.operationalRole || 'none').toLowerCase();
      const roleLabel = ROLE_LABELS[roleKey] || roleKey;
      const pillClass = wb.visible
        ? wb.handoffMode === 'read_only'
          ? 'entry-status-pill--draft'
          : 'entry-status-pill--posted'
        : 'entry-status-pill--draft';
      const canDoText = wb.visible
        ? ACCESS_SUMMARY[wb.handoffMode] || 'Full Access'
        : 'Hidden — No Access';
      return `<tr>
        <td><strong>${esc(mod.label || modKey)}</strong></td>
        <td>${esc(roleLabel)}${mod.domainRole ? ` <span class="v2-muted">(${esc(mod.domainRole)})</span>` : ''}</td>
        <td><span class="entry-status-pill ${pillClass}">${esc(canDoText)}</span></td>
      </tr>`;
    })
    .join('');

  const sodHtml = sodConflicts.length
    ? sodConflicts
        .map(
          (c) => `<div class="entry-control-evidence ${c.severity === 'BLOCKING' ? 'entry-control-evidence--warning' : ''}">
            <strong>${c.severity === 'BLOCKING' ? 'Separation of Duties Conflict:' : 'Advisory:'}</strong> ${esc(c.reason)}
          </div>`
        )
        .join('')
    : '<div class="entry-control-evidence">No Separation of Duties conflicts detected.</div>';

  container.innerHTML = `<section class="v2-card" aria-labelledby="dag-explorer-title">
    <div class="v2-card-header">
      <div>
        <h2 id="dag-explorer-title">Effective Access &amp; Separation of Duties</h2>
        <p class="v2-muted">Shows which workspaces are visible, what level of access is granted, and whether any Separation of Duties rules conflict.</p>
      </div>
    </div>
    <div class="v2-metrics-strip" style="margin-bottom:16px;">
      <div class="v2-metric-cell"><div class="v2-metric-label">Governance</div><div class="v2-metric-value" style="font-size:var(--text-base);">${esc(govLabel)}</div></div>
      <div class="v2-metric-cell"><div class="v2-metric-label">Workspace View</div><div class="v2-metric-value" style="font-size:var(--text-base);">${esc(viewLabel)}</div></div>
      <div class="v2-metric-cell"><div class="v2-metric-label">Visible Workspaces</div><div class="v2-metric-value" style="font-size:var(--text-base);">${esc(visibleCount)} of ${esc(moduleEntries.length)}</div></div>
    </div>
    <div class="v2-stack" style="margin-bottom:16px;">${sodHtml}</div>
    <div class="v2-table-wrap">
      <table class="v2-table">
        <thead>
          <tr>
            <th scope="col">Workspace</th>
            <th scope="col">Assigned Role</th>
            <th scope="col">What They Can Do</th>
          </tr>
        </thead>
        <tbody>${moduleRows}</tbody>
      </table>
    </div>
    <details style="margin-top:16px;">
      <summary class="v2-muted" style="cursor:pointer;font-size:var(--text-xs);font-weight:600;">Technical audit details (${esc(capabilities.length)} resolved permission keys)</summary>
      <p class="v2-mono v2-muted" style="margin-top:8px;word-break:break-word;">${esc(capabilities.join(', ') || 'None')}</p>
    </details>
  </section>`;
}
