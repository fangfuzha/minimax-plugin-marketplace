import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
  computeMinHostVersion,
  inspectPermissions,
  normalizePermissions,
} from '../../minimax-plugin-marketplace/miniapp/node/lib/miniapp-permissions.mjs';
import {
  auditPermissionIds,
  declarationAudit,
  declarationPermissionIds,
  permissionsMatchAudit,
  resolveVersionPermissions,
  validatePermissionsDeclaration,
} from '../../minimax-plugin-marketplace/miniapp/node/lib/index-permissions.mjs';
import { safeFetch } from '../../minimax-plugin-marketplace/miniapp/node/lib/net.mjs';
import { start } from '../../minimax-plugin-marketplace/miniapp/node/server.mjs';
import { state } from '../fixtures/marketplace-server.mjs';
import { buildPluginZip, sha256Hex } from '../helpers.mjs';
import { buildRepoArchive } from '../fixtures/package-builders.mjs';
import {
  codeloadArchives,
  codeloadRequests,
  countRouteFetch,
  githubApiRequests,
  githubApiRoutes,
  githubRawFetchCounts,
  githubRawRequests,
  githubRawRoutes,
  routeBuffer,
  routeJson,
  routes,
} from '../fixtures/http.mjs';

async function freshRoot(label) {
  return mkdtemp(join(state.tempRoot, label + '-'));
}

async function withIsolatedMarket(run) {
  const root = await freshRoot('phase3-market');
  const dataDir = join(root, 'data');
  const pluginsDir = join(root, 'plugins');
  await mkdir(dataDir, { recursive: true });
  await mkdir(pluginsDir, { recursive: true });
  const previousPluginsDir = process.env.MARKETPLACE_PLUGINS_DIR;
  process.env.MARKETPLACE_PLUGINS_DIR = pluginsDir;
  const abort = new AbortController();
  let started = null;
  try {
    started = await start({
      pluginRoot: state.pluginRoot,
      dataDir,
      listen: { host: '127.0.0.1', port: 0 },
      signal: abort.signal,
      allowPrivateNetwork: true,
      logger: { info() {}, warn() {} },
      openExternal: async () => ({ ok: true }),
      openDirectory: async () => ({ ok: true }),
    });
    const call = async (method, path, body) => {
      const headers = method === 'GET' ? {} : { 'x-requested-with': 'minimax-plugin-marketplace' };
      const init = { method, headers };
      if (body !== undefined) {
        init.headers = { ...headers, 'content-type': 'application/json' };
        init.body = JSON.stringify(body);
      }
      const response = await fetch('http://127.0.0.1:' + started.port + path, init);
      const text = await response.text();
      let parsed = null;
      try {
        parsed = text ? JSON.parse(text) : null;
      } catch {
        parsed = { raw: text };
      }
      return { status: response.status, body: parsed };
    };
    return await run({ call, dataDir, pluginsDir, root, httpBase: state.httpBase });
  } finally {
    if (started) await started.dispose().catch(() => {});
    abort.abort();
    if (previousPluginsDir === undefined) delete process.env.MARKETPLACE_PLUGINS_DIR;
    else process.env.MARKETPLACE_PLUGINS_DIR = previousPluginsDir;
    await rm(root, { recursive: true, force: true }).catch(() => {});
  }
}

function hasAuthorization(headers) {
  return Object.keys(headers ?? {}).some((key) => key.toLowerCase() === 'authorization');
}

