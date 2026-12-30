/**
 * Book/Entity Accounting Context vs. UI Profile & Display Preferences
 * (`src/models/shared/book-context-policy.js`, ADR-0009, Issue #60).
 *
 * Strictly separates legal/accounting entity context (entityType, bookPurpose,
 * jurisdiction, taxRegistrations, governanceMode) from UI presentation
 * preferences (uiProfile, showAccountingDetails).
 *
 * Security invariant:
 *   UI preferences (`uiProfile`, `showAccountingDetails`) control terminology
 *   and visual layout ONLY. They NEVER grant permissions, expand API access, or
 *   enable accounting workflows unsupported by the entity/book context.
 */

export const ENTITY_TYPES = Object.freeze([
  'INDIVIDUAL_HOUSEHOLD',
  'SOLE_TRADER',
  'COMPANY_PTY_LTD',
  'TRUST',
  'PARTNERSHIP',
]);

export const BOOK_PURPOSES = Object.freeze([
  'HOUSEHOLD',
  'BUSINESS_OPERATING',
  'INVESTMENT_PORTFOLIO',
  'TUTORIAL_SANDBOX',
]);

export const GOVERNANCE_MODES = Object.freeze([
  'SINGLE_OWNER',
  'TWO_PARTY_FOUR_EYES',
  'DUAL_DUTY_MAKER_CHECKER',
  'SOD_DISABLED',
]);

export const UI_PROFILES = Object.freeze([
  'SIMPLIFIED_PERSONAL',
  'FULL_ACCOUNTING',
]);

/**
 * Explicit supported/unsupported workflow matrix (replaces "zero functionality loss").
 */
export const WORKFLOW_SUPPORT_MATRIX = Object.freeze({
  core_double_entry: Object.freeze({
    supportedPurposes: Object.freeze(['HOUSEHOLD', 'BUSINESS_OPERATING', 'INVESTMENT_PORTFOLIO', 'TUTORIAL_SANDBOX']),
    requiredPermission: 'journal.create',
    requiresTaxReg: null,
  }),
  bank_reconciliation: Object.freeze({
    supportedPurposes: Object.freeze(['HOUSEHOLD', 'BUSINESS_OPERATING', 'INVESTMENT_PORTFOLIO', 'TUTORIAL_SANDBOX']),
    requiredPermission: 'bank.reconcile',
    requiresTaxReg: null,
  }),
  gst_bas_lodgement: Object.freeze({
    supportedPurposes: Object.freeze(['BUSINESS_OPERATING', 'TUTORIAL_SANDBOX']),
    requiredPermission: 'tax.manage',
    requiresTaxReg: 'gstRegistered',
  }),
  payroll_stp_execution: Object.freeze({
    supportedPurposes: Object.freeze(['BUSINESS_OPERATING', 'TUTORIAL_SANDBOX']),
    requiredPermission: 'payroll.manage',
    requiresTaxReg: 'paygWithholdingRegistered',
  }),
  commercial_aasb16_leases: Object.freeze({
    supportedPurposes: Object.freeze(['BUSINESS_OPERATING', 'INVESTMENT_PORTFOLIO', 'TUTORIAL_SANDBOX']),
    requiredPermission: 'journal.create',
    requiresTaxReg: null,
  }),
  novated_lease_packaging: Object.freeze({
    supportedPurposes: Object.freeze(['HOUSEHOLD', 'BUSINESS_OPERATING', 'TUTORIAL_SANDBOX']),
    requiredPermission: 'novated_leases.manage',
    requiresTaxReg: null,
  }),
  control_account_override: Object.freeze({
    supportedPurposes: Object.freeze(['HOUSEHOLD', 'BUSINESS_OPERATING', 'INVESTMENT_PORTFOLIO', 'TUTORIAL_SANDBOX']),
    requiredPermission: 'books:control_account_override',
    requiresTaxReg: null,
  }),
});

