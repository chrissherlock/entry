import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { createCatalogAuditEvents } from '../../../src/models/catalog/audit-events.js';
import { createCatalog } from '../../../src/models/catalog/catalog.js';

function createTempDir(prefix = 'entry-cat744-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('#717/#719/#720/#721/#722/#724/#726/#729/#740: Catalog audit core rejects invalid outcomes/timestamps/versions, normalises sparse arrays, hashes event IDs, supports wildcards, and verifies in chunks', () => {
  const db = new DatabaseSync(':memory:');
  const audit = createCatalogAuditEvents(db);

  // #717: invalid outcome rejected instead of coerced to success
  assert.throws(
    () => audit.record({ actor: 'admin', action: 'catalog.test', outcome: 'invalid-outcome' }),
    /Invalid Catalog audit outcome/
  );

  // #720: invalid occurredAt rejected
  assert.throws(
    () => audit.record({ actor: 'admin', action: 'catalog.test', occurredAt: 'not-a-date' }),
    /Invalid occurredAt timestamp/
  );

  // #726: sparse array normalised consistently before hashing
  const sparse = [];
  sparse[2] = 'third';
  const r1 = audit.record({
    actor: 'admin',
    actorId: '42',
    action: 'catalog.system_create',
    outcome: 'success',
    details: { items: sparse },
    occurredAt: '2026-03-01T10:00:00.000Z',
  });
  assert.equal(r1.id, 1);

  const r2 = audit.record({
    actor: 'admin',
    actorId: '42',
    action: 'catalog.system_delete',
    outcome: 'denied',
    reasonCode: 'FORBIDDEN',
    occurredAt: '2026-03-02T10:00:00.000Z',
  });
  assert.equal(r2.id, 2);

  // #729 & #719: chunked verification succeeds and eventVersion === 2
  const verified = audit.verify({ chunkSize: 1 });
  assert.equal(verified.valid, true);
  assert.equal(verified.eventCount, 2);

  // #740: wildcard action filter matches catalog.system_* while exact match remains exact
  const wildcard = audit.list({ action: 'catalog.system_*' });
  assert.equal(wildcard.events.length, 2);
  assert.equal(wildcard.events[0].eventVersion, 2);
  assert.deepEqual(wildcard.events[1].details.items, [null, null, 'third']);
  const exact = audit.list({ action: 'catalog.system_create' });
  assert.equal(exact.events.length, 1);

  // #720: invalid time range rejected
  assert.throws(
    () => audit.list({ from: '2026-03-05', to: '2026-03-01' }),
    /must not be after/
  );
  assert.throws(
    () => audit.list({ from: 'yesterday' }),
    /Invalid from timestamp/
  );

  // #724: EXPLAIN QUERY PLAN for time-range search uses idx_catalog_audit_events_occurred without temp B-tree
  const plan = db.prepare(
    "EXPLAIN QUERY PLAN SELECT id FROM catalog_audit_events WHERE occurred_at >= '2026-03-01T00:00:00.000Z' AND occurred_at <= '2026-03-03T00:00:00.000Z' ORDER BY occurred_at DESC, id DESC LIMIT 10"
  ).all();
  assert.ok(plan.some((p) => String(p.detail).includes('idx_catalog_audit_events_occurred')));

  // #721 & #722: expose malformed details_json and reject unsupported event versions
  db.exec('DROP TRIGGER catalog_audit_events_no_update');
  db.prepare("UPDATE catalog_audit_events SET details_json = '{corrupt' WHERE id = 2").run();
  const listedCorrupt = audit.list({ limit: 5 });
  const corruptRow = listedCorrupt.events.find((e) => e.id === 2);
  assert.equal(corruptRow.details, null);
  assert.equal(corruptRow.detailsMalformed, true);
  assert.equal(corruptRow.rawDetails, '{corrupt');
  assert.equal(audit.verify().reason, 'invalid-details-json');

  db.prepare("UPDATE catalog_audit_events SET details_json = '{}', event_version = 99 WHERE id = 2").run();
  const badVer = audit.verify();
  assert.equal(badVer.valid, false);
  assert.equal(badVer.eventId, 2);
  assert.equal(badVer.reason, 'unsupported-event-version');
  db.close();
});

