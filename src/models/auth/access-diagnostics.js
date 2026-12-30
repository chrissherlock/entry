/**
 * Tenant Access & Separation of Duties Diagnostic Engine
 * (`src/models/auth/access-diagnostics.js`)
 *
 * Scans active tenant users through the authoritative permission graph
 * (`resolveActorCapabilities`) and produces plain-English findings with
 * concrete, 1-click remediation actions for the Admin Duty Fixer Wizard.
 */

import { resolveActorCapabilities } from './permission-graph.js';
import {
  SUBROLE_REGISTRY,
  evaluateSubroleSod,
} from './subrole-registry.js';
import { mapLegacyGlobalRoleToModuleGrants } from '../erp/sod-conflict-matrix.js';

const ROLE_LABELS = Object.freeze({
  none: 'No Access',
  viewer: 'Viewer',
  operator: 'Operator (Maker)',
  approver: 'Approver (Checker)',
  owner: 'Owner (Maker + Checker)',
});

/**
 * Evaluates all active users in a tenant and produces guided remediation findings.
 *
 * @param {object} params
 * @param {Array<object>} params.users - Tenant users from auth.listUsers()
 * @param {(userId: number) => object|null} [params.getUserGrants] - Optional per-user ERP grant loader
 * @param {string} [params.governanceMode='DUAL_DUTY_MAKER_CHECKER']
 * @param {string} [params.bookType='BUSINESS']
 * @param {boolean} [params.supportsPerUserGrants=true]
 */
