/**
 * Per-Module RBAC Role Catalog, Job Role Templates, and Cross-Module
 * Segregation of Duties (SoD) Conflict Matrix (`ADR-0012`).
 *
 * Pure domain module with zero I/O or SQLite dependencies so it can be
 * unit-tested in isolation and reused across `erp.db`, REST APIs, and UI previews.
 */

export const STANDARD_MODULE_TIERS = Object.freeze(['none', 'viewer', 'operator', 'approver', 'owner']);

export const MODULE_ROLE_CATALOG = Object.freeze({
  books: {
    label: 'Entry.Books',
    tiers: STANDARD_MODULE_TIERS,
    domainRoles: [
      { key: '', label: 'Standard Tier Permissions' },
      { key: 'journal_preparer', label: 'Journal Preparer (Draft / Post Routine Entries)' },
      { key: 'journal_approver', label: 'Journal Approver (4-Eyes Approval)' },
      { key: 'control_overrider', label: 'Control Account Overrider (Audited Override)' },
    ],
  },
  leases: { label: 'Entry.Lease', tiers: STANDARD_MODULE_TIERS, domainRoles: [{ key: '', label: 'Standard Tier Permissions' }] },
  loans: { label: 'Entry.Loan', tiers: STANDARD_MODULE_TIERS, domainRoles: [{ key: '', label: 'Standard Tier Permissions' }] },
  stock: { label: 'Entry.Stock', tiers: STANDARD_MODULE_TIERS, domainRoles: [{ key: '', label: 'Standard Tier Permissions' }] },
  payroll: { label: 'Entry.Pay', tiers: STANDARD_MODULE_TIERS, domainRoles: [{ key: '', label: 'Standard Tier Permissions' }] },
  treasury: {
    label: 'Entry.Treasury',
    tiers: STANDARD_MODULE_TIERS,
    domainRoles: [
      { key: '', label: 'Standard Tier Permissions' },
      { key: 'cash_handler', label: 'Cash Handler (Receipts & Disbursements)' },
      { key: 'bank_reconciler', label: 'Bank Reconciler (Statement Reconciliation Only)' },
    ],
  },
  receivables: {
    label: 'Entry.Receivables',
    tiers: STANDARD_MODULE_TIERS,
    domainRoles: [
      { key: '', label: 'Standard Tier Permissions' },
      { key: 'ar_billing_clerk', label: 'AR Billing Clerk (Create and Issue Invoices)' },
      { key: 'ar_cash_applier', label: 'AR Cash Applier (Apply Customer Receipts)' },
      { key: 'credit_analyst', label: 'Credit Analyst (Credit Limits and Holds)' },
      { key: 'credit_warning_acknowledger', label: 'Credit Warning Acknowledger (Invoice Creation with Recorded Warning)' },
      { key: 'credit_exception_preparer', label: 'Credit Exception Preparer (Prepare Approval Requests)' },
      { key: 'credit_exception_approver', label: 'Credit Exception Approver (Independent Checker)' },
      { key: 'collections_specialist', label: 'Collections Specialist (Dunning and Payment Plans)' },
      { key: 'ar_approver', label: 'AR Approver (Credit Memos and Write-offs)' },
    ],
  },
  payables: {
    label: 'Entry.Payables',
    tiers: STANDARD_MODULE_TIERS,
    domainRoles: [
      { key: '', label: 'Standard Tier Permissions' },
      { key: 'ap_clerk', label: 'AP Clerk (Create Vendors & Enter Bills)' },
      { key: 'ap_approver', label: 'AP Approver (Approve Payment Runs & POs)' },
    ],
  },
  tax: { label: 'Entry.Tax', tiers: STANDARD_MODULE_TIERS, domainRoles: [{ key: '', label: 'Standard Tier Permissions' }] },
  assets: { label: 'Entry.Assets', tiers: STANDARD_MODULE_TIERS, domainRoles: [{ key: '', label: 'Standard Tier Permissions' }] },
  projects: { label: 'Entry.Projects', tiers: STANDARD_MODULE_TIERS, domainRoles: [{ key: '', label: 'Standard Tier Permissions' }] },
  investments: { label: 'Entry.Investments', tiers: STANDARD_MODULE_TIERS, domainRoles: [{ key: '', label: 'Standard Tier Permissions' }] },
});

/**
 * First-class Platform & IAM Governance capability catalog (#145, ADR-0012).
 *
 * Kept strictly separate from the 12 operational financial modules in
 * `MODULE_ROLE_CATALOG` so administrative IT/IAM duty (`users.manage`,
 * `roles.manage`, `settings.system`, `tokens.manage`, `systems.*`) remains
 * segregated from financial posting authority.
 */
