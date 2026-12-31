/**
 * Canonical Cross-Module Contract Schema Validator (#1131 AC-02.1, AC-03.1).
 *
 * Provides a zero-dependency, fail-closed JSON-Schema-aligned validator and
 * canonical versioned schemas for:
 *   - All 6 Books accounting commands (`POST /api/v1/accounting/commands`)
 *   - Live Books ledger-event envelopes (`POST /api/v1/ledger-events`, eventVersion 1)
 *   - All 64 supported Books ledger event payloads
 *   - All distinct non-posting cross-module interactions (queries, acknowledgements,
 *     handoffs, governance audit v2, platform change packages)
 *
 * Runtime boundaries call `validateAccountingCommandPayload()` and
 * `validateLiveLedgerEventContract()` before mutation or posting.
 */

const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}(?:T.*)?$/;
const ISO_DATETIME_REGEX = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const FORBIDDEN_TRUST_SPOOF_KEYS = Object.freeze([
  'trustedProducer',
  'verifiedSignature',
  'bypassAuth',
]);

export const FORBIDDEN_RAW_POSTING_KEYS = Object.freeze([
  'journalLines',
  'postingLines',
  'glLines',
  'debits',
  'credits',
]);

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function matchesType(expectedType, value) {
  if (expectedType === 'null') return value === null;
  if (expectedType === 'array') return Array.isArray(value);
  if (expectedType === 'object') return isPlainObject(value);
  if (expectedType === 'string') return typeof value === 'string';
  if (expectedType === 'boolean') return typeof value === 'boolean';
  if (expectedType === 'integer') return typeof value === 'number' && Number.isSafeInteger(value);
  if (expectedType === 'number') return typeof value === 'number' && Number.isFinite(value);
  return false;
}

/**
 * Validate a value against a machine-readable JSON-Schema-aligned schema object.
 *
 * @param {object} schema
 * @param {unknown} value
 * @param {{ path?: string }} [options]
 * @returns {{ valid: boolean, errors: string[] }}
 */
export function validateAgainstSchema(schema, value, { path = '$' } = {}) {
  const errors = [];
  if (!isPlainObject(schema)) {
    return { valid: false, errors: [`${path}: invalid schema definition`] };
  }

  if (schema.type !== undefined) {
    const allowedTypes = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!allowedTypes.some((t) => matchesType(t, value))) {
      errors.push(`${path}: expected type ${allowedTypes.join('|')}`);
      return { valid: false, errors };
    }
  }

  if (schema.enum !== undefined && !schema.enum.includes(value)) {
    errors.push(`${path}: value must be one of [${schema.enum.join(', ')}]`);
  }

  if (typeof value === 'string') {
    if (schema.minLength !== undefined && value.trim().length < schema.minLength) {
      errors.push(`${path}: must be a non-empty string of at least ${schema.minLength} character(s)`);
    }
    if (schema.maxLength !== undefined && value.length > schema.maxLength) {
      errors.push(`${path}: exceeds maxLength ${schema.maxLength}`);
    }
    if (schema.pattern !== undefined) {
      const rx = schema.pattern instanceof RegExp ? schema.pattern : new RegExp(schema.pattern);
      if (!rx.test(value)) {
        errors.push(`${path}: does not match required pattern ${rx}`);
      }
    }
    if (schema.format === 'date' && !ISO_DATE_REGEX.test(value)) {
      errors.push(`${path}: must be an ISO date (YYYY-MM-DD)`);
    }
    if (schema.format === 'date-time' && !ISO_DATETIME_REGEX.test(value)) {
      errors.push(`${path}: must be a UTC ISO-8601 timestamp`);
    }
    if (schema.format === 'uuid' && !UUID_REGEX.test(value)) {
      errors.push(`${path}: must be a valid UUID`);
    }
  }

  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) {
      errors.push(`${path}: must be >= ${schema.minimum}`);
    }
    if (schema.exclusiveMinimum !== undefined && value <= schema.exclusiveMinimum) {
      errors.push(`${path}: must be > ${schema.exclusiveMinimum}`);
    }
  }

  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) {
      errors.push(`${path}: must contain at least ${schema.minItems} item(s)`);
    }
    if (schema.items) {
      for (let i = 0; i < value.length; i += 1) {
        const res = validateAgainstSchema(schema.items, value[i], { path: `${path}[${i}]` });
        errors.push(...res.errors);
      }
    }
  }

  if (isPlainObject(value)) {
    if (Array.isArray(schema.forbiddenProperties)) {
      for (const forbidden of schema.forbiddenProperties) {
        if (value[forbidden] !== undefined) {
          errors.push(`${path}.${forbidden}: property is forbidden by contract`);
        }
      }
    }
    if (Array.isArray(schema.required)) {
      for (const reqKey of schema.required) {
        if (value[reqKey] === undefined || value[reqKey] === null || value[reqKey] === '') {
          errors.push(`${path}.${reqKey}: required field is missing`);
        }
      }
    }
    if (isPlainObject(schema.properties)) {
      for (const [propKey, propSchema] of Object.entries(schema.properties)) {
        if (value[propKey] !== undefined) {
          const res = validateAgainstSchema(propSchema, value[propKey], { path: `${path}.${propKey}` });
          errors.push(...res.errors);
        }
      }
    }
    if (schema.additionalProperties === false && isPlainObject(schema.properties)) {
      for (const key of Object.keys(value)) {
        if (!Object.hasOwn(schema.properties, key)) {
          errors.push(`${path}.${key}: unexpected property`);
        }
      }
    }
  }

  if (Array.isArray(schema.anyOf) && schema.anyOf.length > 0) {
    const branchResults = schema.anyOf.map((branch) => validateAgainstSchema(branch, value, { path }));
    if (!branchResults.some((r) => r.valid)) {
      errors.push(`${path}: did not satisfy any required schema variant (${branchResults.map((r) => r.errors[0]).join(' OR ')})`);
    }
  }

  return { valid: errors.length === 0, errors };
}

/**
 * Canonical response schema for POST /api/v1/accounting/commands.
 */
export const ACCOUNTING_COMMAND_RESPONSE_SCHEMA = Object.freeze({
  type: 'object',
  required: ['commandId', 'commandType', 'status', 'ledgerId', 'postedAt'],
  properties: {
    commandId: { type: 'integer', minimum: 1 },
    commandType: { type: 'string', minLength: 1 },
    status: { type: 'string', enum: ['posted'] },
    ledgerId: { type: 'integer', minimum: 1 },
    sourceSystem: { type: ['string', 'null'] },
    externalReference: { type: ['string', 'null'] },
    resourceType: { type: 'string' },
    resourceId: { type: ['integer', 'null'] },
    journalEntryId: { type: ['integer', 'null'] },
    eventId: { type: ['string', 'integer', 'null'] },
    postedAt: { type: 'string', format: 'date-time' },
    result: { type: ['object', 'null'] },
  },
});

const POSITIVE_ID_SCHEMA = Object.freeze({
  anyOf: [
    { type: 'integer', minimum: 1 },
    { type: 'string', pattern: '^[1-9][0-9]*$' },
  ],
});

/**
 * Canonical per-command request payload schemas for all 6 Books accounting commands.
 */
