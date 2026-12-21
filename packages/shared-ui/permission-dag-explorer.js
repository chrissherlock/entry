/**
 * Interactive Permission DAG Explorer (`packages/shared-ui/permission-dag-explorer.js`)
 *
 * Renders the live server-resolved capability closure (`GET /api/v1/me/capabilities`),
 * per-module controlRole badges, SoD conflict status (BLOCKING vs INFORMATIONAL),
 * and resulting self-collapsing Workbench UI slots.
 */

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderPermissionDagExplorer(container, capPayload) {
  if (!container || !capPayload) return;
  const modules = capPayload.modules || {};
  const workbenches = capPayload.ui?.workbenches || {};
  const sodConflicts = capPayload.sodConflicts || [];

  const moduleRows = Object.entries(modules)
    .map(([modKey, mod]) => {
      const wb = workbenches[modKey] || { visible: false, tabs: [], actions: [], handoffMode: 'read_only' };
      const capCount = (mod.capabilities || []).length;
      const pillClass = wb.visible ? 'entry-status-pill--posted' : 'entry-status-pill--draft';
      const statusText = wb.visible ? `${capCount} capabilities · ${wb.handoffMode}` : 'Hidden (no read access)';
      return `<tr>
        <td><strong>${esc(mod.label || modKey)}</strong><br/><span class="v2-muted">${esc(mod.operationalRole)}${mod.domainRole ? ` · ${esc(mod.domainRole)}` : ''}</span></td>
        <td><span class="entry-status-pill ${pillClass}">${esc(statusText)}</span></td>
        <td>${wb.defaultLandingTab ? `<code>${esc(wb.defaultLandingTab)}</code>` : '<span class="v2-muted">—</span>'}</td>
        <td>${wb.showTopActionBar ? `${wb.actions.length} action(s)` : '<span class="v2-muted">Collapsed</span>'}</td>
      </tr>`;
    })
    .join('');

  const sodHtml = sodConflicts.length
    ? sodConflicts
        .map(
          (c) => `<div class="entry-control-evidence ${c.severity === 'BLOCKING' ? 'entry-control-evidence--warning' : ''}">
            <strong>${esc(c.severity)}:</strong> ${esc(c.reason)} (<code>${esc(c.a)}</code> ↔ <code>${esc(c.b)}</code>)
          </div>`
        )
        .join('')
    : '<div class="entry-control-evidence">Zero active Segregation of Duties conflicts on your current capability closure.</div>';

  container.innerHTML = `<section class="v2-card" aria-labelledby="dag-explorer-title">
    <div class="v2-card-header">
      <div>
        <h2 id="dag-explorer-title">Interactive Permission DAG &amp; Capability Composition</h2>
        <p class="v2-muted">Governance Mode: <strong>${esc(capPayload.governanceMode)}</strong> · UI Profile: <strong>${esc(capPayload.uiProfile)}</strong> · Resolved Capabilities: <strong>${(capPayload.capabilities || []).length}</strong></p>
      </div>
    </div>
    <div class="v2-stack">${sodHtml}</div>
    <div class="v2-table-wrap">
      <table class="v2-table">
        <thead>
          <tr>
            <th scope="col">Module &amp; Grant</th>
            <th scope="col">Closure &amp; Handoff Mode</th>
            <th scope="col">Default Landing Tab</th>
            <th scope="col">Top Action Bar</th>
          </tr>
        </thead>
        <tbody>${moduleRows}</tbody>
      </table>
    </div>
  </section>`;
}
