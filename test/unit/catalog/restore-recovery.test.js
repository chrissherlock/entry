import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createAndVerifyRestoreRecoverySnapshot,
  verifyRestoreRecoverySnapshot,
} from '../../../src/models/catalog/restore-recovery.js';

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-recovery-test-'));
  const targetRoot = path.join(root, 'targets');
  const recoveryRoot = path.join(root, 'backups', 'restore-recovery', 'operation-1');
  const books = path.join(targetRoot, 'books.db');
  const wal = books + '-wal';
  const attachments = path.join(targetRoot, 'attachments');
  fs.mkdirSync(attachments, { recursive: true, mode: 0o700 });
  fs.writeFileSync(books, 'books-before');
  fs.writeFileSync(wal, 'books-wal-before');
  fs.mkdirSync(path.join(attachments, 'receipts', 'nested'), { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(attachments, 'receipts', 'nested', 'receipt.bin'), 'receipt-before');
  fs.mkdirSync(path.join(attachments, 'empty-directory'), { mode: 0o700 });
  const plan = {
    operation: 'overwrite_same_tenant',
    operationId: 'restore-operation-1',
    target: { generationId: 'generation-1', erpGuid: 'erp-guid-1' },
    metadata: { before: { id: 7, name: 'Before restore', isArchived: false } },
    recovery: { rootPath: recoveryRoot },
    recoveryDestinations: [
      { kind: 'file', targetPath: books, recoveryPath: path.join(recoveryRoot, 'db', 'books.db'), optional: false },
      { kind: 'file', targetPath: wal, recoveryPath: path.join(recoveryRoot, 'db', 'books.db-wal'), optional: true },
      { kind: 'file', targetPath: books + '-shm', recoveryPath: path.join(recoveryRoot, 'db', 'books.db-shm'), optional: true },
      { kind: 'directory', targetPath: attachments, recoveryPath: path.join(recoveryRoot, 'attachments'), optional: true },
      { kind: 'metadata', targetPath: 'catalog-system:7', recoveryPath: path.join(recoveryRoot, 'catalog-system-metadata.json'), optional: false },
    ],
  };
  return { root, targetRoot, recoveryRoot, books, wal, attachments, plan };
}

test('recovery snapshot captures all present targets, absent sidecars, nested and empty attachment directories, and metadata', () => {
  const state = fixture();
  try {
    const snapshot = createAndVerifyRestoreRecoverySnapshot({ plan: state.plan });
    assert.equal(snapshot.manifest.records.length, 5);
    assert.equal(snapshot.manifest.records.find((item) => item.targetPath === state.books).state, 'present');
    assert.equal(snapshot.manifest.records.find((item) => item.targetPath === state.books + '-shm').state, 'absent');
    const attachmentRecord = snapshot.manifest.records.find((item) => item.kind === 'directory');
    assert.ok(attachmentRecord.entries.some((item) => item.relativePath === 'receipts/nested/receipt.bin'));
    assert.ok(attachmentRecord.entries.some((item) => item.kind === 'directory' && item.relativePath === 'empty-directory'));
    const metadata = JSON.parse(fs.readFileSync(path.join(state.recoveryRoot, 'catalog-system-metadata.json'), 'utf8'));
    assert.deepEqual(metadata, state.plan.metadata.before);
    assert.equal(verifyRestoreRecoverySnapshot(snapshot).verified, true);
  } finally {
    fs.rmSync(state.root, { recursive: true, force: true });
  }
});

test('recovery verifier rejects missing and extra snapshot objects and digest mismatches', () => {
  const state = fixture();
  try {
    const missing = createAndVerifyRestoreRecoverySnapshot({ plan: state.plan });
    const booksCopy = missing.manifest.records.find((item) => item.targetPath === state.books).recoveryPath;
    fs.unlinkSync(booksCopy);
    assert.throws(() => verifyRestoreRecoverySnapshot(missing), /missing an expected object/);
    fs.rmSync(state.recoveryRoot, { recursive: true, force: true });

    const extra = createAndVerifyRestoreRecoverySnapshot({ plan: state.plan });
    fs.writeFileSync(path.join(state.recoveryRoot, 'unexpected.bin'), 'extra', { mode: 0o600 });
    assert.throws(() => verifyRestoreRecoverySnapshot(extra), /unexpected object/);
    fs.rmSync(state.recoveryRoot, { recursive: true, force: true });

    const mismatch = createAndVerifyRestoreRecoverySnapshot({ plan: state.plan });
    const copiedBooks = mismatch.manifest.records.find((item) => item.targetPath === state.books).recoveryPath;
    fs.writeFileSync(copiedBooks, 'tampered');
    assert.throws(() => verifyRestoreRecoverySnapshot(mismatch), /digest or size mismatch/);
  } finally {
    fs.rmSync(state.root, { recursive: true, force: true });
  }
});

test('snapshot failure rejects symlinks and leaves every target byte unchanged', () => {
  const state = fixture();
  const outside = path.join(state.root, 'outside.bin');
  fs.writeFileSync(outside, 'outside');
  const symlink = path.join(state.attachments, 'unsafe-link');
  fs.symlinkSync(outside, symlink);
  const before = {
    books: fs.readFileSync(state.books),
    wal: fs.readFileSync(state.wal),
    receipt: fs.readFileSync(path.join(state.attachments, 'receipts', 'nested', 'receipt.bin')),
  };
  try {
    assert.throws(
      () => createAndVerifyRestoreRecoverySnapshot({ plan: state.plan }),
      /symbolic link/,
    );
    assert.deepEqual(fs.readFileSync(state.books), before.books);
    assert.deepEqual(fs.readFileSync(state.wal), before.wal);
    assert.deepEqual(fs.readFileSync(path.join(state.attachments, 'receipts', 'nested', 'receipt.bin')), before.receipt);
    assert.equal(fs.existsSync(state.recoveryRoot), false, 'failed invocation must clean only its own incomplete recovery root');
  } finally {
    fs.rmSync(state.root, { recursive: true, force: true });
  }
});

test('snapshot refuses a pre-existing recovery root without adopting or deleting it', () => {
  const state = fixture();
  fs.mkdirSync(state.recoveryRoot, { recursive: true, mode: 0o700 });
  const sentinel = path.join(state.recoveryRoot, 'unowned.txt');
  fs.writeFileSync(sentinel, 'unowned');
  try {
    assert.throws(() => createAndVerifyRestoreRecoverySnapshot({ plan: state.plan }), /already exists/);
    assert.equal(fs.readFileSync(sentinel, 'utf8'), 'unowned');
    assert.equal(fs.readFileSync(state.books, 'utf8'), 'books-before');
  } finally {
    fs.rmSync(state.root, { recursive: true, force: true });
  }
});
