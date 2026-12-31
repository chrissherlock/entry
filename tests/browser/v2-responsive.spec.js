import { expect, test } from './fixtures/test.js';
import { loginPrincipal } from './fixtures/entry-environment.js';

// Avoid persisting traces/screenshots with ephemeral session cookies
test.use({ trace: 'off', screenshot: 'off', video: 'off' });

const DEVICE_VIEWPORT_MATRIX = [
  // Android phones (portrait & landscape)
  { label: 'Compact Android (portrait)', width: 360, height: 800, compact: true },
  { label: 'Compact Android (landscape)', width: 800, height: 360, compact: true },
  { label: 'Pixel 7 (portrait)', width: 412, height: 915, compact: true },
  { label: 'Pixel 7 (landscape)', width: 915, height: 412, compact: true },
  // iPhones (portrait & landscape)
  { label: 'iPhone SE (portrait)', width: 375, height: 667, compact: true },
  { label: 'iPhone SE (landscape)', width: 667, height: 375, compact: true },
  { label: 'iPhone 14/15 (portrait)', width: 390, height: 844, compact: true },
  { label: 'iPhone 14/15 (landscape)', width: 844, height: 390, compact: true },
  // iPads / tablets (portrait & landscape)
  { label: 'iPad Mini (portrait)', width: 768, height: 1024, compact: true },
  { label: 'iPad Mini (landscape)', width: 1024, height: 768, compact: false },
  { label: 'iPad Pro 11" (portrait)', width: 834, height: 1194, compact: true },
  { label: 'iPad Pro 11" (landscape)', width: 1194, height: 834, compact: false },
  // Common desktop & compact viewports
  { label: 'Compact Desktop 800x600', width: 800, height: 600, compact: true },
  { label: 'Desktop 1024x768', width: 1024, height: 768, compact: false },
  { label: 'Desktop 1280x720', width: 1280, height: 720, compact: false },
  { label: 'Desktop 1366x768', width: 1366, height: 768, compact: false },
  { label: 'Desktop 1440x900', width: 1440, height: 900, compact: false },
  { label: 'Desktop 1920x1080', width: 1920, height: 1080, compact: false },
];

async function authenticateOperatorSession(page, entryEnvironment) {
  const { baseURL, principals } = entryEnvironment;
  const session = await loginPrincipal(baseURL, principals.preparer);
  const cookieValue = decodeURIComponent(session.cookie.split('=', 2)[1]);
  await page.context().addCookies([
    { name: 'entry_session', value: cookieValue, url: baseURL },
  ]);
  return session;
}

async function assertNoHorizontalOverflow(page, contextLabel) {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(
    metrics.scrollWidth,
    `${contextLabel}: document scrollWidth (${metrics.scrollWidth}) must not exceed clientWidth (${metrics.clientWidth})`,
  ).toBeLessThanOrEqual(metrics.clientWidth + 1);
}

