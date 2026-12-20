import test from 'node:test';
import assert from 'node:assert/strict';
import { openProjectsDatabase } from '../../../../apps/projects/db.js';
import { createProjectsService } from '../../../../apps/projects/service.js';
import { ensureJobCostingSchema, createJobCostingService } from '../../../../apps/projects/job-costing.js';

test('Issue #111: job-costing time entry uses exact integer BigInt math without floating-point drift', () => {
  let db = null;
  try {
    db = openProjectsDatabase(':memory:');
    ensureJobCostingSchema(db);
    const prjSvc = createProjectsService(db);
    const svc = createJobCostingService(db);
    const project = prjSvc.createProject({ projectCode: 'PRJ-1', name: 'Job Costing Test' });
    const entry = svc.recordTimeEntry({
      projectId: project.id,
      workerName: 'Alice',
      hours: 1.15,
      costRateCents: 10000,
      billableRateCents: 15000,
    });
    assert.equal(entry.cost_total_cents, 11500);
    assert.equal(entry.billable_total_cents, 17250);
  } finally {
    db?.close();
  }
});


test('Wave 0.5 projects: fractional-hour labour and billable values round independently to exact cents', () => {
  let db = null;
  try {
    db = openProjectsDatabase(':memory:');
    ensureJobCostingSchema(db);
    const projects = createProjectsService(db);
    const service = createJobCostingService(db);
    const project = projects.createProject({ projectCode: 'W05-TIME', name: 'Fractional-hour precision' });
    // 0.333333 hours is stored to 333,333 micro-hours. Applying rates independently:
    // round(333333 × 10001 / 1000000) = 3334 cents cost;
    // round(333333 × 15001 / 1000000) = 5000 cents billable.
    const entry = service.recordTimeEntry({
      projectId: project.id,
      workerName: 'Precision Test',
      workDate: '2026-12-01',
      hours: 0.333333,
      costRateCents: 10001,
      billableRateCents: 15001,
    });
    assert.equal(entry.cost_total_cents, 3334);
    assert.equal(entry.billable_total_cents, 5000);
    assert.equal(entry.billing_status, 'UNBILLED');
  } finally {
    db.close();
  }
});