export const PLATFORM_GOVERNANCE_CATALOG = Object.freeze({
  iam_admin: Object.freeze({
    key: 'iam_admin',
    label: 'Identity & Access Administration (IAM / RBAC)',
    requiresAdminDuty: true,
    grantsOperationalPosting: false,
    capabilities: Object.freeze(['users.manage', 'roles.manage', 'tokens.manage', 'audit.view']),
  }),
  system_admin: Object.freeze({
    key: 'system_admin',
    label: 'Platform & System Lifecycle Administration',
    requiresAdminDuty: true,
    grantsOperationalPosting: false,
    capabilities: Object.freeze([
      'users.manage',
      'settings.system',
      'tokens.manage',
      'systems.create',
      'systems.delete',
      'audit.view',
    ]),
  }),
  governance_oversight: Object.freeze({
    key: 'governance_oversight',
    label: 'Audit & Legal-Entity Governance Oversight',
    requiresAdminDuty: false,
    grantsOperationalPosting: false,
    capabilities: Object.freeze([
      'audit.view',
      'legal_entity.view',
      'legal_entity.manage',
      'legal_entity.owner.propose',
      'legal_entity.owner.approve',
    ]),
  }),
  identity_governance: Object.freeze({
    key: 'identity_governance',
    label: 'System-Scoped Identity Claims & Verification Governance',
    requiresAdminDuty: false,
    grantsOperationalPosting: false,
    capabilities: Object.freeze([
      'identity.claim.create',
      'identity.claim.correct',
      'identity.evidence.register',
      'identity.evidence.link',
      'identity.verification.decide',
      'identity.verification.resolve',
      'identity.lifecycle.manage',
    ]),
  }),
});

