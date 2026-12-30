/**
 * Subrole-First Effective Access Inspector (`packages/shared-ui/v2-effective-access.js`, ADR-0035)
 *
 * Mounted inside Administration -> People & Access -> Effective Access (`#settings:people`).
 * Displays a clean, row-based view of any active user's effective Resource Subroles
 * (combining module grants + assigned custom roles), Account Confidentiality Tiers,
 * Sensitive Field Groups, and Subrole-native SoD conflicts — with an optional toggle
 * to open the visual Interactive Graph & World Map explorer (`renderPermissionDagExplorer`).
 *
 * Pure ES module, zero inline event handlers, strict CSP compliance.
 */

import { renderPermissionDagExplorer } from '/erp-shared/permission-dag-explorer.js';

const MODULE_SORT_ORDER = Object.freeze([
  'books',
  'treasury',
  'receivables',
  'payables',
  'payroll',
  'tax',
  'stock',
  'projects',
  'assets',
  'leases',
  'loans',
  'investments',
  'settings',
]);

const ACTION_LABELS = Object.freeze({
  lookup: 'Look up',
  read: 'View',
  read_policy: 'View policy',
  create: 'Create',
  edit: 'Edit',
  draft: 'Draft',
  acknowledge_warning: 'Acknowledge warning',
  prepare_exception: 'Prepare exception',
  approve: 'Approve',
  approve_override: 'Approve override',
  release: 'Release',
  void: 'Void / Reverse',
  manage: 'Manage',
  manage_policy: 'Manage policy',
});

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function moduleIndex(modKey) {
  const idx = MODULE_SORT_ORDER.indexOf(modKey);
  return idx === -1 ? MODULE_SORT_ORDER.length : idx;
}

async function fetchJson(url) {
  const res = await fetch(url, { credentials: 'same-origin' });
  if (!res.ok) return null;
  return res.json();
}

