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
import { utcNowIso } from '../../../packages/shared-runtime/index.js';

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

  function normalizeMerchant(raw) {
    return String(raw || '')
      .toUpperCase()
      .replace(/[^A-Z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 60);
  }

  /**
   * Ingest staged bank/card/POS transactions during DISCOVERY/CALIBRATING.
   * Automatically advances DISCOVERY -> CALIBRATING on first statement import.
   */
  function ingestStagingTransactions({ bookId, transactions = [] } = {}) {
    const session = getSession(bookId);
    if (!session) throw new CoreError(`Onboarding session not found for book "${bookId}".`, 404, 'ONBOARDING_NOT_FOUND');
    if (session.onboardingState === 'LIVE') {
      throw new CoreError('Cannot ingest onboarding staging transactions after LIVE cutover.', 409, 'ALREADY_LIVE');
    }
    const now = utcNowIso();
    const stmt = db.prepare(`
      INSERT INTO onboarding_staging_transactions (
        staging_tx_id, book_id, tx_date, merchant_raw, merchant_normalized,
        amount_cents, category, is_owner_drawing_suspect, owner_tag_status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const inserted = [];
    for (const tx of Array.isArray(transactions) ? transactions : []) {
      const id = `stg_${crypto.randomBytes(6).toString('hex')}`;
      const rawMerch = String(tx.merchant || tx.merchantRaw || tx.description || 'UNKNOWN').trim();
      const normMerch = normalizeMerchant(rawMerch);
      const isSuspect = tx.isOwnerDrawingSuspect ? 1 : 0;
      const tagStatus = tx.ownerTagStatus || 'NONE';
      stmt.run(
        id,
        String(bookId),
        String(tx.txDate || tx.date || now.slice(0, 10)).slice(0, 10),
        rawMerch,
        normMerch,
        Math.round(Number(tx.amountCents || 0)),
        tx.category ? String(tx.category) : null,
        isSuspect,
        tagStatus,
        now
      );
      inserted.push(id);
    }

    if (inserted.length > 0 && session.onboardingState === 'DISCOVERY') {
      db.prepare("UPDATE onboarding_sessions SET onboarding_state = 'CALIBRATING', updated_at = ? WHERE book_id = ?").run(
        now,
        String(bookId)
      );
    }

    return {
      ingestedCount: inserted.length,
      session: getSession(bookId),
      detectedPatterns: detectRecurringPatterns(bookId),
    };
  }

  function tagStagingTransaction({ bookId, stagingTxId, category = null, ownerTagStatus = null } = {}) {
    const row = db
      .prepare('SELECT staging_tx_id AS stagingTxId FROM onboarding_staging_transactions WHERE book_id = ? AND staging_tx_id = ?')
      .get(String(bookId), String(stagingTxId));
    if (!row) throw new CoreError(`Staging transaction "${stagingTxId}" not found.`, 404, 'STAGING_TX_NOT_FOUND');

    const cleanTag = ownerTagStatus ? String(ownerTagStatus).trim().toUpperCase() : null;
    if (cleanTag && !['NONE', 'BUSINESS', 'PERSONAL_DRAWING'].includes(cleanTag)) {
      throw new CoreError(`Invalid ownerTagStatus "${ownerTagStatus}".`, 400, 'INVALID_OWNER_TAG');
    }

    db.prepare(`
      UPDATE onboarding_staging_transactions
      SET category = COALESCE(?, category),
          owner_tag_status = COALESCE(?, owner_tag_status)
      WHERE book_id = ? AND staging_tx_id = ?
    `).run(category ? String(category) : null, cleanTag, String(bookId), String(stagingTxId));

    return db
      .prepare(`
        SELECT staging_tx_id AS stagingTxId, tx_date AS txDate, merchant_raw AS merchantRaw,
               merchant_normalized AS merchantNormalized, amount_cents AS amountCents,
               category, is_owner_drawing_suspect AS isOwnerDrawingSuspect,
               owner_tag_status AS ownerTagStatus
        FROM onboarding_staging_transactions
        WHERE book_id = ? AND staging_tx_id = ?
      `)
      .get(String(bookId), String(stagingTxId));
  }

  /**
   * Cluster repeated merchants by date interval and emit "Did We Catch This?" cards
   * for recurring outflows not yet linked to a discovery item.
   */
  function detectRecurringPatterns(bookId) {
    const rows = db
      .prepare(`
        SELECT staging_tx_id AS stagingTxId, tx_date AS txDate, merchant_normalized AS merchant,
               amount_cents AS amountCents, category, matched_item_id AS matchedItemId
        FROM onboarding_staging_transactions
        WHERE book_id = ?
        ORDER BY merchant_normalized ASC, tx_date ASC
      `)
      .all(String(bookId));

    const byMerchant = new Map();
    for (const r of rows) {
      if (!byMerchant.has(r.merchant)) byMerchant.set(r.merchant, []);
      byMerchant.get(r.merchant).push(r);
    }

    const items = listDiscoveryItems(bookId);
    const knownTitles = items.map((i) => normalizeMerchant(i.title));
    const cards = [];

    for (const [merchant, txs] of byMerchant.entries()) {
      if (txs.length < 2) continue;
      const dates = txs.map((t) => new Date(`${t.txDate}T00:00:00Z`).getTime()).sort((a, b) => a - b);
      let totalGapDays = 0;
      for (let i = 1; i < dates.length; i += 1) {
        totalGapDays += Math.round((dates[i] - dates[i - 1]) / 86400000);
      }
      const avgGapDays = Math.round(totalGapDays / (dates.length - 1));
      let inferredCadence = 'MONTHLY';
      if (avgGapDays <= 2) inferredCadence = 'DAILY';
      else if (avgGapDays <= 9) inferredCadence = 'WEEKLY';
      else if (avgGapDays <= 18) inferredCadence = 'FORTNIGHTLY';
      else if (avgGapDays <= 40) inferredCadence = 'MONTHLY';
      else if (avgGapDays <= 110) inferredCadence = 'QUARTERLY';
      else inferredCadence = 'ANNUAL';

      const avgAmountCents = Math.round(
        txs.reduce((s, t) => s + Math.abs(Number(t.amountCents || 0)), 0) / txs.length
      );
      const alreadyCaptured = knownTitles.some((kt) => kt.includes(merchant) || merchant.includes(kt));
      if (!alreadyCaptured) {
        cards.push({
          cardType: 'DID_WE_CATCH_THIS',
          merchant,
          occurrenceCount: txs.length,
          avgIntervalDays: avgGapDays,
          inferredCadence,
          avgAmountCents,
          normalized: normalizeFrequencyAndSinkingFund({
            amountCents: avgAmountCents,
            cadence: inferredCadence,
          }),
        });
      }
    }
    return cards;
  }

  /**
   * 4-Pillar Sufficiency & Readiness Gate ("Enough to Start").
   */
  function evaluateSufficiencyGate(bookId) {
    const session = getSession(bookId);
    if (!session) throw new CoreError(`Onboarding session not found for book "${bookId}".`, 404, 'ONBOARDING_NOT_FOUND');

    const items = listDiscoveryItems(bookId);
    const staging = db
      .prepare(`
        SELECT tx_date AS txDate, category, is_owner_drawing_suspect AS isOwnerDrawingSuspect,
               owner_tag_status AS ownerTagStatus
        FROM onboarding_staging_transactions
        WHERE book_id = ?
        ORDER BY tx_date ASC
      `)
      .all(String(bookId));

    // Pillar 1: 100% of BLOCKING_ANCHOR items verified or explicitly provisional/estimated
    const anchors = items.filter((i) => i.impactTier === 'BLOCKING_ANCHOR');
    const blockingResearchItems = anchors.filter((i) => i.confidenceStatus === 'NEEDS_RESEARCH');
    const pillar1Passed = anchors.length > 0 && blockingResearchItems.length === 0;

    // Pillar 2: >= 85% of MATERIAL_RECURRING items captured (VERIFIED or ESTIMATED)
    const material = items.filter((i) => i.impactTier === 'MATERIAL_RECURRING');
    const materialCaptured = material.filter((i) => i.confidenceStatus !== 'NEEDS_RESEARCH');
    const materialPct = material.length === 0 ? 100 : Math.round((materialCaptured.length / material.length) * 100);
    const pillar2Passed = materialPct >= 85;

    // Pillar 3: >= 1 full pay/billing cycle (>= 14 days span) observed AND uncategorized < 10%
    let observedDays = 0;
    if (staging.length >= 2) {
      const firstMs = new Date(`${staging[0].txDate}T00:00:00Z`).getTime();
      const lastMs = new Date(`${staging[staging.length - 1].txDate}T00:00:00Z`).getTime();
      observedDays = Math.max(0, Math.round((lastMs - firstMs) / 86400000));
    }
    const uncategorizedCount = staging.filter((s) => !s.category).length;
    const uncategorizedPct =
      staging.length === 0 ? 100 : Math.round((uncategorizedCount / staging.length) * 100);
    const pillar3Passed = staging.length > 0 && observedDays >= 14 && uncategorizedPct < 10;

    // Pillar 4 (BUSINESS only): 0 untagged owner-drawing suspects in staging
    const untaggedOwnerDrawings =
      session.bookProfile === 'BUSINESS'
        ? staging.filter((s) => Number(s.isOwnerDrawingSuspect) === 1 && s.ownerTagStatus === 'NONE').length
        : 0;
    const pillar4Passed = session.bookProfile !== 'BUSINESS' || untaggedOwnerDrawings === 0;

    let recommendation;
    if (!pillar1Passed) {
      recommendation = 'RESEARCH_REQUIRED';
    } else if (pillar1Passed && pillar2Passed && pillar3Passed && pillar4Passed) {
      recommendation = 'READY_FOR_CUTOVER';
    } else if (!pillar3Passed || !pillar2Passed) {
      recommendation = 'KEEP_OBSERVING';
    } else {
      recommendation = 'RESEARCH_REQUIRED';
    }

    return {
      bookId: session.bookId,
      bookProfile: session.bookProfile,
      onboardingState: session.onboardingState,
      recommendation,
      canUseKnownGapsOverride: pillar1Passed && pillar4Passed,
      pillars: {
        coreAnchors: {
          passed: pillar1Passed,
          total: anchors.length,
          blockingResearchCount: blockingResearchItems.length,
          blockingItems: blockingResearchItems.map((b) => ({
            promptKey: b.promptKey,
            title: b.title,
            whereToLookHint: b.whereToLookHint,
          })),
        },
        recurringObligations: {
          passed: pillar2Passed,
          captured: materialCaptured.length,
          total: material.length,
          coveragePct: materialPct,
        },
        observationCoverage: {
          passed: pillar3Passed,
          transactionCount: staging.length,
          observedDays,
          uncategorizedPct,
        },
        businessCatchUp: {
          applicable: session.bookProfile === 'BUSINESS',
          passed: pillar4Passed,
          untaggedOwnerDrawings,
        },
      },
    };
  }

  /**
   * Atomic Starter Cutover Commit (READY_FOR_CUTOVER -> LIVE).
   * Posts balanced opening balances via `postOpeningJournal` callback (Entry.Books),
   * transitions session to LIVE, seeds Post-Cutover Refinement Queue (`baseline_items`),
   * and appends a hash-chained audit record.
   */
  function commitStarterCutover({
    bookId,
    cutoverDate = utcNowIso().slice(0, 10),
    allowKnownGapsOverride = false,
    actorId = 'system',
    requestId = '',
    postOpeningJournal = null,
  } = {}) {
    const session = getSession(bookId);
    if (!session) throw new CoreError(`Onboarding session not found for book "${bookId}".`, 404, 'ONBOARDING_NOT_FOUND');
    if (session.onboardingState === 'LIVE') {
      throw new CoreError('Book has already completed LIVE starter cutover.', 409, 'ALREADY_LIVE');
    }

    const scorecard = evaluateSufficiencyGate(bookId);
    const isReady = scorecard.recommendation === 'READY_FOR_CUTOVER';
    if (!isReady) {
      if (!allowKnownGapsOverride || !scorecard.canUseKnownGapsOverride) {
        throw new CoreError(
          `Sufficiency gate not met (${scorecard.recommendation}). Resolve blocking anchors or satisfy readiness pillars before cutover.`,
          422,
          'SUFFICIENCY_GATE_NOT_MET',
          { scorecard }
        );
      }
    }

    const cleanCutoverDate = String(cutoverDate || utcNowIso().slice(0, 10)).slice(0, 10);
    const items = listDiscoveryItems(bookId);
    const balanceSheetItems = items.filter((i) => i.accountClass === 'asset' || i.accountClass === 'liability');

    let totalOpeningAssetsCents = 0;
    let totalOpeningLiabilitiesCents = 0;
    for (const item of balanceSheetItems) {
      if (item.confidenceStatus === 'NEEDS_RESEARCH') continue;
      if (item.accountClass === 'asset') totalOpeningAssetsCents += Math.abs(item.amountCents);
      if (item.accountClass === 'liability') totalOpeningLiabilitiesCents += Math.abs(item.amountCents);
    }
    const openingEquityNetWorthCents = totalOpeningAssetsCents - totalOpeningLiabilitiesCents;
    const unresolvedItems = items.filter((i) => i.confidenceStatus !== 'VERIFIED');
    const hasProvisionalItems = unresolvedItems.length > 0;

    let openingJournalId = null;
    if (typeof postOpeningJournal === 'function' && (totalOpeningAssetsCents > 0 || totalOpeningLiabilitiesCents > 0)) {
      const posted = postOpeningJournal({
        bookId: session.bookId,
        bookProfile: session.bookProfile,
        cutoverDate: cleanCutoverDate,
        totalOpeningAssetsCents,
        totalOpeningLiabilitiesCents,
        openingEquityNetWorthCents,
        hasProvisionalItems,
        provisionalTag: hasProvisionalItems ? 'PROVISIONAL_BASELINE' : null,
        items: balanceSheetItems,
      });
      openingJournalId = posted?.journalEntryId ?? posted?.id ?? null;
    }

    const now = utcNowIso();
    db.prepare(`
      UPDATE onboarding_sessions
      SET onboarding_state = 'LIVE',
          cutover_date = ?,
          known_gaps_override = ?,
          opening_journal_id = ?,
          cutover_committed_at = ?,
          updated_at = ?
      WHERE book_id = ?
    `).run(
      cleanCutoverDate,
      allowKnownGapsOverride && !isReady ? 1 : 0,
      openingJournalId,
      now,
      now,
      String(bookId)
    );

    // Seed Post-Cutover Refinement Queue in `baseline_items` for all remaining ESTIMATED / NEEDS_RESEARCH items
    const seededRefinements = [];
    if (referenceData && typeof referenceData.createBaselineItem === 'function') {
      for (const u of unresolvedItems) {
        const bItem = referenceData.createBaselineItem({
          bookId: session.bookId,
          targetModule: u.targetModule || 'entry.books',
          targetEntityType: u.accountClass,
          targetEntityRef: u.promptKey,
          baselineDate: cleanCutoverDate,
          amountCents: u.amountCents,
          confidenceStatus: u.confidenceStatus,
          researchNotes: u.notes || u.whereToLookHint || null,
        });
        seededRefinements.push(bItem);
      }
    }

    if (audit && typeof audit.appendAuditEntry === 'function') {
      audit.appendAuditEntry({
        bookId: session.bookId,
        actorId: String(actorId || 'system'),
        profileMode: session.bookProfile === 'PERSONAL' ? 'PERSONAL_BOOK' : 'MULTI_USER_SOD',
        moduleKey: 'entry.core',
        actionType: 'ONBOARDING_CUTOVER_COMMITTED',
        entityType: 'onboarding_session',
        entityId: session.bookId,
        requestId: String(requestId || ''),
        afterSnapshot: {
          cutoverDate: cleanCutoverDate,
          knownGapsOverride: Boolean(allowKnownGapsOverride && !isReady),
          openingJournalId,
          totalOpeningAssetsCents,
          totalOpeningLiabilitiesCents,
          openingEquityNetWorthCents,
          refinementQueueCount: seededRefinements.length,
        },
      });
    }

    return {
      session: getSession(bookId),
      openingBaseline: {
        cutoverDate: cleanCutoverDate,
        openingJournalId,
        totalOpeningAssetsCents,
        totalOpeningLiabilitiesCents,
        openingEquityNetWorthCents,
        hasProvisionalItems,
      },
      refinementQueue: seededRefinements,
      scorecard,
    };
  }

  function listRefinementQueue(bookId) {
    if (!referenceData || typeof referenceData.listOpenBaselineItems !== 'function') return [];
    return referenceData.listOpenBaselineItems(String(bookId));
  }

  /**
   * Resolve a Post-Cutover Refinement Queue item by posting a linked, dated
   * Opening Balance Adjustment journal (never mutating historical posted entries)
   * and marking the baseline item VERIFIED.
   */
  function resolveRefinementItem({
    bookId,
    baselineItemId,
    confirmedAmountCents,
    effectiveDate = utcNowIso().slice(0, 10),
    actorId = 'system',
    requestId = '',
    notes = null,
    postTrueUpJournal = null,
  } = {}) {
    if (!referenceData) {
      throw new CoreError('Reference data service is required for refinement resolution.', 500, 'CORE_DEPENDENCY_MISSING');
    }
    const existing = referenceData.getBaselineItem(String(bookId), String(baselineItemId));
    if (!existing) {
      throw new CoreError(`Refinement item "${baselineItemId}" not found.`, 404, 'BASELINE_ITEM_NOT_FOUND');
    }
    const previousAmountCents = Number(existing.amountCents || 0);
    const nextAmountCents = Math.round(Number(confirmedAmountCents || 0));
    const deltaCents = nextAmountCents - previousAmountCents;
    const cleanDate = String(effectiveDate || utcNowIso().slice(0, 10)).slice(0, 10);

    let trueUpJournalId = null;
    if (deltaCents !== 0 && typeof postTrueUpJournal === 'function') {
      const posted = postTrueUpJournal({
        bookId: String(bookId),
        baselineItemId: existing.baselineItemId,
        targetModule: existing.targetModule,
        accountClass: existing.targetEntityType,
        promptKey: existing.targetEntityRef,
        effectiveDate: cleanDate,
        previousAmountCents,
        confirmedAmountCents: nextAmountCents,
        deltaCents,
      });
      trueUpJournalId = posted?.journalEntryId ?? posted?.id ?? null;
    }

    const now = utcNowIso();
    db.prepare(`
      UPDATE baseline_items
      SET amount_cents = ?,
          confidence_status = 'VERIFIED',
          research_notes = COALESCE(?, research_notes),
          resolved_at = ?,
          updated_at = ?
      WHERE book_id = ? AND baseline_item_id = ?
    `).run(nextAmountCents, notes, now, now, String(bookId), String(baselineItemId));

    const updated = referenceData.getBaselineItem(String(bookId), String(baselineItemId));

    if (audit && typeof audit.appendAuditEntry === 'function') {
      audit.appendAuditEntry({
        bookId: String(bookId),
        actorId: String(actorId || 'system'),
        profileMode: getSession(bookId)?.bookProfile === 'PERSONAL' ? 'PERSONAL_BOOK' : 'MULTI_USER_SOD',
        moduleKey: 'entry.core',
        actionType: 'BASELINE_REFINEMENT_RESOLVED',
        entityType: 'baseline_item',
        entityId: existing.baselineItemId,
        requestId: String(requestId || ''),
        beforeSnapshot: { amountCents: previousAmountCents, confidenceStatus: existing.confidenceStatus },
        afterSnapshot: { amountCents: nextAmountCents, deltaCents, confidenceStatus: 'VERIFIED', trueUpJournalId },
      });
    }

    return {
      item: updated,
      previousAmountCents,
      confirmedAmountCents: nextAmountCents,
      deltaCents,
      trueUpJournalId,
    };
  }

  return {
    getSession,
    listDiscoveryItems,
    startOrResumeOnboarding,
    transitionOnboardingState,
    upsertDiscoveryItem,
    ingestStagingTransactions,
    tagStagingTransaction,
    detectRecurringPatterns,
    evaluateSufficiencyGate,
    commitStarterCutover,
    listRefinementQueue,
    resolveRefinementItem,
  };
}
