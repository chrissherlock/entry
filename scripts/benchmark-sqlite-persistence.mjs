#!/usr/bin/env node
/**
 * Repeatable single-tenant SQLite persistence envelope benchmark for Entry.ERP (#926, ADR-0026).
 *
 * Measures on the active Node.js runtime:
 *  1. Database size and indexed aggregation query latency at 1k, 10k, and 50k balanced journal lines.
 *  2. Concurrent writer throughput and p95 latency (1, 4, and 8 concurrent workers in WAL mode).
 *  3. Online backup (`VACUUM INTO`) and restore (copy + `PRAGMA integrity_check`) wall-clock time.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { Worker } from 'node:worker_threads';
import { DatabaseSync } from 'node:sqlite';

const WORKER_SCRIPT = `
import { parentPort, workerData } from 'node:worker_threads';
import { performance } from 'node:perf_hooks';
import { DatabaseSync } from 'node:sqlite';

const { dbPath, workerId, txCount } = workerData;
const db = new DatabaseSync(dbPath);
db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA busy_timeout = 5000;');
const insertEntry = db.prepare('INSERT INTO journal_entries (entry_date, description, created_by) VALUES (?, ?, ?)');
const insertLine = db.prepare('INSERT INTO journal_lines (entry_id, account_code, debit_cents, credit_cents) VALUES (?, ?, ?, ?)');

const latencies = [];
for (let i = 0; i < txCount; i += 1) {
  const t0 = performance.now();
  db.exec('BEGIN IMMEDIATE');
  try {
    const res = insertEntry.run('2026-12-27', 'bench-' + workerId + '-' + i, 'worker-' + workerId);
    const id = Number(res.lastInsertRowid);
    insertLine.run(id, '1000', 10000, 0);
    insertLine.run(id, '4000', 0, 10000);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  latencies.push(performance.now() - t0);
}
db.close();
parentPort.postMessage({ latencies });
`;

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[idx];
}

function initSchema(db) {
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;

    CREATE TABLE journal_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entry_date TEXT NOT NULL,
      description TEXT NOT NULL,
      created_by TEXT NOT NULL
    );

    CREATE TABLE journal_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entry_id INTEGER NOT NULL REFERENCES journal_entries(id),
      account_code TEXT NOT NULL,
      debit_cents INTEGER NOT NULL CHECK (debit_cents >= 0),
      credit_cents INTEGER NOT NULL CHECK (credit_cents >= 0)
    );

    CREATE INDEX idx_journal_lines_account ON journal_lines(account_code);
    CREATE INDEX idx_journal_lines_entry ON journal_lines(entry_id);
  `);
}

function seedLines(db, targetLines) {
  const pairCount = Math.floor(targetLines / 2);
  const insertEntry = db.prepare('INSERT INTO journal_entries (entry_date, description, created_by) VALUES (?, ?, ?)');
  const insertLine = db.prepare('INSERT INTO journal_lines (entry_id, account_code, debit_cents, credit_cents) VALUES (?, ?, ?, ?)');
  const accounts = ['1000', '1200', '2000', '4000', '5100', '5200'];

  const t0 = performance.now();
  db.exec('BEGIN IMMEDIATE');
  for (let i = 0; i < pairCount; i += 1) {
    const res = insertEntry.run('2026-12-27', `Seed entry #${i}`, 'bench');
    const id = Number(res.lastInsertRowid);
    const drAcc = accounts[i % 3];
    const crAcc = accounts[3 + (i % 3)];
    const amt = 1000 + (i % 5000);
    insertLine.run(id, drAcc, amt, 0);
    insertLine.run(id, crAcc, 0, amt);
  }
  db.exec('COMMIT');
  return performance.now() - t0;
}

function measureScale(tmpDir, targetLines) {
  const dbPath = path.join(tmpDir, `scale-${targetLines}.db`);
  const db = new DatabaseSync(dbPath);
  initSchema(db);
  const seedMs = seedLines(db, targetLines);
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');

  const tbStmt = db.prepare(`
    SELECT account_code, SUM(debit_cents) AS dr, SUM(credit_cents) AS cr
    FROM journal_lines
    GROUP BY account_code
    ORDER BY account_code
  `);
  const tQ0 = performance.now();
  const rows = tbStmt.all();
  const trialBalanceMs = performance.now() - tQ0;

  const totalDr = rows.reduce((s, r) => s + Number(r.dr), 0);
  const totalCr = rows.reduce((s, r) => s + Number(r.cr), 0);
  if (totalDr !== totalCr) {
    throw new Error(`Unbalanced trial balance: dr=${totalDr} cr=${totalCr}`);
  }

  let backupMs = null;
  let restoreMs = null;
  if (targetLines === 50000) {
    const backupPath = path.join(tmpDir, 'backup-50000.db');
    const restorePath = path.join(tmpDir, 'restore-50000.db');

    const tB0 = performance.now();
    db.exec(`VACUUM INTO '${backupPath.replace(/'/g, "''")}'`);
    backupMs = performance.now() - tB0;

    const tR0 = performance.now();
    fs.copyFileSync(backupPath, restorePath);
    const restored = new DatabaseSync(restorePath);
    const check = restored.prepare('PRAGMA integrity_check').get();
    restored.close();
    if (check.integrity_check !== 'ok') {
      throw new Error(`Restored DB failed integrity_check: ${check.integrity_check}`);
    }
    restoreMs = performance.now() - tR0;
  }

  db.close();
  const sizeBytes = fs.statSync(dbPath).size;
  return {
    lines: targetLines,
    sizeMB: Number((sizeBytes / (1024 * 1024)).toFixed(2)),
    seedMs: Number(seedMs.toFixed(1)),
    trialBalanceMs: Number(trialBalanceMs.toFixed(2)),
    backupMs: backupMs !== null ? Number(backupMs.toFixed(1)) : null,
    restoreMs: restoreMs !== null ? Number(restoreMs.toFixed(1)) : null
  };
}

async function measureConcurrency(tmpDir, workerCount, txPerWorker) {
  const dbPath = path.join(tmpDir, `conc-${workerCount}.db`);
  const db = new DatabaseSync(dbPath);
  initSchema(db);
  db.close();

  const t0 = performance.now();
  const results = await Promise.all(
    Array.from({ length: workerCount }, (_, idx) => new Promise((resolve, reject) => {
      const worker = new Worker(WORKER_SCRIPT, {
        eval: true,
        workerData: { dbPath, workerId: idx + 1, txCount: txPerWorker }
      });
      worker.on('message', resolve);
      worker.on('error', reject);
    }))
  );
  const totalMs = performance.now() - t0;
  const allLatencies = results.flatMap(r => r.latencies).sort((a, b) => a - b);
  const totalTx = workerCount * txPerWorker;

  return {
    workers: workerCount,
    totalTx,
    totalMs: Number(totalMs.toFixed(1)),
    txPerSec: Number(((totalTx / totalMs) * 1000).toFixed(1)),
    p50Ms: Number(percentile(allLatencies, 50).toFixed(2)),
    p95Ms: Number(percentile(allLatencies, 95).toFixed(2)),
    maxMs: Number(allLatencies[allLatencies.length - 1].toFixed(2))
  };
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-sqlite-bench-'));
  try {
    const hardware = {
      nodeVersion: process.version,
      platform: `${process.platform}/${process.arch}`,
      cpuModel: os.cpus()[0]?.model || 'unknown',
      cpuCores: os.cpus().length,
      memoryGB: Number((os.totalmem() / (1024 ** 3)).toFixed(1))
    };

    const scales = [1000, 10000, 50000].map(n => measureScale(tmpDir, n));
    const concurrency = [];
    for (const workers of [1, 4, 8]) {
      concurrency.push(await measureConcurrency(tmpDir, workers, 40));
    }

    const report = { timestamp: new Date().toISOString(), hardware, scales, concurrency };
    if (process.argv.includes('--json')) {
      console.log(JSON.stringify(report, null, 2));
      return;
    }

    console.log(`Runtime: Node ${hardware.nodeVersion} · ${hardware.platform} · ${hardware.cpuModel} (${hardware.cpuCores} cores, ${hardware.memoryGB} GB RAM)`);
    console.log('\nScale & Backup/Restore Envelope:');
    console.table(scales);
    console.log('\nConcurrent Writers Envelope (WAL + synchronous=FULL + busy_timeout=5000ms):');
    console.table(concurrency);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