test('#723/#725/#727: incremental legacy audit migration preserves non-object and malformed payloads', async () => {
  const dir = createTempDir();
  try {
    const catDbPath = path.join(dir, 'catalog.db');
    const preDb = new DatabaseSync(catDbPath);
    preDb.exec(`
      CREATE TABLE catalog_audit_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        actor_username TEXT,
        action TEXT,
        target_slug TEXT,
        target_label TEXT,
        details_json TEXT,
        created_at TEXT
      );
    `);
    preDb.prepare(
      'INSERT INTO catalog_audit_logs (actor_username, action, target_slug, target_label, details_json, created_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).run('legacy-admin', 'system.legacy_array', 'sys-1', 'Sys 1', JSON.stringify(['a', 'b']), '2026-01-01T00:00:00.000Z');
    preDb.prepare(
      'INSERT INTO catalog_audit_logs (actor_username, action, target_slug, target_label, details_json, created_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).run('legacy-admin', 'system.legacy_corrupt', 'sys-1', 'Sys 1', '{not-valid-json password=secret123', '2026-01-02T00:00:00.000Z');
    preDb.close();

    const catalog = createCatalog(dir, { seedDefaultAdmin: true });
    try {
      const { events } = catalog.listCatalogAuditEvents({ limit: 20 });
      const arrEvt = events.find((e) => e.action === 'system.legacy_array');
      assert.ok(arrEvt);
      assert.deepEqual(arrEvt.details.legacyDetailsValue, ['a', 'b']);
      assert.equal(arrEvt.details.legacyDetailsType, 'array');

      const corruptEvt = events.find((e) => e.action === 'system.legacy_corrupt');
      assert.ok(corruptEvt);
      assert.equal(corruptEvt.details.legacyDetailsInvalid, true);
      assert.match(corruptEvt.details.legacyDetailsRaw, /\[REDACTED\]/);
      assert.equal(corruptEvt.details.legacyDetailsRaw.includes('secret123'), false);

      assert.equal(catalog.verifyCatalogAuditChain().valid, true);
    } finally {
      await catalog.closeAll();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('#712/#713/#730/#732: atomic admin bootstrap, expired session purge audit, denied password audit, and offline break-glass recovery', async () => {
  const dir = createTempDir();
  try {
    const catalog = createCatalog(dir, {
      initialAdmin: { username: 'rootadmin', displayName: 'Root Admin', password: 'StrongInitPassword!2026' },
    });
    try {
      // #730: bootstrap event recorded atomically
      const afterBoot = catalog.listCatalogAuditEvents({ action: 'catalog.admin_bootstrapped' });
      assert.equal(afterBoot.events.length, 1);

      const login = catalog.loginCatalogAdmin({ username: 'rootadmin', password: 'StrongInitPassword!2026' });
      const adminId = login.user.id;

      // #713: denied password change records audit event
      assert.throws(
        () => catalog.changeCatalogAdminPassword(adminId, { currentPassword: 'WrongPassword!', newPassword: 'AnotherStrongPassword!2026' }),
        /Current password is incorrect/
      );
      const deniedPw = catalog.listCatalogAuditEvents({ action: 'catalog.password_change_denied' });
      assert.equal(deniedPw.events.length, 1);
      assert.equal(deniedPw.events[0].outcome, 'denied');

      // #732: expired sessions purged on next session creation emit catalog.session_expired
      catalog.catalogDb.prepare("UPDATE catalog_sessions SET expires_at = '2020-01-01T00:00:00.000Z'").run();
      catalog.loginCatalogAdmin({ username: 'rootadmin', password: 'StrongInitPassword!2026' });
      const expiredEvts = catalog.listCatalogAuditEvents({ action: 'catalog.session_expired' });
      assert.ok(expiredEvts.events.length >= 1);

      // #712: break-glass recovery fails closed without explicit local authority, and recovers disabled admin with audit trail and zero secret leakage
      catalog.catalogDb.prepare('UPDATE catalog_users SET is_disabled = 1 WHERE id = ?').run(adminId);
      assert.throws(
        () => catalog.recoverCatalogAdminBreakGlass({
          username: 'rootadmin',
          newPassword: 'RecoveredStrongPassword!2026',
          operatorReason: 'Emergency host recovery after lockout',
          confirmLocalOfflineAuthority: false,
        }),
        (err) => err.code === 'BREAK_GLASS_LOCAL_AUTHORITY_REQUIRED'
      );

      const rec = catalog.recoverCatalogAdminBreakGlass({
        username: 'rootadmin',
        newPassword: 'RecoveredStrongPassword!2026',
        operatorReason: 'Emergency host recovery after lockout',
        confirmLocalOfflineAuthority: true,
      });
      assert.equal(rec.recovered, true);
      assert.equal(rec.wasDisabled, true);

      const relogin = catalog.loginCatalogAdmin({ username: 'rootadmin', password: 'RecoveredStrongPassword!2026' });
      assert.equal(relogin.user.username, 'rootadmin');

      const recEvts = catalog.listCatalogAuditEvents({ action: 'catalog.admin_break_glass_recovery' });
      assert.equal(recEvts.events.length, 1);
      assert.equal(JSON.stringify(recEvts.events[0]).includes('RecoveredStrongPassword!2026'), false);
      assert.equal(catalog.verifyCatalogAuditChain().valid, true);
    } finally {
      await catalog.closeAll();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
