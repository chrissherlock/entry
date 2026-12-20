import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase, formatLocalTimestampWithOffset } from '../../../src/models/ledger/db.js';
import { createLedger, LedgerError, validateDate } from '../../../src/models/ledger/ledger.js';
import { createAuth } from '../../../src/models/auth/auth.js';
import { createAuditLog } from '../../../src/models/auth/audit.js';
import { formatDateInZone, localDateToUtcIso, utcIsoToLocalDateInput } from '../../../public/time.js';

test('dates are stored strictly in UTC and convert accurately per user timezone', (t) => {
  // Backend date normalization to UTC ISO-8601
  assert.equal(validateDate('2026-11-29'), '2026-11-29T00:00:00.000Z');
  assert.equal(validateDate('2026-11-29T00:00:00+11:00'), '2026-11-28T13:00:00.000Z');
  assert.throws(() => validateDate('not-a-date'), LedgerError);

  // Frontend local-zone <-> UTC round-trips
  const sydneyUtc = localDateToUtcIso('2026-11-29', 'Australia/Sydney');
  assert.equal(sydneyUtc, '2026-11-28T13:00:00.000Z');
  assert.equal(utcIsoToLocalDateInput(sydneyUtc, 'Australia/Sydney'), '2026-11-29');
  assert.equal(utcIsoToLocalDateInput(sydneyUtc, 'UTC'), '2026-11-28');

  const nyUtc = localDateToUtcIso('2026-11-29', 'America/New_York');
  assert.equal(nyUtc, '2026-11-29T05:00:00.000Z');
  assert.equal(utcIsoToLocalDateInput(nyUtc, 'America/New_York'), '2026-11-29');

  // User timezone validation & audit log recording in UTC
  const db = createDatabase(':memory:', { seedDefaultAdmin: true });
  t.after(() => db.close());
  const auth = createAuth(db);
  const audit = createAuditLog(db);

  const sydneyUser = auth.createUser({
    username: 'sydney_user',
    displayName: 'Sam',
    password: 'Ledger-Pass-91!',
    role: 'user',
    timezone: 'Australia/Sydney',
  });
  assert.equal(sydneyUser.timezone, 'Australia/Sydney');
  assert.match(sydneyUser.createdAt, /Z$/);

  assert.throws(
    () =>
      auth.createUser({
        username: 'bad_tz',
        password: 'Ledger-Pass-91!',
        timezone: 'Mars/Olympus_Mons',
      }),
    LedgerError
  );

  const { user: updated, changes } = auth.updateUserWithDiff(
    sydneyUser.id,
    { timezone: 'America/New_York', role: 'admin' },
    1
  );
  assert.equal(updated.timezone, 'America/New_York');
  assert.deepEqual(changes.timezone, { from: 'Australia/Sydney', to: 'America/New_York' });
  assert.deepEqual(changes.role, { from: 'bookkeeper', to: 'admin' });

  const entry = audit.record({
    actor: { id: 1, username: 'admin', timezone: 'Australia/Sydney' },
    action: 'user.update',
    targetType: 'user',
    targetId: updated.id,
    targetLabel: updated.username,
    details: changes,
  });
  assert.match(entry.createdAt, /Z$/);
  assert.match(entry.createdAtLocal, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+1[01]:00$/);
  assert.equal(entry.actorTimezone, 'Australia/Sydney');
  assert.match(entry.actorTzName, /^Australian Eastern (Daylight|Standard) Time$/);

  const listedAudit = audit.list({ targetType: 'user' });
  assert.equal(listedAudit.length, 1);
  assert.equal(listedAudit[0].actorTimezone, 'Australia/Sydney');
  assert.equal(listedAudit[0].createdAtLocal, entry.createdAtLocal);
  assert.equal(listedAudit[0].actorTzName, entry.actorTzName);
});