export const JOB_ROLE_TEMPLATES = Object.freeze({
  business_owner: {
    key: 'business_owner',
    label: 'Business Owner / Sole Director',
    description: 'Broad operational ownership across all modules (intended for sole operators or small businesses with documented oversight controls).',
    modules: {
      books: { operationalRole: 'owner', domainRole: '' },
      leases: { operationalRole: 'owner', domainRole: '' },
      loans: { operationalRole: 'owner', domainRole: '' },
      stock: { operationalRole: 'owner', domainRole: '' },
      payroll: { operationalRole: 'owner', domainRole: '' },
      treasury: { operationalRole: 'owner', domainRole: '' },
      payables: { operationalRole: 'owner', domainRole: '' },
      tax: { operationalRole: 'owner', domainRole: '' },
      assets: { operationalRole: 'owner', domainRole: '' },
      projects: { operationalRole: 'owner', domainRole: '' },
      investments: { operationalRole: 'owner', domainRole: '' },
      receivables: { operationalRole: 'owner', domainRole: '' },
    },
  },
  controller: {
    key: 'controller',
    label: 'Financial Controller',
    description: 'Approver across Books, Payables, Tax, and Assets with read-only visibility into operational subledgers (clean SoD).',
    modules: {
      books: { operationalRole: 'approver', domainRole: 'journal_approver' },
      payables: { operationalRole: 'approver', domainRole: 'ap_approver' },
      treasury: { operationalRole: 'viewer', domainRole: '' },
      tax: { operationalRole: 'approver', domainRole: '' },
      assets: { operationalRole: 'approver', domainRole: '' },
      leases: { operationalRole: 'viewer', domainRole: '' },
      loans: { operationalRole: 'viewer', domainRole: '' },
      stock: { operationalRole: 'viewer', domainRole: '' },
      payroll: { operationalRole: 'viewer', domainRole: '' },
      projects: { operationalRole: 'viewer', domainRole: '' },
      investments: { operationalRole: 'viewer', domainRole: '' },
      receivables: { operationalRole: 'viewer', domainRole: '' },
    },
  },
  accountant: {
    key: 'accountant',
    label: 'Accountant (GL & Tax)',
    description: 'Books journal preparer, Tax filer, and Assets/Leases/Loans reviewer with no cash disbursement authority.',
    modules: {
      books: { operationalRole: 'operator', domainRole: 'journal_preparer' },
      tax: { operationalRole: 'operator', domainRole: '' },
      assets: { operationalRole: 'operator', domainRole: '' },
      leases: { operationalRole: 'viewer', domainRole: '' },
      loans: { operationalRole: 'viewer', domainRole: '' },
      payables: { operationalRole: 'viewer', domainRole: '' },
      treasury: { operationalRole: 'viewer', domainRole: '' },
      payroll: { operationalRole: 'viewer', domainRole: '' },
      stock: { operationalRole: 'viewer', domainRole: '' },
      projects: { operationalRole: 'viewer', domainRole: '' },
      investments: { operationalRole: 'viewer', domainRole: '' },
      receivables: { operationalRole: 'viewer', domainRole: '' },
    },
  },
  bookkeeper: {
    key: 'bookkeeper',
    label: 'Bookkeeper (Day-to-Day Operations)',
    description: 'Books preparer and Payables clerk; segregated from bank reconciliation and payment approval.',
    modules: {
      books: { operationalRole: 'operator', domainRole: 'journal_preparer' },
      payables: { operationalRole: 'operator', domainRole: 'ap_clerk' },
      leases: { operationalRole: 'viewer', domainRole: '' },
      loans: { operationalRole: 'viewer', domainRole: '' },
      treasury: { operationalRole: 'none', domainRole: '' },
      payroll: { operationalRole: 'none', domainRole: '' },
      stock: { operationalRole: 'viewer', domainRole: '' },
      tax: { operationalRole: 'viewer', domainRole: '' },
      assets: { operationalRole: 'viewer', domainRole: '' },
      projects: { operationalRole: 'viewer', domainRole: '' },
      investments: { operationalRole: 'none', domainRole: '' },
      receivables: { operationalRole: 'operator', domainRole: 'ar_billing_clerk' },
    },
  },
  ap_clerk: {
    key: 'ap_clerk',
    label: 'Accounts Payable Clerk',
    description: 'Creates vendors and bills in Entry.Payables only; cannot approve payments or reconcile bank accounts.',
    modules: {
      books: { operationalRole: 'viewer', domainRole: '' },
      payables: { operationalRole: 'operator', domainRole: 'ap_clerk' },
      receivables: { operationalRole: 'viewer', domainRole: '' },
    },
  },
  payroll_officer: {
    key: 'payroll_officer',
    label: 'Payroll Officer',
    description: 'Runs payroll in Entry.Pay only; segregated from Treasury cash disbursement and Books control overrides.',
    modules: {
      books: { operationalRole: 'viewer', domainRole: '' },
      payroll: { operationalRole: 'operator', domainRole: '' },
      receivables: { operationalRole: 'viewer', domainRole: '' },
    },
  },
  treasury_reconciler: {
    key: 'treasury_reconciler',
    label: 'Treasury Bank Reconciler',
    description: 'Reconciles bank statements in Entry.Treasury; segregated from AP bill creation, Payroll, and Cash Handling.',
    modules: {
      books: { operationalRole: 'viewer', domainRole: '' },
      treasury: { operationalRole: 'approver', domainRole: 'bank_reconciler' },
      receivables: { operationalRole: 'viewer', domainRole: '' },
    },
  },
  lease_manager: {
    key: 'lease_manager',
    label: 'Lease & Fleet Manager',
    description: 'Manages lease contracts and novated schedules in Entry.Lease; read-only in Entry.Books.',
    modules: {
      books: { operationalRole: 'viewer', domainRole: '' },
      leases: { operationalRole: 'operator', domainRole: '' },
      receivables: { operationalRole: 'viewer', domainRole: '' },
    },
  },
  investment_analyst: {
    key: 'investment_analyst',
    label: 'Investment Portfolio Analyst',
    description: 'Tracks holdings, trades, and tax lots in Entry.Investments; read-only in Entry.Books.',
    modules: {
      books: { operationalRole: 'viewer', domainRole: '' },
      investments: { operationalRole: 'operator', domainRole: '' },
      receivables: { operationalRole: 'viewer', domainRole: '' },
    },
  },
  ar_specialist: {
    key: 'ar_specialist',
    label: 'Accounts Receivable Specialist',
    description: 'Customer billing and collection operations in Entry.Receivables; credit-limit and write-off approvals remain segregated.',
    modules: {
      books: { operationalRole: 'viewer', domainRole: '' },
      receivables: { operationalRole: 'operator', domainRole: 'ar_billing_clerk' },
    },
  },
  external_auditor: {
    key: 'external_auditor',
    label: 'External Auditor (Read-Only)',
    description: 'Read-only viewer across all 12 ERP modules with zero write or approval permissions.',
    modules: {
      books: { operationalRole: 'viewer', domainRole: '' },
      leases: { operationalRole: 'viewer', domainRole: '' },
      loans: { operationalRole: 'viewer', domainRole: '' },
      stock: { operationalRole: 'viewer', domainRole: '' },
      payroll: { operationalRole: 'viewer', domainRole: '' },
      treasury: { operationalRole: 'viewer', domainRole: '' },
      payables: { operationalRole: 'viewer', domainRole: '' },
      tax: { operationalRole: 'viewer', domainRole: '' },
      assets: { operationalRole: 'viewer', domainRole: '' },
      projects: { operationalRole: 'viewer', domainRole: '' },
      investments: { operationalRole: 'viewer', domainRole: '' },
      receivables: { operationalRole: 'viewer', domainRole: '' },
    },
  },
});

const READ_ONLY_BOOKS_GRANT = Object.freeze({ operationalRole: 'viewer', domainRole: '' });
const NO_MODULE_GRANTS = Object.freeze({});

