/**
 * Outbound webhook destination policy (#1122).
 *
 * Default policy:
 * - HTTPS only. Plain HTTP requires an explicit local-development exception.
 * - Parsed and canonicalised URL. Credentials, fragments, control characters
 *   and unsupported schemes are rejected.
 * - Every resolved IPv4/IPv6 address must be public. Loopback, private,
 *   link-local, metadata, carrier-grade NAT, documentation, benchmark,
 *   multicast and reserved ranges are denied.
 * - Redirects are never followed. Delivery treats every 3xx response as a
 *   permanent policy failure.
 * - Optional allowedHosts restricts destinations to an approved host list.
 */

import dns from 'node:dns';
import net from 'node:net';

export class WebhookDestinationError extends Error {
  constructor(message, code = 'WEBHOOK_DESTINATION_FORBIDDEN', status = 400, permanent = true) {
    super(message);
    this.name = 'WebhookDestinationError';
    this.code = code;
    this.status = status;
    this.permanent = permanent;
  }
}

let blockedList = null;
function getBlockedList() {
  if (blockedList) return blockedList;
  const list = new net.BlockList();
  for (const [addr, prefix] of [
    ['0.0.0.0', 8],
    ['10.0.0.0', 8],
    ['100.64.0.0', 10],
    ['127.0.0.0', 8],
    ['169.254.0.0', 16],
    ['172.16.0.0', 12],
    ['192.0.0.0', 24],
    ['192.0.2.0', 24],
    ['192.88.99.0', 24],
    ['192.168.0.0', 16],
    ['198.18.0.0', 15],
    ['198.51.100.0', 24],
    ['203.0.113.0', 24],
    ['224.0.0.0', 4],
    ['240.0.0.0', 4],
  ]) {
    list.addSubnet(addr, prefix, 'ipv4');
  }
  for (const [addr, prefix] of [
    ['::', 128],
    ['::1', 128],
    ['fc00::', 7],
    ['fe80::', 10],
    ['ff00::', 8],
    ['100::', 64],
    ['2001::', 32],
    ['2001:db8::', 32],
    ['2002::', 16],
    ['64:ff9b::', 96],
  ]) {
    list.addSubnet(addr, prefix, 'ipv6');
  }
  blockedList = list;
  return list;
}

export function isProhibitedWebhookIp(address) {
  const family = net.isIP(String(address || ''));
  if (family === 4) return getBlockedList().check(address, 'ipv4');
  if (family === 6) {
    const lower = String(address).toLowerCase();
    const mappedDotted = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mappedDotted && net.isIP(mappedDotted[1]) === 4) return getBlockedList().check(mappedDotted[1], 'ipv4');
    const mappedHex = lower.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (mappedHex) {
      const hi = parseInt(mappedHex[1], 16);
      const lo = parseInt(mappedHex[2], 16);
      const ipv4 = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
      return getBlockedList().check(ipv4, 'ipv4');
    }
    return getBlockedList().check(lower, 'ipv6');
  }
  return true;
}

function normalizeHostname(hostname) {
  return String(hostname || '').trim().toLowerCase().replace(/\.$/, '');
}

export function normalizeWebhookPolicy(policy = {}) {
  const rawHosts = policy.allowedHosts !== undefined
    ? policy.allowedHosts
    : (process.env.ENTRY_WEBHOOK_ALLOWED_HOSTS || '').split(',').map((h) => h.trim()).filter(Boolean);
  const allowedHosts = Array.isArray(rawHosts) && rawHosts.length > 0
    ? new Set(rawHosts.map((h) => normalizeHostname(h)))
    : null;
  return Object.freeze({
    allowInsecureHttp: Boolean(policy.allowInsecureHttp),
    allowLocalDevelopment: Boolean(policy.allowLocalDevelopment),
    allowedHosts,
  });
}

function normalizeAddressResult(result) {
  if (!result) return [];
  if (Array.isArray(result)) return result;
  if (typeof result === 'string') return [{ address: result }];
  return [result];
}

function isLocalHost(hostname) {
  return hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.endsWith('.local');
}