export const ACCOUNTING_COMMAND_PAYLOAD_SCHEMAS = Object.freeze({
  'invoice.issue': Object.freeze({
    $id: 'entry://schemas/books/command/invoice.issue/v1',
    type: 'object',
    required: ['customerId', 'invoiceNumber', 'invoiceDate', 'dueDate', 'lines'],
    forbiddenProperties: FORBIDDEN_RAW_POSTING_KEYS,
    properties: {
      customerId: POSITIVE_ID_SCHEMA,
      invoiceNumber: { type: 'string', minLength: 1, maxLength: 120 },
      invoiceDate: { type: 'string', format: 'date' },
      dueDate: { type: 'string', format: 'date' },
      currency: { type: 'string', minLength: 3, maxLength: 3 },
      taxCode: { type: 'string', minLength: 1 },
      lines: {
        type: 'array',
        minItems: 1,
        items: { type: 'object', forbiddenProperties: ['debit', 'credit', 'debitCents', 'creditCents'] },
      },
    },
  }),
  'receipt.record': Object.freeze({
    $id: 'entry://schemas/books/command/receipt.record/v1',
    type: 'object',
    required: ['paymentDate', 'depositAccountId', 'allocations'],
    forbiddenProperties: FORBIDDEN_RAW_POSTING_KEYS,
    properties: {
      paymentDate: { type: 'string', format: 'date' },
      depositAccountId: POSITIVE_ID_SCHEMA,
      allocations: {
        type: 'array',
        minItems: 1,
        items: { type: 'object' },
      },
    },
  }),
  'bill.record': Object.freeze({
    $id: 'entry://schemas/books/command/bill.record/v1',
    type: 'object',
    required: ['vendorId', 'billNumber', 'billDate', 'dueDate', 'lines'],
    forbiddenProperties: FORBIDDEN_RAW_POSTING_KEYS,
    properties: {
      vendorId: POSITIVE_ID_SCHEMA,
      billNumber: { type: 'string', minLength: 1, maxLength: 120 },
      billDate: { type: 'string', format: 'date' },
      dueDate: { type: 'string', format: 'date' },
      currency: { type: 'string', minLength: 3, maxLength: 3 },
      taxCode: { type: 'string', minLength: 1 },
      lines: {
        type: 'array',
        minItems: 1,
        items: { type: 'object', forbiddenProperties: ['debit', 'credit', 'debitCents', 'creditCents'] },
      },
    },
  }),
  'bill.pay': Object.freeze({
    $id: 'entry://schemas/books/command/bill.pay/v1',
    type: 'object',
    required: ['paymentDate', 'paymentAccountId', 'allocations'],
    forbiddenProperties: FORBIDDEN_RAW_POSTING_KEYS,
    properties: {
      paymentDate: { type: 'string', format: 'date' },
      paymentAccountId: POSITIVE_ID_SCHEMA,
      allocations: {
        type: 'array',
        minItems: 1,
        items: { type: 'object' },
      },
    },
  }),
  'journal.post_external': Object.freeze({
    $id: 'entry://schemas/books/command/journal.post_external/v1',
    type: 'object',
    required: ['description', 'lines'],
    anyOf: [
      { required: ['date'] },
      { required: ['entryDate'] },
    ],
    properties: {
      date: { type: 'string', format: 'date' },
      entryDate: { type: 'string', format: 'date' },
      description: { type: 'string', minLength: 1, maxLength: 500 },
      reference: { type: 'string', maxLength: 200 },
      lines: {
        type: 'array',
        minItems: 2,
        items: { type: 'object' },
      },
    },
  }),
  'journal.reverse': Object.freeze({
    $id: 'entry://schemas/books/command/journal.reverse/v1',
    type: 'object',
    required: ['entryId'],
    forbiddenProperties: FORBIDDEN_RAW_POSTING_KEYS,
    properties: {
      entryId: POSITIVE_ID_SCHEMA,
      reason: { type: 'string', maxLength: 500 },
      reversalDate: { type: 'string', format: 'date' },
    },
  }),
});

/**
 * Validate a Books accounting command payload against its canonical schema.
 *
 * @param {string} commandType
 * @param {unknown} payload
 * @returns {{ valid: boolean, errors: string[], schemaId: string | null }}
 */
export function validateAccountingCommandPayload(commandType, payload) {
  const schema = ACCOUNTING_COMMAND_PAYLOAD_SCHEMAS[commandType];
  if (!schema) {
    return {
      valid: false,
      errors: [`No canonical schema registered for accounting command "${commandType}".`],
      schemaId: null,
    };
  }
  const res = validateAgainstSchema(schema, payload, { path: `command(${commandType}).payload` });
  return { valid: res.valid, errors: res.errors, schemaId: schema.$id };
}

/**
 * Canonical response schema for POST /api/v1/ledger-events.
 */
export const LEDGER_EVENT_RESPONSE_SCHEMA = Object.freeze({
  type: 'object',
  required: ['eventId', 'journalEntryId'],
  properties: {
    eventId: { type: 'integer', minimum: 1 },
    journalEntryId: { type: 'integer', minimum: 1 },
    idempotentReplay: { type: 'boolean' },
    status: { type: 'string' },
    eventType: { type: 'string' },
  },
});

/**
 * Build a canonical machine-readable payload schema for a supported Books ledger event.
 * Enforces object shape, prohibits raw GL posting override keys, prohibits caller
 * trust-spoofing attributes, and validates structured monetary/date/currency fields
 * when present while keeping module-owned business rules inside Books handlers.
 */
export function buildLedgerEventPayloadSchema(eventType) {
  const slug = String(eventType).toLowerCase().replace(/[^a-z0-9]+/g, '.');
  if (String(eventType).trim().toUpperCase() === 'STOCK_INVENTORY_COST_REVALUED') {
    return Object.freeze({
      $id: `entry://schemas/books/ledger-event/${slug}/v1`,
      type: 'object',
      additionalProperties: false,
      required: [
        'correctionId', 'replayId', 'itemId', 'correctedMovementId',
        'affectedIssueMovementId', 'originalBooksEventId', 'originalJournalEntryId',
        'originalEventType', 'costingMethod', 'currency',
        'recordedCostCents', 'recalculatedCostCents', 'costDeltaCents',
      ],
      forbiddenProperties: [...FORBIDDEN_RAW_POSTING_KEYS, ...FORBIDDEN_TRUST_SPOOF_KEYS],
      properties: {
        correctionId: { type: 'integer', minimum: 1 },
        replayId: { type: 'string', format: 'uuid' },
        itemId: { type: 'integer', minimum: 1 },
        correctedMovementId: { type: 'integer', minimum: 1 },
        affectedIssueMovementId: { type: 'integer', minimum: 1 },
        originalBooksEventId: { type: 'integer', minimum: 1 },
        originalJournalEntryId: { type: 'integer', minimum: 1 },
        originalEventType: { type: 'string', enum: ['STOCK_INVENTORY_SOLD', 'STOCK_INVENTORY_COUNT_ADJUSTED'] },
        costingMethod: { type: 'string', enum: ['fifo', 'weighted_average'] },
        currency: { type: 'string', minLength: 3, maxLength: 3, pattern: '^[A-Z]{3}' },
        recordedCostCents: { type: 'integer', minimum: 0 },
        recalculatedCostCents: { type: 'integer', minimum: 0 },
        costDeltaCents: { type: 'integer' },
      },
    });
  }
  if (String(eventType).trim().toUpperCase() === 'STOCK_INVENTORY_MOVEMENT_REVERSED') {
    return Object.freeze({
      $id: `entry://schemas/books/ledger-event/${slug}/v1`,
      type: 'object',
      required: ['originalMovementId', 'originalBooksEventId', 'originalJournalEntryId', 'compensatingMovementId', 'originalEventType', 'reason', 'reversalDate'],
      forbiddenProperties: [...FORBIDDEN_RAW_POSTING_KEYS, ...FORBIDDEN_TRUST_SPOOF_KEYS],
      properties: {
        originalMovementId: { type: 'integer', minimum: 1 },
        originalBooksEventId: { type: 'integer', minimum: 1 },
        originalJournalEntryId: { type: 'integer', minimum: 1 },
        compensatingMovementId: { type: 'integer', minimum: 1 },
        originalEventType: { type: 'string', enum: ['STOCK_INVENTORY_PURCHASED', 'STOCK_INVENTORY_SOLD', 'STOCK_INVENTORY_COUNT_ADJUSTED'] },
        reason: { type: 'string', minLength: 10, maxLength: 200 },
        reversalDate: { type: 'string', format: 'date' },
      },
    });
  }
  return Object.freeze({
    $id: `entry://schemas/books/ledger-event/${slug}/v1`,
    type: 'object',
    forbiddenProperties: [...FORBIDDEN_RAW_POSTING_KEYS, ...FORBIDDEN_TRUST_SPOOF_KEYS],
    properties: {
      currency: { type: 'string', minLength: 3, maxLength: 3 },
      currencyCode: { type: 'string', minLength: 3, maxLength: 3 },
      transactionCurrency: { type: 'string', minLength: 3, maxLength: 3 },
      effectiveDate: { type: 'string', format: 'date' },
      postingDate: { type: 'string', format: 'date' },
      amountCents: { type: 'integer' },
      totalCents: { type: 'integer' },
      principalCents: { type: 'integer' },
      interestCents: { type: 'integer' },
      taxCents: { type: 'integer' },
      feeCents: { type: 'integer' },
      lines: {
        type: 'array',
        items: {
          type: 'object',
          forbiddenProperties: ['debit', 'credit', 'debitCents', 'creditCents'],
        },
      },
    },
  });
}

