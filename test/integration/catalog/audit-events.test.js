import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import express from 'express';
import { createCatalogAuditEvents } from '../../../src/models/catalog/audit-events.js';
import { classifyCatalogHttpOutcome, createCatalogRouter } from '../../../src/controllers/catalog.js';

function fixture(t) {
  const db = new DatabaseSync(':memory:');
  let closed = false;
  const cleanup = () => {
    if (closed) return;
    closed = true;
    db.close();
  };
  t.after(cleanup);
  const audit = createCatalogAuditEvents(db);
  return { db, audit, cleanup };
}

test('catalog audit events are append-only, hash chained and verifiable', (t) => {
  const { db, audit, cleanup } = fixture(t);
  try {
    const first = audit.record({
      actor: 'catalog-admin:alice', action: 'catalog.system_create',
      targetType: 'system', targetId: '12', outcome: 'success',
      details: { name: 'Northwind' },
    });
    audit.record({
      actor: 'anonymous', action: 'catalog.authentication_denied',
      outcome: 'denied', reasonCode: 'INVALID_CREDENTIAL',
    });
    assert.ok(first.eventHash);
    assert.deepEqual(audit.verify(), {
      valid: true, eventCount: 2,
      headHash: db.prepare('SELECT event_hash FROM catalog_audit_events ORDER BY id DESC LIMIT 1').get().event_hash,
    });
    assert.throws(() => db.prepare('UPDATE catalog_audit_events SET actor = ? WHERE id = 1').run('tampered'),
      /append-only/);
    assert.throws(() => db.prepare('DELETE FROM catalog_audit_events WHERE id = 1').run(),
      /append-only/);
  } finally { cleanup(); }
});

test('catalog audit events capture request context, preserve safe actor identifiers and redact secrets recursively', (t) => {
  const { db, audit, cleanup } = fixture(t);
  try {
    audit.withContext({
      requestId: 'req-123', sourceIp: '192.0.2.4',
      userAgent: 'test-agent', authMethod: 'catalog-session',
    }, () => audit.record({
      actor: 'catalog-token:123', action: 'catalog.inventory_read',
      details: { scope: 'catalog.systems.read', token: 'catinv_1_supersecret',
        message: 'Authorization: Bearer catinv_1_supersecret',
        nested: { password: 'do-not-store' } },
    }));
    const event = audit.list().events[0];
    assert.equal(event.requestId, 'req-123');
    assert.equal(event.sourceIp, '192.0.2.4');
    assert.equal(event.authMethod, 'catalog-session');
    assert.equal(event.actor, 'catalog-token:123');
    assert.equal(event.details.token, '[REDACTED]');
    assert.equal(event.details.nested.password, '[REDACTED]');
    assert.doesNotMatch(JSON.stringify(event), /supersecret|do-not-store/);
    assert.match(event.details.message, /^Authorization=\[REDACTED\]/);
    assert.doesNotMatch(event.details.message, /catinv_|supersecret/);
  } finally { cleanup(); }
});

test('catalog audit append exposes opt-in internal phase timings without changing event contents', (t) => {
  const { db, audit, cleanup } = fixture(t);
  try {
    const timings = {};
    const result = audit.record({
      actor: 'catalog-admin:alice', action: 'catalog.read_token_revoke',
      targetType: 'catalog-resource', targetId: '7', outcome: 'success',
      details: { scope: 'catalog.systems.read' },
    }, { onTiming: (name, elapsedMs) => { timings[name] = elapsedMs; } });
    assert.ok(result.eventHash);
    assert.deepEqual(Object.keys(timings).sort(), [
      'auditChainHeadLookupMs', 'auditEventInsertMs', 'auditPayloadAndHashMs',
    ]);
    for (const elapsedMs of Object.values(timings)) {
      assert.ok(Number.isFinite(elapsedMs));
      assert.ok(elapsedMs >= 0);
    }
    assert.equal(audit.list().events[0].action, 'catalog.read_token_revoke');
    assert.deepEqual(audit.verify().valid, true);
  } finally { cleanup(); }
});

test('catalog audit event search filters and cursor pagination are deterministic', (t) => {
  const { db, audit, cleanup } = fixture(t);
  try {
    audit.record({ actor: 'alice', action: 'catalog.system_create', outcome: 'success' });
    audit.record({ actor: 'bob', action: 'catalog.authorization_denied', outcome: 'denied' });
    audit.record({ actor: 'alice', action: 'catalog.system_archive', outcome: 'success' });
    const first = audit.list({ limit: 2 });
    assert.equal(first.events.length, 2);
    assert.equal(first.nextCursor, '2');
    const next = audit.list({ limit: 2, cursor: first.nextCursor });
    assert.equal(next.events.length, 1);
    assert.equal(next.nextCursor, null);
    assert.equal(audit.list({ actor: 'alice' }).events.length, 2);
    assert.equal(audit.list({ outcome: 'denied' }).events[0].actor, 'bob');
    assert.throws(() => audit.list({ outcome: 'maybe' }), /outcome/);
  } finally { cleanup(); }
});

