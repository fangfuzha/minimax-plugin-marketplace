import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { PACKAGE_ID } from '../../minimax-plugin-marketplace/miniapp/node/lib/about.mjs';
import { start } from '../../minimax-plugin-marketplace/miniapp/node/server.mjs';
import { buildPluginZip, sha256Hex } from '../helpers.mjs';
import { state } from '../fixtures/marketplace-server.mjs';
import { githubApiRoutes, routeBuffer, routeJson, routes } from '../fixtures/http.mjs';

function releaseDoc({ tag = 'v1.1.0', assets = [], draft = false, prerelease = false } = {}) {
  return { tag_name: tag, name: tag, draft, prerelease, assets };
}

function zipAsset(name, url, extra = {}) {
  return { name, browser_download_url: url, ...extra };
}

function checksumAsset(name, url) {
  return { name, browser_download_url: url };
}

test('self-update: release zip check, apply, github link, sync integration and dispose', async (t) => {
  const tempRoot = await mkdtemp(join(tmpdir(), 'marketplace-self-test-'));
  const pluginRoot = join(tempRoot, 'plugin-root');
  const dataDir = join(tempRoot, 'data');
  const pluginsDir = join(tempRoot, 'plugins');
  // 安装目录 = 宿主真实安装位置；pluginRoot = 宿主复制出的临时运行副本（进程 cwd）。
  const installRoot = join(pluginsDir, PACKAGE_ID);
  await mkdir(pluginsDir, { recursive: true });
  const initialManifest = {
    schemaVersion: 1,
    name: PACKAGE_ID,
    displayName: '插件市场',
    version: '1.0.0',
    description: 'self update fixture',
    author: 'tester',
    icon: 'icon.png',
    category: 'Tools',
    exampleQueries: ['q'],
    apps: [],
    mcpServers: [],
    skills: [],
    hooks: [],
  };
  for (const root of [installRoot, pluginRoot]) {
    await mkdir(join(root, '.minimax-plugin'), { recursive: true });
    await mkdir(join(root, 'miniapp', 'client'), { recursive: true });
    await writeFile(join(root, '.minimax-plugin', 'plugin.json'), JSON.stringify(initialManifest, null, 2));
    await writeFile(join(root, 'miniapp', 'client', 'index.html'), '<!doctype html><main>self-update-client</main>');
    await writeFile(join(root, 'OLD.txt'), 'old-version-marker');
  }
  // 显式禁用默认 GitHub 加速源：本套件自行启动服务，GitHub 请求由测试夹具拦截。
  await mkdir(dataDir, { recursive: true });
  await writeFile(
    join(dataDir, 'settings.json'),
    JSON.stringify({ schemaVersion: 1, githubProxyUrls: [], githubProxyUrlsCustomized: true }),
    'utf8',
  );

  const abort = new AbortController();
  const prevPluginsEnv = process.env.MARKETPLACE_PLUGINS_DIR;
  process.env.MARKETPLACE_PLUGINS_DIR = pluginsDir;
  let started = null;
  let selfUpdateUrl = null;
  try {
    started = await start({
      pluginRoot,
      dataDir,
      listen: { host: '127.0.0.1', port: 0 },
      signal: abort.signal,
      allowPrivateNetwork: true,
      logger: { info() {}, warn() {} },
      openExternal: async () => ({ ok: true }),
      // 生产固定为官方仓库；测试用可变 provider 指向本地 fixture（不经设置 API）。
      resolveSelfUpdateUrl: () => selfUpdateUrl,
    });
  } finally {
    if (prevPluginsEnv === undefined) delete process.env.MARKETPLACE_PLUGINS_DIR;
    else process.env.MARKETPLACE_PLUGINS_DIR = prevPluginsEnv;
  }
  const base = 'http://127.0.0.1:' + started.port;
  const call = async (method, path, body) => {
    const init = { method };
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(String(method).toUpperCase())) {
      init.headers = { 'x-requested-with': 'minimax-plugin-marketplace' };
    }
    if (body !== undefined) {
      init.headers = { ...(init.headers ?? {}), 'content-type': 'application/json' };
      init.body = JSON.stringify(body);
    }
    const response = await fetch(base + path, init);
    const text = await response.text();
    let parsed = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = { raw: text };
    }
    return { status: response.status, body: parsed };
  };
  const setSettings = async (patch = {}) => {
    const { selfUpdateUrl: injectedUrl, ...rest } = patch;
    if (injectedUrl !== undefined) selfUpdateUrl = injectedUrl;
    const res = await call('POST', '/api/settings', {
      githubProxyUrls: [],
      githubTokenClear: true,
      autoCleanDownloads: false,
      autoSyncIntervalMinutes: 0,
      autoUpdateInstalled: false,
      selfUpdateEnabled: false,
      ...rest,
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return res.body;
  };
  const manifestVersion = async () =>
    JSON.parse(await readFile(join(installRoot, '.minimax-plugin', 'plugin.json'), 'utf8')).version;
  const runtimeManifestVersion = async () =>
    JSON.parse(await readFile(join(pluginRoot, '.minimax-plugin', 'plugin.json'), 'utf8')).version;
  const stagingResidue = async () => {
    const parentEntries = (await readdir(dirname(installRoot))).filter((entry) => entry.startsWith('.marketplace-self-staging-'));
    let tmpEntries = [];
    try {
      tmpEntries = (await readdir(join(dataDir, 'tmp'))).filter((entry) => entry.startsWith('self-update-'));
    } catch {
      tmpEntries = [];
    }
    return [...parentEntries, ...tmpEntries];
  };
  const trashSelfDirs = async () => {
    try {
      return (await readdir(join(dataDir, 'trash'))).filter((entry) => entry.startsWith('marketplace-self-'));
    } catch {
      return [];
    }
  };

  const httpBase = state.httpBase;
  const zip110 = buildPluginZip({ name: PACKAGE_ID, version: '1.1.0' });
  const sha110 = sha256Hex(zip110);
  const zip100 = buildPluginZip({ name: PACKAGE_ID, version: '1.0.0' });
  const sha100 = sha256Hex(zip100);
  const zip120 = buildPluginZip({ name: PACKAGE_ID, version: '1.2.0' });
  const sha120 = sha256Hex(zip120);
  const zip130 = buildPluginZip({ name: PACKAGE_ID, version: '1.3.0' });
  const sha130 = sha256Hex(zip130);
  routeBuffer('/self/packages/self-1.1.0.zip', zip110, 'application/zip');
  routeBuffer('/self/packages/self-1.0.0.zip', zip100, 'application/zip');
  routeBuffer('/self/packages/self-1.2.0.zip', zip120, 'application/zip');
  routeBuffer('/self/packages/self-1.3.0.zip', zip130, 'application/zip');
  routeBuffer('/self/checksums/self-1.1.0.zip.sha256', Buffer.from(sha110 + '  ' + PACKAGE_ID + '-1.1.0.zip\n'), 'text/plain');
  routeBuffer('/self/checksums/self-1.0.0.zip.sha256', Buffer.from(sha100 + '  ' + PACKAGE_ID + '-1.0.0.zip\n'), 'text/plain');
  routeBuffer(
    '/self/checksums/SHA256SUMS.txt',
    Buffer.from(['0000000000000000000000000000000000000000000000000000000000000000  unrelated.zip', sha110 + '  ' + PACKAGE_ID + '-1.1.0.zip'].join('\n') + '\n'),
    'text/plain',
  );
  routeBuffer('/self/checksums/bad.txt', Buffer.from('not a checksum\n'), 'text/plain');
  routeBuffer('/self/checksums/badsha.sha256', Buffer.from('0'.repeat(64) + '  ' + PACKAGE_ID + '-1.1.0.zip\n'), 'text/plain');

  routeJson(
    '/self/releases/1.1.json',
    releaseDoc({
      tag: 'v9.9.9',
      assets: [
        zipAsset(PACKAGE_ID + '-1.1.0.zip', httpBase + '/self/packages/self-1.1.0.zip', { size: zip110.length }),
        checksumAsset(PACKAGE_ID + '-1.1.0.zip.sha256', httpBase + '/self/checksums/self-1.1.0.zip.sha256'),
      ],
    }),
  );
  routeJson(
    '/self/releases/1.0.json',
    releaseDoc({
      tag: 'v1.0.0',
      assets: [
        zipAsset(PACKAGE_ID + '-1.0.0.zip', httpBase + '/self/packages/self-1.0.0.zip'),
        checksumAsset(PACKAGE_ID + '-1.0.0.zip.sha256', httpBase + '/self/checksums/self-1.0.0.zip.sha256'),
      ],
    }),
  );
  routeJson(
    '/self/releases/sums.json',
    releaseDoc({
      tag: 'v1.1.0',
      assets: [
        zipAsset(PACKAGE_ID + '-1.1.0.zip', httpBase + '/self/packages/self-1.1.0.zip'),
        checksumAsset('SHA256SUMS.txt', httpBase + '/self/checksums/SHA256SUMS.txt'),
      ],
    }),
  );
  routeJson(
    '/self/releases/badsha.json',
    releaseDoc({
      assets: [
        zipAsset(PACKAGE_ID + '-1.1.0.zip', httpBase + '/self/packages/self-1.1.0.zip'),
        checksumAsset(PACKAGE_ID + '-1.1.0.zip.sha256', httpBase + '/self/checksums/badsha.sha256'),
      ],
    }),
  );
  routeJson(
    '/self/releases/no-checksum.json',
    releaseDoc({ assets: [zipAsset(PACKAGE_ID + '-1.1.0.zip', httpBase + '/self/packages/self-1.1.0.zip')] }),
  );
  routeJson(
    '/self/releases/bad-checksum.json',
    releaseDoc({
      assets: [
        zipAsset(PACKAGE_ID + '-1.1.0.zip', httpBase + '/self/packages/self-1.1.0.zip'),
        checksumAsset(PACKAGE_ID + '-1.1.0.zip.sha256', httpBase + '/self/checksums/bad.txt'),
      ],
    }),
  );
  routeJson('/self/releases/no-zip.json', releaseDoc({ assets: [checksumAsset('notes.txt', httpBase + '/self/checksums/SHA256SUMS.txt')] }));
  routeJson('/self/releases/draft.json', releaseDoc({ draft: true, assets: [zipAsset(PACKAGE_ID + '-1.1.0.zip', httpBase + '/self/packages/self-1.1.0.zip')] }));
  routeBuffer('/self/releases/invalid.json', Buffer.from('{ broken json', 'utf8'), 'application/json; charset=utf-8');

  const badManifestZip = buildPluginZip({ name: PACKAGE_ID, version: '1.1.0', remove: ['.minimax-plugin/plugin.json'] });
  routeBuffer('/self/packages/no-manifest.zip', badManifestZip, 'application/zip');
  // 用 digest 提供校验，聚焦 manifest 缺失。
  routeJson(
    '/self/releases/no-manifest.json',
    releaseDoc({
      assets: [
        zipAsset(PACKAGE_ID + '-1.1.0.zip', httpBase + '/self/packages/no-manifest.zip', {
          digest: 'sha256:' + sha256Hex(badManifestZip),
        }),
      ],
    }),
  );
  const wrongNameZip = buildPluginZip({ name: 'other-plugin', version: '1.1.0' });
  routeBuffer('/self/packages/wrong-name.zip', wrongNameZip, 'application/zip');
  routeJson(
    '/self/releases/wrong-name.json',
    releaseDoc({
      assets: [zipAsset('other-plugin-1.1.0.zip', httpBase + '/self/packages/wrong-name.zip', { digest: 'sha256:' + sha256Hex(wrongNameZip) })],
    }),
  );
  const badVersionZip = buildPluginZip({ name: PACKAGE_ID, version: 'not-semver' });
  routeBuffer('/self/packages/bad-version.zip', badVersionZip, 'application/zip');
  routeJson(
    '/self/releases/bad-version.json',
    releaseDoc({
      assets: [zipAsset(PACKAGE_ID + '-bad.zip', httpBase + '/self/packages/bad-version.zip', { digest: 'sha256:' + sha256Hex(badVersionZip) })],
    }),
  );

  // 默认地址为本地 404，确保测试不访问真实网络。
  selfUpdateUrl = httpBase + '/self/releases/missing.json';

  try {
    await t.test('check handles unavailable, empty, invalid and asset-less releases gracefully', async () => {
      const defaultCheck = await call('POST', '/api/self-update/check');
      assert.equal(defaultCheck.status, 200, JSON.stringify(defaultCheck.body));
      assert.equal(defaultCheck.body.ok, true);
      assert.equal(defaultCheck.body.currentVersion, '1.0.0');
      assert.equal(defaultCheck.body.latestVersion, null);
      assert.equal(defaultCheck.body.updateAvailable, false);
      assert.equal(defaultCheck.body.error.code, 'fetch-failed');

      await setSettings({ selfUpdateUrl: '' });
      const emptyUrl = await call('POST', '/api/self-update/check');
      assert.equal(emptyUrl.status, 200);
      assert.equal(emptyUrl.body.ok, true);
      assert.equal(emptyUrl.body.updateAvailable, false);
      assert.equal(emptyUrl.body.error.code, 'invalid-self-update-url');

      await setSettings({ selfUpdateUrl: httpBase + '/self/releases/invalid.json' });
      const invalid = await call('POST', '/api/self-update/check');
      assert.equal(invalid.status, 200);
      assert.equal(invalid.body.latestVersion, null);
      assert.equal(invalid.body.error.code, 'source-parse-failed');

      await setSettings({ selfUpdateUrl: httpBase + '/self/releases/no-zip.json' });
      const noZip = await call('POST', '/api/self-update/check');
      assert.equal(noZip.status, 200);
      assert.equal(noZip.body.latestVersion, null);
      assert.equal(noZip.body.error.code, 'self-plugin-not-found');

      await setSettings({ selfUpdateUrl: httpBase + '/self/releases/draft.json' });
      const draft = await call('POST', '/api/self-update/check');
      assert.equal(draft.status, 200);
      assert.equal(draft.body.latestVersion, null);
      assert.equal(draft.body.error.code, 'self-plugin-not-found');

      await setSettings({ selfUpdateUrl: httpBase + '/self/releases/no-checksum.json' });
      const noChecksum = await call('POST', '/api/self-update/check');
      assert.equal(noChecksum.status, 200);
      assert.equal(noChecksum.body.latestVersion, null);
      assert.equal(noChecksum.body.error.code, 'self-update-failed');

      await setSettings({ selfUpdateUrl: httpBase + '/self/releases/bad-checksum.json' });
      const badChecksum = await call('POST', '/api/self-update/check');
      assert.equal(badChecksum.status, 200);
      assert.equal(badChecksum.body.latestVersion, null);
      assert.equal(badChecksum.body.error.code, 'self-update-failed');

      await setSettings({ selfUpdateUrl: httpBase + '/self/releases/no-manifest.json' });
      const noManifest = await call('POST', '/api/self-update/check');
      assert.equal(noManifest.status, 200);
      assert.equal(noManifest.body.error.code, 'missing-manifest');

      await setSettings({ selfUpdateUrl: httpBase + '/self/releases/wrong-name.json' });
      const wrongName = await call('POST', '/api/self-update/check');
      assert.equal(wrongName.status, 200);
      assert.equal(wrongName.body.error.code, 'manifest-name-mismatch');

      await setSettings({ selfUpdateUrl: httpBase + '/self/releases/bad-version.json' });
      const badVersion = await call('POST', '/api/self-update/check');
      assert.equal(badVersion.status, 200);
      assert.equal(badVersion.body.error.code, 'invalid-manifest');

      assert.equal(await manifestVersion(), '1.0.0');
    });

    await t.test('check reads the manifest version from the release zip and supports SHA256SUMS', async () => {
      await setSettings({ selfUpdateUrl: httpBase + '/self/releases/1.1.json' });
      const newer = await call('POST', '/api/self-update/check');
      assert.equal(newer.status, 200, JSON.stringify(newer.body));
      assert.deepEqual(newer.body, {
        ok: true,
        currentVersion: '1.0.0',
        latestVersion: '1.1.0',
        updateAvailable: true,
        error: null,
      });

      await setSettings({ selfUpdateUrl: httpBase + '/self/releases/sums.json' });
      const sums = await call('POST', '/api/self-update/check');
      assert.equal(sums.status, 200, JSON.stringify(sums.body));
      assert.equal(sums.body.latestVersion, '1.1.0');
      assert.equal(sums.body.updateAvailable, true);
      assert.equal(sums.body.error, null);

      await setSettings({ selfUpdateUrl: httpBase + '/self/releases/1.0.json' });
      const same = await call('POST', '/api/self-update/check');
      assert.equal(same.status, 200);
      assert.equal(same.body.latestVersion, '1.0.0');
      assert.equal(same.body.updateAvailable, false);
      assert.equal(same.body.error, null);

      const apply = await call('POST', '/api/self-update/apply');
      assert.equal(apply.status, 200);
      assert.deepEqual(apply.body, {
        ok: true,
        updated: false,
        upToDate: true,
        currentVersion: '1.0.0',
        latestVersion: '1.0.0',
      });
      assert.equal(await manifestVersion(), '1.0.0');
      assert.equal(existsSync(join(installRoot, 'OLD.txt')), true);
      assert.deepEqual(await stagingResidue(), []);

      // Periodic checks are deduplicated: only state changes produce a log entry.
      const selfUpdateLogs = async () => (await call('GET', '/api/logs?category=self-update&limit=500')).body.entries;
      const availableLogs = (entries) =>
        entries.filter(
          (entry) =>
            entry.message === 'self-update checked' &&
            entry.meta &&
            entry.meta.updateAvailable === true &&
            entry.meta.latestVersion === '1.1.0',
        ).length;
      assert.equal(availableLogs(await selfUpdateLogs()), 1, 'update-available check is logged once');
      await setSettings({ selfUpdateUrl: httpBase + '/self/releases/1.1.json' });
      await call('POST', '/api/self-update/check');
      assert.equal(availableLogs(await selfUpdateLogs()), 2, 'signature change is logged again');
      await call('POST', '/api/self-update/check');
      assert.equal(availableLogs(await selfUpdateLogs()), 2, 'identical repeated checks are not logged');
      await setSettings({ selfUpdateUrl: httpBase + '/self/releases/1.0.json' });
      await call('POST', '/api/self-update/check');
      await call('POST', '/api/self-update/check');
      assert.equal(availableLogs(await selfUpdateLogs()), 2, 'up-to-date checks are not logged');
      assert.ok(
        (await selfUpdateLogs()).some(
          (entry) => entry.message === 'self-update checked' && entry.level === 'warn' && entry.meta && entry.meta.errorCode,
        ),
        'failed checks are still logged',
      );
    });

    await t.test('apply failures leave the installed plugin and runtime copy intact and clean staging', async () => {
      await setSettings({ selfUpdateUrl: httpBase + '/self/releases/badsha.json' });
      const bad = await call('POST', '/api/self-update/apply');
      assert.equal(bad.status, 200, JSON.stringify(bad.body));
      assert.equal(bad.body.ok, false);
      assert.equal(bad.body.updated, false);
      assert.equal(bad.body.error.code, 'sha256-mismatch');
      assert.equal(await manifestVersion(), '1.0.0');
      assert.equal(await runtimeManifestVersion(), '1.0.0');
      assert.equal(existsSync(join(installRoot, 'OLD.txt')), true);
      assert.equal(existsSync(join(pluginRoot, 'OLD.txt')), true);
      assert.deepEqual(await stagingResidue(), []);

      await setSettings({ selfUpdateUrl: '' });
      const invalid = await call('POST', '/api/self-update/apply');
      assert.equal(invalid.status, 200);
      assert.equal(invalid.body.ok, false);
      assert.equal(invalid.body.error.code, 'invalid-self-update-url');
      assert.equal(await manifestVersion(), '1.0.0');
      assert.equal(await runtimeManifestVersion(), '1.0.0');
      assert.equal(existsSync(join(installRoot, 'OLD.txt')), true);
      assert.equal(existsSync(join(pluginRoot, 'OLD.txt')), true);
      assert.deepEqual(await trashSelfDirs(), []);
    });

    await t.test('apply replaces the installed plugin directory atomically from release zip and auto-cleans downloads', async () => {
      await setSettings({ selfUpdateUrl: httpBase + '/self/releases/1.1.json', autoCleanDownloads: true });
      await mkdir(join(dataDir, 'downloads'), { recursive: true });
      await writeFile(join(dataDir, 'downloads', 'pre-existing.bin'), Buffer.from('old-download'));
      const applied = await call('POST', '/api/self-update/apply');
      assert.equal(applied.status, 200, JSON.stringify(applied.body));
      assert.deepEqual(applied.body, {
        ok: true,
        updated: true,
        fromVersion: '1.0.0',
        toVersion: '1.1.0',
        restartRequired: true,
      });
      assert.equal(await manifestVersion(), '1.1.0');
      assert.equal(existsSync(join(installRoot, 'OLD.txt')), false, 'old plugin files replaced');
      assert.equal(existsSync(join(installRoot, 'icon.png')), true);
      assert.equal(await runtimeManifestVersion(), '1.0.0', 'runtime copy is left untouched');
      assert.equal(existsSync(join(pluginRoot, 'OLD.txt')), true, 'runtime copy keeps its files');
      const trashDirs = await trashSelfDirs();
      assert.equal(trashDirs.length, 1, JSON.stringify(trashDirs));
      const trashedDir = join(dataDir, 'trash', trashDirs[0]);
      assert.equal(existsSync(join(trashedDir, 'OLD.txt')), true, 'old plugin moved to trash');
      const trashedManifest = JSON.parse(await readFile(join(trashedDir, '.minimax-plugin', 'plugin.json'), 'utf8'));
      assert.equal(trashedManifest.version, '1.0.0');
      assert.deepEqual(await stagingResidue(), []);
      assert.deepEqual(await readdir(join(dataDir, 'downloads')), [], 'autoCleanDownloads empties downloads after self-update');

      const recheck = await call('POST', '/api/self-update/check');
      assert.equal(recheck.body.currentVersion, '1.1.0');
      assert.equal(recheck.body.latestVersion, '1.1.0');
      assert.equal(recheck.body.updateAvailable, false);
    });

    await t.test('GitHub repository URL resolves to the Releases API and digest checksum works', async () => {
      const apiPath = '/repos/selfup/' + PACKAGE_ID + '/releases/latest';
      githubApiRoutes.set(apiPath, {
        status: 200,
        body: JSON.stringify(
          releaseDoc({
            tag: 'v1.2.0',
            assets: [
              zipAsset(PACKAGE_ID + '-1.2.0.zip', httpBase + '/self/packages/self-1.2.0.zip', {
                digest: 'sha256:' + sha120.toUpperCase(),
              }),
            ],
          }),
        ),
      });
      await setSettings({ selfUpdateUrl: 'https://github.com/selfup/' + PACKAGE_ID, autoCleanDownloads: false });
      const checked = await call('POST', '/api/self-update/check');
      assert.equal(checked.status, 200, JSON.stringify(checked.body));
      assert.equal(checked.body.currentVersion, '1.1.0');
      assert.equal(checked.body.latestVersion, '1.2.0');
      assert.equal(checked.body.updateAvailable, true);
      assert.equal(checked.body.error, null);
      const applied = await call('POST', '/api/self-update/apply');
      assert.equal(applied.status, 200, JSON.stringify(applied.body));
      assert.deepEqual(applied.body, {
        ok: true,
        updated: true,
        fromVersion: '1.1.0',
        toVersion: '1.2.0',
        restartRequired: true,
      });
      assert.equal(await manifestVersion(), '1.2.0');
      assert.ok((await readdir(join(dataDir, 'downloads'))).length > 0, 'autoCleanDownloads=false keeps archive');
      assert.deepEqual(await stagingResidue(), []);
      assert.equal((await trashSelfDirs()).length, 2);
      githubApiRoutes.delete(apiPath);
    });

    await t.test('sync no longer self-updates and check auto-applies when enabled', async () => {
      routeBuffer('/self/checksums/self-1.3.0.zip.sha256', Buffer.from(sha130 + '  ' + PACKAGE_ID + '-1.3.0.zip\n'), 'text/plain');
      routeJson(
        '/self/releases/1.3.json',
        releaseDoc({
          tag: 'v1.3.0',
          assets: [
            zipAsset(PACKAGE_ID + '-1.3.0.zip', httpBase + '/self/packages/self-1.3.0.zip'),
            checksumAsset(PACKAGE_ID + '-1.3.0.zip.sha256', httpBase + '/self/checksums/self-1.3.0.zip.sha256'),
          ],
        }),
      );
      await setSettings({
        selfUpdateUrl: httpBase + '/self/releases/1.3.json',
        selfUpdateEnabled: true,
        autoUpdateInstalled: false,
        autoCleanDownloads: false,
      });
      // 同步只刷新源：即使开启自我更新也不再执行自我更新。
      const enabledSync = await call('POST', '/api/sync');
      assert.equal(enabledSync.status, 200, JSON.stringify(enabledSync.body));
      assert.equal(enabledSync.body.ok, true);
      assert.equal(Object.prototype.hasOwnProperty.call(enabledSync.body, 'selfUpdate'), false, 'sync no longer self-updates');
      assert.equal(await manifestVersion(), '1.2.0', 'sync leaves the installed plugin untouched');
      const stateText = await readFile(join(dataDir, 'sync-state.json'), 'utf8');
      const persisted = JSON.parse(stateText);
      assert.equal(Object.prototype.hasOwnProperty.call(persisted.lastResult, 'selfUpdate'), false);
      assert.equal(persisted.lastResult.triggeredBy, 'manual');

      // 自动更新失败：清单版本合法但更新包缺少图标，check 仍报告可用更新，autoUpdate 携带错误。
      const brokenZip = buildPluginZip({ name: PACKAGE_ID, version: '1.2.5', remove: ['icon.png'] });
      routeBuffer('/self/packages/self-1.2.5.zip', brokenZip, 'application/zip');
      routeJson(
        '/self/releases/1.2.5.json',
        releaseDoc({
          tag: 'v1.2.5',
          assets: [
            zipAsset(PACKAGE_ID + '-1.2.5.zip', httpBase + '/self/packages/self-1.2.5.zip', {
              digest: 'sha256:' + sha256Hex(brokenZip),
            }),
          ],
        }),
      );
      await setSettings({
        selfUpdateUrl: httpBase + '/self/releases/1.2.5.json',
        selfUpdateEnabled: true,
        autoUpdateInstalled: false,
        autoCleanDownloads: false,
      });
      const trashBeforeFailure = (await trashSelfDirs()).length;
      const failedCheck = await call('POST', '/api/self-update/check');
      assert.equal(failedCheck.status, 200, JSON.stringify(failedCheck.body));
      assert.equal(failedCheck.body.ok, true);
      assert.equal(failedCheck.body.error, null);
      assert.equal(failedCheck.body.updateAvailable, true);
      assert.equal(failedCheck.body.autoUpdate.ok, false);
      assert.equal(typeof failedCheck.body.autoUpdate.error.code, 'string');
      assert.equal(await manifestVersion(), '1.2.0', 'failed auto update keeps the old version');
      assert.equal((await trashSelfDirs()).length, trashBeforeFailure);

      // 自动更新成功：check 检测到新版本后立即应用并返回结果。
      await setSettings({
        selfUpdateUrl: httpBase + '/self/releases/1.3.json',
        selfUpdateEnabled: true,
        autoUpdateInstalled: false,
        autoCleanDownloads: false,
      });
      const trashBeforeSuccess = (await trashSelfDirs()).length;
      const autoCheck = await call('POST', '/api/self-update/check');
      assert.equal(autoCheck.status, 200, JSON.stringify(autoCheck.body));
      assert.equal(autoCheck.body.ok, true);
      assert.equal(autoCheck.body.currentVersion, '1.3.0');
      assert.equal(autoCheck.body.latestVersion, '1.3.0');
      assert.equal(autoCheck.body.updateAvailable, false);
      assert.equal(autoCheck.body.error, null);
      assert.equal(autoCheck.body.autoUpdate.ok, true);
      assert.equal(autoCheck.body.autoUpdate.updated, true);
      assert.equal(autoCheck.body.autoUpdate.fromVersion, '1.2.0');
      assert.equal(autoCheck.body.autoUpdate.toVersion, '1.3.0');
      assert.equal(await manifestVersion(), '1.3.0');
      assert.equal((await trashSelfDirs()).length, trashBeforeSuccess + 1, 'auto update backs up the old version');
      const selfUpdateLogs = (await call('GET', '/api/logs?category=self-update&limit=500')).body.entries;
      assert.ok(selfUpdateLogs.some((entry) => entry.message === 'self-update applied'), 'auto update is logged');

      // 已是最新：不再返回 autoUpdate。
      const recheck = await call('POST', '/api/self-update/check');
      assert.equal(recheck.status, 200);
      assert.equal(recheck.body.updateAvailable, false);
      assert.equal(recheck.body.autoUpdate, undefined);

      // 关闭自动更新，避免影响后续用例。
      await setSettings({
        selfUpdateUrl: httpBase + '/self/releases/1.3.json',
        selfUpdateEnabled: false,
        autoUpdateInstalled: false,
      });
    });

    await t.test('apply succeeds while the runtime copy is the cwd of a child process', async () => {
      const zip140 = buildPluginZip({ name: PACKAGE_ID, version: '1.4.0' });
      const sha140 = sha256Hex(zip140);
      routeBuffer('/self/packages/self-1.4.0.zip', zip140, 'application/zip');
      routeBuffer(
        '/self/checksums/self-1.4.0.zip.sha256',
        Buffer.from(sha140 + '  ' + PACKAGE_ID + '-1.4.0.zip\n'),
        'text/plain',
      );
      routeJson(
        '/self/releases/1.4.json',
        releaseDoc({
          tag: 'v1.4.0',
          assets: [
            zipAsset(PACKAGE_ID + '-1.4.0.zip', httpBase + '/self/packages/self-1.4.0.zip'),
            checksumAsset(PACKAGE_ID + '-1.4.0.zip.sha256', httpBase + '/self/checksums/self-1.4.0.zip.sha256'),
          ],
        }),
      );
      // 子进程以运行副本为 cwd：Windows 上重命名/删除该目录会 EBUSY，自我更新必须不触碰它。
      const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], {
        cwd: pluginRoot,
        stdio: 'ignore',
      });
      try {
        await new Promise((resolveDelay) => setTimeout(resolveDelay, 400));
        await setSettings({
          selfUpdateUrl: httpBase + '/self/releases/1.4.json',
          autoCleanDownloads: false,
        });
        const applied = await call('POST', '/api/self-update/apply');
        assert.equal(applied.status, 200, JSON.stringify(applied.body));
        assert.deepEqual(applied.body, {
          ok: true,
          updated: true,
          fromVersion: '1.3.0',
          toVersion: '1.4.0',
          restartRequired: true,
        });
        assert.equal(await manifestVersion(), '1.4.0');
        assert.equal(existsSync(join(installRoot, 'OLD.txt')), false);
        assert.equal(existsSync(join(installRoot, 'icon.png')), true);
        assert.equal(await runtimeManifestVersion(), '1.0.0');
        assert.equal(existsSync(join(pluginRoot, 'OLD.txt')), true);
        assert.deepEqual(await stagingResidue(), []);

        const recheck = await call('POST', '/api/self-update/check');
        assert.equal(recheck.body.currentVersion, '1.4.0');
        assert.equal(recheck.body.updateAvailable, false);

        // Concurrent applies are single-flight: while the first one is downloading, the second
        // returns a busy error without touching disk.
        const zip150 = buildPluginZip({ name: PACKAGE_ID, version: '1.5.0' });
        const sha150 = sha256Hex(zip150);
        let releaseZip = () => {};
        const zipGate = new Promise((resolveGate) => {
          releaseZip = resolveGate;
        });
        let markZipRequested = () => {};
        const zipRequested = new Promise((resolveRequested) => {
          markZipRequested = resolveRequested;
        });
        routes.set('/self/packages/self-1.5.0.zip', async (req, res) => {
          markZipRequested();
          await zipGate;
          res.writeHead(200, { 'content-type': 'application/zip', 'content-length': zip150.length });
          res.end(zip150);
        });
        routeBuffer(
          '/self/checksums/self-1.5.0.zip.sha256',
          Buffer.from(sha150 + '  ' + PACKAGE_ID + '-1.5.0.zip\n'),
          'text/plain',
        );
        routeJson(
          '/self/releases/1.5.json',
          releaseDoc({
            tag: 'v1.5.0',
            assets: [
              zipAsset(PACKAGE_ID + '-1.5.0.zip', httpBase + '/self/packages/self-1.5.0.zip'),
              checksumAsset(PACKAGE_ID + '-1.5.0.zip.sha256', httpBase + '/self/checksums/self-1.5.0.zip.sha256'),
            ],
          }),
        );
        await setSettings({ selfUpdateUrl: httpBase + '/self/releases/1.5.json', autoCleanDownloads: false });
        const trashBeforeConcurrent = (await trashSelfDirs()).length;
        const firstApply = call('POST', '/api/self-update/apply');
        let applied150;
        try {
          await zipRequested;
          const busyApply = await call('POST', '/api/self-update/apply');
          assert.equal(busyApply.status, 200, JSON.stringify(busyApply.body));
          assert.equal(busyApply.body.ok, false);
          assert.equal(busyApply.body.updated, false);
          assert.deepEqual(busyApply.body.error, {
            code: 'self-update-busy',
            message: '自我更新正在进行中',
          });
        } finally {
          releaseZip();
          applied150 = await firstApply;
        }
        assert.equal(applied150.status, 200, JSON.stringify(applied150.body));
        assert.equal(applied150.body.ok, true);
        assert.equal(applied150.body.toVersion, '1.5.0');
        assert.equal(await manifestVersion(), '1.5.0');
        assert.equal(
          (await trashSelfDirs()).length,
          trashBeforeConcurrent + 1,
          'concurrent applies create a single trash backup',
        );
        assert.deepEqual(await stagingResidue(), []);
      } finally {
        const exited = child.exitCode !== null ? Promise.resolve() : new Promise((resolveExit) => child.once('exit', resolveExit));
        child.kill();
        await Promise.race([exited, new Promise((resolveTimeout) => setTimeout(resolveTimeout, 1000))]);
      }
    });
  } finally {
    try {
      await started?.dispose();
    } catch {
      /* ignore */
    }
    abort.abort();
    await rm(tempRoot, { recursive: true, force: true }).catch(() => {});
  }
});
