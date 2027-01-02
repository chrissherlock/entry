/**
 * Native v2 Request Traces & Audit Trail Views (Admin Duty / Tenant Diagnostics)
 * (`packages/shared-ui/v2-diagnostics-views.js`)
 *
 * Replaces legacy `/request-traces.html` and `/settings.html#audit` links with
 * native v2.0 Daintree sub-tabs inside Settings -> Tenant Diagnostics.
 */

import {
  humanizeAuditAction,
  extractBeforeAfterDiffs,
  buildAuditPlainSummary,
  formatAuditTarget,
  formatGovernanceBadge,
  parseAuditDetails,
} from './audit-humanizer.js';

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatDateTime(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return String(ts);
  return d.toLocaleString();
}

function statusPillClass(code) {
  const n = Number(code || 0);
  if (n >= 200 && n < 300) return 'entry-status-pill--posted';
  if (n >= 400) return 'entry-status-pill--pending';
  return 'entry-status-pill--draft';
}

export function renderV2RequestTraces(container) {
  if (!container) return;

  const state = {
    loading: true,
    error: '',
    traces: [],
    queryText: '',
    moduleFilter: '',
    selectedTraceId: '',
    detailLoading: false,
    detailData: null,
    detailError: '',
  };

  async function loadTraces() {
    state.loading = true;
    state.error = '';
    render();
    try {
      const params = new URLSearchParams();
      params.set('limit', '60');
      const q = state.queryText.trim();
      if (q) {
        if (/^[a-f0-9]{32}$/i.test(q)) params.set('traceId', q);
        else params.set('requestId', q);
      }
      if (state.moduleFilter) params.set('module', state.moduleFilter);
      const res = await fetch(`/api/v1/erp/diagnostics/traces?${params.toString()}`, {
        credentials: 'same-origin',
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || `Could not load request traces (HTTP ${res.status}).`);
      state.traces = Array.isArray(body.traces) ? body.traces : [];
      state.loading = false;
    } catch (err) {
      state.loading = false;
      state.error = err.message || 'Could not load request traces.';
    }
    render();
  }

  async function inspectTrace(traceId) {
    if (!traceId) return;
    state.selectedTraceId = traceId;
    state.detailLoading = true;
    state.detailError = '';
    state.detailData = null;
    render();
    try {
      const res = await fetch(`/api/v1/erp/diagnostics/traces/${encodeURIComponent(traceId)}`, {
        credentials: 'same-origin',
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || `Could not load trace detail (HTTP ${res.status}).`);
      state.detailData = body;
      state.detailLoading = false;
    } catch (err) {
      state.detailLoading = false;
      state.detailError = err.message || 'Could not load trace detail.';
    }
    render();
  }

  function renderDetailPanel() {
    if (!state.selectedTraceId) return '';
    if (state.detailLoading) {
      return `<div class="v2-card" style="margin-bottom:14px;border-color:var(--ux-accent);">
        <p class="v2-muted" role="status">Loading trace <code>${esc(state.selectedTraceId)}</code>&hellip;</p>
      </div>`;
    }
    if (state.detailError) {
      return `<div class="entry-control-evidence entry-control-evidence--warning" style="margin-bottom:14px;">
        <strong>Trace Detail Error:</strong> ${esc(state.detailError)}
        <button type="button" class="v2-btn v2-btn--ghost" id="v2-trace-close-detail" style="margin-left:8px;">Close</button>
      </div>`;
    }
    const trace = state.detailData?.trace || state.detailData || {};
    const ctx = trace.context || {};
    const events = Array.isArray(trace.events) ? trace.events : [];
    const related = Array.isArray(state.detailData?.relatedTraces) ? state.detailData.relatedTraces : [];

    const eventsHtml =
      events.length > 0
        ? `<div class="v2-table-wrap" style="margin-top:10px;">
            <table class="v2-table">
              <thead>
                <tr>
                  <th scope="col">Time</th>
                  <th scope="col">Event / Step</th>
                  <th scope="col">Module</th>
                  <th scope="col">Details</th>
                </tr>
              </thead>
              <tbody>
                ${events
                  .map((ev) => {
                    const details = ev.detail || ev.details || ev.metadata || ev.message || '';
                    const detailStr = typeof details === 'string' ? details : JSON.stringify(details);
                    return `<tr>
                      <td class="v2-mono" style="white-space:nowrap;">${esc(formatDateTime(ev.timestamp || ev.at || ev.createdAt))}</td>
                      <td><strong>${esc(ev.type || ev.event || ev.name || 'event')}</strong></td>
                      <td>${esc(ev.module || ctx.module || '—')}</td>
                      <td class="v2-mono" style="font-size:var(--text-xs);word-break:break-word;">${esc(detailStr || '—')}</td>
                    </tr>`;
                  })
                  .join('')}
              </tbody>
            </table>
          </div>`
        : '<p class="v2-muted" style="margin-top:8px;">No granular sub-events recorded for this trace.</p>';

    return `<section class="v2-card" style="margin-bottom:16px;border-color:var(--ux-accent);">
      <div class="v2-card-header" style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap;margin-bottom:10px;">
        <div>
          <h3 style="margin:0 0 4px;">Trace Detail: <code>${esc(state.selectedTraceId)}</code></h3>
          <p class="v2-muted" style="margin:0;font-size:var(--text-xs);">
            ${esc(trace.method || ctx.method || 'HTTP')} <code>${esc(trace.path || ctx.path || '')}</code>
            &middot; Status: <strong>${esc(trace.statusCode ?? ctx.statusCode ?? '—')}</strong>
            &middot; Request ID: <code>${esc(trace.requestId || ctx.requestId || '—')}</code>
          </p>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <a href="/api/v1/erp/diagnostics/traces/${encodeURIComponent(state.selectedTraceId)}/export" class="v2-btn v2-btn--secondary" download>Export JSON</a>
          <button type="button" class="v2-btn v2-btn--ghost" id="v2-trace-close-detail">Close</button>
        </div>
      </div>
      ${eventsHtml}
      ${
        related.length > 0
          ? `<div style="margin-top:10px;font-size:var(--text-xs);">
              <strong>Related Traces:</strong>
              ${related
                .map(
                  (r) => `<button type="button" class="v2-ptree-jump" data-trace-inspect="${esc(r.traceId)}">${esc(r.traceId.slice(0, 12))}&hellip;</button>`
                )
                .join(' ')}
            </div>`
          : ''
      }
    </section>`;
  }

  function render() {
    const rowsHtml = state.loading
      ? '<tr><td colspan="6" class="v2-muted">Loading tenant request traces&hellip;</td></tr>'
      : state.traces.length === 0
        ? '<tr><td colspan="6" class="v2-muted">No matching request traces found.</td></tr>'
        : state.traces
            .map((t) => {
              const id = t.traceId || t.trace_id || '';
              const method = t.method || t.context?.method || 'GET';
              const path = t.path || t.context?.path || '—';
              const status = t.statusCode ?? t.status_code ?? t.context?.statusCode ?? '—';
              const dur = t.durationMs ?? t.duration_ms ?? null;
              const mod = t.module || t.context?.module || 'core';
              const started = t.startedAt || t.started_at || t.createdAt || t.timestamp;
              return `<tr>
                <td style="white-space:nowrap;">${esc(formatDateTime(started))}</td>
                <td><span class="v2-mono" style="font-weight:600;">${esc(method)}</span> <code style="font-size:var(--text-xs);">${esc(path)}</code></td>
                <td><span class="entry-status-pill ${statusPillClass(status)}">${esc(status)}</span></td>
                <td class="v2-mono">${dur != null ? `${esc(dur)} ms` : '—'}</td>
                <td>${esc(mod)}</td>
                <td style="white-space:nowrap;">
                  ${
                    id
                      ? `<button type="button" class="v2-ptree-jump" data-trace-inspect="${esc(id)}">Inspect &rarr;</button>
                         <a href="/api/v1/erp/diagnostics/traces/${encodeURIComponent(id)}/export" class="v2-ptree-jump" style="text-decoration:none;margin-left:4px;" download>JSON</a>`
                      : '—'
                  }
                </td>
              </tr>`;
            })
            .join('');

    container.innerHTML = `<div class="v2-stack">
      <div class="v2-ptree-toolbar">
        <div class="v2-ptree-filters">
          <input type="search" id="v2-traces-search" class="v2-input" style="min-width:250px;" placeholder="Search by Request ID or Trace ID&hellip;" value="${esc(state.queryText)}" aria-label="Search request traces" />
          <input type="text" id="v2-traces-mod" class="v2-input" style="max-width:160px;" placeholder="Module (e.g. books)" value="${esc(state.moduleFilter)}" aria-label="Filter by module" />
          <button type="button" class="v2-btn v2-btn--secondary" id="v2-traces-search-btn">Search</button>
        </div>
        <div class="v2-ptree-toolbar-right">
          <button type="button" class="v2-btn v2-btn--ghost" id="v2-traces-refresh">Refresh</button>
        </div>
      </div>

      ${state.error ? `<div class="entry-control-evidence entry-control-evidence--warning" role="alert">${esc(state.error)}</div>` : ''}
      ${renderDetailPanel()}

      <div class="v2-table-wrap">
        <table class="v2-table">
          <thead>
            <tr>
              <th scope="col">Time</th>
              <th scope="col">Request</th>
              <th scope="col">Status</th>
              <th scope="col">Duration</th>
              <th scope="col">Module</th>
              <th scope="col">Actions</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </div>
    </div>`;

    container.querySelector('#v2-traces-search-btn')?.addEventListener('click', () => {
      state.queryText = container.querySelector('#v2-traces-search')?.value || '';
      state.moduleFilter = container.querySelector('#v2-traces-mod')?.value || '';
      loadTraces();
    });
    container.querySelector('#v2-traces-search')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        state.queryText = e.target.value || '';
        state.moduleFilter = container.querySelector('#v2-traces-mod')?.value || '';
        loadTraces();
      }
    });
    container.querySelector('#v2-traces-refresh')?.addEventListener('click', loadTraces);
    container.querySelector('#v2-trace-close-detail')?.addEventListener('click', () => {
      state.selectedTraceId = '';
      state.detailData = null;
      render();
    });
    container.querySelectorAll('[data-trace-inspect]').forEach((btn) => {
      btn.addEventListener('click', () => inspectTrace(btn.getAttribute('data-trace-inspect')));
    });
  }

  loadTraces();
}

