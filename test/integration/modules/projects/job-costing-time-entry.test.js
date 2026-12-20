import test from 'node:test';
import assert from 'node:assert/strict';
import { openProjectsDatabase } from '../../../../apps/projects/db.js';
import { createProjectsService } from '../../../../apps/projects/service.js';
import { ensureJobCostingSchema, createJobCostingService } from '../../../../apps/projects/job-costing.js';

test('Issue #111: job-costing time entry uses exact integer BigInt math without floating-point drift', () => {
  const db = openProjectsDatabase(':memory:');
  ensureJobCostingSchema(db);
  const prjSvc = createProjectsService(db);
  const svc = createJobCostingService(db);
  try {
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
    db.close();
  }
});