/**
 * Canonical schema for live Books ledger-event requests (`POST /api/v1/ledger-events`),
 * preserving live `eventVersion` (integer 1) and the mixed-case `SUPPORTED_LEDGER_EVENT_TYPES`
 * vocabulary (#1131 AC-01.2, AC-02.1, AC-03.1).
 */
export const LIVE_LEDGER_EVENT_ENVELOPE_SCHEMA = Object.freeze({
  $id: 'entry://schemas/books/ledger-event-envelope/v1',
  type: 'object',
  required: ['eventVersion', 'eventType', 'sourceSystem', 'idempotencyKey', 'ledgerId', 'effectiveDate', 'payload'],
  forbiddenProperties: FORBIDDEN_TRUST_SPOOF_KEYS,
  properties: {
    eventVersion: { type: 'integer', enum: [1] },
    eventType: { type: 'string', minLength: 1, maxLength: 100 },
    sourceSystem: { type: 'string', minLength: 1, maxLength: 80 },
    idempotencyKey: { type: 'string', minLength: 1, maxLength: 256 },
    ledgerId: { type: 'integer', minimum: 1 },
    effectiveDate: { type: 'string', format: 'date' },
    payload: { type: 'object' },
  },
});

/**
 * Validate a live Books ledger-event envelope and its event payload fail-closed.
 *
 * @param {object} envelope
 * @param {{ supportedEventTypes?: readonly string[] }} [options]
 * @returns {{ valid: boolean, errors: string[], schemaId: string | null }}
 */
export function validateLiveLedgerEventContract(envelope, { supportedEventTypes = null } = {}) {
  const envRes = validateAgainstSchema(LIVE_LEDGER_EVENT_ENVELOPE_SCHEMA, envelope, { path: 'ledgerEvent' });
  const errors = [...envRes.errors];

  if (isPlainObject(envelope) && typeof envelope.eventType === 'string' && Array.isArray(supportedEventTypes)) {
    const matched = supportedEventTypes.some((t) => t.toLowerCase() === envelope.eventType.trim().toLowerCase());
    if (!matched) {
      errors.push(`ledgerEvent.eventType: unsupported ledger event type "${envelope.eventType}"`);
    }
  }

  let payloadSchemaId = null;
  if (isPlainObject(envelope) && isPlainObject(envelope.payload) && typeof envelope.eventType === 'string' && envelope.eventType.trim()) {
    const payloadSchema = buildLedgerEventPayloadSchema(envelope.eventType.trim());
    payloadSchemaId = payloadSchema.$id;
    const payloadRes = validateAgainstSchema(payloadSchema, envelope.payload, {
      path: `ledgerEvent(${envelope.eventType.trim()}).payload`,
    });
    errors.push(...payloadRes.errors);
  }

  if (isPlainObject(envelope) &&
      String(envelope.eventType || '').trim().toUpperCase() === 'STOCK_INVENTORY_COST_REVALUED' &&
      isPlainObject(envelope.payload)) {
    const { recordedCostCents, recalculatedCostCents, costDeltaCents } = envelope.payload;
    if (Number.isSafeInteger(recordedCostCents) &&
        Number.isSafeInteger(recalculatedCostCents) &&
        Number.isSafeInteger(costDeltaCents)) {
      if (costDeltaCents !== recalculatedCostCents - recordedCostCents) {
        errors.push('ledgerEvent(STOCK_INVENTORY_COST_REVALUED).payload.costDeltaCents: must equal recalculatedCostCents minus recordedCostCents');
      }
      if (costDeltaCents === 0) {
        errors.push('ledgerEvent(STOCK_INVENTORY_COST_REVALUED).payload.costDeltaCents: zero-delta revaluations are forbidden');
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    schemaId: payloadSchemaId || LIVE_LEDGER_EVENT_ENVELOPE_SCHEMA.$id,
  };
}

/**
 * Canonical machine-readable schemas for distinct non-posting cross-module interactions
 * (queries, acknowledgements, handoffs, governance audit v2, platform change packages).
 */
export const NON_POSTING_INTERACTION_SCHEMAS = Object.freeze({
  'payroll.ack.deduction_acknowledged': Object.freeze({
    $id: 'entry://schemas/payroll/ack/deduction-acknowledged/v1',
    request: {
      type: 'object',
      required: ['idempotencyKey', 'payrollRunId', 'effectiveDate'],
      properties: {
        idempotencyKey: { type: 'string', minLength: 1 },
        payrollRunId: { type: ['integer', 'string'] },
        effectiveDate: { type: 'string', format: 'date' },
        deductionCents: { type: 'integer', minimum: 0 },
      },
    },
    response: {
      type: 'object',
      required: ['acknowledged'],
      properties: { acknowledged: { type: 'boolean' } },
    },
  }),
  'treasury.ack.provider_remittance': Object.freeze({
    $id: 'entry://schemas/treasury/ack/provider-remittance/v1',
    request: {
      type: 'object',
      required: ['idempotencyKey', 'remittanceDate'],
      properties: {
        idempotencyKey: { type: 'string', minLength: 1 },
        remittanceDate: { type: 'string', format: 'date' },
        amountCents: { type: 'integer', minimum: 0 },
      },
    },
    response: {
      type: 'object',
      required: ['acknowledged'],
      properties: { acknowledged: { type: 'boolean' } },
    },
  }),
  'books.query.control_balances': Object.freeze({
    $id: 'entry://schemas/books/query/control-balances/v1.1',
    request: {
      type: 'object',
      required: ['ledgerId'],
      properties: {
        ledgerId: { type: 'integer', minimum: 1 },
        asOfDate: { type: 'string', format: 'date' },
      },
    },
    response: {
      type: 'object',
      required: ['balances'],
      properties: {
        balances: { type: 'array', items: { type: 'object' } },
      },
    },
  }),
  'loans.query.treasury_cleared_balance': Object.freeze({
    $id: 'entry://schemas/loans/query/treasury-cleared-balance/v1',
    request: {
      type: 'object',
      required: ['ledgerId'],
      properties: {
        ledgerId: { type: 'integer', minimum: 1 },
        asOfDate: { type: 'string', format: 'date' },
      },
    },
    response: {
      type: 'object',
      required: ['clearedBalanceCents'],
      properties: {
        clearedBalanceCents: { type: 'integer' },
        asOfDate: { type: 'string', format: 'date' },
      },
    },
  }),
  'payables.handoff.treasury_batch': Object.freeze({
    $id: 'entry://schemas/payables/handoff/treasury-batch/v1',
    request: {
      type: 'object',
      required: ['batchId', 'ledgerId', 'items'],
      properties: {
        batchId: { type: ['integer', 'string'] },
        ledgerId: { type: 'integer', minimum: 1 },
        items: { type: 'array', minItems: 1, items: { type: 'object' } },
      },
    },
    response: {
      type: 'object',
      required: ['accepted'],
      properties: { accepted: { type: 'boolean' } },
    },
  }),
  'tax.query.books_workpapers': Object.freeze({
    $id: 'entry://schemas/tax/query/books-workpapers/v1',
    request: {
      type: 'object',
      required: ['ledgerId', 'periodStart', 'periodEnd'],
      properties: {
        ledgerId: { type: 'integer', minimum: 1 },
        periodStart: { type: 'string', format: 'date' },
        periodEnd: { type: 'string', format: 'date' },
      },
    },
    response: {
      type: 'object',
      required: ['workpaper'],
      properties: { workpaper: { type: 'object' } },
    },
  }),
  'loan.ingest.tax_interest_summary': Object.freeze({
    $id: 'entry://schemas/loan/event/tax-interest-summary/v1',
    request: {
      type: 'object',
      required: ['loanId', 'fiscalYear', 'interestCents'],
      properties: {
        loanId: { type: ['integer', 'string'] },
        fiscalYear: { type: 'string', minLength: 4 },
        interestCents: { type: 'integer' },
      },
    },
    response: {
      type: 'object',
      required: ['ingested'],
      properties: { ingested: { type: 'boolean' } },
    },
  }),
  'stock.direct.perpetual_inventory': Object.freeze({
    $id: 'entry://schemas/stock/command/perpetual-inventory/v1',
    request: {
      type: 'object',
      required: ['ledgerId', 'effectiveDate', 'quantity', 'unitCostCents'],
      properties: {
        ledgerId: { type: 'integer', minimum: 1 },
        effectiveDate: { type: 'string', format: 'date' },
        quantity: { type: 'number', exclusiveMinimum: 0 },
        unitCostCents: { type: 'integer', minimum: 0 },
      },
    },
    response: {
      type: 'object',
      required: ['journalEntryId'],
      properties: { journalEntryId: { type: 'integer', minimum: 1 } },
    },
  }),
  'catalog.platform.change_package_promote': Object.freeze({
    $id: 'entry://schemas/catalog/command/change-package-promote/v1',
    request: {
      type: 'object',
      required: ['packageId', 'promotionCorrelationId', 'sha256'],
      properties: {
        packageId: { type: 'string', minLength: 1 },
        promotionCorrelationId: { type: 'string', minLength: 1 },
        sha256: { type: 'string', minLength: 64, maxLength: 64 },
      },
    },
    response: {
      type: 'object',
      required: ['applied', 'promotionCorrelationId'],
      properties: {
        applied: { type: 'boolean' },
        promotionCorrelationId: { type: 'string', minLength: 1 },
      },
    },
  }),
  'books.governance_audit.v2': Object.freeze({
    $id: 'entry://schemas/books/governance-audit/v2',
    request: {
      type: 'object',
      required: [
        'schemaVersion', 'targetKind', 'eventType', 'sourceEventId',
        'scope', 'target', 'actor', 'activeDuty', 'reason', 'occurredAt',
        'requestId', 'correlationId', 'payloadHash', 'after',
      ],
      properties: {
        schemaVersion: { type: 'integer', enum: [2] },
        targetKind: { type: 'string', enum: ['ACCOUNT_CONTROL_CONFIGURATION', 'CONTROL_ACCOUNT_ROLE_ASSIGNMENT'] },
        eventType: { type: 'string', enum: ['books.control_account.configured', 'books.control_account.role_assigned'] },
        sourceEventId: { type: 'string', minLength: 1 },
        occurredAt: { type: 'string', format: 'date-time' },
        payloadHash: { type: 'string', minLength: 64, maxLength: 64 },
      },
    },
    response: {
      type: 'object',
      required: ['receiptRef', 'auditLogId', 'sourceEventId'],
      properties: {
        receiptRef: { type: 'string', minLength: 1 },
        auditLogId: { type: 'integer', minimum: 1 },
        sourceEventId: { type: 'string', minLength: 1 },
        idempotentReplay: { type: 'boolean' },
      },
    },
  }),
});
 },
        recordedCostCents: { type: 'integer', minimum: 0 },
        recalculatedCostCents: { type: 'integer', minimum: 0 },
        costDeltaCents: { type: 'integer' },
      },
    });
  }
  if (String(eventType).trim().toUpperCase() === 'STOCK_INVENTORY_MOVEMENT_REVERSED') {
    return Object.freeze({
      $id: `entry://schemas/books/ledger-event/${slug}/v1`,
      type: 'object',
      required: ['originalMovementId', 'originalBooksEventId', 'originalJournalEntryId', 'compensatingMovementId', 'originalEventType', 'reason', 'reversalDate'],
      forbiddenProperties: [...FORBIDDEN_RAW_POSTING_KEYS, ...FORBIDDEN_TRUST_SPOOF_KEYS],
      properties: {
        originalMovementId: { type: 'integer', minimum: 1 },
        originalBooksEventId: { type: 'integer', minimum: 1 },
        originalJournalEntryId: { type: 'integer', minimum: 1 },
        compensatingMovementId: { type: 'integer', minimum: 1 },
        originalEventType: { type: 'string', enum: ['STOCK_INVENTORY_PURCHASED', 'STOCK_INVENTORY_SOLD', 'STOCK_INVENTORY_COUNT_ADJUSTED'] },
        reason: { type: 'string', minLength: 10, maxLength: 200 },
        reversalDate: { type: 'string', format: 'date' },
      },
    });
  }
  return Object.freeze({
    $id: `entry://schemas/books/ledger-event/${slug}/v1`,
    type: 'object',
    forbiddenProperties: [...FORBIDDEN_RAW_POSTING_KEYS, ...FORBIDDEN_TRUST_SPOOF_KEYS],
    properties: {
      currency: { type: 'string', minLength: 3, maxLength: 3 },
      currencyCode: { type: 'string', minLength: 3, maxLength: 3 },
      transactionCurrency: { type: 'string', minLength: 3, maxLength: 3 },
      effectiveDate: { type: 'string', format: 'date' },
      postingDate: { type: 'string', format: 'date' },
      amountCents: { type: 'integer' },
      totalCents: { type: 'integer' },
      principalCents: { type: 'integer' },
      interestCents: { type: 'integer' },
      taxCents: { type: 'integer' },
      feeCents: { type: 'integer' },
      lines: {
        type: 'array',
        items: {
          type: 'object',
          forbiddenProperties: ['debit', 'credit', 'debitCents', 'creditCents'],
        },
      },
    },
  });
}

