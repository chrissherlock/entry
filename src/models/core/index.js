/**
 * Unified `entry.core` Platform Foundation Facade (`src/models/core/index.js`).
 */

import { openCoreDatabase, ensureCoreSchema, CoreError } from './db.js';
import { createCoreGovernanceService } from './governance.js';
import { createCoreIdempotencyService } from './idempotency.js';
import { createCorePartiesService } from './parties.js';
import { createCoreReferenceDataService } from './reference-data.js';
import { createCoreAuditService } from './audit.js';
import { createOnboardingService } from './onboarding.js';
import { createCoreSystemCurrencyService } from './system-currency.js';
export { createCoreMembershipProvisioner } from './membership-provisioning.js';
export { createCoreMembershipLookup } from './membership-lookup.js';

export { openCoreDatabase, ensureCoreSchema, CoreError };

export function createEntryCoreService(db) {
  const governance = createCoreGovernanceService(db);
  const idempotency = createCoreIdempotencyService(db);
  const parties = createCorePartiesService(db);
  const audit = createCoreAuditService(db);
  const referenceData = createCoreReferenceDataService(db, { auditService: audit });
  const onboarding = createOnboardingService(db, { referenceData, audit });
  const systemCurrency = createCoreSystemCurrencyService(db);

  return {
    db,
    governance,
    idempotency,
    parties,
    referenceData,
    audit,
    onboarding,
    systemCurrency,
  };
}