test('miniapp permissions: normalization, risk mapping, validity and min host version', () => {
  const modern = normalizePermissions({
    permissions: {
      agent: ['run'],
      session: ['read'],
      tool: ['call'],
      device: ['microphone', 'notifications', 'microphone'],
      host: ['navigation.read'],
      connector: ['github'],
    },
  });
  assert.deepEqual(
    modern.map((entry) => entry.id),
    ['agent:run', 'session:read', 'tool:call', 'device:microphone', 'device:notifications', 'host:navigation.read', 'connector:github'],
  );
  const risk = Object.fromEntries(modern.map((entry) => [entry.id, entry.risk]));
  assert.equal(risk['agent:run'], 'high');
  assert.equal(risk['device:microphone'], 'high');
  assert.equal(risk['device:notifications'], 'medium');
  assert.equal(risk['host:navigation.read'], 'low');
  assert.equal(risk['connector:github'], 'medium');

  const legacy = normalizePermissions({
    agentAccess: ['session.run', 'session.read'],
    toolAccess: ['call'],
    deviceAccess: ['camera'],
    hostAccess: ['navigation.read'],
    hostConnectorAccess: { providers: ['slack'] },
  });
  assert.deepEqual(legacy.map((entry) => entry.id), ['agent:run', 'session:read', 'tool:call', 'device:camera', 'host:navigation.read', 'connector:slack']);

  const merged = normalizePermissions({ permissions: { device: ['camera'] }, deviceAccess: ['microphone'] });
  assert.deepEqual(merged.map((entry) => entry.id), ['device:camera'], 'modern declaration wins per domain');

  const empty = inspectPermissions({});
  assert.deepEqual(empty.permissions, []);
  assert.equal(empty.permissionsValid, true);
  assert.equal(empty.permissionsKnown, true);
  assert.equal(inspectPermissions(null).permissionsValid, false);
  assert.equal(inspectPermissions({ permissions: { device: 'camera' } }).permissionsValid, false);
  assert.equal(inspectPermissions({ permissions: { device: ['camera', 'camera'] } }).permissionsValid, false);
  assert.equal(inspectPermissions({ permissions: {}, deviceAccess: [] }).permissionsValid, false, 'modern and legacy cannot mix');
  const unknown = inspectPermissions({ permissions: { device: ['foo'], mystery: [] } });
  assert.equal(unknown.permissionsValid, true);
  assert.equal(unknown.permissionsKnown, false);
  assert.deepEqual(unknown.unknownPermissions.sort(), ['device:foo', 'mystery']);
  assert.equal(inspectPermissions({ hostConnectorAccess: { providers: ['BAD NAME'] } }).permissionsKnown, false);
  assert.deepEqual(Object.keys(inspectPermissions({ permissions: {}, toolAccess: [] }).permissionsDeclaration).sort(), ['permissions', 'toolAccess']);

  assert.equal(computeMinHostVersion({}, {}), null);
  assert.equal(computeMinHostVersion({ permissions: {} }, {}), '3.1.20');
  assert.equal(computeMinHostVersion({ fileHandlers: ['a'] }, {}), '3.1.18');
  assert.equal(computeMinHostVersion({ surface: { widget: {} } }, {}), '3.1.15');
  assert.equal(computeMinHostVersion({ hostAccess: ['navigation.read'] }, {}), '3.1.11');
  assert.equal(computeMinHostVersion({ deviceAccess: ['camera'] }, {}), '3.1.9');
  assert.equal(computeMinHostVersion({ toolAccess: ['call'] }, {}), '3.1.6');
  assert.equal(computeMinHostVersion({ agentAccess: ['session.read'] }, {}), '3.1.6');
  assert.equal(computeMinHostVersion({}, { agents: ['a'] }), '3.1.2');
  assert.equal(computeMinHostVersion({ engines: { mcode: 'v3.1.7' } }, {}), '3.1.7');
  assert.equal(computeMinHostVersion({ engines: { mcode: '>=3.1.30' }, permissions: {} }, {}), '3.1.30', 'highest bound wins');
  assert.equal(computeMinHostVersion({ engines: { mcode: 'not-a-version' } }, {}), '3.1.6', 'a declared engines object still implies 3.1.6');

  const valid = validatePermissionsDeclaration({ device: ['microphone', 'camera'], agent: ['run'] });
  assert.equal(valid.ok, true);
  assert.deepEqual(valid.value, { agent: ['run'], device: ['camera', 'microphone'] }, 'declarations are normalised');
  assert.equal(validatePermissionsDeclaration({}).ok, true, 'an empty object is a valid zero-permission declaration');
  assert.equal(validatePermissionsDeclaration(null).ok, false);
  assert.equal(validatePermissionsDeclaration({ mystery: [] }).ok, false);
  assert.deepEqual(resolveVersionPermissions({ permissions: { device: ['microphone'] } }, { permissions: { device: ['camera'] } }), { device: ['camera'] }, 'release declaration wins');
  assert.deepEqual(resolveVersionPermissions({ permissions: { device: ['microphone'] } }, {}), { device: ['microphone'] }, 'plugin default inherits');
  assert.equal(resolveVersionPermissions({}, {}), null, 'no declaration stays null');
  const zeroAudit = declarationAudit({});
  assert.deepEqual(zeroAudit.permissions, []);
  assert.equal(zeroAudit.permissionsValid, true);
  assert.equal(zeroAudit.permissionsKnown, true);
  assert.equal(declarationAudit(null), null);
  assert.deepEqual(declarationPermissionIds({ device: ['camera'], agent: ['run'] }), ['agent:run', 'device:camera']);
  assert.equal(declarationPermissionIds(null), null);
  const cameraAudit = declarationAudit({ device: ['camera'] });
  assert.deepEqual(auditPermissionIds(cameraAudit), ['device:camera']);
  assert.equal(permissionsMatchAudit({ device: ['camera'] }, cameraAudit), true);
  assert.equal(permissionsMatchAudit({}, cameraAudit), false);
  assert.equal(permissionsMatchAudit({ device: ['camera'] }, { ...cameraAudit, permissionsKnown: false }), false);
  assert.equal(permissionsMatchAudit({ device: ['camera'] }, { ...cameraAudit, permissionsValid: false }), false);
  assert.equal(permissionsMatchAudit(null, cameraAudit), false);
  assert.equal(permissionsMatchAudit({ device: ['camera'] }, declarationAudit({})), false);
});

