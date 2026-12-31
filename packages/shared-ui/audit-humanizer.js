/**
 * Human-Readable Audit Trail Formatter & Before -> After Diff Extractor (#1219)
 * (`packages/shared-ui/audit-humanizer.js`)
 *
 * Pure, zero-dependency, strict-CSP helper converting raw Entry.ERP audit log
 * rows into auditor-friendly titles, plain-English 1-line summaries, field-level
 * Before -> After diffs, and semantic WCAG AAA governance/category badges.
 */

const ACTION_CATALOG = Object.freeze({
  'erp.entity_context.converted': {
    title: 'Organisation & Governance Updated',
    category: 'governance',
    categoryLabel: 'Governance & SoD',
    tone: 'info',
  },
  'erp.governance.sod_disabled': {
    title: 'SoD Enforcement Deliberately Turned Off',
    category: 'governance',
    categoryLabel: 'Governance & SoD',
    tone: 'danger',
  },
  'sod.violation.allowed': {
    title: 'SoD Conflict Allowed (Paired Record)',
    category: 'governance',
    categoryLabel: 'Governance & SoD',
    tone: 'warning',
  },
  'sod.violation.blocked': {
    title: 'SoD Conflict Blocked',
    category: 'governance',
    categoryLabel: 'Governance & SoD',
    tone: 'danger',
  },
  'auth.login': { title: 'Signed In', category: 'security', categoryLabel: 'Security & Auth', tone: 'neutral' },
  'auth.login_failed': { title: 'Sign-In Failed', category: 'security', categoryLabel: 'Security & Auth', tone: 'danger' },
  'auth.logout': { title: 'Signed Out', category: 'security', categoryLabel: 'Security & Auth', tone: 'neutral' },
  'auth.duty_switch': { title: 'Active Duty Switched', category: 'security', categoryLabel: 'Security & Auth', tone: 'info' },
  'auth.password_changed': { title: 'Password Changed', category: 'security', categoryLabel: 'Security & Auth', tone: 'info' },
  'user.created': { title: 'User Account Created', category: 'iam', categoryLabel: 'Users & Roles', tone: 'success' },
  'user.updated': { title: 'User Account Updated', category: 'iam', categoryLabel: 'Users & Roles', tone: 'info' },
  'user.deleted': { title: 'User Account Deleted', category: 'iam', categoryLabel: 'Users & Roles', tone: 'danger' },
  'user.grants_updated': { title: 'User Access & Roles Updated', category: 'iam', categoryLabel: 'Users & Roles', tone: 'info' },
  'erp.custom_role.create': { title: 'Custom Role Created', category: 'iam', categoryLabel: 'Users & Roles', tone: 'success' },
  'erp.custom_role.created': { title: 'Custom Role Created', category: 'iam', categoryLabel: 'Users & Roles', tone: 'success' },
  'erp.custom_role.update': { title: 'Custom Role Updated', category: 'iam', categoryLabel: 'Users & Roles', tone: 'info' },
  'erp.custom_role.updated': { title: 'Custom Role Updated', category: 'iam', categoryLabel: 'Users & Roles', tone: 'info' },
  'erp.custom_role.delete': { title: 'Custom Role Deleted', category: 'iam', categoryLabel: 'Users & Roles', tone: 'danger' },
  'erp.custom_role.deleted': { title: 'Custom Role Deleted', category: 'iam', categoryLabel: 'Users & Roles', tone: 'danger' },
  'erp.user_grants.update': { title: 'User Module Access Updated', category: 'iam', categoryLabel: 'Users & Roles', tone: 'info' },
  'erp.user_custom_roles.update': { title: 'User Custom Roles Updated', category: 'iam', categoryLabel: 'Users & Roles', tone: 'info' },
  'erp.sod_waiver.granted': { title: 'SoD Waiver Granted', category: 'governance', categoryLabel: 'Governance & SoD', tone: 'warning' },
  'erp.sod_waiver.revoked': { title: 'SoD Waiver Revoked', category: 'governance', categoryLabel: 'Governance & SoD', tone: 'info' },
  'erp.settings.update': { title: 'Workspace Settings Updated', category: 'governance', categoryLabel: 'Governance & SoD', tone: 'info' },
  'erp.ui_default.updated': { title: 'Default UI Preference Updated', category: 'governance', categoryLabel: 'Governance & SoD', tone: 'neutral' },
  'books.account.access_tier.update': { title: 'Account Access Tier Updated', category: 'financial', categoryLabel: 'Financial Posting', tone: 'info' },
  'journal.create': { title: 'Journal Entry Created', category: 'financial', categoryLabel: 'Financial Posting', tone: 'success' },
  'journal.post': { title: 'Journal Entry Posted', category: 'financial', categoryLabel: 'Financial Posting', tone: 'success' },
  'journal.approve': { title: 'Journal Entry Approved', category: 'financial', categoryLabel: 'Financial Posting', tone: 'success' },
  'journal.void': { title: 'Journal Entry Voided', category: 'financial', categoryLabel: 'Financial Posting', tone: 'warning' },
  'period.close': { title: 'Accounting Period Closed', category: 'financial', categoryLabel: 'Financial Posting', tone: 'info' },
  'period.reopen': { title: 'Accounting Period Reopened', category: 'financial', categoryLabel: 'Financial Posting', tone: 'warning' },
  'account.create': { title: 'Account Created', category: 'financial', categoryLabel: 'Financial Posting', tone: 'success' },
  'account.update': { title: 'Account Updated', category: 'financial', categoryLabel: 'Financial Posting', tone: 'info' },
  'bill.create': { title: 'Supplier Bill Created', category: 'operational', categoryLabel: 'Operations', tone: 'neutral' },
  'bill.approve': { title: 'Supplier Bill Approved', category: 'operational', categoryLabel: 'Operations', tone: 'success' },
  'payment_batch.release': { title: 'Payment Batch Released', category: 'operational', categoryLabel: 'Operations', tone: 'success' },
});

