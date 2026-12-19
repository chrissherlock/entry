import { CsvParseError, parseCsvRecords } from '../../packages/shared-csv/index.js';

export class TreasuryStatementCsvError extends Error {
  constructor(message, code = 'INVALID_STATEMENT_CSV', details = null) {
    super(message);
    this.name = 'TreasuryStatementCsvError';
    this.code = code;
    this.details = details;
  }
}

/**
 * Treasury-specific schema and normalization adapter over the shared CSV
 * tokenizer. Financial/date/currency validation remains in Treasury service.
 */
export function parseTreasuryStatementCsv(input) {
  let records;
  try {
    records = parseCsvRecords(input, { maxBytes: 5 * 1024 * 1024 });
  } catch (error) {
    if (error instanceof CsvParseError) {
      const code = error.code === 'CSV_TOO_LARGE' ? 'STATEMENT_CSV_TOO_LARGE'
        : error.code === 'CSV_REQUIRED' || error.code === 'CSV_EMPTY' ? 'STATEMENT_CSV_EMPTY'
          : 'INVALID_STATEMENT_CSV';
      throw new TreasuryStatementCsvError(error.message, code, error.details);
    }
    throw error;
  }

  if (records.length < 2) {
    throw new TreasuryStatementCsvError('Statement CSV must contain a header and at least one data row.', 'STATEMENT_CSV_EMPTY');
  }

  const headers = records[0].fields.map((value) => String(value).trim().toLowerCase());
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

  return records.slice(1).map((record) => {
    const item = Object.fromEntries(headers.map((header, col) => [header, record.fields[col]]));
    return {
      lineNumber: record.startLine,
      recordNumber: record.recordNumber,
      externalRef: String(item.external_ref || '').trim(),
      postedDate: String(item.posted_date || '').trim(),
      valueDate: String(item.value_date || '').trim(),
      amountCents: String(item.amount_cents || '').trim(),
      currency: String(item.currency || '').trim().toUpperCase(),
      txnType: String(item.txn_type || '').trim().toUpperCase(),
      counterpartyName: String(item.counterparty_name || '').trim(),
      description: String(item.description || '').trim(),
      rawRecord: Object.fromEntries(headers.map((header, col) => [header, record.fields[col]])),
    };
  });
}