/**
 * Canonical schema for live Books ledger-event requests (`POST /api/v1/ledger-events`),
 * preserving live `eventVersion` (integer 1) and the mixed-case `SUPPORTED_LEDGER_EVENT_TYPES`
 * vocabulary (#1131 AC-01.2, AC-02.1, AC-03.1).
 */
export const LIVE_LEDGER_EVENT_ENVELOPE_SCHEMA = Object.freeze({
  $id: 'entry://schemas/books/ledger-event-envelope/v1',
  type: 'object',
  required: ['eventVersion', 'eventType', 'sourceSystem', 'idempotencyKey', 'ledgerId', 'effectiveDate', 'payload'],
  forbiddenProperties: FORBIDDEN_TRUST_SPOOF_KEYS,
  properties: {
    eventVersion: { type: 'integer', enum: [1] },
    eventType: { type: 'string', minLength: 1, maxLength: 100 },
    sourceSystem: { type: 'string', minLength: 1, maxLength: 80 },
    idempotencyKey: { type: 'string', minLength: 1, maxLength: 256 },
    ledgerId: { type: 'integer', minimum: 1 },
    effectiveDate: { type: 'string', format: 'date' },
    payload: { type: 'object' },
  },
});

/**
 * Validate a live Books ledger-event envelope and its event payload fail-closed.
 *
 * @param {object} envelope
 * @param {{ supportedEventTypes?: readonly string[] }} [options]
 * @returns {{ valid: boolean, errors: string[], schemaId: string | null }}
 */
export function validateLiveLedgerEventContract(envelope, { supportedEventTypes = null } = {}) {
  const envRes = validateAgainstSchema(LIVE_LEDGER_EVENT_ENVELOPE_SCHEMA, envelope, { path: 'ledgerEvent' });
  const errors = [...envRes.errors];

  if (isPlainObject(envelope) && typeof envelope.eventType === 'string' && Array.isArray(supportedEventTypes)) {
    const matched = supportedEventTypes.some((t) => t.toLowerCase() === envelope.eventType.trim().toLowerCase());
    if (!matched) {
      errors.push(`ledgerEvent.eventType: unsupported ledger event type "${envelope.eventType}"`);
    }
  }

  let payloadSchemaId = null;
  if (isPlainObject(envelope) && isPlainObject(envelope.payload) && typeof envelope.eventType === 'string' && envelope.eventType.trim()) {
    const payloadSchema = buildLedgerEventPayloadSchema(envelope.eventType.trim());
    payloadSchemaId = payloadSchema.$id;
    const payloadRes = validateAgainstSchema(payloadSchema, envelope.payload, {
      path: `ledgerEvent(${envelope.eventType.trim()}).payload`,
    });
    errors.push(...payloadRes.errors);
  }

  return {
    valid: errors.length === 0,
    errors,
    schemaId: payloadSchemaId || LIVE_LEDGER_EVENT_ENVELOPE_SCHEMA.$id,
  };
}

