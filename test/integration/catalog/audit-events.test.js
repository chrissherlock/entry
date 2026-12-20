import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createCatalogAuditEvents } from '../../../src/models/catalog/audit-events.js';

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
