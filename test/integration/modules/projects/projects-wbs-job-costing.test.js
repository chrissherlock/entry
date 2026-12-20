import test from 'node:test';
import assert from 'node:assert/strict';
import { openProjectsDatabase } from '../../../../apps/projects/db.js';
import { createProjectsService, ProjectsError } from '../../../../apps/projects/service.js';

test('Layer 4 Slice 1: Hybrid CapEx/OpEx project enforces AASB 138 capitalization gate and auto-expenses abnormal rework', () => {
  const db = openProjectsDatabase(':memory:');
  const svc = createProjectsService(db);
  try {
    const prj = svc.createProject({
      bookId: 'b1',
      projectCode: '26-001',
      name: 'Internal ERP Software Build',
      accountingTrack: 'INTERNAL_CAPEX',
      budgetTotalCents: 10000000,
    });

    // Cannot create CAPITALIZE_TO_CIP while in RESEARCH_EXPENSE phase
    assert.throws(
      () =>
        svc.createWbsElement({
          projectId: prj.id,
          wbsCode: '1.1',
          name: 'Feasibility Research',
          costTreatment: 'CAPITALIZE_TO_CIP',
          capitalizationGateStatus: 'RESEARCH_EXPENSE',
        }),
      (err) => err instanceof ProjectsError && err.code === 'CAPITALIZATION_GATE_REQUIRED'
    );

    const devWbs = svc.createWbsElement({
      projectId: prj.id,
      wbsCode: '1.2',
      name: 'Core Platform Development',
      costTreatment: 'EXPENSE_IMMEDIATE',
      capitalizationGateStatus: 'RESEARCH_EXPENSE',
      baselineBudgetCents: 6000000,
    });

    // Approve AASB 138 capitalization gate -> transitions to CAPITALIZE_TO_CIP
    const approvedWbs = svc.approveCapitalizationGate({
      wbsElementId: devWbs.id,
      attestedBy: 'cfo.sarah',
      notes: 'Technical feasibility & commercial viability confirmed',
    });
    assert.equal(approvedWbs.costTreatment, 'CAPITALIZE_TO_CIP');
    assert.equal(approvedWbs.capitalizationGateStatus, 'GATE_APPROVED_CAPEX');

    // Normal development cost capitalizes to CIP
    const capCost = svc.recordCostEntry({
      projectId: prj.id,
      wbsElementId: devWbs.id,
      costType: 'L',
      amountCents: 2000000,
      description: 'Sprint 1 engineering',
    });
    assert.equal(capCost.effectiveTreatment, 'CAPITALIZE_TO_CIP');

    // Abnormal rework on the SAME CapEx WBS automatically overrides to EXPENSE_IMMEDIATE!
    const rework = svc.recordCostEntry({
      projectId: prj.id,
      wbsElementId: devWbs.id,
      costType: 'L',
      amountCents: 300000,
      isAbnormalRework: true,
      description: 'Scrapped duplicate prototype',
    });
    assert.equal(rework.effectiveTreatment, 'EXPENSE_IMMEDIATE');
  } finally {
    db.close();
  }
});

test('Layer 4 Slice 1: PoC WIP computes underbillings, overbillings, EVM CPI/SPI, and immediate onerous contract loss', () => {
  const db = openProjectsDatabase(':memory:');
  const svc = createProjectsService(db);
  try {
    const prj = svc.createProject({
      bookId: 'b1',
      projectCode: '26-002',
      name: 'Client Warehouse Fit-Out',
      accountingTrack: 'CLIENT_BILLABLE_WIP',
      revenueMethod: 'PERCENTAGE_OF_COMPLETION',
      contractValueCents: 10000000, // $100k contract
      budgetTotalCents: 8000000, // $80k budget
    });
    const wbs = svc.createWbsElement({
      projectId: prj.id,
      wbsCode: '1.1',
      name: 'Build Works',
      costTreatment: 'ACCUMULATE_CLIENT_WIP',
      baselineBudgetCents: 8000000,
      percentCompleteBps: 5000, // 50% EV = $40k
    });

    // Actual cost $40k, billed only $35k -> Earned Revenue $50k (50% of $100k) -> $15k Underbilling Contract Asset
    svc.recordCostEntry({ projectId: prj.id, wbsElementId: wbs.id, costType: 'S', amountCents: 4000000 });
    const poc = svc.computeProjectEvmAndPoc({
      projectId: prj.id,
      plannedValueCents: 4000000,
      billedToDateCents: 3500000,
      estimatedRemainingCostCents: 4000000,
    });
    assert.equal(poc.cpiBps, 10000);
    assert.equal(poc.spiBps, 10000);
    assert.equal(poc.percentCompleteBps, 5000);
    assert.equal(poc.earnedRevenueCents, 5000000);
    assert.equal(poc.underbillingAssetCents, 1500000);
    assert.equal(poc.overbillingLiabilityCents, 0);
    assert.equal(poc.expectedContractLossCents, 0);

    // Onerous contract: remaining cost jumps to $70k -> EAC = $110k > $100k contract -> $10k immediate loss!
    const lossPoc = svc.computeProjectEvmAndPoc({
      projectId: prj.id,
      billedToDateCents: 6000000,
      estimatedRemainingCostCents: 7000000,
    });
    assert.equal(lossPoc.expectedContractLossCents, 1000000);
    assert.ok(lossPoc.overbillingLiabilityCents > 0);
  } finally {
    db.close();
  }
});


