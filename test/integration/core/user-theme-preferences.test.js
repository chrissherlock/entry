import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createAuth } from '../../../src/models/auth/auth.js';

test('User theme preference defaults to light, supports dark & auto (day/night), profile switch, and admin update', async (t) => {
  const db = createDatabase(':memory:', { seedDefaultAdmin: true });
  t.after(() => db.close());
  const auth = createAuth(db);

  const admin = auth.listUsers()[0];
  assert.equal(admin.theme, 'light');

  // Admin creates a user with explicit dark theme in user setup
  const darkUser = auth.createUser({
    username: 'nightowl',
    givenName: 'Night',
    familyName: 'Owl',
    password: 'Password123!',
    role: 'user',
    theme: 'dark',
  });
  assert.equal(darkUser.theme, 'dark');

  // Admin creates a user with auto (day/night) theme
  const autoUser = auth.createUser({
    username: 'sundial',
    givenName: 'Sun',
    familyName: 'Dial',
    password: 'Password123!',
    role: 'user',
    theme: 'auto',
  });
  assert.equal(autoUser.theme, 'auto');

  // Admin creates a user without specifying theme -> defaults to light
  const defaultUser = auth.createUser({
    username: 'daybird',
    givenName: 'Day',
    familyName: 'Bird',
    password: 'Password123!',
    role: 'user',
  });
  assert.equal(defaultUser.theme, 'light');

  // User switches their own theme via profile update (without wiping name fields)
  const profUpdate = auth.updateMyProfileWithDiff(defaultUser.id, { theme: 'auto' });
  assert.equal(profUpdate.user.theme, 'auto');
  assert.equal(profUpdate.user.givenName, 'Day');
  assert.equal(profUpdate.user.familyName, 'Bird');
  assert.deepEqual(profUpdate.changes.theme, { from: 'light', to: 'auto' });

  // Admin updates user theme back to light
  const adminUpdate = auth.updateUserWithDiff(darkUser.id, { theme: 'light' }, admin.id);
  assert.equal(adminUpdate.user.theme, 'light');
  assert.deepEqual(adminUpdate.changes.theme, { from: 'dark', to: 'light' });

  // Day/Night resolution helper in public/theme.js
  const { resolveTheme } = await import('../../../public/theme.js');
  assert.equal(resolveTheme('light', { now: new Date('2026-06-15T23:00:00Z'), timezone: 'UTC' }), 'light');
  assert.equal(resolveTheme('dark', { now: new Date('2026-06-15T12:00:00Z'), timezone: 'UTC' }), 'dark');
  assert.equal(resolveTheme('auto', { now: new Date('2026-06-15T10:00:00Z'), timezone: 'UTC' }), 'light');
  assert.equal(resolveTheme('auto', { now: new Date('2026-06-15T19:00:00Z'), timezone: 'UTC' }), 'dark');
  assert.equal(resolveTheme('auto', { now: new Date('2026-06-15T03:00:00Z'), timezone: 'UTC' }), 'dark');
  assert.equal(resolveTheme('auto', { now: new Date('2026-06-15T06:00:00Z'), timezone: 'UTC' }), 'light');
});