export function diagnoseTenantAccess({
  users = [],
  getUserGrants = null,
  getUserCustomRoles = null,
  governanceMode = 'DUAL_DUTY_MAKER_CHECKER',
  bookType = 'BUSINESS',
  supportsPerUserGrants = true,
} = {}) {
  const activeUsers = (Array.isArray(users) ? users : []).filter(
    (u) => u && u.isActive !== false && u.is_active !== 0 && !u.disabled
  );

  const evaluated = activeUsers.map((user) => {
    const grants = typeof getUserGrants === 'function' ? getUserGrants(user.id) : null;
    const customRoleAssignment = typeof getUserCustomRoles === 'function' ? getUserCustomRoles(user.id) : null;
    const customCapabilities = Array.isArray(customRoleAssignment?.capabilities) ? customRoleAssignment.capabilities : [];
    const customRoles = Array.isArray(customRoleAssignment?.roles)
      ? customRoleAssignment.roles.map((r) => ({ id: r.id, slug: r.slug, name: r.name }))
      : [];
    const accessTiers = Array.isArray(customRoleAssignment?.accessTiers) && customRoleAssignment.accessTiers.length > 0
      ? customRoleAssignment.accessTiers
      : ['general'];
    const fieldScopes = Array.isArray(customRoleAssignment?.fieldScopes) ? customRoleAssignment.fieldScopes : [];

    const moduleGrants = grants?.modules || mapLegacyGlobalRoleToModuleGrants(user.role || 'viewer');
    const isErpAdmin = grants
      ? Boolean(grants.isErpAdmin)
      : Boolean(user.hasAdminDuty || user.adminRole || user.role === 'admin');
    const hasOperationalDuty = user.hasOperationalDuty !== false;

    const resolved = hasOperationalDuty
      ? resolveActorCapabilities({
          moduleGrants,
          customCapabilities,
          isErpAdmin: false,
          activeDuty: 'operator',
          governanceMode,
          uiProfile: 'FULL_ACCOUNTING',
          accessTiers,
        })
      : null;

    const subroleSod = resolved
      ? evaluateSubroleSod(resolved.capabilities, { governanceMode })
      : { subroles: [], subroleConflicts: [] };
    const subroles = (subroleSod.subroles || [])
      .map((k) => SUBROLE_REGISTRY[k])
      .filter(Boolean)
      .map((sr) => ({
        key: sr.key,
        label: sr.label,
        module: sr.module,
        moduleLabel: sr.moduleLabel,
        resource: sr.resource,
        resourceLabel: sr.resourceLabel,
        hasIntraSod: sr.hasIntraSod,
      }));

    return {
      user,
      displayName: user.formattedName || user.displayName || user.username || `User #${user.id}`,
      username: user.username || '',
      isErpAdmin,
      hasOperationalDuty,
      grants,
      moduleGrants,
      customRoles,
      accessTiers,
      fieldScopes,
      subroles,
      subroleConflicts: subroleSod.subroleConflicts || [],
      resolved,
    };
  });

  const operationalEvaluated = evaluated.filter((e) => e.hasOperationalDuty);
  const findings = [];

  // 0. Flag deliberate SoD disablement prominently for audit & remediation
  if (governanceMode === 'SOD_DISABLED') {
    findings.push({
      id: 'sod-deliberately-disabled',
      type: 'SOD_DELIBERATELY_DISABLED',
      severity: 'WARNING',
      title: 'Separation of Duties has been deliberately turned off (Not Recommended)',
      summary:
        'An administrator deliberately disabled Separation of Duties enforcement for this organisation. Overlapping Maker, Checker, and Releaser subroles are currently permitted without independent approval.',
      whyItMatters:
        'Turning off Separation of Duties is a serious internal-control weakness: a single person can create suppliers or bills, approve them, and release payments without a second pair of eyes — increasing the risk of undetected fraud, erroneous payments, and audit qualification. Entry permanently records this mode separately from Single-Owner (Solo) mode so auditors know SoD was deliberately overridden.',
      affectedUserId: null,
      affectedUserName: 'All Users',
      moduleKey: null,
      moduleLabel: 'Organisation Governance',
      fixes: [
        {
          id: 'reenable-maker-checker',
          actionType: 'SET_GOVERNANCE_MODE',
          targetMode: 'DUAL_DUTY_MAKER_CHECKER',
          recommended: operationalEvaluated.length >= 3,
          label: 'Re-enable Business (Maker / Checker) Mode',
          description: 'Restores strict static Separation of Duties across all modules (recommended for 3+ people).',
        },
        {
          id: 'reenable-two-party',
          actionType: 'SET_GOVERNANCE_MODE',
          targetMode: 'TWO_PARTY_FOUR_EYES',
          recommended: operationalEvaluated.length === 2,
          label: 'Switch to Two-Party (Co-Owner / Four-Eyes) Mode',
          description: 'Requires the other co-owner to approve transactions (recommended for 2-person teams).',
        },
        {
          id: 'reenable-single-owner',
          actionType: 'SET_GOVERNANCE_MODE',
          targetMode: 'SINGLE_OWNER',
          recommended: operationalEvaluated.length <= 1,
          label: 'Switch to Single-Owner (Solo) Mode',
          description: 'Use this instead if only one person operates the business solo, rather than leaving SoD disabled.',
        },
      ],
    });
  }

  // 1. Check for Solo Governance Mismatch (Maker/Checker enabled with only 1 operational user)
  const usersWithBlockingSod = operationalEvaluated.filter((e) =>
    (e.resolved?.sodConflicts || []).some((c) => c.severity === 'BLOCKING')
  );

  const TWO_PARTY_CAPABILITY_MATRIX = Object.freeze({
    canSeparate: Object.freeze([
      '2-way Maker / Checker on journals, bills, invoices, and transfers (Partner A enters, Partner B approves).',
      'Co-Owner Four-Eyes approval: both partners can initiate and approve entries, as long as neither approves their own entry.',
      'Admin Duty vs. Operational Duty session separation (system configuration stays isolated from day-to-day ledger posting).',
    ]),
    cannotSeparate: Object.freeze([
      '3-way Payables chains (Manage Suppliers → Enter Bills → Release Payment Batches) mathematically require at least 3 distinct people.',
      '3-way Receivables / Cash chains (Manage Customers → Record Receipts → Reconcile Bank Statements) require at least 3 distinct people.',
      'Independent Payroll + Bank Reconciliation + Approval chains require a 3rd person (such as an external bookkeeper or accountant).',
    ]),
  });

  if (
    governanceMode === 'DUAL_DUTY_MAKER_CHECKER' &&
    operationalEvaluated.length === 1 &&
    usersWithBlockingSod.length === 1
  ) {
    const solo = operationalEvaluated[0];
    findings.push({
      id: 'solo-governance-mismatch',
      type: 'SOLO_GOVERNANCE_MISMATCH',
      severity: 'BLOCKING',
      title: 'Maker / Checker mode is active, but only 1 person uses this system',
      summary: `${solo.displayName} is the only active operational user, so requiring a second person to approve transactions creates Separation of Duties conflicts across their workspaces.`,
      whyItMatters:
        'Business (Maker / Checker) mode prevents the same person from both creating and approving entries. If you operate solo, Single-Owner mode allows direct posting while keeping overlapping duties visible as residual-risk advisories for accountable-owner acknowledgement and compensating controls.',
      affectedUserId: solo.user.id,
      affectedUserName: solo.displayName,
      moduleKey: null,
      moduleLabel: 'Organisation Governance',
      fixes: [
        {
          id: 'switch-single-owner',
          actionType: 'SET_GOVERNANCE_MODE',
          targetMode: 'SINGLE_OWNER',
          recommended: true,
          label: 'Switch to Single-Owner (Solo) Mode',
          description:
            'Recommended for solo operators. Allows direct posting without self-approval blocks; you can switch back to Maker / Checker whenever you add a second person.',
        },
        {
          id: 'add-second-user',
          actionType: 'OPEN_LINK',
          href: '/settings.html#users',
          recommended: false,
          label: 'Keep Maker / Checker & Add a Second User',
          description:
            'Open the Users Directory to invite a bookkeeper, accountant, or second approver so duties can be split between two people.',
        },
      ],
    });
  } else if (
    governanceMode === 'DUAL_DUTY_MAKER_CHECKER' &&
    operationalEvaluated.length === 2 &&
    usersWithBlockingSod.length > 0
  ) {
    const names = operationalEvaluated.map((e) => e.displayName).join(' and ');
    findings.push({
      id: 'two-party-governance-advisory',
      type: 'TWO_PARTY_GOVERNANCE_ADVISORY',
      severity: 'BLOCKING',
      title: '2-party team detected — full 3-way Separation of Duties is not possible with 2 users',
      summary: `Only 2 operational users exist (${names}). Under strict Maker / Checker mode, 3-way chains cannot be fully separated without either switching to Two-Party (Co-Owner / Four-Eyes) or adding a 3rd user.`,
      whyItMatters:
        'With 2 co-owners or a business owner + bookkeeper, locking one person to Maker-only and the other to Checker-only breaks holiday cover and still cannot separate 3-stage chains (e.g. Supplier Setup → Bill Entry → Payment Release).',
      affectedUserId: operationalEvaluated[0].user.id,
      affectedUserName: names,
      moduleKey: null,
      moduleLabel: 'Two-Party Governance',
      twoPartyMatrix: TWO_PARTY_CAPABILITY_MATRIX,
      fixes: [
        {
          id: 'switch-two-party-four-eyes',
          actionType: 'SET_GOVERNANCE_MODE',
          targetMode: 'TWO_PARTY_FOUR_EYES',
          recommended: true,
          label: 'Switch to Two-Party (Co-Owner / Four-Eyes) Mode',
          description:
            'Recommended for 2-person teams. Both users can initiate and approve transactions while preventing anyone from approving their own entries.',
        },
        {
          id: 'keep-strict-split-two-party',
          actionType: 'CONTINUE_ROLE_SPLIT',
          recommended: false,
          label: 'Cannot use Four-Eyes? Stay in Strict Maker / Checker & split 2-way roles below',
          description:
            'Proceed to assign one user as Maker (Operator) and the other as Checker (Approver) per workspace. Note: 3-way chains will still require a 3rd user.',
        },
        {
          id: 'add-third-user',
          actionType: 'OPEN_LINK',
          href: '/settings.html#users',
          recommended: false,
          label: 'Add a 3rd User (e.g. External Accountant / Bookkeeper)',
          description:
            'Open the Users Directory to add a 3rd operational user so 3-way Creator / Approver / Releaser separation can be enforced.',
        },
      ],
    });
  } else if (governanceMode === 'TWO_PARTY_FOUR_EYES' && operationalEvaluated.length <= 2) {
    findings.push({
      id: 'two-party-scope-note',
      type: 'TWO_PARTY_SCOPE_NOTE',
      severity: 'ADVISORY',
      title: 'Two-Party (Co-Owner / Four-Eyes) Mode is active',
      summary:
        'Both co-owners can create and approve transactions, while Four-Eyes controls prevent anyone from approving their own entries.',
      whyItMatters:
        'Because there are 2 operational users, 2-way approval is protected, while full 3-way separation (Creator, Approver, Releaser) requires adding a 3rd user.',
      affectedUserId: null,
      affectedUserName: null,
      moduleKey: null,
      moduleLabel: 'Two-Party Governance',
      twoPartyMatrix: TWO_PARTY_CAPABILITY_MATRIX,
      fixes: [
        {
          id: 'add-third-user-advisory',
          actionType: 'OPEN_LINK',
          href: '/settings.html#users',
          recommended: false,
          label: 'Add a 3rd User to Enable Full 3-Way Separation',
          description: 'When your team grows to 3+ operational users, you can upgrade to full Business (Maker / Checker) mode.',
        },
        {
          id: 'upgrade-maker-checker',
          actionType: 'SET_GOVERNANCE_MODE',
          targetMode: 'DUAL_DUTY_MAKER_CHECKER',
          recommended: false,
          label: 'Switch to Strict Business (Maker / Checker) Mode',
          description: 'Enforce strict static role separation across every workspace.',
        },
      ],
    });
  }

  // 2. Per-user, per-module SoD conflicts (deduplicated per user + module)
  for (const entry of operationalEvaluated) {
    const conflicts = entry.resolved?.sodConflicts || [];
    if (!conflicts.length) continue;

    // Group conflicts by the actual module from capability key `a` (e.g. "treasury:transfer:create" -> "treasury")
    const byModule = new Map();
    for (const c of conflicts) {
      const capA = String(c.a || c.capability || '');
      const modKey = c.module || (capA.includes(':') ? capA.split(':')[0] : 'books');
      if (!byModule.has(modKey)) byModule.set(modKey, []);
      byModule.get(modKey).push(c);
    }

    for (const [modKey, modConflicts] of byModule.entries()) {
      const hasBlocking = modConflicts.some((c) => c.severity === 'BLOCKING');
      const severity = hasBlocking ? 'BLOCKING' : 'ADVISORY';
      const modMeta = entry.resolved?.modules?.[modKey] || {};
      const modLabel = modMeta.label || modKey;
      const roleKey = String(modMeta.operationalRole || 'owner').toLowerCase();
      const roleLabel = ROLE_LABELS[roleKey] || roleKey;

      const uniqueReasons = [...new Set(modConflicts.map((c) => c.reason).filter(Boolean))];
      const conciseSummary =
        uniqueReasons.length <= 1
          ? uniqueReasons[0] || `${entry.displayName} holds overlapping duties in ${modLabel}.`
          : `${roleLabel} grants ${uniqueReasons.length} overlapping create, approve, or release permissions in ${modLabel}.`;
      const fixes = [];

      if (supportsPerUserGrants) {
        fixes.push(
          {
            id: `set-operator-${entry.user.id}-${modKey}`,
            actionType: 'SET_MODULE_ROLE',
            userId: entry.user.id,
            moduleKey: modKey,
            targetRole: 'operator',
            recommended: operationalEvaluated.length > 1,
            label: `Set ${entry.displayName} to Operator (Maker Only) in ${modLabel}`,
            description:
              'Allows creating and submitting entries in this workspace, while requiring another person to approve or release them.',
          },
          {
            id: `set-approver-${entry.user.id}-${modKey}`,
            actionType: 'SET_MODULE_ROLE',
            userId: entry.user.id,
            moduleKey: modKey,
            targetRole: 'approver',
            recommended: false,
            label: `Set ${entry.displayName} to Approver (Checker Only) in ${modLabel}`,
            description:
              'Allows reviewing and approving entries created by others, without creating new draft transactions.',
          },
          {
            id: `set-viewer-${entry.user.id}-${modKey}`,
            actionType: 'SET_MODULE_ROLE',
            userId: entry.user.id,
            moduleKey: modKey,
            targetRole: 'viewer',
            recommended: false,
            label: `Set ${entry.displayName} to Viewer (Read-Only) in ${modLabel}`,
            description: 'Removes create and approve permissions in this workspace while keeping full read visibility.',
          }
        );
      }

      if (governanceMode === 'DUAL_DUTY_MAKER_CHECKER' && operationalEvaluated.length === 1) {
        fixes.unshift({
          id: `switch-single-owner-${entry.user.id}-${modKey}`,
          actionType: 'SET_GOVERNANCE_MODE',
          targetMode: 'SINGLE_OWNER',
          recommended: true,
          label: 'Switch System to Single-Owner (Solo) Mode',
          description:
            'Resolves all solo maker/checker conflicts at once because only 1 active operational user exists in this system.',
        });
      }

      const matchingSubroleConflicts = (entry.subroleConflicts || []).filter(
        (sc) => sc.scope === modLabel || (modKey === 'cross_module' && sc.scope === 'Cross-Module')
      );

      findings.push({
        id: `sod-${entry.user.id}-${modKey}`,
        type: 'USER_SOD_CONFLICT',
        severity,
        title: `${entry.displayName} · ${modLabel}`,
        summary: conciseSummary,
        details: uniqueReasons,
        subroleConflicts: matchingSubroleConflicts,
        whyItMatters:
          severity === 'BLOCKING'
            ? `Current role is ${roleLabel}. Under Business (Maker / Checker) governance, one person should not hold conflicting subroles in ${modLabel}.`
            : `Single-Owner mode is active, so this overlap (${roleLabel}) is permitted with residual-risk disclosure. Document compensating controls (such as independent external bank reconciliation) and split subroles once another person joins.`,
        affectedUserId: entry.user.id,
        affectedUserName: entry.displayName,
        moduleKey: modKey,
        moduleLabel: modLabel,
        currentRole: roleKey,
        fixes,
      });
    }
  }

  // 3. Zero operational access check (users who can log in as Operator but see 0 workspaces)
  for (const entry of operationalEvaluated) {
    if (!entry.resolved?.ui?.zeroPermissionFallback) continue;
    const fixes = supportsPerUserGrants
      ? [
          {
            id: `grant-books-operator-${entry.user.id}`,
            actionType: 'SET_MODULE_ROLE',
            userId: entry.user.id,
            moduleKey: 'books',
            targetRole: 'operator',
            recommended: true,
            label: `Grant ${entry.displayName} Operator access to Everyday Ledger`,
            description: 'Gives this user immediate access to record and submit everyday transactions.',
          },
          {
            id: `grant-books-viewer-${entry.user.id}`,
            actionType: 'SET_MODULE_ROLE',
            userId: entry.user.id,
            moduleKey: 'books',
            targetRole: 'viewer',
            recommended: false,
            label: `Grant ${entry.displayName} Viewer (Read-Only) access to Everyday Ledger`,
            description: 'Lets this user inspect accounts and reports without editing or posting.',
          },
        ]
      : [
          {
            id: `edit-user-${entry.user.id}`,
            actionType: 'OPEN_LINK',
            href: '/settings.html#users',
            recommended: true,
            label: `Configure Roles for ${entry.displayName}`,
            description: 'Open the Users Directory to assign workspace access.',
          },
        ];

    findings.push({
      id: `zero-access-${entry.user.id}`,
      type: 'ZERO_OPERATIONAL_ACCESS',
      severity: 'WARNING',
      title: `${entry.displayName} has Operational Duty enabled but zero workspaces assigned`,
      summary: `${entry.displayName} can sign in as an Operator, but has no module roles enabled and will see an empty workspace screen.`,
      whyItMatters:
        'Assign at least one workspace role (such as Everyday Ledger Viewer or Operator), or remove Operational Duty if this is an Admin-only account.',
      affectedUserId: entry.user.id,
      affectedUserName: entry.displayName,
      moduleKey: 'books',
      moduleLabel: 'Everyday Ledger',
      currentRole: 'none',
      fixes,
    });
  }

  const blockingCount = findings.filter((f) => f.severity === 'BLOCKING').length;
  const warningCount = findings.filter((f) => f.severity === 'WARNING').length;
  const advisoryCount = findings.filter((f) => f.severity === 'ADVISORY').length;

  const usersSummary = evaluated.map((e) => ({
    userId: e.user.id,
    displayName: e.displayName,
    username: e.username,
    isErpAdmin: e.isErpAdmin,
    hasOperationalDuty: e.hasOperationalDuty,
    customRoles: e.customRoles,
    accessTiers: e.accessTiers,
    fieldScopes: e.fieldScopes,
    subroleCount: e.subroles.length,
    subroles: e.subroles,
    subroleConflicts: e.subroleConflicts,
    conflictCount: e.subroleConflicts.length,
  }));

  return {
    summary: {
      usersScanned: activeUsers.length,
      operationalUsers: operationalEvaluated.length,
      blockingCount,
      warningCount,
      advisoryCount,
      totalFindings: findings.length,
      healthy: blockingCount === 0 && warningCount === 0,
      governanceMode,
      bookType,
    },
    usersSummary,
    findings,
  };
}
