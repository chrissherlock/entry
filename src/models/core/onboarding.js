/**
 * Discovery & Baseline Calibration Wizard Service (`src/models/core/onboarding.js`).
 *
 * Implements Layer 1 of the Entry.ERP Unified Roadmap
 * (`devdocs/plans/2026-12-10-entry_erp_discovery_baseline_calibration_wizard_plan_v2.md`):
 *   - Lifecycle State Machine: DISCOVERY -> CALIBRATING -> READY_FOR_CUTOVER -> LIVE
 *   - Dual-Profile Question Packs (`personal_au_household_v1`, `business_au_small_enterprise_v1`)
 *   - Exact Integer-Cent Frequency Normalization & Sinking-Fund Reserve Engine
 */

import crypto from 'node:crypto';
import { CoreError } from './db.js';
import { utcNowIso } from '../ledger/db.js';

export const ONBOARDING_STATES = Object.freeze([
  'DISCOVERY',
  'CALIBRATING',
  'READY_FOR_CUTOVER',
  'LIVE',
]);

export const IMPACT_TIERS = Object.freeze([
  'BLOCKING_ANCHOR',
  'MATERIAL_RECURRING',
  'MINOR_OPTIONAL',
]);

export const CONFIDENCE_STATES = Object.freeze([
  'VERIFIED',
  'ESTIMATED',
  'NEEDS_RESEARCH',
]);

export const CADENCES = Object.freeze([
  'DAILY',
  'WEEKLY',
  'FORTNIGHTLY',
  'MONTHLY',
  'QUARTERLY',
  'ANNUAL',
  'ONE_OFF',
]);

const ALLOWED_TRANSITIONS = Object.freeze({
  DISCOVERY: Object.freeze(['CALIBRATING', 'LIVE']),
  CALIBRATING: Object.freeze(['READY_FOR_CUTOVER', 'DISCOVERY']),
  READY_FOR_CUTOVER: Object.freeze(['CALIBRATING', 'LIVE']),
  LIVE: Object.freeze([]),
});

export const QUESTION_PACKS = Object.freeze({
  personal_au_household_v1: Object.freeze({
    packId: 'personal_au_household_v1',
    bookProfile: 'PERSONAL',
    title: 'Life & Household Mapper (AU)',
    items: Object.freeze([
      {
        promptKey: 'primary_bank_balance',
        title: 'Primary Transaction & Offset Bank Balance',
        category: 'cash_anchors',
        accountClass: 'asset',
        impactTier: 'BLOCKING_ANCHOR',
        cadence: 'ONE_OFF',
        targetModule: 'entry.treasury',
        whereToLookHint: 'Export last 60 days CSV or check closing balance in your banking app.',
      },
      {
        promptKey: 'home_loan_mortgage',
        title: 'Home Loan / Mortgage Principal & Repayment',
        category: 'debt_anchors',
        accountClass: 'liability',
        impactTier: 'BLOCKING_ANCHOR',
        cadence: 'FORTNIGHTLY',
        targetModule: 'entry.loan',
        whereToLookHint: 'Check your latest lender statement for principal balance, interest rate, and offset link.',
      },
      {
        promptKey: 'primary_net_income',
        title: 'Primary Household Net Paycheck',
        category: 'income',
        accountClass: 'income',
        impactTier: 'MATERIAL_RECURRING',
        cadence: 'FORTNIGHTLY',
        targetModule: 'entry.pay',
        whereToLookHint: 'Check your latest payslip for net deposit, PAYG, super, and novated deductions.',
      },
      {
        promptKey: 'council_rates_and_utilities',
        title: 'Council Rates, Electricity, Gas & Water',
        category: 'utilities',
        accountClass: 'expense',
        impactTier: 'MATERIAL_RECURRING',
        cadence: 'QUARTERLY',
        targetModule: 'entry.books',
        whereToLookHint: 'Search email for "Rate Notice", "Electricity Bill", or "Water Notice".',
      },
      {
        promptKey: 'novated_car_lease',
        title: 'Novated Car Lease & Vehicle Renewals (Rego/CTP/Insurance)',
        category: 'vehicles',
        accountClass: 'liability',
        impactTier: 'MINOR_OPTIONAL',
        cadence: 'ANNUAL',
        targetModule: 'entry.lease',
        whereToLookHint: 'Check your salary packaging statement and vehicle insurance renewal email.',
      },
    ]),
  }),
  business_au_small_enterprise_v1: Object.freeze({
    packId: 'business_au_small_enterprise_v1',
    bookProfile: 'BUSINESS',
    title: 'Business Readiness & Financial Discovery (AU)',
    items: Object.freeze([
      {
        promptKey: 'business_operating_bank',
        title: 'Business Operating & Merchant Bank Account',
        category: 'cash_anchors',
        accountClass: 'asset',
        impactTier: 'BLOCKING_ANCHOR',
        cadence: 'ONE_OFF',
        targetModule: 'entry.treasury',
        whereToLookHint: 'Download closing bank statement as of your intended cutover date.',
      },
      {
        promptKey: 'open_ap_ar_balances',
        title: 'Open Supplier Bills (AP) & Customer Invoices (AR)',
        category: 'working_capital',
        accountClass: 'liability',
        impactTier: 'BLOCKING_ANCHOR',
        cadence: 'ONE_OFF',
        targetModule: 'entry.books',
        whereToLookHint: 'List unpaid supplier bills and unpaid customer invoices (or confirm $0).',
      },
      {
        promptKey: 'premises_and_overheads',
        title: 'Premises Rent, Utilities & Business Insurance',
        category: 'overheads',
        accountClass: 'expense',
        impactTier: 'MATERIAL_RECURRING',
        cadence: 'MONTHLY',
        targetModule: 'entry.books',
        whereToLookHint: 'Check commercial lease schedule, power/internet bills, and public liability policy.',
      },
      {
        promptKey: 'bas_payg_super_obligations',
        title: 'BAS / GST, PAYG Withholding & Superannuation Clearing',
        category: 'tax_compliance',
        accountClass: 'liability',
        impactTier: 'MATERIAL_RECURRING',
        cadence: 'QUARTERLY',
        targetModule: 'entry.tax',
        whereToLookHint: 'Review your last 4 ATO BAS lodgements and super clearing house statements.',
      },
      {
        promptKey: 'equipment_leases_and_fleet',
        title: 'Commercial Equipment Leases & Fleet Register',
        category: 'leases_assets',
        accountClass: 'liability',
        impactTier: 'MINOR_OPTIONAL',
        cadence: 'MONTHLY',
        targetModule: 'entry.lease',
        whereToLookHint: 'Gather equipment finance schedules, serial numbers, and insurance certificates.',
      },
    ]),
  }),
});

