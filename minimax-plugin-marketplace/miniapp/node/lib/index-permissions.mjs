import { computeMinHostVersion, inspectPermissions } from './miniapp-permissions.mjs';
import { isPlainObject } from './paths.mjs';

/** Fixed order of the market permission filters. */
export const PERMISSION_FILTERS = Object.freeze(['all', 'has', 'zero', 'unknown']);

/** Canonical domain order and the items each domain accepts in an index declaration. */
const DOMAIN_ORDER = Object.freeze(['agent', 'session', 'tool', 'device', 'host', 'connector']);
const DOMAIN_ITEMS = new Map([
  ['agent', new Set(['run'])],
  ['session', new Set(['read'])],
  ['tool', new Set(['call'])],
  ['device', new Set(['microphone', 'camera', 'notifications'])],
  ['host', new Set(['navigation.read'])],
]);
const CONNECTOR_RE = /^[a-z0-9_-]{1,64}$/;

/**
 * Whether a permission audit satisfies a market filter.
 * unknown covers a missing audit as well as an audit that could not be verified;
 * has/zero require a known, valid permission list.
 */
export function matchesPermissionFilter(audit, filter) {
  const known = Boolean(audit && audit.permissionsKnown === true);
  switch (filter) {
    case 'all':
      return true;
    case 'unknown':
      return !known;
    case 'has':
      return known && Array.isArray(audit.permissions) && audit.permissions.length > 0;
    case 'zero':
      return known && Array.isArray(audit.permissions) && audit.permissions.length === 0;
    default:
      return true;
  }
}

/**
 * Strict validation of an index permission declaration. Unlike a package manifest,
 * unknown domains or items are rejected instead of tolerated, because a source author
 * must be able to state the exact permission set. Returns a normalised deep copy.
 */
export function validatePermissionsDeclaration(raw) {
  if (!isPlainObject(raw)) return { ok: false, message: '必须是权限对象' };
  const value = {};
  for (const domain of Object.keys(raw)) {
    if (!DOMAIN_ORDER.includes(domain)) return { ok: false, message: '未知权限域: ' + domain };
    const items = raw[domain];
    if (!Array.isArray(items)) return { ok: false, message: domain + ' 必须是字符串数组' };
    const seen = new Set();
    for (let index = 0; index < items.length; index += 1) {
      const item = items[index];
      if (typeof item !== 'string' || !item) return { ok: false, message: domain + '[' + index + '] 必须是非空字符串' };
      if (seen.has(item)) return { ok: false, message: domain + ' 存在重复项: ' + JSON.stringify(item) };
      seen.add(item);
      const allowed = domain === 'connector' ? CONNECTOR_RE.test(item) : DOMAIN_ITEMS.get(domain).has(item);
      if (!allowed) return { ok: false, message: domain + '[' + index + '] 不是支持的权限: ' + JSON.stringify(item) };
    }
    value[domain] = [...items].sort();
  }
  const ordered = {};
  for (const domain of DOMAIN_ORDER) {
    if (Object.hasOwn(value, domain)) ordered[domain] = value[domain];
  }
  return { ok: true, value: ordered };
}

/** Effective declaration for a version: the release wins, then the plugin default; null = undeclared. */
export function resolveVersionPermissions(plugin, release) {
  const releasePermissions = release && isPlainObject(release.permissions) ? release.permissions : null;
  if (releasePermissions) return structuredClone(releasePermissions);
  const pluginPermissions = plugin && isPlainObject(plugin.permissions) ? plugin.permissions : null;
  return pluginPermissions ? structuredClone(pluginPermissions) : null;
}

/** Audit for a declaration; an empty object is an explicit zero-permission declaration. */
export function declarationAudit(declaration) {
  if (declaration === null || declaration === undefined) return null;
  return inspectPermissions({ permissions: declaration });
}

/** Minimum host version implied by a declaration ({} still requires the permissions-capable host). */
export function declarationMinHostVersion(declaration) {
  if (declaration === null || declaration === undefined) return null;
  return computeMinHostVersion({ permissions: declaration }, {});
}

/** Sorted, de-duplicated `domain:item` ids of a declaration; null stays null (undeclared). */
export function declarationPermissionIds(declaration) {
  if (declaration === null || declaration === undefined) return null;
  const ids = new Set();
  for (const [domain, items] of Object.entries(declaration)) {
    if (!Array.isArray(items)) continue;
    for (const item of items) ids.add(domain + ':' + item);
  }
  return [...ids].sort();
}

/** Sorted, de-duplicated `domain:item` ids actually present in an audit. */
export function auditPermissionIds(audit) {
  const list = audit && Array.isArray(audit.permissions) ? audit.permissions : [];
  const ids = new Set();
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue;
    if (typeof entry.id === 'string' && entry.id) ids.add(entry.id);
    else if (typeof entry.domain === 'string' && typeof entry.item === 'string') ids.add(entry.domain + ':' + entry.item);
  }
  return [...ids].sort();
}

/**
 * Whether the actual package audit exactly equals the index declaration.
 * Unknown, malformed or undeclared audits never match.
 */
export function permissionsMatchAudit(declaration, audit) {
  const declared = declarationPermissionIds(declaration);
  if (declared === null) return false;
  if (!audit || audit.permissionsKnown !== true || audit.permissionsValid === false) return false;
  const actual = auditPermissionIds(audit);
  return declared.length === actual.length && declared.every((id, index) => id === actual[index]);
}
