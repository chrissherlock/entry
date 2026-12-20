import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createLedger, LedgerError } from '../../../src/models/ledger/ledger.js';
import { createAuth } from '../../../src/models/auth/auth.js';

test('receipt image and PDF attachments enforce magic-byte validation, RBAC, period locks, and exact binary round-trip', (t) => {
  const db = createDatabase(':memory:', { seedDefaultAdmin: true });
  t.after(() => db.close());
  const auth = createAuth(db);
  const ledger = createLedger(db);

  const admin = auth.listUsers()[0];
  const clerk = auth.createUser({
    username: 'clerk_att',
    givenName: 'Sam',
    familyName: 'Clerk',
    password: 'Ledger-Pass-91!',
    role: 'clerk',
  });
  const viewer = auth.createUser({
    username: 'view_att',
    givenName: 'Pat',
    familyName: 'Viewer',
    password: 'Ledger-Pass-91!',
    role: 'viewer',
  });

  const checking = ledger.listAccounts().find((a) => a.code === '1100');
  const expense = ledger.listAccounts().find((a) => a.code === '5000');

  const entry = ledger.createJournalEntry(
    {
      entryDate: '2026-05-15',
      description: 'Hardware receipt',
      lines: [
        { accountId: expense.id, debit: '49.95' },
        { accountId: checking.id, credit: '49.95' },
      ],
    },
    undefined,
    admin
  );

  // Minimal valid PNG and PDF buffers
  const pngBytes = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
  ]);
  const pdfBytes = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\n%%EOF\n', 'utf8');
  const spoofedScript = Buffer.from('<svg><script>alert(1)</script></svg>', 'utf8');

  // Spoofed/unsupported file rejected with 400
  assert.throws(
    () =>
      ledger.addEntryAttachment(
        entry.id,
        { filename: 'evil.jpg', buffer: spoofedScript },
        undefined,
        admin
      ),
    (err) => err instanceof LedgerError && err.status === 400
  );

  // Read-only Viewer blocked from uploading (403)
  assert.throws(
    () =>
      ledger.addEntryAttachment(
        entry.id,
        { filename: 'scan.png', buffer: pngBytes },
        undefined,
        viewer
      ),
    (err) => err instanceof LedgerError && err.status === 403
  );

  // Clerk CAN attach a PNG receipt, stored on disk under db.attachmentsDir (no BLOB in SQLite)
  const attCols = db.prepare('PRAGMA table_info(entry_attachments)').all().map((c) => c.name);
  assert.ok(attCols.includes('storage_key'));
  assert.ok(!attCols.includes('data'));

  const attPng = ledger.addEntryAttachment(
    entry.id,
    { filename: '../../secret/bunnings.png', buffer: pngBytes },
    undefined,
    clerk
  );
  assert.equal(attPng.filename, 'bunnings.png');
  assert.equal(attPng.mimeType, 'image/png');
  assert.equal(attPng.sizeBytes, pngBytes.length);
  assert.equal(attPng.uploadedByUsername, 'clerk_att');
  assert.equal(attPng.sha256.length, 64);
  const pngDiskPath = path.join(db.attachmentsDir, attPng.storageKey);
  assert.equal(fs.existsSync(pngDiskPath), true);

  // Admin attaches a PDF receipt + a duplicate copy of the same PNG (deduplicates on disk)
  const attPdf = ledger.addEntryAttachment(
    entry.id,
    { filename: 'invoice-42.pdf', buffer: pdfBytes },
    undefined,
    admin
  );
  assert.equal(attPdf.mimeType, 'application/pdf');
  const pdfDiskPath = path.join(db.attachmentsDir, attPdf.storageKey);
  assert.equal(fs.existsSync(pdfDiskPath), true);

  const attPngDup = ledger.addEntryAttachment(
    entry.id,
    { filename: 'bunnings-copy.png', buffer: pngBytes },
    undefined,
    admin
  );
  assert.equal(attPngDup.storageKey, attPng.storageKey);

  // Exact binary round-trip from disk
  const fetchedPdf = ledger.getEntryAttachment(attPdf.id);
  assert.equal(Buffer.compare(fetchedPdf.data, pdfBytes), 0);

  // Lightweight metadata included on listJournalEntries and getAccountLedger
  const listed = ledger.listJournalEntries().find((e) => e.id === entry.id);
  assert.equal(listed.attachments.length, 3);
  assert.equal(listed.attachments[0].data, undefined);

  const accReg = ledger.getAccountLedger(expense.id);
  assert.equal(accReg.entries[0].attachments.length, 3);

  // Maker-checker: Clerk CANNOT delete attachment (403)
  assert.throws(
    () => ledger.deleteEntryAttachment(attPng.id, clerk),
    (err) => err instanceof LedgerError && err.status === 403
  );

  // Period lock blocks removing attachments from locked-period entries (423)
  ledger.setPeriodLock(undefined, { lockThroughDate: '2026-05-31' }, admin);
  assert.throws(
    () => ledger.deleteEntryAttachment(attPng.id, admin),
    (err) => err instanceof LedgerError && err.status === 423
  );

  // Unlocking allows Admin to remove attachments; disk file stays while dup references it, then cleans up when last ref is deleted
  ledger.setPeriodLock(undefined, { lockThroughDate: '' }, admin);
  const removed = ledger.deleteEntryAttachment(attPng.id, admin);
  assert.equal(removed.deletedId, attPng.id);
  assert.equal(fs.existsSync(pngDiskPath), true); // still referenced by attPngDup

  ledger.deleteEntryAttachment(attPngDup.id, admin);
  assert.equal(fs.existsSync(pngDiskPath), false); // unreferenced -> cleaned up from disk
  assert.equal(fs.existsSync(pdfDiskPath), true); // PDF still present
  assert.equal(ledger.listJournalEntries().find((e) => e.id === entry.id).attachments.length, 1);
});
