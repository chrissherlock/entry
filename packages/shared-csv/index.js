/**
 * Shared strict CSV tokenizer.
 *
 * Owns CSV grammar, input safety and record diagnostics only. Callers retain
 * ownership of headers, field normalization and domain semantics.
 */
/**
 * Typed error raised when strict CSV tokenization rejects malformed or unsafe input.
 */
export class CsvParseError extends Error {
  /**
   * @param {string} message - Human-readable parse failure description.
   * @param {string} [code='CSV_INVALID'] - Stable machine-readable error code.
   * @param {Record<string, unknown>} [details={}] - Optional diagnostic metadata (line, offset, recordNumber, limits).
   */
  constructor(message, code = 'CSV_INVALID', details = {}) {
    super(message);
    this.name = 'CsvParseError';
    this.code = code;
    this.details = details;
  }
}

/**
 * Tokenize a UTF-8 CSV string into validated records with physical line ranges.
 *
 * @param {string} input - Raw CSV text to tokenize.
 * @param {{
 *   maxBytes?: number,
 *   delimiter?: string,
 *   requireConsistentColumns?: boolean,
 *   skipBlankRecords?: boolean,
 * }} [options={}] - Parser safety limits and grammar options.
 * @returns {Array<{ fields: string[], recordNumber: number, startLine: number, endLine: number }>} Parsed CSV records.
 * @throws {CsvParseError} When input is empty, oversized, contains a NUL byte, has invalid quoting, or has inconsistent columns.
 * @throws {TypeError} When `delimiter` is not a single non-quote, non-newline character.
 */
export function parseCsvRecords(input, {
  maxBytes = 5 * 1024 * 1024,
  delimiter = ',',
  requireConsistentColumns = true,
  skipBlankRecords = true,
} = {}) {
  if (typeof input !== 'string' || !input.trim()) {
    throw new CsvParseError('CSV content is required.', 'CSV_REQUIRED');
  }
  if (Buffer.byteLength(input, 'utf8') > maxBytes) {
    throw new CsvParseError(`CSV exceeds the ${maxBytes}-byte input limit.`, 'CSV_TOO_LARGE', { maxBytes });
  }
  if (input.includes('\0')) throw new CsvParseError('CSV contains a NUL byte.', 'CSV_NUL_BYTE');
  if (typeof delimiter !== 'string' || delimiter.length !== 1 || delimiter === '"' || delimiter === '\r' || delimiter === '\n') {
    throw new TypeError('CSV delimiter must be one non-quote, non-newline character.');
  }

  const source = input.replace(/^\uFEFF/, '');
  const records = [];
  let fields = [];
  let field = '';
  let quoted = false;
  let closedQuote = false;
  let line = 1;
  let recordStartLine = 1;
  let recordNumber = 0;

  const finishRecord = (endLine) => {
    fields.push(field);
    const blank = fields.every((value) => String(value).trim() === '');
    if (!(skipBlankRecords && blank)) {
      recordNumber += 1;
      records.push({ fields, recordNumber, startLine: recordStartLine, endLine });
    }
    fields = [];
    field = '';
    closedQuote = false;
    recordStartLine = endLine + 1;
  };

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
        if (ch === '\n') line += 1;
        else if (ch === '\r' && source[i + 1] !== '\n') line += 1;
      }
      continue;
    }

    if (closedQuote && ch !== delimiter && ch !== '\r' && ch !== '\n' && ch !== ' ' && ch !== '\t') {
      throw new CsvParseError('Unexpected character after a closing quote.', 'CSV_QUOTE_TRAILING_DATA', { line, offset: i, recordNumber: recordNumber + 1 });
    }
    if (ch === '"' && field.length === 0 && !closedQuote) {
      quoted = true;
    } else if (ch === '"') {
      throw new CsvParseError('Quote inside an unquoted field; quote the complete field and escape embedded quotes.', 'CSV_QUOTE_IN_UNQUOTED_FIELD', { line, offset: i, recordNumber: recordNumber + 1 });
    } else if (ch === delimiter) {
      fields.push(field);
      field = '';
      closedQuote = false;
    } else if (ch === '\n' || ch === '\r') {
      const endLine = line;
      if (ch === '\r' && source[i + 1] === '\n') i += 1;
      finishRecord(endLine);
      line += 1;
      recordStartLine = line;
    } else if (!closedQuote) {
      field += ch;
    }
  }

  if (quoted) throw new CsvParseError('CSV contains an unterminated quoted field.', 'CSV_UNTERMINATED_QUOTE', { line, recordNumber: recordNumber + 1 });
  if (field.length || fields.length) finishRecord(line);
  if (!records.length) throw new CsvParseError('CSV contains no records.', 'CSV_EMPTY');

  if (requireConsistentColumns && records.length > 1) {
    const expected = records[0].fields.length;
    for (const record of records.slice(1)) {
      if (record.fields.length !== expected) {
        throw new CsvParseError(
          `CSV record ${record.recordNumber} (physical line ${record.startLine}) has ${record.fields.length} columns; expected ${expected}.`,
          'CSV_COLUMN_COUNT_MISMATCH',
          { recordNumber: record.recordNumber, startLine: record.startLine, endLine: record.endLine, actual: record.fields.length, expected }
        );
      }
    }
  }
  return records;
}
