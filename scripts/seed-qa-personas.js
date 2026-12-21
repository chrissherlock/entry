/**
 * QA Persona Deck Seed Registry (`scripts/seed-qa-personas.js`)
 *
 * Defines deterministic dev/staging QA personas covering:
 * - Section 5.1 Specialist Roles (AP Clerk, AP Approver, AR Billing Clerk,
 *   Treasury Officer, Payroll Officer, Fixed Asset Manager, External Auditor)
 * - Section 5.2 Structural Stress-Test Roles (Zero-Permission User,
 *   Single-Module Read-Only, Maker-Only No-Approve, Dual-Duty Admin, Personal Owner)
 *
 * Usage (inspect JSON): node scripts/seed-qa-personas.js --dry-run
 */

import { resolveActorCapabilities } from '../src/models/auth/permission-graph.js';

export const QA_PERSONA_DECK = Object.freeze([
  // Section 5.1 — Specialist Roles
  Object.freeze({
    id: 'ap-clerk',
    username: 'qa_ap_clerk',
    displayName: 'QA — AP Clerk (Maker)',
    category: 'specialist',
    duty: 'operational',
    uiProfile: 'FULL_ACCOUNTING',
    governanceMode: 'DUAL_DUTY_MAKER_CHECKER',
    moduleGrants: { payables: { operationalRole: 'operator', domainRole: 'ap_clerk' } },
  }),
  Object.freeze({
    id: 'ap-approver',
    username: 'qa_ap_approver',
    displayName: 'QA — AP Approver (Checker)',
    category: 'specialist',
    duty: 'operational',
    uiProfile: 'FULL_ACCOUNTING',
    governanceMode: 'DUAL_DUTY_MAKER_CHECKER',
    moduleGrants: { payables: { operationalRole: 'approver', domainRole: 'ap_approver' } },
  }),
  Object.freeze({
    id: 'ar-billing',
    username: 'qa_ar_billing',
    displayName: 'QA — AR Billing Clerk',
    category: 'specialist',
    duty: 'operational',
    uiProfile: 'FULL_ACCOUNTING',
    governanceMode: 'DUAL_DUTY_MAKER_CHECKER',
    moduleGrants: { receivables: { operationalRole: 'operator', domainRole: 'ar_clerk' } },
  }),
  Object.freeze({
    id: 'treasury-officer',
    username: 'qa_treasury_officer',
    displayName: 'QA — Treasury Officer',
    category: 'specialist',
    duty: 'operational',
    uiProfile: 'FULL_ACCOUNTING',
    governanceMode: 'DUAL_DUTY_MAKER_CHECKER',
    accessTiers: ['general', 'banking'],
    moduleGrants: { treasury: { operationalRole: 'approver', domainRole: 'treasury_officer' } },
  }),
  Object.freeze({
    id: 'payroll-officer',
    username: 'qa_payroll_officer',
    displayName: 'QA — Payroll Officer',
    category: 'specialist',
    duty: 'operational',
    uiProfile: 'FULL_ACCOUNTING',
    governanceMode: 'DUAL_DUTY_MAKER_CHECKER',
    accessTiers: ['general', 'payroll'],
    moduleGrants: { payroll: { operationalRole: 'owner', domainRole: 'payroll_officer' } },
  }),
  Object.freeze({
    id: 'asset-manager',
    username: 'qa_asset_manager',
    displayName: 'QA — Fixed Asset Manager',
    category: 'specialist',
    duty: 'operational',
    uiProfile: 'FULL_ACCOUNTING',
    governanceMode: 'DUAL_DUTY_MAKER_CHECKER',
    moduleGrants: { assets: { operationalRole: 'owner', domainRole: 'asset_manager' } },
  }),
  Object.freeze({
    id: 'external-auditor',
    username: 'qa_external_auditor',
    displayName: 'QA — External Auditor (Read-Only)',
    category: 'specialist',
    duty: 'operational',
    uiProfile: 'FULL_ACCOUNTING',
    governanceMode: 'DUAL_DUTY_MAKER_CHECKER',
    moduleGrants: { books: { operationalRole: 'viewer', domainRole: 'auditor' } },
  }),
  // Section 5.2 — Structural Stress-Test Roles
  Object.freeze({
    id: 'zero-permission',
    username: 'qa_zero_perms',
    displayName: 'QA — Zero-Permission Fallback User',
    category: 'stress-test',
    duty: 'operational',
    uiProfile: 'FULL_ACCOUNTING',
    governanceMode: 'DUAL_DUTY_MAKER_CHECKER',
    moduleGrants: {},
  }),
  Object.freeze({
    id: 'single-module-readonly',
    username: 'qa_single_readonly',
    displayName: 'QA — Single-Module Read-Only (Stock)',
    category: 'stress-test',
    duty: 'operational',
    uiProfile: 'FULL_ACCOUNTING',
    governanceMode: 'DUAL_DUTY_MAKER_CHECKER',
    moduleGrants: { stock: { operationalRole: 'viewer', domainRole: '' } },
  }),
  Object.freeze({
    id: 'maker-only-no-approve',
    username: 'qa_maker_only',
    displayName: 'QA — Maker-Only Across AP/AR',
    category: 'stress-test',
    duty: 'operational',
    uiProfile: 'FULL_ACCOUNTING',
    governanceMode: 'DUAL_DUTY_MAKER_CHECKER',
    moduleGrants: {
      payables: { operationalRole: 'operator', domainRole: 'ap_clerk' },
      receivables: { operationalRole: 'operator', domainRole: 'ar_clerk' },
    },
  }),
  Object.freeze({
    id: 'dual-duty-admin',
    username: 'qa_admin_duty',
    displayName: 'QA — ERP Admin Duty',
    category: 'stress-test',
    duty: 'admin',
    isErpAdmin: true,
    uiProfile: 'FULL_ACCOUNTING',
    governanceMode: 'DUAL_DUTY_MAKER_CHECKER',
    moduleGrants: {},
  }),
  Object.freeze({
    id: 'personal-owner',
    username: 'qa_personal_owner',
    displayName: 'QA — Personal Finance Owner',
    category: 'stress-test',
    duty: 'operational',
    uiProfile: 'SIMPLIFIED_PERSONAL',
    governanceMode: 'SINGLE_OWNER',
    accessTiers: ['general', 'banking'],
    moduleGrants: {
      books: { operationalRole: 'owner', domainRole: '' },
      treasury: { operationalRole: 'owner', domainRole: '' },
      leases: { operationalRole: 'owner', domainRole: '' },
      loans: { operationalRole: 'owner', domainRole: '' },
    },
  }),
]);

export function evaluateQaPersonaDeck() {
  return QA_PERSONA_DECK.map((persona) => {
    const resolved = resolveActorCapabilities({
      moduleGrants: persona.moduleGrants,
      isErpAdmin: Boolean(persona.isErpAdmin),
      activeDuty: persona.duty,
      governanceMode: persona.governanceMode,
      uiProfile: persona.uiProfile,
      accessTiers: persona.accessTiers || ['general'],
    });
    const visibleModules = Object.entries(resolved.ui.workbenches)
      .filter(([, wb]) => wb.visible)
      .map(([modKey]) => modKey);
    return {
      id: persona.id,
      username: persona.username,
      category: persona.category,
      uiProfile: persona.uiProfile,
      zeroPermissionFallback: resolved.ui.zeroPermissionFallback,
      visibleModuleCount: visibleModules.length,
      sodConflictCount: resolved.sodConflicts.length,
    };
  });
}

if (process.argv.includes('--dry-run')) {
  console.log(JSON.stringify(evaluateQaPersonaDeck(), null, 2));
}
