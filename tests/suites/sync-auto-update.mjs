import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { MARKER_FILENAME } from '../../minimax-plugin-marketplace/miniapp/node/lib/markers.mjs';
import { SettingsStore } from '../../minimax-plugin-marketplace/miniapp/node/lib/settings-store.mjs';
import { SourceStore } from '../../minimax-plugin-marketplace/miniapp/node/lib/source-store.mjs';
import { SyncService } from '../../minimax-plugin-marketplace/miniapp/node/lib/sync-service.mjs';
import { buildPluginZip, sha256Hex } from '../helpers.mjs';
import { api, state } from '../fixtures/marketplace-server.mjs';
import { routeBuffer, routeJson, routes, githubRawRoutes, githubRawFetchCounts } from '../fixtures/http.mjs';
import { releaseFor, writeFixturePlugin } from '../fixtures/package-builders.mjs';

async function resetSettings(patch = {}) {
  const res = await api('POST', '/api/settings', {
    githubProxyUrls: [],
    githubTokenClear: true,
    autoCleanDownloads: false,
    autoSyncIntervalMinutes: 0,
    autoUpdateInstalled: true,
    selfUpdateEnabled: false,
    ...patch,
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body;
}

function cacheFileNameFor(id) {
  return 'c_' + createHash('sha256').update(id, 'utf8').digest('hex').slice(0, 24) + '.json';
}

function registerAutoFixture(tag) {
  const name = tag + '-plugin';
  const zip1 = buildPluginZip({ name, version: '1.0.0' });
  const zip2 = buildPluginZip({ name, version: '2.0.0', deflate: true });
  routeBuffer('/packages/' + name + '-1.0.0.zip', zip1, 'application/zip');
  routeBuffer('/packages/' + name + '-2.0.0.zip', zip2, 'application/zip');
  routeJson('/' + tag + '/minimax-plugin-bazaar.json', {
    schemaVersion: 1,
    sourceInfo: { name: tag + ' 源', author: 'tester' },
    plugins: {
      [name]: {
        displayName: tag + ' Plugin',
        description: 'auto update fixture',
        categories: ['Tools'],
        releases: {
          '1.0.0': releaseFor(zip1, name + '-1.0.0.zip'),
          '2.0.0': releaseFor(zip2, name + '-2.0.0.zip'),
        },
      },
    },
  });
  return { name, indexUrl: state.httpBase + '/' + tag + '/minimax-plugin-bazaar.json' };
}

test('sync: repo list remote changes reconcile child sources and caches', async () => {
  await resetSettings({ autoUpdateInstalled: false });
  const { httpBase, dataDir } = state;
  const listPath = '/sync/lists/repo-list.txt';
  const listUrl = httpBase + listPath;
  routeBuffer(listPath, Buffer.from('# v1\nhttps://github.com/acme/alpha-repo\nhttps://github.com/acme/beta-repo\n', 'utf8'), 'text/plain; charset=utf-8');
  const added = await api('POST', '/api/sources', { url: listUrl });
  assert.equal(added.status, 200, JSON.stringify(added.body));
  const listSource = added.body.source;
  assert.equal(listSource.kind, 'list');
  assert.equal(listSource.childCount, 2);
  const alphaChild = listSource.children.find((child) => child.repoUrl === 'https://github.com/acme/alpha-repo');
  const betaChild = listSource.children.find((child) => child.repoUrl === 'https://github.com/acme/beta-repo');
  assert.ok(alphaChild && betaChild);
  const alphaRawKey = '/acme/alpha-repo/HEAD/minimax-plugin-bazaar.json';
  const betaRawKey = '/acme/beta-repo/main/minimax-plugin-bazaar.json';
  const alphaFetchesBefore = githubRawFetchCounts[alphaRawKey] ?? 0;
  const betaFetchesBefore = githubRawFetchCounts[betaRawKey] ?? 0;
  const alphaCachePath = join(dataDir, 'cache', cacheFileNameFor(alphaChild.id));
  const betaCachePath = join(dataDir, 'cache', cacheFileNameFor(betaChild.id));
  assert.equal(existsSync(alphaCachePath), true);

  const gammaZip = buildPluginZip({ name: 'gamma-plugin', version: '1.0.0', deflate: true });
  routeBuffer('/packages/gamma-plugin-1.0.0.zip', gammaZip, 'application/zip');
  const gammaIndex = {
    schema_version: '1',
    source_info: { name: 'Gamma 仓库源', author: 'gamma' },
    plugins: {
      'gamma-plugin': {
        display_name: 'Gamma Plugin',
        desc: 'gamma plugin',
        categories: ['Tools'],
        releases: {
          '1.0.0': {
            download_url: httpBase + '/packages/gamma-plugin-1.0.0.zip',
            sha256: sha256Hex(gammaZip),
            size: gammaZip.length,
          },
        },
      },
    },
  };
  githubRawRoutes.set('/acme/gamma-repo/HEAD/minimax-plugin-bazaar.json', { status: 200, body: JSON.stringify(gammaIndex) });
  routeBuffer(listPath, Buffer.from('https://github.com/acme/beta-repo\nhttps://github.com/acme/gamma-repo\n', 'utf8'), 'text/plain; charset=utf-8');

  try {
    const sync = await api('POST', '/api/sync');
    assert.equal(sync.status, 200, JSON.stringify(sync.body));
    assert.equal(sync.body.ok, true);
    assert.equal(sync.body.triggeredBy, 'manual');
    assert.ok(typeof sync.body.syncedAt === 'string' && sync.body.syncedAt.length > 0);
    assert.ok(sync.body.sourcesRefreshed >= 2);
    assert.equal(sync.body.sourcesFailed, 0, JSON.stringify(sync.body.errors));
    assert.ok(Array.isArray(sync.body.updatedPlugins));
    assert.equal(
      sync.body.errors.some((entry) => entry.parentSourceId === listSource.id || entry.name === listSource.name),
      false,
      JSON.stringify(sync.body.errors),
    );
    assert.equal(sync.body.selfUpdate, undefined, 'sync no longer reports self-update');

    const sourcesRes = await api('GET', '/api/sources');
    const listed = sourcesRes.body.sources.find((entry) => entry.id === listSource.id);
    assert.ok(listed);
    assert.equal(listed.kind, 'list');
    assert.equal(listed.error, null);
    assert.deepEqual(
      listed.children.map((child) => child.repoUrl).sort(),
      ['https://github.com/acme/beta-repo', 'https://github.com/acme/gamma-repo'],
    );
    const betaAfterChild = listed.children.find((child) => child.repoUrl === 'https://github.com/acme/beta-repo');
    const gammaChild = listed.children.find((child) => child.repoUrl === 'https://github.com/acme/gamma-repo');
    assert.equal(betaAfterChild.id, betaChild.id, 'retained repo keeps stable child id');
    assert.equal(betaAfterChild.error, null);
    assert.equal(betaAfterChild.entryCount, 1);
    assert.equal(gammaChild.error, null);
    assert.equal(gammaChild.entryCount, 1);
    assert.equal(gammaChild.name, 'Gamma 仓库源');
    assert.equal(listed.children.some((child) => child.repoUrl === 'https://github.com/acme/alpha-repo'), false);

    assert.equal(existsSync(alphaCachePath), false, 'removed repo cache file deleted');
    assert.equal(existsSync(betaCachePath), true, 'retained repo cache kept');
    assert.equal(existsSync(join(dataDir, 'cache', cacheFileNameFor(gammaChild.id))), true, 'new repo cache written');
    assert.equal(githubRawFetchCounts[alphaRawKey] ?? 0, alphaFetchesBefore, 'removed repo not refetched');
    assert.equal(githubRawFetchCounts[betaRawKey] ?? 0, betaFetchesBefore + 1, 'retained repo refetched');

    const catalog = await api('GET', '/api/catalog');
    const gammaEntry = catalog.body.items.find((item) => item.name === 'gamma-plugin');
    assert.ok(gammaEntry, 'gamma plugin in catalog');
    assert.equal(gammaEntry.sourceId, gammaChild.id);
    assert.equal(gammaEntry.parentSourceId, listSource.id);
    assert.equal(catalog.body.items.some((item) => item.name === 'alpha-plugin'), false);

    const stateText = await readFile(join(dataDir, 'sync-state.json'), 'utf8');
    const persisted = JSON.parse(stateText);
    assert.equal(persisted.lastSyncAt, sync.body.syncedAt);
    assert.equal(persisted.lastResult.triggeredBy, 'manual');
    assert.equal(persisted.lastResult.sourcesRefreshed, sync.body.sourcesRefreshed);
  } finally {
    await api('DELETE', '/api/sources/' + encodeURIComponent(listSource.id));
  }
  assert.equal(existsSync(alphaCachePath), false);
});

test('sync: auto-updates only managed plugins, respects toggle and autoCleanDownloads', async () => {
  const { dataDir, pluginsDir } = state;
  const createdSourceIds = [];
  const addSource = async (indexUrl) => {
    const res = await api('POST', '/api/sources', { url: indexUrl });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.source.error, null);
    createdSourceIds.push(res.body.source.id);
    return res.body.source;
  };
  const manifestVersion = async (name) =>
    JSON.parse(await readFile(join(pluginsDir, name, '.minimax-plugin', 'plugin.json'), 'utf8')).version;

  try {
    const auto = registerAutoFixture('auto');
    const auto2 = registerAutoFixture('auto2');
    const autoSource = await addSource(auto.indexUrl);
    const auto2Source = await addSource(auto2.indexUrl);

    const installAuto = await api('POST', '/api/install', {
      sourceId: autoSource.id,
      name: auto.name,
      version: '1.0.0',
      mode: 'direct',
      confirm: auto.name,
    });
    assert.equal(installAuto.status, 200, JSON.stringify(installAuto.body));
    await writeFixturePlugin(pluginsDir, 'auto-external', '1.0.0');
    const externalManifestBefore = await manifestVersion('auto-external');

    // autoUpdateInstalled = true: managed plugin updated, external plugin untouched.
    await resetSettings({ autoUpdateInstalled: true, autoCleanDownloads: false });
    const sync1 = await api('POST', '/api/sync');
    assert.equal(sync1.status, 200, JSON.stringify(sync1.body));
    const updatedAuto = sync1.body.updatedPlugins.find((entry) => entry.name === auto.name);
    assert.deepEqual(updatedAuto, { name: auto.name, fromVersion: '1.0.0', toVersion: '2.0.0' });
    assert.equal(sync1.body.updatedPlugins.some((entry) => entry.name === 'auto-external'), false);
    assert.equal(await manifestVersion(auto.name), '2.0.0');
    assert.equal(await manifestVersion('auto-external'), externalManifestBefore);
    assert.equal(existsSync(join(pluginsDir, 'auto-external', MARKER_FILENAME)), false, 'external plugin gets no marker');
    const trashEntries = await readdir(join(dataDir, 'trash'));
    assert.ok(trashEntries.some((entry) => entry.startsWith(auto.name + '-')), 'old version moved to trash');
    const downloadsAfterSync = await readdir(join(dataDir, 'downloads'));
    assert.ok(downloadsAfterSync.length > 0, 'autoCleanDownloads=false keeps downloaded archives');
    assert.equal(sync1.body.selfUpdate, undefined, 'sync no longer reports self-update');

    // Install a second managed plugin at 1.0.0 (2.0.0 exists in its source), then disable auto-updates.
    const installAuto2 = await api('POST', '/api/install', {
      sourceId: auto2Source.id,
      name: auto2.name,
      version: '1.0.0',
      mode: 'direct',
      confirm: auto2.name,
    });
    assert.equal(installAuto2.status, 200, JSON.stringify(installAuto2.body));
    await resetSettings({ autoUpdateInstalled: false });
    const syncDisabled = await api('POST', '/api/sync');
    assert.equal(syncDisabled.status, 200, JSON.stringify(syncDisabled.body));
    assert.deepEqual(syncDisabled.body.updatedPlugins, []);
    assert.equal(await manifestVersion(auto2.name), '1.0.0');
    assert.equal(await manifestVersion('auto-external'), externalManifestBefore);

    // Re-enable: auto2 updates.
    await resetSettings({ autoUpdateInstalled: true, autoCleanDownloads: false });
    const sync2 = await api('POST', '/api/sync');
    assert.equal(sync2.status, 200, JSON.stringify(sync2.body));
    const updatedAuto2 = sync2.body.updatedPlugins.find((entry) => entry.name === auto2.name);
    assert.deepEqual(updatedAuto2, { name: auto2.name, fromVersion: '1.0.0', toVersion: '2.0.0' });
    assert.equal(await manifestVersion(auto2.name), '2.0.0');
    assert.equal(sync2.body.updatedPlugins.some((entry) => entry.name === 'auto-external'), false);
    assert.equal(await manifestVersion('auto-external'), externalManifestBefore);

    // autoCleanDownloads = true: update clears downloads dir.
    const auto3 = registerAutoFixture('auto3');
    const auto3Source = await addSource(auto3.indexUrl);
    await resetSettings({ autoUpdateInstalled: false, autoCleanDownloads: false });
    const installAuto3 = await api('POST', '/api/install', {
      sourceId: auto3Source.id,
      name: auto3.name,
      version: '1.0.0',
      mode: 'direct',
      confirm: auto3.name,
    });
    assert.equal(installAuto3.status, 200, JSON.stringify(installAuto3.body));
    assert.ok((await readdir(join(dataDir, 'downloads'))).length > 0);
    await resetSettings({ autoUpdateInstalled: true, autoCleanDownloads: true });
    const sync3 = await api('POST', '/api/sync');
    assert.equal(sync3.status, 200, JSON.stringify(sync3.body));
    assert.ok(sync3.body.updatedPlugins.some((entry) => entry.name === auto3.name && entry.toVersion === '2.0.0'));
    assert.equal(await manifestVersion(auto3.name), '2.0.0');
    assert.deepEqual(await readdir(join(dataDir, 'downloads')), [], 'autoCleanDownloads clears downloads after sync update');

    // installPackage + autoCleanDownloads toggle.
    const mainSourceId = state.sourceMainId;
    assert.ok(mainSourceId);
    await resetSettings({ autoUpdateInstalled: false, autoCleanDownloads: true });
    const cleanInstall = await api('POST', '/api/install', {
      sourceId: mainSourceId,
      name: 'mini-only-plugin',
      version: '1.0.0',
      mode: 'direct',
      confirm: 'mini-only-plugin',
    });
    assert.equal(cleanInstall.status, 200, JSON.stringify(cleanInstall.body));
    assert.deepEqual(await readdir(join(dataDir, 'downloads')), [], 'autoCleanDownloads clears downloads after install');

    await resetSettings({ autoUpdateInstalled: false, autoCleanDownloads: false });
    const keepInstall = await api('POST', '/api/install', {
      sourceId: mainSourceId,
      name: 'warning-plugin',
      version: '1.0.0',
      mode: 'direct',
      confirm: 'warning-plugin',
    });
    assert.equal(keepInstall.status, 200, JSON.stringify(keepInstall.body));
    assert.ok((await readdir(join(dataDir, 'downloads'))).some((entry) => entry.endsWith('.zip')), 'autoCleanDownloads=false keeps archives');
  } finally {
    for (const id of createdSourceIds) {
      await api('DELETE', '/api/sources/' + encodeURIComponent(id));
    }
    await resetSettings();
  }
});

test('sync: concurrent manual sync returns 409 sync-busy and reports summary', async () => {
  const { httpBase } = state;
  const slowPath = '/sync/slow-index';
  const slowDoc = {
    schemaVersion: 1,
    sourceInfo: { name: '慢速源', author: 'tester' },
    plugins: {
      'slow-plugin': {
        displayName: 'Slow Plugin',
        description: 'slow fixture',
        categories: ['Tools'],
        releases: {
          '1.0.0': {
            changelog: '',
            updatedAt: null,
            package: { downloadUrl: httpBase + '/packages/none.zip', sha256: 'a'.repeat(64), size: 1, fileCount: 1 },
          },
        },
      },
    },
  };
  routes.set(slowPath, (req, res) => {
    const timer = setTimeout(() => {
      if (res.writableEnded) return;
      const body = JSON.stringify(slowDoc);
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(body) });
      res.end(body);
    }, 350);
    timer.unref?.();
    res.on('close', () => clearTimeout(timer));
  });
  await resetSettings({ autoUpdateInstalled: false });
  const added = await api('POST', '/api/sources', { url: httpBase + slowPath });
  assert.equal(added.status, 200, JSON.stringify(added.body));
  const slowSourceId = added.body.source.id;
  try {
    const firstPromise = api('POST', '/api/sync');
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 80));
    const second = await api('POST', '/api/sync');
    assert.equal(second.status, 409, JSON.stringify(second.body));
    assert.equal(second.body.ok, false);
    assert.equal(second.body.error.code, 'sync-busy');
    const first = await firstPromise;
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(first.body.ok, true);
    assert.equal(first.body.triggeredBy, 'manual');
    assert.ok(first.body.sourcesRefreshed >= 2);

    const summary = await api('GET', '/api/settings');
    assert.equal(summary.body.sync.running, false);
    assert.equal(summary.body.sync.lastSyncAt, first.body.syncedAt);
    assert.equal(summary.body.sync.lastResult.triggeredBy, 'manual');
    assert.equal(summary.body.sync.lastResult.syncedAt, first.body.syncedAt);
  } finally {
    await api('DELETE', '/api/sources/' + encodeURIComponent(slowSourceId));
    await resetSettings();
  }
});

