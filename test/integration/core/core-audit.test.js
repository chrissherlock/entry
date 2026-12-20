import test from 'node:test';
import assert from 'node:assert/strict';
import { openCoreDatabase } from '../../../src/models/core/db.js';
import { createCoreGovernanceService } from '../../../src/models/core/governance.js';
import { createCoreAuditService } from '../../../src/models/core/audit.js';

test('entry.core Domain E: appendAuditEntry builds tamper-evident SHA-256 hash chain verified by verifyAuditChain', () => {
  let db = null;
  try {
    db = openCoreDatabase(':memory:');
    const gov = createCoreGovernanceService(db);
    const audit = createCoreAuditService(db);
    gov.createBook({ bookId: 'book_01', name: 'Test', baseCurrency: 'AUD', profileMode: 'MULTI_USER_SOD' });

    const e1 = audit.appendAuditEntry({
      bookId: 'book_01',
      actorId: 'alice',
      actionType: 'CREATE',
      entityType: 'party',
      entityId: 'pty_1',
      requestId: 'req_1',
      afterState: { legalName: 'Acme' },
    });
    const e2 = audit.appendAuditEntry({
      bookId: 'book_01',
      actorId: 'bob',
      actionType: 'APPROVE',
      entityType: 'party',
      entityId: 'pty_1',
      requestId: 'req_2',
      beforeState: { status: 'PENDING' },
      afterState: { status: 'ACTIVE' },
    });

    assert.equal(e1.prevHash, '');
    assert.equal(e2.prevHash, e1.rowHash);
    const verified = audit.verifyAuditChain('book_01');
    assert.equal(verified.valid, true);
    assert.equal(verified.checkedCount, 2);
    assert.equal(verified.headHash, e2.rowHash);
  } finally {
    db?.close();
  }
});