// Legacy roles are mapped explicitly. Roles whose capabilities cannot be
// represented by the current module catalog receive no broader authority.
const LEGACY_ROLE_MODULE_GRANTS = Object.freeze({
  admin: JOB_ROLE_TEMPLATES.business_owner.modules,
  owner: JOB_ROLE_TEMPLATES.business_owner.modules,
  it_admin: NO_MODULE_GRANTS,
  security_admin: NO_MODULE_GRANTS,
  compliance_officer: {
    books: { operationalRole: 'approver', domainRole: 'journal_approver' },
    payables: { operationalRole: 'approver', domainRole: 'ap_approver' },
  },
  controller: JOB_ROLE_TEMPLATES.controller.modules,
  accountant: JOB_ROLE_TEMPLATES.accountant.modules,
  tax_accountant: JOB_ROLE_TEMPLATES.accountant.modules,
  treasurer: {
    books: READ_ONLY_BOOKS_GRANT,
    payables: { operationalRole: 'approver', domainRole: 'ap_approver' },
    treasury: { operationalRole: 'approver', domainRole: 'bank_reconciler' },
  },
  ap_specialist: {
    books: READ_ONLY_BOOKS_GRANT,
    payables: { operationalRole: 'operator', domainRole: 'ap_clerk' },
  },
  ap_clerk: JOB_ROLE_TEMPLATES.ap_clerk.modules,
  ar_specialist: JOB_ROLE_TEMPLATES.ar_specialist.modules,
  payroll_admin: {
    books: READ_ONLY_BOOKS_GRANT,
    payroll: { operationalRole: 'operator', domainRole: '' },
  },
  payroll_clerk: JOB_ROLE_TEMPLATES.payroll_officer.modules,
  payroll_manager: JOB_ROLE_TEMPLATES.payroll_officer.modules,
  bookkeeper: JOB_ROLE_TEMPLATES.bookkeeper.modules,
  // Legacy auth alias for DEFAULT_USER_ROLE; retain its Bookkeeper semantics.
  user: JOB_ROLE_TEMPLATES.bookkeeper.modules,
  clerk: {
    books: READ_ONLY_BOOKS_GRANT,
  },
  auditor: JOB_ROLE_TEMPLATES.external_auditor.modules,
  viewer: JOB_ROLE_TEMPLATES.external_auditor.modules,
});

export function mapLegacyGlobalRoleToModuleGrants(legacyRole = 'viewer') {
  const key = String(legacyRole || 'viewer').trim().toLowerCase();
  return LEGACY_ROLE_MODULE_GRANTS[key] || {};
}

export function validateDomainRole(moduleType, domainRole = '') {
  const clean = String(domainRole || '').trim().toLowerCase();
  const spec = MODULE_ROLE_CATALOG[moduleType];
  if (!spec) return '';
  const valid = spec.domainRoles.some((r) => r.key === clean);
  if (!valid) {
    const err = new Error(
      `Invalid domainRole "${domainRole}" for module "${moduleType}". Allowed: ${spec.domainRoles.map((r) => r.key || '(default)').join(', ')}.`
    );
    err.status = 400;
    err.code = 'INVALID_DOMAIN_ROLE';
    throw err;
  }
  return clean;
}

// A specialist role has a minimum operational tier. Higher tiers are valid,
// but the specialist role narrows their effective duties; owner remains the
// explicit unrestricted module-owner tier. The role never creates access on
// its own, and none/viewer can never carry specialist authority.
export const DOMAIN_ROLE_TIER_COMPATIBILITY = Object.freeze({
  books: Object.freeze({
    journal_preparer: Object.freeze(['operator', 'approver', 'owner']),
    journal_approver: Object.freeze(['approver', 'owner']),
    control_overrider: Object.freeze(['approver', 'owner']),
  }),
  treasury: Object.freeze({
    cash_handler: Object.freeze(['operator', 'approver', 'owner']),
    bank_reconciler: Object.freeze(['operator', 'approver', 'owner']),
  }),
  payables: Object.freeze({
    ap_clerk: Object.freeze(['operator', 'approver', 'owner']),
    ap_approver: Object.freeze(['approver', 'owner']),
  }),
  receivables: Object.freeze({
    ar_billing_clerk: Object.freeze(['operator', 'approver', 'owner']),
    ar_cash_applier: Object.freeze(['operator', 'approver', 'owner']),
    credit_analyst: Object.freeze(['operator', 'approver', 'owner']),
    collections_specialist: Object.freeze(['operator', 'approver', 'owner']),
    ar_approver: Object.freeze(['approver', 'owner']),
    credit_warning_acknowledger: Object.freeze(['operator', 'approver', 'owner']),
    credit_exception_preparer: Object.freeze(['operator', 'approver', 'owner']),
    credit_exception_approver: Object.freeze(['approver', 'owner']),
  }),
});

