import { expect, test as base } from '@playwright/test';
import {
  getCurrentPrincipal,
  loginPrincipal,
  provisionEntryEnvironment,
} from './fixtures/entry-environment.js';

const test = base.extend({
  entryEnvironment: [async ({}, use, workerInfo) => {
    const baseURL = workerInfo.project.use.baseURL;
    const dataDir = process.env.ENTRY_E2E_DATA_DIR;
    const environment = await provisionEntryEnvironment({ baseURL, dataDir });
    await use(environment);
  }, { scope: 'worker' }],
});

test('provisions an isolated ERP and authenticates distinct Receivables principals', async ({ entryEnvironment }) => {
  const { system, principals } = entryEnvironment;
  expect(system.slug).toBe('playwright-acceptance-erp');

  const sessions = {};
  for (const key of ['preparer', 'approver', 'readOnly']) {
    const principal = principals[key];
    const session = await loginPrincipal(
      `http://127.0.0.1:${process.env.ENTRY_E2E_PORT || 4173}`,
      principal
    );
    sessions[key] = session;

    expect(session.user.username).toBe(principal.username);
    expect(session.user.activeDuty).toBe('operator');
    expect(session.system.slug).toBe(system.slug);

    const current = await getCurrentPrincipal(
      `http://127.0.0.1:${process.env.ENTRY_E2E_PORT || 4173}`,
      session.cookie
    );
    expect(current.payload).toMatchObject({
      authenticated: true,
      mode: 'system',
      system: { slug: system.slug },
      user: { id: principal.id, username: principal.username, activeDuty: 'operator' },
    });

    const adminOnly = await fetch(
      new URL('/api/v1/users', `http://127.0.0.1:${process.env.ENTRY_E2E_PORT || 4173}`),
      { headers: { Cookie: session.cookie } }
    );
    expect(adminOnly.status, `${key} must not access user administration`).toBe(403);
  }

  expect(new Set(Object.values(sessions).map((session) => session.user.id)).size).toBe(3);
  expect(sessions.preparer.user.id).not.toBe(sessions.approver.user.id);
});
