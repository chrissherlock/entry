/**
 * Extended Bank Statement Parsers (QIF & SWIFT MT940) and Deterministic
 * Overlap Fingerprinting (`src/models/ledger/statement-parsers.js`).
 *
 * Zero-dependency parsers that normalize QIF and MT940 statements into the same
 * `{ date, description, amountCents, reference, fingerprint }` shape used by
 * `src/models/ledger/reconciliation.js`.
 */

import crypto from 'node:crypto';

/**
 * Compute a deterministic SHA-256 fingerprint for a bank statement line so
 * overlapping date ranges never create duplicate imported lines.
 */
export function computeStatementLineFingerprint({
  accountId = 0,
  date = '',
  amountCents = 0,
  description = '',
  sequence = 0,
}) {
  const normDesc = String(description || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
  const key = `${Number(accountId)}|${String(date).slice(0, 10)}|${Math.round(Number(amountCents || 0))}|${normDesc}|${Number(sequence || 0)}`;
  return crypto.createHash('sha256').update(key).digest('hex');
}

/**
 * Attach deterministic fingerprints (counting identical intra-day occurrences via sequence)
 * and filter out any lines whose fingerprint already exists in `existingFingerprints`.
 */
export function deduplicateStatementLines(accountId, lines = [], existingFingerprints = new Set()) {
  const known = existingFingerprints instanceof Set ? existingFingerprints : new Set(existingFingerprints);
  const occurrenceCounter = new Map();
  const unique = [];
  const duplicates = [];

  for (const line of lines) {
    const baseKey = `${String(line.date || '').slice(0, 10)}|${Math.round(Number(line.amountCents || 0))}|${String(line.description || '').trim().toLowerCase().replace(/\s+/g, ' ')}`;
    const seq = (occurrenceCounter.get(baseKey) || 0) + 1;
    occurrenceCounter.set(baseKey, seq);

    const fingerprint = computeStatementLineFingerprint({
      accountId,
      date: line.date,
      amountCents: line.amountCents,
      description: line.description,
      sequence: seq,
    });
    const annotated = { ...line, fingerprint, sequence: seq };
    if (known.has(fingerprint)) {
      duplicates.push(annotated);
    } else {
      known.add(fingerprint);
      unique.push(annotated);
    }
  }

  return {
    unique,
    duplicates,
    duplicateCount: duplicates.length,
    importedCount: unique.length,
  };
}

function parseQifDate(raw, dateFormat = 'DMY') {
  const s = String(raw || '').trim().replace(/'/g, '/');
  const iso = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (iso) {
    return `${iso[1]}-${iso[2].padStart(2, '0')}-${iso[3].padStart(2, '0')}`;
  }
  const m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/);
  if (!m) return null;
  let y = Number(m[3]);
  if (y < 100) y += y >= 70 ? 1900 : 2000;
  const a = Number(m[1]);
  const b = Number(m[2]);
  const [day, month] = dateFormat === 'MDY' ? [b, a] : [a, b];
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return `${String(y).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * Parse a Quicken Interchange Format (QIF) bank/credit-card statement.
 */
export function parseQifStatement(content, { dateFormat = 'DMY', accountId = 0 } = {}) {
  const text = String(content || '');
  const lines = text.split(/\r?\n/);
  const records = [];
  let cur = null;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('!Type:')) continue;
    if (line === '^') {
      if (cur && cur.date && cur.amountCents !== null) {
        const desc = [cur.payee, cur.memo].filter(Boolean).join(' — ') || 'QIF Transaction';
        records.push({
          date: cur.date,
          amountCents: cur.amountCents,
          description: desc,
          reference: cur.reference || '',
        });
      }
      cur = null;
      continue;
    }
    if (!cur) cur = { date: null, amountCents: null, payee: '', memo: '', reference: '' };
    const code = line[0];
    const val = line.slice(1).trim();
    if (code === 'D') cur.date = parseQifDate(val, dateFormat);
    else if (code === 'T' || code === 'U') {
      const cleaned = val.replace(/,/g, '');
      const num = Number(cleaned);
      if (Number.isFinite(num)) cur.amountCents = Math.round(num * 100);
    } else if (code === 'P') cur.payee = val;
    else if (code === 'M') cur.memo = val;
    else if (code === 'N') cur.reference = val;
  }

  return deduplicateStatementLines(accountId, records).unique;
}

/**
 * Parse a SWIFT MT940 bank statement (:61: transaction lines + optional :86: narration).
 */
export function parseMt940Statement(content, { accountId = 0 } = {}) {
  const text = String(content || '');
  const rawLines = text.split(/\r?\n/);
  const records = [];
  let pending = null;

  const flush = () => {
    if (pending) {
      records.push(pending);
      pending = null;
    }
  };

  for (const rawLine of rawLines) {
    const line = rawLine.trim();
    if (line.startsWith(':61:')) {
      flush();
      const body = line.slice(4);
      // Format: YYMMDD[MMDD](C|D|RC|RD)<amount>N<type><ref>
      const m = body.match(/^(\d{2})(\d{2})(\d{2})(?:\d{4})?(R?[CD])([0-9]+[,.][0-9]{0,2})([A-Z0-9]*)/i);
      if (!m) continue;
      const year = 2000 + Number(m[1]);
      const date = `${year}-${m[2]}-${m[3]}`;
      const dc = m[4].toUpperCase();
      const amtNum = Number(m[5].replace(',', '.'));
      if (!Number.isFinite(amtNum)) continue;
      const sign = dc === 'D' || dc === 'RD' ? -1 : 1;
      pending = {
        date,
        amountCents: sign * Math.round(amtNum * 100),
        description: m[6] ? `MT940 ${m[6]}` : 'MT940 Transaction',
        reference: m[6] || '',
      };
    } else if (line.startsWith(':86:') && pending) {
      pending.description = line.slice(4).trim() || pending.description;
    } else if (line.startsWith(':') && !line.startsWith(':86:')) {
      flush();
    } else if (pending && line && !line.startsWith('-')) {
      pending.description = `${pending.description} ${line}`.trim();
    }
  }
  flush();

  return deduplicateStatementLines(accountId, records).unique;
}

export function detectStatementFormat(content) {
  const trimmed = String(content || '').trim();
  if (/^!Type:/im.test(trimmed)) return 'QIF';
  if (/^:20:/m.test(trimmed) || /^:61:/m.test(trimmed)) return 'MT940';
  if (/<OFX>|<STMTTRN>/i.test(trimmed)) return 'OFX';
  return 'CSV';
}