test('miniapp permissions: inspect warns, preview rejects malformed and apply records the audit', async () => {
  await withIsolatedMarket(async ({ call, dataDir, pluginsDir, httpBase }) => {
    const goodZip = buildPluginZip({
      name: 'perm-good-plugin',
      version: '1.0.0',
      extraFiles: { 'miniapp/miniapp.json': JSON.stringify({ permissions: { device: ['camera'] }, surface: { widget: {} } }) },
    });
    const badZip = buildPluginZip({
      name: 'perm-bad-plugin',
      version: '1.0.0',
      extraFiles: { 'miniapp/miniapp.json': JSON.stringify({ permissions: { device: 'camera' } }) },
    });
    routeBuffer('/phase3/perm-good.zip', goodZip, 'application/zip');
    routeBuffer('/phase3/perm-bad.zip', badZip, 'application/zip');
    routeJson('/phase3/perm-index.json', {
      schema_version: '1',
      source_info: { name: '权限源', author: 'tester' },
      plugins: {
        'perm-good-plugin': {
          display_name: 'Perm Good',
          desc: 'valid permissions',
          categories: ['Tools'],
          releases: {
            '1.0.0': { download_url: httpBase + '/phase3/perm-good.zip', sha256: sha256Hex(goodZip), size: goodZip.length },
          },
        },
        'perm-bad-plugin': {
          display_name: 'Perm Bad',
          desc: 'malformed permissions',
          categories: ['Tools'],
          releases: {
            '1.0.0': { download_url: httpBase + '/phase3/perm-bad.zip', sha256: sha256Hex(badZip), size: badZip.length },
          },
        },
      },
    });
    const added = await call('POST', '/api/sources', { url: httpBase + '/phase3/perm-index.json' });
    assert.equal(added.status, 200, JSON.stringify(added.body));
    const sourceId = added.body.source.id;

    const goodInspect = await call('POST', '/api/package/inspect', { sourceId, name: 'perm-good-plugin', version: '1.0.0' });
    assert.equal(goodInspect.status, 200, JSON.stringify(goodInspect.body));
    assert.equal(goodInspect.body.permissionsAudit.permissionsValid, true);
    assert.equal(goodInspect.body.minHostVersion, '3.1.20');
    assert.equal(goodInspect.body.warnings.some((warning) => String(warning).startsWith('permissions-malformed')), false);

    const badInspect = await call('POST', '/api/package/inspect', { sourceId, name: 'perm-bad-plugin', version: '1.0.0' });
    assert.equal(badInspect.status, 200, JSON.stringify(badInspect.body));
    assert.equal(badInspect.body.permissionsAudit.permissionsValid, false);
    assert.ok(badInspect.body.warnings.some((warning) => String(warning).startsWith('permissions-malformed')));

    const badPreview = await call('POST', '/api/install/preview', { sourceId, name: 'perm-bad-plugin', version: '1.0.0' });
    assert.equal(badPreview.status, 400, JSON.stringify(badPreview.body));
    assert.equal(badPreview.body.error.code, 'invalid-permissions');
    assert.deepEqual(
      (await readdir(dataDir)).filter((entry) => entry.startsWith('install-preview-')),
      [],
      'rejected preview leaves no directory',
    );

    const goodPreview = await call('POST', '/api/install/preview', { sourceId, name: 'perm-good-plugin', version: '1.0.0' });
    assert.equal(goodPreview.status, 200, JSON.stringify(goodPreview.body));
    assert.equal(goodPreview.body.permissionsAudit.permissionsValid, true);
    assert.equal(goodPreview.body.minHostVersion, '3.1.20');
    const applied = await call('POST', '/api/install', {
      previewToken: goodPreview.body.previewToken,
      confirm: 'perm-good-plugin',
      mode: 'direct',
    });
    assert.equal(applied.status, 200, JSON.stringify(applied.body));
    assert.equal(applied.body.manifest.permissionsAudit.permissionsValid, true);
    assert.equal(applied.body.manifest.minHostVersion, '3.1.20');
    assert.equal(applied.body.permissionsAudit.permissionsValid, true);

    const installed = await call('GET', '/api/installed');
    const item = installed.body.items.find((entry) => entry.name === 'perm-good-plugin');
    assert.equal(item.permissionsAudit.permissionsValid, true);
    assert.equal(item.minHostVersion, '3.1.20');
    assert.equal(existsSync(join(pluginsDir, 'perm-good-plugin')), true);
  });
});