const FIELD_LABELS = Object.freeze({
  entityType: 'Entity Type',
  bookPurpose: 'Book Purpose',
  governanceMode: 'Governance Mode',
  sodMode: 'SoD Mode',
  gstRegistered: 'GST Registered',
  paygWithholdingRegistered: 'PAYG Withholding',
  fbtRegistered: 'FBT Registered',
  isErpAdmin: 'ERP Administrator',
  activeDuty: 'Active Duty',
  role: 'Role',
  modules: 'Modules',
  currency: 'Currency',
  status: 'Status',
  statusCode: 'HTTP Status',
  previousGovernanceMode: 'Previous Governance Mode',
});

const ENUM_LABELS = Object.freeze({
  SOLE_TRADER: 'Sole Trader',
  COMPANY: 'Company',
  TRUST: 'Trust',
  PARTNERSHIP: 'Partnership',
  PERSONAL: 'Personal / Household',
  BUSINESS_OPERATING: 'Business Operating',
  SINGLE_OWNER: 'Single Owner (Solo)',
  TWO_PARTY_FOUR_EYES: 'Two-Party (Four-Eyes)',
  DUAL_DUTY_MAKER_CHECKER: 'Business (Maker / Checker)',
  SOD_DISABLED: 'SoD Disabled (Override)',
  SOLO_ADVISORY: 'Solo Advisory',
  FOUR_EYES: 'Four-Eyes',
  STRICT_MAKER_CHECKER: 'Strict Maker / Checker',
  DISABLED_OVERRIDE: 'Disabled Override',
});

export function humanizeFieldName(key) {
  const clean = String(key || '').trim();
  if (!clean) return 'Field';
  const lastSegment = clean.includes('.') ? clean.split('.').pop() : clean;
  if (FIELD_LABELS[lastSegment]) return FIELD_LABELS[lastSegment];
  return lastSegment
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

export function formatHumanValue(value) {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'number') return String(value);
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (ENUM_LABELS[trimmed]) return ENUM_LABELS[trimmed];
    return trimmed;
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return 'None';
    return value.map((item) => formatHumanValue(item)).join(', ');
  }
  if (typeof value === 'object') {
    const keys = Object.keys(value);
    if (keys.length === 0) return 'None';
    return keys.map((k) => `${humanizeFieldName(k)}: ${formatHumanValue(value[k])}`).join('; ');
  }
  return String(value);
}

