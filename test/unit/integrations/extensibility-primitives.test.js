import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSignedWebhookEnvelope,
  createServicePrincipalSpec,
  registerExtensionCapability,
  validateExternalMetadata,
  verifySignedWebhookEnvelope,
} from '../../../src/models/integrations/extensibility.js';

test('UX Stage 4.5: validateExternalMetadata enforces int:/ext: source and namespaced ext.* keys', () => {
  const ok = validateExternalMetadata({
    externalSource: 'ext:shopify-au',
    externalId: 'ord_99182',
    metadata: { 'ext.shopify': { channel: 'pos', storeId: 'syd-01' } },
  });
  assert.equal(ok.external_source, 'ext:shopify-au');
  assert.equal(ok.external_id, 'ord_99182');
  assert.equal(ok.metadata['ext.shopify'].storeId, 'syd-01');

  assert.throws(
    () => validateExternalMetadata({ externalSource: 'shopify', externalId: '1', metadata: {} }),
    /INVALID_EXTERNAL_SOURCE|Invalid external_source/
  );
  assert.throws(
    () =>
      validateExternalMetadata({
        externalSource: 'ext:shopify',
        externalId: '1',
        metadata: { unnamespacedKey: true },
      }),
    /UNNAMESPACED_METADATA_KEY|namespaced/
  );
});

test('UX Stage 4.5: Scoped Service Principals obey G_dep/G_sod and can never hold ERP Admin Duty', () => {
  const sp = createServicePrincipalSpec({
    name: 'AP Invoice Ingest Bot',
    externalSource: 'int:ocr-ingest',
    moduleGrants: { payables: { operationalRole: 'operator', domainRole: 'ap_clerk' } },
    governanceMode: 'DUAL_DUTY_MAKER_CHECKER',
  });
  assert.equal(sp.principalType, 'service_principal');
  assert.ok(sp.capabilities.length > 0);
  assert.equal(sp.sodConflicts.length, 0);

  assert.throws(
    () =>
      createServicePrincipalSpec({
        name: 'Rogue Admin Bot',
        externalSource: 'ext:rogue',
        isErpAdmin: true,
      }),
    /Service principals cannot be granted ERP Admin Duty/
  );
});

test('UX Stage 4.5: One-way ext.<namespace>:* DAG extension registration validates core dependencies', () => {
  const registry = new Map();
  const node = registerExtensionCapability(registry, {
    key: 'ext.shopify:orders:sync',
    description: 'Sync Shopify orders into Receivables',
    requires: ['receivables:invoice:read'],
  });
  assert.equal(node.oneWayExtension, true);
  assert.equal(node.namespace, 'ext.shopify');

  assert.throws(
    () =>
      registerExtensionCapability(registry, {
        key: 'books:journal:hack',
        requires: [],
      }),
    /Invalid extension capability key/
  );
  assert.throws(
    () =>
      registerExtensionCapability(registry, {
        key: 'ext.shopify:orders:bad',
        requires: ['nonexistent:cap:read'],
      }),
    /unknown dependency/
  );
});

test('UX Stage 4.5: Outbox-backed HMAC-SHA256 signed webhook envelope verifies cleanly and rejects tampering', () => {
  const secret = 'whsec_test_entry_erp_signing_key_2026';
  const env = buildSignedWebhookEnvelope({
    eventId: 'evt_12345',
    eventType: 'payables.bill.posted',
    sourceModule: 'entry.books.ap',
    payload: { billId: 99, totalCents: 110000 },
    secret,
    timestamp: '2026-12-21T16:40:00Z',
  });

  assert.equal(verifySignedWebhookEnvelope({ rawBody: env.rawBody, headers: env.headers, secret }), true);
  assert.equal(
    verifySignedWebhookEnvelope({
      rawBody: env.rawBody.replace('110000', '999999'),
      headers: env.headers,
      secret,
    }),
    false
  );
});
