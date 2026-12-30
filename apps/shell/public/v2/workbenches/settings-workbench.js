/**
 * Canonical 5-Tab Tenant Settings & IAM Workbench (v2.0 "Daintree")
 * (`apps/shell/public/v2/workbenches/settings-workbench.js`)
 *
 * Implements Stage 5.2 Tenant Settings Split:
 * 1. My Preferences
 * 2. Organisation (Entity-Level SoD Governance Mode)
 * 3. People & Access (embeds Interactive Permission DAG Explorer + Service Principals)
 * 4. Accounting Configuration (Posting Rules & GL mappings)
 * 5. Tenant Diagnostics (Admin Duty / audit.view gated: 12-module health + request traces)
 *
 * Strict ADR-0005/0021/0022 boundary: NEVER exposes Platform Catalog Administration.
 */

import { renderSodFixerWizard } from '/erp-shared/sod-fixer-wizard.js';
import { renderV2UsersManager } from '/erp-shared/v2-users-manager.js';
import { renderV2RolesManager } from '/erp-shared/v2-roles-manager.js';
import { renderV2EffectiveAccess } from '/erp-shared/v2-effective-access.js';
import { renderSystemBlueprintOverview } from '/erp-shared/system-blueprint-overview.js';
import { renderV2RequestTraces, renderV2AuditTrail } from '/erp-shared/v2-diagnostics-views.js';
import {
  COLOR_PALETTES,
  getPalettesForMode,
  getSavedPaletteForMode,
  setPaletteForMode,
} from '/erp-shared/palettes.js';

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

