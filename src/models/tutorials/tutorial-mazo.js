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

export function listAvailableTutorials() {
  return loadTutorialsDirectory(TUTORIALS_DIR).map((cur) => ({
    id: cur.key,
    title: cur.title,
    filename: cur.filename,
    currency: cur.currency,
    fiscalYearStart: cur.fiscalYearStart,
    fiscalYearEnd: cur.fiscalYearEnd,
    businessName: cur.background?.businessName || '',
    founderName: cur.background?.founderName || '',
    location: cur.background?.location || '',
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
  }));
}
