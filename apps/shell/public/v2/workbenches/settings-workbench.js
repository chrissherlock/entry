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
          <div class="v2-balanced-card-grid" role="group" aria-label="Choose colour scheme">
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
        ? 'SoD Disabled (Override)'
        : isSingleOwner
          ? 'Single Owner (Solo)'
          : isTwoParty
            ? 'Two-Party (Four-Eyes)'
            : 'Business (Maker / Checker)';
      const bookTypeLabel = capPayload.bookType === 'PERSONAL' ? 'Personal / Household book' : 'Business book';
      const envLabel = String(capPayload.environment || 'prod').toUpperCase();
      const govPosture = isSodDisabled
        ? 'Deliberate override flagged in audit trail'
        : isSingleOwner
          ? 'Direct posting · residual-risk advisories'
          : isTwoParty
            ? 'Four-Eyes self-approval block active'
            : 'Strict 3-way Maker / Checker enforced';
      const govIconClass = isSodDisabled
        ? 'v2-metric-icon v2-metric-icon--danger'
        : isSingleOwner
          ? 'v2-metric-icon v2-metric-icon--warn'
          : 'v2-metric-icon';
      tabBody = `<div class="v2-stack">
        ${
          orgStatusMsg
            ? `<div class="entry-control-evidence ${orgStatusIsErr ? 'entry-control-evidence--danger' : ''}" role="status">${esc(orgStatusMsg)}</div>`
            : ''
        }
        <div class="v2-metrics-strip">
          <div class="v2-metric-cell">
            <div class="v2-metric-head">
              <div class="v2-metric-label">Workspace Identity</div>
              <span class="v2-metric-icon" aria-hidden="true">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 21h18"/><path d="M5 21V7l8-4v18"/><path d="M19 21V11l-6-4"/><path d="M9 9h.01"/><path d="M9 13h.01"/><path d="M9 17h.01"/></svg>
              </span>
            </div>
            <div class="v2-metric-value" style="font-size:var(--text-lg);">${esc(capPayload.system?.name || 'Entry.Books')}</div>
            <div class="v2-metric-foot">
              <span class="v2-metric-sub">${esc(bookTypeLabel)} · ${esc(envLabel)}</span>
              <a href="#settings:diagnostics" class="v2-metric-link">Diagnostics →</a>
            </div>
          </div>
          <div class="v2-metric-cell">
            <div class="v2-metric-head">
              <div class="v2-metric-label">Base Currency</div>
              <span class="v2-metric-icon v2-metric-icon--info" aria-hidden="true">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>
              </span>
            </div>
            <div class="v2-metric-value" style="font-size:var(--text-lg);">${esc(capPayload.system?.currency || 'AUD')}</div>
            <div class="v2-metric-foot">
              <span class="v2-metric-sub">Persisted ledger reporting currency</span>
              <a href="#settings:accounting" class="v2-metric-link">Accounting Config →</a>
            </div>
          </div>
          <div class="v2-metric-cell">
            <div class="v2-metric-head">
              <div class="v2-metric-label">Governance &amp; SoD</div>
              <span class="${govIconClass}" aria-hidden="true">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>
              </span>
            </div>
            <div class="v2-metric-value" style="font-size:var(--text-lg);${isSodDisabled ? 'color:var(--ux-danger);' : ''}">${esc(govLabel)}</div>
            <div class="v2-metric-foot">
              <span class="v2-metric-sub">${esc(govPosture)}</span>
              <a href="#settings:people" class="v2-metric-link">SoD Diagnostic →</a>
            </div>
          </div>
        </div>

        <fieldset class="v2-gov-fieldset">
          <legend class="v2-gov-legend">Governance &amp; Separation of Duties Mode</legend>
          <p class="v2-muted" style="margin:0;">Choose how approvals are enforced based on your team size. Selecting an arrangement applies immediately.</p>
          <div class="v2-gov-radio-grid">
            <label class="v2-gov-card ${isSingleOwner ? 'is-selected' : ''}">
              <span class="v2-gov-card-head">
                <span class="v2-gov-card-title-wrap">
                  <input type="radio" name="v2-gov-mode" value="SINGLE_OWNER" data-gov-mode="SINGLE_OWNER" ${isSingleOwner ? 'checked' : ''} />
                  <span class="v2-gov-card-title">Single Owner (Solo)</span>
                </span>
                <span class="v2-gov-card-meta">1 person</span>
              </span>
              <p class="v2-gov-card-desc">Create, approve, and post directly without a second person; overlapping duties remain visible as residual-risk advisories.</p>
            </label>
            <label class="v2-gov-card ${isTwoParty ? 'is-selected' : ''}">
              <span class="v2-gov-card-head">
                <span class="v2-gov-card-title-wrap">
                  <input type="radio" name="v2-gov-mode" value="TWO_PARTY_FOUR_EYES" data-gov-mode="TWO_PARTY_FOUR_EYES" ${isTwoParty ? 'checked' : ''} />
                  <span class="v2-gov-card-title">Two-Party (Four-Eyes)</span>
                </span>
                <span class="v2-gov-card-meta">2 people</span>
              </span>
              <p class="v2-gov-card-desc">Co-owners or a bookkeeper can create and approve, while Four-Eyes rules block anyone from approving their own entry.</p>
            </label>
            <label class="v2-gov-card ${isStrictBusiness ? 'is-selected' : ''}">
              <span class="v2-gov-card-head">
                <span class="v2-gov-card-title-wrap">
                  <input type="radio" name="v2-gov-mode" value="DUAL_DUTY_MAKER_CHECKER" data-gov-mode="DUAL_DUTY_MAKER_CHECKER" ${isStrictBusiness ? 'checked' : ''} />
                  <span class="v2-gov-card-title">Business (Maker / Checker)</span>
                </span>
                <span class="v2-gov-card-meta">3+ people</span>
              </span>
              <p class="v2-gov-card-desc">Strict static Separation of Duties requiring distinct people to prepare, approve, and release sensitive financial actions.</p>
            </label>
          </div>
        </fieldset>

        ${
          isSodDisabled
            ? `<div class="entry-control-evidence entry-control-evidence--danger" role="alert">
                <strong>Separation of Duties is DELIBERATELY TURNED OFF (Not Recommended).</strong>
                Overlapping Maker, Checker, and Releaser subroles are currently allowed without independent approval. This deliberate override is permanently flagged in your audit trail (distinct from genuine Single-Owner operation) and increases fraud, error, and audit-qualification risk. Re-enable <strong>Single Owner (Solo)</strong>, <strong>Two-Party (Four-Eyes)</strong>, or <strong>Business (Maker / Checker)</strong> above as soon as possible.
              </div>`
            : `<details class="v2-danger-disclosure" id="v2-disable-sod-disclosure" ${showDisableSodConfirm ? 'open' : ''}>
                <summary class="v2-danger-disclosure-summary">
                  <span class="v2-danger-disclosure-chevron" aria-hidden="true">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"></polyline></svg>
                  </span>
                  <span class="v2-danger-disclosure-dot" aria-hidden="true"></span>
                  <span>Risk Exception: Turn Off Separation of Duties (Not Recommended)</span>
                </summary>
                <div class="v2-danger-disclosure-body entry-control-evidence entry-control-evidence--danger" role="region" aria-labelledby="v2-disable-sod-title">
                  <strong id="v2-disable-sod-title" style="display:block;margin-bottom:6px;">Warning: Turning Off Separation of Duties Is Strongly Discouraged</strong>
                  <p style="margin:0 0 8px;">Disabling Separation of Duties removes a core internal financial control:</p>
                  <ul style="margin:0 0 10px;padding-left:20px;">
                    <li><strong>Fraud &amp; error risk:</strong> A single user can create or alter suppliers/employees, approve bills or pay runs, and release payments with no independent second pair of eyes.</li>
                    <li><strong>Audit exposure:</strong> External auditors and regulators treat disabled SoD as a material control deficiency, and it is never presented as SoD-compliant.</li>
                    <li><strong>Permanent forensic audit flag:</strong> Entry permanently records in the audit trail that an administrator <em>deliberately disabled SoD</em> (distinct from a genuine sole operator using Single Owner mode). Admin Duty isolation remains enforced.</li>
                  </ul>
                  <label style="display:flex;align-items:flex-start;gap:8px;margin-bottom:10px;cursor:pointer;font-weight:600;min-height:var(--target-min);">
                    <input type="checkbox" id="v2-disable-sod-ack" ${disableSodAck ? 'checked' : ''} style="margin-top:3px;" />
                    <span>I understand turning off Separation of Duties weakens financial controls and creates a permanent deliberate-override audit flag.</span>
                  </label>
                  <div class="v2-wb-actions">
                    <button type="button" class="v2-btn v2-btn--danger" id="v2-confirm-disable-sod-btn" ${disableSodAck ? '' : 'disabled'}>Confirm: Turn Off SoD</button>
                    <button type="button" class="v2-btn v2-btn--secondary" id="v2-cancel-disable-sod-btn">Cancel</button>
                  </div>
                </div>
              </details>`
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
      const modulesList = Array.isArray(diagData?.modules) ? diagData.modules : null;
      const recentErrors = Array.isArray(diagData?.recentErrors) ? diagData.recentErrors : [];
      const recentTraces = Array.isArray(diagData?.recentTraces) ? diagData.recentTraces : [];
      const healthyCount = modulesList
        ? modulesList.filter((m) => !/err|fail|down|degrad/i.test(String(m.status || ''))).length
        : 0;
      const summaryStrip = modulesList
        ? `<div class="v2-metrics-strip">
            <div class="v2-metric-cell">
              <div class="v2-metric-head">
                <div class="v2-metric-label">Mounted Modules</div>
                <span class="v2-metric-icon" aria-hidden="true">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>
                </span>
              </div>
              <div class="v2-metric-value" style="font-size:var(--text-lg);">${healthyCount} / ${modulesList.length}</div>
              <div class="v2-metric-foot">
                <span class="v2-metric-sub">Isolated module runtimes responding</span>
                ${canViewFullDag ? '<button type="button" class="v2-metric-link" data-diag-jump="blueprint">System Blueprint →</button>' : '<span class="v2-metric-sub">Runtime verified</span>'}
              </div>
            </div>
            <div class="v2-metric-cell">
              <div class="v2-metric-head">
                <div class="v2-metric-label">Recent Errors</div>
                <span class="v2-metric-icon ${recentErrors.length > 0 ? 'v2-metric-icon--warn' : 'v2-metric-icon--info'}" aria-hidden="true">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>
                </span>
              </div>
              <div class="v2-metric-value" style="font-size:var(--text-lg);">${recentErrors.length}</div>
              <div class="v2-metric-foot">
                <span class="v2-metric-sub">${recentErrors.length === 0 ? 'Zero tenant errors in ring buffer' : 'Latest tenant errors captured'}</span>
                <button type="button" class="v2-metric-link" data-diag-jump="traces">Inspect Traces →</button>
              </div>
            </div>
            <div class="v2-metric-cell">
              <div class="v2-metric-head">
                <div class="v2-metric-label">Request Traces</div>
                <span class="v2-metric-icon v2-metric-icon--info" aria-hidden="true">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/></svg>
                </span>
              </div>
              <div class="v2-metric-value" style="font-size:var(--text-lg);">${recentTraces.length}</div>
              <div class="v2-metric-foot">
                <span class="v2-metric-sub">Recent tenant request telemetry</span>
                <button type="button" class="v2-metric-link" data-diag-jump="audit">Audit Trail →</button>
              </div>
            </div>
          </div>`
        : '';

      const modCards = modulesList
        ? `<div class="v2-metrics-strip">${modulesList
            .map((m) => {
              const statusText = String(m.status || 'healthy');
              const isWarn = /err|fail|down|degrad/i.test(statusText);
              const modKey = String(m.key || m.id || m.slug || m.name || '').toLowerCase();
              const modErrCount = recentErrors.filter((e) =>
                String(e.module || e.path || '').toLowerCase().includes(modKey.replace('entry.', '')),
              ).length;
              const modTraceCount = recentTraces.filter((t) =>
                String(t.module || t.path || '').toLowerCase().includes(modKey.replace('entry.', '')),
              ).length;
              const toneClass = isWarn ? 'entry-wf-status--warning' : 'entry-wf-status--success';
              return `<div class="v2-metric-cell">
                <div class="v2-metric-head">
                  <div class="v2-metric-label">${esc(m.name)}</div>
                  <span class="v2-metric-icon ${isWarn ? 'v2-metric-icon--warn' : ''}" aria-hidden="true">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="20" height="14" rx="2" ry="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg>
                  </span>
                </div>
                <div class="v2-metric-value" style="font-size:var(--text-base);">
                  <span class="entry-wf-status ${toneClass}">
                    <span class="entry-wf-status-dot" aria-hidden="true"></span>
                    <span>${esc(statusText)}</span>
                  </span>
                </div>
                <div class="v2-metric-foot">
                  <span class="v2-metric-sub">${esc(m.mountPath || m.key || 'Isolated module')} · ${modErrCount} err · ${modTraceCount} traces</span>
                  <button type="button" class="v2-metric-link" data-diag-jump="traces">View Traces →</button>
                </div>
              </div>`;
            })
            .join('')}</div>`
        : '<p class="v2-muted">Loading tenant module diagnostics&hellip;</p>';
      const healthBody = `<div class="v2-stack">
        ${summaryStrip}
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

    root.querySelectorAll('input[data-gov-mode]').forEach((radio) => {
      radio.addEventListener('change', () => {
        if (!radio.checked) return;
        radio.disabled = true;
        applyGovernanceMode(radio.getAttribute('data-gov-mode'));
      });
    });

    root.querySelector('#v2-disable-sod-disclosure')?.addEventListener('toggle', (e) => {
      showDisableSodConfirm = Boolean(e.currentTarget.open);
      if (!showDisableSodConfirm) disableSodAck = false;
    });

    root.querySelector('#v2-disable-sod-ack')?.addEventListener('change', (e) => {
      disableSodAck = Boolean(e.target.checked);
      showDisableSodConfirm = true;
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
      root.querySelectorAll('[data-diag-jump]').forEach((btn) => {
        btn.addEventListener('click', () => {
          diagSubTab = btn.getAttribute('data-diag-jump') || 'traces';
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
