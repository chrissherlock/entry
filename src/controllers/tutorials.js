/**
 * Express router for interactive accounting tutorials, exposing catalog
 * discovery and tutorial session start, setup, posting, quiz, replay,
 * and reset endpoints.
 */

import {
  doesSystemMatchTutorial,
  getTutorialSystemSpec,
} from '../models/tutorials/tutorial-mazo.js';

export function createTutorialsRouter(deps) {
  const {
    express,
    isMultiDb,
    ledger,
    auth,
    audit,
    tutorial,
    requireAuth,
    getSessionToken,
    getLedgerId,
    buildStatePayload,
    listAvailableTutorials,
    getTutorialCurriculumById,
    shouldIncludeState,
  } = deps;
  const router = express.Router();

  router.get('/tutorials', (_req, res) => {
    res.json({ tutorials: listAvailableTutorials() });
  });

  router.use('/tutorial/:tutorialId', requireAuth, (req, res, next) => {
    const cur = getTutorialCurriculumById(req.params.tutorialId);
    if (!cur) {
      res.status(404).json({ error: `Tutorial "${req.params.tutorialId}" not found in tutorials/.` });
      return;
    }
    const spec = getTutorialSystemSpec(cur.key);
    if (isMultiDb) {
      if (!req.system?.isTutorial) {
        res.status(403).json({
          error: 'Interactive tutorial endpoints can only be used inside a dedicated Tutorial system.',
        });
        return;
      }
      if (spec && !doesSystemMatchTutorial(req.system, spec)) {
        res.status(403).json({
          error: `You are currently signed into "${req.system.name}". The "${cur.title}" tutorial requires its own dedicated tutorial database ("${spec.systemName}").`,
        });
        return;
      }
    } else {
      const activeLedger = ledger.resolveLedger(getLedgerId(req));
      const isTutorialLedger =
        /mazo\s*resells|^tutorial:/i.test(String(activeLedger?.name || '')) ||
        Boolean(req.user?.role === 'admin' && req.params.tutorialId === 'mazo');
      if (!isTutorialLedger) {
        res.status(403).json({
          error: 'Interactive tutorial endpoints are restricted to tutorial ledgers.',
        });
        return;
      }
    }
    req.tutorialCurriculum = cur;
    next();
  });

  router.get('/tutorial/:tutorialId/state', requireAuth, (req, res) => {
    res.json({ tutorial: tutorial.getTutorialState(req.user, req.tutorialCurriculum.key) });
  });

  router.post('/tutorial/:tutorialId/start', requireAuth, (req, res) => {
    const tutState = tutorial.startOrResume(req.user, req.tutorialCurriculum.key);
    const refreshedUser = auth.getSessionUser(getSessionToken(req)) || req.user;
    res.json({
      tutorial: tutState,
      ...(shouldIncludeState(req) ? { state: buildStatePayload(tutState.ledgerId, refreshedUser) } : {}),
    });
  });

  router.post('/tutorial/:tutorialId/setup-step', requireAuth, (req, res) => {
    const result = tutorial.completeSetupStep(req.user, req.body ?? {}, req.tutorialCurriculum.key);
    const refreshedUser = auth.getSessionUser(getSessionToken(req)) || req.user;
    if (!req.body?.verifyOnly && !req.body?.skip && result.stepId !== '0.1') {
      const actionMap = {
        '0.2': 'system.regional_update',
        '0.3': 'tutorial.setup_verify',
        '0.4': 'user.create',
        '0.5': 'accounts.provision',
      };
      audit.record({
        actor: req.user,
        action: actionMap[result.stepId] || 'tutorial.setup_step',
        targetType: 'system',
        targetId: result.tutorial.ledgerId,
        targetLabel: `Tutorial Setup ${result.stepId}`,
        details: { stepId: result.stepId, message: result.message },
      });
    }
    res.json({
      ...result,
      ...(shouldIncludeState(req) ? { state: result.tutorial.ledgerId ? buildStatePayload(result.tutorial.ledgerId, refreshedUser) : null } : {}),
    });
  });

  router.post('/tutorial/:tutorialId/post-step', requireAuth, (req, res) => {
    const result = tutorial.postStep(req.user, req.body ?? {}, req.tutorialCurriculum.key);
    const refreshedUser = auth.getSessionUser(getSessionToken(req)) || req.user;
    audit.record({
      actor: req.user,
      action: result.isYearEndClose ? 'period.close_year' : 'journal.create',
      targetType: 'journal_entry',
      targetId: result.entry?.id ?? result.tutorial.ledgerId,
      targetLabel: `Step ${result.stepId}: ${result.entry?.description || result.title || 'Tutorial Entry'}`,
      details: {
        stepId: result.stepId,
        mode: req.body?.mode || 'auto',
        entryId: result.entry?.id ?? null,
      },
    });
    res.json({
      ...result,
      ...(shouldIncludeState(req) ? { state: buildStatePayload(result.tutorial.ledgerId, refreshedUser) } : {}),
    });
  });

  router.post('/tutorial/:tutorialId/quiz', requireAuth, (req, res) => {
    const result = tutorial.submitQuiz(req.user, req.body ?? {}, req.tutorialCurriculum.key);
    res.json(result);
  });

  router.post('/tutorial/:tutorialId/replay-month', requireAuth, (req, res) => {
    const tutState = tutorial.replayFromMonth(req.user, req.body?.month, req.tutorialCurriculum.key);
    const refreshedUser = auth.getSessionUser(getSessionToken(req)) || req.user;
    audit.record({
      actor: req.user,
      action: 'tutorial.replay_month',
      targetType: 'system',
      targetId: tutState.ledgerId,
      targetLabel: `Replay Tutorial from Month ${req.body?.month}`,
      details: { month: Number(req.body?.month || 1) },
    });
    res.json({
      tutorial: tutState,
      ...(shouldIncludeState(req) ? { state: buildStatePayload(tutState.ledgerId, refreshedUser) } : {}),
    });
  });

  router.post('/tutorial/:tutorialId/reset', requireAuth, (req, res) => {
    const tutState = tutorial.resetTutorial(req.user, req.tutorialCurriculum.key);
    const refreshedUser = auth.getSessionUser(getSessionToken(req)) || req.user;
    audit.record({
      actor: req.user,
      action: 'tutorial.reset',
      targetType: 'system',
      targetId: tutState.ledgerId,
      targetLabel: 'Reset Interactive Tutorial',
      details: {},
    });
    res.json({
      tutorial: tutState,
      ...(shouldIncludeState(req) ? { state: buildStatePayload(tutState.ledgerId, refreshedUser) } : {}),
    });
  });

  return router;
}
