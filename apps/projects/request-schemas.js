/**
 * HTTP boundary request-validation schemas for Entry.Projects (`apps/projects/request-schemas.js`, #920).
 */

import { ProjectsError } from './service.js';

const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const ALLOWED_CREATE_PROJECT_KEYS = new Set([
  'bookId',
  'projectCode',
  'name',
  'profileType',
  'accountingTrack',
  'revenueMethod',
  'contractValueCents',
  'budgetTotalCents',
]);

export function parseReconciliationControlBalancesQuery(query = {}, headers = {}) {
  const rawAsOf = query?.asOf !== undefined && query.asOf !== '' ? String(query.asOf).trim() : new Date().toISOString().slice(0, 10);
  if (!ISO_DATE_REGEX.test(rawAsOf)) {
    throw new ProjectsError('Query parameter "asOf" must be a valid YYYY-MM-DD date.', 400, 'INVALID_AS_OF_DATE');
  }
  const parsed = new Date(`${rawAsOf}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== rawAsOf) {
    throw new ProjectsError('Query parameter "asOf" is not a calendar-valid date.', 400, 'INVALID_AS_OF_DATE');
  }

  const rawGuid = query?.moduleGuid || headers?.['x-module-guid'] || null;
  const moduleGuid = rawGuid ? String(rawGuid).trim() : null;
  if (moduleGuid && !UUID_REGEX.test(moduleGuid)) {
    throw new ProjectsError('moduleGuid must be a valid UUID when provided.', 400, 'INVALID_MODULE_GUID');
  }
  const rawLedger = query?.ledgerId ?? headers?.['x-ledger-id'] ?? null;
  if (rawLedger === null || rawLedger === undefined || String(rawLedger).trim() === '') {
    throw new ProjectsError('An explicit authorized ledgerId is required for Projects reconciliation.', 400, 'PROJECTS_SCOPE_REQUIRED');
  }
  const ledgerId = Number(rawLedger);
  if (!Number.isSafeInteger(ledgerId) || ledgerId <= 0) {
    throw new ProjectsError('Query/header ledgerId must be a positive integer.', 400, 'INVALID_LEDGER_ID');
  }
  const scopes = [
    query?.bookId,
    query?.entityId,
    headers?.['x-book-id'],
    headers?.['x-entity-id'],
  ].map((value) => (value !== null && value !== undefined ? String(value).trim() : '')).filter(Boolean);
  if (scopes.length === 0) {
    throw new ProjectsError('An explicit bookId or entityId scope is required for Projects reconciliation.', 400, 'PROJECTS_SCOPE_REQUIRED');
  }
  if (new Set(scopes.map((scope) => scope.toLowerCase())).size > 1) {
    throw new ProjectsError('Supplied Projects book and entity scopes do not match.', 422, 'PROJECTS_SCOPE_MISMATCH');
  }
  const entityId = scopes[0].slice(0, 80);
  return { asOfDate: rawAsOf, moduleGuid, ledgerId, entityId, bookId: entityId };
}

export function parseCreateProjectBody(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new ProjectsError('Request body must be a JSON object.', 400, 'INVALID_PROJECT_BODY');
  }
  for (const key of Object.keys(body)) {
    if (!ALLOWED_CREATE_PROJECT_KEYS.has(key)) {
      throw new ProjectsError(`Unexpected field "${key}" is not allowed on project creation.`, 400, 'PROJECT_MASS_ASSIGNMENT_FORBIDDEN');
    }
  }
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name) {
    throw new ProjectsError('Project name is required.', 400, 'PROJECT_NAME_REQUIRED');
  }
  for (const numField of ['contractValueCents', 'budgetTotalCents']) {
    if (body[numField] !== undefined) {
      const n = Number(body[numField]);
      if (!Number.isFinite(n) || n < 0) {
        throw new ProjectsError(`Field "${numField}" must be a non-negative number.`, 400, 'INVALID_PROJECT_AMOUNT');
      }
    }
  }
  return {
    bookId: body.bookId,
    projectCode: body.projectCode,
    name,
    profileType: body.profileType,
    accountingTrack: body.accountingTrack,
    revenueMethod: body.revenueMethod,
    contractValueCents: body.contractValueCents,
    budgetTotalCents: body.budgetTotalCents,
  };
}
