/**
 * `entry.core` Domain C — Universal Party Master
 * (`src/models/core/parties.js`).
 */

import crypto from 'node:crypto';
import { utcNowIso, withTransaction } from '../../../packages/shared-runtime/index.js';
import { CoreError } from './db.js';

export const PARTY_TYPES = Object.freeze([
  'ORGANIZATION',
  'INDIVIDUAL',
  'BANK_OR_LENDER',
  'GOVERNMENT_AGENCY',
]);

export const PARTY_ROLE_TYPES = Object.freeze([
  'CUSTOMER',
  'SUPPLIER',
  'LENDER',
  'BORROWER',
  'LESSOR',
  'EMPLOYEE',
  'TAX_AUTHORITY',
]);

export const PAYMENT_RAIL_TYPES = Object.freeze([
  'AU_BSB_ACCT',
  'IBAN',
  'SWIFT',
  'ACH_ROUTING',
  'PAYID',
  'CARD_TOKEN',
]);

export function createCorePartiesService(db) {
  function getParty(bookId, partyId) {
    const p = db
      .prepare(`
        SELECT party_id AS partyId, book_id AS bookId, party_type AS partyType,
               legal_name AS legalName, display_name AS displayName,
               tax_identifier_type AS taxIdentifierType, tax_identifier_value AS taxIdentifierValue,
               country_code AS countryCode, contact_email AS contactEmail, status,
               created_at AS createdAt, updated_at AS updatedAt
        FROM parties WHERE book_id = ? AND party_id = ?
      `)
      .get(String(bookId), String(partyId));
    if (!p) return null;

    const roles = db
      .prepare(`
        SELECT party_role_id AS partyRoleId, role_type AS roleType, is_primary AS isPrimary,
               external_ref_code AS externalRefCode, created_at AS createdAt
        FROM party_roles WHERE book_id = ? AND party_id = ? ORDER BY role_type ASC
      `)
      .all(String(bookId), String(partyId))
      .map((r) => ({ ...r, isPrimary: Boolean(r.isPrimary) }));

    const paymentRails = db
      .prepare(`
        SELECT payment_rail_id AS paymentRailId, rail_type AS railType,
               account_holder_name AS accountHolderName, routing_or_bsb_code AS routingOrBsbCode,
               account_number_masked AS accountNumberMasked, currency_code AS currencyCode,
               is_verified AS isVerified, verified_at AS verifiedAt,
               verified_by_actor_id AS verifiedByActorId, is_default AS isDefault
        FROM party_payment_rails WHERE book_id = ? AND party_id = ?
      `)
      .all(String(bookId), String(partyId))
      .map((r) => ({ ...r, isVerified: Boolean(r.isVerified), isDefault: Boolean(r.isDefault) }));

    return { ...p, roles, paymentRails };
  }

  function listParties(bookId, { roleType = null, status = 'ACTIVE' } = {}) {
    let rows;
    if (roleType) {
      const rt = String(roleType).trim().toUpperCase();
      rows = db
        .prepare(`
          SELECT DISTINCT p.party_id AS partyId
          FROM parties p
          JOIN party_roles r ON r.party_id = p.party_id AND r.book_id = p.book_id
          WHERE p.book_id = ? AND r.role_type = ? ${status ? 'AND p.status = ?' : ''}
          ORDER BY p.display_name ASC
        `)
        .all(...(status ? [String(bookId), rt, status] : [String(bookId), rt]));
    } else {
      rows = db
        .prepare(`
          SELECT party_id AS partyId FROM parties
          WHERE book_id = ? ${status ? 'AND status = ?' : ''}
          ORDER BY display_name ASC
        `)
        .all(...(status ? [String(bookId), status] : [String(bookId)]));
    }
    return rows.map((r) => getParty(bookId, r.partyId)).filter(Boolean);
  }

  function upsertParty({
    bookId,
    partyId = null,
    partyType,
    legalName,
    displayName = '',
    taxIdentifierType = null,
    taxIdentifierValue = null,
    countryCode = null,
    contactEmail = null,
    roles = [],
  }) {
    const pType = String(partyType || '').trim().toUpperCase();
    if (!PARTY_TYPES.includes(pType)) {
      throw new CoreError(`Invalid partyType "${partyType}".`, 400, 'INVALID_PARTY_TYPE');
    }
    const cleanLegal = String(legalName || '').trim();
    if (!cleanLegal) throw new CoreError('legalName is required.', 400, 'INVALID_LEGAL_NAME');
    const cleanDisplay = String(displayName || cleanLegal).trim();
    const now = utcNowIso();

    return withTransaction(db, () => {
      const targetId = partyId ? String(partyId) : `pty_${crypto.randomBytes(6).toString('hex')}`;
      const existing = partyId
        ? db.prepare('SELECT party_id FROM parties WHERE book_id = ? AND party_id = ?').get(String(bookId), targetId)
        : null;

      if (existing) {
        db.prepare(`
          UPDATE parties
          SET party_type = ?, legal_name = ?, display_name = ?,
              tax_identifier_type = ?, tax_identifier_value = ?,
              country_code = ?, contact_email = ?, updated_at = ?
          WHERE book_id = ? AND party_id = ?
        `).run(
          pType,
          cleanLegal,
          cleanDisplay,
          taxIdentifierType ? String(taxIdentifierType).trim().toUpperCase() : null,
          taxIdentifierValue ? String(taxIdentifierValue).trim() : null,
          countryCode ? String(countryCode).trim().toUpperCase() : null,
          contactEmail ? String(contactEmail).trim() : null,
          now,
          String(bookId),
          targetId
        );
      } else {
        db.prepare(`
          INSERT INTO parties (
            party_id, book_id, party_type, legal_name, display_name,
            tax_identifier_type, tax_identifier_value, country_code, contact_email,
            status, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?)
        `).run(
          targetId,
          String(bookId),
          pType,
          cleanLegal,
          cleanDisplay,
          taxIdentifierType ? String(taxIdentifierType).trim().toUpperCase() : null,
          taxIdentifierValue ? String(taxIdentifierValue).trim() : null,
          countryCode ? String(countryCode).trim().toUpperCase() : null,
          contactEmail ? String(contactEmail).trim() : null,
          now,
          now
        );
      }

      for (const rawRole of Array.isArray(roles) ? roles : []) {
        const roleObj = typeof rawRole === 'string' ? { roleType: rawRole } : rawRole;
        const rt = String(roleObj?.roleType || '').trim().toUpperCase();
        if (!PARTY_ROLE_TYPES.includes(rt)) {
          throw new CoreError(`Invalid party role "${rt}".`, 400, 'INVALID_PARTY_ROLE');
        }
        db.prepare(`
          INSERT OR IGNORE INTO party_roles (
            party_role_id, book_id, party_id, role_type, is_primary, external_ref_code, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(
          `prole_${crypto.randomBytes(6).toString('hex')}`,
          String(bookId),
          targetId,
          rt,
          roleObj.isPrimary ? 1 : 0,
          roleObj.externalRefCode ? String(roleObj.externalRefCode).trim() : null,
          now
        );
      }

      return getParty(bookId, targetId);
    });
  }

  function addPartyPaymentRail({
    bookId,
    partyId,
    railType,
    accountHolderName,
    routingOrBsbCode = null,
    accountNumberMasked,
    currencyCode = 'AUD',
    isDefault = false,
  }) {
    const rt = String(railType || '').trim().toUpperCase();
    if (!PAYMENT_RAIL_TYPES.includes(rt)) {
      throw new CoreError(`Invalid railType "${railType}".`, 400, 'INVALID_PAYMENT_RAIL');
    }
    const ccy = String(currencyCode || 'AUD').trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(ccy)) throw new CoreError('Invalid ISO-4217 currencyCode.', 400, 'INVALID_CURRENCY');

    const id = `prail_${crypto.randomBytes(6).toString('hex')}`;
    db.prepare(`
      INSERT INTO party_payment_rails (
        payment_rail_id, book_id, party_id, rail_type, account_holder_name,
        routing_or_bsb_code, account_number_masked, currency_code, is_verified, is_default
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
    `).run(
      id,
      String(bookId),
      String(partyId),
      rt,
      String(accountHolderName || '').trim(),
      routingOrBsbCode ? String(routingOrBsbCode).trim() : null,
      String(accountNumberMasked || '').trim(),
      ccy,
      isDefault ? 1 : 0
    );
    return getParty(bookId, partyId);
  }

  function verifyPartyPaymentRail({ bookId, paymentRailId, verifiedByActorId }) {
    const now = utcNowIso();
    const info = db
      .prepare(`
        UPDATE party_payment_rails
        SET is_verified = 1, verified_at = ?, verified_by_actor_id = ?
        WHERE book_id = ? AND payment_rail_id = ?
      `)
      .run(now, String(verifiedByActorId || 'system'), String(bookId), String(paymentRailId));
    if (info.changes === 0) {
      throw new CoreError(`Payment rail "${paymentRailId}" not found.`, 404, 'PAYMENT_RAIL_NOT_FOUND');
    }
    return { paymentRailId, isVerified: true, verifiedAt: now, verifiedByActorId: String(verifiedByActorId || 'system') };
  }

  return {
    upsertParty,
    getParty,
    listParties,
    addPartyPaymentRail,
    verifyPartyPaymentRail,
  };
}