export function humanizeAuditAction(rawAction) {
  const key = String(rawAction || 'audit.event').trim();
  const lower = key.toLowerCase();
  if (ACTION_CATALOG[lower]) {
    return { key, ...ACTION_CATALOG[lower] };
  }

  let category = 'operational';
  let categoryLabel = 'Operations';
  let tone = 'neutral';
  if (lower.includes('sod') || lower.includes('governance') || lower.includes('entity_context')) {
    category = 'governance';
    categoryLabel = 'Governance & SoD';
    tone = lower.includes('disabled') || lower.includes('blocked') ? 'danger' : 'info';
  } else if (lower.includes('auth') || lower.includes('login') || lower.includes('token') || lower.includes('password')) {
    category = 'security';
    categoryLabel = 'Security & Auth';
    tone = lower.includes('fail') || lower.includes('denied') ? 'danger' : 'neutral';
  } else if (lower.includes('user') || lower.includes('role') || lower.includes('grant') || lower.includes('subrole')) {
    category = 'iam';
    categoryLabel = 'Users & Roles';
    tone = lower.includes('delete') ? 'danger' : 'info';
  } else if (lower.includes('journal') || lower.includes('ledger') || lower.includes('account') || lower.includes('period') || lower.includes('tax')) {
    category = 'financial';
    categoryLabel = 'Financial Posting';
    tone = lower.includes('void') || lower.includes('reverse') ? 'warning' : 'success';
  }

  const title = key
    .replace(/^entry\./i, '')
    .replace(/^erp\./i, '')
    .replace(/[._/-]+/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase())
    .trim();

  return { key, title: title || 'Audit Event', category, categoryLabel, tone };
}

function flattenObject(obj, prefix = '', out = {}) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    if (prefix) out[prefix] = obj;
    return out;
  }
  for (const [k, v] of Object.entries(obj)) {
    const nextKey = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      flattenObject(v, nextKey, out);
    } else {
      out[nextKey] = v;
    }
  }
  return out;
}

/**
 * Extracts field-level Before -> After diffs when details contain `before` and `after`.
 */
export function extractBeforeAfterDiffs(details) {
  if (!details || typeof details !== 'object') return [];
  if (!details.before || !details.after || typeof details.before !== 'object' || typeof details.after !== 'object') {
    return [];
  }
  const flatBefore = flattenObject(details.before);
  const flatAfter = flattenObject(details.after);
  const keys = new Set([...Object.keys(flatBefore), ...Object.keys(flatAfter)]);
  const diffs = [];

  for (const key of keys) {
    const bVal = flatBefore[key];
    const aVal = flatAfter[key];
    if (JSON.stringify(bVal) === JSON.stringify(aVal)) continue;
    diffs.push({
      key,
      label: humanizeFieldName(key),
      before: formatHumanValue(bVal),
      after: formatHumanValue(aVal),
    });
  }
  return diffs;
}

export function formatGovernanceBadge(log) {
  const rawGov = String(
    log?.governance_mode || log?.governanceMode || log?.governanceContext?.governanceMode || 'UNKNOWN',
  )
    .trim()
    .toUpperCase();
  const rawSod = String(
    log?.sod_mode || log?.sodMode || log?.governanceContext?.sodMode || 'UNKNOWN',
  )
    .trim()
    .toUpperCase();

  if (rawGov === 'SOD_DISABLED') {
    return { label: 'SoD Disabled', tone: 'danger', rawGov, rawSod };
  }
  if (rawGov === 'SINGLE_OWNER') {
    return { label: 'Single Owner (Solo)', tone: 'warning', rawGov, rawSod };
  }
  if (rawGov === 'TWO_PARTY_FOUR_EYES') {
    return { label: 'Two-Party (Four-Eyes)', tone: 'success', rawGov, rawSod };
  }
  if (rawGov === 'DUAL_DUTY_MAKER_CHECKER') {
    return { label: 'Maker / Checker', tone: 'success', rawGov, rawSod };
  }
  return { label: 'Recorded (Legacy)', tone: 'neutral', rawGov, rawSod };
}

