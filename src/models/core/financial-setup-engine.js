/**
 * Shared Financial Check-In & Opening Balances Engine (#1026).
 *
 * Implements Personal & Business edition setup task workflows, permission-gated
 * task assignability (never silently escalating module grants), evidence tracking,
 * exact integer-cent opening-balance validation, and fail-closed cutover gating.
 */

export class FinancialSetupError extends Error {
  constructor(message, status = 400, code = 'FINANCIAL_SETUP_ERROR') {
    super(message);
    this.name = 'FinancialSetupError';
    this.status = status;
    this.code = code;
  }
}

const VALID_EDITIONS = new Set(['PERSONAL', 'BUSINESS']);
const VALID_TASK_STATUSES = new Set(['PENDING', 'ASSIGNED', 'SUBMITTED', 'VERIFIED', 'APPROVED']);

export function createFinancialSetupSession({ edition = 'BUSINESS', bookId = 'default', enabledModules = ['entry.books'] } = {}) {
  const normEdition = String(edition || '').toUpperCase();
  if (!VALID_EDITIONS.has(normEdition)) {
    throw new FinancialSetupError(`Unsupported edition "${edition}".`, 400, 'INVALID_EDITION');
  }
  return {
    edition: normEdition,
    bookId: String(bookId),
    enabledModules: [...new Set(enabledModules)],
    tasks: new Map(),
    openingLines: [],
    cutoverLockedAt: null,
  };
}

export function registerSetupTask(session, { taskId, domain, title, requiredCapability, requiresIndependentApproval = false }) {
  if (!taskId || !domain || !title || !requiredCapability) {
    throw new FinancialSetupError('taskId, domain, title, and requiredCapability are required.', 400, 'INVALID_TASK');
  }
  const task = {
    taskId: String(taskId),
    domain: String(domain),
    title: String(title),
    requiredCapability: String(requiredCapability),
    requiresIndependentApproval: Boolean(requiresIndependentApproval),
    assigneeActorId: null,
    preparedBy: null,
    approvedBy: null,
    evidenceIds: [],
    status: 'PENDING',
  };
  session.tasks.set(task.taskId, task);
  return task;
}

/**
 * Assign a setup task to an actor only if the actor ALREADY holds the required
 * capability — assignment never silently grants module or ledger permissions.
 */
export function assignSetupTask(session, { taskId, assigneeActorId, assigneeCapabilities = [] }) {
  if (session.cutoverLockedAt) {
    throw new FinancialSetupError('Setup session is already locked for cutover.', 409, 'CUTOVER_LOCKED');
  }
  const task = session.tasks.get(String(taskId));
  if (!task) throw new FinancialSetupError(`Task "${taskId}" not found.`, 404, 'TASK_NOT_FOUND');
  const caps = new Set(assigneeCapabilities);
  if (!caps.has(task.requiredCapability)) {
    throw new FinancialSetupError(
      `Actor "${assigneeActorId}" lacks required capability "${task.requiredCapability}"; assignment cannot escalate permissions.`,
      403,
      'PERMISSION_ESCALATION_DENIED'
    );
  }
  task.assigneeActorId = String(assigneeActorId);
  task.status = 'ASSIGNED';
  return task;
}

export function submitSetupTaskEvidence(session, { taskId, actorId, evidenceIds = [] }) {
  const task = session.tasks.get(String(taskId));
  if (!task) throw new FinancialSetupError(`Task "${taskId}" not found.`, 404, 'TASK_NOT_FOUND');
  if (!Array.isArray(evidenceIds) || evidenceIds.length === 0) {
    throw new FinancialSetupError('At least one evidence ID is required.', 400, 'EVIDENCE_REQUIRED');
  }
  task.preparedBy = String(actorId);
  task.evidenceIds = [...new Set([...task.evidenceIds, ...evidenceIds.map(String)])];
  task.status = 'SUBMITTED';
  return task;
}

export function approveSetupTask(session, { taskId, approverActorId }) {
  const task = session.tasks.get(String(taskId));
  if (!task) throw new FinancialSetupError(`Task "${taskId}" not found.`, 404, 'TASK_NOT_FOUND');
  if (task.status !== 'SUBMITTED' && task.status !== 'VERIFIED') {
    throw new FinancialSetupError('Task must have submitted evidence before approval.', 409, 'TASK_NOT_SUBMITTED');
  }
  if (task.requiresIndependentApproval && String(approverActorId) === String(task.preparedBy)) {
    throw new FinancialSetupError('Maker-checker SoD violation: preparer cannot self-approve this setup task.', 403, 'SOD_VIOLATION');
  }
  task.approvedBy = String(approverActorId);
  task.status = 'APPROVED';
  return task;
}

export function validateOpeningBalanceLines(lines) {
  if (!Array.isArray(lines) || lines.length < 2) {
    throw new FinancialSetupError('At least two opening balance lines are required.', 400, 'INVALID_OPENING_LINES');
  }
  let debitTotal = 0;
  let creditTotal = 0;
  for (const line of lines) {
    const dr = Number(line.debitCents || 0);
    const cr = Number(line.creditCents || 0);
    if (!Number.isSafeInteger(dr) || dr < 0 || !Number.isSafeInteger(cr) || cr < 0) {
      throw new FinancialSetupError('Opening balance amounts must be non-negative integer cents.', 400, 'INVALID_AMOUNT');
    }
    if ((dr > 0 && cr > 0) || (dr === 0 && cr === 0)) {
      throw new FinancialSetupError('Each opening line must carry either a positive debit or credit.', 400, 'INVALID_LINE_SIDE');
    }
    debitTotal += dr;
    creditTotal += cr;
  }
  if (debitTotal <= 0 || debitTotal !== creditTotal) {
    throw new FinancialSetupError(
      `Opening balances are out of balance (debits=${debitTotal}, credits=${creditTotal}).`,
      400,
      'OPENING_BALANCE_UNBALANCED'
    );
  }
  return { balanced: true, totalDebitCents: debitTotal, totalCreditCents: creditTotal };
}

export function executeFinancialCutover(session, { openingLines, cutoverBy }) {
  if (session.cutoverLockedAt) {
    return { cutoverLockedAt: session.cutoverLockedAt, idempotentReplay: true };
  }
  for (const task of session.tasks.values()) {
    if (!VALID_TASK_STATUSES.has(task.status) || task.status !== 'APPROVED') {
      throw new FinancialSetupError(
        `Cannot cut over: setup task "${task.taskId}" is in status "${task.status}" (APPROVED required).`,
        409,
        'INCOMPLETE_SETUP_TASKS'
      );
    }
  }
  const totals = validateOpeningBalanceLines(openingLines);
  session.openingLines = openingLines.map((l) => ({ ...l }));
  session.cutoverLockedAt = new Date().toISOString();
  session.cutoverBy = String(cutoverBy);
  return { cutoverLockedAt: session.cutoverLockedAt, totals, idempotentReplay: false };
}
