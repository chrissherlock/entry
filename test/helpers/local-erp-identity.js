import { bootstrapLocalErpIdentity } from '../../src/models/auth/local-erp-identity.js';

/**
 * Explicitly bootstraps an ephemeral or isolated Books test database. Production
 * startup never calls this helper; tests opt in before mounting createApp(db).
 */
export function bootstrapTestLocalErpIdentity(db) {
  return bootstrapLocalErpIdentity(db, {
    actor: 'automated-test-fixture',
    reason: 'Explicit bootstrap of an isolated single-database test fixture.',
  });
}