test('index permission declarations: inspect, preview, apply and inbox validation', async () => {
  const zips = {
    match: buildPluginZip({ name: 'decl-match', version: '1.0.0', extraFiles: { 'miniapp/miniapp.json': JSON.stringify({ permissions: { device: ['camera'] } }) } }),
    legacy: buildPluginZip({ name: 'decl-legacy', version: '1.0.0', extraFiles: { 'miniapp/miniapp.json': JSON.stringify({ agentAccess: ['session.run'] }) } }),
    mismatch: buildPluginZip({ name: 'decl-mismatch', version: '1.0.0', extraFiles: { 'miniapp/miniapp.json': JSON.stringify({ permissions: { device: ['camera'] } }) } }),
    none: buildPluginZip({ name: 'decl-none', version: '1.0.0' }),
    malformed: buildPluginZip({ name: 'decl-malformed', version: '1.0.0', extraFiles: { 'miniapp/miniapp.json': JSON.stringify({ permissions: { device: 'camera' } }) } }),
    override: buildPluginZip({ name: 'decl-override', version: '1.0.0', extraFiles: { 'miniapp/miniapp.json': JSON.stringify({ permissions: { device: ['microphone'] } }) } }),
  };
  for (const [key, buffer] of Object.entries(zips)) routeBuffer('/phase3/decl-' + key + '.zip', buffer, 'application/zip');

  await withIsolatedMarket(async ({ call, dataDir, pluginsDir, httpBase }) => {
    const rel = (key) => ({ download_url: httpBase + '/phase3/decl-' + key + '.zip', sha256: sha256Hex(zips[key]), size: zips[key].length });
    routeJson('/phase3/decl-index.json', {
      schema_version: '1',
      source_info: { name: '声明校验源', author: 'tester' },
      plugins: {
        'decl-match': { display_name: 'Match', desc: 'matching declaration', categories: ['Tools'], permissions: { device: ['camera'] }, releases: { '1.0.0': rel('match') } },
        'decl-legacy': { display_name: 'Legacy', desc: 'legacy equivalent', categories: ['Tools'], permissions: { agent: ['run'] }, releases: { '1.0.0': rel('legacy') } },
        'decl-mismatch': { display_name: 'Mismatch', desc: 'declared differs', categories: ['Tools'], permissions: { device: ['microphone'] }, releases: { '1.0.0': rel('mismatch') } },
        'decl-none': { display_name: 'None', desc: 'undeclared', categories: ['Tools'], releases: { '1.0.0': rel('none') } },
        'decl-malformed': { display_name: 'Malformed', desc: 'malformed package', categories: ['Tools'], permissions: { device: ['camera'] }, releases: { '1.0.0': rel('malformed') } },
        'decl-override': { display_name: 'Override', desc: 'release override', categories: ['Tools'], permissions: { device: ['camera'] }, releases: { '1.0.0': { ...rel('override'), permissions: { device: ['microphone'] } } } },
      },
    });
    const added = await call('POST', '/api/sources', { url: httpBase + '/phase3/decl-index.json' });
    assert.equal(added.status, 200, JSON.stringify(added.body));
    const sourceId = added.body.source.id;

    // Inspect never fails on a mismatch: it reports the declaration and the comparison.
    const matchInspect = await call('POST', '/api/package/inspect', { sourceId, name: 'decl-match', version: '1.0.0' });
    assert.equal(matchInspect.status, 200, JSON.stringify(matchInspect.body));
    assert.deepEqual(matchInspect.body.declaredPermissions, ['device:camera']);
    assert.equal(matchInspect.body.permissionsMatch, true);
    assert.equal(matchInspect.body.warnings.some((warning) => String(warning) === 'permissions-mismatch'), false);

    const legacyInspect = await call('POST', '/api/package/inspect', { sourceId, name: 'decl-legacy', version: '1.0.0' });
    assert.equal(legacyInspect.body.permissionsMatch, true, 'legacy *Access fields normalise to the same ids');
    assert.deepEqual(legacyInspect.body.declaredPermissions, ['agent:run']);

    const mismatchInspect = await call('POST', '/api/package/inspect', { sourceId, name: 'decl-mismatch', version: '1.0.0' });
    assert.equal(mismatchInspect.status, 200, JSON.stringify(mismatchInspect.body));
    assert.deepEqual(mismatchInspect.body.declaredPermissions, ['device:microphone']);
    assert.equal(mismatchInspect.body.permissionsMatch, false);
    assert.ok(mismatchInspect.body.warnings.includes('permissions-mismatch'));

    const noneInspect = await call('POST', '/api/package/inspect', { sourceId, name: 'decl-none', version: '1.0.0' });
    assert.equal(noneInspect.body.declaredPermissions, null);
    assert.equal(noneInspect.body.permissionsMatch, null);

    const overrideInspect = await call('POST', '/api/package/inspect', { sourceId, name: 'decl-override', version: '1.0.0' });
    assert.equal(overrideInspect.body.permissionsMatch, true);
    assert.deepEqual(overrideInspect.body.declaredPermissions, ['device:microphone'], 'the release declaration is used for validation');

    // A mismatching declaration is rejected before any preview token or directory exists.
    const mismatchPreview = await call('POST', '/api/install/preview', { sourceId, name: 'decl-mismatch', version: '1.0.0' });
    assert.equal(mismatchPreview.status, 400, JSON.stringify(mismatchPreview.body));
    assert.equal(mismatchPreview.body.error.code, 'permissions-mismatch');
    assert.equal(mismatchPreview.body.previewToken, undefined);
    assert.deepEqual((await readdir(dataDir)).filter((entry) => entry.startsWith('install-preview-')), []);
    assert.equal(existsSync(join(pluginsDir, 'decl-mismatch')), false);

    // Inbox mode applies the same rule and writes nothing on failure.
    const mismatchInbox = await call('POST', '/api/install', { sourceId, name: 'decl-mismatch', version: '1.0.0' });
    assert.equal(mismatchInbox.status, 400, JSON.stringify(mismatchInbox.body));
    assert.equal(mismatchInbox.body.error.code, 'permissions-mismatch');
    assert.deepEqual((await readdir(join(dataDir, 'inbox'))).filter((entry) => entry.startsWith('decl-mismatch')), []);

    // A matching declaration previews and applies with the public fields.
    const matchPreview = await call('POST', '/api/install/preview', { sourceId, name: 'decl-match', version: '1.0.0' });
    assert.equal(matchPreview.status, 200, JSON.stringify(matchPreview.body));
    assert.deepEqual(matchPreview.body.declaredPermissions, ['device:camera']);
    assert.equal(matchPreview.body.permissionsMatch, true);
    const matchApply = await call('POST', '/api/install', { previewToken: matchPreview.body.previewToken, confirm: 'decl-match', mode: 'direct' });
    assert.equal(matchApply.status, 200, JSON.stringify(matchApply.body));
    assert.equal(matchApply.body.permissionsMatch, true);
    assert.deepEqual(matchApply.body.declaredPermissions, ['device:camera']);

    // Undeclared sources keep the old behaviour and report null fields.
    const nonePreview = await call('POST', '/api/install/preview', { sourceId, name: 'decl-none', version: '1.0.0' });
    assert.equal(nonePreview.status, 200, JSON.stringify(nonePreview.body));
    assert.equal(nonePreview.body.declaredPermissions, null);
    assert.equal(nonePreview.body.permissionsMatch, null);

    // Malformed package permissions still win over the declaration check.
    const malformedPreview = await call('POST', '/api/install/preview', { sourceId, name: 'decl-malformed', version: '1.0.0' });
    assert.equal(malformedPreview.status, 400, JSON.stringify(malformedPreview.body));
    assert.equal(malformedPreview.body.error.code, 'invalid-permissions');
  });
});