export function parseAuditDetails(log) {
  const raw = log?.details ?? log?.details_json ?? log?.metadata ?? null;
  if (!raw) return {};
  if (typeof raw === 'object') return raw;
  try {
    const parsed = JSON.parse(String(raw));
    return parsed && typeof parsed === 'object' ? parsed : { value: parsed };
  } catch {
    return { note: String(raw) };
  }
}

const TARGET_TYPE_LABELS = Object.freeze({
  erp_settings: 'Organisation Settings',
  erp: 'ERP Workspace',
  user: 'User Account',
  custom_role: 'Custom Role',
  account: 'Ledger Account',
  journal_entry: 'Journal Entry',
  control_account_role: 'Control Account Role',
  migration: 'Schema Migration',
  bill: 'Supplier Bill',
  invoice: 'Customer Invoice',
  payment_batch: 'Payment Batch',
  lease: 'Lease Contract',
  loan: 'Loan Facility',
  asset: 'Fixed Asset',
  project: 'Project',
});

export function formatAuditTarget(log, details = {}) {
  const rawType = String(
    log?.targetType ?? log?.target_type ?? log?.entityType ?? log?.entity_type ?? '',
  ).trim();
  const rawId = String(
    log?.targetId ?? log?.target_id ?? log?.entityId ?? log?.entity_id ?? '',
  ).trim();
  const explicitLabel = String(
    log?.targetLabel ?? log?.target_label ?? '',
  ).trim();

  const lowerType = rawType.toLowerCase();
  const typeLabel = TARGET_TYPE_LABELS[lowerType] || (rawType ? humanizeFieldName(rawType) : '');

  const detailName = String(
    explicitLabel ||
      (details?.code && details?.name ? `${details.code} — ${details.name}` : '') ||
      details?.name ||
      details?.username ||
      details?.slug ||
      '',
  ).trim();

  if (typeLabel && detailName) {
    return rawId ? `${typeLabel}: ${detailName} (#${rawId})` : `${typeLabel}: ${detailName}`;
  }
  if (typeLabel) {
    if (lowerType === 'erp_settings' && (!rawId || rawId === '1')) {
      return typeLabel;
    }
    return rawId ? `${typeLabel} (#${rawId})` : typeLabel;
  }
  if (detailName) {
    return rawId ? `${detailName} (#${rawId})` : detailName;
  }
  if (rawId) {
    return `Record #${rawId}`;
  }
  return 'Not specified';
}

export function buildAuditPlainSummary(log, details = {}, diffs = []) {
  const sodInfo = log?.sodViolation || details?.sodViolation || null;
  if (sodInfo) {
    const prefix = sodInfo.allowanceLabel || sodInfo.allowanceReason || 'SoD Conflict';
    return `${prefix}: ${sodInfo.explanation || sodInfo.conflictSummary || ''}`.trim();
  }
  if (diffs.length > 0) {
    const head = diffs
      .slice(0, 2)
      .map((d) => `${d.label}: ${d.before} → ${d.after}`)
      .join(' · ');
    return diffs.length > 2 ? `${head} (+${diffs.length - 2} more)` : head;
  }
  if (typeof details.reason === 'string' && details.reason.trim()) {
    return details.reason.trim();
  }
  if (typeof details.message === 'string' && details.message.trim()) {
    return details.message.trim();
  }
  const summaryPairs = [];
  for (const [k, v] of Object.entries(details || {})) {
    if (k === 'before' || k === 'after' || k === 'sodViolation') continue;
    if (v === null || v === undefined || v === '') continue;
    if (typeof v === 'object' && !Array.isArray(v)) {
      const subCount = Object.keys(v).length;
      summaryPairs.push(`${humanizeFieldName(k)}: ${subCount} ${subCount === 1 ? 'entry' : 'entries'}`);
    } else {
      summaryPairs.push(`${humanizeFieldName(k)}: ${formatHumanValue(v)}`);
    }
    if (summaryPairs.length >= 3) break;
  }
  if (summaryPairs.length > 0) {
    return summaryPairs.join(' · ');
  }
  if (log?.target_label || log?.targetLabel) {
    return String(log.target_label || log.targetLabel);
  }
  return 'Recorded without additional change metadata.';
}