export function validateModuleGrant(moduleType, operationalRole, domainRole = '') {
  const mod = String(moduleType || '').trim().toLowerCase();
  const tier = String(operationalRole || '').trim().toLowerCase();
  if (!MODULE_ROLE_CATALOG[mod]) {
    const err = new Error(`Unknown module type "${moduleType}".`);
    err.status = 400;
    err.code = 'INVALID_MODULE_TYPE';
    throw err;
  }
  if (!STANDARD_MODULE_TIERS.includes(tier)) {
    const err = new Error(`Invalid operational role "${operationalRole}" for module "${mod}".`);
    err.status = 400;
    err.code = 'INVALID_OPERATIONAL_ROLE';
    throw err;
  }

  const cleanDomainRole = validateDomainRole(mod, domainRole);
  if (!cleanDomainRole) return '';
  if (tier === 'none' || tier === 'viewer') {
    const err = new Error(`Domain role "${cleanDomainRole}" for module "${mod}" requires an active operational tier; "${tier}" cannot carry specialist authority.`);
    err.status = 400;
    err.code = 'INACTIVE_TIER_DOMAIN_ROLE';
    throw err;
  }

  const compatibleTiers = DOMAIN_ROLE_TIER_COMPATIBILITY[mod]?.[cleanDomainRole] || [];
  if (!compatibleTiers.includes(tier)) {
    const err = new Error(`Domain role "${cleanDomainRole}" for module "${mod}" is incompatible with operational tier "${tier}". Allowed tier(s): ${compatibleTiers.join(', ') || '(none)'}.`);
    err.status = 400;
    err.code = 'INCOMPATIBLE_DOMAIN_ROLE_TIER';
    throw err;
  }
  return cleanDomainRole;
}

const SUBLEDGER_MODULES = ['leases', 'loans', 'stock', 'payroll', 'payables', 'receivables', 'assets', 'investments', 'projects'];

function getMod(grants, mod) {
  const m = grants?.modules?.[mod] || {};
  return {
    role: String(m.operationalRole || 'none').toLowerCase(),
    domainRole: String(m.domainRole || '').toLowerCase(),
    isModuleAdmin: Boolean(m.isModuleAdmin),
  };
}

function isPayablesCreator(g) {
  const m = getMod(g, 'payables');
  if (m.role === 'none' || m.role === 'viewer') return false;
  if (m.role === 'owner') return true;
  // A specialist role narrows a broader operational tier; it must not inherit
  // the other specialist's authority merely because the tier is approver.
  if (m.domainRole) return m.domainRole === 'ap_clerk';
  return m.role === 'operator';
}

function isPayablesApprover(g) {
  const m = getMod(g, 'payables');
  if (m.role === 'none' || m.role === 'viewer') return false;
  if (m.role === 'owner') return true;
  if (m.domainRole) return m.domainRole === 'ap_approver';
  return m.role === 'approver';
}

function isReceivablesCashApplier(g) {
  const m = getMod(g, 'receivables');
  if (m.role === 'owner') return true;
  if (m.role === 'none' || m.role === 'viewer') return false;
  return m.domainRole === 'ar_cash_applier' || (Array.isArray(g?.modules?.receivables?.domainRoles) && g.modules.receivables.domainRoles.includes('ar_cash_applier'));
}

function isReceivablesApprover(g) {
  const m = getMod(g, 'receivables');
  if (m.role === 'owner') return true;
  if (m.role === 'none' || m.role === 'viewer') return false;
  return m.role === 'approver' || m.domainRole === 'ar_approver' ||
    (Array.isArray(g?.modules?.receivables?.domainRoles) && g.modules.receivables.domainRoles.includes('ar_approver'));
}

function isTreasuryCashHandler(g) {
  const m = getMod(g, 'treasury');
  if (m.role === 'owner') return true;
  if (m.role === 'none' || m.role === 'viewer') return false;
  if (m.domainRole === 'bank_reconciler') return false;
  return m.domainRole === 'cash_handler' || m.role === 'operator';
}

function isTreasuryReconciler(g) {
  const m = getMod(g, 'treasury');
  if (m.role === 'owner') return true;
  if (m.role === 'none' || m.role === 'viewer') return false;
  if (m.domainRole === 'cash_handler') return false;
  return m.domainRole === 'bank_reconciler' || m.role === 'approver';
}

function hasTreasuryActiveRole(g) {
  const m = getMod(g, 'treasury');
  return ['operator', 'approver', 'owner'].includes(m.role);
}

function isBooksControlOverrider(g) {
  const m = getMod(g, 'books');
  if (m.role === 'owner') return true;
  if (m.role === 'none' || m.role === 'viewer') return false;
  if (m.domainRole === 'journal_preparer' || m.domainRole === 'journal_approver') return false;
  return m.domainRole === 'control_overrider' || (m.role === 'approver' && m.domainRole === '');
}

