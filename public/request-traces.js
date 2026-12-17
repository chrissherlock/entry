(() => {
  const $ = (id) => document.getElementById(id);
  const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (ch) => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", "\"":"&quot;", "'":"&#39;" }[ch]));
  const status = (message, error = false) => { $("status").textContent = message; $("status").classList.toggle("error", error); };
  let selectedTraceId = "";
  async function api(url) {
    const response = await fetch(url, { credentials: "same-origin", headers: { Accept: "application/json" } });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const message = response.status === 403 ? "Access denied. Request tracing requires audit.view permission or Admin Duty." : response.status === 401 ? "Your session has expired. Sign in and try again." : (data.error || "Unable to load trace diagnostics.");
      throw new Error(message);
    }
    return data;
  }
  function queryString() {
    const params = new URLSearchParams();
    for (const key of ["requestId", "traceId", "ledgerId", "module"]) {
      const value = $(key).value.trim();
      if (value) params.set(key, value);
    }
    params.set("limit", "100");
    return params.toString();
  }
  function renderRows(rows) {
    $("count").textContent = String(rows.length);
    if (!rows.length) { $("traces").innerHTML = '<tr><td colspan="3" class="empty">No traces match these filters.</td></tr>'; return; }
    $("traces").innerHTML = rows.map((trace) => '<tr data-trace="' + escapeHtml(trace.traceId) + '" class="' + (trace.traceId === selectedTraceId ? "selected" : "") + '"><td><span>' + escapeHtml(new Date(trace.startedAt).toLocaleString()) + '</span><div class="mono muted">' + escapeHtml(trace.requestId || "no request ID") + '</div></td><td>' + escapeHtml(trace.module || "entry") + '<div class="muted">' + escapeHtml(trace.tenantSlug || "unresolved tenant") + (trace.ledgerId ? " · ledger " + escapeHtml(trace.ledgerId) : "") + '</div></td><td>' + escapeHtml(trace.eventCount) + '</td></tr>').join("");
    $("traces").querySelectorAll("[data-trace]").forEach((row) => row.addEventListener("click", () => loadDetail(row.dataset.trace)));
  }
  function renderDetail(trace) {
    const context = trace.context || {};
    const header = '<div class="mono">Trace: ' + escapeHtml(trace.traceId) + '<br>Request: ' + escapeHtml(trace.requestId || "—") + '<br>Tenant: ' + escapeHtml(context.tenantSlug || "—") + ' · Ledger: ' + escapeHtml(context.ledgerId || "—") + '<br>Actor: ' + escapeHtml(context.actorId || "—") + ' · Duty: ' + escapeHtml(context.duty || "—") + '<br>Module: ' + escapeHtml(context.module || "—") + '<br>Started: ' + escapeHtml(new Date(trace.startedAt).toLocaleString()) + '</div><hr>';
    const events = (trace.events || []).map((event) => {
      const details = Object.fromEntries(Object.entries(event).filter(([key]) => !["sequence", "traceId", "requestId", "spanId", "parentSpanId", "timestamp", "event", "level", "context"].includes(key)));
      return '<article class="event ' + escapeHtml(event.level || "info") + '"><div><div class="event-name">' + escapeHtml(event.event) + '</div><div class="muted">' + escapeHtml(new Date(event.timestamp).toLocaleTimeString()) + '</div><span class="pill">#' + escapeHtml(event.sequence) + '</span></div><div class="event-details">' + escapeHtml(JSON.stringify(details, null, 2)) + '</div></article>';
    }).join("");
    $("detail").className = "";
    $("detail").innerHTML = header + (events || '<p class="empty">This trace has no recorded events.</p>');
  }
  async function loadDetail(traceId) {
    selectedTraceId = traceId;
    try {
      const data = await api("/api/v1/erp/diagnostics/traces/" + encodeURIComponent(traceId));
      renderDetail(data.trace);
      $("traces").querySelectorAll("[data-trace]").forEach((row) => row.classList.toggle("selected", row.dataset.trace === traceId));
      status("Trace loaded. " + (data.trace.events || []).length + " events in this timeline.");
    } catch (error) { status(error.message, true); }
  }
  async function loadTraces() {
    status("Searching trace diagnostics…");
    try {
      const data = await api("/api/v1/erp/diagnostics/traces?" + queryString());
      renderRows(data.traces || []);
      status((data.traces || []).length + " trace(s) found. Select one to inspect its execution timeline.");
      if (selectedTraceId && (data.traces || []).some((trace) => trace.traceId === selectedTraceId)) await loadDetail(selectedTraceId);
      else { selectedTraceId = ""; $("detail").className = "empty"; $("detail").textContent = "Select a trace to inspect its events."; }
    } catch (error) { renderRows([]); status(error.message, true); }
  }
  $("filters").addEventListener("submit", (event) => { event.preventDefault(); selectedTraceId = ""; loadTraces(); });
  $("filters").addEventListener("reset", () => { selectedTraceId = ""; setTimeout(loadTraces, 0); });
  $("refresh").addEventListener("click", loadTraces);
  loadTraces();
})();