export async function validateWebhookDestination(rawUrl, {
  lookup = dns.promises.lookup,
  policy = {},
} = {}) {
  const clean = String(rawUrl || '').trim();
  if (!clean || clean.length > 2048 || /[\u0000-\u001f\u007f\s]/.test(clean)) {
    throw new WebhookDestinationError('Webhook target URL is malformed.', 'INVALID_WEBHOOK_URL', 400);
  }
  let parsed;
  try {
    parsed = new URL(clean);
  } catch {
    throw new WebhookDestinationError('Webhook target URL is malformed.', 'INVALID_WEBHOOK_URL', 400);
  }
  const effective = normalizeWebhookPolicy(policy);
  const localException = effective.allowLocalDevelopment && effective.allowInsecureHttp;
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new WebhookDestinationError('Webhook target URL must use HTTP(S).', 'INVALID_WEBHOOK_URL', 400);
  }
  if (parsed.username || parsed.password) {
    throw new WebhookDestinationError(
      'Webhook target URL must not contain embedded credentials.',
      'WEBHOOK_CREDENTIALS_FORBIDDEN',
      400
    );
  }
  if (parsed.hash) {
    throw new WebhookDestinationError(
      'Webhook target URL must not contain a fragment.',
      'INVALID_WEBHOOK_URL',
      400
    );
  }
  const rawHostname = normalizeHostname(parsed.hostname);
  const hostname = rawHostname.startsWith('[') && rawHostname.endsWith(']') ? rawHostname.slice(1, -1) : rawHostname;
  if (!hostname) {
    throw new WebhookDestinationError('Webhook target host is required.', 'INVALID_WEBHOOK_URL', 400);
  }
  if (parsed.protocol === 'http:') {
    const loopbackLiteral = net.isIP(hostname) === 4 && hostname.startsWith('127.')
      || hostname === '::1';
    if (!localException || (!isLocalHost(hostname) && !loopbackLiteral)) {
      throw new WebhookDestinationError(
        'Webhook target URL must use HTTPS.',
        'WEBHOOK_HTTPS_REQUIRED',
        400
      );
    }
  }
  if (isLocalHost(hostname) && !localException) {
    throw new WebhookDestinationError(
      'Webhook target host is local or private.',
      'WEBHOOK_DESTINATION_FORBIDDEN',
      400
    );
  }
  if (effective.allowedHosts && !effective.allowedHosts.has(hostname)) {
    throw new WebhookDestinationError(
      `Webhook target host "${hostname}" is outside the approved destination list.`,
      'WEBHOOK_HOST_NOT_ALLOWED',
      400
    );
  }
  const url = new URL(parsed.href);
  url.hostname = hostname;
  url.hash = '';
  const canonicalUrl = url.href;

  let addresses;
  const literalFamily = net.isIP(hostname);
  if (literalFamily) {
    addresses = [hostname];
  } else {
    let result;
    try {
      result = await lookup(hostname, { all: true, verbatim: true });
    } catch (err) {
      throw new WebhookDestinationError(
        `Webhook target host could not be resolved: ${err?.code || err?.message || 'DNS failure'}.`,
        'WEBHOOK_DESTINATION_UNRESOLVED',
        422,
        false
      );
    }
    addresses = normalizeAddressResult(result).map((r) => String(r.address || r || '').trim()).filter(Boolean);
    if (addresses.length === 0) {
      throw new WebhookDestinationError(
        'Webhook target host resolved to no addresses.',
        'WEBHOOK_DESTINATION_UNRESOLVED',
        422,
        false
      );
    }
  }
  for (const address of addresses) {
    const isLocalAllowed = localException && (address === '::1' || (net.isIP(address) === 4 && address.startsWith('127.')));
    if (!net.isIP(address) || (isProhibitedWebhookIp(address) && !isLocalAllowed)) {
      throw new WebhookDestinationError(
        `Webhook destination resolves to prohibited address ${address}.`,
        'WEBHOOK_DESTINATION_FORBIDDEN',
        400,
        true
      );
    }
  }
  const pinnedAddress = addresses[0];
  return Object.freeze({
    canonicalUrl,
    hostname,
    port: parsed.port ? Number(parsed.port) : (parsed.protocol === 'https:' ? 443 : 80),
    path: `${parsed.pathname || '/'}${parsed.search || ''}`,
    protocol: parsed.protocol,
    addresses: Object.freeze(addresses),
    pinnedAddress,
    family: net.isIP(pinnedAddress),
    hostnameIsIp: Boolean(literalFamily),
  });
}