export async function renderV2EffectiveAccess(container, capPayload = {}, { onOpenUsers, onOpenOrg } = {}) {
  if (!container) return;

  let payload = null;
  let loadError = '';
  let selectedUserId = null;
  let moduleFilter = '';
  let showGraphExplorer = false;

  async function load(userId = null) {
    loadError = '';
    const qs = userId ? `?userId=${encodeURIComponent(userId)}` : '';
    const data = await fetchJson(`/api/v1/erp/permission-tree${qs}`);
    if (!data) {
      loadError = 'Could not load effective access. Ensure you are signed in under Admin Duty.';
      return;
    }
    payload = data;
    selectedUserId = data.selectedUser?.id ?? null;
  }

  function render() {
    if (loadError) {
      container.innerHTML = `<div class="entry-control-evidence entry-control-evidence--danger">${esc(loadError)}</div>`;
      return;
    }
    if (!payload) {
      container.innerHTML = '<p class="v2-muted">Loading Effective Access&hellip;</p>';
      return;
    }

    const users = payload.users || [];
    const sel = payload.selectedUser || {};
    const allSubroles = [...(payload.effectiveSubroles || [])].sort(
      (a, b) => moduleIndex(a.module) - moduleIndex(b.module) || a.resourceLabel.localeCompare(b.resourceLabel)
    );
    const conflicts = payload.subroleSodConflicts || [];

    const tierLabelMap = new Map((payload.accountAccessTiers || []).map((t) => [t.key, t.label]));
    const scopeLabelMap = new Map((payload.sensitiveFieldGroups || []).map((g) => [g.key, g.label]));

    const modCounts = new Map();
    for (const sr of allSubroles) {
      if (!modCounts.has(sr.module)) modCounts.set(sr.module, { label: sr.moduleLabel, count: 0 });
      modCounts.get(sr.module).count += 1;
    }
    const modFilterOptions = [...modCounts.entries()]
      .sort((a, b) => moduleIndex(a[0]) - moduleIndex(b[0]))
      .map(([modKey, info]) => `<option value="${esc(modKey)}" ${moduleFilter === modKey ? 'selected' : ''}>${esc(info.label)} (${esc(info.count)})</option>`)
      .join('');

    const visibleSubroles = moduleFilter
      ? allSubroles.filter((sr) => sr.module === moduleFilter)
      : allSubroles;

    let lastMod = null;
    const subroleRowsHtml = visibleSubroles.length === 0
      ? '<tr><td colspan="4" class="v2-muted">No active operational subroles for this user in the selected scope.</td></tr>'
      : visibleSubroles
          .map((sr, idx) => {
            const isFirstMod = sr.module !== lastMod;
            lastMod = sr.module;
            const borderTop = isFirstMod && idx > 0
              ? 'border-top:1px solid var(--ux-border-strong);'
              : 'border-top:1px solid var(--ux-border);';
            const permsText = (sr.actions || []).map((a) => ACTION_LABELS[a] || a).join(' · ');
            const subroleStyle = sr.hasIntraSod
              ? 'color:var(--ux-warning-text,#92400e);font-weight:600;'
              : 'color:var(--ux-text-primary);font-weight:500;';
            return `<tr>
              <td style="${borderTop}padding:7px 12px 7px 0;font-weight:600;white-space:nowrap;width:170px;vertical-align:top;">${isFirstMod ? esc(sr.moduleLabel) : ''}</td>
              <td style="${borderTop}padding:7px 12px;color:var(--ux-text-secondary);white-space:nowrap;width:160px;vertical-align:top;">${esc(sr.resourceLabel)}</td>
              <td style="${borderTop}padding:7px 12px;${subroleStyle}vertical-align:top;">${esc(sr.label)}</td>
              <td style="${borderTop}padding:7px 0 7px 12px;color:var(--ux-text-secondary);vertical-align:top;">${esc(permsText)}</td>
            </tr>`;
          })
          .join('');

    const conflictsHtml = conflicts.length === 0
      ? '<div class="entry-control-evidence" role="status"><strong>SoD Clean:</strong> No Separation of Duties conflicts detected for this user.</div>'
      : `<details open style="border:1px solid var(--ux-border);border-left:3px solid var(--ux-warning,#d97706);border-radius:8px;background:var(--ux-surface);padding:10px 14px;">
          <summary style="cursor:pointer;font-weight:600;font-size:var(--text-xs);">
            ${esc(conflicts.length)} Separation of Duties conflict${conflicts.length === 1 ? '' : 's'}
          </summary>
          <div style="margin-top:8px;overflow-x:auto;">
            <table style="width:100%;border-collapse:collapse;font-size:var(--text-xs);">
              <thead>
                <tr>
                  <th scope="col" style="text-align:left;padding:4px 12px 6px 0;font-size:11px;text-transform:uppercase;letter-spacing:0.04em;color:var(--ux-text-secondary);">Scope</th>
                  <th scope="col" style="text-align:left;padding:4px 12px 6px;font-size:11px;text-transform:uppercase;letter-spacing:0.04em;color:var(--ux-text-secondary);">Conflicting Subrole(s)</th>
                  <th scope="col" style="text-align:left;padding:4px 0 6px 12px;font-size:11px;text-transform:uppercase;letter-spacing:0.04em;color:var(--ux-text-secondary);">Why It Conflicts</th>
                </tr>
              </thead>
              <tbody>
                ${conflicts
                  .map((c) => {
                    const srText = (c.subroles || []).map((s) => s.label).join(' ↔ ');
                    const reasonText = (c.reasons || []).join(' · ');
                    const pairs = c.permissionPairs || [];
                    const detailsHtml = pairs.length
                      ? `<details style="margin-top:3px;">
                          <summary style="cursor:pointer;font-size:11px;color:var(--ux-text-secondary);user-select:none;">Permission details (${esc(pairs.length)})</summary>
                          <div style="margin-top:2px;padding-left:8px;border-left:2px solid var(--ux-border);font-size:11px;color:var(--ux-text-secondary);">
                            ${pairs.map((p) => `<div>${esc(p)}</div>`).join('')}
                          </div>
                        </details>`
                      : '';
                    return `<tr>
                      <td style="border-top:1px solid var(--ux-border);padding:6px 12px 6px 0;font-weight:600;white-space:nowrap;vertical-align:top;">${esc(c.scope)}</td>
                      <td style="border-top:1px solid var(--ux-border);padding:6px 12px;font-weight:500;vertical-align:top;">${esc(srText)}</td>
                      <td style="border-top:1px solid var(--ux-border);padding:6px 0 6px 12px;color:var(--ux-text-secondary);vertical-align:top;">
                        <div>${esc(reasonText)}</div>
                        ${detailsHtml}
                      </td>
                    </tr>`;
                  })
                  .join('')}
              </tbody>
            </table>
          </div>
        </details>`;

    const customRoleNames = (sel.customRoles || []).map((r) => r.name);
    const tierLabels = (sel.accessTiers || ['general']).map((k) => tierLabelMap.get(k) || k).join(', ');
    const scopeLabels = (sel.fieldScopes || []).length
      ? (sel.fieldScopes || []).map((k) => scopeLabelMap.get(k) || k).join(', ')
      : 'None';
    const duties = [];
    if (sel.hasOperationalDuty !== false) duties.push('Operational Duty');
    if (sel.hasAdminDuty) duties.push('Admin Duty');

    container.innerHTML = `<div class="v2-stack" id="v2-effective-access">
      <div class="v2-card-header" style="margin-bottom:4px;">
        <div>
          <h3>Effective Access by User</h3>
          <p class="v2-muted">Inspect a user's resolved Resource Subroles (combining module grants and custom roles), Data Access tiers, Sensitive Field Groups, and SoD posture.</p>
        </div>
        <div class="v2-wb-actions">
          <button type="button" class="v2-btn v2-btn--secondary" id="v2-ea-toggle-graph-btn">
            ${showGraphExplorer ? 'Back to Subrole Table' : 'Visual Graph Explorer'}
          </button>
        </div>
      </div>

      ${
        showGraphExplorer
          ? '<div id="v2-ea-graph-mount"></div>'
          : `<div style="display:flex;flex-wrap:wrap;gap:12px 16px;align-items:flex-end;">
              <label style="display:flex;flex-direction:column;gap:4px;font-size:var(--text-xs);font-weight:600;color:var(--ux-text-secondary);">
                <span>User</span>
                <select id="v2-ea-user-select" class="v2-input" style="width:260px;min-height:36px;padding:6px 32px 6px 10px;font-size:var(--text-sm);">
                  ${users
                    .map((u) => `<option value="${esc(u.id)}" ${String(u.id) === String(selectedUserId) ? 'selected' : ''}>${esc(u.displayName)} (${esc(u.username)})</option>`)
                    .join('')}
                </select>
              </label>
              <label style="display:flex;flex-direction:column;gap:4px;font-size:var(--text-xs);font-weight:600;color:var(--ux-text-secondary);">
                <span>Module</span>
                <select id="v2-ea-module-filter" class="v2-input" style="width:220px;min-height:36px;padding:6px 32px 6px 10px;font-size:var(--text-sm);">
                  <option value="" ${moduleFilter === '' ? 'selected' : ''}>All modules (${esc(allSubroles.length)} subroles)</option>
                  ${modFilterOptions}
                </select>
              </label>
            </div>

            <div class="entry-control-evidence" style="font-size:var(--text-xs);line-height:1.6;">
              <div><strong>Duties:</strong> ${esc(duties.join(' · ') || 'None')} &nbsp;·&nbsp; <strong>Custom Roles:</strong> ${esc(customRoleNames.length ? customRoleNames.join(', ') : 'None')}</div>
              <div><strong>Account Tiers:</strong> ${esc(tierLabels)} &nbsp;·&nbsp; <strong>Sensitive Field Groups:</strong> ${esc(scopeLabels)}</div>
            </div>

            ${conflictsHtml}

            <div class="v2-table-wrap">
              <table style="width:100%;border-collapse:collapse;font-size:var(--text-xs);">
                <thead>
                  <tr>
                    <th scope="col" style="text-align:left;padding:6px 12px 6px 0;font-size:11px;text-transform:uppercase;letter-spacing:0.04em;color:var(--ux-text-secondary);">Module</th>
                    <th scope="col" style="text-align:left;padding:6px 12px;font-size:11px;text-transform:uppercase;letter-spacing:0.04em;color:var(--ux-text-secondary);">Resource</th>
                    <th scope="col" style="text-align:left;padding:6px 12px;font-size:11px;text-transform:uppercase;letter-spacing:0.04em;color:var(--ux-text-secondary);">Effective Subrole</th>
                    <th scope="col" style="text-align:left;padding:6px 0 6px 12px;font-size:11px;text-transform:uppercase;letter-spacing:0.04em;color:var(--ux-text-secondary);">Permissions</th>
                  </tr>
                </thead>
                <tbody>${subroleRowsHtml}</tbody>
              </table>
            </div>`
      }
    </div>`;

    container.querySelector('#v2-ea-toggle-graph-btn')?.addEventListener('click', () => {
      showGraphExplorer = !showGraphExplorer;
      render();
    });

    if (showGraphExplorer) {
      const mount = container.querySelector('#v2-ea-graph-mount');
      if (mount) {
        renderPermissionDagExplorer(mount, capPayload, { onOpenUsers, onOpenOrg });
      }
      return;
    }

    container.querySelector('#v2-ea-user-select')?.addEventListener('change', async (e) => {
      selectedUserId = Number(e.target.value);
      moduleFilter = '';
      await load(selectedUserId);
      render();
    });

    container.querySelector('#v2-ea-module-filter')?.addEventListener('change', (e) => {
      moduleFilter = e.target.value;
      render();
    });
  }

  container.innerHTML = '<p class="v2-muted">Loading Effective Access&hellip;</p>';
  await load();
  render();
}
