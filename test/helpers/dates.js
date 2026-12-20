export const TEST_DATE_BASE = '2026-01-01';

export function dateAfter(days, baseDate = TEST_DATE_BASE) {
  const date = new Date(`${baseDate}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}
