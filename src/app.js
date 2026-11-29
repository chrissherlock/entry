import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { DEFAULT_ACCOUNTS } from './db.js';
import { createLedger, LedgerError } from './ledger.js';
import {
  createAuth,
  parseCookies,
  SESSION_COOKIE_NAME,
  SESSION_TTL_MS,
} from './auth.js';
import { createAuditLog } from './audit.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');

export function createApp(db) {
  const app = express();
  const ledger = createLedger(db);
  const auth = createAuth(db);
  const audit = createAuditLog(db);

  app.use(express.json());
  app.use(express.static(PUBLIC_DIR));

  app.get('/users', (_req, res) => {
    res.redirect('/settings#users');
  });

  app.get('/systems/new', (_req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, 'new-system.html'));
  });

  app.get('/settings', (_req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, 'settings.html'));
  });

  function getSessionToken(req) {
    const cookies = parseCookies(req.headers.cookie);
    return cookies[SESSION_COOKIE_NAME] || '';
  }

  function isHttpsRequest(req) {
    return Boolean(req.secure || req.headers['x-forwarded-proto'] === 'https');
  }

  function setSessionCookie(req, res, token) {
    const maxAgeSec = Math.floor(SESSION_TTL_MS / 1000);
    const parts = [
      `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
      'HttpOnly',
      'SameSite=Lax',
      'Path=/',
      `Max-Age=${maxAgeSec}`,
    ];
    if (isHttpsRequest(req)) {
      parts.push('Secure');
    }
    res.setHeader('Set-Cookie', parts.join('; '));
  }

  function clearSessionCookie(req, res) {
    const parts = [
      `${SESSION_COOKIE_NAME}=`,
      'HttpOnly',
      'SameSite=Lax',
      'Path=/',
      'Max-Age=0',
    ];
    if (isHttpsRequest(req)) {
      parts.push('Secure');
    }
    res.setHeader('Set-Cookie', parts.join('; '));
  }

  function requireAuth(req, res, next) {
    const token = getSessionToken(req);
    const user = auth.getSessionUser(token);
    if (!user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    req.user = user;
    next();
  }

  function requireAdmin(req, res, next) {
    if (req.user?.role !== 'admin') {
      res.status(403).json({ error: 'Administrator access required.' });
      return;
    }
    next();
  }

  function getLedgerId(req) {
    const raw = req.query.ledgerId ?? req.body?.ledgerId;
    if (raw === undefined || raw === null || raw === '') {
      return undefined;
    }
    return raw;
  }

  function buildStatePayload(ledgerId, user) {
    const summary = ledger.getSummary(ledgerId);
    const activeId = summary.activeLedger.id;
    const openingBalances = ledger.getOpeningBalances(activeId);
    const journalEntries = ledger.listJournalEntries(activeId);
    const fiscalCloses = ledger.listFiscalCloses(activeId);
    const ledgers = ledger.listLedgers();
    return {
      user,
      ledgers,
      ...summary,
      openingBalances,
      journalEntries,
      fiscalCloses,
    };
  }

  /* ---------------- Auth Routes (Public) ---------------- */

  app.get('/api/auth/me', (req, res) => {
    const token = getSessionToken(req);
    const user = auth.getSessionUser(token);
    res.json({
      authenticated: Boolean(user),
      user,
      systemSettings: user ? auth.getSystemSettings() : null,
    });
  });

  app.post('/api/auth/login', (req, res) => {
    const { user, token } = auth.login(req.body ?? {});
    setSessionCookie(req, res, token);
    res.json({ user });
  });

  app.post('/api/auth/logout', (req, res) => {
    const token = getSessionToken(req);
    if (token) {
      auth.logout(token);
    }
    clearSessionCookie(req, res);
    res.json({ ok: true });
  });

  app.patch('/api/auth/me/regional', requireAuth, (req, res) => {
    const { user, changes } = auth.updateUserRegionalSettingsWithDiff(req.user.id, req.body ?? {});

    if (Object.keys(changes).length > 0) {
      audit.record({
        actor: req.user,
        action: 'user.regional_update',
        targetType: 'user',
        targetId: user.id,
        targetLabel: `${user.formattedName} (${user.username})`,
        details: changes,
      });
    }

    res.json({
      user,
      systemSettings: auth.getSystemSettings(),
      ...(req.user.role === 'admin' ? { auditLogs: audit.list({ limit: 100 }) } : {}),
    });
  });

  app.patch('/api/auth/me/profile', requireAuth, (req, res) => {
    const { user, changes } = auth.updateMyProfileWithDiff(req.user.id, req.body ?? {});

    if (Object.keys(changes).length > 0) {
      audit.record({
        actor: req.user,
        action: 'user.profile_update',
        targetType: 'user',
        targetId: user.id,
        targetLabel: `${user.formattedName} (${user.username})`,
        details: changes,
      });
    }

    res.json({
      user,
      ...(req.user.role === 'admin' ? { auditLogs: audit.list({ limit: 100 }) } : {}),
    });
  });

  app.post('/api/auth/me/password', requireAuth, (req, res) => {
    const result = auth.changeMyPassword(req.user.id, req.body ?? {}, getSessionToken(req));

    audit.record({
      actor: req.user,
      action: 'user.password_change',
      targetType: 'user',
      targetId: result.user.id,
      targetLabel: `${result.user.formattedName} (${result.user.username})`,
      details: {
        passwordChanged: true,
        selfService: true,
        clearedDefaultPassword: result.clearedDefaultPassword,
        otherSessionsRevoked: result.otherSessionsRevoked,
      },
    });

    res.json({
      ok: result.ok,
      user: result.user,
      ...(req.user.role === 'admin' ? { auditLogs: audit.list({ limit: 100 }) } : {}),
    });
  });

  /* ---------------- System Settings, User Management & Audit Routes (Admin Only) ---------------- */

  app.get('/api/system-settings', requireAuth, (_req, res) => {
    res.json({ systemSettings: auth.getSystemSettings() });
  });

  app.patch('/api/system-settings', requireAuth, requireAdmin, (req, res) => {
    const { systemSettings, changes } = auth.updateSystemSettingsWithDiff(req.body ?? {});
    const updatedUser = auth.getSessionUser(getSessionToken(req)) || req.user;

    if (Object.keys(changes).length > 0) {
      audit.record({
        actor: req.user,
        action: 'system_settings.update',
        targetType: 'system',
        targetId: '1',
        targetLabel: 'System Settings',
        details: changes,
      });
    }

    res.json({
      systemSettings,
      user: updatedUser,
      users: auth.listUsers(),
      auditLogs: audit.list({ limit: 100 }),
    });
  });

  app.get('/api/users', requireAuth, requireAdmin, (_req, res) => {
    res.json({ users: auth.listUsers() });
  });

  app.post('/api/users', requireAuth, requireAdmin, (req, res) => {
    const user = auth.createUser(req.body ?? {});
    audit.record({
      actor: req.user,
      action: 'user.create',
      targetType: 'user',
      targetId: user.id,
      targetLabel: `${user.formattedName} (${user.username})`,
      details: {
        username: user.username,
        title: user.title,
        fullName: user.fullName,
        role: user.role,
        timezone: user.timezone,
      },
    });
    res.status(201).json({
      user,
      users: auth.listUsers(),
      auditLogs: audit.list({ limit: 100 }),
    });
  });

  app.patch('/api/users/:id', requireAuth, requireAdmin, (req, res) => {
    const { user: updated, changes } = auth.updateUserWithDiff(
      req.params.id,
      req.body ?? {},
      req.user.id
    );
    const currentUser = updated.id === req.user.id ? updated : req.user;

    if (Object.keys(changes).length > 0) {
      let action = 'user.update';
      if (changes.isDisabled?.to === true) {
        action = 'user.disable';
      } else if (changes.isDisabled?.to === false) {
        action = 'user.enable';
      }

      audit.record({
        actor: req.user,
        action,
        targetType: 'user',
        targetId: updated.id,
        targetLabel: `${updated.formattedName} (${updated.username})`,
        details: changes,
      });
    }

    res.json({
      user: updated,
      currentUser,
      users: auth.listUsers(),
      auditLogs: audit.list({ limit: 100 }),
    });
  });

  app.get('/api/audit-logs', requireAuth, requireAdmin, (req, res) => {
    const logs = audit.list({
      limit: req.query.limit,
      targetType: req.query.targetType,
    });
    res.json({ logs });
  });

  /* ---------------- Protected Ledger Routes ---------------- */

  app.get('/api/ledgers', requireAuth, (_req, res) => {
    res.json({ ledgers: ledger.listLedgers() });
  });

  app.get('/api/ledgers/defaults', requireAuth, (_req, res) => {
    res.json({
      defaultAccounts: DEFAULT_ACCOUNTS.map((a) => ({
        code: a.code,
        name: a.name,
        type: a.type,
        isSystem: Boolean(a.isSystem),
      })),
    });
  });

  app.post('/api/ledgers', requireAuth, (req, res) => {
    const body = req.body ?? {};
    const hasOpeningBalances =
      Array.isArray(body.openingBalances) && body.openingBalances.length > 0;
    if (hasOpeningBalances && req.user?.role !== 'admin') {
      res.status(403).json({ error: 'Administrator access required to set opening balances.' });
      return;
    }

    const created = ledger.createLedgerSystem(body, req.user);
    audit.record({
      actor: req.user,
      action: 'system.create',
      targetType: 'system',
      targetId: created.id,
      targetLabel: created.name,
      details: {
        name: created.name,
        currency: created.currency,
        fiscalYearStart: created.fiscalYearStart,
        fiscalYearEnd: created.fiscalYearEnd,
        accountingMethod: created.accountingMethod,
      },
    });
    res.status(201).json({
      ledger: created,
      ...buildStatePayload(created.id, req.user),
    });
  });

  app.delete('/api/ledgers/:id', requireAuth, (req, res) => {
    const result = ledger.deleteLedgerSystem(req.params.id);
    audit.record({
      actor: req.user,
      action: 'system.delete',
      targetType: 'system',
      targetId: result.deletedId,
      targetLabel: result.deletedName,
      details: { name: result.deletedName },
    });
    res.json({
      ...result,
      ...buildStatePayload(undefined, req.user),
    });
  });

  app.get('/api/state', requireAuth, (req, res) => {
    res.json(buildStatePayload(getLedgerId(req), req.user));
  });

  app.get('/api/accounts', requireAuth, (req, res) => {
    res.json({ accounts: ledger.listAccounts(getLedgerId(req)) });
  });

  app.post('/api/accounts', requireAuth, (req, res) => {
    const ledgerId = getLedgerId(req);
    const account = ledger.createAccount(req.body ?? {}, ledgerId);
    res.status(201).json({
      account,
      ...buildStatePayload(account.ledgerId, req.user),
    });
  });

  app.delete('/api/accounts/:id', requireAuth, (req, res) => {
    const ledgerId = getLedgerId(req);
    const result = ledger.deleteAccount(req.params.id, ledgerId);
    res.json({
      ...result,
      ...buildStatePayload(ledgerId, req.user),
    });
  });

  app.get('/api/opening-balances', requireAuth, (req, res) => {
    res.json(ledger.getOpeningBalances(getLedgerId(req)));
  });

  app.put('/api/opening-balances', requireAuth, requireAdmin, (req, res) => {
    const ledgerId = getLedgerId(req);
    const saved = ledger.saveOpeningBalances(req.body ?? {}, ledgerId, req.user);
    const payload = buildStatePayload(ledgerId, req.user);

    audit.record({
      actor: req.user,
      action: 'opening_balances.update',
      targetType: 'system',
      targetId: payload.activeLedger.id,
      targetLabel: payload.activeLedger.name,
      details: {
        lineCount: saved.entry?.lines?.length ?? 0,
        cleared: !saved.entry,
      },
    });

    res.json(payload);
  });

  app.get('/api/journal-entries', requireAuth, (req, res) => {
    res.json({ journalEntries: ledger.listJournalEntries(getLedgerId(req)) });
  });

  app.post('/api/journal-entries', requireAuth, (req, res) => {
    const ledgerId = getLedgerId(req);
    const entry = ledger.createJournalEntry(req.body ?? {}, ledgerId, req.user);
    res.status(201).json({
      entry,
      ...buildStatePayload(ledgerId, req.user),
    });
  });

  app.post('/api/journal-entries/:id/void', requireAuth, (req, res) => {
    const ledgerId = getLedgerId(req);
    const { originalEntry, reversalEntry } = ledger.voidJournalEntry(
      req.params.id,
      req.body ?? {},
      ledgerId,
      req.user
    );
    const payload = buildStatePayload(ledgerId, req.user);

    audit.record({
      actor: req.user,
      action: 'journal.void',
      targetType: 'journal',
      targetId: originalEntry.id,
      targetLabel: `#${originalEntry.id} ${originalEntry.description}`,
      details: {
        ledgerId: payload.activeLedger.id,
        ledgerName: payload.activeLedger.name,
        originalEntryId: originalEntry.id,
        reversalEntryId: reversalEntry.id,
        amountCents: originalEntry.totalDebitCents,
        reason: reversalEntry.voidReason || '',
      },
    });

    res.status(201).json({
      originalEntry,
      reversalEntry,
      ...payload,
    });
  });

  app.delete('/api/journal-entries/:id', requireAuth, (_req, res) => {
    res.status(405).json({
      error:
        'Posted journal entries are immutable and cannot be deleted. Void the entry to post a reversing entry instead.',
    });
  });

  /* ---------------- Period Locking & Year-End Close Routes (Admin Only) ---------------- */

  app.put('/api/period/lock', requireAuth, requireAdmin, (req, res) => {
    const ledgerId = getLedgerId(req);
    const { activeLedger, previousLockThroughDate, lockThroughDate } = ledger.setPeriodLock(
      ledgerId,
      req.body ?? {},
      req.user
    );

    if (previousLockThroughDate !== lockThroughDate) {
      audit.record({
        actor: req.user,
        action: lockThroughDate ? 'period.lock' : 'period.unlock',
        targetType: 'system',
        targetId: activeLedger.id,
        targetLabel: activeLedger.name,
        details: {
          previousLockThroughDate: previousLockThroughDate || '(unlocked)',
          lockThroughDate: lockThroughDate || '(unlocked)',
        },
      });
    }

    res.json(buildStatePayload(activeLedger.id, req.user));
  });

  app.get('/api/period/close-preview', requireAuth, requireAdmin, (req, res) => {
    const ledgerId = getLedgerId(req);
    const preview = ledger.previewYearEndClose(ledgerId, {
      periodEnd: req.query.periodEnd,
    });
    res.json(preview);
  });

  app.post('/api/period/close-year', requireAuth, requireAdmin, (req, res) => {
    const ledgerId = getLedgerId(req);
    const { closeRecord, closingEntry, activeLedger } = ledger.closeFiscalYear(
      ledgerId,
      req.body ?? {},
      req.user
    );

    audit.record({
      actor: req.user,
      action: 'period.year_end_close',
      targetType: 'system',
      targetId: activeLedger.id,
      targetLabel: activeLedger.name,
      details: {
        periodStart: closeRecord.periodStart,
        periodEnd: closeRecord.periodEnd,
        netIncomeCents: closeRecord.netIncomeCents,
        closingEntryId: closeRecord.closingEntryId,
      },
    });

    res.status(201).json({
      closeRecord,
      closingEntry,
      ...buildStatePayload(activeLedger.id, req.user),
    });
  });

  // Error handler for LedgerError, malformed JSON, and unexpected errors
  app.use((err, _req, res, _next) => {
    if (err instanceof LedgerError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    if (err?.type === 'entity.parse.failed') {
      res.status(400).json({ error: 'Invalid JSON request body.' });
      return;
    }
    console.error(err);
    res.status(500).json({ error: 'Internal server error.' });
  });

  return app;
}
