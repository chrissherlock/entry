import test from 'node:test';
import assert from 'node:assert/strict';
import { openProjectsDatabase } from '../../../../apps/projects/db.js';
import { createProjectsService } from '../../../../apps/projects/service.js';
import { createJobCostingService } from '../../../../apps/projects/job-costing.js';

test('tracks job quotes, billable time & expenses, acknowledged WIP billing, and exact project net margin', async () => {
    const db = openProjectsDatabase(':memory:');
    const projSvc = createProjectsService(db);
    const jobSvc = createJobCostingService(db);

    try {
      const prj = projSvc.createProject({ bookId: 'default', projectCode: 'PRJ-WEB', name: 'ERP Rollout', budgetTotalCents: 5000000 });
      jobSvc.setJobQuote({ projectId: prj.id, quotedRevenueCents: 6000000, committedCostCents: 1000000 });

      // 20 billable hours @ $100 cost / $200 billable -> $2,000 cost, $4,000 billable WIP
      jobSvc.recordTimeEntry({
        projectId: prj.id,
        workerName: 'Chris',
        workDate: '2026-07-05',
        hours: 20,
        costRateCents: 10000,
        billableRateCents: 20000,
        isBillable: true,
      });

      // $1,500 subcontractor cost billed at $1,800
      jobSvc.recordBillableExpense({
        projectId: prj.id,
        category: 'SUBCONTRACTOR',
        description: 'Cloud architect review',
        costCents: 150000,
        billableCents: 180000,
      });

      const profBefore = jobSvc.getProjectProfitability(prj.id);
      assert.equal(profBefore.labourCostCents, 200000);
      assert.equal(profBefore.subcontractorCostCents, 150000);
      assert.equal(profBefore.unbilledWipCents, 580000);
      assert.equal(profBefore.netMarginCents, 230000);

      // Legacy local billing is disabled; durable request stays pending until Receivables acknowledgement.
      assert.throws(
        () => jobSvc.billUnbilledWip({ projectId: prj.id, invoiceRef: 'INV-PRJ-001' }),
        (err) => err.code === 'PROJECT_BILLING_HANDOFF_REQUIRED'
      );
      const created = jobSvc.createBillingRequest({
        projectId: prj.id, customerId: 42, invoiceNumber: 'INV-PRJ-001',
        issueDate: '2026-07-10', taxCode: 'GST', idempotencyKey: 'profitability-billing-001',
      });
      assert.equal(created.request.status, 'PENDING');
      assert.equal(created.request.totalCents, 580000);
      const profPending = jobSvc.getProjectProfitability(prj.id);
      assert.equal(profPending.unbilledWipCents, 580000);
      assert.equal(profPending.actualInvoicedRevenueCents, 0);

      const dispatch = await jobSvc.dispatchBillingRequests({
        receivablesBaseUrl: 'http://127.0.0.1:1', moduleGuid: 'projects-module-guid',
        tenantErpGuid: 'tenant-test', fetchImpl: async () => ({
          ok: true, status: 201,
          json: async () => ({
            invoiceId: 77, invoiceNumber: 'INV-PRJ-001', invoiceStatus: 'PENDING_POSTING',
            postingStatus: 'PENDING', outboxStatus: 'pending',
          }),
        }),
      });
      assert.equal(dispatch.delivered, 1);

      const profAfter = jobSvc.getProjectProfitability(prj.id);
      assert.equal(profAfter.unbilledWipCents, 0);
      assert.equal(profAfter.actualInvoicedRevenueCents, 580000);
      assert.equal(profAfter.netMarginCents, 230000);
    } finally {
      db.close();
    }
  });
