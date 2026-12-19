export class TreasuryStatementCsvError extends Error {
  constructor(message, code = 'INVALID_STATEMENT_CSV', details = null) {
    super(message);
    this.name = 'TreasuryStatementCsvError';
    this.code = code;
    this.details = details;
  }
}

/**
 * Parse the documented Treasury CSV interchange format. Supports quoted
 * commas, escaped quotes and embedded newlines; rejects ambiguous CSV syntax.
 */
export function parseTreasuryStatementCsv(input) {
  if (typeof input !== 'string' || !input.trim()) {
    throw new TreasuryStatementCsvError('Statement CSV content is required.', 'STATEMENT_CSV_REQUIRED');
  }
  if (Buffer.byteLength(input, 'utf8') > 5 * 1024 * 1024) {
    throw new TreasuryStatementCsvError('Statement CSV exceeds the 5 MiB import limit.', 'STATEMENT_CSV_TOO_LARGE');
  }
  if (input.includes('\0')) {
    throw new TreasuryStatementCsvError('Statement CSV contains a NUL byte.', 'INVALID_STATEMENT_CSV');
  }

  const source = input.replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  let closedQuote = false;

  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    if (quoted) {
      if (ch === '"') {
        if (source[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          quoted = false;
          closedQuote = true;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (closedQuote && ch !== ',' && ch !== '\r' && ch !== '\n' && ch !== ' ' && ch !== '\t') {
      throw new TreasuryStatementCsvError('Unexpected character after a closing quote.', 'INVALID_STATEMENT_CSV', { offset: i });
    }
    if (ch === '"' && field.length === 0 && !closedQuote) {
      quoted = true;
    } else if (ch === '"') {
      throw new TreasuryStatementCsvError('Quote characters inside unquoted fields must be escaped by quoting the entire field.', 'INVALID_STATEMENT_CSV', { offset: i });
    } else if (ch === ',') {
      row.push(field);
      field = '';
      closedQuote = false;
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && source[i + 1] === '\n') i += 1;
      row.push(field);
      if (row.some((value) => String(value).trim() !== '')) rows.push(row);
      row = [];
      field = '';
      closedQuote = false;
    } else if (!closedQuote) {
      field += ch;
    }
  }

  if (quoted) {
    throw new TreasuryStatementCsvError('Statement CSV contains an unterminated quoted field.', 'INVALID_STATEMENT_CSV');
  }
  if (field.length || row.length) {
    row.push(field);
    if (row.some((value) => String(value).trim() !== '')) rows.push(row);
  }
  if (rows.length < 2) {
    throw new TreasuryStatementCsvError('Statement CSV must contain a header and at least one data row.', 'STATEMENT_CSV_EMPTY');
  }

  const headers = rows[0].map((value) => String(value).trim().toLowerCase());
  const required = ['external_ref', 'posted_date', 'value_date', 'amount_cents', 'currency', 'txn_type'];
  const optional = ['counterparty_name', 'description'];
  if (new Set(headers).size !== headers.length || required.some((name) => !headers.includes(name)) ||
      headers.some((name) => !required.includes(name) && !optional.includes(name))) {
    throw new TreasuryStatementCsvError(
      `CSV headers must contain exactly the required fields (${required.join(', ')}) and optional fields (${optional.join(', ')}).`,
      'STATEMENT_CSV_HEADERS_INVALID',
      { headers }
    );
  }

  const data = [];
  for (let index = 1; index < rows.length; index += 1) {
    if (rows[index].length !== headers.length) {
      throw new TreasuryStatementCsvError(`CSV row ${index + 1} has ${rows[index].length} columns; expected ${headers.length}.`, 'STATEMENT_CSV_ROW_INVALID', { rowNumber: index + 1 });
    }
    const item = Object.fromEntries(headers.map((header, col) => [header, rows[index][col]]));
    data.push({
      lineNumber: index + 1,
      externalRef: String(item.external_ref || '').trim(),
      postedDate: String(item.posted_date || '').trim(),
      valueDate: String(item.value_date || '').trim(),
      amountCents: String(item.amount_cents || '').trim(),
      currency: String(item.currency || '').trim().toUpperCase(),
      txnType: String(item.txn_type || '').trim().toUpperCase(),
      counterpartyName: String(item.counterparty_name || '').trim(),
      description: String(item.description || '').trim(),
      rawRecord: Object.fromEntries(headers.map((header, col) => [header, rows[index][col]])),
    });
  }
  return data;
}
