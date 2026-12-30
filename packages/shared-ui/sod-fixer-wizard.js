/**
 * Guided Access & Separation of Duties Diagnostic / Fixer Wizard (Admin Duty Only)
 * (`packages/shared-ui/sod-fixer-wizard.js`)
 *
 * Scans all active tenant users via `GET /api/v1/erp/access-diagnostics`,
 * explains every SoD conflict or misconfiguration in plain English, and
 * walks the ERP Administrator step-by-step through applying live fixes.
 */

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

async function fetchJson(url) {
  const res = await fetch(url, { credentials: 'same-origin' });
  if (!res.ok) return null;
  return res.json();
}

function renderSubroleConflictsMiniTable(subroleConflicts) {
  if (!Array.isArray(subroleConflicts) || subroleConflicts.length === 0) return '';
  const rows = subroleConflicts
    .map((sc) => {
      const subroleText = (sc.subroles || []).map((s) => s.label).join(' ↔ ');
      const reasonText = (sc.reasons || []).join(' · ');
      const pairs = sc.permissionPairs || [];
      const detailsHtml = pairs.length
        ? `<details style="margin-top:3px;">
            <summary style="cursor:pointer;font-size:11px;color:var(--ux-text-secondary);user-select:none;">Permission details (${esc(pairs.length)})</summary>
            <div style="margin-top:2px;padding-left:8px;border-left:2px solid var(--ux-border);font-size:11px;color:var(--ux-text-secondary);">
              ${pairs.map((p) => `<div>${esc(p)}</div>`).join('')}
            </div>
          </details>`
        : '';
      return `<tr>
        <td style="border-top:1px solid var(--ux-border);padding:5px 12px 5px 0;font-weight:500;color:var(--ux-text-primary);vertical-align:top;">${esc(subroleText)}</td>
        <td style="border-top:1px solid var(--ux-border);padding:5px 0 5px 12px;color:var(--ux-text-secondary);vertical-align:top;">
          <div>${esc(reasonText)}</div>
          ${detailsHtml}
        </td>
      </tr>`;
    })
    .join('');
  return `<div style="margin-top:8px;overflow-x:auto;">
    <table style="width:100%;border-collapse:collapse;font-size:var(--text-xs);">
      <thead>
        <tr>
          <th scope="col" style="text-align:left;padding:3px 12px 4px 0;font-size:11px;text-transform:uppercase;letter-spacing:0.04em;color:var(--ux-text-secondary);">Conflicting Subrole(s)</th>
          <th scope="col" style="text-align:left;padding:3px 0 4px 12px;font-size:11px;text-transform:uppercase;letter-spacing:0.04em;color:var(--ux-text-secondary);">Why It Conflicts</th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>
  </div>`;
}

function renderUsersOverviewTable(usersSummary) {
  if (!Array.isArray(usersSummary) || usersSummary.length === 0) return '';
  const rows = usersSummary
    .map((u) => {
      const roleLabels = [];
      if (u.isErpAdmin) roleLabels.push('Admin Duty');
      for (const cr of u.customRoles || []) roleLabels.push(cr.name);
      const rolesText = roleLabels.length ? roleLabels.join(', ') : 'Standard Grants';
      const tierText = (u.accessTiers || ['general']).map((t) => t.charAt(0).toUpperCase() + t.slice(1)).join(', ');
      const fieldText = (u.fieldScopes || []).length ? ` · ${u.fieldScopes.length} sensitive field group${u.fieldScopes.length === 1 ? '' : 's'}` : '';
      const sodHtml = u.conflictCount > 0
        ? `<span class="entry-status-pill entry-status-pill--awaiting">${esc(u.conflictCount)} Conflict${u.conflictCount === 1 ? '' : 's'}</span>`
        : '<span class="entry-status-pill entry-status-pill--posted">SoD Clean</span>';
      return `<tr>
        <td><strong>${esc(u.displayName)}</strong><br/><span class="v2-muted" style="font-size:var(--text-xs);">${esc(u.username)}</span></td>
        <td>${esc(rolesText)}</td>
        <td>${esc(u.subroleCount)} active subrole${u.subroleCount === 1 ? '' : 's'}</td>
        <td style="font-size:var(--text-xs);color:var(--ux-text-secondary);">${esc(tierText)}${esc(fieldText)}</td>
        <td>${sodHtml}</td>
      </tr>`;
    })
    .join('');

  return `<div style="margin-bottom:16px;">
    <h3 style="margin:0 0 8px;font-size:var(--text-sm);">Active Users — Subroles &amp; SoD Posture</h3>
    <div class="v2-table-wrap">
      <table class="v2-table">
        <thead>
          <tr>
            <th scope="col">User</th>
            <th scope="col">Assigned Roles</th>
            <th scope="col">Effective Subroles</th>
            <th scope="col">Data Access</th>
            <th scope="col">SoD Status</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  </div>`;
}