/**
 * Canonical machine-readable schemas for distinct non-posting cross-module interactions
 * (queries, acknowledgements, handoffs, governance audit v2, platform change packages).
 */
export const NON_POSTING_INTERACTION_SCHEMAS = Object.freeze({
  'payroll.ack.deduction_acknowledged': Object.freeze({
    $id: 'entry://schemas/payroll/ack/deduction-acknowledged/v1',
    request: {
      type: 'object',
      required: ['idempotencyKey', 'payrollRunId', 'effectiveDate'],
      properties: {
        idempotencyKey: { type: 'string', minLength: 1 },
        payrollRunId: { type: ['integer', 'string'] },
        effectiveDate: { type: 'string', format: 'date' },
        deductionCents: { type: 'integer', minimum: 0 },
      },
    },
    response: {
      type: 'object',
      required: ['acknowledged'],
      properties: { acknowledged: { type: 'boolean' } },
    },
  }),
  'treasury.ack.provider_remittance': Object.freeze({
    $id: 'entry://schemas/treasury/ack/provider-remittance/v1',
    request: {
      type: 'object',
      required: ['idempotencyKey', 'remittanceDate'],
      properties: {
        idempotencyKey: { type: 'string', minLength: 1 },
        remittanceDate: { type: 'string', format: 'date' },
        amountCents: { type: 'integer', minimum: 0 },
      },
    },
    response: {
      type: 'object',
      required: ['acknowledged'],
      properties: { acknowledged: { type: 'boolean' } },
    },
  }),
  'books.query.control_balances': Object.freeze({
    $id: 'entry://schemas/books/query/control-balances/v1.1',
    request: {
      type: 'object',
      required: ['ledgerId'],
      properties: {
        ledgerId: { type: 'integer', minimum: 1 },
        asOfDate: { type: 'string', format: 'date' },
      },
    },
    response: {
      type: 'object',
      required: ['balances'],
      properties: {
        balances: { type: 'array', items: { type: 'object' } },
      },
    },
  }),
  'loans.query.treasury_cleared_balance': Object.freeze({
    $id: 'entry://schemas/loans/query/treasury-cleared-balance/v1',
    request: {
      type: 'object',
      required: ['ledgerId'],
      properties: {
        ledgerId: { type: 'integer', minimum: 1 },
        asOfDate: { type: 'string', format: 'date' },
      },
    },
    response: {
      type: 'object',
      required: ['clearedBalanceCents'],
      properties: {
        clearedBalanceCents: { type: 'integer' },
        asOfDate: { type: 'string', format: 'date' },
      },
    },
  }),
  'payables.handoff.treasury_batch': Object.freeze({
    $id: 'entry://schemas/payables/handoff/treasury-batch/v1',
    request: {
      type: 'object',
      required: ['batchId', 'ledgerId', 'items'],
      properties: {
        batchId: { type: ['integer', 'string'] },
        ledgerId: { type: 'integer', minimum: 1 },
        items: { type: 'array', minItems: 1, items: { type: 'object' } },
      },
    },
    response: {
      type: 'object',
      required: ['accepted'],
      properties: { accepted: { type: 'boolean' } },
    },
  }),
  'tax.query.books_workpapers': Object.freeze({
    $id: 'entry://schemas/tax/query/books-workpapers/v1',
    request: {
      type: 'object',
      required: ['ledgerId', 'periodStart', 'periodEnd'],
      properties: {
        ledgerId: { type: 'integer', minimum: 1 },
        periodStart: { type: 'string', format: 'date' },
        periodEnd: { type: 'string', format: 'date' },
      },
    },
    response: {
      type: 'object',
      required: ['workpaper'],
      properties: { workpaper: { type: 'object' } },
    },
  }),
  'loan.ingest.tax_interest_summary': Object.freeze({
    $id: 'entry://schemas/loan/event/tax-interest-summary/v1',
    request: {
      type: 'object',
      required: ['loanId', 'fiscalYear', 'interestCents'],
      properties: {
        loanId: { type: ['integer', 'string'] },
        fiscalYear: { type: 'string', minLength: 4 },
        interestCents: { type: 'integer' },
      },
    },
    response: {
      type: 'object',
      required: ['ingested'],
      properties: { ingested: { type: 'boolean' } },
    },
  }),
  'stock.direct.perpetual_inventory': Object.freeze({
    $id: 'entry://schemas/stock/command/perpetual-inventory/v1',
    request: {
      type: 'object',
      required: ['ledgerId', 'effectiveDate', 'quantity', 'unitCostCents'],
      properties: {
        ledgerId: { type: 'integer', minimum: 1 },
        effectiveDate: { type: 'string', format: 'date' },
        quantity: { type: 'number', exclusiveMinimum: 0 },
        unitCostCents: { type: 'integer', minimum: 0 },
      },
    },
    response: {
      type: 'object',
      required: ['journalEntryId'],
      properties: { journalEntryId: { type: 'integer', minimum: 1 } },
    },
  }),
  'catalog.platform.change_package_promote': Object.freeze({
    $id: 'entry://schemas/catalog/command/change-package-promote/v1',
    request: {
      type: 'object',
      required: ['packageId', 'promotionCorrelationId', 'sha256'],
      properties: {
        packageId: { type: 'string', minLength: 1 },
        promotionCorrelationId: { type: 'string', minLength: 1 },
        sha256: { type: 'string', minLength: 64, maxLength: 64 },
      },
    },
    response: {
      type: 'object',
      required: ['applied', 'promotionCorrelationId'],
      properties: {
        applied: { type: 'boolean' },
        promotionCorrelationId: { type: 'string', minLength: 1 },
      },
    },
  }),
  'books.governance_audit.v2': Object.freeze({
    $id: 'entry://schemas/books/governance-audit/v2',
    request: {
      type: 'object',
      required: [
        'schemaVersion', 'targetKind', 'eventType', 'sourceEventId',
        'scope', 'target', 'actor', 'activeDuty', 'reason', 'occurredAt',
        'requestId', 'correlationId', 'payloadHash', 'after',
      ],
      properties: {
        schemaVersion: { type: 'integer', enum: [2] },
        targetKind: { type: 'string', enum: ['ACCOUNT_CONTROL_CONFIGURATION', 'CONTROL_ACCOUNT_ROLE_ASSIGNMENT'] },
        eventType: { type: 'string', enum: ['books.control_account.configured', 'books.control_account.role_assigned'] },
        sourceEventId: { type: 'string', minLength: 1 },
        occurredAt: { type: 'string', format: 'date-time' },
        payloadHash: { type: 'string', minLength: 64, maxLength: 64 },
      },
    },
    response: {
      type: 'object',
      required: ['receiptRef', 'auditLogId', 'sourceEventId'],
      properties: {
        receiptRef: { type: 'string', minLength: 1 },
        auditLogId: { type: 'integer', minimum: 1 },
        sourceEventId: { type: 'string', minLength: 1 },
        idempotentReplay: { type: 'boolean' },
      },
    },
  }),
});
 },
        recordedCostCents: { type: 'integer', minimum: 0 },
        recalculatedCostCents: { type: 'integer', minimum: 0 },
        costDeltaCents: { type: 'integer' },
      },
    });
  }
  return Object.freeze({
      $id: `entry://schemas/books/ledger-event/${slug}/v1`,
      type: 'object',
      required: ['originalMovementId', 'originalBooksEventId', 'originalJournalEntryId', 'compensatingMovementId', 'originalEventType', 'reason', 'reversalDate'],
      forbiddenProperties: [...FORBIDDEN_RAW_POSTING_KEYS, ...FORBIDDEN_TRUST_SPOOF_KEYS],
      properties: {
        originalMovementId: { type: 'integer', minimum: 1 },
        originalBooksEventId: { type: 'integer', minimum: 1 },
        originalJournalEntryId: { type: 'integer', minimum: 1 },
        compensatingMovementId: { type: 'integer', minimum: 1 },
        originalEventType: { type: 'string', enum: ['STOCK_INVENTORY_PURCHASED', 'STOCK_INVENTORY_SOLD', 'STOCK_INVENTORY_COUNT_ADJUSTED'] },
        reason: { type: 'string', minLength: 10, maxLength: 200 },
        reversalDate: { type: 'string', format: 'date' },
      },
    });
  }
  return Object.freeze({
    $id: `entry://schemas/books/ledger-event/${slug}/v1`,
    type: 'object',
    forbiddenProperties: [...FORBIDDEN_RAW_POSTING_KEYS, ...FORBIDDEN_TRUST_SPOOF_KEYS],
    properties: {
      currency: { type: 'string', minLength: 3, maxLength: 3 },
      currencyCode: { type: 'string', minLength: 3, maxLength: 3 },
      transactionCurrency: { type: 'string', minLength: 3, maxLength: 3 },
      effectiveDate: { type: 'string', format: 'date' },
      postingDate: { type: 'string', format: 'date' },
      amountCents: { type: 'integer' },
      totalCents: { type: 'integer' },
      principalCents: { type: 'integer' },
      interestCents: { type: 'integer' },
      taxCents: { type: 'integer' },
      feeCents: { type: 'integer' },
      lines: {
        type: 'array',
        items: {
          type: 'object',
          forbiddenProperties: ['debit', 'credit', 'debitCents', 'creditCents'],
        },
      },
    },
  });
}

