/**
 * Shared runtime primitives (`packages/shared-runtime/index.js`, #918).
 *
 * Depends strictly on Node.js built-ins; never imports from `src/` or `apps/`.
 */

export { utcNowIso, runInTransaction, withTransaction } from './sqlite.js';
export { hashPassword, verifyPassword } from './password.js';
export {
  registerTracingBridge,
  getCurrentTraceContext,
  recordCurrentTraceEvent,
  runWithCurrentTraceSpan,
  runWithTraceContext,
} from './tracing-bridge.js';
