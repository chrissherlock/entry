/**
 * Loads and exposes the Mazo Resells (Year 1) tutorial curriculum and
 * provides curriculum lookup and discovery helpers across `tutorials/`.
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadTutorialFile, loadTutorialsDirectory } from './tutorial-dsl.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const TUTORIALS_DIR = path.resolve(__dirname, '..', '..', '..', 'tutorials');
export const MAZO_TUTORIAL_FILE = path.join(TUTORIALS_DIR, 'mazo-resells-y1.tutorial');

export const MAZO_CURRICULUM = loadTutorialFile(MAZO_TUTORIAL_FILE);

export const MAZO_TUTORIAL_KEY = MAZO_CURRICULUM.key;
export const MAZO_FISCAL_YEAR_START = MAZO_CURRICULUM.fiscalYearStart;
export const MAZO_FISCAL_YEAR_END = MAZO_CURRICULUM.fiscalYearEnd;
export const MAZO_BACKGROUND = MAZO_CURRICULUM.background;
export const MAZO_SETUP_STEPS = MAZO_CURRICULUM.setupSteps;
export const MAZO_ACCOUNTS = MAZO_CURRICULUM.accounts;
export const MAZO_MONTHS = MAZO_CURRICULUM.months;
export const MAZO_STEPS = MAZO_CURRICULUM.steps;
export const MAZO_QUIZZES = MAZO_CURRICULUM.quizzes;

export function getTutorialCurriculumById(tutorialId = '') {
  const clean = String(tutorialId || '').trim().toLowerCase();
  if (!clean || clean === 'mazo' || clean === MAZO_TUTORIAL_KEY) {
    return loadTutorialFile(MAZO_TUTORIAL_FILE);
  }
  const all = loadTutorialsDirectory(TUTORIALS_DIR);
  const found = all.find(
    (c) => c.key.toLowerCase() === clean || c.filename.toLowerCase() === clean
  );
  return found || null;
}

export function getTutorialSystemSpec(tutorialId = '') {
  const cur = getTutorialCurriculumById(tutorialId);
  if (!cur) return null;

  const isMazo = cur.key === MAZO_TUTORIAL_KEY;
  const businessName = cur.background?.businessName || cur.title;
  const founderName = cur.background?.founderName || '';
  const founderParts = founderName.trim().split(/\s+/).filter(Boolean);

  const createUserStep = (cur.setupSteps || []).find((s) => s.autoAction?.kind === 'create_user');
  const createUserAction = createUserStep?.autoAction || null;

  const defaultAdminUsername =
    createUserAction?.username ||
    (isMazo ? 'matthew' : (founderParts[0] || 'learner').toLowerCase().replace(/[^a-z0-9]/g, '') || 'learner');
  const defaultAdminGivenName =
    createUserAction?.givenName || founderParts[0] || (isMazo ? 'Matthew' : 'Learner');
  const defaultAdminFamilyName =
    createUserAction?.familyName || (founderParts.length > 1 ? founderParts.slice(1).join(' ') : '');
  const defaultOperationalPassword =
    createUserAction?.password || (isMazo ? 'mazoresells' : 'tutorialpass');

  const systemSlug = isMazo
    ? 'tutorial-mazo-resells'
    : `tutorial-${cur.key.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`;
  const systemName = isMazo
    ? 'Tutorial: Mazo Resells (Year 1)'
    : `Tutorial: ${businessName}`;

  return {
    curriculum: cur,
    id: cur.key,
    title: cur.title,
    businessName,
    founderName,
    currency: cur.currency || 'AUD',
    fiscalYearStart: cur.fiscalYearStart,
    fiscalYearEnd: cur.fiscalYearEnd,
    systemName,
    systemSlug,
    defaultAdminUsername,
    defaultAdminGivenName,
    defaultAdminFamilyName,
    defaultOperationalPassword,
    accountCount: (cur.accounts || []).length,
  };
}

export function doesSystemMatchTutorial(system, specOrId) {
  if (!system) return false;
  const spec = typeof specOrId === 'string' ? getTutorialSystemSpec(specOrId) : specOrId;
  if (!spec) return false;
  const slug = String(system.slug || '').trim().toLowerCase();
  const name = String(system.name || '').trim().toLowerCase();
  const expectedSlug = String(spec.systemSlug || '').toLowerCase();
  const expectedName = String(spec.systemName || '').toLowerCase();
  const biz = String(spec.businessName || '').trim().toLowerCase();
  const title = String(spec.title || '').trim().toLowerCase();

  if (expectedSlug && (slug === expectedSlug || slug.startsWith(`${expectedSlug}-`))) {
    return true;
  }
  if (spec.id === MAZO_TUTORIAL_KEY && /mazo\s*resells/i.test(name)) {
    return true;
  }
  if (expectedName && name === expectedName) {
    return true;
  }
  if (system.isTutorial && biz && name.includes(biz)) {
    return true;
  }
  if (system.isTutorial && title && name.includes(title)) {
    return true;
  }
  return false;
}

export function listAvailableTutorials() {
  return loadTutorialsDirectory(TUTORIALS_DIR).map((cur) => {
    const spec = getTutorialSystemSpec(cur.key);
    return {
      id: cur.key,
      title: cur.title,
      filename: cur.filename,
      currency: cur.currency,
      fiscalYearStart: cur.fiscalYearStart,
      fiscalYearEnd: cur.fiscalYearEnd,
      businessName: cur.background?.businessName || '',
      founderName: cur.background?.founderName || '',
      location: cur.background?.location || '',
      systemName: spec?.systemName || `Tutorial: ${cur.title}`,
      systemSlug: spec?.systemSlug || `tutorial-${cur.key.replace(/_/g, '-')}`,
      defaultAdminUsername: spec?.defaultAdminUsername || 'learner',
      defaultAdminGivenName: spec?.defaultAdminGivenName || 'Learner',
      defaultAdminFamilyName: spec?.defaultAdminFamilyName || '',
      defaultOperationalPassword: spec?.defaultOperationalPassword || 'tutorialpass',
      accountCount: (cur.accounts || []).length,
      spotlightEnabled: cur.spotlightEnabled !== false,
      background: cur.background,
      setupSteps: cur.setupSteps.map((s) => ({
        id: s.id,
        short: s.short || s.title,
        title: s.title,
        targetUrl: s.targetUrl,
        requiresAdmin: Boolean(s.requiresAdmin),
        spotlightEnabled: s.spotlightEnabled !== false,
        actionLabel: s.actionLabel,
        story: s.story,
        concept: s.concept,
        instructions: s.instructions || [],
        instructionSteps: s.instructionSteps || [],
        autoAction: s.autoAction || null,
      })),
      setupStepCount: cur.setupSteps.length,
      monthCount: cur.months.length,
      stepCount: cur.steps.length,
      quizCount: cur.quizzes.length,
    };
  });
}