/**
 * Canonical schema for live Books ledger-event requests (`POST /api/v1/ledger-events`),
 * preserving live `eventVersion` (integer 1) and the mixed-case `SUPPORTED_LEDGER_EVENT_TYPES`
 * vocabulary (#1131 AC-01.2, AC-02.1, AC-03.1).
 */
export const LIVE_LEDGER_EVENT_ENVELOPE_SCHEMA = Object.freeze({
  $id: 'entry://schemas/books/ledger-event-envelope/v1',
  type: 'object',
  required: ['eventVersion', 'eventType', 'sourceSystem', 'idempotencyKey', 'ledgerId', 'effectiveDate', 'payload'],
  forbiddenProperties: FORBIDDEN_TRUST_SPOOF_KEYS,
  properties: {
    eventVersion: { type: 'integer', enum: [1] },
    eventType: { type: 'string', minLength: 1, maxLength: 100 },
    sourceSystem: { type: 'string', minLength: 1, maxLength: 80 },
    idempotencyKey: { type: 'string', minLength: 1, maxLength: 256 },
    ledgerId: { type: 'integer', minimum: 1 },
    effectiveDate: { type: 'string', format: 'date' },
    payload: { type: 'object' },
  },
});

/**
 * Validate a live Books ledger-event envelope and its event payload fail-closed.
 *
 * @param {object} envelope
 * @param {{ supportedEventTypes?: readonly string[] }} [options]
 * @returns {{ valid: boolean, errors: string[], schemaId: string | null }}
 */