test('#1204 AC-03.1: v2 UI renders cleanly across Android, iPhone, iPad, 800x600, 1024x768, and desktop viewports', async ({
  entryEnvironment,
  page,
}) => {
  const consoleErrors = [];
  const pageErrors = [];
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    const text = msg.text();
    // Least-privilege operator principal intentionally receives HTTP 403/404 on
    // restricted module APIs when exercising shell layout across all workbench hashes.
    if (/Failed to load resource: the server responded with a status of (403|404)\b/.test(text)) {
      return;
    }
    consoleErrors.push(text);
  });
  page.on('pageerror', (err) => pageErrors.push(err.message));

  await authenticateOperatorSession(page, entryEnvironment);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/v2/');
  await expect(page.locator('.v2-topbar')).toBeVisible();
  await expect(page.locator('#v2-sidebar-toggle')).toBeVisible();

  // Verify all 18 Android, iPhone, iPad, and desktop viewport matrix entries
  for (const vp of DEVICE_VIEWPORT_MATRIX) {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await page.waitForTimeout(40);
    await assertNoHorizontalOverflow(page, vp.label);

    const toggleBtn = page.locator('#v2-sidebar-toggle');
    await expect(toggleBtn, `${vp.label}: sidebar toggle must stay visible`).toBeVisible();
    const toggleBox = await toggleBtn.boundingBox();
    expect(toggleBox.width, `${vp.label}: toggle width >= 44px`).toBeGreaterThanOrEqual(44);
    expect(toggleBox.height, `${vp.label}: toggle height >= 44px`).toBeGreaterThanOrEqual(44);

    // Topbar alignment: user menu must stay on the primary top row alongside the sidebar toggle
    const userBtn = page.locator('#v2-user-menu-btn');
    await expect(userBtn, `${vp.label}: user menu button must stay visible`).toBeVisible();
    const userBox = await userBtn.boundingBox();
    expect(
      Math.abs(userBox.y - toggleBox.y),
      `${vp.label}: user menu (y=${userBox.y}) must stay on the same top row as sidebar toggle (y=${toggleBox.y})`,
    ).toBeLessThanOrEqual(12);
    expect(userBox.x + userBox.width, `${vp.label}: user menu must fit inside viewport`).toBeLessThanOrEqual(vp.width + 1);

    if (vp.compact) {
      await expect(toggleBtn, `${vp.label}: sidebar should auto-collapse in compact mode`).toHaveAttribute('aria-expanded', 'false');
    } else {
      await expect(toggleBtn, `${vp.label}: sidebar should remain expanded on desktop`).toHaveAttribute('aria-expanded', 'true');
    }

    // Container-queried CSS Grid invariants:
    // > 1080px (desktop) and <= 640px (Option A single-row mobile): strictly single-row topbar (height <= 68px)
    // 641px..1080px (tablet/compact): 2-row Grid with context strictly below Row 1
    if (vp.width > 1080 || vp.width <= 640) {
      const topbarBox = await page.locator('.v2-topbar').boundingBox();
      expect(topbarBox.height, `${vp.label}: topbar must stay single-row`).toBeLessThanOrEqual(68);
    } else {
      const contextBox = await page.locator('#v2-system-context').boundingBox();
      expect(
        contextBox.y,
        `${vp.label}: context region (y=${contextBox.y}) must sit cleanly on Row 2 below primary bar (bottom=${toggleBox.y + toggleBox.height})`,
      ).toBeGreaterThanOrEqual(toggleBox.y + toggleBox.height - 2);
    }
  }

  // Verify key v2 workbenches across phone, tablet, compact 800x600, 1024x768, and desktop
  const workbenchViewports = [
    { label: '360x800', width: 360, height: 800 },
    { label: '390x844', width: 390, height: 844 },
    { label: '768x1024', width: 768, height: 1024 },
    { label: '800x600', width: 800, height: 600 },
    { label: '1024x768', width: 1024, height: 768 },
    { label: '1440x900', width: 1440, height: 900 },
  ];
  const hashes = ['', '#books', '#treasury', '#payables', '#payroll', '#settings'];

  for (const vp of workbenchViewports) {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    for (const hash of hashes) {
      await page.goto(`/v2/${hash}`);
      await page.waitForTimeout(40);
      await assertNoHorizontalOverflow(page, `${vp.label} /v2/${hash}`);
    }
  }

  expect(pageErrors, 'Zero uncaught page errors').toEqual([]);
  expect(consoleErrors, 'Zero browser console errors').toEqual([]);
});

test('#1204 AC-03.2: single-session live window resize and orientation changes adapt shell and mobile drawer without reload', async ({
  entryEnvironment,
  page,
}) => {
  const pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  await authenticateOperatorSession(page, entryEnvironment);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/v2/');
  await expect(page.locator('#v2-sidebar')).toBeVisible();

  const toggleBtn = page.locator('#v2-sidebar-toggle');
  const sidebar = page.locator('#v2-sidebar');
  const backdrop = page.locator('#v2-sidebar-backdrop');

  // Exact single-session resize sequence without reload
  const sequence = [
    { width: 1440, height: 900, expectExpanded: 'true', expectBand: 'desktop' },
    { width: 1024, height: 768, expectExpanded: 'true', expectBand: 'compact' },
    { width: 800, height: 600, expectExpanded: 'false', expectBand: 'tablet' },
    { width: 390, height: 844, expectExpanded: 'false', expectBand: 'phone' },
    { width: 844, height: 390, expectExpanded: 'false', expectBand: 'tablet' },
    { width: 768, height: 1024, expectExpanded: 'false', expectBand: 'tablet' },
    { width: 1440, height: 900, expectExpanded: 'true', expectBand: 'desktop' },
  ];

  for (const step of sequence) {
    await page.setViewportSize({ width: step.width, height: step.height });
    await page.waitForTimeout(50);
    await expect(toggleBtn).toHaveAttribute('aria-expanded', step.expectExpanded);
    await expect(page.locator('html')).toHaveAttribute('data-v2-viewport-band', step.expectBand);
    await assertNoHorizontalOverflow(page, `live-resize ${step.width}x${step.height}`);
  }

  // Open mobile drawer at 390x844, verify visible within viewport, then resize back to 1440x900
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(50);
  await toggleBtn.click();
  await expect(toggleBtn).toHaveAttribute('aria-expanded', 'true');
  await expect(sidebar).toBeVisible();
  await expect(backdrop).toBeVisible();
  const sidebarBox = await sidebar.boundingBox();
  expect(sidebarBox.width).toBeLessThanOrEqual(390);

  // Crossing back to desktop closes mobile overlay backdrop and restores desktop layout cleanly
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForTimeout(50);
  await expect(backdrop).toBeHidden();
  await expect(sidebar).toBeVisible();
  await expect(toggleBtn).toHaveAttribute('aria-expanded', 'true');
  await assertNoHorizontalOverflow(page, 'post-drawer restore 1440x900');

  expect(pageErrors, 'Zero uncaught page errors during live resize').toEqual([]);
});
