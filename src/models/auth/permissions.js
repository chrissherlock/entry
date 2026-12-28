/**
 * Permission catalog, predefined role definitions across administration,
 * accounting operations, and oversight, and actor permission checks.
 */

export const PERMISSIONS = [
  // Ledger & Transactions
  {
    key: 'ledger.view',
    group: 'Ledger & Transactions',
    label: 'View Books & Reports',
    description: 'View bookkeeping systems, balances, Chart of Accounts, and Journal Ledger.',
  },
  {
    key: 'journal.create',
    group: 'Ledger & Transactions',
    label: 'Post Transactions',
    description: 'Record expenses, income, transfers, and multi-line journal entries.',
  },
  {
    key: 'journal.void',
    group: 'Ledger & Transactions',
    label: 'Void / Reverse Entries',
    description: 'Void posted journal entries by posting equal and opposite reversing entries.',
  },
  // Segregation of Duties & Approvals (Phase 10)
  {
    key: 'journal.approve',
    group: 'Internal Controls (SoD)',
    label: 'Approve Journal Entries (4-Eyes)',
    description: 'Approve or reject pending journal entries submitted by another user.',
  },
  {
    key: 'books:control_account_override',
    group: 'Internal Controls (SoD)',
    label: 'Control Account Manual Override',
    description:
      'Execute strictly audited manual overrides on subledger-owned Control Accounts for opening balances, auditor adjustments, or migration reconciliations.',
  },
  {
    key: 'cash.receive',
    group: 'Internal Controls (SoD)',
    label: 'Receive Customer Cash',
    description: 'Record customer cash and bank receipts (segregated from bank reconciliation).',
  },
  {
    key: 'ar.post',
    group: 'Internal Controls (SoD)',
    label: 'Post AR Invoices & Credits',
    description: 'Issue customer invoices and credit memos in the AR sub-ledger.',
  },
  {
    key: 'ap.approve',
    group: 'Internal Controls (SoD)',
    label: 'Approve AP Payments & POs',
    description: 'Approve vendor purchase orders and bill payment runs (4-eyes).',
  },
  {
    key: 'bank.reconcile',
    group: 'Internal Controls (SoD)',
    label: 'Reconcile Bank Accounts',
    description: 'Perform and finalize bank/credit card reconciliations (segregated from cash receipts).',
  },
  {
    key: 'payroll.manage',
    group: 'Internal Controls (SoD)',
    label: 'Manage & Post Payroll',
    description: 'View payroll history, import payroll CSVs, and post salary/wage runs to the General Ledger.',
  },
  // Chart of Accounts & Opening Balances
  {
    key: 'accounts.manage',
    group: 'Chart of Accounts',
    label: 'Manage Chart of Accounts',
    description: 'Add new accounts and delete unused non-system accounts.',
  },
  {
    key: 'opening_balances.manage',
    group: 'Chart of Accounts',
    label: 'Manage Opening Balances',
    description: 'Set, edit, or clear opening balances for a bookkeeping system.',
  },
  // Period Controls & Year-End Close
  {
    key: 'period.lock',
    group: 'Period Controls',
    label: 'Lock / Unlock Periods',
    description: 'Lock or unlock accounting periods to prevent backdated edits.',
  },
  {
    key: 'period.close_year',
    group: 'Period Controls',
    label: 'Year-End Close',
    description: 'Preview and close fiscal years, rolling Net Income into Retained Earnings.',
  },
  // ERP Systems & Ledgers
  {
    key: 'systems.create',
    group: 'Bookkeeping Systems',
    label: 'Create Systems',
    description: 'Create new bookkeeping systems via the Setup Wizard.',
  },
  {
    key: 'systems.delete',
    group: 'Bookkeeping Systems',
    label: 'Delete Systems',
    description: 'Permanently delete secondary bookkeeping systems.',
  },
  // Audit & Compliance
  {
    key: 'audit.view',
    group: 'Audit & Compliance',
    label: 'View Audit Trail',
    description: 'Inspect immutable system, user, period, and journal audit logs.',
  },
  {
    key: 'legal_entity.view',
    group: 'Legal Entity Governance',
    label: 'View Legal Entities & Ownership Proposals',
    description: 'View canonical accounting-entity registry metadata and system-level ownership proposals without exposing protected identity evidence.',
  },
  {
    key: 'legal_entity.manage',
    group: 'Legal Entity Governance',
    label: 'Create Legal Entities & Manage Descriptive Metadata',
    description: 'Create canonical accounting-entity records and append non-identity descriptive metadata in operational duty.',
  },
  {
    key: 'legal_entity.owner.propose',
    group: 'Legal Entity Governance',
    label: 'Propose System-Level Entity Ownership',
    description: 'Submit evidence-referenced ownership proposals for independent approval; does not itself assign ownership.',
  },
  {
    key: 'legal_entity.owner.approve',
    group: 'Legal Entity Governance',
    label: 'Approve System-Level Entity Ownership',
    description: 'Independently approve or reject another principal’s ownership proposal after current claim and verification-decision resolution.',
  },
  // Identity Claims, Evidence & Verification
  {
    key: 'identity.claim.create',
    group: 'Identity Governance',
    label: 'Create Identity Claims',
    description: 'Record typed identity assertions against an exact system-scoped subject and predicate.',
  },
  {
    key: 'identity.claim.correct',
    group: 'Identity Governance',
    label: 'Correct Identity Claims',
    description: 'Append a new version to an existing identity claim without rewriting prior assertions.',
  },
  {
    key: 'identity.evidence.register',
    group: 'Identity Governance',
    label: 'Register Evidence Provenance',
    description: 'Register non-payload evidence metadata and attributable acquisition provenance.',
  },
  {
    key: 'identity.evidence.link',
    group: 'Identity Governance',
    label: 'Associate Evidence with Claims',
    description: 'Append an exact evidence-role association to one immutable claim version.',
  },
  {
    key: 'identity.verification.decide',
    group: 'Identity Governance',
    label: 'Record Verification Decisions',
    description: 'Record attributable verification findings after independent verifier-eligibility checks.',
  },
  {
    key: 'identity.verification.resolve',
    group: 'Identity Governance',
    label: 'Resolve Current Identity Verification',
    description: 'Resolve exact current supported decisions for an authorised, purpose-bound consumer.',
  },
  {
    key: 'identity.lifecycle.manage',
    group: 'Identity Governance',
    label: 'Manage Identity Claim and Decision Lifecycle',
    description: 'Append authorised withdrawal, dispute, invalidation, revocation, expiry and supersession events.',
  },
  // Administration
  {
    key: 'users.manage',
    group: 'Administration',
    label: 'Manage Users',
    description: 'Create, edit, disable/enable users, assign roles, and reset passwords.',
  },
  {
    key: 'roles.manage',
    group: 'Administration',
    label: 'Manage Roles & Permissions',
    description: 'Create, edit, and delete custom RBAC roles and inspect system roles.',
  },
  {
    key: 'settings.system',
    group: 'Administration',
    label: 'Manage System Settings',
    description:
      'Configure global default country, timezone, locale, date/time format, currency, and organisation logo.',
  },
  {
    key: 'tokens.manage',
    group: 'Administration',
    label: 'Manage API Service Tokens',
    description:
      'Mint, inspect, and revoke scoped Bearer API service tokens for external scripts and integrations.',
  },
  // Multi-Currency & FX
  {
    key: 'fx.rates.manage',
    label: 'Manage FX Rates & Currencies',
    group: 'Multi-Currency & FX',
    description: 'Manage registered currencies and record, import, or delete exchange rates.',
  },
  {
    key: 'fx.revalue',
    label: 'Run FX Revaluation',
    group: 'Multi-Currency & FX',
    description: 'Preview and post period-end unrealized FX revaluation adjustments.',
  },
  // Personal Finance & Shadow Audit
  {
    key: 'loan_audit.manage',
    label: 'Manage Loan & Offset Audits',
    group: 'Personal Finance & Shadow Audit',
    description:
      'Configure home loan facilities, interest rate histories, offset links, and bank statement interest reconciliations.',
  },
  {
    key: 'novated_leases.manage',
    label: 'Manage Novated Leases',
    group: 'Personal Finance & Shadow Audit',
    description:
      'Manage salary packaging accounts, multi-vehicle novated leases, deduction schedules, settlements, and pool events.',
  },
];