function severityPill(severity) {
  if (severity === 'BLOCKING') {
    return '<span class="entry-status-pill entry-status-pill--failed">Needs Action</span>';
  }
  if (severity === 'WARNING') {
    return '<span class="entry-status-pill entry-status-pill--awaiting">Warning</span>';
  }
  return '<span class="entry-status-pill entry-status-pill--draft">Advisory</span>';
}

async function applyFixAction(fix) {
  if (fix.actionType === 'SET_GOVERNANCE_MODE') {
    const settingsData = await fetchJson('/api/v1/erp/settings');
    const curCtx = settingsData?.entityContext || {
      entityType: 'INDIVIDUAL_PERSONAL',
      bookPurpose: 'HOUSEHOLD',
      taxRegistrations: { gstRegistered: false },
    };
    const res = await fetch('/api/v1/erp/entity-conversion/apply', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
      },
      credentials: 'same-origin',
      body: JSON.stringify({
        targetContext: {
          entityType: curCtx.entityType,
          bookPurpose: curCtx.bookPurpose,
          taxRegistrations: curCtx.taxRegistrations || { gstRegistered: Boolean(curCtx.gstRegistered) },
          governanceMode: fix.targetMode,
        },
        confirmConversion: true,
      }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(body.error || `Unable to update governance mode (HTTP ${res.status}).`);
    }
    return `Governance mode switched to ${
      fix.targetMode === 'SOD_DISABLED'
        ? 'SoD Disabled (Deliberate Override)'
        : fix.targetMode === 'SINGLE_OWNER'
          ? 'Single-Owner (Solo)'
          : fix.targetMode === 'TWO_PARTY_FOUR_EYES'
            ? 'Two-Party (Co-Owner / Four-Eyes)'
            : 'Business (Maker / Checker)'
    }.`;
  }

  if (fix.actionType === 'SET_MODULE_ROLE') {
    const currentRes = await fetchJson(`/api/v1/erp/users/${encodeURIComponent(fix.userId)}/grants`);
    const existingModules = currentRes?.grants?.modules || {};
    const existingMod = existingModules[fix.moduleKey] || {};
    const nextModules = {
      ...existingModules,
      [fix.moduleKey]: {
        operationalRole: fix.targetRole,
        domainRole: existingMod.domainRole || '',
        isModuleAdmin: Boolean(existingMod.isModuleAdmin),
      },
    };
    const res = await fetch(`/api/v1/erp/users/${encodeURIComponent(fix.userId)}/grants`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
      },
      credentials: 'same-origin',
      body: JSON.stringify({
        isErpAdmin: currentRes?.grants?.isErpAdmin,
        modules: nextModules,
      }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(body.error || `Unable to update module role (HTTP ${res.status}).`);
    }
    return `Updated role to ${fix.targetRole} and re-verified permissions.`;
  }

  if (fix.actionType === 'OPEN_LINK' && fix.href) {
    window.location.assign(fix.href);
    return 'Opening destination…';
  }

  throw new Error('Unsupported fix action.');
}