test('transactions record both UTC timestamp and immutable user local date/time with timezone and DST state', (t) => {
  // Verify DST vs Standard Time detection and half-hour offsets
  const sydneyDst = formatLocalTimestampWithOffset('2026-11-29T09:52:14.000Z', 'Australia/Sydney');
  assert.equal(sydneyDst.localIso, '2026-11-29T20:52:14+11:00');
  assert.equal(sydneyDst.utcOffset, '+11:00');
  assert.equal(sydneyDst.tzName, 'Australian Eastern Daylight Time');

  const sydneyStd = formatLocalTimestampWithOffset('2026-07-15T09:52:14.000Z', 'Australia/Sydney');
  assert.equal(sydneyStd.localIso, '2026-07-15T19:52:14+10:00');
  assert.equal(sydneyStd.utcOffset, '+10:00');
  assert.equal(sydneyStd.tzName, 'Australian Eastern Standard Time');

  const adelaideDst = formatLocalTimestampWithOffset('2026-11-29T09:52:14.000Z', 'Australia/Adelaide');
  assert.equal(adelaideDst.localIso, '2026-11-29T20:22:14+10:30');
  assert.equal(adelaideDst.utcOffset, '+10:30');

  const nyDst = formatLocalTimestampWithOffset('2026-07-15T12:00:00.000Z', 'America/New_York');
  assert.equal(nyDst.localIso, '2026-07-15T08:00:00-04:00');
  assert.equal(nyDst.tzName, 'Eastern Daylight Time');

  // Verify transaction persists both UTC and author's local timestamp/timezone even if user later moves timezones
  const db = createDatabase(':memory:', { seedDefaultAdmin: true });
  t.after(() => db.close());
  const auth = createAuth(db);
  const ledger = createLedger(db);

  const admin = auth.listUsers()[0];
  const sydneyUser = auth.createUser({
    username: 'sydney_acct',
    displayName: 'Sydney Bookkeeper',
    password: 'Ledger-Pass-91!',
    role: 'user',
    timezone: 'Australia/Sydney',
  });

  const checking = ledger.listAccounts().find((a) => a.code === '1100');
  const expense = ledger.listAccounts().find((a) => a.code === '5000');

  const tx = ledger.createJournalEntry(
    {
      entryDate: '2026-11-29T00:00:00+11:00',
      description: 'Sydney lunch',
      lines: [
        { accountId: expense.id, debitCents: 2500, creditCents: 0 },
        { accountId: checking.id, debitCents: 0, creditCents: 2500 },
      ],
    },
    undefined,
    sydneyUser
  );

  assert.match(tx.createdAt, /Z$/);
  assert.match(tx.createdAtLocal, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+1[01]:00$/);
  assert.equal(tx.createdByTimezone, 'Australia/Sydney');
  assert.match(tx.createdByTzName, /^Australian Eastern (Daylight|Standard) Time$/);

  // User later relocates to Europe/London; historical transaction keeps Australia/Sydney snapshot!
  auth.updateUser(sydneyUser.id, { timezone: 'Europe/London' }, admin.id);
  const reloaded = ledger.listJournalEntries()[0];
  assert.equal(reloaded.createdByTimezone, 'Australia/Sydney');
  assert.equal(reloaded.createdAtLocal, tx.createdAtLocal);
  assert.equal(reloaded.createdByTzName, tx.createdByTzName);
});

test('end users can update regional settings by country with sane defaults and individual overrides', (t) => {
  const db = createDatabase(':memory:', { seedDefaultAdmin: true });
  t.after(() => db.close());
  const auth = createAuth(db);
  const regularUser = auth.createUser({
    username: 'jane',
    displayName: 'Jane',
    password: 'Ledger-Pass-91!',
    role: 'user',
  });

  // Switching country to AU applies Australia defaults automatically
  const au = auth.updateUserRegionalSettings(regularUser.id, { country: 'AU' });
  assert.equal(au.country, 'AU');
  assert.equal(au.timezone, 'Australia/Sydney');
  assert.equal(au.locale, 'en-AU');
  assert.equal(au.dateFormat, 'DMY_TEXT');
  assert.equal(au.timeFormat, '12h');
  assert.equal(au.defaultCurrency, 'AUD');

  // Switching to GB while overriding timezone and dateFormat keeps the overrides
  const gbCustom = auth.updateUserRegionalSettings(regularUser.id, {
    country: 'GB',
    timezone: 'Australia/Perth',
    dateFormat: 'YMD',
  });
  assert.equal(gbCustom.country, 'GB');
  assert.equal(gbCustom.timezone, 'Australia/Perth');
  assert.equal(gbCustom.dateFormat, 'YMD');
  assert.equal(gbCustom.locale, 'en-GB');
  assert.equal(gbCustom.timeFormat, '24h');
  assert.equal(gbCustom.defaultCurrency, 'GBP');

  // Verify date formatting honors each dateFormat preference
  const sampleUtc = '2026-11-29T09:00:00.000Z';
  assert.equal(formatDateInZone(sampleUtc, { timezone: 'UTC', dateFormat: 'YMD' }), '2026-11-29');
  assert.equal(formatDateInZone(sampleUtc, { timezone: 'UTC', dateFormat: 'DMY' }), '29/11/2026');
  assert.equal(formatDateInZone(sampleUtc, { timezone: 'UTC', dateFormat: 'MDY' }), '11/29/2026');
  assert.equal(
    formatDateInZone(sampleUtc, { timezone: 'UTC', locale: 'en-US', dateFormat: 'MDY_TEXT' }),
    'Nov 29, 2026'
  );
  assert.equal(
    formatDateInZone(sampleUtc, { timezone: 'UTC', locale: 'en-AU', dateFormat: 'DMY_TEXT' }),
    '29 Nov 2026'
  );

  // Invalid values rejected
  assert.throws(
    () => auth.updateUserRegionalSettings(regularUser.id, { country: 'ZZ' }),
    LedgerError
  );
  assert.throws(
    () => auth.updateUserRegionalSettings(regularUser.id, { dateFormat: 'INVALID' }),
    LedgerError
  );
  assert.throws(
    () => auth.updateUserRegionalSettings(regularUser.id, { timeFormat: '99h' }),
    LedgerError
  );
});