/**
 * Migrate legacy `PERSONAL` / `BUSINESS` book profile strings into the
 * separated `{ bookContext, uiPreferences }` structure.
 */
export function migrateLegacyBookProfile(legacyProfile, { showAccountingDetails = false } = {}) {
  const norm = String(legacyProfile || 'BUSINESS').trim().toUpperCase();
  if (norm === 'PERSONAL') {
    return Object.freeze({
      bookContext: Object.freeze({
        entityType: 'INDIVIDUAL_HOUSEHOLD',
        bookPurpose: 'HOUSEHOLD',
        jurisdiction: 'AU',
        taxRegistrations: Object.freeze({
          gstRegistered: false,
          paygWithholdingRegistered: false,
          fbtRegistered: false,
        }),
        governanceMode: 'SINGLE_OWNER',
      }),
      uiPreferences: Object.freeze({
        uiProfile: 'SIMPLIFIED_PERSONAL',
        showAccountingDetails: Boolean(showAccountingDetails),
      }),
    });
  }
  return Object.freeze({
    bookContext: Object.freeze({
      entityType: 'COMPANY_PTY_LTD',
      bookPurpose: 'BUSINESS_OPERATING',
      jurisdiction: 'AU',
      taxRegistrations: Object.freeze({
        gstRegistered: true,
        paygWithholdingRegistered: true,
        fbtRegistered: false,
      }),
      governanceMode: 'DUAL_DUTY_MAKER_CHECKER',
    }),
    uiPreferences: Object.freeze({
      uiProfile: 'FULL_ACCOUNTING',
      showAccountingDetails: true,
    }),
  });
}

/**
 * Evaluate workflow support, backend authorization, and presentation hints.
 *
 * Notice: `allowed` depends ONLY on `bookContext` and `actorPermissions` —
 * changing `uiProfile` or `showAccountingDetails` can NEVER alter `allowed`
 * or `supportedForBook`.
 */
export function evaluateWorkflowAccess({
  bookContext,
  actorPermissions = [],
  uiPreferences = {},
  workflowKey,
}) {
  const spec = WORKFLOW_SUPPORT_MATRIX[workflowKey];
  if (!spec) {
    return {
      workflowKey,
      supportedForBook: false,
      authorized: false,
      allowed: false,
      reasonCode: 'UNKNOWN_WORKFLOW',
      presentation: { showDebitsCredits: Boolean(uiPreferences.showAccountingDetails) },
    };
  }

  const purpose = String(bookContext?.bookPurpose || 'BUSINESS_OPERATING').toUpperCase();
  const taxRegs = bookContext?.taxRegistrations || {};
  const perms = new Set(Array.isArray(actorPermissions) ? actorPermissions : []);

  let supportedForBook = spec.supportedPurposes.includes(purpose);
  let reasonCode = supportedForBook ? null : 'UNSUPPORTED_FOR_BOOK_PURPOSE';

  if (supportedForBook && spec.requiresTaxReg && !taxRegs[spec.requiresTaxReg]) {
    supportedForBook = false;
    reasonCode = 'TAX_REGISTRATION_REQUIRED';
  }

  const authorized = perms.has(spec.requiredPermission) || perms.has('*');
  if (supportedForBook && !authorized) {
    reasonCode = 'PERMISSION_DENIED';
  }

  const uiProfile = UI_PROFILES.includes(uiPreferences?.uiProfile)
    ? uiPreferences.uiProfile
    : 'FULL_ACCOUNTING';
  const showDebitsCredits =
    uiProfile === 'FULL_ACCOUNTING' || Boolean(uiPreferences?.showAccountingDetails);

  return {
    workflowKey,
    supportedForBook,
    authorized,
    allowed: supportedForBook && authorized,
    reasonCode,
    presentation: {
      uiProfile,
      showDebitsCredits,
      terminology: uiProfile === 'SIMPLIFIED_PERSONAL' ? 'plain_language' : 'accounting',
    },
  };
}