function roundHalfAwayBigInt(num, den) {
  const neg = num < 0n;
  const abs = neg ? -num : num;
  const q = abs / den;
  const r = abs % den;
  const out = r * 2n >= den ? q + 1n : q;
  return neg ? -out : out;
}

/**
 * Exact integer-cent Frequency Normalizer & Sinking-Fund Reserve Calculator.
 * Uses 365-day year, 52 weeks/year, 26 fortnights/year, 12 months/year, 4 quarters/year.
 */
export function normalizeFrequencyAndSinkingFund({ amountCents = 0, cadence = 'MONTHLY' } = {}) {
  const cleanCadence = String(cadence || 'MONTHLY').trim().toUpperCase();
  if (!CADENCES.includes(cleanCadence)) {
    throw new CoreError(`Unsupported cadence "${cadence}".`, 400, 'INVALID_CADENCE');
  }
  const amt = BigInt(Math.round(Number(amountCents || 0)));
  if (cleanCadence === 'ONE_OFF') {
    return {
      cadence: 'ONE_OFF',
      amountCents: Number(amt),
      dailyCents: 0,
      weeklyCents: 0,
      fortnightlyCents: 0,
      monthlyCents: 0,
      annualCents: 0,
      requiresSinkingFund: false,
      sinkingFundMonthlyCents: 0,
      sinkingFundFortnightlyCents: 0,
    };
  }

  let annualBig;
  switch (cleanCadence) {
    case 'DAILY':
      annualBig = amt * 365n;
      break;
    case 'WEEKLY':
      annualBig = amt * 52n;
      break;
    case 'FORTNIGHTLY':
      annualBig = amt * 26n;
      break;
    case 'MONTHLY':
      annualBig = amt * 12n;
      break;
    case 'QUARTERLY':
      annualBig = amt * 4n;
      break;
    case 'ANNUAL':
      annualBig = amt;
      break;
    default:
      annualBig = 0n;
  }

  const dailyCents = Number(roundHalfAwayBigInt(annualBig, 365n));
  const weeklyCents = Number(roundHalfAwayBigInt(annualBig, 52n));
  const fortnightlyCents = Number(roundHalfAwayBigInt(annualBig, 26n));
  const monthlyCents = Number(roundHalfAwayBigInt(annualBig, 12n));
  const annualCents = Number(annualBig);
  const requiresSinkingFund = cleanCadence === 'QUARTERLY' || cleanCadence === 'ANNUAL';

  return {
    cadence: cleanCadence,
    amountCents: Number(amt),
    dailyCents,
    weeklyCents,
    fortnightlyCents,
    monthlyCents,
    annualCents,
    requiresSinkingFund,
    sinkingFundMonthlyCents: requiresSinkingFund ? monthlyCents : 0,
    sinkingFundFortnightlyCents: requiresSinkingFund ? fortnightlyCents : 0,
  };
}

