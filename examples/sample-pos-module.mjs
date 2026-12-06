/**
 * Reference External Application Integration Sample (#23).
 *
 * Demonstrates how an independently deployed external module (e.g. a POS or
 * specialist operational app) integrates exclusively via Entry's public
 * `/api/v1/*` contract using a scoped Integration Identity and Canonical
 * Accounting Commands without touching Entry's SQLite files.
 */

export async function runSamplePosSync({ baseUrl, bearerToken, cashAccountId, revenueAccountId, orderRef, amount }) {
  const res = await fetch(`${baseUrl}/api/v1/accounting/commands`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${bearerToken}`,
      'Idempotency-Key': `sample-pos-${orderRef}`,
      'X-Request-Id': `corr_${orderRef}`,
      'X-External-Actor': 'pos-terminal-01',
    },
    body: JSON.stringify({
      commandType: 'journal.post_external',
      sourceSystem: 'sample-pos-module',
      externalReference: orderRef,
      payload: {
        entryDate: '2026-07-15',
        description: `POS Order ${orderRef}`,
        lines: [
          { accountId: cashAccountId, debit: amount, credit: '0.00' },
          { accountId: revenueAccountId, debit: '0.00', credit: amount },
        ],
      },
    }),
  });
  const body = await res.json();
  if (!res.ok) {
    throw new Error(body.error || `POS sync failed (${res.status})`);
  }
  return body;
}