export function validateLiveLedgerEventContract(envelope, { supportedEventTypes = null } = {}) {
  const envRes = validateAgainstSchema(LIVE_LEDGER_EVENT_ENVELOPE_SCHEMA, envelope, { path: 'ledgerEvent' });
  const errors = [...envRes.errors];

  if (isPlainObject(envelope) && typeof envelope.eventType === 'string' && Array.isArray(supportedEventTypes)) {
    const matched = supportedEventTypes.some((t) => t.toLowerCase() === envelope.eventType.trim().toLowerCase());
    if (!matched) {
      errors.push(`ledgerEvent.eventType: unsupported ledger event type "${envelope.eventType}"`);
    }
  }

  let payloadSchemaId = null;
  if (isPlainObject(envelope) && isPlainObject(envelope.payload) && typeof envelope.eventType === 'string' && envelope.eventType.trim()) {
    const payloadSchema = buildLedgerEventPayloadSchema(envelope.eventType.trim());
    payloadSchemaId = payloadSchema.$id;
    const payloadRes = validateAgainstSchema(payloadSchema, envelope.payload, {
      path: `ledgerEvent(${envelope.eventType.trim()}).payload`,
    });
    errors.push(...payloadRes.errors);
  }

  if (isPlainObject(envelope) &&
      String(envelope.eventType || '').trim().toUpperCase() === 'STOCK_INVENTORY_COST_REVALUED' &&
      isPlainObject(envelope.payload)) {
    const { recordedCostCents, recalculatedCostCents, costDeltaCents } = envelope.payload;
    if (Number.isSafeInteger(recordedCostCents) &&
        Number.isSafeInteger(recalculatedCostCents) &&
        Number.isSafeInteger(costDeltaCents)) {
      if (costDeltaCents !== recalculatedCostCents - recordedCostCents) {
        errors.push('ledgerEvent(STOCK_INVENTORY_COST_REVALUED).payload.costDeltaCents: must equal recalculatedCostCents minus recordedCostCents');
      }
      if (costDeltaCents === 0) {
        errors.push('ledgerEvent(STOCK_INVENTORY_COST_REVALUED).payload.costDeltaCents: zero-delta revaluations are forbidden');
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    schemaId: payloadSchemaId || LIVE_LEDGER_EVENT_ENVELOPE_SCHEMA.$id,
  };
}

/**
 * Canonical machine-readable schemas for distinct non-posting cross-module interactions
 * (queries, acknowledgements, handoffs, governance audit v2, platform change packages).
 */
export const NON_POSTING_INTERACTION_SCHEMAS = Object.freeze({
  'payroll.ack.deduction_acknowledged': Object.freeze({
    $id: 'entry://schemas/payroll/ack/deduction-acknowledged/v1',
    request: {
      type: 'object',
      required: ['idempotencyKey', 'payrollRunId', 'effectiveDate'],
      properties: {
        idempotencyKey: { type: 'string', minLength: 1 },
        payrollRunId: { type: ['integer', 'string'] },
        effectiveDate: { type: 'string', format: 'date' },
        deductionCents: { type: 'integer', minimum: 0 },
      },
    },
    response: {
      type: 'object',
      required: ['acknowledged'],
      properties: { acknowledged: { type: 'boolean' } },
    },
  }),
  'treasury.ack.provider_remittance': Object.freeze({
    $id: 'entry://schemas/treasury/ack/provider-remittance/v1',
    request: {
      type: 'object',
      required: ['idempotencyKey', 'remittanceDate'],
      properties: {
        idempotencyKey: { type: 'string', minLength: 1 },
        remittanceDate: { type: 'string', format: 'date' },
        amountCents: { type: 'integer', minimum: 0 },
      },
    },
    response: {
      type: 'object',
      required: ['acknowledged'],
      properties: { acknowledged: { type: 'boolean' } },
    },
  }),
  'books.query.control_balances': Object.freeze({
    $id: 'entry://schemas/books/query/control-balances/v1.1',
    request: {
      type: 'object',
      required: ['ledgerId'],
      properties: {
        ledgerId: { type: 'integer', minimum: 1 },
        asOfDate: { type: 'string', format: 'date' },
      },
    },
    response: {
      type: 'object',
      required: ['balances'],
      properties: {
        balances: { type: 'array', items: { type: 'object' } },
      },
    },
  }),
  'loans.query.treasury_cleared_balance': Object.freeze({
    $id: 'entry://schemas/loans/query/treasury-cleared-balance/v1',
    request: {
      type: 'object',
      required: ['ledgerId'],
      properties: {
        ledgerId: { type: 'integer', minimum: 1 },
        asOfDate: { type: 'string', format: 'date' },
      },
    },
    response: {
      type: 'object',
      required: ['clearedBalanceCents'],
      properties: {
        clearedBalanceCents: { type: 'integer' },
        asOfDate: { type: 'string', format: 'date' },
      },
    },
  }),
  'payables.handoff.treasury_batch': Object.freeze({
    $id: 'entry://schemas/payables/handoff/treasury-batch/v1',
    request: {
      type: 'object',
      required: ['batchId', 'ledgerId', 'items'],
      properties: {
        batchId: { type: ['integer', 'string'] },
        ledgerId: { type: 'integer', minimum: 1 },
        items: { type: 'array', minItems: 1, items: { type: 'object' } },
      },
    },
    response: {
      type: 'object',
      required: ['accepted'],
      properties: { accepted: { type: 'boolean' } },
    },
  }),
  'tax.query.books_workpapers': Object.freeze({
    $id: 'entry://schemas/tax/query/books-workpapers/v1',
    request: {
      type: 'object',
      required: ['ledgerId', 'periodStart', 'periodEnd'],
      properties: {
        ledgerId: { type: 'integer', minimum: 1 },
        periodStart: { type: 'string', format: 'date' },
        periodEnd: { type: 'string', format: 'date' },
      },
    },
    response: {
      type: 'object',
      required: ['workpaper'],
      properties: { workpaper: { type: 'object' } },
    },
  }),
  'loan.ingest.tax_interest_summary': Object.freeze({
    $id: 'entry://schemas/loan/event/tax-interest-summary/v1',
    request: {
      type: 'object',
      required: ['loanId', 'fiscalYear', 'interestCents'],
      properties: {
        loanId: { type: ['integer', 'string'] },
        fiscalYear: { type: 'string', minLength: 4 },
        interestCents: { type: 'integer' },
      },
    },
    response: {
      type: 'object',
      required: ['ingested'],
      properties: { ingested: { type: 'boolean' } },
    },
  }),
  'stock.direct.perpetual_inventory': Object.freeze({
    $id: 'entry://schemas/stock/command/perpetual-inventory/v1',
    request: {
      type: 'object',
      required: ['ledgerId', 'effectiveDate', 'quantity', 'unitCostCents'],
      properties: {
        ledgerId: { type: 'integer', minimum: 1 },
        effectiveDate: { type: 'string', format: 'date' },
        quantity: { type: 'number', exclusiveMinimum: 0 },
        unitCostCents: { type: 'integer', minimum: 0 },
      },
    },
    response: {
      type: 'object',
      required: ['journalEntryId'],
      properties: { journalEntryId: { type: 'integer', minimum: 1 } },
    },
  }),
  'catalog.platform.change_package_promote': Object.freeze({
    $id: 'entry://schemas/catalog/command/change-package-promote/v1',
    request: {
      type: 'object',
      required: ['packageId', 'promotionCorrelationId', 'sha256'],
      properties: {
        packageId: { type: 'string', minLength: 1 },
        promotionCorrelationId: { type: 'string', minLength: 1 },
        sha256: { type: 'string', minLength: 64, maxLength: 64 },
      },
    },
    response: {
      type: 'object',
      required: ['applied', 'promotionCorrelationId'],
      properties: {
        applied: { type: 'boolean' },
        promotionCorrelationId: { type: 'string', minLength: 1 },
      },
    },
  }),
  'books.governance_audit.v2': Object.freeze({
    $id: 'entry://schemas/books/governance-audit/v2',
    request: {
      type: 'object',
      required: [
        'schemaVersion', 'targetKind', 'eventType', 'sourceEventId',
        'scope', 'target', 'actor', 'activeDuty', 'reason', 'occurredAt',
        'requestId', 'correlationId', 'payloadHash', 'after',
      ],
      properties: {
        schemaVersion: { type: 'integer', enum: [2] },
        targetKind: { type: 'string', enum: ['ACCOUNT_CONTROL_CONFIGURATION', 'CONTROL_ACCOUNT_ROLE_ASSIGNMENT'] },
        eventType: { type: 'string', enum: ['books.control_account.configured', 'books.control_account.role_assigned'] },
        sourceEventId: { type: 'string', minLength: 1 },
        occurredAt: { type: 'string', format: 'date-time' },
        payloadHash: { type: 'string', minLength: 64, maxLength: 64 },
      },
    },
    response: {
      type: 'object',
      required: ['receiptRef', 'auditLogId', 'sourceEventId'],
      properties: {
        receiptRef: { type: 'string', minLength: 1 },
        auditLogId: { type: 'integer', minimum: 1 },
        sourceEventId: { type: 'string', minLength: 1 },
        idempotentReplay: { type: 'boolean' },
      },
    },
  }),
});
 },
        recordedCostCents: { type: 'integer', minimum: 0 },
        recalculatedCostCents: { type: 'integer', minimum: 0 },
        costDeltaCents: { type: 'integer' },
      },
    });
  }
  if (String(eventType).trim().toUpperCase() === 'STOCK_INVENTORY_MOVEMENT_REVERSED') {
    return Object.freeze({
      $id: `entry://schemas/books/ledger-event/${slug}/v1`,
      type: 'object',
      required: ['originalMovementId', 'originalBooksEventId', 'originalJournalEntryId', 'compensatingMovementId', 'originalEventType', 'reason', 'reversalDate'],
      forbiddenProperties: [...FORBIDDEN_RAW_POSTING_KEYS, ...FORBIDDEN_TRUST_SPOOF_KEYS],
      properties: {
        originalMovementId: { type: 'integer', minimum: 1 },
        originalBooksEventId: { type: 'integer', minimum: 1 },
        originalJournalEntryId: { type: 'integer', minimum: 1 },
        compensatingMovementId: { type: 'integer', minimum: 1 },
        originalEventType: { type: 'string', enum: ['STOCK_INVENTORY_PURCHASED', 'STOCK_INVENTORY_SOLD', 'STOCK_INVENTORY_COUNT_ADJUSTED'] },
        reason: { type: 'string', minLength: 10, maxLength: 200 },
        reversalDate: { type: 'string', format: 'date' },
      },
    });
  }
  return Object.freeze({
    $id: `entry://schemas/books/ledger-event/${slug}/v1`,
    type: 'object',
    forbiddenProperties: [...FORBIDDEN_RAW_POSTING_KEYS, ...FORBIDDEN_TRUST_SPOOF_KEYS],
    properties: {
      currency: { type: 'string', minLength: 3, maxLength: 3 },
      currencyCode: { type: 'string', minLength: 3, maxLength: 3 },
      transactionCurrency: { type: 'string', minLength: 3, maxLength: 3 },
      effectiveDate: { type: 'string', format: 'date' },
      postingDate: { type: 'string', format: 'date' },
      amountCents: { type: 'integer' },
      totalCents: { type: 'integer' },
      principalCents: { type: 'integer' },
      interestCents: { type: 'integer' },
      taxCents: { type: 'integer' },
      feeCents: { type: 'integer' },
      lines: {
        type: 'array',
        items: {
          type: 'object',
          forbiddenProperties: ['debit', 'credit', 'debitCents', 'creditCents'],
        },
      },
    },
  });
}

/**
 * Canonical schema for live Books ledger-event requests (`POST /api/v1/ledger-events`),
 * preserving live `eventVersion` (integer 1) and the mixed-case `SUPPORTED_LEDGER_EVENT_TYPES`
 * vocabulary (#1131 AC-01.2, AC-02.1, AC-03.1).
 */
export const LIVE_LEDGER_EVENT_ENVELOPE_SCHEMA = Object.freeze({
  $id: 'entry://schemas/books/ledger-event-envelope/v1',
  type: 'object',
  required: ['eventVersion', 'eventType', 'sourceSystem', 'idempotencyKey', 'ledgerId', 'effectiveDate', 'payload'],
  forbiddenProperties: FORBIDDEN_TRUST_SPOOF_KEYS,
  properties: {
    eventVersion: { type: 'integer', enum: [1] },
    eventType: { type: 'string', minLength: 1, maxLength: 100 },
    sourceSystem: { type: 'string', minLength: 1, maxLength: 80 },
    idempotencyKey: { type: 'string', minLength: 1, maxLength: 256 },
    ledgerId: { type: 'integer', minimum: 1 },
    effectiveDate: { type: 'string', format: 'date' },
    payload: { type: 'object' },
  },
});

/**
 * Validate a live Books ledger-event envelope and its event payload fail-closed.
 *
 * @param {object} envelope
 * @param {{ supportedEventTypes?: readonly string[] }} [options]
 * @returns {{ valid: boolean, errors: string[], schemaId: string | null }}
 */