export const ALL_PERMISSION_KEYS = PERMISSIONS.map((p) => p.key);
export const PERMISSION_SET = new Set(ALL_PERMISSION_KEYS);

export const ROLE_CATEGORIES = {
  administration: 'Administration & IT (Segregated)',
  operations: 'Accounting Operations',
  oversight: 'Oversight & Read-Only',
  custom: 'Custom Roles',
};

export const PREDEFINED_ROLES = [
  /* -------- Administration & IT (Segregated from Financial Posting) -------- */
  {
    key: 'admin',
    name: 'Super Administrator (Break-Glass)',
    category: 'administration',
    description:
      'Unrestricted bootstrap and emergency break-glass access across all accounting, period control, audit, user, role, and system administration capabilities. For strict auditing and Separation of Duties, assign separate IT Admin and Operational accounts for daily work.',
    isSystem: true,
    permissions: [...ALL_PERMISSION_KEYS],
  },
  {
    key: 'it_admin',
    name: 'IT System Administrator (No Posting)',
    category: 'administration',
    description:
      'Dedicated system & user administration for Separation of Duties: configure regional system defaults, manage users, create/delete systems, and review the Audit Trail — with zero ability to view or post financial transactions. Ideal as a separate admin account for a Business Owner.',
    isSystem: true,
    permissions: ['users.manage', 'settings.system', 'tokens.manage', 'systems.create', 'systems.delete', 'audit.view'],
  },
  {
    key: 'security_admin',
    name: 'User & Access Administrator (IAM / RBAC)',
    category: 'administration',
    description:
      'Pure Identity & Access Management (IAM) role: provision/disable users, design custom RBAC roles, manage API service tokens, and monitor the Audit Trail. Completely isolated from financial ledgers, transactions, and system settings.',
    isSystem: true,
    permissions: ['users.manage', 'roles.manage', 'tokens.manage', 'audit.view'],
  },
  {
    key: 'compliance_officer',
    name: 'Compliance & Internal Controls Officer',
    category: 'administration',
    description:
      'Independent governance and 4-eyes oversight: view books, inspect the Audit Trail, approve/reject pending journal entries and AP payment runs, and lock/unlock fiscal periods. Cannot originate transactions, void entries, or manage users/roles.',
    isSystem: true,
    permissions: ['ledger.view', 'audit.view', 'journal.approve', 'ap.approve', 'period.lock'],
  },

  /* -------- Accounting Operations (Sub-Ledger & Operational SoD) -------- */
  {
    key: 'owner',
    name: 'Business Owner (Operational)',
    category: 'operations',
    description:
      'Full day-to-day operational control of the business books — transactions, cash receipts, AP/AR, bank reconciliation, budgets, assets, inventory, payroll, and period close — strictly separated from IT user/role/system administration. Pair with a separate IT System Administrator account when administering users.',
    isSystem: true,
    permissions: [
      'ledger.view',
      'journal.create',
      'journal.void',
      'journal.approve',
      'books:control_account_override',
      'cash.receive',
      'ar.post',
      'ap.approve',
      'bank.reconcile',
      'payroll.manage',
      'accounts.manage',
      'opening_balances.manage',
      'period.lock',
      'period.close_year',
      'systems.create',
      'systems.delete',
      'audit.view',
      'fx.rates.manage',
      'fx.revalue',
      'loan_audit.manage',
      'novated_leases.manage',
      'legal_entity.view',
      'legal_entity.manage',
      'legal_entity.owner.propose',
    ],
  },
  {
    key: 'controller',
    name: 'Financial Controller',
    category: 'operations',
    description:
      'Full accounting oversight including Chart of Accounts, opening balances, period locking, year-end close, payroll, system management, and audit review — separated from IT user/role administration and direct customer cash custody.',
    isSystem: true,
    permissions: [
      'ledger.view',
      'journal.create',
      'journal.void',
      'journal.approve',
      'books:control_account_override',
      'ap.approve',
      'bank.reconcile',
      'payroll.manage',
      'ar.post',
      'accounts.manage',
      'opening_balances.manage',
      'period.lock',
      'period.close_year',
      'systems.create',
      'systems.delete',
      'audit.view',
      'fx.rates.manage',
      'fx.revalue',
      'loan_audit.manage',
      'novated_leases.manage',
      'legal_entity.view',
      'legal_entity.owner.approve',
    ],
  },
  {
    key: 'accountant',
    name: 'Senior Accountant (CPA / CA)',
    category: 'operations',
    description:
      'Full day-to-day and period accounting: post/void entries, manage Chart of Accounts, set opening balances, lock periods, reconcile banks, and review the Audit Trail. Cannot execute year-end close, run payroll, or delete systems.',
    isSystem: true,
    permissions: [
      'ledger.view',
      'journal.create',
      'journal.void',
      'journal.approve',
      'books:control_account_override',
      'bank.reconcile',
      'ar.post',
      'accounts.manage',
      'opening_balances.manage',
      'period.lock',
      'audit.view',
      'fx.rates.manage',
      'fx.revalue',
      'loan_audit.manage',
      'novated_leases.manage',
    ],
  },
  {
    key: 'treasurer',
    name: 'Cash & Treasury Manager',
    category: 'operations',
    description:
      'Segregated treasury & cash verification role: reconcile bank and credit card accounts, manage FX rates and loan/offset interest audits, and approve AP payment runs. Cannot record customer cash receipts, post AR invoices, or create/void journal entries.',
    isSystem: true,
    permissions: ['ledger.view', 'bank.reconcile', 'ap.approve', 'fx.rates.manage', 'loan_audit.manage'],
  },
  {
    key: 'ap_specialist',
    name: 'Accounts Payable (AP) Specialist',
    category: 'operations',
    description:
      'Vendor bills & purchasing clerk: view books and enter vendor bills/expenses. Segregated from AP payment approval (4-eyes), bank reconciliation, and voiding posted entries.',
    isSystem: true,
    permissions: ['ledger.view', 'journal.create'],
  },
  {
    key: 'ar_specialist',
    name: 'Accounts Receivable (AR) Specialist',
    category: 'operations',
    description:
      'Customer billing & collections specialist: issue customer invoices/credit memos and record customer cash receipts. Strictly segregated from bank reconciliation and voiding posted entries.',
    isSystem: true,
    permissions: ['ledger.view', 'ar.post', 'cash.receive'],
  },
  {
    key: 'payroll_admin',
    name: 'Payroll Administrator',
    category: 'operations',
    description:
      'Dedicated payroll specialist: view books, import/post payroll runs, and manage salary-packaged novated leases. Strictly segregated from general journal creation, AP/AR sub-ledgers, bank reconciliation, and user administration.',
    isSystem: true,
    permissions: ['ledger.view', 'payroll.manage', 'novated_leases.manage'],
  },
  {
    key: 'bookkeeper',
    name: 'Bookkeeper',
    category: 'operations',
    description:
      'Operational bookkeeping: view books, post transactions, receive customer cash, post AR invoices, manage FX rates, loan/offset audits, and novated leases, and void erroneous entries via reversing entries. Segregated from bank reconciliation and 4-eyes approvals.',
    isSystem: true,
    permissions: [
      'ledger.view',
      'journal.create',
      'journal.void',
      'cash.receive',
      'ar.post',
      'fx.rates.manage',
      'loan_audit.manage',
      'novated_leases.manage',
    ],
  },
  {
    key: 'clerk',
    name: 'Accounting Clerk',
    category: 'operations',
    description:
      'Maker-checker data entry role: view books, record new transactions, and receive customer cash, but cannot void posted entries, reconcile banks, or approve entries.',
    isSystem: true,
    permissions: ['ledger.view', 'journal.create', 'cash.receive'],
  },

  /* -------- Oversight & Read-Only -------- */
  {
    key: 'auditor',
    name: 'Auditor (Read-Only)',
    category: 'oversight',
    description:
      'Independent internal/external audit role: read-only access to all books, accounts, journal entries, and the complete Audit Trail with zero write permissions.',
    isSystem: true,
    permissions: ['ledger.view', 'audit.view'],
  },
  {
    key: 'viewer',
    name: 'Executive Viewer (Read-Only)',
    category: 'oversight',
    description:
      'Read-only financial visibility for executives, board members, or stakeholders without access to write operations or the internal Audit Trail.',
    isSystem: true,
    permissions: ['ledger.view'],
  },
];