test('Wave 0.5 projects: independent WBS earned-value, CPI/SPI, EAC and PoC billing vectors', () => {
  const db = openProjectsDatabase(':memory:');
  const svc = createProjectsService(db);
  try {
    const project = svc.createProject({
      projectCode: 'W05-EVM',
      name: 'Independent EVM calculation',
      contractValueCents: 15001,
      budgetTotalCents: 10001,
      accountingTrack: 'CLIENT_BILLABLE_WIP',
      revenueMethod: 'PERCENTAGE_OF_COMPLETION',
    });
    const first = svc.createWbsElement({
      projectId: project.id,
      wbsCode: '1.1',
      name: 'Design',
      baselineBudgetCents: 3333,
      percentCompleteBps: 3333,
    });
    const second = svc.createWbsElement({
      projectId: project.id,
      wbsCode: '1.2',
      name: 'Delivery',
      baselineBudgetCents: 6668,
      percentCompleteBps: 7500,
    });
    svc.recordCostEntry({ projectId: project.id, wbsElementId: first.id, amountCents: 3000 });
    svc.recordCostEntry({ projectId: project.id, wbsElementId: second.id, amountCents: 4000 });

    // Independent WBS EV: round(3333 × 3333 / 10000) + round(6668 × 7500 / 10000)
    // = 1111 + 5001 = 6112 cents. Actual cost = 7000 cents.
    // CPI = round(6112 × 10000 / 7000) = 8731 bps; SPI against $80.00 PV = 7640 bps.
    // EAC = round(10001 × 10000 / 8731) = 11455 cents.
    const underbilled = svc.computeProjectEvmAndPoc({
      projectId: project.id,
      plannedValueCents: 8000,
      billedToDateCents: 9000,
    });
    assert.equal(underbilled.bacCents, 10001);
    assert.equal(underbilled.pvCents, 8000);
    assert.equal(underbilled.evCents, 6112);
    assert.equal(underbilled.actualCostCents, 7000);
    assert.equal(underbilled.cpiBps, 8731);
    assert.equal(underbilled.spiBps, 7640);
    assert.equal(underbilled.eacCents, 11455);
    assert.equal(underbilled.percentCompleteBps, 6111);
    assert.equal(underbilled.earnedRevenueCents, 9167);
    assert.equal(underbilled.underbillingAssetCents, 167);
    assert.equal(underbilled.overbillingLiabilityCents, 0);
    assert.equal(underbilled.expectedContractLossCents, 0);

    // Independent forecast: $70.00 actual + $100.00 remaining = $170.00 EAC.
    // Completion = round(7000 / 17000 × 10000) = 4118 bps;
    // earned revenue = round(15001 × 4118 / 10000) = 6177 cents.
    // $80.00 billed therefore creates $18.23 overbilling and $19.99 expected contract loss.
    const overbilledAndOnerous = svc.computeProjectEvmAndPoc({
      projectId: project.id,
      billedToDateCents: 8000,
      estimatedRemainingCostCents: 10000,
    });
    assert.equal(overbilledAndOnerous.eacCents, 17000);
    assert.equal(overbilledAndOnerous.percentCompleteBps, 4118);
    assert.equal(overbilledAndOnerous.earnedRevenueCents, 6177);
    assert.equal(overbilledAndOnerous.underbillingAssetCents, 0);
    assert.equal(overbilledAndOnerous.overbillingLiabilityCents, 1823);
    assert.equal(overbilledAndOnerous.expectedContractLossCents, 1999);
  } finally {
    db.close();
  }
});