test('github repo sources: commit pinning, token scoping, fallback and credentialed redirect refusal', async () => {
  const pinnedSha = 'a'.repeat(40);
  const hexSha = 'b'.repeat(40);
  const pinnedZip = buildRepoArchive({ wrapper: 'pinned-HEAD', pluginName: 'pinned-plugin', version: '1.0.0' });
  const hexZip = buildRepoArchive({ wrapper: 'hex-HEAD', pluginName: 'hex-plugin', version: '1.0.0' });
  const fallbackZip = buildRepoArchive({ wrapper: 'fallback-HEAD', pluginName: 'fallback-plugin', version: '1.0.0' });
  codeloadArchives.set('/acme/pinned-repo/zip/' + pinnedSha, pinnedZip);
  codeloadArchives.set('/acme/hex-repo/zip/' + hexSha, hexZip);
  codeloadArchives.set('/acme/fallback-repo/zip/HEAD', fallbackZip);
  githubApiRoutes.set('/repos/acme/pinned-repo/commits/HEAD', {
    status: 200,
    body: JSON.stringify({ sha: pinnedSha.toUpperCase() }),
  });
  routeJson('/phase3/commit-index.json', {
    schema_version: '1',
    source_info: { name: 'Commit 源', author: 'tester' },
    plugins: {
      'pinned-plugin': {
        display_name: 'Pinned',
        desc: 'pins HEAD',
        categories: ['Tools'],
        releases: { '1.0.0': { download_url: 'https://github.com/acme/pinned-repo' } },
      },
      'hex-plugin': {
        display_name: 'Hex',
        desc: 'already a commit',
        categories: ['Tools'],
        releases: { '1.0.0': { download_url: 'https://github.com/acme/hex-repo/tree/' + hexSha } },
      },
      'fallback-plugin': {
        display_name: 'Fallback',
        desc: 'commit lookup fails',
        categories: ['Tools'],
        releases: { '1.0.0': { download_url: 'https://github.com/acme/fallback-repo' } },
      },
    },
  });

  await withIsolatedMarket(async ({ call, pluginsDir, httpBase }) => {
    const settings = await call('POST', '/api/settings', { githubProxyUrls: [], githubToken: 'commit-secret-token' });
    assert.equal(settings.status, 200, JSON.stringify(settings.body));
    const added = await call('POST', '/api/sources', { url: httpBase + '/phase3/commit-index.json' });
    assert.equal(added.status, 200, JSON.stringify(added.body));
    const sourceId = added.body.source.id;

    const apiBefore = githubApiRequests.length;
    const pinnedPreview = await call('POST', '/api/install/preview', { sourceId, name: 'pinned-plugin', version: '1.0.0' });
    assert.equal(pinnedPreview.status, 200, JSON.stringify(pinnedPreview.body));
    assert.equal(pinnedPreview.body.sourceCommit, pinnedSha);
    const pinnedApi = githubApiRequests.slice(apiBefore).find((entry) => entry.pathname === '/repos/acme/pinned-repo/commits/HEAD');
    assert.ok(pinnedApi, 'commit API was called for a branch ref');
    assert.equal(pinnedApi.headers.authorization, 'Bearer commit-secret-token', 'token is sent to api.github.com');
    const pinnedCodeload = codeloadRequests.find((entry) => entry.pathname === '/acme/pinned-repo/zip/' + pinnedSha);
    assert.ok(pinnedCodeload, 'archive URL follows the resolved commit');
    assert.equal(hasAuthorization(pinnedCodeload.headers), false, 'codeload never receives the token');

    const pinnedApplied = await call('POST', '/api/install', {
      previewToken: pinnedPreview.body.previewToken,
      confirm: 'pinned-plugin',
      mode: 'direct',
    });
    assert.equal(pinnedApplied.status, 200, JSON.stringify(pinnedApplied.body));
    assert.equal(pinnedApplied.body.sourceCommit, pinnedSha);
    assert.equal(pinnedApplied.body.marker.sourceCommit, pinnedSha);
    const marker = JSON.parse(await readFile(join(pluginsDir, 'pinned-plugin', '.minimax-plugin-marketplace.json'), 'utf8'));
    assert.equal(marker.sourceCommit, pinnedSha);

    const hexApiBefore = githubApiRequests.filter((entry) => entry.pathname.includes('/repos/acme/hex-repo/')).length;
    const hexPreview = await call('POST', '/api/install/preview', { sourceId, name: 'hex-plugin', version: '1.0.0' });
    assert.equal(hexPreview.status, 200, JSON.stringify(hexPreview.body));
    assert.equal(hexPreview.body.sourceCommit, hexSha);
    assert.equal(
      githubApiRequests.filter((entry) => entry.pathname.includes('/repos/acme/hex-repo/')).length,
      hexApiBefore,
      'a 40-hex ref never calls the commits API',
    );
    assert.ok(codeloadRequests.some((entry) => entry.pathname === '/acme/hex-repo/zip/' + hexSha));

    const fallbackPreview = await call('POST', '/api/install/preview', { sourceId, name: 'fallback-plugin', version: '1.0.0' });
    assert.equal(fallbackPreview.status, 200, JSON.stringify(fallbackPreview.body));
    assert.equal(fallbackPreview.body.sourceCommit, null, 'API failure silently falls back to the branch archive');
    assert.ok(codeloadRequests.some((entry) => entry.pathname === '/acme/fallback-repo/zip/HEAD'));

    routes.set('/phase3/redirect', (req, res) => {
      res.writeHead(302, { location: '/source/minimax-plugin-bazaar.json' });
      res.end();
    });
    await assert.rejects(
      () => safeFetch(httpBase + '/phase3/redirect', { headers: { authorization: 'Bearer secret' } }),
      (err) => err.code === 'fetch-failed' && /重定向/.test(err.message),
    );
    const followed = await safeFetch(httpBase + '/phase3/redirect');
    assert.equal(followed.status, 200);
    await followed.body?.cancel?.().catch(() => {});
  });
});

