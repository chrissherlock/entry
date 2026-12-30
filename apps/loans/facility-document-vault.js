/**
 * Loan SHA-256 Facility Document Vault (#922).
 *
 * Owns `loan_documents`.
 */

import { HttpError } from '../../packages/shared-runtime/index.js';

import crypto from 'node:crypto';
export function ensureLoanDocumentSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS loan_documents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      facility_id INTEGER NOT NULL,
      doc_type TEXT NOT NULL DEFAULT 'FACILITY_DEED',
      filename TEXT NOT NULL,
      mime_type TEXT NOT NULL DEFAULT 'application/pdf',
      size_bytes INTEGER NOT NULL DEFAULT 0,
      sha256_hash TEXT NOT NULL,
      uploaded_by TEXT NOT NULL DEFAULT 'system',
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
  `);
}

export function attachLoanDocument(
  db,
  facilityId,
  { docType = 'FACILITY_DEED', filename, mimeType = 'application/pdf', contentBase64 = '', sha256Hash = null, sizeBytes = 0, uploadedBy = 'system', notes = '' } = {}
) {
  ensureLoanDocumentSchema(db);
  const fid = Number(facilityId);
  const cleanName = String(filename || '').trim();
  if (!cleanName) throw new HttpError('filename is required.', 400);
  const buf = Buffer.from(String(contentBase64 || cleanName), 'utf8');
  const digest = sha256Hash ? String(sha256Hash).trim() : crypto.createHash('sha256').update(buf).digest('hex');
  const now = new Date().toISOString();
  const res = db
    .prepare(
      `INSERT INTO loan_documents (facility_id, doc_type, filename, mime_type, size_bytes, sha256_hash, uploaded_by, notes, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(fid, String(docType).toUpperCase(), cleanName, String(mimeType), Number(sizeBytes || buf.length), digest, String(uploadedBy), String(notes), now);

  return {
    id: Number(res.lastInsertRowid),
    facilityId: fid,
    docType: String(docType).toUpperCase(),
    filename: cleanName,
    sha256Hash: digest,
    uploadedBy: String(uploadedBy),
    createdAt: now,
  };
}

export function listLoanDocuments(db, facilityId) {
  ensureLoanDocumentSchema(db);
  return db
    .prepare('SELECT * FROM loan_documents WHERE facility_id = ? ORDER BY id DESC')
    .all(Number(facilityId))
    .map((r) => ({
      id: Number(r.id),
      facilityId: Number(r.facility_id),
      docType: r.doc_type,
      filename: r.filename,
      sha256Hash: r.sha256_hash,
      uploadedBy: r.uploaded_by,
      createdAt: r.created_at,
    }));
}