export const DEFAULT_USER_ROLE = 'bookkeeper';
export const LEGACY_ROLE_ALIASES = {
  user: DEFAULT_USER_ROLE,
};

/**
 * Legacy-to-canonical permission key aliases (#145).
 * Standardizes all permission keys to dot-separated notation while keeping
 * existing persisted `books:control_account_override` grants compatible.
 */
export const LEGACY_PERMISSION_ALIASES = Object.freeze({
  'books:control_account_override': 'books.control_account_override',
});

export const CANONICAL_TO_LEGACY_PERMISSION_ALIASES = Object.freeze({
  'books.control_account_override': 'books:control_account_override',
});

export function canonicalizePermissionKey(rawKey) {
  const key = typeof rawKey === 'string' ? rawKey.trim() : '';
  return LEGACY_PERMISSION_ALIASES[key] || key;
}

function equivalentPermissionKeys(rawKey) {
  const key = typeof rawKey === 'string' ? rawKey.trim() : '';
  if (!key) return [];
  const canonical = canonicalizePermissionKey(key);
  const legacy = CANONICAL_TO_LEGACY_PERMISSION_ALIASES[canonical];
  return legacy && legacy !== canonical ? [canonical, legacy] : [canonical];
}

export function normalizePermissionsList(input) {
  if (!Array.isArray(input)) {
    return [];
  }
  const seen = new Set();
  const clean = [];
  for (const raw of input) {
    const key = typeof raw === 'string' ? raw.trim() : '';
    const storageKey = PERMISSION_SET.has(key)
      ? key
      : CANONICAL_TO_LEGACY_PERMISSION_ALIASES[key] && PERMISSION_SET.has(CANONICAL_TO_LEGACY_PERMISSION_ALIASES[key])
        ? CANONICAL_TO_LEGACY_PERMISSION_ALIASES[key]
        : '';
    if (storageKey && !seen.has(storageKey)) {
      seen.add(storageKey);
      clean.push(storageKey);
    }
  }
  return clean;
}

export function actorHasPermission(actor, permission) {
  if (!actor) return false; // fail closed when actor is missing (#105)
  const candidates = equivalentPermissionKeys(permission);
  if (candidates.length === 0) return false;
  if (Array.isArray(actor.permissions)) {
    return actor.permissions.some((p) => candidates.includes(canonicalizePermissionKey(p)) || candidates.includes(p));
  }
  if (actor.role === 'admin') {
    return true;
  }
  const predefined = PREDEFINED_ROLES.find((r) => r.key === actor.role);
  return predefined
    ? predefined.permissions.some((p) => candidates.includes(canonicalizePermissionKey(p)) || candidates.includes(p))
    : false;
}
