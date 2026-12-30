/**
 * Entry v2 Shell-Wide UX Primitives (`packages/shared-ui/v2-shell-primitives.js`, #1051).
 *
 * Implements:
 * - Permission- and access_tier-scoped Global Search (`Cmd+K` / `Ctrl+K`)
 * - Standardized 8-state operational ergonomics (loading >250ms/CLS=0, lock-submit,
 *   4s toast vs persistent alert banner, dirty-form guard, stale-409 conflict banner)
 * - High-volume ergonomics (contextual Bulk-Action Bar with soft-SoD skip counts,
 *   CSV export helper, unified keyboard shortcut map)
 *
 * Zero hardcoded role names, zero inline event handlers, strict CSP compliance.
 */

export const UNIFIED_KEYBOARD_SHORTCUTS = Object.freeze([
  { key: 'Cmd+K / Ctrl+K', scope: 'global', description: 'Open permission-scoped Command Palette / Search' },
  { key: 'Cmd+\\ / Ctrl+\\', scope: 'global', description: 'Toggle persistent navigation sidebar' },
  { key: 'j / k', scope: 'table', description: 'Move selection down / up in queue or table' },
  { key: 'n', scope: 'workbench', description: 'Trigger primary create action (when permitted)' },
  { key: 'Escape', scope: 'overlay', description: 'Close active drawer, modal, or command palette' },
  { key: '?', scope: 'global', description: 'Open keyboard shortcut and workspace help overlay' },
]);

export const STANDARD_OPERATIONAL_STATES = Object.freeze([
  'idle',
  'loading',
  'empty',
  'partial',
  'success_toast',
  'error_banner',
  'dirty',
  'stale_conflict_409',
]);

/**
 * Filters command palette / global search candidates strictly by:
 *  1. Required capability ∈ caller's effective capability set
 *  2. Required access_tier ∈ caller's granted access_tiers (default 'general')
 *  3. Case-insensitive query match across label, module, and keywords
 *
 * Never leaks restricted payroll/banking/executive items or unauthorised modules.
 */
export function filterSearchCatalog(
  entries = [],
  { query = '', capabilities = [], accessTiers = ['general'] } = {}
) {
  const capSet = new Set(Array.isArray(capabilities) ? capabilities : []);
  const tierSet = new Set(Array.isArray(accessTiers) && accessTiers.length ? accessTiers : ['general']);
  tierSet.add('general');
  const q = String(query || '').trim().toLowerCase();

  return (entries || []).filter((item) => {
    if (!item || typeof item !== 'object') return false;
    if (item.requiredCapability && !capSet.has(item.requiredCapability)) return false;
    const reqTier = String(item.accessTier || 'general').trim().toLowerCase();
    if (!tierSet.has(reqTier)) return false;
    if (!q) return true;
    const haystack = [item.label, item.module, item.category, ...(item.keywords || [])]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    return haystack.includes(q);
  });
}

/**
 * Evaluates a multi-select bulk action against SoD self-authorship rules.
 * Under DUAL_DUTY_MAKER_CHECKER, approve/release actions skip records authored
 * by the current actor and report exact skip counts rather than failing the whole batch.
 */
export function evaluateBulkActionSelection(
  selectedItems = [],
  { currentActorId = '', governanceMode = 'DUAL_DUTY_MAKER_CHECKER', action = 'approve' } = {}
) {
  const actor = String(currentActorId || '').trim();
  const isApprovalAction = ['approve', 'release', 'void'].includes(String(action || '').toLowerCase());
  const enforceMakerChecker = String(governanceMode || '') !== 'SINGLE_OWNER' && isApprovalAction;

  const eligibleIds = [];
  const skippedSelfAuthoredIds = [];

  for (const item of selectedItems || []) {
    if (!item || item.id === undefined || item.id === null) continue;
    const authoredBy = String(item.createdBy ?? item.preparedBy ?? item.actorId ?? '').trim();
    if (enforceMakerChecker && actor && authoredBy && authoredBy === actor) {
      skippedSelfAuthoredIds.push(item.id);
    } else {
      eligibleIds.push(item.id);
    }
  }

  const parts = [`${eligibleIds.length} eligible`];
  if (skippedSelfAuthoredIds.length > 0) {
    parts.push(`${skippedSelfAuthoredIds.length} skipped (self-authored)`);
  }

  return {
    action,
    eligibleIds,
    skippedSelfAuthoredIds,
    canExecute: eligibleIds.length > 0,
    summaryLabel: parts.join(' · '),
  };
}

/**
 * Tracks dirty form fields to prevent accidental loss of unsaved changes.
 */
export function createDirtyFormGuard(initialSnapshot = {}) {
  let baseline = JSON.stringify(initialSnapshot ?? {});
  let current = baseline;
  return {
    update(nextSnapshot) {
      current = JSON.stringify(nextSnapshot ?? {});
      return current !== baseline;
    },
    isDirty() {
      return current !== baseline;
    },
    markClean(nextBaseline = null) {
      if (nextBaseline !== null) baseline = JSON.stringify(nextBaseline);
      else baseline = current;
      current = baseline;
    },
    canNavigateAway({ force = false } = {}) {
      if (force || current === baseline) return { allowed: true, reason: null };
      return {
        allowed: false,
        reason: 'UNSAVED_CHANGES',
        message: 'You have unsaved changes. Save or discard them before leaving this screen.',
      };
    },
  };
}