export const SOD_CONFLICT_RULES = Object.freeze([
  {
    code: 'SOD-CRIT-01',
    severity: 'CRITICAL',
    title: 'Admin Self-Escalation',
    modules: ['erp'],
    risk: 'An administrator cannot grant themselves elevated ERP Admin, Module Admin, or Approver/Owner operational privileges.',
    waivable: false,
    evaluate({ targetUserId, actorUserId, grants, previousGrants }) {
      if (!actorUserId || !targetUserId || Number(actorUserId) !== Number(targetUserId)) return null;
      const prevErpAdmin = Boolean(previousGrants?.isErpAdmin);
      if (Boolean(grants?.isErpAdmin) && !prevErpAdmin) {
        return { involvedModules: ['erp'], detail: 'Self-granting ERP Admin privilege is forbidden.' };
      }
      const escalated = [];
      for (const mod of Object.keys(MODULE_ROLE_CATALOG)) {
        const cur = getMod(grants, mod);
        const prev = getMod(previousGrants, mod);
        const elevatedRole = ['approver', 'owner'].includes(cur.role) && !['approver', 'owner'].includes(prev.role);
        const elevatedAdmin = cur.isModuleAdmin && !prev.isModuleAdmin;
        if (elevatedRole || elevatedAdmin) escalated.push(mod);
      }
      if (!escalated.length) return null;
      return {
        involvedModules: escalated,
        detail: `Administrator attempted to self-escalate privileges on: ${escalated.join(', ')}.`,
      };
    },
  },
  {
    code: 'SOD-CRIT-02',
    severity: 'CRITICAL',
    title: 'Same-Module Admin & Operational Approver',
    modules: Object.keys(MODULE_ROLE_CATALOG),
    risk: 'Combining Module Admin configuration authority with Operational Approver/Owner on the same module lets one user alter controls and approve their own postings.',
    waivable: false,
    evaluate({ grants }) {
      const conflicted = [];
      for (const mod of Object.keys(MODULE_ROLE_CATALOG)) {
        const m = getMod(grants, mod);
        if (m.isModuleAdmin && ['approver', 'owner'].includes(m.role)) {
          conflicted.push(mod);
        }
      }
      if (!conflicted.length) return null;
      return {
        involvedModules: conflicted,
        detail: `User holds both Module Admin and ${conflicted.map((c) => `${c}:${getMod(grants, c).role}`).join(', ')}.`,
      };
    },
  },
  {
    code: 'SOD-HIGH-01',
    severity: 'HIGH',
    title: 'Payables Creator + Treasury Cash / Reconciliation',
    modules: ['payables', 'treasury'],
    risk: 'Ability to create vendors/bills in Entry.Payables and disburse or reconcile cash in Entry.Treasury enables fictitious-vendor fraud.',
    waivable: true,
    evaluate({ grants }) {
      if (isPayablesCreator(grants) && hasTreasuryActiveRole(grants)) {
        return {
          involvedModules: ['payables', 'treasury'],
          detail: 'Payables creator role combined with active Treasury cash/reconciliation role.',
        };
      }
      return null;
    },
  },
  {
    code: 'SOD-HIGH-02',
    severity: 'HIGH',
    title: 'Payroll Processor + Treasury Cash / Reconciliation',
    modules: ['payroll', 'treasury'],
    risk: 'Ability to run payroll in Entry.Pay and disburse or reconcile bank accounts in Entry.Treasury enables ghost-employee fraud.',
    waivable: true,
    evaluate({ grants }) {
      const pay = getMod(grants, 'payroll');
      if (['operator', 'owner'].includes(pay.role) && hasTreasuryActiveRole(grants)) {
        return {
          involvedModules: ['payroll', 'treasury'],
          detail: `Entry.Pay (${pay.role}) combined with active Entry.Treasury access.`,
        };
      }
      return null;
    },
  },
  {
    code: 'SOD-HIGH-03',
    severity: 'HIGH',
    title: 'Subledger Operator + Entry.Books Control Account Override',
    modules: ['books', ...SUBLEDGER_MODULES],
    risk: 'Operating a Tier 3 subledger while holding Entry.Books Control Account Override authority permits silent GL-to-subledger manipulation.',
    waivable: true,
    evaluate({ grants }) {
      if (!isBooksControlOverrider(grants)) return null;
      const ops = SUBLEDGER_MODULES.filter((mod) => ['operator', 'owner'].includes(getMod(grants, mod).role));
      if (!ops.length) return null;
      return {
        involvedModules: ['books', ...ops],
        detail: `Entry.Books control-override authority combined with operational subledger writes on: ${ops.join(', ')}.`,
      };
    },
  },
  {
    code: 'SOD-HIGH-04',
    severity: 'HIGH',
    title: 'Treasury Cash Handler + Bank Reconciler',
    modules: ['treasury'],
    risk: 'Holding both cash handling and bank reconciliation in Entry.Treasury enables lapping and concealment of cash discrepancies.',
    waivable: true,
    evaluate({ grants }) {
      if (isTreasuryCashHandler(grants) && isTreasuryReconciler(grants)) {
        return {
          involvedModules: ['treasury'],
          detail: 'Entry.Treasury owner/unsplit role combines Cash Handling with Bank Reconciliation. Assign a dedicated domainRole (cash_handler or bank_reconciler) to segregate.',
        };
      }
      return null;
    },
  },
  {
    code: 'SOD-HIGH-05',
    severity: 'HIGH',
    title: 'Payables Creator + Payables Approver',
    modules: ['payables'],
    risk: 'Combining vendor/bill creation with payment-run approval in Entry.Payables bypasses 4-eyes AP controls.',
    waivable: true,
    evaluate({ grants }) {
      if (isPayablesCreator(grants) && isPayablesApprover(grants)) {
        return {
          involvedModules: ['payables'],
          detail: 'Entry.Payables owner/unsplit role combines AP Clerk creation with AP Approver release. Assign ap_clerk or ap_approver to segregate.',
        };
      }
      return null;
    },
  },
  {
    code: 'SOD-HIGH-06',
    severity: 'HIGH',
    title: 'Tax Filer + Entry.Books Control Account Override',
    modules: ['tax', 'books'],
    risk: 'Filing statutory BAS/IAS returns while holding Entry.Books Control Account Override allows unreviewed tax-account adjustments.',
    waivable: true,
    evaluate({ grants }) {
      const tax = getMod(grants, 'tax');
      if (['operator', 'approver', 'owner'].includes(tax.role) && isBooksControlOverrider(grants)) {
        return {
          involvedModules: ['tax', 'books'],
          detail: `Entry.Tax (${tax.role}) combined with Entry.Books control-override authority.`,
        };
      }
      return null;
    },
  },
  {
    code: 'SOD-HIGH-07',
    severity: 'HIGH',
    title: 'Receivables Cash Application + AR Approval',
    modules: ['receivables'],
    risk: 'A user who can apply customer cash and approve credit memos or write-offs can conceal misapplied or diverted receipts.',
    waivable: true,
    evaluate({ grants }) {
      if (isReceivablesCashApplier(grants) && isReceivablesApprover(grants)) {
        return {
          involvedModules: ['receivables'],
          detail: 'Entry.Receivables cash application and approval authority are combined; separate ar_cash_applier and ar_approver duties.',
        };
      }
      return null;
    },
  },
  {
    code: 'SOD-MED-01',
    severity: 'MEDIUM',
    title: 'Stock Custodian + Payables Creator',
    modules: ['stock', 'payables'],
    risk: 'Controlling physical inventory receipts in Entry.Stock alongside vendor bill entry in Entry.Payables increases procurement collusion risk.',
    waivable: true,
    evaluate({ grants }) {
      const stock = getMod(grants, 'stock');
      if (['operator', 'owner'].includes(stock.role) && isPayablesCreator(grants)) {
        return {
          involvedModules: ['stock', 'payables'],
          detail: 'Entry.Stock custodian access combined with Entry.Payables bill creation.',
        };
      }
      return null;
    },
  },
  {
    code: 'SOD-MED-02',
    severity: 'MEDIUM',
    title: 'ERP Admin + Operational Approver / Owner',
    modules: ['erp'],
    risk: 'User holds ERP Admin governance alongside operational approver/owner privileges; ensure separate Admin Duty password and periodic audit review.',
    waivable: true,
    evaluate({ grants }) {
      if (!grants?.isErpAdmin) return null;
      const mods = Object.keys(MODULE_ROLE_CATALOG).filter((mod) =>
        ['approver', 'owner'].includes(getMod(grants, mod).role)
      );
      if (!mods.length) return null;
      return {
        involvedModules: ['erp', ...mods],
        detail: `ERP Admin also holds operational approver/owner on: ${mods.join(', ')}.`,
      };
    },
  },
  {
    code: 'SOD-MED-03',
    severity: 'MEDIUM',
    title: 'Projects Manager + Payables Approver',
    modules: ['projects', 'payables'],
    risk: 'Managing project budgets in Entry.Projects while approving vendor payments in Entry.Payables reduces independent cost oversight.',
    waivable: true,
    evaluate({ grants }) {
      const proj = getMod(grants, 'projects');
      if (['operator', 'owner'].includes(proj.role) && isPayablesApprover(grants)) {
        return {
          involvedModules: ['projects', 'payables'],
          detail: 'Entry.Projects management combined with Entry.Payables payment approval.',
        };
      }
      return null;
    },
  },
]);

