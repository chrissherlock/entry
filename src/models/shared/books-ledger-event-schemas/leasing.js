/**
 * Immutable Books ledger-event payload schemas owned by Entry.Lease.
 *
 * These immutable artifacts are composed into the canonical Books registry
 * and selected by the live receiver through exact ACTIVE event/version lookup.
 * Each v1 registration preserves the verified producer payload or the current
 * receiver-only declaration.
 */

const ARTIFACT_PATH = 'src/models/shared/books-ledger-event-schemas/leasing.js';
function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

function registration({ contractId, eventType, schemaId, schemaSha256, implementationStatus, producers, evidence, schema }) {
  return deepFreeze({
    contractId,
    eventType,
    eventVersion: 1,
    schemaId,
    schemaArtifact: {
      path: ARTIFACT_PATH,
      exportName: `LEASE_LEDGER_EVENT_SCHEMA_REGISTRATIONS[${JSON.stringify(eventType)}].schema`,
    },
    schemaSha256,
    businessOwner: 'entry.lease',
    producers,
    receiver: {
      module: 'entry.books',
      boundary: 'POST /api/v1/ledger-events',
      source: 'src/models/accounting/ledger-events.js::createLedgerEventsService().processLedgerEvent()',
    },
    lifecycleStatus: 'ACTIVE',
    implementationStatus,
    evidence,
    replacement: null,
    schema,
  });
}