/**
 * Standardized operational async-action state controller:
 * - Prevents duplicate submissions (lock-submit)
 * - Delays spinner visibility > 250ms (CLS = 0 for fast responses)
 * - Distinguishes 4s success toast vs persistent error banner vs stale-409 conflict banner
 */
export function createAsyncActionController({ loadingThresholdMs = 250, toastDurationMs = 4000 } = {}) {
  let inFlight = false;
  let state = 'idle';
  let lastBanner = null;
  let lastToast = null;

  return {
    getState() {
      return { state, inFlight, lastBanner, lastToast, loadingThresholdMs, toastDurationMs };
    },
    async run(fn, { successMessage = 'Saved.' } = {}) {
      if (inFlight) {
        return { skipped: true, reason: 'SUBMIT_LOCKED' };
      }
      inFlight = true;
      state = 'loading';
      lastBanner = null;
      try {
        const result = await fn();
        state = 'success_toast';
        lastToast = { message: successMessage, durationMs: toastDurationMs };
        return { ok: true, result, toast: lastToast };
      } catch (err) {
        const status = Number(err?.status || err?.httpStatus || 0);
        if (status === 409) {
          state = 'stale_conflict_409';
          lastBanner = {
            severity: 'warning',
            code: 'STALE_CONFLICT_409',
            message: err?.message || 'This record was updated by another session. Reload to review the latest version.',
            requiresReload: true,
          };
        } else {
          state = 'error_banner';
          lastBanner = {
            severity: 'error',
            code: err?.code || 'REQUEST_FAILED',
            message: err?.message || 'Unable to complete the requested action.',
            requiresReload: false,
          };
        }
        return { ok: false, error: err, banner: lastBanner };
      } finally {
        inFlight = false;
      }
    },
  };
}

/**
 * Neutral CSV export helper (RFC 4180 escaping + formula-injection neutralization).
 */
export function exportRowsToCsv(columns = [], rows = []) {
  const safeCell = (val) => {
    let s = String(val ?? '');
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    if (/[",\r\n]/.test(s)) s = `"${s.replace(/"/g, '""')}"`;
    return s;
  };
  const header = columns.map((c) => safeCell(c.label ?? c.key)).join(',');
  const body = (rows || []).map((row) => columns.map((c) => safeCell(row?.[c.key])).join(','));
  return [header, ...body].join('\r\n');
}

function escHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Mounts the permission-scoped Command Palette (`Cmd+K` / `Ctrl+K`) in the v2 shell.
 */
export function mountCommandPalette({ getEntries, getCapabilities, getAccessTiers, onNavigate } = {}) {
  if (typeof document === 'undefined') return { open() {}, close() {}, destroy() {} };

  const close = () => {
    document.getElementById('entry-v2-cmdk-backdrop')?.remove();
  };

  const open = () => {
    close();
    const backdrop = document.createElement('div');
    backdrop.id = 'entry-v2-cmdk-backdrop';
    backdrop.className = 'v2-drawer-backdrop v2-cmdk-backdrop';
    backdrop.innerHTML = `<div class="v2-cmdk-dialog" role="dialog" aria-modal="true" aria-label="Global workspace search">
      <div class="v2-cmdk-input-row">
        <label for="v2-cmdk-input" class="sr-only">Search permitted workbenches and actions</label>
        <input id="v2-cmdk-input" class="v2-cmdk-input" type="search" placeholder="Jump to permitted workbench or action..." autocomplete="off" />
        <button type="button" class="v2-btn v2-btn--ghost" id="v2-cmdk-close" aria-label="Close search">Esc</button>
      </div>
      <ul id="v2-cmdk-results" class="v2-cmdk-results" role="listbox"></ul>
    </div>`;
    document.body.appendChild(backdrop);

    const input = backdrop.querySelector('#v2-cmdk-input');
    const list = backdrop.querySelector('#v2-cmdk-results');

    const render = () => {
      const matches = filterSearchCatalog(getEntries ? getEntries() : [], {
        query: input.value,
        capabilities: getCapabilities ? getCapabilities() : [],
        accessTiers: getAccessTiers ? getAccessTiers() : ['general'],
      });
      if (matches.length === 0) {
        list.innerHTML = '<li class="v2-cmdk-empty">No permitted destinations match your search.</li>';
        return;
      }
      list.innerHTML = matches
        .slice(0, 12)
        .map(
          (item, idx) => `<li role="option" class="v2-cmdk-item" data-idx="${idx}">
            <button type="button" class="v2-cmdk-item-btn" data-href="${escHtml(item.href || '')}">
              <span>${escHtml(item.label)}</span>
              <span class="v2-muted">${escHtml(item.module || item.category || '')}</span>
            </button>
          </li>`
        )
        .join('');
    };

    render();
    input.focus();
    input.addEventListener('input', render);
    backdrop.querySelector('#v2-cmdk-close')?.addEventListener('click', close);
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) close();
      const btn = e.target.closest?.('.v2-cmdk-item-btn');
      if (btn) {
        const href = btn.getAttribute('data-href');
        close();
        if (typeof onNavigate === 'function' && href) onNavigate(href);
      }
    });
  };

  const onKeyDown = (e) => {
    if ((e.metaKey || e.ctrlKey) && String(e.key || '').toLowerCase() === 'k') {
      e.preventDefault();
      open();
    } else if (e.key === 'Escape' && document.getElementById('entry-v2-cmdk-backdrop')) {
      e.preventDefault();
      close();
    }
  };

  document.addEventListener('keydown', onKeyDown);
  return {
    open,
    close,
    destroy: () => {
      close();
      document.removeEventListener('keydown', onKeyDown);
    },
  };
}