export function validateLiveLedgerEventContract(envelope, { supportedEventTypes = null } = {}) {
  const envRes = validateAgainstSchema(LIVE_LEDGER_EVENT_ENVELOPE_SCHEMA, envelope, { path: 'ledgerEvent' });
  const errors = [...envRes.errors];

  if (isPlainObject(envelope) && typeof envelope.eventType === 'string' && Array.isArray(supportedEventTypes)) {
    const matched = supportedEventTypes.some((t) => t.toLowerCase() === envelope.eventType.trim().toLowerCase());
    if (!matched) {
      errors.push(`ledgerEvent.eventType: unsupported ledger event type "${envelope.eventType}"`);
    }
  }

  let payloadSchemaId = null;
  if (isPlainObject(envelope) && isPlainObject(envelope.payload) && typeof envelope.eventType === 'string' && envelope.eventType.trim()) {
    const payloadSchema = buildLedgerEventPayloadSchema(envelope.eventType.trim());
    payloadSchemaId = payloadSchema.$id;
    const payloadRes = validateAgainstSchema(payloadSchema, envelope.payload, {
      path: `ledgerEvent(${envelope.eventType.trim()}).payload`,
    });
    errors.push(...payloadRes.errors);
  }

  return {
    valid: errors.length === 0,
    errors,
    schemaId: payloadSchemaId || LIVE_LEDGER_EVENT_ENVELOPE_SCHEMA.$id,
  };
}

/**
 * Canonical machine-readable schemas for distinct non-posting cross-module interactions
 * (queries, acknowledgements, handoffs, governance audit v2, platform change packages).
 */
export const NON_POSTING_INTERACTION_SCHEMAS = Object.freeze({
  'payroll.ack.deduction_acknowledged': Object.freeze({
    $id: 'entry://schemas/payroll/ack/deduction-acknowledged/v1',
    request: {
      type: 'object',
      required: ['idempotencyKey', 'payrollRunId', 'effectiveDate'],
      properties: {
        idempotencyKey: { type: 'string', minLength: 1 },
        payrollRunId: { type: ['integer', 'string'] },
        effectiveDate: { type: 'string', format: 'date' },
        deductionCents: { type: 'integer', minimum: 0 },
      },
    },
    response: {
      type: 'object',
      required: ['acknowledged'],
      properties: { acknowledged: { type: 'boolean' } },
    },
  }),
  'treasury.ack.provider_remittance': Object.freeze({
    $id: 'entry://schemas/treasury/ack/provider-remittance/v1',
    request: {
      type: 'object',
      required: ['idempotencyKey', 'remittanceDate'],
      properties: {
        idempotencyKey: { type: 'string', minLength: 1 },
        remittanceDate: { type: 'string', format: 'date' },
        amountCents: { type: 'integer', minimum: 0 },
      },
    },
    response: {
      type: 'object',
      required: ['acknowledged'],
      properties: { acknowledged: { type: 'boolean' } },
    },
  }),
  'books.query.control_balances': Object.freeze({
    $id: 'entry://schemas/books/query/control-balances/v1.1',
    request: {
      type: 'object',
      required: ['ledgerId'],
      properties: {
        ledgerId: { type: 'integer', minimum: 1 },
        asOfDate: { type: 'string', format: 'date' },
      },
    },
    response: {
      type: 'object',
      required: ['balances'],
      properties: {
        balances: { type: 'array', items: { type: 'object' } },
      },
    },
  }),
  'loans.query.treasury_cleared_balance': Object.freeze({
    $id: 'entry://schemas/loans/query/treasury-cleared-balance/v1',
    request: {
      type: 'object',
      required: ['ledgerId'],
      properties: {
        ledgerId: { type: 'integer', minimum: 1 },
        asOfDate: { type: 'string', format: 'date' },
      },
    },
    response: {
      type: 'object',
      required: ['clearedBalanceCents'],
      properties: {
        clearedBalanceCents: { type: 'integer' },
        asOfDate: { type: 'string', format: 'date' },
      },
    },
  }),
  'payables.handoff.treasury_batch': Object.freeze({
    $id: 'entry://schemas/payables/handoff/treasury-batch/v1',
    request: {
      type: 'object',
      required: ['batchId', 'ledgerId', 'items'],
      properties: {
        batchId: { type: ['integer', 'string'] },
        ledgerId: { type: 'integer', minimum: 1 },
        items: { type: 'array', minItems: 1, items: { type: 'object' } },
      },
    },
    response: {
      type: 'object',
      required: ['accepted'],
      properties: { accepted: { type: 'boolean' } },
    },
  }),
  'tax.query.books_workpapers': Object.freeze({
    $id: 'entry://schemas/tax/query/books-workpapers/v1',
    request: {
      type: 'object',
      required: ['ledgerId', 'periodStart', 'periodEnd'],
      properties: {
        ledgerId: { type: 'integer', minimum: 1 },
        periodStart: { type: 'string', format: 'date' },
        periodEnd: { type: 'string', format: 'date' },
      },
    },
    response: {
      type: 'object',
      required: ['workpaper'],
      properties: { workpaper: { type: 'object' } },
    },
  }),
  'loan.ingest.tax_interest_summary': Object.freeze({
    $id: 'entry://schemas/loan/event/tax-interest-summary/v1',
    request: {
      type: 'object',
      required: ['loanId', 'fiscalYear', 'interestCents'],
      properties: {
        loanId: { type: ['integer', 'string'] },
        fiscalYear: { type: 'string', minLength: 4 },
        interestCents: { type: 'integer' },
      },
    },
    response: {
      type: 'object',
      required: ['ingested'],
      properties: { ingested: { type: 'boolean' } },
    },
  }),
  'stock.direct.perpetual_inventory': Object.freeze({
    $id: 'entry://schemas/stock/command/perpetual-inventory/v1',
    request: {
      type: 'object',
      required: ['ledgerId', 'effectiveDate', 'quantity', 'unitCostCents'],
      properties: {
        ledgerId: { type: 'integer', minimum: 1 },
        effectiveDate: { type: 'string', format: 'date' },
        quantity: { type: 'number', exclusiveMinimum: 0 },
        unitCostCents: { type: 'integer', minimum: 0 },
      },
    },
    response: {
      type: 'object',
      required: ['journalEntryId'],
      properties: { journalEntryId: { type: 'integer', minimum: 1 } },
    },
  }),
  'catalog.platform.change_package_promote': Object.freeze({
    $id: 'entry://schemas/catalog/command/change-package-promote/v1',
    request: {
      type: 'object',
      required: ['packageId', 'promotionCorrelationId', 'sha256'],
      properties: {
        packageId: { type: 'string', minLength: 1 },
        promotionCorrelationId: { type: 'string', minLength: 1 },
        sha256: { type: 'string', minLength: 64, maxLength: 64 },
      },
    },
    response: {
      type: 'object',
      required: ['applied', 'promotionCorrelationId'],
      properties: {
        applied: { type: 'boolean' },
        promotionCorrelationId: { type: 'string', minLength: 1 },
      },
    },
  }),
  'books.governance_audit.v2': Object.freeze({
    $id: 'entry://schemas/books/governance-audit/v2',
    request: {
      type: 'object',
      required: [
        'schemaVersion', 'targetKind', 'eventType', 'sourceEventId',
        'scope', 'target', 'actor', 'activeDuty', 'reason', 'occurredAt',
        'requestId', 'correlationId', 'payloadHash', 'after',
      ],
      properties: {
        schemaVersion: { type: 'integer', enum: [2] },
        targetKind: { type: 'string', enum: ['ACCOUNT_CONTROL_CONFIGURATION', 'CONTROL_ACCOUNT_ROLE_ASSIGNMENT'] },
        eventType: { type: 'string', enum: ['books.control_account.configured', 'books.control_account.role_assigned'] },
        sourceEventId: { type: 'string', minLength: 1 },
        occurredAt: { type: 'string', format: 'date-time' },
        payloadHash: { type: 'string', minLength: 64, maxLength: 64 },
      },
    },
    response: {
      type: 'object',
      required: ['receiptRef', 'auditLogId', 'sourceEventId'],
      properties: {
        receiptRef: { type: 'string', minLength: 1 },
        auditLogId: { type: 'integer', minimum: 1 },
        sourceEventId: { type: 'string', minLength: 1 },
        idempotentReplay: { type: 'boolean' },
      },
    },
  }),
});
