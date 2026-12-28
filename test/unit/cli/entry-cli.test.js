import test from 'node:test';
import assert from 'node:assert/strict';
import { runEntryCli } from '../../../bin/entry-cli.mjs';

test('#772: entry-cli lists all canonical modules in JSON and text formats', () => {
  const help = runEntryCli(['help']);
  assert.equal(help.exitCode, 0);
  assert.match(help.output, /entry-cli/);

  const res = runEntryCli(['modules', '--json']);
  assert.equal(res.exitCode, 0);
  const parsed = JSON.parse(res.output);
  assert.ok(parsed.count >= 12);
  assert.ok(parsed.modules.some((m) => m.id === 'entry.books'));
  assert.ok(parsed.modules.some((m) => m.id === 'entry.tax'));
});

test('#903: entry-cli identity repair fails closed without operator and reason and defaults to dry-run', () => {
  const missingTenant = runEntryCli(['identity', 'repair']);
  assert.equal(missingTenant.exitCode, 2);

  const missingOperator = runEntryCli(['identity', 'repair', '--tenant', 'acme']);
  assert.equal(missingOperator.exitCode, 2);
  assert.match(missingOperator.output, /fails closed/i);

  const dryRun = runEntryCli(['identity', 'repair', '--tenant', 'acme', '--operator', 'ops-1', '--reason', 'ticket-42']);
  assert.equal(dryRun.exitCode, 0);
  const dryParsed = JSON.parse(dryRun.output);
  assert.equal(dryParsed.mode, 'dry-run');
  assert.equal(dryParsed.auditRequired, true);

  const execRun = runEntryCli(['identity', 'repair', '--tenant', 'acme', '--operator', 'ops-1', '--reason', 'ticket-42', '--confirm']);
  assert.equal(execRun.exitCode, 0);
  assert.equal(JSON.parse(execRun.output).mode, 'execute');
});