export async function renderSettingsWorkbench(root, capPayload, initialTab = null) {
  const isAdminDuty = String(capPayload.activeDuty || '').toLowerCase() === 'admin';
  const tabs = isAdminDuty
    ? [
        { id: 'organisation', label: 'Organisation' },
        { id: 'people', label: 'People & Access' },
        { id: 'accounting', label: 'Accounting Configuration' },
        { id: 'diagnostics', label: 'Tenant Diagnostics' },
        { id: 'preferences', label: 'My Preferences' },
      ]
    : [{ id: 'preferences', label: 'My Preferences' }];

  const validIds = new Set(tabs.map((t) => t.id));
  let activeTab = initialTab && validIds.has(initialTab) ? initialTab : tabs[0].id;
  let peopleSubTab = 'users'; // 'users' | 'sod' | 'access'
  let diagSubTab = 'health'; // 'health' | 'blueprint'
  const canViewFullDag = Boolean(
    capPayload.capabilities?.includes('settings:dag:read') || capPayload.isErpAdmin
  );
  let paletteEditMode = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
  let diagData = null;
  let orgStatusMsg = '';
  let orgStatusIsErr = false;
  let showDisableSodConfirm = false;
  let disableSodAck = false;

  if (activeTab === 'diagnostics') {
    fetchJson('/api/v1/erp/diagnostics').then((d) => {
      diagData = d;
      render();
    });
  }

  const SECTION_SUBTITLES = {
    organisation: 'System book type, currency, and Separation of Duties governance mode.',
    people: 'Manage end users, per-workspace roles, Separation of Duties diagnostics, and effective access.',
    accounting: 'Control-account mappings, posting rules, and account confidentiality tiers.',
    diagnostics: 'Tenant-scoped module health, whole-system blueprint, request traces, and audit trail.',
    preferences: 'Manage your personal appearance, colour schemes, and UI version preferences.',
  };

  function enhanceScrollableTabs(scopeEl) {
    scopeEl.querySelectorAll('.v2-segmented-tabs').forEach((tabBar) => {
      if (tabBar.parentElement?.classList.contains('v2-tabs-scroll-wrap')) return;
      const wrap = document.createElement('div');
      wrap.className = 'v2-tabs-scroll-wrap';
      tabBar.parentNode.insertBefore(wrap, tabBar);

      const leftBtn = document.createElement('button');
      leftBtn.type = 'button';
      leftBtn.className = 'v2-tab-scroll-btn';
      leftBtn.setAttribute('aria-label', 'Scroll tabs left');
      leftBtn.textContent = '‹';
      leftBtn.hidden = true;

      const rightBtn = document.createElement('button');
      rightBtn.type = 'button';
      rightBtn.className = 'v2-tab-scroll-btn';
      rightBtn.setAttribute('aria-label', 'Scroll tabs right');
      rightBtn.textContent = '›';
      rightBtn.hidden = true;

      wrap.appendChild(leftBtn);
      wrap.appendChild(tabBar);
      wrap.appendChild(rightBtn);

      const syncArrows = () => {
        const overflow = tabBar.scrollWidth > tabBar.clientWidth + 2;
        leftBtn.hidden = !overflow || tabBar.scrollLeft <= 2;
        rightBtn.hidden = !overflow || tabBar.scrollLeft + tabBar.clientWidth >= tabBar.scrollWidth - 2;
      };

      let hoverTimer = null;
      const startGlide = (delta) => {
        stopGlide();
        hoverTimer = setInterval(() => {
          tabBar.scrollLeft += delta;
          syncArrows();
        }, 16);
      };
      const stopGlide = () => {
        if (hoverTimer) {
          clearInterval(hoverTimer);
          hoverTimer = null;
        }
      };

      leftBtn.addEventListener('click', () => tabBar.scrollBy({ left: -160, behavior: 'smooth' }));
      rightBtn.addEventListener('click', () => tabBar.scrollBy({ left: 160, behavior: 'smooth' }));
      leftBtn.addEventListener('mouseenter', () => startGlide(-4));
      rightBtn.addEventListener('mouseenter', () => startGlide(4));
      leftBtn.addEventListener('mouseleave', stopGlide);
      rightBtn.addEventListener('mouseleave', stopGlide);

      tabBar.addEventListener('scroll', syncArrows, { passive: true });
      tabBar.addEventListener(
        'wheel',
        (e) => {
          if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && tabBar.scrollWidth > tabBar.clientWidth) {
            e.preventDefault();
            tabBar.scrollLeft += e.deltaY;
            syncArrows();
          }
        },
        { passive: false }
      );
      window.addEventListener('resize', syncArrows, { passive: true });
      requestAnimationFrame(syncArrows);
    });
  }

  const render = () => {
    let tabBody = '';
    if (activeTab === 'preferences') {
      const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
      const activeUiVersion = capPayload.uiVersion || '2.0';
      const activeUiCodename = capPayload.uiCodename || 'Daintree';
      const releases = Array.isArray(capPayload.supportedUiReleases) && capPayload.supportedUiReleases.length
        ? capPayload.supportedUiReleases
        : [
            { version: '1.0', codename: 'Kosciuszko', description: 'Classic multi-page Entry.ERP workspace' },
            { version: '2.0', codename: 'Daintree', description: 'Consolidated 16-screen Role-First Workbench' },
          ];
      const viewModeLabel =
        capPayload.bookType === 'PERSONAL' && capPayload.uiProfile === 'SIMPLIFIED_PERSONAL'
          ? 'Regular View'
          : 'Accountant View';
      const activeLightPalette = getSavedPaletteForMode('light');
      const activeDarkPalette = getSavedPaletteForMode('dark');
      const editingPaletteId = paletteEditMode === 'dark' ? activeDarkPalette : activeLightPalette;
      const modePalettes = getPalettesForMode(paletteEditMode);
      const paletteCardsHtml = modePalettes.map((pal) => {
        const isSelected = pal.id === editingPaletteId;
        const isDual = pal.modes.includes('light') && pal.modes.includes('dark');
        const [cBg, cCard, cAccent] = paletteEditMode === 'dark' ? pal.darkSwatches : pal.lightSwatches;
        return `<div data-palette-pick="${esc(pal.id)}" style="display:flex;flex-direction:column;gap:8px;padding:14px;border-radius:10px;border:2px solid ${isSelected ? 'var(--ux-accent)' : 'var(--ux-border)'};background:var(--ux-surface);color:var(--ux-text-primary);cursor:pointer;">
          <button type="button" aria-pressed="${isSelected ? 'true' : 'false'}" style="display:flex;flex-direction:column;align-items:flex-start;gap:8px;border:none;background:transparent;color:inherit;cursor:pointer;text-align:left;padding:0;width:100%;flex:1;">
            <div style="display:flex;align-items:center;gap:6px;width:100%;justify-content:space-between;">
              <span style="display:inline-flex;gap:5px;align-items:center;">
                <span style="width:20px;height:20px;border-radius:50%;background:${esc(cBg)};border:1px solid var(--ux-border-strong);display:inline-block;"></span>
                <span style="width:20px;height:20px;border-radius:50%;background:${esc(cCard)};border:1px solid var(--ux-border-strong);display:inline-block;"></span>
                <span style="width:20px;height:20px;border-radius:50%;background:${esc(cAccent)};border:1px solid var(--ux-border-strong);display:inline-block;"></span>
              </span>
              <span class="entry-status-pill ${isSelected ? 'entry-status-pill--posted' : 'entry-status-pill--draft'}">${isSelected ? 'Active' : isDual ? 'Light & Dark' : paletteEditMode === 'dark' ? 'Dark Only' : 'Light Only'}</span>
            </div>
            <div>
              <div style="font-weight:600;font-size:var(--text-sm);">${esc(pal.name)}</div>
              <div class="v2-muted" style="font-size:var(--text-xs);margin-top:2px;">${esc(pal.tagline)}</div>
            </div>
          </button>
          ${
            isDual && isSelected && activeLightPalette !== activeDarkPalette
              ? `<button type="button" class="v2-btn v2-btn--ghost" data-palette-both="${esc(pal.id)}" style="min-height:32px;padding:4px 10px;font-size:var(--text-xs);align-self:flex-start;">Use for both Light &amp; Dark</button>`
              : ''
          }
        </div>`;
      }).join('');
      const lightName = COLOR_PALETTES.find((p) => p.id === activeLightPalette)?.name || 'Entry Slate';
      const darkName = COLOR_PALETTES.find((p) => p.id === activeDarkPalette)?.name || 'Entry Slate';
      tabBody = `<div class="v2-stack">
        <div class="v2-card-header">
          <div>
            <h3>Appearance &amp; Workspace Profile</h3>
            <p class="v2-muted">Current mode: <strong>${isDark ? 'Dark' : 'Light'}</strong> · Light theme: <strong>${esc(lightName)}</strong> · Dark theme: <strong>${esc(darkName)}</strong></p>
          </div>
          <button type="button" class="v2-btn v2-btn--secondary" id="v2-settings-theme-btn">Switch to ${isDark ? 'Light' : 'Dark'} Mode</button>
        </div>
        <div>
          <h3 style="margin:0 0 4px;">Colour Schemes</h3>
          <p class="v2-muted" style="margin:0 0 10px;">Pick separate colour schemes for Light Mode and Dark Mode, or use a dual-mode theme for both. Every scheme meets AAA 7:1 contrast.</p>
          <div class="v2-segmented-tabs" role="tablist" aria-label="Configure theme for mode" style="margin-bottom:14px;">
            <button type="button" role="tab" class="v2-seg-tab" aria-selected="${paletteEditMode === 'light' ? 'true' : 'false'}" data-palette-mode="light">Light Mode Theme (${esc(lightName)})</button>
            <button type="button" role="tab" class="v2-seg-tab" aria-selected="${paletteEditMode === 'dark' ? 'true' : 'false'}" data-palette-mode="dark">Dark Mode Theme (${esc(darkName)})</button>
          </div>
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:12px;" role="group" aria-label="Choose colour scheme">
            ${paletteCardsHtml}
          </div>
        </div>
        <div class="v2-card-header">
          <div>
            <h3>Personal UI Version Preference</h3>
            <p class="v2-muted">Active for your account only: <strong>v${esc(activeUiVersion)} "${esc(activeUiCodename)}"</strong>. Switching does not affect other users on this system.</p>
          </div>
          <div class="v2-wb-actions" role="group" aria-label="Choose personal UI version">
            ${releases
              .map(
                (rel) => `<button type="button" class="v2-btn ${rel.version === activeUiVersion ? 'v2-btn--primary' : 'v2-btn--secondary'}" data-ui-version-pick="${esc(rel.version)}" aria-pressed="${rel.version === activeUiVersion ? 'true' : 'false'}">v${esc(rel.version)} ${esc(rel.codename)}</button>`
              )
              .join('')}
          </div>
        </div>
        <div class="entry-control-evidence">
          <strong>Signed in as:</strong> ${esc(capPayload.user?.displayName || capPayload.user?.username || 'User')} · Active Duty: <strong>${esc(capPayload.activeDuty || 'operational')}</strong>
        </div>
      </div>`;
    } else if (activeTab === 'organisation') {
      const govMode = capPayload.governanceMode || 'DUAL_DUTY_MAKER_CHECKER';
      const isSingleOwner = govMode === 'SINGLE_OWNER';
      const isTwoParty = govMode === 'TWO_PARTY_FOUR_EYES';
      const isSodDisabled = govMode === 'SOD_DISABLED';
      const isStrictBusiness = !isSingleOwner && !isTwoParty && !isSodDisabled;
      const govLabel = isSodDisabled
        ? 'SoD Disabled (Deliberate Override)'
        : isSingleOwner
          ? 'Single Owner (Solo)'
          : isTwoParty
            ? 'Two-Party (Co-Owner / Four-Eyes)'
            : 'Business (Maker / Checker)';
      tabBody = `<div class="v2-stack">
        ${
          orgStatusMsg
            ? `<div class="entry-control-evidence ${orgStatusIsErr ? 'entry-control-evidence--danger' : ''}" role="status">${esc(orgStatusMsg)}</div>`
            : ''
        }
        <div class="v2-metrics-strip">
          <div class="v2-metric-cell"><div class="v2-metric-label">System Name</div><div class="v2-metric-value" style="font-size:var(--text-lg);">${esc(capPayload.system?.name || 'Entry.Books')}</div></div>
          <div class="v2-metric-cell"><div class="v2-metric-label">Book Type</div><div class="v2-metric-value" style="font-size:var(--text-lg);">${capPayload.bookType === 'PERSONAL' ? 'Personal / Household' : 'Business'}</div></div>
          <div class="v2-metric-cell"><div class="v2-metric-label">Currency</div><div class="v2-metric-value" style="font-size:var(--text-lg);">${esc(capPayload.system?.currency || 'AUD')}</div></div>
          <div class="v2-metric-cell"><div class="v2-metric-label">Governance Mode</div><div class="v2-metric-value" style="font-size:var(--text-sm);${isSodDisabled ? 'color:var(--ux-danger);' : ''}">${esc(govLabel)}</div></div>
        </div>
        <div class="v2-card-header" style="margin-bottom:0;">
          <div>
            <h3>Governance &amp; Separation of Duties Mode</h3>
            <p class="v2-muted">Choose how approvals are enforced based on your team size (1 owner, 2 co-owners, or 3+ team members).</p>
          </div>
          <div class="v2-wb-actions" role="group" aria-label="Governance mode">
            <button type="button" class="v2-btn ${isSingleOwner ? 'v2-btn--primary' : 'v2-btn--secondary'}" data-gov-mode="SINGLE_OWNER" aria-pressed="${isSingleOwner ? 'true' : 'false'}">Single Owner (Solo)</button>
            <button type="button" class="v2-btn ${isTwoParty ? 'v2-btn--primary' : 'v2-btn--secondary'}" data-gov-mode="TWO_PARTY_FOUR_EYES" aria-pressed="${isTwoParty ? 'true' : 'false'}">Two-Party (Four-Eyes)</button>
            <button type="button" class="v2-btn ${isStrictBusiness ? 'v2-btn--primary' : 'v2-btn--secondary'}" data-gov-mode="DUAL_DUTY_MAKER_CHECKER" aria-pressed="${isStrictBusiness ? 'true' : 'false'}">Business (Maker / Checker)</button>
            <button type="button" class="v2-btn ${isSodDisabled ? 'v2-btn--danger' : 'v2-btn--ghost'}" id="v2-open-disable-sod-btn" aria-pressed="${isSodDisabled ? 'true' : 'false'}">Turn Off SoD (Not Recommended)</button>
          </div>
        </div>
        ${
          showDisableSodConfirm && !isSodDisabled
            ? `<div class="entry-control-evidence entry-control-evidence--danger" role="alertdialog" aria-labelledby="v2-disable-sod-title">
                <strong id="v2-disable-sod-title" style="display:block;margin-bottom:6px;">Warning: Turning Off Separation of Duties Is Strongly Discouraged</strong>
                <p style="margin:0 0 8px;">Disabling Separation of Duties removes a core internal financial control:</p>
                <ul style="margin:0 0 10px;padding-left:20px;">
                  <li><strong>Fraud &amp; error risk:</strong> A single user can create or alter suppliers/employees, approve bills or pay runs, and release payments with no independent second pair of eyes.</li>
                  <li><strong>Audit exposure:</strong> External auditors and regulators treat disabled SoD as a material control deficiency, and it is never presented as SoD-compliant.</li>
                  <li><strong>Permanent forensic audit flag:</strong> Entry permanently records in the audit trail that an administrator <em>deliberately disabled SoD</em> (distinct from a genuine sole operator using Single Owner mode). Admin Duty isolation remains enforced.</li>
                </ul>
                <label style="display:flex;align-items:flex-start;gap:8px;margin-bottom:10px;cursor:pointer;font-weight:600;">
                  <input type="checkbox" id="v2-disable-sod-ack" ${disableSodAck ? 'checked' : ''} style="margin-top:3px;" />
                  <span>I understand turning off Separation of Duties weakens financial controls and creates a permanent deliberate-override audit flag.</span>
                </label>
                <div class="v2-wb-actions">
                  <button type="button" class="v2-btn v2-btn--danger" id="v2-confirm-disable-sod-btn" ${disableSodAck ? '' : 'disabled'}>Confirm: Turn Off SoD</button>
                  <button type="button" class="v2-btn v2-btn--secondary" id="v2-cancel-disable-sod-btn">Cancel</button>
                </div>
              </div>`
            : ''
        }
        ${
          isSodDisabled
            ? `<div class="entry-control-evidence entry-control-evidence--danger" role="alert">
                <strong>Separation of Duties is DELIBERATELY TURNED OFF (Not Recommended).</strong>
                Overlapping Maker, Checker, and Releaser subroles are currently allowed without independent approval. This deliberate override is permanently flagged in your audit trail (distinct from genuine Single-Owner operation) and increases fraud, error, and audit-qualification risk. Re-enable <strong>Business (Maker / Checker)</strong>, <strong>Two-Party (Four-Eyes)</strong>, or <strong>Single Owner (Solo)</strong> above as soon as possible.
              </div>`
            : isSingleOwner
              ? `<div class="entry-control-evidence entry-control-evidence--warning" role="note">
                  <strong>Single-Owner Mode is active.</strong> You can create, approve, and post directly without a second person, while overlapping duties remain visible as residual-risk advisories.
                  To switch out of Single-Owner mode when adding a co-owner, bookkeeper, or team member, choose <strong>Two-Party (Four-Eyes)</strong> or <strong>Business (Maker / Checker)</strong> above.
                </div>`
              : isTwoParty
                ? `<div class="entry-control-evidence" role="note">
                    <strong>Two-Party (Co-Owner / Four-Eyes) Mode is active.</strong> Both co-owners can create and approve transactions, while Four-Eyes rules prevent anyone from approving their own entry. Note: full 3-way separation (Creator, Approver, Releaser) requires at least 3 operational users.
                  </div>`
                : `<div class="entry-control-evidence" role="note">
                    <strong>Business (Maker / Checker) Mode is active.</strong> Strict static Separation of Duties requires distinct roles for creating, approving, and releasing sensitive actions. For 1 or 2-person teams, choose <strong>Single Owner</strong> or <strong>Two-Party (Four-Eyes)</strong> above.
                  </div>`
        }
      </div>`;
    } else if (activeTab === 'people') {
      tabBody = `<div class="v2-stack">
        <div class="v2-segmented-tabs" role="tablist" aria-label="People & Access Sections" style="margin-bottom:8px;">
          <button type="button" role="tab" class="v2-seg-tab" aria-selected="${peopleSubTab === 'users' ? 'true' : 'false'}" data-people-subtab="users">Users Directory</button>
          <button type="button" role="tab" class="v2-seg-tab" aria-selected="${peopleSubTab === 'roles' ? 'true' : 'false'}" data-people-subtab="roles">Roles &amp; Permissions</button>
          <button type="button" role="tab" class="v2-seg-tab" aria-selected="${peopleSubTab === 'sod' ? 'true' : 'false'}" data-people-subtab="sod">SoD Diagnostic &amp; Fixer</button>
          <button type="button" role="tab" class="v2-seg-tab" aria-selected="${peopleSubTab === 'access' ? 'true' : 'false'}" data-people-subtab="access">Effective Access</button>
        </div>
        ${peopleSubTab === 'users' ? '<div id="v2-settings-users-mount"></div>' : ''}
        ${peopleSubTab === 'roles' ? '<div id="v2-settings-roles-mount"></div>' : ''}
        ${peopleSubTab === 'sod' ? '<div id="v2-settings-sod-wizard-mount"></div>' : ''}
        ${peopleSubTab === 'access' ? '<div id="v2-settings-dag-mount"></div>' : ''}
      </div>`;
    } else if (activeTab === 'accounting') {
      tabBody = `<div class="v2-stack">
        <p class="v2-muted">Control-account mappings, posting rules, and account confidentiality tiers (<code>general</code>, <code>payroll</code>, <code>banking</code>, <code>executive</code>) are managed centrally here rather than inside operational satellite views.</p>
        <div class="v2-wb-actions">
          <a href="/settings.html#posting-rules" class="v2-btn v2-btn--primary">Open Posting Rules →</a>
          <a href="/v2/#books" class="v2-btn v2-btn--secondary">Inspect Chart of Accounts →</a>
        </div>
      </div>`;
    } else if (activeTab === 'diagnostics') {
      const modCards = Array.isArray(diagData?.modules)
        ? `<div class="v2-metrics-strip">${diagData.modules
            .map(
              (m) => `<div class="v2-metric-cell"><div class="v2-metric-label">${esc(m.name)}</div><div><span class="entry-status-pill entry-status-pill--posted">${esc(m.status)}</span></div></div>`
            )
            .join('')}</div>`
        : '<p class="v2-muted">Loading tenant module diagnostics&hellip;</p>';
      const healthBody = `<div class="v2-stack">
        ${modCards}
      </div>`;
      tabBody = `<div class="v2-stack">
        <div class="v2-segmented-tabs" role="tablist" aria-label="Tenant Diagnostics Sections" style="margin-bottom:8px;">
          <button type="button" role="tab" class="v2-seg-tab" aria-selected="${diagSubTab === 'health' ? 'true' : 'false'}" data-diag-subtab="health">Module Health</button>
          ${
            canViewFullDag
              ? `<button type="button" role="tab" class="v2-seg-tab" aria-selected="${diagSubTab === 'blueprint' ? 'true' : 'false'}" data-diag-subtab="blueprint">System Overview &amp; Blueprint</button>`
              : ''
          }
          <button type="button" role="tab" class="v2-seg-tab" aria-selected="${diagSubTab === 'traces' ? 'true' : 'false'}" data-diag-subtab="traces">Request Traces</button>
          <button type="button" role="tab" class="v2-seg-tab" aria-selected="${diagSubTab === 'audit' ? 'true' : 'false'}" data-diag-subtab="audit">Audit Trail</button>
        </div>
        ${
          diagSubTab === 'blueprint' && canViewFullDag
            ? '<div id="v2-settings-blueprint-mount"></div>'
            : diagSubTab === 'traces'
              ? '<div id="v2-settings-traces-mount"></div>'
              : diagSubTab === 'audit'
                ? '<div id="v2-settings-audit-mount"></div>'
                : healthBody
        }
      </div>`;
    }

    const activeTabMeta = tabs.find((t) => t.id === activeTab) || tabs[0];
    root.innerHTML = `<section class="v2-wb-header">
        <div>
          <div class="v2-wb-title-row">
            <h1>${esc(activeTabMeta.label)}</h1>
          </div>
          <p class="v2-muted">${esc(SECTION_SUBTITLES[activeTab] || 'Manage your workspace settings.')}</p>
        </div>
      </section>
      <section class="v2-card">
        <div class="v2-tab-panel">${tabBody}</div>
      </section>`;

    enhanceScrollableTabs(root);

    root.querySelectorAll('[data-settings-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeTab = btn.getAttribute('data-settings-tab');
        if (isAdminDuty) {
          const targetHash = `#settings:${activeTab}`;
          if (window.location.hash !== targetHash && window.history?.replaceState) {
            window.history.replaceState(null, '', targetHash);
          }
          document.querySelectorAll('#v2-sidebar .v2-nav-item').forEach((link) => {
            if (link.getAttribute('href') === targetHash) {
              link.setAttribute('aria-current', 'page');
            } else {
              link.removeAttribute('aria-current');
            }
          });
        }
        if (activeTab === 'diagnostics' && !diagData) {
          fetchJson('/api/v1/erp/diagnostics').then((d) => {
            diagData = d;
            render();
          });
        }
        render();
      });
    });

    root.querySelectorAll('[data-ui-version-pick]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const nextVersion = btn.getAttribute('data-ui-version-pick');
        if (!nextVersion) return;
        btn.disabled = true;
        try {
          const res = await fetch('/api/v1/erp/ui-preferences', {
            method: 'PUT',
            headers: {
              'Content-Type': 'application/json',
              'X-Requested-With': 'fetch',
            },
            credentials: 'same-origin',
            body: JSON.stringify({ uiVersion: nextVersion }),
          });
          if (res.ok) {
            const updated = await res.json();
            capPayload.uiVersion = updated.uiVersion;
            capPayload.uiCodename = updated.uiCodename;
            if (updated.uiVersion === '1.0') {
              window.location.assign('/erp');
              return;
            }
          }
        } finally {
          render();
        }
      });
    });

    root.querySelectorAll('[data-palette-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        paletteEditMode = btn.getAttribute('data-palette-mode') === 'dark' ? 'dark' : 'light';
        render();
      });
    });

    root.querySelectorAll('[data-palette-pick]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextPalette = btn.getAttribute('data-palette-pick');
        if (!nextPalette) return;
        setPaletteForMode(paletteEditMode, nextPalette, { applyToBoth: false });
        render();
      });
    });

    root.querySelectorAll('[data-palette-both]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const nextPalette = btn.getAttribute('data-palette-both');
        if (!nextPalette) return;
        setPaletteForMode(paletteEditMode, nextPalette, { applyToBoth: true });
        render();
      });
    });

    document.getElementById('v2-settings-theme-btn')?.addEventListener('click', () => {
      const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
      if (isDark) {
        document.documentElement.removeAttribute('data-theme');
        localStorage.setItem('entry.theme', 'light');
        paletteEditMode = 'light';
      } else {
        document.documentElement.setAttribute('data-theme', 'dark');
        localStorage.setItem('entry.theme', 'dark');
        paletteEditMode = 'dark';
      }
      render();
    });

    const applyGovernanceMode = async (nextMode) => {
      if (!nextMode || nextMode === capPayload.governanceMode) return;
      orgStatusMsg = '';
      orgStatusIsErr = false;
      try {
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
              governanceMode: nextMode,
            },
            confirmConversion: true,
          }),
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) {
          orgStatusIsErr = true;
          orgStatusMsg = body.error || `Could not switch governance mode (HTTP ${res.status}).`;
        } else {
          showDisableSodConfirm = false;
          disableSodAck = false;
          const freshCaps = await fetchJson('/api/v1/me/capabilities');
          if (freshCaps) {
            Object.assign(capPayload, freshCaps);
          } else {
            capPayload.governanceMode = nextMode;
          }
          orgStatusMsg =
            nextMode === 'SOD_DISABLED'
              ? 'Separation of Duties has been deliberately turned off and recorded in the permanent audit log.'
              : nextMode === 'SINGLE_OWNER'
                ? 'Switched to Single Owner (Solo) mode. You can switch to Two-Party or Business Maker / Checker anytime right here.'
                : nextMode === 'TWO_PARTY_FOUR_EYES'
                  ? 'Switched to Two-Party (Co-Owner / Four-Eyes) mode. Both co-owners can create and approve, while self-approval is prevented.'
                  : 'Switched to Business (Maker / Checker) mode.';
        }
      } catch (err) {
        orgStatusIsErr = true;
        orgStatusMsg = err.message || 'Network error while updating governance mode.';
      }
      render();
    };

    root.querySelectorAll('[data-gov-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        btn.disabled = true;
        applyGovernanceMode(btn.getAttribute('data-gov-mode'));
      });
    });

    root.querySelector('#v2-open-disable-sod-btn')?.addEventListener('click', () => {
      if ((capPayload.governanceMode || '') === 'SOD_DISABLED') return;
      showDisableSodConfirm = !showDisableSodConfirm;
      disableSodAck = false;
      render();
    });

    root.querySelector('#v2-disable-sod-ack')?.addEventListener('change', (e) => {
      disableSodAck = Boolean(e.target.checked);
      render();
    });

    root.querySelector('#v2-cancel-disable-sod-btn')?.addEventListener('click', () => {
      showDisableSodConfirm = false;
      disableSodAck = false;
      render();
    });

    root.querySelector('#v2-confirm-disable-sod-btn')?.addEventListener('click', () => {
      if (!disableSodAck) return;
      applyGovernanceMode('SOD_DISABLED');
    });

    if (activeTab === 'diagnostics') {
      root.querySelectorAll('[data-diag-subtab]').forEach((btn) => {
        btn.addEventListener('click', () => {
          diagSubTab = btn.getAttribute('data-diag-subtab') || 'health';
          render();
        });
      });
      const bpMount = document.getElementById('v2-settings-blueprint-mount');
      if (bpMount) {
        renderSystemBlueprintOverview(bpMount);
      }
      const tracesMount = document.getElementById('v2-settings-traces-mount');
      if (tracesMount) {
        renderV2RequestTraces(tracesMount);
      }
      const auditMount = document.getElementById('v2-settings-audit-mount');
      if (auditMount) {
        renderV2AuditTrail(auditMount);
      }
    }

    if (activeTab === 'people') {
      root.querySelectorAll('[data-people-subtab]').forEach((btn) => {
        btn.addEventListener('click', () => {
          peopleSubTab = btn.getAttribute('data-people-subtab') || 'users';
          render();
        });
      });

      const wizardMount = document.getElementById('v2-settings-sod-wizard-mount');
      const usersMount = document.getElementById('v2-settings-users-mount');
      const rolesMount = document.getElementById('v2-settings-roles-mount');
      const dagMount = document.getElementById('v2-settings-dag-mount');

      const refreshCaps = async () => {
        const freshCaps = await fetchJson('/api/v1/me/capabilities');
        if (freshCaps) Object.assign(capPayload, freshCaps);
      };

      if (usersMount) {
        renderV2UsersManager(usersMount, capPayload, { onChanged: refreshCaps });
      }
      if (rolesMount) {
        renderV2RolesManager(rolesMount, capPayload);
      }
      if (wizardMount) {
        renderSodFixerWizard(wizardMount, {
          onChanged: refreshCaps,
          onOpenUsers: () => {
            peopleSubTab = 'users';
            render();
            setTimeout(() => document.getElementById('v2-settings-users-mount')?._openNewUser?.(), 50);
          },
        });
      }
      if (dagMount) {
        renderV2EffectiveAccess(dagMount, capPayload, {
          onOpenOrg: () => {
            activeTab = 'organisation';
            render();
          },
          onOpenUsers: () => {
            peopleSubTab = 'users';
            render();
          },
        });
      }
    }
  };

  render();
}
