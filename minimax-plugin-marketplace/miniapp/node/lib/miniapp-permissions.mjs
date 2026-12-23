import { compareSemver, isSemver } from './semver.mjs';
import { isPlainObject } from './paths.mjs';

const FIXED_RISK = Object.freeze({
  'agent:run': 'high',
  'session:read': 'high',
  'tool:call': 'high',
  'device:microphone': 'high',
  'device:camera': 'high',
  'device:notifications': 'medium',
  'host:navigation.read': 'low',
});

const DOMAIN_RISK = Object.freeze({
  agent: 'high',
  session: 'high',
  tool: 'high',
  device: 'medium',
  host: 'low',
  connector: 'medium',
});

function stringList(value) {
  if (!Array.isArray(value)) return [];
  const result = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (trimmed) result.push(trimmed);
  }
  return result;
}

function riskFor(domain, item) {
  return FIXED_RISK[domain + ':' + item] ?? DOMAIN_RISK[domain] ?? 'medium';
}

function connectorProviders(hostConnectorAccess) {
  if (Array.isArray(hostConnectorAccess)) return stringList(hostConnectorAccess);
  if (isPlainObject(hostConnectorAccess)) return stringList(hostConnectorAccess.providers);
  return [];
}

/**
 * Normalise the 3.1.20 `permissions` object and the legacy `*Access` fields into one
 * stable list of `{ domain, item, id, risk }` entries. Modern declarations win per domain.
 */
export function normalizePermissions(miniappJson) {
  const manifest = isPlainObject(miniappJson) ? miniappJson : {};
  const declared = isPlainObject(manifest.permissions) ? manifest.permissions : {};

  const legacyAgent = stringList(manifest.agentAccess);
  const legacyTool = stringList(manifest.toolAccess);
  const legacyDevice = stringList(manifest.deviceAccess);
  const legacyHost = stringList(manifest.hostAccess);
  const legacyConnector = connectorProviders(manifest.hostConnectorAccess);

  const agentItems = stringList(declared.agent);
  const sessionItems = stringList(declared.session);
  const toolItems = stringList(declared.tool);
  const deviceItems = stringList(declared.device);
  const hostItems = stringList(declared.host);
  const connectorItems = stringList(declared.connector);

  const entries = [];
  const push = (domain, item) => {
    const id = domain + ':' + item;
    if (entries.some((entry) => entry.id === id)) return;
    entries.push({ domain, item, id, risk: riskFor(domain, item) });
  };

  if (agentItems.includes('run') || legacyAgent.includes('session.run')) push('agent', 'run');
  if (sessionItems.includes('read') || legacyAgent.includes('session.read')) push('session', 'read');
  if (toolItems.includes('call') || legacyTool.includes('call')) push('tool', 'call');
  for (const item of deviceItems.length > 0 ? deviceItems : legacyDevice) push('device', item);
  for (const item of hostItems.length > 0 ? hostItems : legacyHost) push('host', item);
  for (const provider of connectorItems.length > 0 ? connectorItems : legacyConnector) push('connector', provider);
  return entries;
}

function normalizeVersionBound(value) {
  if (typeof value !== 'string') return null;
  const cleaned = value.trim().replace(/^[<>=~^v\s]+/, '');
  if (!cleaned) return null;
  return isSemver(cleaned) ? cleaned : null;
}