test('sync service: timer scheduling, auto trigger and dispose cleanup', async () => {
  const tempRoot = await mkdtemp(join(tmpdir(), 'marketplace-sync-timer-'));
  const dataDir = join(tempRoot, 'data');
  const scheduled = [];
  const cleared = [];
  const timers = {
    setTimeout(fn, ms) {
      const id = { handle: scheduled.length + 1 };
      scheduled.push({ id, fn, ms });
      return id;
    },
    clearTimeout(id) {
      cleared.push(id);
    },
  };
  const settingsStore = new SettingsStore({ dataDir });
  await settingsStore.load();
  const store = new SourceStore({ dataDir, settings: settingsStore });
  await store.load();
  const service = new SyncService({
    store,
    dataDir,
    pluginsDir: join(tempRoot, 'plugins'),
    pluginRoot: join(tempRoot, 'plugin-root'),
    settingsStore,
    timers,
    logger: { info() {}, warn() {} },
  });
  try {
    await service.load();
    service.reschedule();
    assert.equal(scheduled.length, 1, 'default interval schedules the timer');
    assert.equal(scheduled[0].ms, 15 * 60_000, 'default auto sync interval is 15 minutes');
    await settingsStore.update({ autoSyncIntervalMinutes: 0 });
    service.reschedule();
    assert.equal(scheduled.length, 1, 'interval 0 disables the timer');
    await settingsStore.update({ autoSyncIntervalMinutes: 15 });
    service.reschedule();
    assert.equal(scheduled.length, 2);
    assert.equal(scheduled[1].ms, 15 * 60_000);
    assert.equal(service.getSummary().running, false);
    assert.equal(service.getSummary().lastResult, null);

    await scheduled[1].fn();
    assert.equal(scheduled.length, 3, 'timer rescheduled after auto sync');
    const summary = service.getSummary();
    assert.equal(summary.running, false);
    assert.equal(summary.lastResult.triggeredBy, 'auto');
    assert.ok(typeof summary.lastSyncAt === 'string');
    const persisted = JSON.parse(await readFile(join(dataDir, 'sync-state.json'), 'utf8'));
    assert.equal(persisted.lastSyncAt, summary.lastSyncAt);
    assert.equal(persisted.lastResult.triggeredBy, 'auto');
    assert.deepEqual(persisted.lastResult.updatedPlugins, []);
    assert.equal('selfUpdate' in persisted.lastResult, false, 'persisted sync result no longer contains selfUpdate');

    service.dispose();
    assert.ok(cleared.includes(scheduled[2].id), 'dispose clears the pending timer');
    await settingsStore.update({ autoSyncIntervalMinutes: 5 });
    service.reschedule();
    assert.equal(scheduled.length, 3, 'disposed service does not schedule new timers');
    await assert.rejects(
      () => service.run({ triggeredBy: 'manual' }),
      (err) => err.code === 'sync-disposed',
    );
  } finally {
    service.dispose();
    await rm(tempRoot, { recursive: true, force: true });
  }
});
