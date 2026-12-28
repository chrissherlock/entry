/**
 * Password hashing and constant-time verification facade (`src/models/auth/password.js`).
 * Re-exports the canonical implementation from `packages/shared-runtime/password.js` (#918).
 */

export { hashPassword, verifyPassword } from '../../../packages/shared-runtime/password.js';
