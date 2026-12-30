/**
 * Express router for core general ledger operations, covering ledgers, chart of
 * accounts, departments, opening balances, immutable journal entries, attachments,
 * and receipt OCR endpoints.
 */

import { buildSafeContentDisposition } from '../security/file-hardening.js';

export function createLedgerRouter(deps) {
  const {
    express,
    ledger,
    auth,
    audit,
    requireAuth,
    requirePermission,
    requireSubrole,
    getSessionToken,
    auditListIfAllowed,
    getAccessibleLedgers,
    getLedgerId,
    buildStatePayload,
    rawAttachmentParser,
    jsonAttachmentParser,
    runReceiptOcrForLedger,
    LedgerError,
    DEFAULT_ACCOUNTS,
    actorHasPermission,
    shouldIncludeState,
  } = deps;
  const router = express.Router();

  function rejectLedgerCurrencyMutation(req, res, next) {
    const body = req.body ?? {};
    if (['currency', 'baseCurrency', 'base_currency'].some((key) => Object.hasOwn(body, key))) {
      throw new LedgerError(
        'A persisted ledger functional currency cannot be changed through an ordinary update.',
        409,
        'LEDGER_CURRENCY_IMMUTABLE'
      );
    }
    next();
  }

  router.get('/ledgers', requireAuth, requirePermission('ledger.view'), (req, res) => {
    const includeAll =
      req.query.all === '1' &&
      (actorHasPermission(req.user, 'users.manage') ||
        actorHasPermission(req.user, 'settings.system'));
    res.json({
      ledgers: includeAll
        ? ledger.listLedgers({ includeArchived: true })
        : getAccessibleLedgers(req.user),
    });
  });

  router.get('/ledgers/defaults', requireAuth, requirePermission('ledger.view'), (_req, res) => {
    res.json({
      defaultAccounts: DEFAULT_ACCOUNTS.map((a) => ({
        code: a.code,
        name: a.name,
        type: a.type,
        isSystem: Boolean(a.isSystem),
      })),
    });
  });

  router.post('/ledgers', requireAuth, requirePermission('systems.create'), (req, res) => {
    const body = req.body ?? {};
    const hasOpeningBalances =
      Array.isArray(body.openingBalances) && body.openingBalances.length > 0;
    if (hasOpeningBalances && !actorHasPermission(req.user, 'opening_balances.manage')) {
      res.status(403).json({
        error: 'Permission "opening_balances.manage" is required to set opening balances.',
      });
      return;
    }

    const created = ledger.createLedgerSystem(body, req.user);
    let effectiveUser = req.user;
    if (req.user && req.user.role !== 'admin' && !req.user.allSystemsAccess) {
      auth.grantUserLedgerAccess(req.user.id, created.id);
      effectiveUser = auth.getSessionUser(getSessionToken(req)) || {
        ...req.user,
        allowedLedgerIds: [...(req.user.allowedLedgerIds || []), created.id],
      };
    }
    audit.record({
      actor: effectiveUser,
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
      ...(shouldIncludeState(req) ? { state: buildStatePayload(created.id, effectiveUser) } : {}),
    });
  });

  router.patch(
    '/ledgers/:id/archive',
    requireAuth,
    requirePermission('systems.delete'),
    rejectLedgerCurrencyMutation,
    (req, res) => {
      if (!auth.userCanAccessLedger(req.user, req.params.id)) {
        throw new LedgerError('You do not have access to this bookkeeping system.', 403);
      }
      const nextArchived = Boolean(req.body?.isArchived);
      const updated = ledger.setLedgerArchived(req.params.id, nextArchived);
      audit.record({
        actor: req.user,
        action: nextArchived ? 'system.archive' : 'system.restore',
        targetType: 'system',
        targetId: updated.id,
        targetLabel: updated.name,
        details: { name: updated.name, isArchived: nextArchived },
      });
      res.json({
        ledger: updated,
        ledgers: ledger.listLedgers({ includeArchived: true }),
        ...auditListIfAllowed(req.user),
      });
    }
  );

  router.delete('/ledgers/:id', requireAuth, requirePermission('systems.delete'), (req, res) => {
    if (!auth.userCanAccessLedger(req.user, req.params.id)) {
      throw new LedgerError('You do not have access to this bookkeeping system.', 403);
    }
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
      ...(shouldIncludeState(req) ? { state: buildStatePayload(undefined, req.user) } : {}),
      allLedgers: ledger.listLedgers({ includeArchived: true }),
      ...auditListIfAllowed(req.user),
    });
  });

  router.get('/state', requireAuth, requirePermission('ledger.view'), (req, res) => {
    res.json(buildStatePayload(getLedgerId(req), req.user));
  });

  router.get('/accounts', requireAuth, requirePermission('ledger.view'), (req, res) => {
    res.json({ accounts: ledger.listAccounts(getLedgerId(req)) });
  });

  router.get('/accounts/:id/ledger', requireAuth, requirePermission('ledger.view'), (req, res) => {
    const ledgerId = getLedgerId(req);
    const register = ledger.getAccountLedger(
      req.params.id,
      {
        startDate: req.query.startDate,
        endDate: req.query.endDate,
        includeSubaccounts: req.query.includeSubaccounts !== 'false',
      },
      ledgerId
    );
    res.json(register);
  });

  const requireAccountsManageOrAdminDuty = (req, res, next) => {
    if (String(req.user?.activeDuty || '').toLowerCase() === 'admin' || req.user?.isCatalogAdmin === true) {
      next();
      return;
    }
    return requirePermission('accounts.manage')(req, res, next);
  };

  router.post('/accounts', requireAuth, requireAccountsManageOrAdminDuty, (req, res) => {
    const ledgerId = getLedgerId(req);
    const account = ledger.createAccount(req.body ?? {}, ledgerId, {
      actor: req.user,
      erpStore: req.ctx?.erpStore || null,
      requestId: req.requestId || '',
    });
    res.status(201).json({
      account,
      ...(shouldIncludeState(req) ? { state: buildStatePayload(account.ledgerId, req.user) } : {}),
    });
  });

  router.patch('/accounts/:id', requireAuth, requireAccountsManageOrAdminDuty, async (req, res) => {
    const ledgerId = getLedgerId(req);
    const account = ledger.updateAccount(req.params.id, req.body ?? {}, ledgerId, {
      actor: req.user,
      erpStore: req.ctx?.erpStore || null,
      requestId: req.requestId || '',
      reason: typeof req.body?.reason === 'string' ? req.body.reason : undefined,
    });
    let governanceAuditDelivery = null;
    if (req.ctx?.erpStore?.receiveBooksGovernanceAuditIntent) {
      try {
        governanceAuditDelivery = await ledger.dispatchGovernanceAuditOutbox({
          erpStore: req.ctx.erpStore,
          ledgerId,
          limit: 10,
        });
      } catch (err) {
        governanceAuditDelivery = {
          processed: 0,
          posted: 0,
          failed: 1,
          error: String(err?.message || err),
        };
      }
    }
    res.json({
      account,
      ...(governanceAuditDelivery ? { governanceAuditDelivery } : {}),
      ...(shouldIncludeState(req) ? { state: buildStatePayload(account.ledgerId, req.user) } : {}),
    });
  });

  const requireAccountAccessTierGuard = typeof requireSubrole === 'function'
    ? requireSubrole('books:account:administrator', { allowAdminDuty: true })
    : requireAccountsManageOrAdminDuty;

  router.patch('/accounts/:id/access-tier', requireAuth, requireAccountAccessTierGuard, (req, res) => {
    const rawTier = req.body?.accessTier ?? req.body?.access_tier;
    const account = ledger.setAccountAccessTier(req.params.id, rawTier);
    if (req.ctx?.erpStore?.recordErpAudit) {
      req.ctx.erpStore.recordErpAudit(req.user, 'books.account.access_tier.update', 'account', String(account.id), {
        code: account.code,
        name: account.name,
        accessTier: account.accessTier,
      });
    }
    res.json({ account });
  });

  router.delete('/accounts/:id', requireAuth, requirePermission('accounts.manage'), (req, res) => {
    const ledgerId = getLedgerId(req);
    const result = ledger.deleteAccount(req.params.id, ledgerId);
    res.json({
      ...result,
      ...(shouldIncludeState(req) ? { state: buildStatePayload(ledgerId, req.user) } : {}),
    });
  });

  router.get('/departments', requireAuth, requirePermission('ledger.view'), (req, res) => {
    res.json({ departments: ledger.listDepartments(getLedgerId(req)) });
  });

  router.post('/departments', requireAuth, requirePermission('accounts.manage'), (req, res) => {
    const ledgerId = getLedgerId(req);
    const department = ledger.createDepartment(req.body ?? {}, ledgerId);
    res.status(201).json({
      department,
      ...(shouldIncludeState(req) ? { state: buildStatePayload(department.ledgerId, req.user) } : {}),
    });
  });

  router.patch('/departments/:id', requireAuth, requirePermission('accounts.manage'), (req, res) => {
    const ledgerId = getLedgerId(req);
    const department = ledger.updateDepartment(req.params.id, req.body ?? {}, ledgerId);
    res.json({
      department,
      ...(shouldIncludeState(req) ? { state: buildStatePayload(department.ledgerId, req.user) } : {}),
    });
  });

  router.delete('/departments/:id', requireAuth, requirePermission('accounts.manage'), (req, res) => {
    const ledgerId = getLedgerId(req);
    const result = ledger.deleteDepartment(req.params.id, ledgerId);
    res.json({
      ...result,
      ...(shouldIncludeState(req) ? { state: buildStatePayload(ledgerId, req.user) } : {}),
    });
  });

  router.get('/opening-balances', requireAuth, requirePermission('ledger.view'), (req, res) => {
    res.json(ledger.getOpeningBalances(getLedgerId(req)));
  });

  router.put(
    '/opening-balances',
    requireAuth,
    requirePermission('opening_balances.manage'),
    (req, res) => {
      const ledgerId = getLedgerId(req);
      const saved = ledger.saveOpeningBalances(req.body ?? {}, ledgerId, req.user);
      const activeLedger = ledger.resolveLedger(ledgerId);

      audit.record({
        actor: req.user,
        action: 'opening_balances.update',
        targetType: 'system',
        targetId: activeLedger.id,
        targetLabel: activeLedger.name,
        details: {
          lineCount: saved.entry?.lines?.length ?? 0,
          cleared: !saved.entry,
        },
      });

      res.json({
        openingBalances: saved,
        ...(shouldIncludeState(req) ? { state: buildStatePayload(activeLedger.id, req.user) } : {}),
      });
    }
  );

  router.get('/journal-entries', requireAuth, requirePermission('ledger.view'), (req, res) => {
    res.json({ journalEntries: ledger.listJournalEntries(getLedgerId(req)) });
  });

  router.post('/journal-entries', requireAuth, requirePermission('journal.create'), (req, res) => {
    const ledgerId = getLedgerId(req);
    const entry = ledger.createJournalEntry(req.body ?? {}, ledgerId, req.user, {
      channel: 'MANUAL_UI',
      erpStore: req.ctx?.erpStore || null,
      requestId: req.requestId || '',
    });
    res.status(201).json({
      entry,
      ...(shouldIncludeState(req) ? { state: buildStatePayload(ledgerId, req.user) } : {}),
    });
  });

  router.post(
    '/expenses/itemized',
    requireAuth,
    requirePermission('journal.create'),
    (req, res) => {
      const ledgerId = getLedgerId(req);
      const entry = ledger.createItemizedExpense(req.body ?? {}, ledgerId, req.user);
      res.status(201).json({
        entry,
        ...(shouldIncludeState(req) ? { state: buildStatePayload(ledgerId, req.user) } : {}),
      });
    }
  );

  router.post(
    '/journal-entries/:id/void',
    requireAuth,
    requirePermission('journal.void'),
    (req, res) => {
      const ledgerId = getLedgerId(req);
      const { originalEntry, reversalEntry } = ledger.voidJournalEntry(
        req.params.id,
        req.body ?? {},
        ledgerId,
        req.user,
        {
          channel: 'MANUAL_UI',
          erpStore: req.ctx?.erpStore || null,
          requestId: req.requestId || '',
        }
      );
      const activeLedger = ledger.resolveLedger(ledgerId);

      audit.record({
        actor: req.user,
        action: 'journal.void',
        targetType: 'journal',
        targetId: originalEntry.id,
        targetLabel: `#${originalEntry.id} ${originalEntry.description}`,
        details: {
          ledgerId: activeLedger.id,
          ledgerName: activeLedger.name,
          originalEntryId: originalEntry.id,
          reversalEntryId: reversalEntry.id,
          amountCents: originalEntry.totalDebitCents,
          reason: reversalEntry.voidReason || '',
        },
      });

      res.status(201).json({
        originalEntry,
        reversalEntry,
        ...(shouldIncludeState(req) ? { state: buildStatePayload(activeLedger.id, req.user) } : {}),
      });
    }
  );

  router.delete('/journal-entries/:id', requireAuth, (_req, res) => {
    res.status(405).json({
      error:
        'Posted journal entries are immutable and cannot be deleted. Void the entry to post a reversing entry instead.',
    });
  });

  router.post(
    '/journal-entries/:id/attachments',
    requireAuth,
    requirePermission('journal.create'),
    (req, res, next) => {
      const contentType = String(req.headers['content-type'] || '').toLowerCase();
      if (contentType.includes('application/json')) {
        jsonAttachmentParser(req, res, next);
      } else {
        rawAttachmentParser(req, res, next);
      }
    },
    (req, res) => {
      const ledgerId = getLedgerId(req);
      let filename = '';
      let buffer = null;

      if (Buffer.isBuffer(req.body)) {
        const rawHeader = req.headers['x-filename'] || '';
        try {
          filename = decodeURIComponent(String(rawHeader));
        } catch {
          filename = String(rawHeader);
        }
        buffer = req.body;
      } else if (req.body && typeof req.body === 'object' && typeof req.body.base64 === 'string') {
        filename = String(req.body.filename || '');
        const cleanBase64 = req.body.base64.replace(/^data:[^;]+;base64,/i, '');
        buffer = Buffer.from(cleanBase64, 'base64');
      }

      const attachment = ledger.addEntryAttachment(
        req.params.id,
        { filename, buffer },
        ledgerId,
        req.user
      );

      audit.record({
        actor: req.user,
        action: 'attachment.upload',
        targetType: 'journal',
        targetId: attachment.entryId,
        targetLabel: `Entry #${attachment.entryId} · ${attachment.filename}`,
        details: {
          attachmentId: attachment.id,
          entryId: attachment.entryId,
          filename: attachment.filename,
          mimeType: attachment.mimeType,
          sizeBytes: attachment.sizeBytes,
          sha256: attachment.sha256.slice(0, 16),
        },
      });

      res.status(201).json({
        attachment,
        ...(shouldIncludeState(req) ? { state: buildStatePayload(attachment.ledgerId, req.user) } : {}),
      });
    }
  );

  router.get('/attachments/:id', requireAuth, requirePermission('ledger.view'), (req, res) => {
    const att = ledger.getEntryAttachment(req.params.id);
    if (!auth.userCanAccessLedger(req.user, att.ledgerId)) {
      throw new LedgerError('You do not have access to this bookkeeping system.', 403);
    }
    const disposition = req.query.download === '1' ? 'attachment' : 'inline';

    res.setHeader('Content-Type', att.mimeType);
    res.setHeader('Content-Length', String(att.data.length));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.setHeader(
      'Content-Disposition',
      buildSafeContentDisposition(att.filename, disposition)
    );
    res.send(att.data);
  });

  router.delete('/attachments/:id', requireAuth, requirePermission('journal.void'), (req, res) => {
    const att = ledger.getEntryAttachment(req.params.id);
    if (!auth.userCanAccessLedger(req.user, att.ledgerId)) {
      throw new LedgerError('You do not have access to this bookkeeping system.', 403);
    }
    const deleted = ledger.deleteEntryAttachment(req.params.id, req.user);
    audit.record({
      actor: req.user,
      action: 'attachment.delete',
      targetType: 'journal',
      targetId: deleted.entryId,
      targetLabel: `Entry #${deleted.entryId} · ${deleted.filename}`,
      details: {
        attachmentId: deleted.deletedId,
        entryId: deleted.entryId,
        filename: deleted.filename,
      },
    });
    res.json({
      ...deleted,
      ...(shouldIncludeState(req) ? { state: buildStatePayload(deleted.ledgerId, req.user) } : {}),
    });
  });

  router.post(
    '/ocr/receipt',
    requireAuth,
    requirePermission('journal.create'),
    (req, res, next) => {
      const contentType = String(req.headers['content-type'] || '').toLowerCase();
      if (contentType.includes('application/json')) {
        jsonAttachmentParser(req, res, next);
      } else {
        rawAttachmentParser(req, res, next);
      }
    },
    async (req, res) => {
      const ledgerId = getLedgerId(req);
      let buffer = null;

      if (Buffer.isBuffer(req.body)) {
        buffer = req.body;
      } else if (req.body && typeof req.body === 'object' && typeof req.body.base64 === 'string') {
        const cleanBase64 = req.body.base64.replace(/^data:[^;]+;base64,/i, '');
        buffer = Buffer.from(cleanBase64, 'base64');
      }

      const result = await runReceiptOcrForLedger({
        buffer,
        ledgerId,
        user: req.user,
      });
      res.json(result);
    }
  );

  router.post(
    '/attachments/:id/ocr',
    requireAuth,
    requirePermission('ledger.view'),
    async (req, res) => {
      const att = ledger.getEntryAttachment(req.params.id);
      if (!auth.userCanAccessLedger(req.user, att.ledgerId)) {
        throw new LedgerError('You do not have access to this bookkeeping system.', 403);
      }
      const result = await runReceiptOcrForLedger({
        buffer: att.data,
        ledgerId: att.ledgerId,
        user: req.user,
      });
      res.json({
        attachmentId: att.id,
        filename: att.filename,
        ...result,
      });
    }
  );

  return router;
}