export function createOnboardingService(db, { referenceData = null, audit = null } = {}) {
  function getSession(bookId) {
    const row = db
      .prepare(`
        SELECT book_id AS bookId, book_profile AS bookProfile, question_pack_id AS questionPackId,
               onboarding_state AS onboardingState, observation_window_days AS observationWindowDays,
               cutover_date AS cutoverDate, known_gaps_override AS knownGapsOverride,
               opening_journal_id AS openingJournalId, cutover_committed_at AS cutoverCommittedAt,
               created_at AS createdAt, updated_at AS updatedAt
        FROM onboarding_sessions
        WHERE book_id = ?
      `)
      .get(String(bookId));
    if (!row) return null;
    return {
      ...row,
      knownGapsOverride: Boolean(row.knownGapsOverride),
    };
  }

  function listDiscoveryItems(bookId) {
    return db
      .prepare(`
        SELECT item_id AS itemId, book_id AS bookId, prompt_key AS promptKey, title, category,
               account_class AS accountClass, impact_tier AS impactTier,
               confidence_status AS confidenceStatus, amount_cents AS amountCents, cadence,
               next_due_date AS nextDueDate, funding_account_ref AS fundingAccountRef,
               target_module AS targetModule, where_to_look_hint AS whereToLookHint,
               notes, is_provisional AS isProvisional, created_at AS createdAt, updated_at AS updatedAt
        FROM onboarding_discovery_items
        WHERE book_id = ?
        ORDER BY CASE impact_tier WHEN 'BLOCKING_ANCHOR' THEN 1 WHEN 'MATERIAL_RECURRING' THEN 2 ELSE 3 END, created_at ASC
      `)
      .all(String(bookId))
      .map((item) => ({
        ...item,
        isProvisional: Boolean(item.isProvisional),
        normalized: normalizeFrequencyAndSinkingFund({
          amountCents: item.amountCents,
          cadence: item.cadence,
        }),
      }));
  }

  function startOrResumeOnboarding({ bookId, bookProfile = 'PERSONAL', observationWindowDays = 60 } = {}) {
    const cleanBookId = String(bookId || '').trim();
    if (!cleanBookId) throw new CoreError('bookId is required.', 400, 'BOOK_ID_REQUIRED');

    const existing = getSession(cleanBookId);
    if (existing) {
      return { session: existing, items: listDiscoveryItems(cleanBookId) };
    }

    const cleanProfile = String(bookProfile || 'PERSONAL').trim().toUpperCase();
    if (cleanProfile !== 'PERSONAL' && cleanProfile !== 'BUSINESS') {
      throw new CoreError(`Invalid bookProfile "${bookProfile}". Expected PERSONAL or BUSINESS.`, 400, 'INVALID_BOOK_PROFILE');
    }
    const packId =
      cleanProfile === 'PERSONAL' ? 'personal_au_household_v1' : 'business_au_small_enterprise_v1';
    const pack = QUESTION_PACKS[packId];
    const now = utcNowIso();

    db.prepare(`
      INSERT INTO onboarding_sessions (
        book_id, book_profile, question_pack_id, onboarding_state, observation_window_days,
        created_at, updated_at
      ) VALUES (?, ?, ?, 'DISCOVERY', ?, ?, ?)
    `).run(cleanBookId, cleanProfile, packId, Math.max(14, Number(observationWindowDays || 60)), now, now);

    const insertItem = db.prepare(`
      INSERT INTO onboarding_discovery_items (
        item_id, book_id, prompt_key, title, category, account_class, impact_tier,
        confidence_status, amount_cents, cadence, target_module, where_to_look_hint,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'NEEDS_RESEARCH', 0, ?, ?, ?, ?, ?)
    `);

    for (const prompt of pack.items) {
      insertItem.run(
        `dsc_${crypto.randomBytes(6).toString('hex')}`,
        cleanBookId,
        prompt.promptKey,
        prompt.title,
        prompt.category,
        prompt.accountClass,
        prompt.impactTier,
        prompt.cadence,
        prompt.targetModule,
        prompt.whereToLookHint,
        now,
        now
      );
    }

    return {
      session: getSession(cleanBookId),
      items: listDiscoveryItems(cleanBookId),
    };
  }

  function transitionOnboardingState({ bookId, targetState } = {}) {
    const session = getSession(bookId);
    if (!session) throw new CoreError(`Onboarding session not found for book "${bookId}".`, 404, 'ONBOARDING_NOT_FOUND');
    const cleanTarget = String(targetState || '').trim().toUpperCase();
    if (!ONBOARDING_STATES.includes(cleanTarget)) {
      throw new CoreError(`Invalid onboarding state "${targetState}".`, 400, 'INVALID_ONBOARDING_STATE');
    }
    if (session.onboardingState === cleanTarget) return session;
    const allowed = ALLOWED_TRANSITIONS[session.onboardingState] || [];
    if (!allowed.includes(cleanTarget)) {
      throw new CoreError(
        `Invalid onboarding transition ${session.onboardingState} -> ${cleanTarget}.`,
        409,
        'INVALID_ONBOARDING_TRANSITION'
      );
    }
    db.prepare('UPDATE onboarding_sessions SET onboarding_state = ?, updated_at = ? WHERE book_id = ?').run(
      cleanTarget,
      utcNowIso(),
      String(bookId)
    );
    return getSession(bookId);
  }

  function upsertDiscoveryItem({
    bookId,
    promptKey,
    title,
    category = 'general',
    accountClass = 'expense',
    impactTier = 'MATERIAL_RECURRING',
    confidenceStatus = 'VERIFIED',
    amountCents = 0,
    cadence = 'MONTHLY',
    nextDueDate = null,
    fundingAccountRef = null,
    targetModule = 'entry.books',
    whereToLookHint = '',
    notes = null,
    isProvisional = false,
  } = {}) {
    const session = getSession(bookId);
    if (!session) throw new CoreError(`Onboarding session not found for book "${bookId}".`, 404, 'ONBOARDING_NOT_FOUND');
    const cleanStatus = String(confidenceStatus || 'NEEDS_RESEARCH').trim().toUpperCase();
    if (!CONFIDENCE_STATES.includes(cleanStatus)) {
      throw new CoreError(`Invalid confidenceStatus "${confidenceStatus}".`, 400, 'INVALID_CONFIDENCE_STATUS');
    }
    const cleanTier = String(impactTier || 'MATERIAL_RECURRING').trim().toUpperCase();
    if (!IMPACT_TIERS.includes(cleanTier)) {
      throw new CoreError(`Invalid impactTier "${impactTier}".`, 400, 'INVALID_IMPACT_TIER');
    }
    const cleanCadence = String(cadence || 'MONTHLY').trim().toUpperCase();
    if (!CADENCES.includes(cleanCadence)) {
      throw new CoreError(`Invalid cadence "${cadence}".`, 400, 'INVALID_CADENCE');
    }

    const now = utcNowIso();
    const existing = db
      .prepare('SELECT item_id AS itemId FROM onboarding_discovery_items WHERE book_id = ? AND prompt_key = ?')
      .get(String(bookId), String(promptKey));

    if (existing) {
      db.prepare(`
        UPDATE onboarding_discovery_items
        SET title = COALESCE(?, title),
            confidence_status = ?,
            amount_cents = ?,
            cadence = ?,
            next_due_date = COALESCE(?, next_due_date),
            funding_account_ref = COALESCE(?, funding_account_ref),
            notes = COALESCE(?, notes),
            is_provisional = ?,
            updated_at = ?
        WHERE item_id = ?
      `).run(
        title || null,
        cleanStatus,
        Math.round(Number(amountCents || 0)),
        cleanCadence,
        nextDueDate ? String(nextDueDate).slice(0, 10) : null,
        fundingAccountRef ? String(fundingAccountRef) : null,
        notes !== undefined ? notes : null,
        isProvisional || cleanStatus === 'ESTIMATED' ? 1 : 0,
        now,
        existing.itemId
      );
    } else {
      db.prepare(`
        INSERT INTO onboarding_discovery_items (
          item_id, book_id, prompt_key, title, category, account_class, impact_tier,
          confidence_status, amount_cents, cadence, next_due_date, funding_account_ref,
          target_module, where_to_look_hint, notes, is_provisional, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        `dsc_${crypto.randomBytes(6).toString('hex')}`,
        String(bookId),
        String(promptKey),
        String(title || promptKey),
        String(category),
        String(accountClass),
        cleanTier,
        cleanStatus,
        Math.round(Number(amountCents || 0)),
        cleanCadence,
        nextDueDate ? String(nextDueDate).slice(0, 10) : null,
        fundingAccountRef ? String(fundingAccountRef) : null,
        String(targetModule),
        String(whereToLookHint || ''),
        notes ?? null,
        isProvisional || cleanStatus === 'ESTIMATED' ? 1 : 0,
        now,
        now
      );
    }

    return listDiscoveryItems(bookId).find((i) => i.promptKey === String(promptKey));
  }

  return {
    getSession,
    listDiscoveryItems,
    startOrResumeOnboarding,
    transitionOnboardingState,
    upsertDiscoveryItem,
    // Placeholders for Slices 3 & 4 wired on the same service
    _deps: { referenceData, audit },
  };
}
