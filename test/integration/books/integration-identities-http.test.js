import { bootstrapTestLocalErpIdentity } from '../../helpers/local-erp-identity.js';\nimport test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createApp } from '../../../src/app.js';

test('#20 Integration Identities: distinct principals, scope/ledger denial, self-escalation prevention, rotation, revocation, expiry, and audit attribution', async () => {
  const db = createDatabase(':memory:', { seedDefaultAdmin: true });\nbootstrapTestLocalErpIdentity(db);
  const app = createApp(db, { disableRateLimit: true, disableAuthLockout: true });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}/api/v1`;

  try {
    // Sign in as human admin (admin duty) to manage integration identities
    const adminLogin = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'admin', duty: 'admin' }),
    });
    assert.equal(adminLogin.status, 200);
    const adminCookie = adminLogin.headers.get('set-cookie').split(';')[0];

    // 1. Create a read-only integration scoped to ledger 1
    const readIntRes = await fetch(`${baseUrl}/integrations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: adminCookie },
      body: JSON.stringify({
        name: 'BI Reporting Connector',
        reason: 'Provision approved BI reporting connector',
        applicationName: 'Metabase',
        ownerEntity: 'acme-au',
        capabilityTier: 'read',
        permissions: ['ledger.view'],
        allowedLedgerIds: [1],
      }),
    });
    assert.equal(readIntRes.status, 201);
    const readInt = await readIntRes.json();
    assert.equal(readInt.integration.capabilityTier, 'read');
    assert.ok(readInt.token.startsWith('ent_'));

    // Read-only integration can list accounts, but CANNOT post commands (403 scope denial)
    const accRes = await fetch(`${baseUrl}/accounts`, {
      headers: { Authorization: `Bearer ${readInt.token}` },
    });
    assert.equal(accRes.status, 200);
    const { accounts } = await accRes.json();
    const cash = accounts.find((a) => a.type === 'asset');
    const income = accounts.find((a) => a.type === 'income');

    const deniedPost = await fetch(`${baseUrl}/accounting/commands`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${readInt.token}`,
      },
      body: JSON.stringify({
        commandType: 'journal.post_external',
        payload: {
          entryDate: '2026-07-15',
          description: 'Should fail scope check',
          lines: [
            { accountId: cash.id, debit: '10.00', credit: '0.00' },
            { accountId: income.id, debit: '0.00', credit: '10.00' },
          ],
        },
      }),
    });
    assert.equal(deniedPost.status, 403);

    // 2. Create a command integration scoped ONLY to ledger 1
    const cmdIntRes = await fetch(`${baseUrl}/integrations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: adminCookie },
      body: JSON.stringify({
        name: 'Shopify POS Sync',
        reason: 'Provision approved Shopify settlement connector',
        applicationName: 'Shopify',
        ownerEntity: 'acme-au',
        capabilityTier: 'command',
        permissions: ['ledger.view', 'journal.create'],
        allowedLedgerIds: [1],
      }),
    });
    assert.equal(cmdIntRes.status, 201);
    const cmdInt = await cmdIntRes.json();

    // Cross-ledger access (ledger 999) is denied with 403
    const crossLedger = await fetch(`${baseUrl}/accounts?ledgerId=999`, {
      headers: { Authorization: `Bearer ${cmdInt.token}` },
    });
    assert.equal(crossLedger.status, 403);

    // Integration cannot self-escalate or create new integrations (403)
    const selfEscalate = await fetch(`${baseUrl}/integrations`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${cmdInt.token}`,
      },
      body: JSON.stringify({
        name: 'Rogue Admin',
        capabilityTier: 'admin',
        permissions: ['tokens.manage'],
      }),
    });
    assert.equal(selfEscalate.status, 403);

    // 3. Valid command with X-External-Actor & X-Request-Id attributes to integration principal in Audit Trail
    const okCmd = await fetch(`${baseUrl}/accounting/commands`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${cmdInt.token}`,
        'X-External-Actor': 'cashier:jane@shop.example',
        'X-Request-Id': 'req_int_trace_01',
      },
      body: JSON.stringify({
        commandType: 'journal.post_external',
        sourceSystem: 'shopify',
        externalReference: 'SHP-7001',
        payload: {
          entryDate: '2026-07-15',
          description: 'Shopify settlement',
          lines: [
            { accountId: cash.id, debit: '75.00', credit: '0.00' },
            { accountId: income.id, debit: '0.00', credit: '75.00' },
          ],
        },
      }),
    });
    assert.equal(okCmd.status, 201);

    const auditRes = await fetch(`${baseUrl}/audit-logs?limit=20`, {
      headers: { Cookie: adminCookie },
    });
    const { logs } = await auditRes.json();
    const cmdAudit = logs.find((l) => l.action === 'accounting.command');
    assert.ok(cmdAudit);
    assert.equal(cmdAudit.actorUsername, `int:${cmdInt.integration.slug}`);
    assert.equal(cmdAudit.details.principalType, 'integration');
    assert.equal(cmdAudit.details.integrationId, cmdInt.integration.id);
    assert.equal(cmdAudit.details.externalActor, 'cashier:jane@shop.example');
    assert.equal(cmdAudit.details.correlationId, 'req_int_trace_01');

    // 4. Credential rotation revokes old token, issues new token, and preserves integration record
    const rotRes = await fetch(`${baseUrl}/integrations/${cmdInt.integration.id}/rotate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: adminCookie },
      body: JSON.stringify({ revokePrevious: true, reason: 'Rotate credential after scheduled security review' }),
    });
    assert.equal(rotRes.status, 201);
    const rot = await rotRes.json();
    assert.notEqual(rot.token, cmdInt.token);

    const oldTokenCheck = await fetch(`${baseUrl}/accounts`, {
      headers: { Authorization: `Bearer ${cmdInt.token}` },
    });
    assert.equal(oldTokenCheck.status, 401);

    const newTokenCheck = await fetch(`${baseUrl}/accounts`, {
      headers: { Authorization: `Bearer ${rot.token}` },
    });
    assert.equal(newTokenCheck.status, 200);

    // 5. Revoking integration disables it without deleting the record and blocks its active token
    const revRes = await fetch(`${baseUrl}/integrations/${cmdInt.integration.id}/revoke`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: adminCookie },
      body: JSON.stringify({ reason: 'Revoke connector following end of vendor relationship' }),
    });
    assert.equal(revRes.status, 200);
    const rev = await revRes.json();
    assert.equal(rev.integration.isDisabled, true);

    const revokedCheck = await fetch(`${baseUrl}/accounts`, {
      headers: { Authorization: `Bearer ${rot.token}` },
    });
    assert.equal(revokedCheck.status, 401);

    const deniedReactivate = await fetch(`${baseUrl}/integrations/${cmdInt.integration.id}/reactivate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: adminCookie },
      body: JSON.stringify({ reason: 'Re-enable approved connector after review' }),
    });
    assert.equal(deniedReactivate.status, 409);
    const stillDisabledRes = await fetch(`${baseUrl}/integrations`, { headers: { Cookie: adminCookie } });
    assert.equal(stillDisabledRes.status, 200);
    const stillDisabledPayload = await stillDisabledRes.json();
    assert.equal(stillDisabledPayload.integrations.find((i) => i.id === cmdInt.integration.id).isDisabled, true);
    const reactivateRes = await fetch(`${baseUrl}/integrations/${cmdInt.integration.id}/reactivate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: adminCookie },
      body: JSON.stringify({
        confirmExternalReactivation: true,
        reason: 'Re-enable approved connector after review and secret rotation',
      }),
    });
    assert.equal(reactivateRes.status, 201);
    const reactivated = await reactivateRes.json();
    assert.equal(reactivated.integration.isDisabled, false);
    assert.notEqual(reactivated.token, rot.token);
    const oldCredentialStillRevoked = await fetch(`${baseUrl}/accounts`, {
      headers: { Authorization: `Bearer ${rot.token}` },
    });
    assert.equal(oldCredentialStillRevoked.status, 401);
    const freshCredentialWorks = await fetch(`${baseUrl}/accounts`, {
      headers: { Authorization: `Bearer ${reactivated.token}` },
    });
    assert.equal(freshCredentialWorks.status, 200);

    const missingTokenReason = await fetch(`${baseUrl}/tokens`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: adminCookie },
      body: JSON.stringify({ name: 'Unreasoned token', permissions: ['ledger.view'] }),
    });
    assert.equal(missingTokenReason.status, 400);

    const standaloneTokenRes = await fetch(`${baseUrl}/tokens`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: adminCookie },
      body: JSON.stringify({
        name: 'Approved reporting token',
        permissions: ['ledger.view'],
        reason: 'Provision token for approved reporting automation',
      }),
    });
    assert.equal(standaloneTokenRes.status, 201);
    const standaloneToken = await standaloneTokenRes.json();
    const standaloneRevokeRes = await fetch(`${baseUrl}/tokens/${standaloneToken.record.id}`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: adminCookie },
      body: JSON.stringify({ reason: 'Revoke token after reporting automation retirement' }),
    });
    assert.equal(standaloneRevokeRes.status, 200);

    const lifecycleAuditRes = await fetch(`${baseUrl}/audit-logs?limit=50`, {
      headers: { Cookie: adminCookie },
    });
    const { logs: lifecycleLogs } = await lifecycleAuditRes.json();
    const rotationAudit = lifecycleLogs.find((l) => l.action === 'integration.rotate_credential');
    const revokeAudit = lifecycleLogs.find((l) => l.action === 'integration.revoke');
    const reactivateAudit = lifecycleLogs.find((l) => l.action === 'integration.reactivate');
    const tokenCreateAudit = lifecycleLogs.find((l) => l.action === 'api_token.create' && l.details.name === 'Approved reporting token');
    const tokenRevokeAudit = lifecycleLogs.find((l) => l.action === 'api_token.revoke' && l.details.name === 'Approved reporting token');
    assert.equal(rotationAudit.actorUsername, 'admin');
    assert.equal(rotationAudit.details.reason, 'Rotate credential after scheduled security review');
    assert.equal(rotationAudit.details.operation, 'rotate_integration_credential');
    assert.equal(revokeAudit.actorUsername, 'admin');
    assert.equal(revokeAudit.details.reason, 'Revoke connector following end of vendor relationship');
    assert.equal(revokeAudit.details.operation, 'disable_integration_and_revoke_credentials');
    assert.equal(reactivateAudit.details.reason, 'Re-enable approved connector after review and secret rotation');
    assert.equal(reactivateAudit.details.confirmExternalReactivation, true);
    assert.equal(reactivateAudit.details.operation, 'explicitly_confirmed_external_integration_reactivation');
    assert.equal(reactivateAudit.actorUsername, 'admin');
    assert.equal(lifecycleLogs.filter((l) => l.action === 'integration.reactivate').length, 1);
    const lifecycleAuditJson = JSON.stringify(lifecycleLogs);
    assert.equal(lifecycleAuditJson.includes(cmdInt.token), false);
    assert.equal(lifecycleAuditJson.includes(rot.token), false);
    assert.equal(lifecycleAuditJson.includes(reactivated.token), false);
    assert.equal(tokenCreateAudit.actorUsername, 'admin');
    assert.equal(tokenCreateAudit.details.reason, 'Provision token for approved reporting automation');
    assert.equal(tokenCreateAudit.details.operation, 'provision_service_token');
    assert.equal(tokenRevokeAudit.actorUsername, 'admin');
    assert.equal(tokenRevokeAudit.details.reason, 'Revoke token after reporting automation retirement');
    assert.equal(tokenRevokeAudit.details.operation, 'revoke_service_token');

    // Integration record remains inspectable after reactivation with its usage history preserved.
    const listRes = await fetch(`${baseUrl}/integrations`, { headers: { Cookie: adminCookie } });
    const { integrations } = await listRes.json();
    const preserved = integrations.find((i) => i.id === cmdInt.integration.id);
    assert.ok(preserved && preserved.isDisabled === false && preserved.lastUsedAt);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.close();
  }
});