test('catalog permission filters: index declarations, release override and installed fallback', async () => {
  const repoLink = (sub) => 'https://github.com/acme/perm-repo/tree/main/plugins/' + sub;
  const entry = (display, desc, extra, releases) => ({
    display_name: display,
    desc,
    categories: ['Tools'],
    ...extra,
    releases,
  });
  const indexDoc = {
    schema_version: '1',
    source_info: { name: '权限筛选源', author: 'tester' },
    plugins: {
      'perm-has': entry('Perm Has', 'declares permissions', { permissions: { agent: ['run'], device: ['camera'] } }, {
        '1.0.0': { download_url: repoLink('perm-has') },
      }),
      'perm-zero': entry('Perm Zero', 'empty declaration', { permissions: {} }, {
        '1.0.0': { download_url: repoLink('perm-zero') },
      }),
      'perm-empty-domain': entry('Perm Empty Domain', 'empty domain array', { permissions: { device: [] } }, {
        '1.0.0': { download_url: repoLink('perm-empty-domain') },
      }),
      'perm-undeclared': entry('Perm Undeclared', 'no declaration', {}, {
        '1.0.0': { download_url: repoLink('perm-undeclared') },
      }),
      'perm-override': entry('Perm Override', 'release overrides the plugin default', { permissions: { device: ['microphone'] } }, {
        '0.9.0': { download_url: repoLink('perm-override') },
        '1.0.0': { download_url: repoLink('perm-override'), permissions: { host: ['navigation.read'] } },
      }),
    },
  };
  routeJson('/phase3/permission-index.json', indexDoc);

  await withIsolatedMarket(async ({ call, httpBase }) => {
    await call('POST', '/api/sources/builtin-repo-list/enable', { enabled: false });
    const rawBefore = githubRawRequests.length;
    const added = await call('POST', '/api/sources', { url: httpBase + '/phase3/permission-index.json' });
    assert.equal(added.status, 200, JSON.stringify(added.body));

    const base = await call('GET', '/api/catalog');
    assert.equal(base.status, 200, JSON.stringify(base.body));
    assert.equal(base.body.items.length, 5);
    for (const item of base.body.items) {
      assert.equal(Object.prototype.hasOwnProperty.call(item, 'permissionsAudit'), false, 'no permission fields by default');
    }

    const has = await call('GET', '/api/catalog?permission=has');
    assert.deepEqual(has.body.items.map((item) => item.name).sort(), ['perm-has', 'perm-override']);
    const hasItem = has.body.items.find((item) => item.name === 'perm-has');
    assert.equal(hasItem.permissionsFrom, 'index');
    assert.equal(hasItem.minHostVersion, '3.1.20');
    assert.deepEqual(hasItem.permissionsAudit.permissions.map((p) => p.id).sort(), ['agent:run', 'device:camera']);
    const overridden = has.body.items.find((item) => item.name === 'perm-override');
    assert.deepEqual(overridden.permissionsAudit.permissions.map((p) => p.id), ['host:navigation.read'], 'the latest release declaration overrides the plugin default');

    const zero = await call('GET', '/api/catalog?permission=zero');
    assert.deepEqual(zero.body.items.map((item) => item.name).sort(), ['perm-empty-domain', 'perm-zero']);
    for (const item of zero.body.items) {
      assert.deepEqual(item.permissionsAudit.permissions, []);
      assert.equal(item.permissionsAudit.permissionsKnown, true);
      assert.equal(item.permissionsFrom, 'index');
      assert.equal(item.minHostVersion, '3.1.20');
    }

    const unknown = await call('GET', '/api/catalog?permission=unknown');
    assert.deepEqual(unknown.body.items.map((item) => item.name), ['perm-undeclared']);
    assert.equal(unknown.body.items[0].permissionsAudit, null);
    assert.equal(unknown.body.items[0].permissionsFrom, null);

    const forced = await call('GET', '/api/catalog?permission=all&withPermissions=1');
    assert.equal(forced.body.items.length, 5);
    for (const item of forced.body.items) {
      assert.equal(Object.prototype.hasOwnProperty.call(item, 'permissionsAudit'), true);
      assert.equal(Object.prototype.hasOwnProperty.call(item, 'minHostVersion'), true);
      assert.equal(Object.prototype.hasOwnProperty.call(item, 'permissionsFrom'), true);
    }

    assert.equal(githubRawRequests.length, rawBefore, 'permission filtering never fetches raw manifests');

    const invalid = await call('GET', '/api/catalog?permission=bogus');
    assert.equal(invalid.status, 400);
    assert.equal(invalid.body.error.code, 'invalid-request');

    // A new latest release carries its own declaration, so the filter result changes after a refresh.
    const bumped = JSON.parse(JSON.stringify(indexDoc));
    bumped.plugins['perm-has'].releases['1.1.0'] = { download_url: repoLink('perm-has'), permissions: { device: ['camera'] } };
    routeJson('/phase3/permission-index.json', bumped);
    const refreshed = await call('GET', '/api/catalog?mode=refresh&permission=has');
    assert.equal(refreshed.status, 200, JSON.stringify(refreshed.body));
    const hasAfter = refreshed.body.items.find((item) => item.name === 'perm-has');
    assert.deepEqual(hasAfter.permissionsAudit.permissions.map((p) => p.id), ['device:camera']);

    // Installed fallback: an entry without any declaration uses the local audit of what is installed.
    const installedZip = buildPluginZip({
      name: 'perm-installed',
      version: '1.0.0',
      extraFiles: { 'miniapp/miniapp.json': JSON.stringify({ permissions: { device: ['camera'] } }) },
    });
    routeBuffer('/phase3/perm-installed.zip', installedZip, 'application/zip');
    routeJson('/phase3/perm-installed-index.json', {
      schema_version: '1',
      source_info: { name: '已安装回退源', author: 'tester' },
      plugins: {
        'perm-installed': {
          display_name: 'Perm Installed',
          desc: 'local audit fallback',
          categories: ['Tools'],
          releases: { '1.0.0': { download_url: httpBase + '/phase3/perm-installed.zip', sha256: sha256Hex(installedZip), size: installedZip.length } },
        },
      },
    });
    const installSource = await call('POST', '/api/sources', { url: httpBase + '/phase3/perm-installed-index.json' });
    const installSourceId = installSource.body.source.id;
    const preview = await call('POST', '/api/install/preview', { sourceId: installSourceId, name: 'perm-installed', version: '1.0.0' });
    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    const applied = await call('POST', '/api/install', { previewToken: preview.body.previewToken, confirm: 'perm-installed', mode: 'direct' });
    assert.equal(applied.status, 200, JSON.stringify(applied.body));

    const withInstalled = await call('GET', '/api/catalog?permission=has');
    const installedItem = withInstalled.body.items.find((item) => item.name === 'perm-installed');
    assert.ok(installedItem, 'the installed plugin appears in the has filter');
    assert.equal(installedItem.permissionsFrom, 'installed');
    assert.equal(installedItem.permissionsAudit.permissionsKnown, true);
    assert.equal(installedItem.permissionsAudit.permissions.length, 1);
  });
});