test('catalog audit integrity verification detects out-of-band tampering', (t) => {
  const { db, audit, cleanup } = fixture(t);
  try {
    audit.record({ actor: 'alice', action: 'catalog.system_create' });
    db.exec('DROP TRIGGER catalog_audit_events_no_update');
    db.prepare('UPDATE catalog_audit_events SET details_json = ? WHERE id = 1')
      .run('{"changed":true}');
    assert.deepEqual(audit.verify(), {
      valid: false, eventId: 1, reason: 'hash-chain-mismatch',
    });
  } finally { cleanup(); }
});


test('audit event appends participate in an enclosing transaction', (t) => {
  const { db, audit, cleanup } = fixture(t);
  try {
    db.exec('BEGIN IMMEDIATE');
    audit.record({ actor: 'alice', action: 'catalog.transactional_test' });
    assert.equal(audit.list().events.length, 1);
    db.exec('ROLLBACK');
    assert.equal(audit.list().events.length, 0);
    assert.deepEqual(audit.verify(), {
      valid: true, eventCount: 0, headHash: '0'.repeat(64),
    });
  } finally { cleanup(); }
});

test('#715: catalog audit redacts API-key, access-key, and signing-key fields across objects, arrays, and serialized strings while preserving safe identifiers', (t) => {
  const { db, audit, cleanup } = fixture(t);
  try {
    const secrets = [
      'sk_live_camel_111',
      'sk_live_snake_222',
      'sk_live_kebab_333',
      'xk_header_444',
      'ak_nested_555',
      'ak_array_666',
      'sig_key_777',
      'sk_plain_888',
      'ak_plain_999',
      'sk_json_000',
      'ak_json_123',
    ];

    audit.record({
      actorId: 'actor-42',
      actor: 'catalog-admin:alice',
      action: 'catalog.integration_sync',
      targetType: 'system',
      targetId: 'sys-99',
      outcome: 'success',
      details: {
        // Safe non-sensitive identifiers that must remain intact
        appKey: 'books',
        systemKey: 'northwind-prod',
        credentialId: 'cred-77',
        diagnostic: 'sync completed',
        // Top-level sensitive key naming variants
        apiKey: secrets[0],
        api_key: secrets[1],
        'api-key': secrets[2],
        'x-api-key': secrets[3],
        // Nested object and array variants
        nested: {
          accessKey: secrets[4],
          signing_key: secrets[6],
          ledgerKey: 'general-ledger',
        },
        items: [
          { 'access-key': secrets[5], label: 'primary' },
          `upstream failed with api_key=${secrets[7]}, access-key: ${secrets[8]}; systemKey=northwind-prod`,
          JSON.stringify({ apiKey: secrets[9], access_key: secrets[10], appKey: 'books', ok: true }),
        ],
      },
    });

    const rawRow = db.prepare('SELECT details_json FROM catalog_audit_events ORDER BY id DESC LIMIT 1').get();
    const event = audit.list().events[0];
    const exportedJson = JSON.stringify(event);

    // No test secret may appear in persisted SQLite details_json or listed/exported events
    for (const secret of secrets) {
      assert.doesNotMatch(rawRow.details_json, new RegExp(secret), `Persisted details_json leaked ${secret}`);
      assert.doesNotMatch(exportedJson, new RegExp(secret), `Listed/exported event leaked ${secret}`);
    }

    // Object and array key redaction
    assert.equal(event.details.apiKey, '[REDACTED]');
    assert.equal(event.details.api_key, '[REDACTED]');
    assert.equal(event.details['api-key'], '[REDACTED]');
    assert.equal(event.details['x-api-key'], '[REDACTED]');
    assert.equal(event.details.nested.accessKey, '[REDACTED]');
    assert.equal(event.details.nested.signing_key, '[REDACTED]');
    assert.equal(event.details.items[0]['access-key'], '[REDACTED]');

    // Free-form and JSON string redaction with surrounding safe text preserved
    assert.match(event.details.items[1], /api_key=\[REDACTED\]/);
    assert.match(event.details.items[1], /access-key=\[REDACTED\]/);
    assert.match(event.details.items[1], /systemKey=northwind-prod/);

    const parsedJsonItem = JSON.parse(event.details.items[2]);
    assert.equal(parsedJsonItem.apiKey, '[REDACTED]');
    assert.equal(parsedJsonItem.access_key, '[REDACTED]');
    assert.equal(parsedJsonItem.appKey, 'books');
    assert.equal(parsedJsonItem.ok, true);

    // Safe actor and diagnostic identifiers preserved intact
    assert.equal(event.actorId, 'actor-42');
    assert.equal(event.actor, 'catalog-admin:alice');
    assert.equal(event.details.appKey, 'books');
    assert.equal(event.details.systemKey, 'northwind-prod');
    assert.equal(event.details.credentialId, 'cred-77');
    assert.equal(event.details.diagnostic, 'sync completed');
    assert.equal(event.details.nested.ledgerKey, 'general-ledger');
    assert.equal(event.details.items[0].label, 'primary');

    // Hash chain verifies cleanly over the sanitised payload
    const verification = audit.verify();
    assert.equal(verification.valid, true);
    assert.equal(verification.eventCount, 1);
  } finally { cleanup(); }
});