export function validateWaiverSubmission(waiver = {}, nowIso = new Date().toISOString()) {
  const ruleCode = String(waiver.ruleCode || '').trim().toUpperCase();
  const mitigatingControl = String(waiver.mitigatingControl || '').trim();
  const expiresAt = String(waiver.expiresAt || '').trim();
  if (!ruleCode) {
    const err = new Error('Waiver ruleCode is required.');
    err.status = 400;
    err.code = 'INVALID_SOD_WAIVER';
    throw err;
  }
  if (mitigatingControl.length < 15) {
    const err = new Error(`Waiver for ${ruleCode} requires a mitigatingControl description of at least 15 characters.`);
    err.status = 400;
    err.code = 'INVALID_SOD_WAIVER';
    throw err;
  }
  const expMs = Date.parse(expiresAt);
  const nowMs = Date.parse(nowIso);
  if (!Number.isFinite(expMs) || expMs <= nowMs) {
    const err = new Error(`Waiver for ${ruleCode} requires a future ISO-8601 expiresAt timestamp.`);
    err.status = 400;
    err.code = 'INVALID_SOD_WAIVER';
    throw err;
  }
  const maxMs = nowMs + 366 * 24 * 60 * 60 * 1000;
  if (expMs > maxMs) {
    const err = new Error(`Waiver for ${ruleCode} cannot exceed 365 days from today.`);
    err.status = 400;
    err.code = 'INVALID_SOD_WAIVER';
    throw err;
  }
  return { ruleCode, mitigatingControl, expiresAt: new Date(expMs).toISOString() };
}

