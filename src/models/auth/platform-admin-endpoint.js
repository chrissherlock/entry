export const PLATFORM_ADMIN_COOKIE_NAME = 'entry_catalog_admin_session';

export function normalizeHostname(value) {
  const raw = String(value ?? '').trim().toLowerCase();
  if (!raw) return '';
  const host = raw.endsWith('.') ? raw.slice(0, -1) : raw;
  if (host.length > 253 || /[\s/\\?#@]/.test(host)) return '';
  if (host.startsWith('[') && host.endsWith(']')) return host;
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) {
    return host.split('.').every((part) => Number(part) >= 0 && Number(part) <= 255) ? host : '';
  }
  const labels = host.split('.');
  if (!labels.every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return '';
  return host;
}

export function parseRequestHostname(req) {
  const header = String(req?.headers?.host ?? '').trim().toLowerCase();
  if (!header) return '';
  if (header.startsWith('[')) {
    const end = header.indexOf(']');
    if (end <= 0) return '';
    return normalizeHostname(header.slice(0, end + 1));
  }
  const colon = header.indexOf(':');
  const hostname = colon === -1 ? header : header.slice(0, colon);
  return normalizeHostname(hostname);
}

export function isLoopbackHostname(hostname) {
  const host = normalizeHostname(hostname);
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
}

export function resolvePlatformAdminEndpointConfig({
  catalogAdminHost = '',
  tenantHost = '',
  nodeEnv = 'development',
  env = process.env,
} = {}) {
  const adminHost = normalizeHostname(
    catalogAdminHost || env.ENTRY_CATALOG_ADMIN_HOST || ''
  );
  const configuredTenantHost = normalizeHostname(
    tenantHost || env.ENTRY_TENANT_HOST || ''
  );
  const resolvedEnv = String(nodeEnv || env.NODE_ENV || 'development').trim().toLowerCase();
  return Object.freeze({
    adminHost,
    tenantHost: configuredTenantHost,
    nodeEnv: resolvedEnv,
    configured: Boolean(adminHost),
    production: resolvedEnv === 'production',
  });
}

export function classifyPlatformAdminRequestHost(req, config) {
  const hostname = parseRequestHostname(req);
  if (!hostname) {
    return Object.freeze({
      hostname: '',
      invalidHost: true,
      unknownHost: true,
      isPlatform: false,
      isTenant: false,
      sharedDevelopmentLoopback: false,
    });
  }
  if (config.configured) {
    const isPlatform = hostname === config.adminHost;
    const unknownHost = Boolean(config.tenantHost) && !isPlatform && hostname !== config.tenantHost;
    const isTenant = !isPlatform && !unknownHost;
    return Object.freeze({
      hostname,
      invalidHost: false,
      unknownHost,
      isPlatform,
      isTenant,
      sharedDevelopmentLoopback: false,
    });
  }
  if (config.production) {
    return Object.freeze({
      hostname,
      invalidHost: false,
      unknownHost: false,
      isPlatform: false,
      isTenant: true,
      sharedDevelopmentLoopback: false,
    });
  }
  const shared = isLoopbackHostname(hostname);
  return Object.freeze({
    hostname,
    invalidHost: false,
    unknownHost: false,
    isPlatform: shared,
    isTenant: true,
    sharedDevelopmentLoopback: shared,
  });
}