test('#716: Catalog request-audit middleware records accurate HTTP failure reason codes by status class', (t) => {
  const { audit, cleanup } = fixture(t);
  try {
    const router = createCatalogRouter({
      express,
      isMultiDb: () => true,
      catalog: {
        withCatalogAuditContext: (ctx, fn) => audit.withContext(ctx, fn),
        recordCatalogAuditEvent: (evt) => audit.record(evt),
      },
      auth: {},
      tutorial: {},
      requireCatalogAuth: (_req, _res, next) => next(),
      requireCatalogInventoryAuth: (_req, _res, next) => next(),
      clearSessionCookie: () => {},
      LedgerError: Error,
      DEFAULT_ACCOUNTS: [],
      MAZO_ACCOUNTS: [],
      MAZO_FISCAL_YEAR_START: '2025-07-01',
      MAZO_FISCAL_YEAR_END: '2026-06-30',
    });

    // The first layer on the router is the request-outcome audit middleware
    const auditMiddleware = router.stack[0].handle;
    assert.equal(typeof auditMiddleware, 'function');

    const cases = [
      { statusCode: 200, expectedOutcome: 'success', expectedReason: '' },
      { statusCode: 400, expectedOutcome: 'failure', expectedReason: 'HTTP_CLIENT_ERROR' },
      { statusCode: 401, expectedOutcome: 'denied', expectedReason: 'AUTHORIZATION_DENIED' },
      { statusCode: 403, expectedOutcome: 'denied', expectedReason: 'AUTHORIZATION_DENIED' },
      { statusCode: 404, expectedOutcome: 'failure', expectedReason: 'HTTP_CLIENT_ERROR' },
      { statusCode: 409, expectedOutcome: 'failure', expectedReason: 'HTTP_CLIENT_ERROR' },
      { statusCode: 422, expectedOutcome: 'failure', expectedReason: 'HTTP_CLIENT_ERROR' },
      { statusCode: 500, expectedOutcome: 'failure', expectedReason: 'HTTP_SERVER_ERROR' },
      { statusCode: 503, expectedOutcome: 'failure', expectedReason: 'HTTP_SERVER_ERROR' },
    ];

    for (const c of cases) {
      assert.deepEqual(classifyCatalogHttpOutcome(c.statusCode), {
        outcome: c.expectedOutcome,
        reasonCode: c.expectedReason,
      });

      const req = {
        method: 'POST',
        path: `/systems/test-${c.statusCode}`,
        headers: { 'x-request-id': `req-${c.statusCode}`, 'user-agent': 'test-suite' },
        ip: '127.0.0.1',
        query: {},
        catalogUser: { id: 7, username: 'alice' },
      };
      const res = new EventEmitter();
      res.statusCode = c.statusCode;

      auditMiddleware(req, res, () => {
        res.emit('finish');
      });
    }

    const listed = audit.list({ limit: 50 }).events.reverse();
    assert.equal(listed.length, cases.length);
    for (let i = 0; i < cases.length; i += 1) {
      const c = cases[i];
      const evt = listed[i];
      assert.equal(evt.outcome, c.expectedOutcome, `status ${c.statusCode} outcome`);
      assert.equal(evt.reasonCode, c.expectedReason, `status ${c.statusCode} reasonCode`);
      assert.equal(evt.details.statusCode, c.statusCode);
      assert.equal(evt.actor, 'catalog-admin:alice');
      assert.equal(evt.targetId, `/systems/test-${c.statusCode}`);
    }

    const verified = audit.verify();
    assert.equal(verified.valid, true);
    assert.equal(verified.eventCount, cases.length);
  } finally { cleanup(); }
});
