import test from 'node:test';
import assert from 'node:assert/strict';
import {
  migrateLegacyBookProfile,
  evaluateWorkflowAccess,
} from '../../../src/models/shared/book-context-policy.js';

test('#60: Legacy PERSONAL and BUSINESS profiles migrate cleanly into separated bookContext and uiPreferences', () => {
  const personal = migrateLegacyBookProfile('PERSONAL');
  assert.equal(personal.bookContext.entityType, 'INDIVIDUAL_HOUSEHOLD');
  assert.equal(personal.bookContext.bookPurpose, 'HOUSEHOLD');
  assert.equal(personal.bookContext.taxRegistrations.gstRegistered, false);
  assert.equal(personal.uiPreferences.uiProfile, 'SIMPLIFIED_PERSONAL');
  assert.equal(personal.uiPreferences.showAccountingDetails, false);

  const biz = migrateLegacyBookProfile('BUSINESS');
  assert.equal(biz.bookContext.entityType, 'COMPANY_PTY_LTD');
  assert.equal(biz.bookContext.bookPurpose, 'BUSINESS_OPERATING');
  assert.equal(biz.bookContext.taxRegistrations.gstRegistered, true);
  assert.equal(biz.uiPreferences.uiProfile, 'FULL_ACCOUNTING');
});

test('#60: showAccountingDetails and uiProfile switching NEVER grant permissions or unlock unsupported entity workflows', () => {
  const { bookContext: household } = migrateLegacyBookProfile('PERSONAL');
  const { bookContext: business } = migrateLegacyBookProfile('BUSINESS');

  // 1. Enabling showAccountingDetails + FULL_ACCOUNTING on a household book must NOT unlock GST/BAS
  const basOnHousehold = evaluateWorkflowAccess({
    bookContext: household,
    actorPermissions: ['tax.manage', 'journal.create'],
    uiPreferences: { uiProfile: 'FULL_ACCOUNTING', showAccountingDetails: true },
    workflowKey: 'gst_bas_lodgement',
  });
  assert.equal(basOnHousehold.supportedForBook, false);
  assert.equal(basOnHousehold.allowed, false);
  assert.equal(basOnHousehold.reasonCode, 'UNSUPPORTED_FOR_BOOK_PURPOSE');

  // 2. Enabling showAccountingDetails on a business book must NOT grant control_account_override to a viewer/bookkeeper
  const overrideAsViewer = evaluateWorkflowAccess({
    bookContext: business,
    actorPermissions: ['ledger.view'],
    uiPreferences: { uiProfile: 'FULL_ACCOUNTING', showAccountingDetails: true },
    workflowKey: 'control_account_override',
  });
  assert.equal(overrideAsViewer.supportedForBook, true);
  assert.equal(overrideAsViewer.authorized, false);
  assert.equal(overrideAsViewer.allowed, false);
  assert.equal(overrideAsViewer.reasonCode, 'PERMISSION_DENIED');

  // 3. Switching a business user to SIMPLIFIED_PERSONAL UI profile does NOT revoke their backend API authorization
  const basInSimplifiedUi = evaluateWorkflowAccess({
    bookContext: business,
    actorPermissions: ['tax.manage'],
    uiPreferences: { uiProfile: 'SIMPLIFIED_PERSONAL', showAccountingDetails: false },
    workflowKey: 'gst_bas_lodgement',
  });
  assert.equal(basInSimplifiedUi.allowed, true);
  assert.equal(basInSimplifiedUi.presentation.terminology, 'plain_language');
  assert.equal(basInSimplifiedUi.presentation.showDebitsCredits, false);
});

test('#60: Unregistered business entity cannot run GST/BAS even with tax.manage permission', () => {
  const unregisteredBiz = {
    entityType: 'SOLE_TRADER',
    bookPurpose: 'BUSINESS_OPERATING',
    jurisdiction: 'AU',
    taxRegistrations: { gstRegistered: false, paygWithholdingRegistered: false, fbtRegistered: false },
    governanceMode: 'SINGLE_OWNER',
  };
  const res = evaluateWorkflowAccess({
    bookContext: unregisteredBiz,
    actorPermissions: ['tax.manage'],
    uiPreferences: { uiProfile: 'FULL_ACCOUNTING', showAccountingDetails: true },
    workflowKey: 'gst_bas_lodgement',
  });
  assert.equal(res.allowed, false);
  assert.equal(res.reasonCode, 'TAX_REGISTRATION_REQUIRED');
});