/**
 * Renders the interactive Access & SoD Diagnostic / Fixer Wizard.
 *
 * @param {HTMLElement} container
 * @param {object} options
 * @param {() => Promise<void>} [options.onChanged] - Called after any live fix is applied so parent views refresh
 */
export async function renderSodFixerWizard(container, { onChanged, onOpenUsers } = {}) {
  if (!container) return;

  let diag = null;
  let loadError = '';
  let mode = 'overview'; // 'overview' | 'wizard' | 'done'
  let stepIndex = 0;
  let selectedFixId = '';
  let busy = false;
  let statusMsg = '';
  let statusIsErr = false;
  let appliedCount = 0;
  let skippedIds = new Set();

  async function scan() {
    loadError = '';
    const data = await fetchJson('/api/v1/erp/access-diagnostics');
    if (!data) {
      loadError = 'Could not load access diagnostics. Make sure you are signed in under Admin Duty.';
      return;
    }
    diag = data;
  }

  function getActiveFindings() {
    if (!diag) return [];
    // Prioritize BLOCKING and WARNING first; show ADVISORY if no blocking/warning exist
    const actionable = (diag.findings || []).filter((f) => f.severity === 'BLOCKING' || f.severity === 'WARNING');
    return actionable.length ? actionable : (diag.findings || []);
  }

  function selectDefaultFix(finding) {
    if (!finding || !Array.isArray(finding.fixes) || !finding.fixes.length) {
      selectedFixId = '';
      return;
    }
    const rec = finding.fixes.find((fx) => fx.recommended) || finding.fixes[0];
    selectedFixId = rec.id;
  }

  function render() {
    if (loadError) {
      container.innerHTML = `<section class="v2-card">
        <div class="entry-control-evidence entry-control-evidence--danger">${esc(loadError)}</div>
      </section>`;
      return;
    }

    if (!diag) {
      container.innerHTML = `<section class="v2-card"><p class="v2-muted">Scanning users and Separation of Duties rules…</p></section>`;
      return;
    }

    const { summary, findings, usersSummary = [] } = diag;
    const actionable = getActiveFindings();

    if (mode === 'overview') {
      const bannerClass = summary.blockingCount > 0
        ? 'entry-control-evidence--warning'
        : summary.warningCount > 0
          ? 'entry-control-evidence--warning'
          : '';
      const headline = summary.healthy
        ? `All clear — 0 blocking issues across ${summary.usersScanned} active ${summary.usersScanned === 1 ? 'user' : 'users'}.`
        : `${summary.blockingCount} blocking ${summary.blockingCount === 1 ? 'issue' : 'issues'}${summary.warningCount ? ` and ${summary.warningCount} ${summary.warningCount === 1 ? 'warning' : 'warnings'}` : ''} found across ${summary.usersScanned} active ${summary.usersScanned === 1 ? 'user' : 'users'}.`;

      container.innerHTML = `<section class="v2-card" aria-labelledby="sod-wizard-title">
        <div class="v2-card-header">
          <div>
            <h2 id="sod-wizard-title">Access &amp; Separation of Duties Diagnostic</h2>
            <p class="v2-muted">Checks every active user’s permission graph for Separation of Duties conflicts and missing access, then guides you through fixing them.</p>
          </div>
          <div class="v2-wb-actions">
            <button type="button" class="v2-btn v2-btn--secondary" id="sod-rescan-btn">Re-scan</button>
            ${
              actionable.length
                ? `<button type="button" class="v2-btn v2-btn--primary" id="sod-start-wizard-btn">Start Guided Fix (${esc(actionable.length)})</button>`
                : ''
            }
          </div>
        </div>
        ${
          statusMsg
            ? `<div class="entry-control-evidence ${statusIsErr ? 'entry-control-evidence--danger' : ''}" role="status" style="margin-bottom:16px;">${esc(statusMsg)}</div>`
            : ''
        }
        <div class="entry-control-evidence ${bannerClass}" style="margin-bottom:16px;">
          <strong>${esc(headline)}</strong>
          ${
            summary.advisoryCount && summary.healthy
              ? `<p class="v2-muted" style="margin:6px 0 0;">${esc(summary.advisoryCount)} residual-risk ${summary.advisoryCount === 1 ? 'advisory' : 'advisories'} under Single-Owner mode (review compensating controls and accountable-owner acknowledgement).</p>`
              : ''
          }
        </div>
        ${renderUsersOverviewTable(usersSummary)}
        ${
          findings.length
            ? `<div class="v2-stack">
                ${findings
                  .map((f, idx) => {
                    const subroleTableHtml = renderSubroleConflictsMiniTable(f.subroleConflicts);
                    const detailsList = !subroleTableHtml && Array.isArray(f.details) && f.details.length > 1
                      ? `<details style="margin-top:8px;">
                          <summary class="v2-muted" style="cursor:pointer;font-size:var(--text-xs);font-weight:600;">View ${esc(f.details.length)} overlapping rules</summary>
                          <ul class="v2-muted" style="margin:6px 0 0;padding-left:18px;font-size:var(--text-xs);">
                            ${f.details.map((d) => `<li style="margin-bottom:4px;">${esc(d)}</li>`).join('')}
                          </ul>
                        </details>`
                      : '';
                    return `<article style="display:flex;justify-content:space-between;align-items:flex-start;gap:16px;padding:14px 16px;border:1px solid var(--ux-border-subtle);border-radius:10px;background:var(--ux-bg-elevated);">
                      <div style="min-width:0;flex:1;">
                        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:4px;">
                          ${severityPill(f.severity)}
                          <strong>${esc(f.title)}</strong>
                        </div>
                        <p class="v2-muted" style="margin:0;">${esc(f.summary)}</p>
                        ${subroleTableHtml}
                        ${detailsList}
                      </div>
                      <div style="flex-shrink:0;">
                        <button type="button" class="v2-btn v2-btn--secondary" data-sod-jump="${idx}">Fix &rarr;</button>
                      </div>
                    </article>`;
                  })
                  .join('')}
              </div>`
            : ''
        }
      </section>`;

      document.getElementById('sod-rescan-btn')?.addEventListener('click', async () => {
        statusMsg = '';
        await scan();
        render();
      });

      document.getElementById('sod-start-wizard-btn')?.addEventListener('click', () => {
        mode = 'wizard';
        stepIndex = 0;
        skippedIds = new Set();
        appliedCount = 0;
        statusMsg = '';
        statusIsErr = false;
        selectDefaultFix(actionable[0]);
        render();
      });

      container.querySelectorAll('[data-sod-jump]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const targetFinding = findings[Number(btn.getAttribute('data-sod-jump'))];
          if (!targetFinding) return;
          mode = 'wizard';
          const idxInActionable = actionable.findIndex((f) => f.id === targetFinding.id);
          stepIndex = idxInActionable >= 0 ? idxInActionable : 0;
          statusMsg = '';
          statusIsErr = false;
          selectDefaultFix(actionable[stepIndex] || targetFinding);
          render();
        });
      });
      return;
    }

    if (mode === 'wizard') {
      const remaining = actionable.filter((f) => !skippedIds.has(f.id));
      const finding = remaining[stepIndex] || remaining[0];
      if (!finding) {
        mode = 'done';
        render();
        return;
      }
      if (!selectedFixId || !finding.fixes.some((fx) => fx.id === selectedFixId)) {
        selectDefaultFix(finding);
      }

      const twoPartyHtml = finding.twoPartyMatrix
        ? `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:12px;margin-bottom:16px;">
            <div class="v2-card" style="padding:14px 16px;margin:0;">
              <strong style="display:block;margin-bottom:6px;">What CAN be separated (2 people)</strong>
              <ul class="v2-muted" style="margin:0;padding-left:18px;font-size:var(--text-sm);">
                ${(finding.twoPartyMatrix.canSeparate || []).map((item) => `<li style="margin-bottom:4px;">${esc(item)}</li>`).join('')}
              </ul>
            </div>
            <div class="v2-card" style="padding:14px 16px;margin:0;border-color:var(--ux-pill-awaiting-fg, #b45309);">
              <strong style="display:block;margin-bottom:6px;">What CANNOT be separated (needs 3+ people)</strong>
              <ul class="v2-muted" style="margin:0;padding-left:18px;font-size:var(--text-sm);">
                ${(finding.twoPartyMatrix.cannotSeparate || []).map((item) => `<li style="margin-bottom:4px;">${esc(item)}</li>`).join('')}
              </ul>
            </div>
          </div>`
        : '';

      const displayPos = Math.min(stepIndex + 1, remaining.length);
      container.innerHTML = `<section class="v2-card" aria-labelledby="sod-step-title">
        <div class="v2-card-header">
          <div>
            <p class="v2-muted" style="margin:0 0 4px;font-weight:600;">Guided Fixer · Issue ${esc(displayPos)} of ${esc(remaining.length)}</p>
            <h2 id="sod-step-title">${esc(finding.title)}</h2>
          </div>
          <div class="v2-wb-actions">
            ${severityPill(finding.severity)}
            <button type="button" class="v2-btn v2-btn--ghost" id="sod-exit-wizard-btn">Back to Overview</button>
          </div>
        </div>
        ${
          statusMsg
            ? `<div class="entry-control-evidence ${statusIsErr ? 'entry-control-evidence--danger' : ''}" role="status" style="margin-bottom:16px;">${esc(statusMsg)}</div>`
            : ''
        }
        <div class="entry-control-evidence entry-control-evidence--warning" style="margin-bottom:16px;">
          <strong>What’s happening:</strong> ${esc(finding.summary)}
          <p class="v2-muted" style="margin:6px 0 0;"><strong>Why it matters:</strong> ${esc(finding.whyItMatters)}</p>
        </div>
        ${twoPartyHtml}
        <fieldset style="border:none;padding:0;margin:0 0 18px;">
          <legend style="font-weight:600;margin-bottom:10px;">Choose how you’d like to resolve this:</legend>
          <div class="v2-stack">
            ${finding.fixes
              .map(
                (fx) => `<label class="v2-card" style="display:flex;gap:12px;align-items:flex-start;padding:14px 16px;cursor:pointer;margin:0;border-color:${fx.id === selectedFixId ? 'var(--ux-accent)' : 'var(--ux-border-subtle)'};">
                  <input type="radio" name="sod-fix-choice" value="${esc(fx.id)}" ${fx.id === selectedFixId ? 'checked' : ''} style="margin-top:3px;min-width:18px;min-height:18px;" />
                  <div>
                    <div style="font-weight:600;">${esc(fx.label)} ${fx.recommended ? '<span class="entry-status-pill entry-status-pill--posted" style="margin-left:6px;">Recommended</span>' : ''}</div>
                    <div class="v2-muted" style="margin-top:4px;">${esc(fx.description)}</div>
                  </div>
                </label>`
              )
              .join('')}
          </div>
        </fieldset>
        <div class="v2-wb-actions" style="justify-content:space-between;">
          <button type="button" class="v2-btn v2-btn--secondary" id="sod-skip-btn" ${busy ? 'disabled' : ''}>Skip for Now</button>
          <button type="button" class="v2-btn v2-btn--primary" id="sod-apply-btn" ${busy || !selectedFixId ? 'disabled' : ''}>${busy ? 'Applying & Re-scanning…' : 'Apply Fix & Re-scan'}</button>
        </div>
      </section>`;

      document.getElementById('sod-exit-wizard-btn')?.addEventListener('click', () => {
        mode = 'overview';
        statusMsg = '';
        render();
      });

      container.querySelectorAll('input[name="sod-fix-choice"]').forEach((radio) => {
        radio.addEventListener('change', () => {
          selectedFixId = radio.value;
          render();
        });
      });

      document.getElementById('sod-skip-btn')?.addEventListener('click', () => {
        skippedIds.add(finding.id);
        statusMsg = '';
        statusIsErr = false;
        const nextRemaining = actionable.filter((f) => !skippedIds.has(f.id));
        if (!nextRemaining.length) {
          mode = 'done';
        } else {
          stepIndex = 0;
          selectDefaultFix(nextRemaining[0]);
        }
        render();
      });

      document.getElementById('sod-apply-btn')?.addEventListener('click', async () => {
        const chosen = finding.fixes.find((fx) => fx.id === selectedFixId);
        if (!chosen) return;
        if (chosen.actionType === 'OPEN_LINK' && chosen.href === '/settings.html#users' && typeof onOpenUsers === 'function') {
          mode = 'overview';
          render();
          onOpenUsers();
          return;
        }
        if (chosen.actionType === 'CONTINUE_ROLE_SPLIT') {
          skippedIds.add(finding.id);
          const nextRemaining = actionable.filter((f) => !skippedIds.has(f.id));
          statusMsg = 'Staying in Strict Maker / Checker mode — split each workspace role between your two users below.';
          statusIsErr = false;
          if (!nextRemaining.length) {
            mode = 'done';
          } else {
            stepIndex = 0;
            selectDefaultFix(nextRemaining[0]);
          }
          render();
          return;
        }
        busy = true;
        statusMsg = '';
        statusIsErr = false;
        render();
        try {
          const msg = await applyFixAction(chosen);
          appliedCount += 1;
          await scan();
          if (typeof onChanged === 'function') {
            await onChanged();
          }
          const refreshedActionable = getActiveFindings().filter((f) => !skippedIds.has(f.id));
          statusMsg = msg;
          statusIsErr = false;
          if (!refreshedActionable.length || (diag?.summary?.healthy)) {
            mode = 'done';
          } else {
            stepIndex = 0;
            selectDefaultFix(refreshedActionable[0]);
          }
        } catch (err) {
          statusMsg = err.message || 'Could not apply fix.';
          statusIsErr = true;
        } finally {
          busy = false;
          render();
        }
      });
      return;
    }

    // Done / Verification view
    container.innerHTML = `<section class="v2-card" aria-labelledby="sod-done-title">
      <div class="v2-card-header">
        <div>
          <h2 id="sod-done-title">${summary.healthy ? 'Access & Separation of Duties Verified' : 'Guided Fixer Complete'}</h2>
          <p class="v2-muted">Applied ${esc(appliedCount)} ${appliedCount === 1 ? 'fix' : 'fixes'}${skippedIds.size ? ` · Skipped ${esc(skippedIds.size)}` : ''}.</p>
        </div>
        <button type="button" class="v2-btn v2-btn--primary" id="sod-done-back-btn">View Full Summary</button>
      </div>
      ${
        statusMsg
          ? `<div class="entry-control-evidence" role="status" style="margin-bottom:14px;">${esc(statusMsg)}</div>`
          : ''
      }
      <div class="entry-control-evidence ${summary.healthy ? '' : 'entry-control-evidence--warning'}">
        ${
          summary.healthy
            ? `<strong>0 blocking issues remain across ${esc(summary.usersScanned)} active ${summary.usersScanned === 1 ? 'user' : 'users'}.</strong> Your permission graph is healthy.`
            : `<strong>${esc(summary.blockingCount)} blocking ${summary.blockingCount === 1 ? 'issue' : 'issues'} still remain.</strong> You can return to the summary to fix skipped items anytime.`
        }
      </div>
    </section>`;

    document.getElementById('sod-done-back-btn')?.addEventListener('click', () => {
      mode = 'overview';
      render();
    });
  }

  render();
  await scan();
  render();
}