test('catalog modes: cacheOnly, sync, refresh, snapshot revisions and stale warnings', async () => {
  const counts = {};
  const indexPath = '/phase3/catalog-index.json';
  const baseIndex = {
    schema_version: '1',
    source_info: { name: '目录源', author: 'tester' },
    plugins: {
      'catalog-plugin': {
        display_name: 'Catalog Plugin',
        desc: 'catalog fixture',
        categories: ['Tools'],
        releases: { '1.0.0': { download_url: 'http://example.invalid/catalog.zip', sha256: 'a'.repeat(64) } },
      },
    },
  };
  routeJson(indexPath, baseIndex);
  countRouteFetch(indexPath, counts);

  await withIsolatedMarket(async ({ call }) => {
    // 内置订阅源从未拉取 → cache_expired（此时还没有其他源）。
    const initial = await call('GET', '/api/catalog');
    assert.equal(initial.status, 200, JSON.stringify(initial.body));
    assert.equal(initial.body.staleWarning, 'cache_expired');
    assert.equal(initial.body.fromCache, true);
    assert.equal(initial.body.total, 0);

    const disabledBuiltin = await call('POST', '/api/sources/builtin-repo-list/enable', { enabled: false });
    assert.equal(disabledBuiltin.status, 200, JSON.stringify(disabledBuiltin.body));

    const empty = await call('GET', '/api/catalog');
    assert.equal(empty.body.staleWarning, null, 'no enabled sources means nothing is stale');
    assert.equal(empty.body.snapshotRevision, (await call('GET', '/api/catalog')).body.snapshotRevision, 'empty snapshot is stable');

    const added = await call('POST', '/api/sources', { url: state.httpBase + indexPath });
    assert.equal(added.status, 200, JSON.stringify(added.body));
    const sourceId = added.body.source.id;
    const fetchesAfterAdd = counts[indexPath];
    assert.ok(fetchesAfterAdd >= 1);

    const cached = await call('GET', '/api/catalog');
    assert.equal(cached.status, 200, JSON.stringify(cached.body));
    assert.equal(cached.body.fromCache, true);
    assert.equal(cached.body.total, 1);
    assert.equal(cached.body.staleWarning, null);
    assert.equal(cached.body.items[0].name, 'catalog-plugin');
    assert.equal(counts[indexPath], fetchesAfterAdd, 'cacheOnly never hits the network');
    const cachedAgain = await call('GET', '/api/catalog?mode=cacheOnly');
    assert.equal(cachedAgain.body.snapshotRevision, cached.body.snapshotRevision, 'snapshot is stable while the cache is unchanged');

    const invalidMode = await call('GET', '/api/catalog?mode=bogus');
    assert.equal(invalidMode.status, 400);
    assert.equal(invalidMode.body.error.code, 'invalid-request');

    const freshSync = await call('GET', '/api/catalog?mode=sync');
    assert.equal(freshSync.status, 200);
    assert.equal(freshSync.body.fromCache, true, 'fresh source is not refreshed by sync');
    assert.equal(counts[indexPath], fetchesAfterAdd);

    const refreshed = await call('GET', '/api/catalog?mode=refresh');
    assert.equal(refreshed.status, 200, JSON.stringify(refreshed.body));
    assert.equal(refreshed.body.fromCache, false);
    assert.ok(counts[indexPath] > fetchesAfterAdd, 'refresh forces a remote fetch');

    // 源刷新失败：旧缓存仍参与聚合，staleWarning 反映错误。
    routes.set(indexPath, (req, res) => {
      res.writeHead(500, { 'content-type': 'text/plain' });
      res.end('boom');
    });
    const failedRefresh = await call('POST', '/api/sources/' + encodeURIComponent(sourceId) + '/refresh');
    assert.equal(failedRefresh.status, 200, JSON.stringify(failedRefresh.body));
    assert.ok(failedRefresh.body.source.error);
    const stale = await call('GET', '/api/catalog');
    assert.equal(stale.body.staleWarning, 'remote_fetch_failed');
    assert.equal(stale.body.total, 1, 'old index cache is kept after a failed refresh');

    // sync 会尝试刷新出错的源；恢复后错误清除。
    routeJson(indexPath, baseIndex);
    const synced = await call('GET', '/api/catalog?mode=sync');
    assert.equal(synced.status, 200, JSON.stringify(synced.body));
    assert.equal(synced.body.staleWarning, null);

    // 内容变化后快照修订号变化。
    const beforeChange = synced.body.snapshotRevision;
    const changedIndex = JSON.parse(JSON.stringify(baseIndex));
    changedIndex.plugins['catalog-plugin'].releases['1.1.0'] = { ...changedIndex.plugins['catalog-plugin'].releases['1.0.0'] };
    routeJson(indexPath, changedIndex);
    const afterChange = await call('GET', '/api/catalog?mode=refresh');
    assert.notEqual(afterChange.body.snapshotRevision, beforeChange);
    const detail = await call('GET', '/api/plugin/' + encodeURIComponent(sourceId) + '/catalog-plugin');
    assert.equal(detail.status, 200, JSON.stringify(detail.body));
    assert.ok(detail.body.sourceRevision);
    assert.equal(detail.body.snapshotRevision, afterChange.body.snapshotRevision);
  });
});