/** Highest host version implied by the manifests, or null when nothing raises it. */
export function computeMinHostVersion(miniappJson, pluginJson) {
  const manifest = isPlainObject(miniappJson) ? miniappJson : {};
  const plugin = isPlainObject(pluginJson) ? pluginJson : {};

  const candidates = [];
  const add = (version) => {
    if (typeof version === 'string' && isSemver(version)) candidates.push(version);
  };

  add(normalizeVersionBound(manifest.engines?.mcode));

  if (isPlainObject(manifest.permissions)) add('3.1.20');
  if (Array.isArray(manifest.fileHandlers) && manifest.fileHandlers.length > 0) add('3.1.18');
  if (isPlainObject(manifest.surface?.widget)) add('3.1.15');

  const hostAccess = stringList(manifest.hostAccess);
  if (hostAccess.length > 0) add('3.1.11');

  const deviceAccess = stringList(manifest.deviceAccess);
  if (deviceAccess.includes('camera') || deviceAccess.includes('notifications')) add('3.1.9');

  const agentAccess = stringList(manifest.agentAccess);
  const toolAccess = stringList(manifest.toolAccess);
  if (
    isPlainObject(manifest.engines) ||
    toolAccess.length > 0 ||
    deviceAccess.length > 0 ||
    agentAccess.includes('session.read')
  ) {
    add('3.1.6');
  }

  const agents = stringList(plugin.agents);
  const hostConnectorAccess = manifest.hostConnectorAccess;
  const hasAgentConcurrency =
    typeof manifest.agentConcurrency === 'number' && Number.isFinite(manifest.agentConcurrency);
  if (
    agents.length > 0 ||
    isPlainObject(manifest.surface?.window) ||
    hasAgentConcurrency ||
    agentAccess.length > 0 ||
    (hostConnectorAccess !== undefined && hostConnectorAccess !== null)
  ) {
    add('3.1.2');
  }

  let highest = null;
  for (const candidate of candidates) {
    if (highest === null || compareSemver(candidate, highest) > 0) highest = candidate;
  }
  return highest;
}

const KNOWN_PERMISSION_ITEMS = new Map([
  ['agent', new Set(['run'])],
  ['session', new Set(['read'])],
  ['tool', new Set(['call'])],
  ['device', new Set(['microphone', 'camera', 'notifications'])],
  ['host', new Set(['navigation.read'])],
]);

const KNOWN_LEGACY_ITEMS = new Map([
  ['agentAccess', new Set(['session.run', 'session.read'])],
  ['toolAccess', new Set(['call'])],
  ['deviceAccess', new Set(['microphone', 'camera', 'notifications'])],
  ['hostAccess', new Set(['navigation.read'])],
]);

const LEGACY_PERMISSION_FIELDS = [
  'agentAccess',
  'toolAccess',
  'deviceAccess',
  'hostAccess',
  'hostConnectorAccess',
];

function isStringArray(value) {
  return Array.isArray(value) && value.every((item) => typeof item === 'string' && item.trim() !== '');
}

/** Preserve the raw declaration and distinguish absent, malformed and unknown grants. */
export function inspectPermissions(miniappJson) {
  if (!isPlainObject(miniappJson)) {
    return {
      permissions: [],
      permissionsValid: false,
      permissionsKnown: false,
      permissionsDeclaration: {},
      unknownPermissions: [],
    };
  }
  const legacy = LEGACY_PERMISSION_FIELDS.filter((key) => Object.hasOwn(miniappJson, key));
  const modern = Object.hasOwn(miniappJson, 'permissions');
  const permissionsDeclaration = Object.fromEntries(
    [...(modern ? ['permissions'] : []), ...legacy].map((key) => [key, miniappJson[key]]),
  );
  const permissions = normalizePermissions(miniappJson);
  const unknownPermissions = [];
  const groups = legacy.map((key) => {
    const value = miniappJson[key];
    return {
      domain: key,
      items: key === 'hostConnectorAccess' && isPlainObject(value) ? value.providers : value,
      known: KNOWN_LEGACY_ITEMS.get(key),
      connector: key === 'hostConnectorAccess',
    };
  });
  let permissionsValid = !modern || (legacy.length === 0 && isPlainObject(miniappJson.permissions));
  if (modern && isPlainObject(miniappJson.permissions)) {
    groups.push(
      ...Object.entries(miniappJson.permissions).map(([domain, items]) => ({
        domain,
        items,
        known: KNOWN_PERMISSION_ITEMS.get(domain),
        connector: domain === 'connector',
      })),
    );
  }
  for (const { domain, items, known, connector } of groups) {
    if (!isStringArray(items) || new Set(items).size !== items.length) {
      permissionsValid = false;
      continue;
    }
    if (items.length === 0 && !known && !connector) unknownPermissions.push(domain);
    for (const item of items) {
      const recognized = connector ? /^[a-z0-9_-]{1,64}$/.test(item) : known?.has(item);
      if (!recognized) unknownPermissions.push(domain + ':' + item);
    }
  }
  return {
    permissions,
    permissionsValid,
    permissionsKnown: permissionsValid && unknownPermissions.length === 0,
    permissionsDeclaration,
    unknownPermissions,
  };
}
