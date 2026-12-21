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
      ? 'Single Owner (Solo)'
      : capPayload.governanceMode === 'TWO_PARTY_FOUR_EYES'
        ? 'Two-Party (Co-Owner / Four-Eyes)'
        : 'Business (Maker / Checker)';
  const viewLabel =
    capPayload.bookType === 'PERSONAL' && capPayload.uiProfile === 'SIMPLIFIED_PERSONAL'
      ? 'Regular View'
      : 'Accountant View';

  const isAdminSession = String(capPayload.activeDuty || '').toLowerCase() === 'admin';
  const moduleEntries = Object.entries(modules);
  const visibleCount = isAdminSession
    ? moduleEntries.filter(([, mod]) => String(mod.operationalRole || 'none').toLowerCase() !== 'none').length
    : moduleEntries.filter(([k]) => workbenches[k]?.visible).length;

  const moduleRows = moduleEntries
    .map(([modKey, mod]) => {
      const wb = workbenches[modKey] || { visible: false, actions: [], handoffMode: 'read_only' };
      const roleKey = String(mod.operationalRole || 'none').toLowerCase();
      const roleLabel = ROLE_LABELS[roleKey] || roleKey;
      const hasOperationalGrant = roleKey !== 'none';
      const pillClass = isAdminSession
        ? hasOperationalGrant
          ? roleKey === 'viewer'
            ? 'entry-status-pill--draft'
            : 'entry-status-pill--posted'
          : 'entry-status-pill--draft'
        : wb.visible
          ? wb.handoffMode === 'read_only'
            ? 'entry-status-pill--draft'
            : 'entry-status-pill--posted'
          : 'entry-status-pill--draft';
      const canDoText = isAdminSession
        ? hasOperationalGrant
          ? roleKey === 'viewer'
            ? 'View Only (Operational Duty)'
            : 'Operational Access (Switch to Operator)'
          : 'Hidden — No Access'
        : wb.visible
          ? ACCESS_SUMMARY[wb.handoffMode] || 'Full Access'
          : 'Hidden — No Access';
      return `<tr>
        <td><strong>${esc(mod.label || modKey)}</strong></td>
        <td>${esc(roleLabel)}${mod.domainRole ? ` <span class="v2-muted">(${esc(mod.domainRole)})</span>` : ''}</td>
        <td><span class="entry-status-pill ${pillClass}">${esc(canDoText)}</span></td>
      </tr>`;
    })
    .join('');

  // Deduplicate repeated capability-level edges that share the same plain-English reason
  const uniqueConflicts = [];
  const seenReasons = new Set();
  for (const c of sodConflicts) {
    const key = `${c.severity}|${c.reason}`;
    if (seenReasons.has(key)) continue;
    seenReasons.add(key);
    uniqueConflicts.push(c);
  }

  const isBusinessGov =
    capPayload.governanceMode !== 'SINGLE_OWNER' &&
    capPayload.governanceMode !== 'TWO_PARTY_FOUR_EYES';
  const conflictListHtml = `<ul style="margin:8px 0 10px;padding-left:20px;">
    ${uniqueConflicts.map((c) => `<li style="margin-bottom:4px;">${esc(c.reason)}</li>`).join('')}
  </ul>`;
  const sodHtml = uniqueConflicts.length
    ? `<div class="entry-control-evidence ${uniqueConflicts.some((c) => c.severity === 'BLOCKING') ? 'entry-control-evidence--warning' : ''}">
        <strong>${uniqueConflicts.length === 1 ? '1 Separation of Duties Notice' : `${uniqueConflicts.length} Separation of Duties Notices`}</strong>
        ${
          uniqueConflicts.length > 3
            ? `<details style="margin:8px 0 10px;">
                <summary style="cursor:pointer;font-weight:600;font-size:var(--text-xs);">View all ${esc(uniqueConflicts.length)} conflict rules</summary>
                ${conflictListHtml}
              </details>`
            : conflictListHtml
        }
        <p class="v2-muted" style="margin:0 0 10px;">
          ${
            isBusinessGov
              ? 'To resolve this: either lower this user’s module role so one person creates and another approves, or switch this system to Single-Owner mode if you manage it solo.'
              : 'Single-Owner mode is active, so these notices are advisory only. When you add a second person or accountant, switch back to Business (Maker / Checker) in Organisation settings to enforce independent approvals.'
          }
        </p>
        <div class="v2-wb-actions">
          <button type="button" class="v2-btn v2-btn--secondary" data-v2-goto-users="true">Edit User Roles &rarr;</button>
          <button type="button" class="v2-btn v2-btn--ghost" data-v2-goto-org="true">${
            isBusinessGov ? 'Switch to Single-Owner Mode &rarr;' : 'Switch to Business (Maker / Checker) &rarr;'
          }</button>
        </div>
      </div>`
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
      <div class="v2-metric-cell"><div class="v2-metric-label">${isAdminSession ? 'Configured Operational Workspaces' : 'Visible Workspaces'}</div><div class="v2-metric-value" style="font-size:var(--text-base);">${esc(visibleCount)} of ${esc(moduleEntries.length)}</div></div>
    </div>
    ${
      isAdminSession
        ? '<div class="entry-control-evidence" style="margin-bottom:16px;"><strong>Admin Duty Separation of Duties:</strong> Operational workspaces are hidden while signed in under Admin Duty. The table below shows this account’s configured Operational Duty access when switched to Operator.</div>'
        : ''
    }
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
