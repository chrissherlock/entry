/**
 * Immutable Books ledger-event payload schemas owned by Entry.Treasury and Entry.Loan.
 * These source-controlled v1 artifacts are composed into the canonical Books
 * registry and selected by the live receiver through exact ACTIVE pair lookup.
 * Producerless declarations preserve only the receiver-observed open-object boundary; no producer fields are invented.
 */
const ARTIFACT_PATH = 'src/models/shared/books-ledger-event-schemas/treasury-and-loans.js';
function deepFreeze(value) { if (value && typeof value === 'object' && !Object.isFrozen(value)) { Object.freeze(value); for (const child of Object.values(value)) deepFreeze(child); } return value; }
function registration({ contractId, eventType, eventVersion = 1, exportKey = eventType, schemaId, schemaSha256, businessOwner, implementationStatus, producers, evidence, schema }) {
 return deepFreeze({ contractId, eventType, eventVersion, schemaId, schemaArtifact: { path: ARTIFACT_PATH, exportName: `TREASURY_AND_LOAN_LEDGER_EVENT_SCHEMA_REGISTRATIONS.${exportKey}.schema` }, schemaSha256, businessOwner, producers, receiver: { module: 'entry.books', boundary: 'POST /api/v1/ledger-events', source: 'src/models/accounting/ledger-events.js::createLedgerEventsService().processLedgerEvent()' }, lifecycleStatus: 'ACTIVE', implementationStatus, evidence, replacement: null, schema });
}
export const TREASURY_AND_LOAN_LEDGER_EVENT_SCHEMA_REGISTRATIONS = deepFreeze({
 TREASURY_OPENING_RECORDED: registration({
  contractId: 'books.event.treasury.opening.recorded.v1', eventType: 'TREASURY_OPENING_RECORDED',
  schemaId: 'entry://schemas/books/ledger-event/treasury.opening.recorded/v1', schemaSha256: '2f6cbd4e30102d9d36d5b8cf6f89c7655dd24b0478cf1285bc193a53df2ba56b',
  businessOwner: 'entry.treasury', implementationStatus: 'PARTIAL', producers: [{"module":"entry.treasury","sourcePath":"apps/treasury/service.js","sourceActionRef":"recordTransaction()","outboxTable":"treasury_events_outbox"}],
  evidence: ["apps/treasury/service.js::recordTransaction()","src/models/accounting/ledger-events.js::createLedgerEventsService().processLedgerEvent()","test/integration/modules/treasury/treasury-balances.test.js"], schema: {
    "$id": "entry://schemas/books/ledger-event/treasury.opening.recorded/v1",
    "type": "object",
    "additionalProperties": false,
    "required": [
      "accountId",
      "transactionId",
      "amountCents"
    ],
    "properties": {
      "accountId": {
        "type": "integer",
        "minimum": 1
      },
      "transactionId": {
        "type": "integer",
        "minimum": 1
      },
      "amountCents": {
        "type": "integer",
        "minimum": 0
      },
      "debitAccountId": {
        "type": "integer",
        "minimum": 1
      },
      "creditAccountId": {
        "type": "integer",
        "minimum": 1
      }
    },
    "forbiddenProperties": [
      "journalLines",
      "postingLines",
      "glLines",
      "debits",
      "credits",
      "trustedProducer",
      "verifiedSignature",
      "bypassAuth"
    ]
  },
 }),
 TREASURY_TRANSFER_SETTLED: registration({
  contractId: 'books.event.treasury.transfer.settled.v1', eventType: 'TREASURY_TRANSFER_SETTLED',
  schemaId: 'entry://schemas/books/ledger-event/treasury.transfer.settled/v1', schemaSha256: '37d72c66149d360b62868042c50e370e5ab483aa07a13a7c1d3aafb5dcd33aef',
  businessOwner: 'entry.treasury', implementationStatus: 'IMPLEMENTED', producers: [{"module":"entry.treasury","sourcePath":"apps/treasury/service.js","sourceActionRef":"recordTransaction()","outboxTable":"treasury_events_outbox"}],
  evidence: ["apps/treasury/service.js::recordTransaction()","src/models/accounting/ledger-events.js::createLedgerEventsService().processLedgerEvent()","test/integration/modules/treasury/treasury-balances.test.js"], schema: {
    "$id": "entry://schemas/books/ledger-event/treasury.transfer.settled/v1",
    "type": "object",
    "additionalProperties": false,
    "required": [
      "accountId",
      "transactionId",
      "amountCents"
    ],
    "properties": {
      "accountId": {
        "type": "integer",
        "minimum": 1
      },
      "transactionId": {
        "type": "integer",
        "minimum": 1
      },
      "amountCents": {
        "type": "integer",
        "minimum": 0
      },
      "debitAccountId": {
        "type": "integer",
        "minimum": 1
      },
      "creditAccountId": {
        "type": "integer",
        "minimum": 1
      }
    },
    "forbiddenProperties": [
      "journalLines",
      "postingLines",
      "glLines",
      "debits",
      "credits",
      "trustedProducer",
      "verifiedSignature",
      "bypassAuth"
    ]
  },
 }),
 TREASURY_AR_RECEIPT_SETTLED: registration({
  contractId: 'books.event.treasury.ar.receipt.settled.v1', eventType: 'TREASURY_AR_RECEIPT_SETTLED',
  schemaId: 'entry://schemas/books/ledger-event/treasury.ar.receipt.settled/v1', schemaSha256: 'd8b3440b44b13ecfe790f509e9f6293f290cfaade297f46e4e09ea9a7b5f3184',
  businessOwner: 'entry.treasury', implementationStatus: 'PARTIAL', producers: [{"module":"entry.treasury","sourcePath":"apps/treasury/service.js","sourceActionRef":"settleReceivablesReceipt()","outboxTable":"treasury_events_outbox"}],
  evidence: ["apps/treasury/service.js::settleReceivablesReceipt()","src/models/accounting/ledger-events.js::createLedgerEventsService().processLedgerEvent()","docs/adr/0016-receivables-cash-settlement-across-treasury-and-books.md","test/integration/cross-module/payables-treasury-books-settlement-return.test.js"], schema: {
    "$id": "entry://schemas/books/ledger-event/treasury.ar.receipt.settled/v1",
    "type": "object",
    "additionalProperties": false,
    "required": [
      "transactionId",
      "treasuryTransactionId",
      "treasuryAccountId",
      "bankGlAccountId",
      "statementLineId",
      "statementImportId",
      "statementFileSha256",
      "sourceArReceiptEventId",
      "amountCents",
      "currency"
    ],
    "properties": {
      "transactionId": {
        "type": "integer",
        "minimum": 1
      },
      "treasuryTransactionId": {
        "type": "integer",
        "minimum": 1
      },
      "treasuryAccountId": {
        "type": "integer",
        "minimum": 1
      },
      "bankGlAccountId": {
        "type": "integer",
        "minimum": 1
      },
      "statementLineId": {
        "type": "integer",
        "minimum": 1
      },
      "statementImportId": {
        "type": "integer",
        "minimum": 1
      },
      "statementFileSha256": {
        "type": "string",
        "minLength": 64,
        "maxLength": 64
      },
      "sourceArReceiptEventId": {
        "type": "integer",
        "minimum": 1
      },
      "amountCents": {
        "type": "integer",
        "minimum": 1
      },
      "currency": {
        "type": "string",
        "minLength": 3,
        "maxLength": 3
      }
    },
    "forbiddenProperties": [
      "journalLines",
      "postingLines",
      "glLines",
      "debits",
      "credits",
      "trustedProducer",
      "verifiedSignature",
      "bypassAuth"
    ]
  },
 }),
 TREASURY_PROVIDER_PAYMENT_POSTED: registration({
  contractId: 'books.event.treasury.provider.payment.posted.v1', eventType: 'TREASURY_PROVIDER_PAYMENT_POSTED',
  schemaId: 'entry://schemas/books/ledger-event/treasury.provider.payment.posted/v1', schemaSha256: '112a378fa1f5aa1a87f62fdbdaeebc1e1338769cc25eb8ea5365de86936b65a1',
  businessOwner: 'entry.treasury', implementationStatus: 'IMPLEMENTED', producers: [{"module":"entry.treasury","sourcePath":"apps/treasury/service.js","sourceActionRef":"enqueueStatementBackedEvent()","outboxTable":"treasury_events_outbox"}],
  evidence: ["apps/treasury/service.js::enqueueStatementBackedEvent()","src/models/accounting/ledger-events.js::createLedgerEventsService().processLedgerEvent()","test/integration/modules/treasury/provider-payment-books-posting.test.js"], schema: {
    "$id": "entry://schemas/books/ledger-event/treasury.provider.payment.posted/v1",
    "type": "object",
    "additionalProperties": false,
    "required": [
      "contractVersion",
      "paymentId",
      "sourceAccountId",
      "bankGlAccountId",
      "transactionId",
      "statementImportId",
      "statementFileSha256",
      "sourceFormat",
      "parserVersion",
      "statementLineId",
      "lineNumber",
      "parsedRecordSha256",
      "externalReference",
      "signedAmountCents",
      "amountCents",
      "currency",
      "valueDate",
      "postedDate",
      "counterpartyName",
      "description"
    ],
    "properties": {
      "contractVersion": { "type": "integer", "minimum": 1 },
      "paymentId": { "type": "integer", "minimum": 1 },
      "sourceAccountId": { "type": "integer", "minimum": 1 },
      "bankGlAccountId": { "type": "integer", "minimum": 1 },
      "transactionId": { "type": "integer", "minimum": 1 },
      "statementImportId": { "type": "integer", "minimum": 1 },
      "statementFileSha256": { "type": "string", "pattern": "^[a-f0-9]{64}$" },
      "sourceFormat": { "type": "string", "enum": ["CSV"] },
      "parserVersion": { "type": "string", "minLength": 1 },
      "statementLineId": { "type": "integer", "minimum": 1 },
      "lineNumber": { "type": "integer", "minimum": 1 },
      "parsedRecordSha256": { "type": "string", "pattern": "^[a-f0-9]{64}$" },
      "externalReference": { "type": "string", "minLength": 1 },
      "signedAmountCents": { "type": "integer" },
      "amountCents": { "type": "integer", "minimum": 1 },
      "currency": { "type": "string", "pattern": "^[A-Z]{3}$" },
      "valueDate": { "type": "string", "format": "date" },
      "postedDate": { "type": "string", "format": "date" },
      "counterpartyName": { "type": "string", "minLength": 1 },
      "description": { "type": "string" }
    },
    "forbiddenProperties": [
      "journalLines",
      "postingLines",
      "glLines",
      "debits",
      "credits",
      "trustedProducer",
      "verifiedSignature",
      "bypassAuth",
      "debitAccountId",
      "creditAccountId"
    ]
  },
 }),
 TREASURY_AP_PAYMENT_SETTLED: registration({
  contractId: 'books.event.treasury.ap.payment.settled.v1', eventType: 'TREASURY_AP_PAYMENT_SETTLED',
  schemaId: 'entry://schemas/books/ledger-event/treasury.ap.payment.settled/v1', schemaSha256: '0403f580aa13cfb1480c7e454f67e1fb35c4c4310724908ed67ecd80f3fc452a',
  businessOwner: 'entry.treasury', implementationStatus: 'PARTIAL', producers: [{"module":"entry.treasury","sourcePath":"apps/treasury/service.js","sourceActionRef":"settlePayablesPaymentWithBankEvidence()","outboxTable":null}],
  evidence: ["apps/treasury/service.js::settlePayablesPaymentWithBankEvidence()","src/models/accounting/ledger-events.js::createLedgerEventsService().processLedgerEvent()","docs/adr/0027-supplier-payment-settlement-across-payables-treasury-and-books.md","test/integration/accounting/treasury-ap-payment-settlement.test.js"], schema: {
    "$id": "entry://schemas/books/ledger-event/treasury.ap.payment.settled/v1",
    "type": "object",
    "additionalProperties": false,
    "required": [
      "contractVersion",
      "bankGlAccountId",
      "payables",
      "booksInvoice",
      "treasuryPayment",
      "treasuryTransaction",
      "statementEvidence"
    ],
    "properties": {
      "contractVersion": {
        "type": "integer",
        "enum": [
          1
        ]
      },
      "bankGlAccountId": {
        "type": "integer",
        "minimum": 1
      },
      "payables": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "paymentBatchId",
          "paymentItemId",
          "invoiceId",
          "supplierId",
          "paymentItemIdempotencyKey",
          "handoffEventId",
          "handoffPayloadSha256"
        ],
        "properties": {
          "paymentBatchId": {
            "type": "integer",
            "minimum": 1
          },
          "paymentItemId": {
            "type": "integer",
            "minimum": 1
          },
          "invoiceId": {
            "type": "integer",
            "minimum": 1
          },
          "supplierId": {
            "type": "integer",
            "minimum": 1
          },
          "paymentItemIdempotencyKey": {
            "type": "string",
            "minLength": 1
          },
          "handoffEventId": {
            "type": "string",
            "minLength": 1
          },
          "handoffPayloadSha256": {
            "type": "string",
            "minLength": 64,
            "maxLength": 64
          }
        },
        "forbiddenProperties": [
          "journalLines",
          "postingLines",
          "glLines",
          "debits",
          "credits",
          "trustedProducer",
          "verifiedSignature",
          "bypassAuth"
        ]
      },
      "booksInvoice": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "ledgerEventId",
          "journalEntryId",
          "amountCents",
          "currency"
        ],
        "properties": {
          "ledgerEventId": {
            "type": "integer",
            "minimum": 1
          },
          "journalEntryId": {
            "type": "integer",
            "minimum": 1
          },
          "amountCents": {
            "type": "integer",
            "minimum": 1
          },
          "currency": {
            "type": "string",
            "minLength": 3,
            "maxLength": 3
          }
        },
        "forbiddenProperties": [
          "journalLines",
          "postingLines",
          "glLines",
          "debits",
          "credits",
          "trustedProducer",
          "verifiedSignature",
          "bypassAuth"
        ]
      },
      "treasuryPayment": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "paymentId",
          "treasuryAccountId",
          "executionReference",
          "executionRecordedAt"
        ],
        "properties": {
          "paymentId": {
            "type": "integer",
            "minimum": 1
          },
          "treasuryAccountId": {
            "type": "integer",
            "minimum": 1
          },
          "executionReference": {
            "type": "string",
            "minLength": 1
          },
          "executionRecordedAt": {
            "type": "string",
            "format": "date-time"
          }
        },
        "forbiddenProperties": [
          "journalLines",
          "postingLines",
          "glLines",
          "debits",
          "credits",
          "trustedProducer",
          "verifiedSignature",
          "bypassAuth"
        ]
      },
      "treasuryTransaction": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "transactionId",
          "amountCents",
          "currency",
          "externalReference",
          "valueDate"
        ],
        "properties": {
          "transactionId": {
            "type": "integer",
            "minimum": 1
          },
          "amountCents": {
            "type": "integer",
            "minimum": 1
          },
          "currency": {
            "type": "string",
            "minLength": 3,
            "maxLength": 3
          },
          "externalReference": {
            "type": "string",
            "minLength": 1
          },
          "valueDate": {
            "type": "string",
            "format": "date"
          }
        },
        "forbiddenProperties": [
          "journalLines",
          "postingLines",
          "glLines",
          "debits",
          "credits",
          "trustedProducer",
          "verifiedSignature",
          "bypassAuth"
        ]
      },
      "statementEvidence": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "statementImportId",
          "statementFileSha256",
          "sourceFormat",
          "parserVersion",
          "statementLineId",
          "lineNumber",
          "parsedRecordSha256",
          "signedAmountCents",
          "currency",
          "externalReference",
          "valueDate"
        ],
        "properties": {
          "statementImportId": {
            "type": "integer",
            "minimum": 1
          },
          "statementFileSha256": {
            "type": "string",
            "minLength": 64,
            "maxLength": 64
          },
          "sourceFormat": {
            "type": "string",
            "minLength": 1
          },
          "parserVersion": {
            "type": "string",
            "minLength": 1
          },
          "statementLineId": {
            "type": "integer",
            "minimum": 1
          },
          "lineNumber": {
            "type": "integer",
            "minimum": 1
          },
          "parsedRecordSha256": {
            "type": "string",
            "minLength": 64,
            "maxLength": 64
          },
          "signedAmountCents": {
            "type": "integer"
          },
          "currency": {
            "type": "string",
            "minLength": 3,
            "maxLength": 3
          },
          "externalReference": {
            "type": "string",
            "minLength": 1
          },
          "valueDate": {
            "type": "string",
            "format": "date"
          }
        },
        "forbiddenProperties": [
          "journalLines",
          "postingLines",
          "glLines",
          "debits",
          "credits",
          "trustedProducer",
          "verifiedSignature",
          "bypassAuth"
        ]
      }
    },
    "forbiddenProperties": [
      "journalLines",
      "postingLines",
      "glLines",
      "debits",
      "credits",
      "trustedProducer",
      "verifiedSignature",
      "bypassAuth"
    ]
  },
 }),
 TREASURY_AP_PAYMENT_RETURNED: registration({
  contractId: 'books.event.treasury.ap.payment.returned.v1', eventType: 'TREASURY_AP_PAYMENT_RETURNED',
  schemaId: 'entry://schemas/books/ledger-event/treasury.ap.payment.returned/v1', schemaSha256: '5618f5d84806525459ebcf1722f4caa77bf10213ac4b26b65397a15912b5e355',
  businessOwner: 'entry.treasury', implementationStatus: 'PARTIAL', producers: [{"module":"entry.treasury","sourcePath":"apps/treasury/service.js","sourceActionRef":"returnSettledPayablesPaymentWithBankEvidence()","outboxTable":null}],
  evidence: ["apps/treasury/service.js::returnSettledPayablesPaymentWithBankEvidence()","src/models/accounting/ledger-events.js::createLedgerEventsService().processLedgerEvent()","docs/adr/0027-supplier-payment-settlement-across-payables-treasury-and-books.md","test/integration/cross-module/payables-treasury-books-settlement-return.test.js"], schema: {
    "$id": "entry://schemas/books/ledger-event/treasury.ap.payment.returned/v1",
    "type": "object",
    "additionalProperties": false,
    "required": [
      "contractVersion",
      "originalSettlement",
      "returnEvidence"
    ],
    "properties": {
      "contractVersion": {
        "type": "integer",
        "enum": [
          1
        ]
      },
      "originalSettlement": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "treasuryEventId",
          "booksSettlementRegisterId",
          "booksLedgerEventId",
          "booksJournalEntryId",
          "payablesPaymentBatchId",
          "payablesPaymentItemId",
          "invoiceId",
          "supplierId",
          "treasuryPaymentId",
          "outgoingTreasuryTransactionId",
          "outgoingStatementImportId",
          "outgoingStatementLineId"
        ],
        "properties": {
          "treasuryEventId": {
            "type": "string",
            "minLength": 1
          },
          "booksSettlementRegisterId": {
            "type": "integer",
            "minimum": 1
          },
          "booksLedgerEventId": {
            "type": "integer",
            "minimum": 1
          },
          "booksJournalEntryId": {
            "type": "integer",
            "minimum": 1
          },
          "payablesPaymentBatchId": {
            "type": "integer",
            "minimum": 1
          },
          "payablesPaymentItemId": {
            "type": "integer",
            "minimum": 1
          },
          "invoiceId": {
            "type": "integer",
            "minimum": 1
          },
          "supplierId": {
            "type": "integer",
            "minimum": 1
          },
          "treasuryPaymentId": {
            "type": "integer",
            "minimum": 1
          },
          "outgoingTreasuryTransactionId": {
            "type": "integer",
            "minimum": 1
          },
          "outgoingStatementImportId": {
            "type": "integer",
            "minimum": 1
          },
          "outgoingStatementLineId": {
            "type": "integer",
            "minimum": 1
          }
        },
        "forbiddenProperties": [
          "journalLines",
          "postingLines",
          "glLines",
          "debits",
          "credits",
          "trustedProducer",
          "verifiedSignature",
          "bypassAuth"
        ]
      },
      "returnEvidence": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "treasuryReturnTransactionId",
          "statementImportId",
          "statementFileSha256",
          "sourceFormat",
          "parserVersion",
          "statementLineId",
          "lineNumber",
          "parsedRecordSha256",
          "signedAmountCents",
          "currency",
          "externalReference",
          "valueDate",
          "matchDecisionId",
          "matchApprovedBy"
        ],
        "properties": {
          "treasuryReturnTransactionId": {
            "type": "integer",
            "minimum": 1
          },
          "statementImportId": {
            "type": "integer",
            "minimum": 1
          },
          "statementFileSha256": {
            "type": "string",
            "minLength": 64,
            "maxLength": 64
          },
          "sourceFormat": {
            "type": "string",
            "minLength": 1
          },
          "parserVersion": {
            "type": "string",
            "minLength": 1
          },
          "statementLineId": {
            "type": "integer",
            "minimum": 1
          },
          "lineNumber": {
            "type": "integer",
            "minimum": 1
          },
          "parsedRecordSha256": {
            "type": "string",
            "minLength": 64,
            "maxLength": 64
          },
          "signedAmountCents": {
            "type": "integer"
          },
          "currency": {
            "type": "string",
            "minLength": 3,
            "maxLength": 3
          },
          "externalReference": {
            "type": "string",
            "minLength": 1
          },
          "valueDate": {
            "type": "string",
            "format": "date"
          },
          "matchDecisionId": {
            "type": "string",
            "minLength": 1
          },
          "matchApprovedBy": {
            "type": "string",
            "minLength": 1
          }
        },
        "forbiddenProperties": [
          "journalLines",
          "postingLines",
          "glLines",
          "debits",
          "credits",
          "trustedProducer",
          "verifiedSignature",
          "bypassAuth"
        ]
      }
    },
    "forbiddenProperties": [
      "journalLines",
      "postingLines",
      "glLines",
      "debits",
      "credits",
      "trustedProducer",
      "verifiedSignature",
      "bypassAuth"
    ]
  },
 }),
 TREASURY_BANK_FEE_POSTED: registration({
  contractId: 'books.event.treasury.bank.fee.posted.v1', eventType: 'TREASURY_BANK_FEE_POSTED',
  schemaId: 'entry://schemas/books/ledger-event/treasury.bank.fee.posted/v1', schemaSha256: '4b45d3725aa33518ae648b8c7257a17b265bce9c442cfc44c1aaf75ba7c6b85d',
  businessOwner: 'entry.treasury', implementationStatus: 'IMPLEMENTED', producers: [{"module":"entry.treasury","sourcePath":"apps/treasury/service.js","sourceActionRef":"recordTransaction()","outboxTable":"treasury_events_outbox"}],
  evidence: ["apps/treasury/service.js::recordTransaction()","src/models/accounting/ledger-events.js::createLedgerEventsService().processLedgerEvent()","test/integration/modules/treasury/treasury-balances.test.js"], schema: {
    "$id": "entry://schemas/books/ledger-event/treasury.bank.fee.posted/v1",
    "type": "object",
    "additionalProperties": false,
    "required": [
      "accountId",
      "transactionId",
      "amountCents"
    ],
    "properties": {
      "accountId": {
        "type": "integer",
        "minimum": 1
      },
      "transactionId": {
        "type": "integer",
        "minimum": 1
      },
      "amountCents": {
        "type": "integer",
        "minimum": 0
      },
      "debitAccountId": {
        "type": "integer",
        "minimum": 1
      },
      "creditAccountId": {
        "type": "integer",
        "minimum": 1
      }
    },
    "forbiddenProperties": [
      "journalLines",
      "postingLines",
      "glLines",
      "debits",
      "credits",
      "trustedProducer",
      "verifiedSignature",
      "bypassAuth"
    ]
  },
 }),
 TREASURY_INTEREST_EARNED: registration({
  contractId: 'books.event.treasury.interest.earned.v1', eventType: 'TREASURY_INTEREST_EARNED',
  schemaId: 'entry://schemas/books/ledger-event/treasury.interest.earned/v1', schemaSha256: 'ad50441f04c7908f8b33979e34f592fdd918a4b8834f09ed80600f4c199f676d',
  businessOwner: 'entry.treasury', implementationStatus: 'IMPLEMENTED', producers: [{"module":"entry.treasury","sourcePath":"apps/treasury/service.js","sourceActionRef":"recordTransaction()","outboxTable":"treasury_events_outbox"}],
  evidence: ["apps/treasury/service.js::recordTransaction()","src/models/accounting/ledger-events.js::createLedgerEventsService().processLedgerEvent()","test/integration/modules/treasury/treasury-balances.test.js"], schema: {
    "$id": "entry://schemas/books/ledger-event/treasury.interest.earned/v1",
    "type": "object",
    "additionalProperties": false,
    "required": [
      "accountId",
      "transactionId",
      "amountCents"
    ],
    "properties": {
      "accountId": {
        "type": "integer",
        "minimum": 1
      },
      "transactionId": {
        "type": "integer",
        "minimum": 1
      },
      "amountCents": {
        "type": "integer",
        "minimum": 0
      },
      "debitAccountId": {
        "type": "integer",
        "minimum": 1
      },
      "creditAccountId": {
        "type": "integer",
        "minimum": 1
      }
    },
    "forbiddenProperties": [
      "journalLines",
      "postingLines",
      "glLines",
      "debits",
      "credits",
      "trustedProducer",
      "verifiedSignature",
      "bypassAuth"
    ]
  },
 }),
 TREASURY_DEPOSIT_PLACED: registration({
  contractId: 'books.event.treasury.deposit.placed.v1', eventType: 'TREASURY_DEPOSIT_PLACED',
  schemaId: 'entry://schemas/books/ledger-event/treasury.deposit.placed/v1', schemaSha256: '66342a2f4177eca563c085fc266f67eabd267c62f4c5ba75d49c928c0b382810',
  businessOwner: 'entry.treasury', implementationStatus: 'DECLARED_ONLY', producers: [],
  evidence: ["src/models/accounting/ledger-events.js::SUPPORTED_LEDGER_EVENT_TYPES","docs/specs/accounting-posting-rules-register.md"], schema: {
    "$id": "entry://schemas/books/ledger-event/treasury.deposit.placed/v1",
    "type": "object",
    "additionalProperties": true,
    "required": [],
    "forbiddenProperties": [
      "journalLines",
      "postingLines",
      "glLines",
      "debits",
      "credits",
      "trustedProducer",
      "verifiedSignature",
      "bypassAuth"
    ]
  },
 }),
 TREASURY_DEPOSIT_MATURED: registration({
  contractId: 'books.event.treasury.deposit.matured.v1', eventType: 'TREASURY_DEPOSIT_MATURED',
  schemaId: 'entry://schemas/books/ledger-event/treasury.deposit.matured/v1', schemaSha256: 'fdde1f387f525e2cf32d1d9d00e0d0f7a5e785606cdefd33dc33d943fdaf8979',
  businessOwner: 'entry.treasury', implementationStatus: 'DECLARED_ONLY', producers: [],
  evidence: ["src/models/accounting/ledger-events.js::SUPPORTED_LEDGER_EVENT_TYPES","docs/specs/accounting-posting-rules-register.md"], schema: {
    "$id": "entry://schemas/books/ledger-event/treasury.deposit.matured/v1",
    "type": "object",
    "additionalProperties": true,
    "required": [],
    "forbiddenProperties": [
      "journalLines",
      "postingLines",
      "glLines",
      "debits",
      "credits",
      "trustedProducer",
      "verifiedSignature",
      "bypassAuth"
    ]
  },
 }),
 LOAN_OPENING_RECORDED: registration({
  contractId: 'books.event.loan.opening.recorded.v1', eventType: 'LOAN_OPENING_RECORDED',
  schemaId: 'entry://schemas/books/ledger-event/loan.opening.recorded/v1', schemaSha256: 'fa4c8758c125843b127b497830ad5f2c3c3a3fc371e02085bc80653a94397135',
  businessOwner: 'entry.loan', implementationStatus: 'PARTIAL', producers: [{"module":"entry.loan","sourcePath":"apps/loans/corporate-debt-service.js","sourceActionRef":"drawTranche()","outboxTable":"loan_events_outbox"}],
  evidence: ["apps/loans/corporate-debt-service.js::drawTranche()","src/models/accounting/ledger-events.js::createLedgerEventsService().processLedgerEvent()","test/integration/cross-module/layer2-treasury-loan-lease-integration.test.js"], schema: {
    "$id": "entry://schemas/books/ledger-event/loan.opening.recorded/v1",
    "type": "object",
    "additionalProperties": false,
    "required": [
      "facilityId",
      "trancheId",
      "trancheCode",
      "amountCents",
      "establishmentFeeCents",
      "originalEirAnnual"
    ],
    "properties": {
      "facilityId": {
        "type": "integer",
        "minimum": 1
      },
      "trancheId": {
        "type": "integer",
        "minimum": 1
      },
      "trancheCode": {
        "type": "string",
        "minLength": 1
      },
      "amountCents": {
        "type": "integer",
        "minimum": 1
      },
      "establishmentFeeCents": {
        "type": "integer",
        "minimum": 0
      },
      "originalEirAnnual": {
        "type": "number",
        "exclusiveMinimum": 0
      }
    },
    "forbiddenProperties": [
      "journalLines",
      "postingLines",
      "glLines",
      "debits",
      "credits",
      "trustedProducer",
      "verifiedSignature",
      "bypassAuth"
    ]
  },
 }),
 LOAN_INTEREST_ACCRUED: registration({
  contractId: 'books.event.loan.interest.accrued.v1', eventType: 'LOAN_INTEREST_ACCRUED',
  schemaId: 'entry://schemas/books/ledger-event/loan.interest.accrued/v1', schemaSha256: 'ebb9caafe8faeada1c751884126c6134dc6c1aed6b02e678c6afe7431540ec30',
  businessOwner: 'entry.loan', implementationStatus: 'PARTIAL', producers: [{"module":"entry.loan","sourcePath":"apps/loans/corporate-debt-service.js","sourceActionRef":"accrueUndrawnCommitmentFee()","outboxTable":"loan_events_outbox"}],
  evidence: ["apps/loans/corporate-debt-service.js::accrueUndrawnCommitmentFee()","src/models/accounting/ledger-events.js::createLedgerEventsService().processLedgerEvent()","test/integration/cross-module/layer2-treasury-loan-lease-integration.test.js"], schema: {
    "$id": "entry://schemas/books/ledger-event/loan.interest.accrued/v1",
    "type": "object",
    "additionalProperties": false,
    "required": [
      "facilityId",
      "amountCents",
      "days",
      "undrawnLimitCents"
    ],
    "properties": {
      "facilityId": {
        "type": "integer",
        "minimum": 1
      },
      "amountCents": {
        "type": "integer",
        "minimum": 1
      },
      "days": {
        "type": "integer",
        "minimum": 1
      },
      "undrawnLimitCents": {
        "type": "integer",
        "minimum": 0
      }
    },
    "forbiddenProperties": [
      "journalLines",
      "postingLines",
      "glLines",
      "debits",
      "credits",
      "trustedProducer",
      "verifiedSignature",
      "bypassAuth"
    ]
  },
 }),
 LOAN_REPAYMENT_POSTED: registration({
  contractId: 'books.event.loan.repayment.posted.v1', eventType: 'LOAN_REPAYMENT_POSTED',
  schemaId: 'entry://schemas/books/ledger-event/loan.repayment.posted/v1', schemaSha256: '393581d5818c1a4f68fa05901db56306f7a94ff84aa4846fac210f1850b1d4b3',
  businessOwner: 'entry.loan', implementationStatus: 'PARTIAL', producers: [{"module":"entry.loan","sourcePath":"apps/loans/corporate-debt-service.js","sourceActionRef":"repayTranchePrincipal()","outboxTable":"loan_events_outbox"}],
  evidence: ["apps/loans/corporate-debt-service.js::repayTranchePrincipal()","src/models/accounting/ledger-events.js::createLedgerEventsService().processLedgerEvent()","test/integration/cross-module/layer2-treasury-loan-lease-integration.test.js"], schema: {
    "$id": "entry://schemas/books/ledger-event/loan.repayment.posted/v1",
    "type": "object",
    "additionalProperties": false,
    "required": [
      "facilityId",
      "trancheId",
      "amountCents",
      "principalCents",
      "interestCents"
    ],
    "properties": {
      "facilityId": {
        "type": "integer",
        "minimum": 1
      },
      "trancheId": {
        "type": "integer",
        "minimum": 1
      },
      "amountCents": {
        "type": "integer",
        "minimum": 1
      },
      "principalCents": {
        "type": "integer",
        "minimum": 1
      },
      "interestCents": {
        "type": "integer",
        "minimum": 0
      }
    },
    "forbiddenProperties": [
      "journalLines",
      "postingLines",
      "glLines",
      "debits",
      "credits",
      "trustedProducer",
      "verifiedSignature",
      "bypassAuth"
    ]
  },
 }),
 LOAN_INTEREST_ADJUSTED: registration({
  contractId: 'books.event.loan.interest.adjusted.v1', eventType: 'LOAN_INTEREST_ADJUSTED',
  schemaId: 'entry://schemas/books/ledger-event/loan.interest.adjusted/v1', schemaSha256: '4bd7f21681269df23e6ea477947b31e8cf612c73950b8b6ed79f85fe0e21a648',
  businessOwner: 'entry.loan', implementationStatus: 'DECLARED_ONLY', producers: [],
  evidence: ["src/models/accounting/ledger-events.js::SUPPORTED_LEDGER_EVENT_TYPES","docs/specs/accounting-posting-rules-register.md"], schema: {
    "$id": "entry://schemas/books/ledger-event/loan.interest.adjusted/v1",
    "type": "object",
    "additionalProperties": true,
    "required": [],
    "forbiddenProperties": [
      "journalLines",
      "postingLines",
      "glLines",
      "debits",
      "credits",
      "trustedProducer",
      "verifiedSignature",
      "bypassAuth"
    ]
  },
 }),
 LOAN_LIABILITY_RECLASSIFIED: registration({
  contractId: 'books.event.loan.liability.reclassified.v1', eventType: 'LOAN_LIABILITY_RECLASSIFIED',
  schemaId: 'entry://schemas/books/ledger-event/loan.liability.reclassified/v1', schemaSha256: '6123aa9a1c88e1587bc22082708908dff3eca9c4f95c8bc4e2709e53e1bf3289',
  businessOwner: 'entry.loan', implementationStatus: 'IMPLEMENTED', producers: [{"module":"entry.loan","sourcePath":"apps/loans/corporate-debt-service.js","sourceActionRef":"reclassifyLoanLiabilities()","outboxTable":"loan_events_outbox"}],
  evidence: ["apps/loans/corporate-debt-service.js::reclassifyLoanLiabilities()","src/models/accounting/ledger-events.js::createLedgerEventsService().processLedgerEvent()","test/integration/cross-module/layer2-treasury-loan-lease-integration.test.js"], schema: {
    "$id": "entry://schemas/books/ledger-event/loan.liability.reclassified/v1",
    "type": "object",
    "additionalProperties": false,
    "required": [
      "asOfDate",
      "autoReverseDate",
      "amountCents",
      "totalCarryingCents",
      "totalCurrentCents",
      "totalNonCurrentCents",
      "covenantBreachReclassifiedCount",
      "journalLinesSpec"
    ],
    "properties": {
      "asOfDate": {
        "type": "string",
        "format": "date"
      },
      "autoReverseDate": {
        "type": "string",
        "format": "date"
      },
      "amountCents": {
        "type": "integer",
        "minimum": 0
      },
      "totalCarryingCents": {
        "type": "integer",
        "minimum": 0
      },
      "totalCurrentCents": {
        "type": "integer",
        "minimum": 0
      },
      "totalNonCurrentCents": {
        "type": "integer",
        "minimum": 0
      },
      "covenantBreachReclassifiedCount": {
        "type": "integer",
        "minimum": 0
      },
      "journalLinesSpec": {
        "type": "array",
        "minItems": 2,
        "maxItems": 2,
        "items": {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "role",
            "side",
            "amountCents"
          ],
          "properties": {
            "role": {
              "type": "string",
              "enum": [
                "BORROWINGS_NON_CURRENT",
                "BORROWINGS_CURRENT"
              ]
            },
            "side": {
              "type": "string",
              "enum": [
                "DEBIT",
                "CREDIT"
              ]
            },
            "amountCents": {
              "type": "integer",
              "minimum": 1
            }
          },
          "forbiddenProperties": [
            "journalLines",
            "postingLines",
            "glLines",
            "debits",
            "credits",
            "trustedProducer",
            "verifiedSignature",
            "bypassAuth"
          ]
        }
      }
    },
    "forbiddenProperties": [
      "journalLines",
      "postingLines",
      "glLines",
      "debits",
      "credits",
      "trustedProducer",
      "verifiedSignature",
      "bypassAuth"
    ]
  },
 }),
 LOAN_MODIFIED_OR_EXTINGUISHED: registration({
  contractId: 'books.event.loan.modified.or.extinguished.v1', eventType: 'LOAN_MODIFIED_OR_EXTINGUISHED',
  schemaId: 'entry://schemas/books/ledger-event/loan.modified.or.extinguished/v1', schemaSha256: 'bd8345d98fba61374e8da0f9d933bc71ae02fb6cf84c06bb9a068ab33c96a51d',
  businessOwner: 'entry.loan', implementationStatus: 'IMPLEMENTED', producers: [{"module":"entry.loan","sourcePath":"apps/loans/corporate-debt-service.js","sourceActionRef":"applyLoanModification()","outboxTable":"loan_events_outbox"}],
  evidence: ["apps/loans/corporate-debt-service.js::applyLoanModification()","src/models/accounting/ledger-events.js::createLedgerEventsService().processLedgerEvent()","test/integration/cross-module/layer2-treasury-loan-lease-integration.test.js"], schema: {
    "$id": "entry://schemas/books/ledger-event/loan.modified.or.extinguished/v1",
    "type": "object",
    "additionalProperties": false,
    "required": [
      "trancheId",
      "modificationType",
      "isSubstantialModification",
      "pvDeltaPct",
      "amountCents",
      "pnlGainLossCents",
      "breakCostCents",
      "feeWriteoffCents"
    ],
    "properties": {
      "trancheId": {
        "type": "integer",
        "minimum": 1
      },
      "modificationType": {
        "type": "string",
        "enum": [
          "EARLY_REPAYMENT_PARTIAL",
          "EARLY_REPAYMENT_FULL",
          "REFINANCING_MODIFICATION"
        ]
      },
      "isSubstantialModification": {
        "type": "boolean"
      },
      "pvDeltaPct": {
        "type": "number"
      },
      "amountCents": {
        "type": "integer",
        "minimum": 1
      },
      "pnlGainLossCents": {
        "type": "integer"
      },
      "breakCostCents": {
        "type": "integer",
        "minimum": 0
      },
      "feeWriteoffCents": {
        "type": "integer",
        "minimum": 0
      }
    },
    "forbiddenProperties": [
      "journalLines",
      "postingLines",
      "glLines",
      "debits",
      "credits",
      "trustedProducer",
      "verifiedSignature",
      "bypassAuth"
    ]
  },
 }),
 LOAN_MODIFIED_OR_EXTINGUISHED_V2: registration({
  contractId: 'books.event.loan.modified.or.extinguished.v2', eventType: 'LOAN_MODIFIED_OR_EXTINGUISHED', eventVersion: 2, exportKey: 'LOAN_MODIFIED_OR_EXTINGUISHED_V2',
  schemaId: 'entry://schemas/books/ledger-event/loan.modified.or.extinguished/v2', schemaSha256: '3c487b1965954866565a283748478e4d6af1c825d96bfff4be16ac98a02d000e',
  businessOwner: 'entry.loan', implementationStatus: 'IMPLEMENTED',
  producers: [{"module":"entry.loan","sourcePath":"apps/loans/corporate-debt-service.js","sourceActionRef":"applyLoanModification()","outboxTable":"loan_events_outbox"}],
  evidence: ["apps/loans/corporate-debt-service.js::applyLoanModification()","src/models/accounting/ledger-events.js::createLedgerEventsService().processLedgerEvent()"], schema: {
  "$id": "entry://schemas/books/ledger-event/loan.modified.or.extinguished/v2",
  "type": "object",
  "additionalProperties": false,
  "required": [
    "trancheId",
    "modificationType",
    "isSubstantialModification",
    "pvDeltaPct",
    "scheduleVersion",
    "oldCarryingValueCents",
    "carryingPrincipalCents",
    "newPvAtOrigEirCents",
    "liabilityDerecognisedCents",
    "liabilityRecognisedCents",
    "settlementConsiderationCents",
    "pnlGainLossCents",
    "breakCostCents",
    "feeWriteoffCents",
    "modificationFeeCents"
  ],
  "properties": {
    "trancheId": {
      "type": "integer",
      "minimum": 1
    },
    "modificationType": {
      "type": "string",
      "enum": [
        "EARLY_REPAYMENT_PARTIAL",
        "EARLY_REPAYMENT_FULL",
        "REFINANCING_MODIFICATION"
      ]
    },
    "isSubstantialModification": {
      "type": "boolean"
    },
    "pvDeltaPct": {
      "type": "number"
    },
    "scheduleVersion": {
      "type": "integer",
      "minimum": 1
    },
    "oldCarryingValueCents": {
      "type": "integer",
      "minimum": 0
    },
    "carryingPrincipalCents": {
      "type": "integer",
      "minimum": 0
    },
    "newPvAtOrigEirCents": {
      "type": "integer",
      "minimum": 0
    },
    "liabilityDerecognisedCents": {
      "type": "integer",
      "minimum": 0
    },
    "liabilityRecognisedCents": {
      "type": "integer",
      "minimum": 0
    },
    "settlementConsiderationCents": {
      "type": "integer",
      "minimum": 0
    },
    "pnlGainLossCents": {
      "type": "integer"
    },
    "breakCostCents": {
      "type": "integer",
      "minimum": 0
    },
    "feeWriteoffCents": {
      "type": "integer",
      "minimum": 0
    },
    "modificationFeeCents": {
      "type": "integer",
      "minimum": 0
    }
  },
  "forbiddenProperties": [
    "journalLines",
    "postingLines",
    "glLines",
    "debits",
    "credits",
    "trustedProducer",
    "verifiedSignature",
    "bypassAuth"
  ]
},
 }),
 LOAN_MODIFIED_OR_EXTINGUISHED_V3: registration({
  contractId: 'books.event.loan.modified.or.extinguished.v3', eventType: 'LOAN_MODIFIED_OR_EXTINGUISHED', eventVersion: 3, exportKey: 'LOAN_MODIFIED_OR_EXTINGUISHED_V3',
  schemaId: 'entry://schemas/books/ledger-event/loan.modified.or.extinguished/v3', schemaSha256: 'a17090eec09c98ec7d925ae3ca562b5aee603aee979218057b816ffbf015c222',
  businessOwner: 'entry.loan', implementationStatus: 'IMPLEMENTED',
  producers: [{"module":"entry.loan","sourcePath":"apps/loans/corporate-debt-service.js","sourceActionRef":"applyLoanModification()","outboxTable":"loan_events_outbox"}],
  evidence: ["apps/loans/corporate-debt-service.js::applyLoanModification()","src/models/accounting/ledger-events.js::createLedgerEventsService().processLedgerEvent()","test/integration/cross-module/loan-books-posting-contract.test.js"], schema: {
  "$id": "entry://schemas/books/ledger-event/loan.modified.or.extinguished/v3",
  "type": "object",
  "additionalProperties": false,
  "required": [
    "trancheId",
    "modificationType",
    "isSubstantialModification",
    "pvDeltaPct",
    "scheduleVersion",
    "oldCarryingValueCents",
    "carryingPrincipalCents",
    "newPvAtOrigEirCents",
    "liabilityDerecognisedCents",
    "liabilityRecognisedCents",
    "settlementConsiderationCents",
    "pnlGainLossCents",
    "breakCostCents",
    "feeWriteoffCents",
    "modificationFeeCents",
    "derecognisedCurrentCents",
    "derecognisedNonCurrentCents",
    "recognisedCurrentCents",
    "recognisedNonCurrentCents"
  ],
  "properties": {
    "trancheId": {
      "type": "integer",
      "minimum": 1
    },
    "modificationType": {
      "type": "string",
      "enum": [
        "EARLY_REPAYMENT_PARTIAL",
        "EARLY_REPAYMENT_FULL",
        "REFINANCING_MODIFICATION"
      ]
    },
    "isSubstantialModification": {
      "type": "boolean"
    },
    "pvDeltaPct": {
      "type": "number"
    },
    "scheduleVersion": {
      "type": "integer",
      "minimum": 1
    },
    "oldCarryingValueCents": {
      "type": "integer",
      "minimum": 0
    },
    "carryingPrincipalCents": {
      "type": "integer",
      "minimum": 0
    },
    "newPvAtOrigEirCents": {
      "type": "integer",
      "minimum": 0
    },
    "liabilityDerecognisedCents": {
      "type": "integer",
      "minimum": 0
    },
    "liabilityRecognisedCents": {
      "type": "integer",
      "minimum": 0
    },
    "settlementConsiderationCents": {
      "type": "integer",
      "minimum": 0
    },
    "pnlGainLossCents": {
      "type": "integer"
    },
    "breakCostCents": {
      "type": "integer",
      "minimum": 0
    },
    "feeWriteoffCents": {
      "type": "integer",
      "minimum": 0
    },
    "modificationFeeCents": {
      "type": "integer",
      "minimum": 0
    },
    "derecognisedCurrentCents": {
      "type": "integer",
      "minimum": 0
    },
    "derecognisedNonCurrentCents": {
      "type": "integer",
      "minimum": 0
    },
    "recognisedCurrentCents": {
      "type": "integer",
      "minimum": 0
    },
    "recognisedNonCurrentCents": {
      "type": "integer",
      "minimum": 0
    }
  },
  "forbiddenProperties": [
    "journalLines",
    "postingLines",
    "glLines",
    "debits",
    "credits",
    "trustedProducer",
    "verifiedSignature",
    "bypassAuth"
  ]
},
 }),
});
