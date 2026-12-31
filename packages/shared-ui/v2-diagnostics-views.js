/**
 * Native v2 Request Traces & Audit Trail Views (Admin Duty / Tenant Diagnostics)
 * (`packages/shared-ui/v2-diagnostics-views.js`)
 *
 * Replaces legacy `/request-traces.html` and `/settings.html#audit` links with
 * native v2.0 Daintree sub-tabs inside Settings -> Tenant Diagnostics.
 */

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
    sodOnly: false,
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

  function exportCsv(rows) {
    const csvEsc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const header = ['Timestamp', 'Actor', 'Action', 'Entity / Target', 'Details'].join(',');
    const lines = rows.map((log) => {
      const ts = log.created_at || log.createdAt || log.timestamp || '';
      const actor = log.actor_username || log.actorUsername || log.actor_user_id || log.user_id || 'system';
      const action = log.action || log.event_type || '';
      const target = log.target_type
        ? `${log.target_type}${log.target_id ? ` #${log.target_id}` : ''}`
        : log.entity_type
          ? `${log.entity_type}${log.entity_id ? ` #${log.entity_id}` : ''}`
          : '—';
      const rawDetails = log.details_json || log.details || log.metadata || '';
      const details = typeof rawDetails === 'string' ? rawDetails : JSON.stringify(rawDetails);
      return [ts, actor, action, target, details].map(csvEsc).join(',');
    });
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
    const filtered = state.logs.filter((log) => {
      if (state.sodOnly) {
        const isSodRow =
          Boolean(log.sodViolation || log.sod_violation_json || log.details?.sodViolation) ||
          String(log.action || '').startsWith('sod.violation.');
        if (!isSodRow) return false;
      }
      if (!q) return true;
      return JSON.stringify(log).toLowerCase().includes(q);
    });

    const rowsHtml = state.loading
      ? '<tr><td colspan="6" class="v2-muted">Loading tenant audit trail&hellip;</td></tr>'
      : filtered.length === 0
        ? '<tr><td colspan="6" class="v2-muted">No audit events match your filter.</td></tr>'
        : filtered
            .map((log) => {
              const ts = log.created_at || log.createdAt || log.timestamp || '';
              const actor = log.actor_username || log.actorUsername || (log.actor_user_id ? `User #${log.actor_user_id}` : 'System');
              const action = log.action || log.event_type || 'AUDIT_EVENT';
              const target = log.target_type
                ? `${log.target_type}${log.target_id ? ` #${log.target_id}` : ''}`
                : log.entity_type
                  ? `${log.entity_type}${log.entity_id ? ` #${log.entity_id}` : ''}`
                  : '—';
              const rawGov = String(log.governance_mode || log.governanceMode || log.governanceContext?.governanceMode || 'UNKNOWN').toUpperCase();
              const rawSod = String(log.sod_mode || log.sodMode || log.governanceContext?.sodMode || 'UNKNOWN').toUpperCase();
              const govDisplay =
                rawGov === 'SOD_DISABLED'
                  ? 'SoD Disabled'
                  : rawGov === 'SINGLE_OWNER'
                    ? 'Single Owner (Solo)'
                    : rawGov === 'TWO_PARTY_FOUR_EYES'
                      ? 'Two-Party (Four-Eyes)'
                      : rawGov === 'DUAL_DUTY_MAKER_CHECKER'
                        ? 'Maker / Checker'
                        : 'Recorded (Legacy)';
              const govPillClass =
                rawGov === 'SOD_DISABLED'
                  ? 'entry-wf-status entry-wf-status--danger'
                  : rawGov === 'SINGLE_OWNER'
                    ? 'entry-wf-status entry-wf-status--warning'
                    : rawGov === 'DUAL_DUTY_MAKER_CHECKER' || rawGov === 'TWO_PARTY_FOUR_EYES'
                      ? 'entry-wf-status entry-wf-status--success'
                      : 'entry-wf-status';
              const sodInfo = log.sodViolation || log.details?.sodViolation || null;
              const rawDetails = log.details_json || log.details || log.metadata || '';
              const detailText = sodInfo
                ? `[${sodInfo.allowanceLabel || sodInfo.allowanceReason}] ${sodInfo.explanation || ''} (Paired: ${sodInfo.pairedAuditRef || '—'})`
                : typeof rawDetails === 'string'
                  ? rawDetails
                  : JSON.stringify(rawDetails);
              const trimmed = detailText.length > 160 ? `${detailText.slice(0, 159)}…` : detailText;
              return `<tr>
                <td style="white-space:nowrap;">${esc(formatDateTime(ts))}</td>
                <td><strong>${esc(actor)}</strong></td>
                <td><span class="entry-status-pill entry-status-pill--draft">${esc(action)}</span></td>
                <td><span class="${govPillClass}" title="${esc(`${rawGov} / ${rawSod}`)}"><span class="entry-wf-status-dot" aria-hidden="true"></span><span>${esc(govDisplay)}</span></span></td>
                <td>${esc(target)}</td>
                <td class="v2-mono" style="font-size:var(--text-xs);word-break:break-word;" title="${esc(detailText)}">${esc(trimmed || '—')}</td>
              </tr>`;
            })
            .join('');

    container.innerHTML = `<div class="v2-stack">
      <div class="v2-ptree-toolbar">
        <div class="v2-ptree-filters">
          <input type="search" id="v2-audit-search" class="v2-input" style="min-width:250px;" placeholder="Filter by actor, action, or details&hellip;" value="${esc(state.search)}" aria-label="Filter audit trail" />
          <label class="v2-ptree-filter-select" style="cursor:pointer;">
            <input type="checkbox" id="v2-audit-sod-only" ${state.sodOnly ? 'checked' : ''} />
            <span class="v2-muted" style="font-size:var(--text-xs);font-weight:600;">SoD Violations Only</span>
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

      <div class="v2-table-wrap">
        <table class="v2-table">
          <thead>
            <tr>
              <th scope="col">Timestamp</th>
              <th scope="col">Actor</th>
              <th scope="col">Action</th>
              <th scope="col">Governance / SoD</th>
              <th scope="col">Target</th>
              <th scope="col">Details</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </div>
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
    container.querySelector('#v2-audit-sod-only')?.addEventListener('change', (e) => {
      state.sodOnly = Boolean(e.target.checked);
      render();
    });
    container.querySelector('#v2-audit-limit')?.addEventListener('change', (e) => {
      state.limit = Number(e.target.value) || 100;
      loadLogs();
    });
    container.querySelector('#v2-audit-refresh')?.addEventListener('click', loadLogs);
    container.querySelector('#v2-audit-export')?.addEventListener('click', () => exportCsv(filtered));
  }

  loadLogs();
}
