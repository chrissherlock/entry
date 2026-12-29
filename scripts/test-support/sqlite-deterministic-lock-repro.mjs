import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { DatabaseSync } from 'node:sqlite';

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-sqlite-lock-repro-'));
const databasePath = path.join(directory, 'repro.db');
const workerSource = `
  const { parentPort, workerData } = require('node:worker_threads');
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(workerData.databasePath);
  db.exec('PRAGMA busy_timeout = 5000');
  parentPort.postMessage({ type: 'ready' });
  parentPort.on('message', (message) => {
    if (message.type === 'hold-write') {
      try {
        db.exec('BEGIN IMMEDIATE');
        db.prepare('UPDATE probe SET value = value + 1 WHERE id = 1').run();
        parentPort.postMessage({ type: 'write-held' });
      } catch (error) {
        parentPort.postMessage({
          type: 'worker-error',
          message: error.message,
          code: error.code,
          errcode: error.errcode ?? null,
        });
      }
    } else if (message.type === 'commit') {
      try {
        db.exec('COMMIT');
        parentPort.postMessage({ type: 'committed' });
      } catch (error) {
        parentPort.postMessage({ type: 'worker-error', message: error.message, code: error.code });
      }
    } else if (message.type === 'commit-after-delay') {
      setTimeout(() => {
        try {
          db.exec('COMMIT');
          parentPort.postMessage({ type: 'committed' });
        } catch (error) {
          parentPort.postMessage({ type: 'worker-error', message: error.message, code: error.code });
        }
      }, message.delayMs);
    } else if (message.type === 'close') {
      db.close();
      parentPort.postMessage({ type: 'closed' });
    }
  });
`;

const worker = new Worker(workerSource, {
  eval: true,
  workerData: { databasePath },
});
const messages = [];
const waiters = [];
worker.on('message', (message) => {
  const index = waiters.findIndex((waiter) => waiter.type === message.type);
  if (index >= 0) waiters.splice(index, 1)[0].resolve(message);
  else messages.push(message);
});
worker.on('error', (error) => {
  for (const waiter of waiters.splice(0)) waiter.reject(error);
});

function waitFor(type) {
  const index = messages.findIndex((message) => message.type === type);
  if (index >= 0) return Promise.resolve(messages.splice(index, 1)[0]);
  return new Promise((resolve, reject) => waiters.push({ type, resolve, reject }));
}

function send(type, extra = {}) {
  worker.postMessage({ type, ...extra });
}

let db;
let iterator;
try {
  db = new DatabaseSync(databasePath);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec('CREATE TABLE probe (id INTEGER PRIMARY KEY, value INTEGER NOT NULL)');
  db.prepare('INSERT INTO probe (id, value) VALUES (1, 0)').run();

  const runtime = {
    node: process.version,
    sqlite: db.prepare('SELECT sqlite_version() AS version').get().version,
    journalMode: db.prepare('PRAGMA journal_mode').get().journal_mode,
    busyTimeout: db.prepare('PRAGMA busy_timeout').get().timeout,
  };
  console.log('[runtime]', JSON.stringify(runtime));
  await waitFor('ready');

  // Case 1: an ordinary writer conflict must wait for the busy timeout handler.
  send('hold-write');
  await waitFor('write-held');
  send('commit-after-delay', { delayMs: 200 });
  const ordinaryStarted = performance.now();
  db.exec('BEGIN IMMEDIATE');
  const ordinaryWaitMs = performance.now() - ordinaryStarted;
  db.exec('ROLLBACK');
  await waitFor('committed');
  assert.ok(ordinaryWaitMs >= 100, `Expected to wait for competing writer; waited ${ordinaryWaitMs.toFixed(1)}ms`);
  assert.ok(ordinaryWaitMs < 5000, `Expected competing writer to clear within busy timeout; waited ${ordinaryWaitMs.toFixed(1)}ms`);
  console.log('[PASS] ordinary writer contention waited and then succeeded:', ordinaryWaitMs.toFixed(1), 'ms');

  // Case 2: retain a read cursor, then make another connection hold the WAL writer lock.
  iterator = db.prepare('SELECT id, value FROM probe').iterate();
  const firstRow = iterator.next();
  assert.equal(firstRow.done, false);
  assert.equal(db.isTransaction, false, 'Node isTransaction should demonstrate its limited visibility here');

  send('hold-write');
  await waitFor('write-held');

  let busyError;
  const busyStarted = performance.now();
  try {
    db.exec('BEGIN IMMEDIATE');
  } catch (error) {
    busyError = error;
  }
  const busyElapsedMs = performance.now() - busyStarted;
  assert.ok(busyError, 'Expected BEGIN IMMEDIATE to fail while read cursor and competing writer are held');
  assert.equal(busyError.errcode, 5, `Expected extended SQLITE_BUSY=5, got ${busyError.errcode} (${busyError.code})`);
  assert.ok(busyElapsedMs < 1000, `Expected early SQLITE_BUSY, got ${busyElapsedMs.toFixed(1)}ms`);
  console.log('[PASS] retained read cursor produced early SQLITE_BUSY:', JSON.stringify({
    code: busyError.code,
    errcode: busyError.errcode,
    elapsedMs: Number(busyElapsedMs.toFixed(1)),
    isTransaction: db.isTransaction,
  }));

  send('commit');
  await waitFor('committed');
  iterator.return();
  iterator = null;

  // Case 3: after closing the cursor and ending the competing write, BEGIN IMMEDIATE works.
  db.exec('BEGIN IMMEDIATE');
  db.exec('ROLLBACK');
  console.log('[PASS] closing the cursor cleared the condition; BEGIN IMMEDIATE succeeded');
} finally {
  try { iterator?.return(); } catch {}
  try { db?.close(); } catch {}
  try {
    send('close');
    await waitFor('closed');
  } catch {}
  await worker.terminate();
  fs.rmSync(directory, { recursive: true, force: true });
}