export function renderV2AuditTrail(container) {
  if (!container) return;

  const state = {
    loading: true,
    error: '',
    logs: [],
    search: '',
    category: '',
    govFilter: '',
    limit: 100,
  };

  async function loadLogs() {
    state.loading = true;
    state.error = '';
    render();
    try {
      const res = await fetch(`/api/v1/erp/audit-logs?limit=${encodeURIComponent(String(state.limit))}`, {
        credentials: 'same-origin',
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || `Could not load audit trail (HTTP ${res.status}).`);
      state.logs = Array.isArray(body.auditLogs) ? body.auditLogs : [];
      state.loading = false;
    } catch (err) {
      state.loading = false;
      state.error = err.message || 'Could not load audit trail.';
    }
    render();
  }

  function enrichRow(log) {
    const rawAction = log.action || log.event_type || 'audit.event';
    const actionMeta = humanizeAuditAction(rawAction);
    const details = parseAuditDetails(log);
    const diffs = extractBeforeAfterDiffs(details);
    const summary = buildAuditPlainSummary(log, details, diffs);
    const gov = formatGovernanceBadge(log);
    const sodInfo = log.sodViolation || details.sodViolation || null;
    const isSodViolation = Boolean(sodInfo) || String(rawAction).startsWith('sod.violation.');
    const ts = log.created_at || log.createdAt || log.timestamp || '';
    const tsLocal = log.created_at_local || log.createdAtLocal || formatDateTime(ts);
    const actor = log.actor_username || log.actorUsername || (log.actor_user_id ? `User #${log.actor_user_id}` : 'System');
    const duty = log.actor_duty || log.actorDuty || '';
    const role = log.actor_role || log.actorRole || '';
    const target = formatAuditTarget(log, details);
    return { log, rawAction, actionMeta, details, diffs, summary, gov, sodInfo, isSodViolation, ts, tsLocal, actor, duty, role, target };
  }

  function exportCsv(enrichedRows) {
    const csvEsc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const header = [
      'Timestamp (Local)',
      'Timestamp (UTC)',
      'Actor',
      'Duty',
      'Category',
      'Action',
      'Action Key',
      'Summary',
      'Governance Mode',
      'SoD Mode',
      'Target',
      'Details JSON',
    ].join(',');
    const lines = enrichedRows.map((item) =>
      [
        item.tsLocal,
        item.ts,
        item.actor,
        item.duty || '—',
        item.actionMeta.categoryLabel,
        item.actionMeta.title,
        item.rawAction,
        item.summary,
        item.gov.rawGov,
        item.gov.rawSod,
        item.target,
        JSON.stringify(item.details),
      ]
        .map(csvEsc)
        .join(','),
    );
    const blob = new Blob([[header, ...lines].join('\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `entry-erp-audit-trail-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function render() {
    const q = state.search.trim().toLowerCase();
    const enriched = state.logs.map(enrichRow);
    const filtered = enriched.filter((item) => {
      if (state.category && item.actionMeta.category !== state.category) return false;
      if (state.govFilter === 'SOD_VIOLATIONS' && !item.isSodViolation) return false;
      if (state.govFilter && state.govFilter !== 'SOD_VIOLATIONS' && item.gov.rawGov !== state.govFilter) {
        return false;
      }
      if (!q) return true;
      const haystack = `${item.actor} ${item.actionMeta.title} ${item.rawAction} ${item.summary} ${item.target} ${item.gov.label} ${JSON.stringify(item.details)}`.toLowerCase();
      return haystack.includes(q);
    });

    const rowsHtml = state.loading
      ? '<p class="v2-muted">Loading tenant audit trail&hellip;</p>'
      : filtered.length === 0
        ? '<p class="v2-muted">No audit events match your current filters.</p>'
        : `<div class="entry-audit-list">${filtered
            .map((item) => {
              const rowAccent =
                item.gov.tone === 'danger' || item.actionMeta.tone === 'danger' || (item.sodInfo && !item.sodInfo.legitimateAllowance)
                  ? ' entry-audit-row--danger'
                  : item.gov.tone === 'warning' || item.actionMeta.tone === 'warning'
                    ? ' entry-audit-row--warning'
                    : '';

              const diffTableHtml =
                item.diffs.length > 0
                  ? `<div>
                      <h5 class="entry-wf-details-heading" style="margin-bottom:8px;">What Changed</h5>
                      <table class="entry-audit-diff-table">
                        <thead>
                          <tr>
                            <th scope="col">Field</th>
                            <th scope="col">Before</th>
                            <th scope="col">After</th>
                          </tr>
                        </thead>
                        <tbody>
                          ${item.diffs
                            .map(
                              (d) => `<tr>
                                <td><strong>${esc(d.label)}</strong></td>
                                <td class="entry-audit-diff-before">${esc(d.before)}</td>
                                <td class="entry-audit-diff-after">${esc(d.after)}</td>
                              </tr>`,
                            )
                            .join('')}
                        </tbody>
                      </table>
                    </div>`
                  : '';

              const sodBannerHtml = item.sodInfo
                ? `<div class="entry-control-evidence ${item.sodInfo.legitimateAllowance ? 'entry-control-evidence--warning' : 'entry-control-evidence--danger'}">
                    <strong>${esc(item.sodInfo.allowanceLabel || item.sodInfo.allowanceReason)}</strong>
                    <p style="margin:4px 0 0;">${esc(item.sodInfo.explanation || item.sodInfo.conflictSummary || '')}</p>
                    <p style="margin:4px 0 0;font-size:var(--text-xs);">Rule: <code>${esc(item.sodInfo.conflictRuleId || '—')}</code> &middot; Paired Entry: <code>${esc(item.sodInfo.pairedAuditRef || '—')}</code></p>
                  </div>`
                : '';

              const dutyLabel = item.duty ? `${item.duty === 'admin' ? 'Admin Duty' : 'Operator'}${item.role ? ` · ${item.role}` : ''}` : item.role || 'System';
              const rawJsonPretty = JSON.stringify(item.details, null, 2);

              return `<details class="entry-audit-row${rowAccent}">
                <summary class="entry-audit-summary">
                  <span class="entry-wf-chevron" aria-hidden="true">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"></polyline></svg>
                  </span>
                  <span class="entry-audit-ts" title="${esc(item.ts)}">${esc(formatDateTime(item.ts))}</span>
                  <span class="entry-audit-actor">
                    <span class="entry-audit-actor-name">${esc(item.actor)}</span>
                    <span class="entry-audit-actor-duty">${esc(dutyLabel)}</span>
                  </span>
                  <span class="entry-audit-main">
                    <span class="entry-audit-title-line">
                      <span class="entry-audit-title">${esc(item.actionMeta.title)}</span>
                      <span class="entry-audit-cat">&middot; ${esc(item.actionMeta.categoryLabel)}</span>
                    </span>
                    <span class="entry-audit-desc">${esc(item.summary)}</span>
                  </span>
                  <span class="entry-wf-status entry-wf-status--${item.gov.tone}" title="${esc(`${item.gov.rawGov} / ${item.gov.rawSod}`)}">
                    <span class="entry-wf-status-dot" aria-hidden="true"></span>
                    <span>${esc(item.gov.label)}</span>
                  </span>
                </summary>
                <div class="entry-audit-body">
                  <div style="margin-bottom:8px;">
                    <button type="button" class="v2-btn v2-btn--secondary" data-action-report-record="${esc(item.log.details?.auditRecordId || `audit_logs:${item.log.id}`)}" data-action-report-id="${esc(item.log.details?.businessActionId || '')}">View action report</button>
                  </div>
                  ${sodBannerHtml}
                  ${diffTableHtml}
                  <dl class="entry-wf-dl">
                    <div class="entry-wf-dl-row">
                      <dt class="entry-wf-dt">Action Key</dt>
                      <dd class="entry-wf-dd v2-mono">${esc(item.rawAction)}</dd>
                    </div>
                    <div class="entry-wf-dl-row">
                      <dt class="entry-wf-dt">Affected Record</dt>
                      <dd class="entry-wf-dd">${esc(item.target)}</dd>
                    </div>
                    <div class="entry-wf-dl-row">
                      <dt class="entry-wf-dt">Governance &amp; SoD</dt>
                      <dd class="entry-wf-dd">${esc(item.gov.label)} <span class="v2-muted">(${esc(item.gov.rawGov)} / ${esc(item.gov.rawSod)})</span></dd>
                    </div>
                    <div class="entry-wf-dl-row">
                      <dt class="entry-wf-dt">Recorded Time</dt>
                      <dd class="entry-wf-dd">${esc(item.tsLocal)} <span class="v2-muted">(UTC: ${esc(item.ts || '—')})</span></dd>
                    </div>
                    ${
                      item.log.row_hash
                        ? `<div class="entry-wf-dl-row">
                            <dt class="entry-wf-dt">SHA-256 Chain Seal</dt>
                            <dd class="entry-wf-dd v2-mono" style="font-size:11px;">${esc(item.log.row_hash)}</dd>
                          </div>`
                        : ''
                    }
                  </dl>
                  <details class="entry-audit-raw">
                    <summary>Show raw JSON payload</summary>
                    <pre class="v2-mono">${esc(rawJsonPretty)}</pre>
                  </details>
                </div>
              </details>`;
            })
            .join('')}</div>`;

    container.innerHTML = `<div class="v2-stack">
      <div class="v2-ptree-toolbar">
        <div class="v2-ptree-filters">
          <input type="search" id="v2-audit-search" class="v2-input" style="min-width:220px;" placeholder="Search actor, event, or change&hellip;" value="${esc(state.search)}" aria-label="Filter audit trail" />
          <label class="v2-ptree-filter-select">
            <span class="v2-muted" style="font-size:var(--text-xs);font-weight:600;">Category:</span>
            <select id="v2-audit-category" class="v2-input">
              <option value="" ${state.category === '' ? 'selected' : ''}>All Categories</option>
              <option value="governance" ${state.category === 'governance' ? 'selected' : ''}>Governance &amp; SoD</option>
              <option value="financial" ${state.category === 'financial' ? 'selected' : ''}>Financial Posting</option>
              <option value="iam" ${state.category === 'iam' ? 'selected' : ''}>Users &amp; Roles</option>
              <option value="security" ${state.category === 'security' ? 'selected' : ''}>Security &amp; Auth</option>
              <option value="operational" ${state.category === 'operational' ? 'selected' : ''}>Operations</option>
            </select>
          </label>
          <label class="v2-ptree-filter-select">
            <span class="v2-muted" style="font-size:var(--text-xs);font-weight:600;">Posture:</span>
            <select id="v2-audit-gov-filter" class="v2-input">
              <option value="" ${state.govFilter === '' ? 'selected' : ''}>All Postures</option>
              <option value="SOD_VIOLATIONS" ${state.govFilter === 'SOD_VIOLATIONS' ? 'selected' : ''}>SoD Violations Only</option>
              <option value="SOD_DISABLED" ${state.govFilter === 'SOD_DISABLED' ? 'selected' : ''}>SoD Disabled (Overrides)</option>
              <option value="SINGLE_OWNER" ${state.govFilter === 'SINGLE_OWNER' ? 'selected' : ''}>Single Owner (Solo)</option>
              <option value="TWO_PARTY_FOUR_EYES" ${state.govFilter === 'TWO_PARTY_FOUR_EYES' ? 'selected' : ''}>Two-Party (Four-Eyes)</option>
              <option value="DUAL_DUTY_MAKER_CHECKER" ${state.govFilter === 'DUAL_DUTY_MAKER_CHECKER' ? 'selected' : ''}>Maker / Checker</option>
            </select>
          </label>
          <label class="v2-ptree-filter-select">
            <span class="v2-muted" style="font-size:var(--text-xs);font-weight:600;">Rows:</span>
            <select id="v2-audit-limit" class="v2-input">
              <option value="50" ${state.limit === 50 ? 'selected' : ''}>50</option>
              <option value="100" ${state.limit === 100 ? 'selected' : ''}>100</option>
              <option value="250" ${state.limit === 250 ? 'selected' : ''}>250</option>
            </select>
          </label>
        </div>
        <div class="v2-ptree-toolbar-right">
          <button type="button" class="v2-btn v2-btn--ghost" id="v2-audit-refresh">Refresh</button>
          <button type="button" class="v2-btn v2-btn--secondary" id="v2-audit-export" ${filtered.length === 0 ? 'disabled' : ''}>Export CSV</button>
        </div>
      </div>

      ${state.error ? `<div class="entry-control-evidence entry-control-evidence--warning" role="alert">${esc(state.error)}</div>` : ''}

      <p class="v2-muted" style="margin:0;font-size:var(--text-xs);">Showing <strong>${filtered.length}</strong> of ${enriched.length} audit events. Click any row to inspect field-level changes, governance posture, and raw JSON.</p>
      <div id="v2-action-report-host" aria-live="polite"></div>
      ${rowsHtml}
    </div>`;

    const searchEl = container.querySelector('#v2-audit-search');
    searchEl?.addEventListener('input', (e) => {
      const pos = e.target.selectionStart;
      state.search = e.target.value;
      render();
      const restored = container.querySelector('#v2-audit-search');
      if (restored) {
        restored.focus();
        if (typeof pos === 'number') restored.setSelectionRange(pos, pos);
      }
    });
    container.querySelector('#v2-audit-category')?.addEventListener('change', (e) => {
      state.category = e.target.value;
      render();
    });
    container.querySelector('#v2-audit-gov-filter')?.addEventListener('change', (e) => {
      state.govFilter = e.target.value;
      render();
    });
    container.querySelector('#v2-audit-limit')?.addEventListener('change', (e) => {
      state.limit = Number(e.target.value) || 100;
      loadLogs();
    });
    container.querySelector('#v2-audit-refresh')?.addEventListener('click', loadLogs);
    container.querySelector('#v2-audit-export')?.addEventListener('click', () => exportCsv(filtered));
  }

  function renderActionReport(report) {
    const host = container.querySelector('#v2-action-report-host');
    if (!host || !report) return;
    const timelineHtml = (report.timeline || []).map((step) => `<li><strong>${esc(step.occurredAt)}</strong> · ${esc(step.moduleKey)} · ${esc(step.explanation)} <span class="v2-muted">(${esc(step.outcome)})</span></li>`).join('');
    const modulesHtml = (report.moduleImpacts || []).map((m) => `<li><strong>${esc(m.moduleKey)}</strong>: ${esc((m.changes || []).join('; '))}</li>`).join('');
    const journalsHtml = (report.financialImpact?.journals || []).map((j) => `<li>Journal #${esc(j.journalEntryId)} · event #${esc(j.booksEventId ?? '—')} · ${esc(j.summary)}</li>`).join('');
    const exceptionsHtml = (report.exceptionsAndOutstanding || []).map((e) => `<li>${esc(e.moduleKey)} · ${esc(e.action)} · ${esc(e.outcome)} — ${esc(e.summary || '')}</li>`).join('');
    host.innerHTML = `<section class="v2-card" style="padding:16px;margin:12px 0;border:1px solid var(--border-default);border-radius:8px;">
      <div style="display:flex;justify-content:space-between;gap:12px;align-items:start;">
        <div><h3 style="margin:0;">${esc(report.heading?.title || 'Business action report')}</h3>
          <p class="v2-mono" style="margin:4px 0;">${esc(report.businessActionId)} · ${esc(report.heading?.outcome || '')}</p></div>
        <button type="button" class="v2-btn v2-btn--ghost" data-action-report-close>Close</button>
      </div>
      <p><strong>Summary:</strong> ${esc(report.summary?.plainLanguage || '')}</p>
      <p><strong>Initiated by:</strong> ${esc(report.initiatedBy?.principal?.label || 'Unknown')} at ${esc(report.initiatedBy?.initiatedAt || '')}</p>
      <p><strong>Completeness:</strong> ${esc(report.completeness?.status || '')} — ${esc(report.completeness?.notice || '')}</p>
      ${timelineHtml ? `<h4>What happened</h4><ol>${timelineHtml}</ol>` : '<p class="v2-muted">No visible timeline evidence.</p>'}
      ${modulesHtml ? `<h4>Module impact</h4><ul>${modulesHtml}</ul>` : ''}
      ${journalsHtml ? `<h4>Books and financial impact</h4><ul>${journalsHtml}</ul>` : ''}
      ${exceptionsHtml ? `<h4>Exceptions and outstanding work</h4><ul>${exceptionsHtml}</ul>` : ''}
    </section>`;
    host.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  container.addEventListener('click', async (event) => {
    const closeBtn = event.target.closest?.('[data-action-report-close]');
    if (closeBtn) {
      const host = container.querySelector('#v2-action-report-host');
      if (host) host.innerHTML = '';
      return;
    }
    const btn = event.target.closest?.('[data-action-report-id], [data-action-report-record]');
    if (!btn) return;
    const businessActionId = btn.getAttribute('data-action-report-id');
    const recordRef = btn.getAttribute('data-action-report-record');
    try {
      const url = businessActionId
        ? `/api/v1/business-actions/${encodeURIComponent(businessActionId)}/report`
        : `/api/v1/audit-records/action-report?auditRecordId=${encodeURIComponent(recordRef || '')}`;
      const res = await fetch(url, { credentials: 'same-origin', headers: { Accept: 'application/json' } });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || `Could not load action report (HTTP ${res.status}).`);
      renderActionReport(body.report);
    } catch (err) {
      const host = container.querySelector('#v2-action-report-host');
      if (host) host.innerHTML = `<div class="entry-control-evidence entry-control-evidence--warning" role="alert">${esc(err.message || 'Could not load action report.')}</div>`;
    }
  });

  loadLogs();
}
