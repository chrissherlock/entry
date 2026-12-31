import test from 'node:test';
import assert from 'node:assert/strict';
import {
  humanizeAuditAction,
  extractBeforeAfterDiffs,
  buildAuditPlainSummary,
  formatAuditTarget,
  formatGovernanceBadge,
  parseAuditDetails,
} from '../../../packages/shared-ui/audit-humanizer.js';

test('#1219 AC-01.1: humanizeAuditAction maps known and unknown internal action keys to plain English', () => {
  const converted = humanizeAuditAction('erp.entity_context.converted');
  assert.equal(converted.title, 'Organisation & Governance Updated');
  assert.equal(converted.category, 'governance');

  const sod = humanizeAuditAction('sod.violation.blocked');
  assert.equal(sod.title, 'SoD Conflict Blocked');
  assert.equal(sod.tone, 'danger');

  const fallback = humanizeAuditAction('entry.stock.movement.reverse');
  assert.equal(fallback.title, 'Stock Movement Reverse');
  assert.equal(fallback.category, 'operational');
});

test('#1219 AC-01.2: extractBeforeAfterDiffs produces human-readable nested diffs and omits unchanged fields', () => {
  const details = {
    before: {
      entityType: 'SOLE_TRADER',
      bookPurpose: 'BUSINESS_OPERATING',
      governanceMode: 'DUAL_DUTY_MAKER_CHECKER',
      taxRegistrations: { gstRegistered: true, paygWithholdingRegistered: false },
    },
    after: {
      entityType: 'SOLE_TRADER',
      bookPurpose: 'BUSINESS_OPERATING',
      governanceMode: 'SINGLE_OWNER',
      taxRegistrations: { gstRegistered: true, paygWithholdingRegistered: true },
    },
  };

  const diffs = extractBeforeAfterDiffs(details);
  assert.equal(diffs.length, 2);
  assert.deepEqual(diffs[0], {
    key: 'governanceMode',
    label: 'Governance Mode',
    before: 'Business (Maker / Checker)',
    after: 'Single Owner (Solo)',
  });
  assert.deepEqual(diffs[1], {
    key: 'taxRegistrations.paygWithholdingRegistered',
    label: 'PAYG Withholding',
    before: 'No',
    after: 'Yes',
  });

  const summary = buildAuditPlainSummary({}, details, diffs);
  assert.match(summary, /Governance Mode: Business \(Maker \/ Checker\) → Single Owner \(Solo\)/);
  assert.doesNotMatch(summary, /\{"before":/);
});

test('#1219 AC-02.1: formatGovernanceBadge maps all 4 modes + legacy with semantic tones', () => {
  assert.equal(formatGovernanceBadge({ governanceMode: 'SOD_DISABLED' }).tone, 'danger');
  assert.equal(formatGovernanceBadge({ governanceMode: 'SINGLE_OWNER' }).tone, 'warning');
  assert.equal(formatGovernanceBadge({ governanceMode: 'TWO_PARTY_FOUR_EYES' }).tone, 'success');
  assert.equal(formatGovernanceBadge({ governanceMode: 'DUAL_DUTY_MAKER_CHECKER' }).tone, 'success');
  assert.equal(formatGovernanceBadge({}).label, 'Recorded (Legacy)');

  assert.deepEqual(parseAuditDetails({ details_json: '{"isErpAdmin":true}' }), { isErpAdmin: true });
});

test('#1219: formatAuditTarget handles camelCase and snake_case targets with human-readable labels', () => {
  assert.equal(formatAuditTarget({ targetType: 'erp_settings', targetId: '1' }), 'Organisation Settings');
  assert.equal(formatAuditTarget({ targetType: 'user', targetId: '2' }), 'User Account (#2)');
  assert.equal(
    formatAuditTarget({ targetType: 'custom_role', targetId: '4' }, { name: 'Senior Bookkeeper' }),
    'Custom Role: Senior Bookkeeper (#4)',
  );
  assert.equal(
    formatAuditTarget({ target_type: 'account', target_id: '12' }, { code: '1010', name: 'Operating Bank' }),
    'Ledger Account: 1010 — Operating Bank (#12)',
  );
  assert.equal(formatAuditTarget({}), 'Not specified');
});