test('system settings propagate to inheriting users while personal overrides stay independent', (t) => {
  const db = createDatabase(':memory:', { seedDefaultAdmin: true });
  t.after(() => db.close());
  const auth = createAuth(db);
  const ledger = createLedger(db);

  const inheritingUser = auth.createUser({
    username: 'alex',
    displayName: 'Alex',
    password: 'Ledger-Pass-91!',
    role: 'user',
  });
  const customUser = auth.createUser({
    username: 'maya',
    displayName: 'Maya',
    password: 'Ledger-Pass-91!',
    role: 'user',
  });

  // Maya sets her own personal regional settings (UK)
  auth.updateUserRegionalSettings(customUser.id, { country: 'GB' });

  // Admin updates System Settings to Australia (Sydney)
  const { systemSettings, changes } = auth.updateSystemSettingsWithDiff({ country: 'AU' });
  assert.equal(systemSettings.country, 'AU');
  assert.equal(systemSettings.timezone, 'Australia/Sydney');
  assert.deepEqual(changes.country, { from: 'INTL', to: 'AU' });

  // Alex inherits System Settings automatically; Maya keeps GB
  const allUsers = auth.listUsers();
  const alexAfter = allUsers.find((u) => u.id === inheritingUser.id);
  const mayaAfter = allUsers.find((u) => u.id === customUser.id);
  assert.equal(alexAfter.useSystemRegional, true);
  assert.equal(alexAfter.country, 'AU');
  assert.equal(alexAfter.timezone, 'Australia/Sydney');
  assert.equal(mayaAfter.useSystemRegional, false);
  assert.equal(mayaAfter.country, 'GB');
  assert.equal(mayaAfter.timezone, 'Europe/London');

  // Transaction posted by Alex records the inherited Australia/Sydney timezone!
  const checking = ledger.listAccounts().find((a) => a.code === '1100');
  const expense = ledger.listAccounts().find((a) => a.code === '5000');
  const tx = ledger.createJournalEntry(
    {
      entryDate: '2026-11-29',
      description: 'Coffee',
      lines: [
        { accountId: expense.id, debitCents: 500, creditCents: 0 },
        { accountId: checking.id, debitCents: 0, creditCents: 500 },
      ],
    },
    undefined,
    alexAfter
  );
  assert.equal(tx.createdByTimezone, 'Australia/Sydney');

  // Maya switches back to inheriting System Settings -> now gets AU / Australia/Sydney
  const mayaReset = auth.updateUserRegionalSettings(customUser.id, { useSystemRegional: true });
  assert.equal(mayaReset.useSystemRegional, true);
  assert.equal(mayaReset.country, 'AU');
  assert.equal(mayaReset.timezone, 'Australia/Sydney');
});

