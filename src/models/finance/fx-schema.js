/**
 * Standalone SQLite DDL and ISO-4217 seed data for the multi-currency
 * registry and exchange rate store (kept dependency-free to avoid module
 * cycles with `db.js` and `ledger.js`).
 */

export const ISO_4217_CURRENCIES = Object.freeze([
  { code: 'AUD', name: 'Australian Dollar', symbol: 'A$', minorUnits: 2 },
  { code: 'USD', name: 'US Dollar', symbol: '$', minorUnits: 2 },
  { code: 'EUR', name: 'Euro', symbol: '€', minorUnits: 2 },
  { code: 'GBP', name: 'British Pound', symbol: '£', minorUnits: 2 },
  { code: 'NZD', name: 'New Zealand Dollar', symbol: 'NZ$', minorUnits: 2 },
  { code: 'CAD', name: 'Canadian Dollar', symbol: 'C$', minorUnits: 2 },
  { code: 'SGD', name: 'Singapore Dollar', symbol: 'S$', minorUnits: 2 },
  { code: 'CHF', name: 'Swiss Franc', symbol: 'CHF', minorUnits: 2 },
  { code: 'HKD', name: 'Hong Kong Dollar', symbol: 'HK$', minorUnits: 2 },
  { code: 'CNY', name: 'Chinese Yuan', symbol: '¥', minorUnits: 2 },
  { code: 'JPY', name: 'Japanese Yen', symbol: '¥', minorUnits: 0 },
  { code: 'KRW', name: 'South Korean Won', symbol: '₩', minorUnits: 0 },
  { code: 'VND', name: 'Vietnamese Dong', symbol: '₫', minorUnits: 0 },
  { code: 'INR', name: 'Indian Rupee', symbol: '₹', minorUnits: 2 },
  { code: 'KWD', name: 'Kuwaiti Dinar', symbol: 'KD', minorUnits: 3 },
  { code: 'BHD', name: 'Bahraini Dinar', symbol: 'BD', minorUnits: 3 },
  { code: 'OMR', name: 'Omani Rial', symbol: 'OMR', minorUnits: 3 },
  { code: 'JOD', name: 'Jordanian Dinar', symbol: 'JD', minorUnits: 3 },
  { code: 'MXN', name: 'Mexican Peso', symbol: 'MX$', minorUnits: 2 },
  { code: 'BRL', name: 'Brazilian Real', symbol: 'R$', minorUnits: 2 },
  { code: 'ZAR', name: 'South African Rand', symbol: 'R', minorUnits: 2 },
  { code: 'SEK', name: 'Swedish Krona', symbol: 'kr', minorUnits: 2 },
  { code: 'NOK', name: 'Norwegian Krone', symbol: 'kr', minorUnits: 2 },
  { code: 'DKK', name: 'Danish Krone', symbol: 'kr', minorUnits: 2 },
  { code: 'PLN', name: 'Polish Zloty', symbol: 'zł', minorUnits: 2 },
  { code: 'THB', name: 'Thai Baht', symbol: '฿', minorUnits: 2 },
  { code: 'MYR', name: 'Malaysian Ringgit', symbol: 'RM', minorUnits: 2 },
  { code: 'IDR', name: 'Indonesian Rupiah', symbol: 'Rp', minorUnits: 2 },
  { code: 'PHP', name: 'Philippine Peso', symbol: '₱', minorUnits: 2 },
]);

export function seedDefaultCurrencies(db) {
  const values = ISO_4217_CURRENCIES.map(() => '(?, ?, ?, ?, 1)').join(', ');
  const params = ISO_4217_CURRENCIES.flatMap((currency) => [
    currency.code,
    currency.name,
    currency.symbol,
    currency.minorUnits,
  ]);
  db.prepare(`
    INSERT OR IGNORE INTO currencies (code, name, symbol, minor_units, is_active)
    VALUES ${values}
  `).run(...params);
}

export function ensureFxSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS currencies (
      code TEXT PRIMARY KEY CHECK (length(code) = 3 AND code = upper(code)),
      name TEXT NOT NULL,
      symbol TEXT NOT NULL DEFAULT '',
      minor_units INTEGER NOT NULL CHECK (minor_units IN (0, 2, 3)),
      is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1))
    );

    CREATE TABLE IF NOT EXISTS exchange_rates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ledger_id INTEGER NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
      base_currency TEXT NOT NULL REFERENCES currencies(code),
      quote_currency TEXT NOT NULL REFERENCES currencies(code),
      rate_date TEXT NOT NULL,
      rate_type TEXT NOT NULL DEFAULT 'spot'
        CHECK (rate_type IN ('spot', 'period_end', 'average')),
      rate_nanos INTEGER NOT NULL CHECK (rate_nanos > 0),
      source TEXT NOT NULL DEFAULT 'manual',
      created_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL,
      UNIQUE (ledger_id, base_currency, quote_currency, rate_date, rate_type)
    );

    CREATE INDEX IF NOT EXISTS idx_exchange_rates_lookup
      ON exchange_rates (ledger_id, base_currency, quote_currency, rate_type, rate_date DESC);
  `);

  seedDefaultCurrencies(db);
}