/**
 * Evaluate all cross-module & intra-module SoD conflicts for a proposed grant set.
 */
export function evaluateSodConflicts({
  targetUserId = null,
  actorUserId = null,
  grants = {},
  previousGrants = null,
  governanceMode = 'DUAL_DUTY_MAKER_CHECKER',
  activeWaivers = [],
  nowIso = new Date().toISOString(),
} = {}) {
  const mode = String(governanceMode || 'DUAL_DUTY_MAKER_CHECKER').toUpperCase();
  const isSingleOwner = mode === 'SINGLE_OWNER';
  const isTwoPartyFourEyes = mode === 'TWO_PARTY_FOUR_EYES';
  const isSodDisabled = mode === 'SOD_DISABLED';
  const isPermissive = isSingleOwner || isTwoPartyFourEyes || isSodDisabled;
  const nowMs = Date.parse(nowIso);

  const waiverByRule = new Map();
  for (const w of activeWaivers || []) {
    if (!w || w.revokedAt) continue;
    const expMs = Date.parse(w.expiresAt || '');
    if (Number.isFinite(expMs) && expMs > nowMs) {
      waiverByRule.set(String(w.ruleCode || '').toUpperCase(), w);
    }
  }

  const conflicts = [];
  for (const rule of SOD_CONFLICT_RULES) {
    const hit = rule.evaluate({ targetUserId, actorUserId, grants, previousGrants });
    if (!hit) continue;
    const waiver = rule.waivable ? waiverByRule.get(rule.code) || null : null;
    const status = rule.severity === 'CRITICAL'
      ? 'BLOCKED'
      : isPermissive
        ? 'INFORMATIONAL'
        : rule.severity === 'HIGH'
            ? waiver
              ? 'WAIVED'
              : 'WAIVER_REQUIRED'
            : 'WARNING';
    conflicts.push({
      ruleCode: rule.code,
      severity: rule.severity,
      title: rule.title,
      risk: rule.risk,
      waivable: rule.waivable,
      involvedModules: hit.involvedModules,
      detail: hit.detail,
      status,
      waiver: waiver
        ? {
            id: waiver.id || null,
            mitigatingControl: waiver.mitigatingControl,
            expiresAt: waiver.expiresAt,
            approvedByUsername: waiver.approvedByUsername || null,
          }
        : null,
    });
  }

  const critical = conflicts.filter((c) => c.severity === 'CRITICAL').length;
  const high = conflicts.filter((c) => c.severity === 'HIGH').length;
  const unwaivedHigh = conflicts.filter((c) => c.status === 'WAIVER_REQUIRED').length;
  const medium = conflicts.filter((c) => c.severity === 'MEDIUM').length;

  let canSave = true;
  let blockingCode = null;
  let blockingReason = null;
  if (critical > 0) {
    canSave = false;
    blockingCode = 'SOD_CRITICAL_CONFLICT_FORBIDDEN';
    blockingReason = `${critical} CRITICAL Segregation of Duties conflict(s) detected. Critical/non-waivable conflicts cannot be waived in any governance mode.`;
  } else if (!isSingleOwner && unwaivedHigh > 0) {
    canSave = false;
    blockingCode = 'SOD_WAIVER_REQUIRED';
    blockingReason = `${unwaivedHigh} HIGH-risk Segregation of Duties conflict(s) require an audited Risk Acceptance Waiver (mitigating control + expiry date).`;
  }

  return {
    governanceMode: mode,
    canSave,
    blockingCode,
    blockingReason,
    summary: { critical, high, unwaivedHigh, medium, total: conflicts.length },
    conflicts,
  };
}