test('users can update their own display name and password without modifying username or role', (t) => {
  const db = createDatabase(':memory:', { seedDefaultAdmin: true });
  t.after(() => db.close());
  const auth = createAuth(db);

  const user = auth.createUser({
    username: 'alex',
    displayName: 'Alex',
    password: 'initialpassword',
    role: 'user',
  });

  // Structured name with title, first, middle(s), surname, suffix (while ignoring username/role/isDisabled)
  const updated = auth.updateMyProfile(user.id, {
    title: 'Dr',
    givenName: 'Christopher',
    middleNames: 'James Arthur',
    familyName: 'Sherlock',
    suffix: 'PhD',
    isMononym: false,
    nameOrder: 'given_first',
    username: 'hacked',
    role: 'admin',
    isDisabled: true,
  });
  assert.equal(updated.title, 'Dr');
  assert.equal(updated.givenName, 'Christopher');
  assert.equal(updated.middleNames, 'James Arthur');
  assert.equal(updated.familyName, 'Sherlock');
  assert.equal(updated.suffix, 'PhD');
  assert.equal(updated.formattedName, 'Dr Christopher James Arthur Sherlock PhD');
  assert.equal(updated.username, 'alex');
  assert.equal(updated.role, 'bookkeeper');
  assert.equal(updated.isDisabled, false);

  // Religious title + mononym + post-nominal (e.g. Br. Francis OFS)
  const brother = auth.updateMyProfile(user.id, {
    title: 'Br.',
    givenName: 'Francis',
    suffix: 'OFS',
    isMononym: true,
  });
  assert.equal(brother.isMononym, true);
  assert.equal(brother.middleNames, '');
  assert.equal(brother.familyName, '');
  assert.equal(brother.formattedName, 'Br. Francis OFS');

  // Pure mononym without title/suffix (e.g. Sukarno)
  const mononym = auth.updateMyProfile(user.id, {
    title: '',
    givenName: 'Sukarno',
    suffix: '',
    isMononym: true,
  });
  assert.equal(mononym.formattedName, 'Sukarno');

  // Eastern family-name-first order (e.g. Tanaka Tarō)
  const eastern = auth.updateMyProfile(user.id, {
    title: '',
    givenName: 'Tarō',
    middleNames: '',
    familyName: 'Tanaka',
    suffix: '',
    isMononym: false,
    nameOrder: 'family_first',
  });
  assert.equal(eastern.formattedName, 'Tanaka Tarō');

  // Two active sessions for Alex
  const sess1 = auth.login({ username: 'alex', password: 'initialpassword' });
  const sess2 = auth.login({ username: 'alex', password: 'initialpassword' });

  // Wrong current password rejected
  assert.throws(
    () =>
      auth.changeMyPassword(
        user.id,
        { currentPassword: 'wrongpassword', newPassword: 'newpassword123' },
        sess1.token
      ),
    (err) => err instanceof LedgerError && err.status === 401
  );

  // Valid password change keeps current session alive and revokes other sessions
  auth.changeMyPassword(
    user.id,
    { currentPassword: 'initialpassword', newPassword: 'newpassword123' },
    sess1.token
  );
  assert.ok(auth.getSessionUser(sess1.token));
  assert.equal(auth.getSessionUser(sess2.token), null);

  // Old password rejected, new password works
  assert.throws(
    () => auth.login({ username: 'alex', password: 'initialpassword' }),
    (err) => err instanceof LedgerError && err.status === 401
  );
  assert.equal(auth.login({ username: 'alex', password: 'newpassword123' }).user.username, 'alex');

  // Default admin starts with hasDefaultPassword = true and clears it once changed
  const adminLogin = auth.login({ username: 'admin', password: 'admin' });
  assert.equal(adminLogin.user.hasDefaultPassword, true);
  const changed = auth.changeMyPassword(
    adminLogin.user.id,
    { currentPassword: 'admin', newPassword: 'strong-new-admin-pass' },
    adminLogin.token
  );
  assert.equal(changed.user.hasDefaultPassword, false);
  assert.equal(changed.clearedDefaultPassword, true);
  assert.equal(auth.getSessionUser(adminLogin.token).hasDefaultPassword, false);
});