const schemaDefinitions = {
  "lease.accepted": {
    "$id": "entry://schemas/books/ledger-event/leasing/legacy/lease.accepted/v1",
    "type": "object",
    "additionalProperties": true,
    "required": [
      "amountCents"
    ],
    "forbiddenProperties": [
      "journalLines",
      "postingLines",
      "glLines",
      "debits",
      "credits",
      "trustedProducer",
      "verifiedSignature",
      "bypassAuth"
    ],
    "properties": {
      "amountCents": {
        "type": "integer",
        "minimum": 1
      },
      "debitAccountId": {
        "type": "integer",
        "minimum": 1
      },
      "creditAccountId": {
        "type": "integer",
        "minimum": 1
      },
      "role": {
        "type": "string",
        "minLength": 1
      },
      "leaseType": {
        "type": "string",
        "minLength": 1
      },
      "contractId": {
        "type": "integer",
        "minimum": 1
      },
      "contractNumber": {
        "type": "string",
        "minLength": 1
      },
      "taxTreatment": {
        "type": "string",
        "minLength": 1
      },
      "reversesOutboxId": {
        "type": "integer",
        "minimum": 1
      },
      "reversesLedgerEventId": {
        "type": "integer",
        "minimum": 1
      },
      "reversesJournalEntryId": {
        "type": "integer",
        "minimum": 1
      },
      "reason": {
        "type": "string",
        "minLength": 1
      }
    }
  },
  "lease.commenced": {
    "$id": "entry://schemas/books/ledger-event/leasing/legacy/lease.commenced/v1",
    "type": "object",
    "additionalProperties": true,
    "required": [
      "amountCents"
    ],
    "forbiddenProperties": [
      "journalLines",
      "postingLines",
      "glLines",
      "debits",
      "credits",
      "trustedProducer",
      "verifiedSignature",
      "bypassAuth"
    ],
    "properties": {
      "amountCents": {
        "type": "integer",
        "minimum": 1
      },
      "debitAccountId": {
        "type": "integer",
        "minimum": 1
      },
      "creditAccountId": {
        "type": "integer",
        "minimum": 1
      },
      "role": {
        "type": "string",
        "minLength": 1
      },
      "leaseType": {
        "type": "string",
        "minLength": 1
      },
      "contractId": {
        "type": "integer",
        "minimum": 1
      },
      "contractNumber": {
        "type": "string",
        "minLength": 1
      },
      "taxTreatment": {
        "type": "string",
        "minLength": 1
      },
      "reversesOutboxId": {
        "type": "integer",
        "minimum": 1
      },
      "reversesLedgerEventId": {
        "type": "integer",
        "minimum": 1
      },
      "reversesJournalEntryId": {
        "type": "integer",
        "minimum": 1
      },
      "reason": {
        "type": "string",
        "minLength": 1
      }
    }
  },
  "lease.schedule_posted": {
    "$id": "entry://schemas/books/ledger-event/leasing/legacy/lease.schedule_posted/v1",
    "type": "object",
    "additionalProperties": true,
    "required": [
      "amountCents"
    ],
    "forbiddenProperties": [
      "journalLines",
      "postingLines",
      "glLines",
      "debits",
      "credits",
      "trustedProducer",
      "verifiedSignature",
      "bypassAuth"
    ],
    "properties": {
      "amountCents": {
        "type": "integer",
        "minimum": 1
      },
      "debitAccountId": {
        "type": "integer",
        "minimum": 1
      },
      "creditAccountId": {
        "type": "integer",
        "minimum": 1
      },
      "role": {
        "type": "string",
        "minLength": 1
      },
      "leaseType": {
        "type": "string",
        "minLength": 1
      },
      "contractId": {
        "type": "integer",
        "minimum": 1
      },
      "contractNumber": {
        "type": "string",
        "minLength": 1
      },
      "taxTreatment": {
        "type": "string",
        "minLength": 1
      },
      "reversesOutboxId": {
        "type": "integer",
        "minimum": 1
      },
      "reversesLedgerEventId": {
        "type": "integer",
        "minimum": 1
      },
      "reversesJournalEntryId": {
        "type": "integer",
        "minimum": 1
      },
      "reason": {
        "type": "string",
        "minLength": 1
      }
    }
  },
  "lease.modified": {
    "$id": "entry://schemas/books/ledger-event/leasing/legacy/lease.modified/v1",
    "type": "object",
    "additionalProperties": true,
    "required": [
      "amountCents"
    ],
    "forbiddenProperties": [
      "journalLines",
      "postingLines",
      "glLines",
      "debits",
      "credits",
      "trustedProducer",
      "verifiedSignature",
      "bypassAuth"
    ],
    "properties": {
      "amountCents": {
        "type": "integer",
        "minimum": 1
      },
      "debitAccountId": {
        "type": "integer",
        "minimum": 1
      },
      "creditAccountId": {
        "type": "integer",
        "minimum": 1
      },
      "role": {
        "type": "string",
        "minLength": 1
      },
      "leaseType": {
        "type": "string",
        "minLength": 1
      },
      "contractId": {
        "type": "integer",
        "minimum": 1
      },
      "contractNumber": {
        "type": "string",
        "minLength": 1
      },
      "taxTreatment": {
        "type": "string",
        "minLength": 1
      },
      "reversesOutboxId": {
        "type": "integer",
        "minimum": 1
      },
      "reversesLedgerEventId": {
        "type": "integer",
        "minimum": 1
      },
      "reversesJournalEntryId": {
        "type": "integer",
        "minimum": 1
      },
      "reason": {
        "type": "string",
        "minLength": 1
      }
    }
  },
  "lease.rate_adjusted": {
    "$id": "entry://schemas/books/ledger-event/leasing/legacy/lease.rate_adjusted/v1",
    "type": "object",
    "additionalProperties": true,
    "required": [
      "amountCents"
    ],
    "forbiddenProperties": [
      "journalLines",
      "postingLines",
      "glLines",
      "debits",
      "credits",
      "trustedProducer",
      "verifiedSignature",
      "bypassAuth"
    ],
    "properties": {
      "amountCents": {
        "type": "integer",
        "minimum": 1
      },
      "debitAccountId": {
        "type": "integer",
        "minimum": 1
      },
      "creditAccountId": {
        "type": "integer",
        "minimum": 1
      },
      "role": {
        "type": "string",
        "minLength": 1
      },
      "leaseType": {
        "type": "string",
        "minLength": 1
      },
      "contractId": {
        "type": "integer",
        "minimum": 1
      },
      "contractNumber": {
        "type": "string",
        "minLength": 1
      },
      "taxTreatment": {
        "type": "string",
        "minLength": 1
      },
      "reversesOutboxId": {
        "type": "integer",
        "minimum": 1
      },
      "reversesLedgerEventId": {
        "type": "integer",
        "minimum": 1
      },
      "reversesJournalEntryId": {
        "type": "integer",
        "minimum": 1
      },
      "reason": {
        "type": "string",
        "minLength": 1
      }
    }
  },
  "lease.casualty_settled": {
    "$id": "entry://schemas/books/ledger-event/leasing/legacy/lease.casualty_settled/v1",
    "type": "object",
    "additionalProperties": true,
    "required": [
      "amountCents"
    ],
    "forbiddenProperties": [
      "journalLines",
      "postingLines",
      "glLines",
      "debits",
      "credits",
      "trustedProducer",
      "verifiedSignature",
      "bypassAuth"
    ],
    "properties": {
      "amountCents": {
        "type": "integer",
        "minimum": 1
      },
      "debitAccountId": {
        "type": "integer",
        "minimum": 1
      },
      "creditAccountId": {
        "type": "integer",
        "minimum": 1
      },
      "role": {
        "type": "string",
        "minLength": 1
      },
      "leaseType": {
        "type": "string",
        "minLength": 1
      },
      "contractId": {
        "type": "integer",
        "minimum": 1
      },
      "contractNumber": {
        "type": "string",
        "minLength": 1
      },
      "taxTreatment": {
        "type": "string",
        "minLength": 1
      },
      "reversesOutboxId": {
        "type": "integer",
        "minimum": 1
      },
      "reversesLedgerEventId": {
        "type": "integer",
        "minimum": 1
      },
      "reversesJournalEntryId": {
        "type": "integer",
        "minimum": 1
      },
      "reason": {
        "type": "string",
        "minLength": 1
      }
    }
  },
  "lease.terminated_early": {
    "$id": "entry://schemas/books/ledger-event/leasing/legacy/lease.terminated_early/v1",
    "type": "object",
    "additionalProperties": true,
    "required": [
      "amountCents"
    ],
    "forbiddenProperties": [
      "journalLines",
      "postingLines",
      "glLines",
      "debits",
      "credits",
      "trustedProducer",
      "verifiedSignature",
      "bypassAuth"
    ],
    "properties": {
      "amountCents": {
        "type": "integer",
        "minimum": 1
      },
      "debitAccountId": {
        "type": "integer",
        "minimum": 1
      },
      "creditAccountId": {
        "type": "integer",
        "minimum": 1
      },
      "role": {
        "type": "string",
        "minLength": 1
      },
      "leaseType": {
        "type": "string",
        "minLength": 1
      },
      "contractId": {
        "type": "integer",
        "minimum": 1
      },
      "contractNumber": {
        "type": "string",
        "minLength": 1
      },
      "taxTreatment": {
        "type": "string",
        "minLength": 1
      },
      "reversesOutboxId": {
        "type": "integer",
        "minimum": 1
      },
      "reversesLedgerEventId": {
        "type": "integer",
        "minimum": 1
      },
      "reversesJournalEntryId": {
        "type": "integer",
        "minimum": 1
      },
      "reason": {
        "type": "string",
        "minLength": 1
      }
    }
  },
  "lease.expired": {
    "$id": "entry://schemas/books/ledger-event/leasing/legacy/lease.expired/v1",
    "type": "object",
    "additionalProperties": true,
    "required": [
      "amountCents"
    ],
    "forbiddenProperties": [
      "journalLines",
      "postingLines",
      "glLines",
      "debits",
      "credits",
      "trustedProducer",
      "verifiedSignature",
      "bypassAuth"
    ],
    "properties": {
      "amountCents": {
        "type": "integer",
        "minimum": 1
      },
      "debitAccountId": {
        "type": "integer",
        "minimum": 1
      },
      "creditAccountId": {
        "type": "integer",
        "minimum": 1
      },
      "role": {
        "type": "string",
        "minLength": 1
      },
      "leaseType": {
        "type": "string",
        "minLength": 1
      },
      "contractId": {
        "type": "integer",
        "minimum": 1
      },
      "contractNumber": {
        "type": "string",
        "minLength": 1
      },
      "taxTreatment": {
        "type": "string",
        "minLength": 1
      },
      "reversesOutboxId": {
        "type": "integer",
        "minimum": 1
      },
      "reversesLedgerEventId": {
        "type": "integer",
        "minimum": 1
      },
      "reversesJournalEntryId": {
        "type": "integer",
        "minimum": 1
      },
      "reason": {
        "type": "string",
        "minLength": 1
      }
    }
  },
  "lease.asset_disposed": {
    "$id": "entry://schemas/books/ledger-event/leasing/legacy/lease.asset_disposed/v1",
    "type": "object",
    "additionalProperties": true,
    "required": [
      "amountCents"
    ],
    "forbiddenProperties": [
      "journalLines",
      "postingLines",
      "glLines",
      "debits",
      "credits",
      "trustedProducer",
      "verifiedSignature",
      "bypassAuth"
    ],
    "properties": {
      "amountCents": {
        "type": "integer",
        "minimum": 1
      },
      "debitAccountId": {
        "type": "integer",
        "minimum": 1
      },
      "creditAccountId": {
        "type": "integer",
        "minimum": 1
      },
      "role": {
        "type": "string",
        "minLength": 1
      },
      "leaseType": {
        "type": "string",
        "minLength": 1
      },
      "contractId": {
        "type": "integer",
        "minimum": 1
      },
      "contractNumber": {
        "type": "string",
        "minLength": 1
      },
      "taxTreatment": {
        "type": "string",
        "minLength": 1
      },
      "reversesOutboxId": {
        "type": "integer",
        "minimum": 1
      },
      "reversesLedgerEventId": {
        "type": "integer",
        "minimum": 1
      },
      "reversesJournalEntryId": {
        "type": "integer",
        "minimum": 1
      },
      "reason": {
        "type": "string",
        "minLength": 1
      }
    }
  },
  "LEASE_COMMENCED": {
    "$id": "entry://schemas/books/ledger-event/leasing/declared/LEASE_COMMENCED/v1",
    "type": "object",
    "forbiddenProperties": [
      "journalLines",
      "postingLines",
      "glLines",
      "debits",
      "credits",
      "trustedProducer",
      "verifiedSignature",
      "bypassAuth"
    ],
    "properties": {
      "currency": {
        "type": "string",
        "minLength": 3,
        "maxLength": 3
      },
      "currencyCode": {
        "type": "string",
        "minLength": 3,
        "maxLength": 3
      },
      "transactionCurrency": {
        "type": "string",
        "minLength": 3,
        "maxLength": 3
      },
      "effectiveDate": {
        "type": "string",
        "format": "date"
      },
      "postingDate": {
        "type": "string",
        "format": "date"
      },
      "amountCents": {
        "type": "integer"
      },
      "totalCents": {
        "type": "integer"
      },
      "principalCents": {
        "type": "integer"
      },
      "interestCents": {
        "type": "integer"
      },
      "taxCents": {
        "type": "integer"
      },
      "feeCents": {
        "type": "integer"
      },
      "lines": {
        "type": "array",
        "items": {
          "type": "object",
          "forbiddenProperties": [
            "debit",
            "credit",
            "debitCents",
            "creditCents"
          ]
        }
      }
    }
  },
  "LEASE_RENT_BILLED": {
    "$id": "entry://schemas/books/ledger-event/leasing/declared/LEASE_RENT_BILLED/v1",
    "type": "object",
    "forbiddenProperties": [
      "journalLines",
      "postingLines",
      "glLines",
      "debits",
      "credits",
      "trustedProducer",
      "verifiedSignature",
      "bypassAuth"
    ],
    "properties": {
      "currency": {
        "type": "string",
        "minLength": 3,
        "maxLength": 3
      },
      "currencyCode": {
        "type": "string",
        "minLength": 3,
        "maxLength": 3
      },
      "transactionCurrency": {
        "type": "string",
        "minLength": 3,
        "maxLength": 3
      },
      "effectiveDate": {
        "type": "string",
        "format": "date"
      },
      "postingDate": {
        "type": "string",
        "format": "date"
      },
      "amountCents": {
        "type": "integer"
      },
      "totalCents": {
        "type": "integer"
      },
      "principalCents": {
        "type": "integer"
      },
      "interestCents": {
        "type": "integer"
      },
      "taxCents": {
        "type": "integer"
      },
      "feeCents": {
        "type": "integer"
      },
      "lines": {
        "type": "array",
        "items": {
          "type": "object",
          "forbiddenProperties": [
            "debit",
            "credit",
            "debitCents",
            "creditCents"
          ]
        }
      }
    }
  },
  "LEASE_PERIOD_ACCRUAL": {
    "$id": "entry://schemas/books/ledger-event/leasing/declared/LEASE_PERIOD_ACCRUAL/v1",
    "type": "object",
    "forbiddenProperties": [
      "journalLines",
      "postingLines",
      "glLines",
      "debits",
      "credits",
      "trustedProducer",
      "verifiedSignature",
      "bypassAuth"
    ],
    "properties": {
      "currency": {
        "type": "string",
        "minLength": 3,
        "maxLength": 3
      },
      "currencyCode": {
        "type": "string",
        "minLength": 3,
        "maxLength": 3
      },
      "transactionCurrency": {
        "type": "string",
        "minLength": 3,
        "maxLength": 3
      },
      "effectiveDate": {
        "type": "string",
        "format": "date"
      },
      "postingDate": {
        "type": "string",
        "format": "date"
      },
      "amountCents": {
        "type": "integer"
      },
      "totalCents": {
        "type": "integer"
      },
      "principalCents": {
        "type": "integer"
      },
      "interestCents": {
        "type": "integer"
      },
      "taxCents": {
        "type": "integer"
      },
      "feeCents": {
        "type": "integer"
      },
      "lines": {
        "type": "array",
        "items": {
          "type": "object",
          "forbiddenProperties": [
            "debit",
            "credit",
            "debitCents",
            "creditCents"
          ]
        }
      }
    }
  },
  "LEASE_PAYMENT_SETTLED": {
    "$id": "entry://schemas/books/ledger-event/leasing/declared/LEASE_PAYMENT_SETTLED/v1",
    "type": "object",
    "forbiddenProperties": [
      "journalLines",
      "postingLines",
      "glLines",
      "debits",
      "credits",
      "trustedProducer",
      "verifiedSignature",
      "bypassAuth"
    ],
    "properties": {
      "currency": {
        "type": "string",
        "minLength": 3,
        "maxLength": 3
      },
      "currencyCode": {
        "type": "string",
        "minLength": 3,
        "maxLength": 3
      },
      "transactionCurrency": {
        "type": "string",
        "minLength": 3,
        "maxLength": 3
      },
      "effectiveDate": {
        "type": "string",
        "format": "date"
      },
      "postingDate": {
        "type": "string",
        "format": "date"
      },
      "amountCents": {
        "type": "integer"
      },
      "totalCents": {
        "type": "integer"
      },
      "principalCents": {
        "type": "integer"
      },
      "interestCents": {
        "type": "integer"
      },
      "taxCents": {
        "type": "integer"
      },
      "feeCents": {
        "type": "integer"
      },
      "lines": {
        "type": "array",
        "items": {
          "type": "object",
          "forbiddenProperties": [
            "debit",
            "credit",
            "debitCents",
            "creditCents"
          ]
        }
      }
    }
  },
  "LEASE_RESIDUAL_DISPOSED": {
    "$id": "entry://schemas/books/ledger-event/leasing/declared/LEASE_RESIDUAL_DISPOSED/v1",
    "type": "object",
    "forbiddenProperties": [
      "journalLines",
      "postingLines",
      "glLines",
      "debits",
      "credits",
      "trustedProducer",
      "verifiedSignature",
      "bypassAuth"
    ],
    "properties": {
      "currency": {
        "type": "string",
        "minLength": 3,
        "maxLength": 3
      },
      "currencyCode": {
        "type": "string",
        "minLength": 3,
        "maxLength": 3
      },
      "transactionCurrency": {
        "type": "string",
        "minLength": 3,
        "maxLength": 3
      },
      "effectiveDate": {
        "type": "string",
        "format": "date"
      },
      "postingDate": {
        "type": "string",
        "format": "date"
      },
      "amountCents": {
        "type": "integer"
      },
      "totalCents": {
        "type": "integer"
      },
      "principalCents": {
        "type": "integer"
      },
      "interestCents": {
        "type": "integer"
      },
      "taxCents": {
        "type": "integer"
      },
      "feeCents": {
        "type": "integer"
      },
      "lines": {
        "type": "array",
        "items": {
          "type": "object",
          "forbiddenProperties": [
            "debit",
            "credit",
            "debitCents",
            "creditCents"
          ]
        }
      }
    }
  },
  "LEASE_CREDIT_ADJUSTMENT": {
    "$id": "entry://schemas/books/ledger-event/leasing/declared/LEASE_CREDIT_ADJUSTMENT/v1",
    "type": "object",
    "forbiddenProperties": [
      "journalLines",
      "postingLines",
      "glLines",
      "debits",
      "credits",
      "trustedProducer",
      "verifiedSignature",
      "bypassAuth"
    ],
    "properties": {
      "currency": {
        "type": "string",
        "minLength": 3,
        "maxLength": 3
      },
      "currencyCode": {
        "type": "string",
        "minLength": 3,
        "maxLength": 3
      },
      "transactionCurrency": {
        "type": "string",
        "minLength": 3,
        "maxLength": 3
      },
      "effectiveDate": {
        "type": "string",
        "format": "date"
      },
      "postingDate": {
        "type": "string",
        "format": "date"
      },
      "amountCents": {
        "type": "integer"
      },
      "totalCents": {
        "type": "integer"
      },
      "principalCents": {
        "type": "integer"
      },
      "interestCents": {
        "type": "integer"
      },
      "taxCents": {
        "type": "integer"
      },
      "feeCents": {
        "type": "integer"
      },
      "lines": {
        "type": "array",
        "items": {
          "type": "object",
          "forbiddenProperties": [
            "debit",
            "credit",
            "debitCents",
            "creditCents"
          ]
        }
      }
    }
  },
  "LEASE_MODIFIED_OR_REMEASURED": {
    "$id": "entry://schemas/books/ledger-event/leasing/remeasurement/LEASE_MODIFIED_OR_REMEASURED/v1",
    "type": "object",
    "forbiddenProperties": [
      "journalLines",
      "postingLines",
      "glLines",
      "debits",
      "credits",
      "trustedProducer",
      "verifiedSignature",
      "bypassAuth"
    ],
    "anyOf": [
      {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "contractId",
          "modificationType",
          "scheduleVersion",
          "amountCents",
          "liabilityAdjustmentCents",
          "rouAdjustmentCents",
          "pnlGainLossCents"
        ],
        "properties": {
          "contractId": {
            "type": "integer",
            "minimum": 1
          },
          "modificationType": {
            "type": "string",
            "minLength": 1
          },
          "scheduleVersion": {
            "type": "integer",
            "minimum": 1
          },
          "amountCents": {
            "type": "integer",
            "minimum": 1
          },
          "liabilityAdjustmentCents": {
            "type": "integer"
          },
          "rouAdjustmentCents": {
            "type": "integer"
          },
          "pnlGainLossCents": {
            "type": "integer"
          }
        }
      },
      {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "accountingStandard",
          "remeasured",
          "liabilityAdjustmentCents",
          "newLiabilityCents",
          "newRouAssetCents",
          "variableLeaseExpenseDeltaPerPeriodCents"
        ],
        "properties": {
          "accountingStandard": {
            "type": "string",
            "minLength": 1
          },
          "remeasured": {
            "type": "boolean",
            "enum": [
              true
            ]
          },
          "liabilityAdjustmentCents": {
            "type": "integer"
          },
          "newLiabilityCents": {
            "type": "integer"
          },
          "newRouAssetCents": {
            "type": "integer",
            "minimum": 0
          },
          "variableLeaseExpenseDeltaPerPeriodCents": {
            "type": "integer"
          }
        }
      },
      {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "contractId",
          "aasb121FxRemeasurement",
          "leaseCurrency",
          "functionalCurrency",
          "historicalFxRate",
          "closingFxRate",
          "amountCents",
          "unrealizedFxGainLossCents"
        ],
        "properties": {
          "contractId": {
            "type": "integer",
            "minimum": 1
          },
          "aasb121FxRemeasurement": {
            "type": "boolean",
            "enum": [
              true
            ]
          },
          "leaseCurrency": {
            "type": "string",
            "minLength": 3,
            "maxLength": 3
          },
          "functionalCurrency": {
            "type": "string",
            "minLength": 3,
            "maxLength": 3
          },
          "historicalFxRate": {
            "type": "number",
            "exclusiveMinimum": 0
          },
          "closingFxRate": {
            "type": "number",
            "exclusiveMinimum": 0
          },
          "amountCents": {
            "type": "integer",
            "minimum": 1
          },
          "unrealizedFxGainLossCents": {
            "type": "integer"
          }
        }
      }
    ]
  },
  "LEASE_LIABILITY_RECLASSIFIED": {
    "$id": "entry://schemas/books/ledger-event/leasing/reclassification/LEASE_LIABILITY_RECLASSIFIED/v1",
    "type": "object",
    "additionalProperties": false,
    "required": [
      "asOfDate",
      "autoReverseDate",
      "amountCents",
      "totalCarryingCents",
      "totalCurrentCents",
      "totalNonCurrentCents",
      "contractCount",
      "journalLinesSpec"
    ],
    "forbiddenProperties": [
      "journalLines",
      "postingLines",
      "glLines",
      "debits",
      "credits",
      "trustedProducer",
      "verifiedSignature",
      "bypassAuth"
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
        "minimum": 1
      },
      "totalCarryingCents": {
        "type": "integer",
        "minimum": 0
      },
      "totalCurrentCents": {
        "type": "integer",
        "minimum": 1
      },
      "totalNonCurrentCents": {
        "type": "integer",
        "minimum": 0
      },
      "contractCount": {
        "type": "integer",
        "minimum": 1
      },
      "journalLinesSpec": {
        "type": "array",
        "minItems": 2,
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
                "LEASE_LIABILITY_NON_CURRENT",
                "LEASE_LIABILITY_CURRENT"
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
          }
        }
      }
    }
  },
  "LEASE_CASUALTY_OR_TERMINATED": {
    "$id": "entry://schemas/books/ledger-event/leasing/modification/LEASE_CASUALTY_OR_TERMINATED/v1",
    "type": "object",
    "additionalProperties": false,
    "required": [
      "contractId",
      "modificationType",
      "scheduleVersion",
      "amountCents",
      "liabilityAdjustmentCents",
      "rouAdjustmentCents",
      "pnlGainLossCents"
    ],
    "forbiddenProperties": [
      "journalLines",
      "postingLines",
      "glLines",
      "debits",
      "credits",
      "trustedProducer",
      "verifiedSignature",
      "bypassAuth"
    ],
    "properties": {
      "contractId": {
        "type": "integer",
        "minimum": 1
      },
      "modificationType": {
        "type": "string",
        "enum": [
          "EARLY_TERMINATION"
        ]
      },
      "scheduleVersion": {
        "type": "integer",
        "minimum": 1
      },
      "amountCents": {
        "type": "integer",
        "minimum": 1
      },
      "liabilityAdjustmentCents": {
        "type": "integer"
      },
      "rouAdjustmentCents": {
        "type": "integer"
      },
      "pnlGainLossCents": {
        "type": "integer"
      }
    }
  },
  "LEASE_NOVATED_OPENING_RECORDED": {
    "$id": "entry://schemas/books/ledger-event/leasing/novated/LEASE_NOVATED_OPENING_RECORDED/v1",
    "type": "object",
    "additionalProperties": false,
    "required": [
      "profileId",
      "openingVersion",
      "openingPoolCents",
      "openingBalanceEquityAccountId",
      "deeds"
    ],
    "forbiddenProperties": [
      "journalLines",
      "postingLines",
      "glLines",
      "debits",
      "credits",
      "trustedProducer",
      "verifiedSignature",
      "bypassAuth"
    ],
    "properties": {
      "profileId": {
        "type": "integer",
        "minimum": 1
      },
      "openingVersion": {
        "type": "integer",
        "minimum": 1
      },
      "openingPoolCents": {
        "type": "integer",
        "minimum": 0
      },
      "poolAssetAccountId": {
        "type": [
          "integer",
          "null"
        ],
        "minimum": 1
      },
      "openingBalanceEquityAccountId": {
        "type": [
          "integer",
          "null"
        ],
        "minimum": 1
      },
      "deeds": {
        "type": "array",
        "items": {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "deedId",
            "residualSavingsCents"
          ],
          "properties": {
            "deedId": {
              "type": "integer",
              "minimum": 1
            },
            "residualSavingsCents": {
              "type": "integer",
              "minimum": 0
            },
            "residualAssetAccountId": {
              "type": [
                "integer",
                "null"
              ],
              "minimum": 1
            }
          }
        }
      }
    }
  },
  "LEASE_NOVATED_OPENING_REVERSED": {
    "$id": "entry://schemas/books/ledger-event/leasing/novated/LEASE_NOVATED_OPENING_REVERSED/v1",
    "type": "object",
    "additionalProperties": false,
    "required": [
      "profileId",
      "openingVersion",
      "originalEventId",
      "reason"
    ],
    "forbiddenProperties": [
      "journalLines",
      "postingLines",
      "glLines",
      "debits",
      "credits",
      "trustedProducer",
      "verifiedSignature",
      "bypassAuth"
    ],
    "properties": {
      "profileId": {
        "type": "integer",
        "minimum": 1
      },
      "openingVersion": {
        "type": "integer",
        "minimum": 1
      },
      "originalEventId": {
        "type": "integer",
        "minimum": 1
      },
      "reason": {
        "type": "string",
        "minLength": 5
      }
    }
  },
  "LEASE_ACCEPTED": {
    "$id": "entry://schemas/books/ledger-event/leasing/canonical/LEASE_ACCEPTED/v1",
    "type": "object",
    "additionalProperties": true,
    "required": [
      "amountCents"
    ],
    "forbiddenProperties": [
      "journalLines",
      "postingLines",
      "glLines",
      "debits",
      "credits",
      "trustedProducer",
      "verifiedSignature",
      "bypassAuth"
    ],
    "properties": {
      "amountCents": {
        "type": "integer",
        "minimum": 1
      },
      "debitAccountId": {
        "type": "integer",
        "minimum": 1
      },
      "creditAccountId": {
        "type": "integer",
        "minimum": 1
      },
      "role": {
        "type": "string",
        "minLength": 1
      },
      "leaseType": {
        "type": "string",
        "minLength": 1
      },
      "contractId": {
        "type": "integer",
        "minimum": 1
      },
      "contractNumber": {
        "type": "string",
        "minLength": 1
      },
      "taxTreatment": {
        "type": "string",
        "minLength": 1
      },
      "reversesOutboxId": {
        "type": "integer",
        "minimum": 1
      },
      "reversesLedgerEventId": {
        "type": "integer",
        "minimum": 1
      },
      "reversesJournalEntryId": {
        "type": "integer",
        "minimum": 1
      },
      "reason": {
        "type": "string",
        "minLength": 1
      }
    }
  },
  "LEASE_SCHEDULE_POSTED": {
    "$id": "entry://schemas/books/ledger-event/leasing/canonical/LEASE_SCHEDULE_POSTED/v1",
    "type": "object",
    "additionalProperties": true,
    "required": [
      "amountCents"
    ],
    "forbiddenProperties": [
      "journalLines",
      "postingLines",
      "glLines",
      "debits",
      "credits",
      "trustedProducer",
      "verifiedSignature",
      "bypassAuth"
    ],
    "properties": {
      "amountCents": {
        "type": "integer",
        "minimum": 1
      },
      "debitAccountId": {
        "type": "integer",
        "minimum": 1
      },
      "creditAccountId": {
        "type": "integer",
        "minimum": 1
      },
      "role": {
        "type": "string",
        "minLength": 1
      },
      "leaseType": {
        "type": "string",
        "minLength": 1
      },
      "contractId": {
        "type": "integer",
        "minimum": 1
      },
      "contractNumber": {
        "type": "string",
        "minLength": 1
      },
      "taxTreatment": {
        "type": "string",
        "minLength": 1
      },
      "reversesOutboxId": {
        "type": "integer",
        "minimum": 1
      },
      "reversesLedgerEventId": {
        "type": "integer",
        "minimum": 1
      },
      "reversesJournalEntryId": {
        "type": "integer",
        "minimum": 1
      },
      "reason": {
        "type": "string",
        "minLength": 1
      }
    }
  },
  "LEASE_MODIFIED": {
    "$id": "entry://schemas/books/ledger-event/leasing/canonical/LEASE_MODIFIED/v1",
    "type": "object",
    "additionalProperties": true,
    "required": [
      "amountCents"
    ],
    "forbiddenProperties": [
      "journalLines",
      "postingLines",
      "glLines",
      "debits",
      "credits",
      "trustedProducer",
      "verifiedSignature",
      "bypassAuth"
    ],
    "properties": {
      "amountCents": {
        "type": "integer",
        "minimum": 1
      },
      "debitAccountId": {
        "type": "integer",
        "minimum": 1
      },
      "creditAccountId": {
        "type": "integer",
        "minimum": 1
      },
      "role": {
        "type": "string",
        "minLength": 1
      },
      "leaseType": {
        "type": "string",
        "minLength": 1
      },
      "contractId": {
        "type": "integer",
        "minimum": 1
      },
      "contractNumber": {
        "type": "string",
        "minLength": 1
      },
      "taxTreatment": {
        "type": "string",
        "minLength": 1
      },
      "reversesOutboxId": {
        "type": "integer",
        "minimum": 1
      },
      "reversesLedgerEventId": {
        "type": "integer",
        "minimum": 1
      },
      "reversesJournalEntryId": {
        "type": "integer",
        "minimum": 1
      },
      "reason": {
        "type": "string",
        "minLength": 1
      }
    }
  },
  "LEASE_RATE_ADJUSTED": {
    "$id": "entry://schemas/books/ledger-event/leasing/canonical/LEASE_RATE_ADJUSTED/v1",
    "type": "object",
    "additionalProperties": true,
    "required": [
      "amountCents"
    ],
    "forbiddenProperties": [
      "journalLines",
      "postingLines",
      "glLines",
      "debits",
      "credits",
      "trustedProducer",
      "verifiedSignature",
      "bypassAuth"
    ],
    "properties": {
      "amountCents": {
        "type": "integer",
        "minimum": 1
      },
      "debitAccountId": {
        "type": "integer",
        "minimum": 1
      },
      "creditAccountId": {
        "type": "integer",
        "minimum": 1
      },
      "role": {
        "type": "string",
        "minLength": 1
      },
      "leaseType": {
        "type": "string",
        "minLength": 1
      },
      "contractId": {
        "type": "integer",
        "minimum": 1
      },
      "contractNumber": {
        "type": "string",
        "minLength": 1
      },
      "taxTreatment": {
        "type": "string",
        "minLength": 1
      },
      "reversesOutboxId": {
        "type": "integer",
        "minimum": 1
      },
      "reversesLedgerEventId": {
        "type": "integer",
        "minimum": 1
      },
      "reversesJournalEntryId": {
        "type": "integer",
        "minimum": 1
      },
      "reason": {
        "type": "string",
        "minLength": 1
      }
    }
  },
  "LEASE_CASUALTY_SETTLED": {
    "$id": "entry://schemas/books/ledger-event/leasing/canonical/LEASE_CASUALTY_SETTLED/v1",
    "type": "object",
    "additionalProperties": true,
    "required": [
      "amountCents"
    ],
    "forbiddenProperties": [
      "journalLines",
      "postingLines",
      "glLines",
      "debits",
      "credits",
      "trustedProducer",
      "verifiedSignature",
      "bypassAuth"
    ],
    "properties": {
      "amountCents": {
        "type": "integer",
        "minimum": 1
      },
      "debitAccountId": {
        "type": "integer",
        "minimum": 1
      },
      "creditAccountId": {
        "type": "integer",
        "minimum": 1
      },
      "role": {
        "type": "string",
        "minLength": 1
      },
      "leaseType": {
        "type": "string",
        "minLength": 1
      },
      "contractId": {
        "type": "integer",
        "minimum": 1
      },
      "contractNumber": {
        "type": "string",
        "minLength": 1
      },
      "taxTreatment": {
        "type": "string",
        "minLength": 1
      },
      "reversesOutboxId": {
        "type": "integer",
        "minimum": 1
      },
      "reversesLedgerEventId": {
        "type": "integer",
        "minimum": 1
      },
      "reversesJournalEntryId": {
        "type": "integer",
        "minimum": 1
      },
      "reason": {
        "type": "string",
        "minLength": 1
      }
    }
  },
  "LEASE_TERMINATED_EARLY": {
    "$id": "entry://schemas/books/ledger-event/leasing/canonical/LEASE_TERMINATED_EARLY/v1",
    "type": "object",
    "additionalProperties": true,
    "required": [
      "amountCents"
    ],
    "forbiddenProperties": [
      "journalLines",
      "postingLines",
      "glLines",
      "debits",
      "credits",
      "trustedProducer",
      "verifiedSignature",
      "bypassAuth"
    ],
    "properties": {
      "amountCents": {
        "type": "integer",
        "minimum": 1
      },
      "debitAccountId": {
        "type": "integer",
        "minimum": 1
      },
      "creditAccountId": {
        "type": "integer",
        "minimum": 1
      },
      "role": {
        "type": "string",
        "minLength": 1
      },
      "leaseType": {
        "type": "string",
        "minLength": 1
      },
      "contractId": {
        "type": "integer",
        "minimum": 1
      },
      "contractNumber": {
        "type": "string",
        "minLength": 1
      },
      "taxTreatment": {
        "type": "string",
        "minLength": 1
      },
      "reversesOutboxId": {
        "type": "integer",
        "minimum": 1
      },
      "reversesLedgerEventId": {
        "type": "integer",
        "minimum": 1
      },
      "reversesJournalEntryId": {
        "type": "integer",
        "minimum": 1
      },
      "reason": {
        "type": "string",
        "minLength": 1
      }
    }
  },
  "LEASE_EXPIRED": {
    "$id": "entry://schemas/books/ledger-event/leasing/canonical/LEASE_EXPIRED/v1",
    "type": "object",
    "additionalProperties": true,
    "required": [
      "amountCents"
    ],
    "forbiddenProperties": [
      "journalLines",
      "postingLines",
      "glLines",
      "debits",
      "credits",
      "trustedProducer",
      "verifiedSignature",
      "bypassAuth"
    ],
    "properties": {
      "amountCents": {
        "type": "integer",
        "minimum": 1
      },
      "debitAccountId": {
        "type": "integer",
        "minimum": 1
      },
      "creditAccountId": {
        "type": "integer",
        "minimum": 1
      },
      "role": {
        "type": "string",
        "minLength": 1
      },
      "leaseType": {
        "type": "string",
        "minLength": 1
      },
      "contractId": {
        "type": "integer",
        "minimum": 1
      },
      "contractNumber": {
        "type": "string",
        "minLength": 1
      },
      "taxTreatment": {
        "type": "string",
        "minLength": 1
      },
      "reversesOutboxId": {
        "type": "integer",
        "minimum": 1
      },
      "reversesLedgerEventId": {
        "type": "integer",
        "minimum": 1
      },
      "reversesJournalEntryId": {
        "type": "integer",
        "minimum": 1
      },
      "reason": {
        "type": "string",
        "minLength": 1
      }
    }
  },
  "LEASE_ASSET_DISPOSED": {
    "$id": "entry://schemas/books/ledger-event/leasing/canonical/LEASE_ASSET_DISPOSED/v1",
    "type": "object",
    "additionalProperties": true,
    "required": [
      "amountCents"
    ],
    "forbiddenProperties": [
      "journalLines",
      "postingLines",
      "glLines",
      "debits",
      "credits",
      "trustedProducer",
      "verifiedSignature",
      "bypassAuth"
    ],
    "properties": {
      "amountCents": {
        "type": "integer",
        "minimum": 1
      },
      "debitAccountId": {
        "type": "integer",
        "minimum": 1
      },
      "creditAccountId": {
        "type": "integer",
        "minimum": 1
      },
      "role": {
        "type": "string",
        "minLength": 1
      },
      "leaseType": {
        "type": "string",
        "minLength": 1
      },
      "contractId": {
        "type": "integer",
        "minimum": 1
      },
      "contractNumber": {
        "type": "string",
        "minLength": 1
      },
      "taxTreatment": {
        "type": "string",
        "minLength": 1
      },
      "reversesOutboxId": {
        "type": "integer",
        "minimum": 1
      },
      "reversesLedgerEventId": {
        "type": "integer",
        "minimum": 1
      },
      "reversesJournalEntryId": {
        "type": "integer",
        "minimum": 1
      },
      "reason": {
        "type": "string",
        "minLength": 1
      }
    }
  }
};
const registrationMetadata = [
  {
    "contractId": "books.event.leasing.legacy.lease.accepted.v1",
    "eventType": "lease.accepted",
    "schemaId": "entry://schemas/books/ledger-event/leasing/legacy/lease.accepted/v1",
    "schemaSha256": "c4fe80fd24b29df64ad85a33f59c0ac0097ab91e3833253a630ae21f1815660b",
    "implementationStatus": "IMPLEMENTED",
    "producers": [
      {
        "module": "entry.lease",
        "sourcePath": "apps/leasing/app.js",
        "outboxTable": "outbox_events"
      }
    ],
    "evidence": [
      "apps/leasing/app.js::POST /api/v1/contracts/:id/events",
      "apps/leasing/service.js::transitionAndEmitEvent()",
      "apps/leasing/service.js::enqueueOutboxEvent()"
    ]
  },
  {
    "contractId": "books.event.leasing.legacy.lease.commenced.v1",
    "eventType": "lease.commenced",
    "schemaId": "entry://schemas/books/ledger-event/leasing/legacy/lease.commenced/v1",
    "schemaSha256": "8ffc31323825cca5e24b4e1cc948238edccada903ed76ffe206a4d913d6a0c17",
    "implementationStatus": "IMPLEMENTED",
    "producers": [
      {
        "module": "entry.lease",
        "sourcePath": "apps/leasing/app.js",
        "outboxTable": "outbox_events"
      }
    ],
    "evidence": [
      "apps/leasing/app.js::POST /api/v1/contracts/:id/events",
      "apps/leasing/service.js::transitionAndEmitEvent()",
      "apps/leasing/service.js::enqueueOutboxEvent()"
    ]
  },
  {
    "contractId": "books.event.leasing.legacy.lease.schedule_posted.v1",
    "eventType": "lease.schedule_posted",
    "schemaId": "entry://schemas/books/ledger-event/leasing/legacy/lease.schedule_posted/v1",
    "schemaSha256": "cdb053254cc1edb40b2f53d7daad91367421dbe61be98bc972c98b0d5bdd58d5",
    "implementationStatus": "IMPLEMENTED",
    "producers": [
      {
        "module": "entry.lease",
        "sourcePath": "apps/leasing/app.js",
        "outboxTable": "outbox_events"
      }
    ],
    "evidence": [
      "apps/leasing/app.js::POST /api/v1/contracts/:id/events",
      "apps/leasing/service.js::transitionAndEmitEvent()",
      "apps/leasing/service.js::enqueueOutboxEvent()",
      "apps/leasing/public/leasing-app.js::postSchedulePayment()"
    ]
  },
  {
    "contractId": "books.event.leasing.legacy.lease.modified.v1",
    "eventType": "lease.modified",
    "schemaId": "entry://schemas/books/ledger-event/leasing/legacy/lease.modified/v1",
    "schemaSha256": "1732925cadecaacadc8466f1bed657ff1a79d5fd12ed611437ccf767111bd62d",
    "implementationStatus": "IMPLEMENTED",
    "producers": [
      {
        "module": "entry.lease",
        "sourcePath": "apps/leasing/app.js",
        "outboxTable": "outbox_events"
      }
    ],
    "evidence": [
      "apps/leasing/app.js::POST /api/v1/contracts/:id/events",
      "apps/leasing/service.js::transitionAndEmitEvent()",
      "apps/leasing/service.js::enqueueOutboxEvent()"
    ]
  },
  {
    "contractId": "books.event.leasing.legacy.lease.rate_adjusted.v1",
    "eventType": "lease.rate_adjusted",
    "schemaId": "entry://schemas/books/ledger-event/leasing/legacy/lease.rate_adjusted/v1",
    "schemaSha256": "c937629b9d021e4c31c2cb93090959077bfe2a4b235191d02a2418b242c3ce58",
    "implementationStatus": "IMPLEMENTED",
    "producers": [
      {
        "module": "entry.lease",
        "sourcePath": "apps/leasing/app.js",
        "outboxTable": "outbox_events"
      }
    ],
    "evidence": [
      "apps/leasing/app.js::POST /api/v1/contracts/:id/events",
      "apps/leasing/service.js::transitionAndEmitEvent()",
      "apps/leasing/service.js::enqueueOutboxEvent()"
    ]
  },
  {
    "contractId": "books.event.leasing.legacy.lease.casualty_settled.v1",
    "eventType": "lease.casualty_settled",
    "schemaId": "entry://schemas/books/ledger-event/leasing/legacy/lease.casualty_settled/v1",
    "schemaSha256": "cd89b5fed8d9e8c9b8ecdd6e51491067adc44b33c78918419ee75bd7f40fcd1a",
    "implementationStatus": "IMPLEMENTED",
    "producers": [
      {
        "module": "entry.lease",
        "sourcePath": "apps/leasing/app.js",
        "outboxTable": "outbox_events"
      }
    ],
    "evidence": [
      "apps/leasing/app.js::POST /api/v1/contracts/:id/events",
      "apps/leasing/service.js::transitionAndEmitEvent()",
      "apps/leasing/service.js::enqueueOutboxEvent()"
    ]
  },
  {
    "contractId": "books.event.leasing.legacy.lease.terminated_early.v1",
    "eventType": "lease.terminated_early",
    "schemaId": "entry://schemas/books/ledger-event/leasing/legacy/lease.terminated_early/v1",
    "schemaSha256": "e0b9b5cfd0045610de48871fd98d618fce26d13da0b8b3a6e82a67e46e4ae872",
    "implementationStatus": "IMPLEMENTED",
    "producers": [
      {
        "module": "entry.lease",
        "sourcePath": "apps/leasing/app.js",
        "outboxTable": "outbox_events"
      }
    ],
    "evidence": [
      "apps/leasing/app.js::POST /api/v1/contracts/:id/events",
      "apps/leasing/service.js::transitionAndEmitEvent()",
      "apps/leasing/service.js::enqueueOutboxEvent()"
    ]
  },
  {
    "contractId": "books.event.leasing.legacy.lease.expired.v1",
    "eventType": "lease.expired",
    "schemaId": "entry://schemas/books/ledger-event/leasing/legacy/lease.expired/v1",
    "schemaSha256": "34a66b9bd9e47e378c225074fdaf56d0a0009ec7d28fc9f1a0345f2c5e782adb",
    "implementationStatus": "IMPLEMENTED",
    "producers": [
      {
        "module": "entry.lease",
        "sourcePath": "apps/leasing/app.js",
        "outboxTable": "outbox_events"
      }
    ],
    "evidence": [
      "apps/leasing/app.js::POST /api/v1/contracts/:id/events",
      "apps/leasing/service.js::transitionAndEmitEvent()",
      "apps/leasing/service.js::enqueueOutboxEvent()"
    ]
  },
  {
    "contractId": "books.event.leasing.legacy.lease.asset_disposed.v1",
    "eventType": "lease.asset_disposed",
    "schemaId": "entry://schemas/books/ledger-event/leasing/legacy/lease.asset_disposed/v1",
    "schemaSha256": "065d1b9abc8c9694d7fb29bb7ff264501f6015b188e9efaa1433ba4227d0b297",
    "implementationStatus": "IMPLEMENTED",
    "producers": [
      {
        "module": "entry.lease",
        "sourcePath": "apps/leasing/app.js",
        "outboxTable": "outbox_events"
      }
    ],
    "evidence": [
      "apps/leasing/app.js::POST /api/v1/contracts/:id/events",
      "apps/leasing/service.js::transitionAndEmitEvent()",
      "apps/leasing/service.js::enqueueOutboxEvent()"
    ]
  },
  {
    "contractId": "books.event.leasing.declared.lease_commenced.v1",
    "eventType": "LEASE_COMMENCED",
    "schemaId": "entry://schemas/books/ledger-event/leasing/declared/LEASE_COMMENCED/v1",
    "schemaSha256": "b51fdacb81798f7b1c93a5b857d8aea6858a67d836f8462280fc8337ab517551",
    "implementationStatus": "IMPLEMENTED",
    "producers": [
      {
        "module": "entry.lease",
        "sourcePath": "apps/leasing/app.js",
        "outboxTable": "outbox_events"
      }
    ],
    "evidence": [
      "apps/leasing/app.js::POST /api/v1/contracts/:id/events",
      "apps/leasing/service.js::transitionAndEmitEvent()",
      "Replaces deprecated alias lease.commenced (ADR-0043 / #1208)"
    ]
  },
  {
    "contractId": "books.event.leasing.declared.lease_rent_billed.v1",
    "eventType": "LEASE_RENT_BILLED",
    "schemaId": "entry://schemas/books/ledger-event/leasing/declared/LEASE_RENT_BILLED/v1",
    "schemaSha256": "cd7d8c1184824b5bd978c7879da93c25b6885b87ecc3f8c8781004e9a0db9dd4",
    "implementationStatus": "DECLARED_ONLY",
    "producers": [],
    "evidence": [
      "src/models/accounting/ledger-events.js::SUPPORTED_LEDGER_EVENT_TYPES",
      "src/models/shared/interaction-contract-registry.js::EVENT_PRODUCER_TRACE (sourcePath: null)"
    ]
  },
  {
    "contractId": "books.event.leasing.declared.lease_period_accrual.v1",
    "eventType": "LEASE_PERIOD_ACCRUAL",
    "schemaId": "entry://schemas/books/ledger-event/leasing/declared/LEASE_PERIOD_ACCRUAL/v1",
    "schemaSha256": "470a340b3f9508d440fac9c15ba852aeec23fb762320389d9cc5992987453fc9",
    "implementationStatus": "DECLARED_ONLY",
    "producers": [],
    "evidence": [
      "src/models/accounting/ledger-events.js::SUPPORTED_LEDGER_EVENT_TYPES",
      "src/models/shared/interaction-contract-registry.js::EVENT_PRODUCER_TRACE (sourcePath: null)"
    ]
  },
  {
    "contractId": "books.event.leasing.declared.lease_payment_settled.v1",
    "eventType": "LEASE_PAYMENT_SETTLED",
    "schemaId": "entry://schemas/books/ledger-event/leasing/declared/LEASE_PAYMENT_SETTLED/v1",
    "schemaSha256": "5b5dd0cef9efaad0331052cd74afc998c09b076474e2c596e5084e367dedb39d",
    "implementationStatus": "DECLARED_ONLY",
    "producers": [],
    "evidence": [
      "src/models/accounting/ledger-events.js::SUPPORTED_LEDGER_EVENT_TYPES",
      "src/models/shared/interaction-contract-registry.js::EVENT_PRODUCER_TRACE (sourcePath: null)"
    ]
  },
  {
    "contractId": "books.event.leasing.declared.lease_residual_disposed.v1",
    "eventType": "LEASE_RESIDUAL_DISPOSED",
    "schemaId": "entry://schemas/books/ledger-event/leasing/declared/LEASE_RESIDUAL_DISPOSED/v1",
    "schemaSha256": "b1a80a256a4f0abb1db6bcb13516c0a0e18b22efb23448292866bdd211a369fb",
    "implementationStatus": "DECLARED_ONLY",
    "producers": [],
    "evidence": [
      "src/models/accounting/ledger-events.js::SUPPORTED_LEDGER_EVENT_TYPES",
      "src/models/shared/interaction-contract-registry.js::EVENT_PRODUCER_TRACE (sourcePath: null)"
    ]
  },
  {
    "contractId": "books.event.leasing.declared.lease_credit_adjustment.v1",
    "eventType": "LEASE_CREDIT_ADJUSTMENT",
    "schemaId": "entry://schemas/books/ledger-event/leasing/declared/LEASE_CREDIT_ADJUSTMENT/v1",
    "schemaSha256": "0e7f6f45915cc4a2f0423290c024a6f27ff1cfae188805ef0342c2db7a8f5316",
    "implementationStatus": "DECLARED_ONLY",
    "producers": [],
    "evidence": [
      "src/models/accounting/ledger-events.js::SUPPORTED_LEDGER_EVENT_TYPES",
      "src/models/shared/interaction-contract-registry.js::EVENT_PRODUCER_TRACE (sourcePath: null)"
    ]
  },
  {
    "contractId": "books.event.leasing.remeasurement.lease_modified_or_remeasured.v1",
    "eventType": "LEASE_MODIFIED_OR_REMEASURED",
    "schemaId": "entry://schemas/books/ledger-event/leasing/remeasurement/LEASE_MODIFIED_OR_REMEASURED/v1",
    "schemaSha256": "c6c9d52b52aaff80e25a2d79c982c0da991e95c205aadcaffe85d815d09c478d",
    "implementationStatus": "IMPLEMENTED",
    "producers": [
      {
        "module": "entry.lease",
        "sourcePath": "apps/leasing/enterprise-service.js",
        "outboxTable": "outbox_events"
      }
    ],
    "evidence": [
      "apps/leasing/enterprise-service.js::remeasureLeaseForCpi()",
      "apps/leasing/accounting-engine.js::applyCpiRentReset()",
      "apps/leasing/enterprise-service.js::applyLeaseModification()",
      "apps/leasing/enterprise-service.js::FX remeasurement producer"
    ]
  },
  {
    "contractId": "books.event.leasing.reclassification.lease_liability_reclassified.v1",
    "eventType": "LEASE_LIABILITY_RECLASSIFIED",
    "schemaId": "entry://schemas/books/ledger-event/leasing/reclassification/LEASE_LIABILITY_RECLASSIFIED/v1",
    "schemaSha256": "0b80221caa599b0b7ef100fee361af15098f432780f4ca2f4e29cad765cc48f5",
    "implementationStatus": "IMPLEMENTED",
    "producers": [
      {
        "module": "entry.lease",
        "sourcePath": "apps/leasing/enterprise-service.js",
        "outboxTable": "outbox_events"
      }
    ],
    "evidence": [
      "apps/leasing/enterprise-service.js::reclassifyLeaseLiabilities()"
    ]
  },
  {
    "contractId": "books.event.leasing.modification.lease_casualty_or_terminated.v1",
    "eventType": "LEASE_CASUALTY_OR_TERMINATED",
    "schemaId": "entry://schemas/books/ledger-event/leasing/modification/LEASE_CASUALTY_OR_TERMINATED/v1",
    "schemaSha256": "c925db502f3b59bbe3372f90b913df5c763f68f20e1d290820ff58b1ff63b1ff",
    "implementationStatus": "IMPLEMENTED",
    "producers": [
      {
        "module": "entry.lease",
        "sourcePath": "apps/leasing/enterprise-service.js",
        "outboxTable": "outbox_events"
      }
    ],
    "evidence": [
      "apps/leasing/enterprise-service.js::applyLeaseModification()"
    ]
  },
  {
    "contractId": "books.event.leasing.novated.lease_novated_opening_recorded.v1",
    "eventType": "LEASE_NOVATED_OPENING_RECORDED",
    "schemaId": "entry://schemas/books/ledger-event/leasing/novated/LEASE_NOVATED_OPENING_RECORDED/v1",
    "schemaSha256": "7e70202c4efe7f3844509403e7a1d7e33cd2a60255313fc84c26b571cd039ffa",
    "implementationStatus": "IMPLEMENTED",
    "producers": [
      {
        "module": "entry.lease",
        "sourcePath": "apps/leasing/novated-opening.js",
        "outboxTable": "outbox_events"
      }
    ],
    "evidence": [
      "apps/leasing/novated-opening.js::postOpeningBalance()",
      "src/models/accounting/ledger-events.js::buildNovatedOpeningBalancePosting()",
      "test/integration/books/novated-opening-balance-events.test.js"
    ]
  },
  {
    "contractId": "books.event.leasing.novated.lease_novated_opening_reversed.v1",
    "eventType": "LEASE_NOVATED_OPENING_REVERSED",
    "schemaId": "entry://schemas/books/ledger-event/leasing/novated/LEASE_NOVATED_OPENING_REVERSED/v1",
    "schemaSha256": "1cd2fb3b2638006626f4be10c1f1fd3d1f51dd565e33c613480534b23baa1035",
    "implementationStatus": "IMPLEMENTED",
    "producers": [
      {
        "module": "entry.lease",
        "sourcePath": "apps/leasing/novated-opening.js",
        "outboxTable": "outbox_events"
      }
    ],
    "evidence": [
      "apps/leasing/novated-opening.js::reverseOpeningBalance()",
      "src/models/accounting/ledger-events.js::buildNovatedOpeningBalanceReversal()",
      "test/integration/books/novated-opening-balance-events.test.js"
    ]
  },
  {
    "contractId": "books.event.leasing.canonical.lease_accepted.v1",
    "eventType": "LEASE_ACCEPTED",
    "schemaId": "entry://schemas/books/ledger-event/leasing/canonical/LEASE_ACCEPTED/v1",
    "schemaSha256": "f17d3d7e2865ab2cef27b4922afbd3d12d41706bdbbdafe04004910ffed727e0",
    "implementationStatus": "IMPLEMENTED",
    "producers": [
      {
        "module": "entry.lease",
        "sourcePath": "apps/leasing/app.js",
        "outboxTable": "outbox_events"
      }
    ],
    "evidence": [
      "apps/leasing/app.js::POST /api/v1/contracts/:id/events",
      "apps/leasing/service.js::transitionAndEmitEvent()",
      "apps/leasing/service.js::enqueueOutboxEvent()",
      "Replaces deprecated alias lease.accepted (ADR-0043 / #1208)"
    ]
  },
  {
    "contractId": "books.event.leasing.canonical.lease_schedule_posted.v1",
    "eventType": "LEASE_SCHEDULE_POSTED",
    "schemaId": "entry://schemas/books/ledger-event/leasing/canonical/LEASE_SCHEDULE_POSTED/v1",
    "schemaSha256": "9e0980ba08464c990bde6191e2d40733058ab7aea5d15cf6a82d008308b9d3bf",
    "implementationStatus": "IMPLEMENTED",
    "producers": [
      {
        "module": "entry.lease",
        "sourcePath": "apps/leasing/public/leasing-app.js",
        "outboxTable": "outbox_events"
      }
    ],
    "evidence": [
      "apps/leasing/public/leasing-app.js::paymentForm",
      "apps/leasing/service.js::transitionAndEmitEvent()",
      "apps/leasing/service.js::enqueueOutboxEvent()",
      "Replaces deprecated alias lease.schedule_posted (ADR-0043 / #1208)"
    ]
  },
  {
    "contractId": "books.event.leasing.canonical.lease_modified.v1",
    "eventType": "LEASE_MODIFIED",
    "schemaId": "entry://schemas/books/ledger-event/leasing/canonical/LEASE_MODIFIED/v1",
    "schemaSha256": "c946dcd7443ac577d09720ae518e1d4bf8695ee0b24d00498dc41c9f338db997",
    "implementationStatus": "IMPLEMENTED",
    "producers": [
      {
        "module": "entry.lease",
        "sourcePath": "apps/leasing/app.js",
        "outboxTable": "outbox_events"
      }
    ],
    "evidence": [
      "apps/leasing/app.js::POST /api/v1/contracts/:id/events",
      "apps/leasing/service.js::transitionAndEmitEvent()",
      "apps/leasing/service.js::enqueueOutboxEvent()",
      "Replaces deprecated alias lease.modified (ADR-0043 / #1208)"
    ]
  },
  {
    "contractId": "books.event.leasing.canonical.lease_rate_adjusted.v1",
    "eventType": "LEASE_RATE_ADJUSTED",
    "schemaId": "entry://schemas/books/ledger-event/leasing/canonical/LEASE_RATE_ADJUSTED/v1",
    "schemaSha256": "7db5ed7285f56d846a3e23b72a1461c062932817eee0192a5e15bd302ca39508",
    "implementationStatus": "IMPLEMENTED",
    "producers": [
      {
        "module": "entry.lease",
        "sourcePath": "apps/leasing/app.js",
        "outboxTable": "outbox_events"
      }
    ],
    "evidence": [
      "apps/leasing/app.js::POST /api/v1/contracts/:id/events",
      "apps/leasing/service.js::transitionAndEmitEvent()",
      "apps/leasing/service.js::enqueueOutboxEvent()",
      "Replaces deprecated alias lease.rate_adjusted (ADR-0043 / #1208)"
    ]
  },
  {
    "contractId": "books.event.leasing.canonical.lease_casualty_settled.v1",
    "eventType": "LEASE_CASUALTY_SETTLED",
    "schemaId": "entry://schemas/books/ledger-event/leasing/canonical/LEASE_CASUALTY_SETTLED/v1",
    "schemaSha256": "49d23a82b8676b75740f4d0b6fe53bfa35812712ccddb74bbfdc8274a32e5c93",
    "implementationStatus": "IMPLEMENTED",
    "producers": [
      {
        "module": "entry.lease",
        "sourcePath": "apps/leasing/app.js",
        "outboxTable": "outbox_events"
      }
    ],
    "evidence": [
      "apps/leasing/app.js::POST /api/v1/contracts/:id/events",
      "apps/leasing/service.js::transitionAndEmitEvent()",
      "apps/leasing/service.js::enqueueOutboxEvent()",
      "Replaces deprecated alias lease.casualty_settled (ADR-0043 / #1208)"
    ]
  },
  {
    "contractId": "books.event.leasing.canonical.lease_terminated_early.v1",
    "eventType": "LEASE_TERMINATED_EARLY",
    "schemaId": "entry://schemas/books/ledger-event/leasing/canonical/LEASE_TERMINATED_EARLY/v1",
    "schemaSha256": "61933e18b5282f4121624d6d7782006e3b4c10264c0a0b510e1d848a70773573",
    "implementationStatus": "IMPLEMENTED",
    "producers": [
      {
        "module": "entry.lease",
        "sourcePath": "apps/leasing/app.js",
        "outboxTable": "outbox_events"
      }
    ],
    "evidence": [
      "apps/leasing/app.js::POST /api/v1/contracts/:id/events",
      "apps/leasing/service.js::transitionAndEmitEvent()",
      "apps/leasing/service.js::enqueueOutboxEvent()",
      "Replaces deprecated alias lease.terminated_early (ADR-0043 / #1208)"
    ]
  },
  {
    "contractId": "books.event.leasing.canonical.lease_expired.v1",
    "eventType": "LEASE_EXPIRED",
    "schemaId": "entry://schemas/books/ledger-event/leasing/canonical/LEASE_EXPIRED/v1",
    "schemaSha256": "acb950e04daeebf1b32d915e310348d1940006cbdaf63ffe22f50825554705bf",
    "implementationStatus": "IMPLEMENTED",
    "producers": [
      {
        "module": "entry.lease",
        "sourcePath": "apps/leasing/app.js",
        "outboxTable": "outbox_events"
      }
    ],
    "evidence": [
      "apps/leasing/app.js::POST /api/v1/contracts/:id/events",
      "apps/leasing/service.js::transitionAndEmitEvent()",
      "apps/leasing/service.js::enqueueOutboxEvent()",
      "Replaces deprecated alias lease.expired (ADR-0043 / #1208)"
    ]
  },
  {
    "contractId": "books.event.leasing.canonical.lease_asset_disposed.v1",
    "eventType": "LEASE_ASSET_DISPOSED",
    "schemaId": "entry://schemas/books/ledger-event/leasing/canonical/LEASE_ASSET_DISPOSED/v1",
    "schemaSha256": "3b9f1135bed36a3d2e02cab0b0bc7536c321436e84a6846e7aed26f38b28be99",
    "implementationStatus": "IMPLEMENTED",
    "producers": [
      {
        "module": "entry.lease",
        "sourcePath": "apps/leasing/app.js",
        "outboxTable": "outbox_events"
      }
    ],
    "evidence": [
      "apps/leasing/app.js::POST /api/v1/contracts/:id/events",
      "apps/leasing/service.js::transitionAndEmitEvent()",
      "apps/leasing/service.js::enqueueOutboxEvent()",
      "Replaces deprecated alias lease.asset_disposed (ADR-0043 / #1208)"
    ]
  }
];

export const LEASE_LEDGER_EVENT_SCHEMA_REGISTRATIONS = deepFreeze(
  Object.fromEntries(registrationMetadata.map((metadata) => [metadata.eventType, registration({
    ...metadata,
    schema: schemaDefinitions[metadata.eventType],
  })])),
);