test('self-service My Settings changes (profile, regional, password) produce auditable diffs without leaking passwords', (t) => {
  const db = createDatabase(':memory:', { seedDefaultAdmin: true });
  t.after(() => db.close());
  const auth = createAuth(db);
  const audit = createAuditLog(db);

  const user = auth.createUser({
    username: 'claire',
    givenName: 'Claire',
    familyName: 'Ng',
    password: 'initialpassword',
    role: 'user',
    timezone: 'Australia/Sydney',
  });

  // 1. Profile change with diff + no-op produces empty diff
  const profRes = auth.updateMyProfileWithDiff(user.id, {
    title: 'Dr',
    givenName: 'Claire',
    middleNames: 'May',
    familyName: 'Ng',
    suffix: 'CPA',
    isMononym: false,
    nameOrder: 'given_first',
  });
  assert.deepEqual(profRes.changes.title, { from: '(none)', to: 'Dr' });
  assert.deepEqual(profRes.changes.middleNames, { from: '(none)', to: 'May' });
  assert.deepEqual(profRes.changes.suffix, { from: '(none)', to: 'CPA' });
  assert.deepEqual(profRes.changes.fullName, { from: 'Claire Ng', to: 'Dr Claire May Ng CPA' });

  const profNoop = auth.updateMyProfileWithDiff(user.id, {
    title: 'Dr',
    givenName: 'Claire',
    middleNames: 'May',
    familyName: 'Ng',
    suffix: 'CPA',
    isMononym: false,
    nameOrder: 'given_first',
  });
  assert.deepEqual(profNoop.changes, {});

  audit.record({
    actor: user,
    action: 'user.profile_update',
    targetType: 'user',
    targetId: profRes.user.id,
    targetLabel: `${profRes.user.formattedName} (${profRes.user.username})`,
    details: profRes.changes,
  });

  // 2. Regional settings change (personal override -> back to system defaults -> no-op)
  const regRes = auth.updateUserRegionalSettingsWithDiff(user.id, {
    useSystemRegional: false,
    country: 'JP',
    timezone: 'Asia/Tokyo',
  });
  assert.deepEqual(regRes.changes.country, { from: 'INTL', to: 'JP' });
  assert.deepEqual(regRes.changes.timezone, { from: 'Australia/Sydney', to: 'Asia/Tokyo' });
  assert.deepEqual(regRes.changes.defaultCurrency, { from: 'AUD', to: 'JPY' });

  const regNoop = auth.updateUserRegionalSettingsWithDiff(user.id, {
    useSystemRegional: false,
    country: 'JP',
    timezone: 'Asia/Tokyo',
  });
  assert.deepEqual(regNoop.changes, {});

  audit.record({
    actor: profRes.user,
    action: 'user.regional_update',
    targetType: 'user',
    targetId: regRes.user.id,
    targetLabel: `${regRes.user.formattedName} (${regRes.user.username})`,
    details: regRes.changes,
  });

  const regBack = auth.updateUserRegionalSettingsWithDiff(user.id, { useSystemRegional: true });
  assert.deepEqual(regBack.changes.useSystemRegional, { from: false, to: true });
  assert.deepEqual(regBack.changes.country, { from: 'JP', to: 'INTL' });

  // 3. Password change records metadata without leaking passwords
  const s1 = auth.login({ username: 'claire', password: 'initialpassword' });
  auth.login({ username: 'claire', password: 'initialpassword' });
  const pwRes = auth.changeMyPassword(
    user.id,
    { currentPassword: 'initialpassword', newPassword: 'supersecretpassword99' },
    s1.token
  );
  assert.equal(pwRes.clearedDefaultPassword, false);
  assert.equal(pwRes.otherSessionsRevoked, 1);

  audit.record({
    actor: regBack.user,
    action: 'user.password_change',
    targetType: 'user',
    targetId: pwRes.user.id,
    targetLabel: `${pwRes.user.formattedName} (${pwRes.user.username})`,
    details: {
      passwordChanged: true,
      selfService: true,
      clearedDefaultPassword: pwRes.clearedDefaultPassword,
      otherSessionsRevoked: pwRes.otherSessionsRevoked,
    },
  });

  const logs = audit.list({ targetType: 'user' });
  assert.equal(logs.length, 3);
  assert.deepEqual(
    logs.map((l) => l.action),
    ['user.password_change', 'user.regional_update', 'user.profile_update']
  );
  assert.equal(logs[0].details.passwordChanged, true);
  assert.equal(logs[0].details.selfService, true);
  assert.equal(logs[0].details.otherSessionsRevoked, 1);
  assert.ok(!JSON.stringify(logs).includes('supersecretpassword99'));
  assert.ok(!JSON.stringify(logs).includes('initialpassword'));
  assert.match(logs[2].createdAt, /Z$/);
  assert.equal(logs[2].actorTimezone, 'Australia/Sydney');
});
