import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { MARKER_FILENAME } from '../../minimax-plugin-marketplace/miniapp/node/lib/markers.mjs';
import { api, fixtures, state } from '../fixtures/marketplace-server.mjs';
import { githubRawFetchCounts, listFetchCounts } from '../fixtures/http.mjs';

test('repo list subscription: children, isolation, filters, child operations, refresh/toggle/delete', async () => {
  const { httpBase, dataDir, pluginsDir } = state;
  const listUrl = httpBase + '/lists/minimax-plugin-repo-list.txt';
  const added = await api('POST', '/api/sources', { url: listUrl });
  assert.equal(added.status, 200, JSON.stringify(added.body));
  const listSource = added.body.source;
  assert.equal(listSource.kind, 'list');
  assert.equal(listSource.name, 'minimax-plugin-repo-list.txt');
  assert.equal(listSource.url, listUrl);
  assert.equal(listSource.enabled, true);
  assert.equal(listSource.error, null);
  assert.equal(listSource.errorCode, null);
  assert.equal(listSource.childCount, 5);
  assert.equal(listSource.entryCount, 2);
  assert.ok(typeof listSource.lastFetchedAt === 'string');
  assert.equal(listFetchCounts['/lists/minimax-plugin-repo-list.txt'], 1);
  const listId = listSource.id;
  const childByRepo = (repoUrl) => listSource.children.find((c) => c.repoUrl === repoUrl);
  const alphaChild = childByRepo('https://github.com/acme/alpha-repo');
  const betaChild = childByRepo('https://github.com/acme/beta-repo');
  const invalidChild = childByRepo('https://example.com/acme/other');
  const missingChild = childByRepo('https://github.com/acme/missing-repo');
  const brokenChild = childByRepo('https://github.com/acme/broken-repo');
  assert.ok(alphaChild && betaChild && invalidChild && missingChild && brokenChild, JSON.stringify(listSource.children));

  assert.equal(alphaChild.name, 'Alpha 仓库源');
  assert.equal(alphaChild.author, 'alpha');
  assert.equal(alphaChild.homepage, 'https://example.test/alpha');
  assert.equal(alphaChild.description, 'alpha child');
  assert.equal(alphaChild.error, null);
  assert.equal(alphaChild.entryCount, 1);
  assert.ok(typeof alphaChild.lastFetchedAt === 'string');
  assert.match(alphaChild.id, new RegExp('^' + listId + ':[0-9a-f]{8}$'));
  assert.equal(alphaChild.id.includes('/'), false);

  assert.equal(betaChild.name, 'Beta 仓库源');
  assert.equal(betaChild.author, 'beta');
  assert.equal(betaChild.error, null);
  assert.equal(betaChild.entryCount, 1);

  assert.equal(invalidChild.errorCode, 'invalid-repo-url');
  assert.ok(typeof invalidChild.error === 'string' && invalidChild.error.length > 0);
  assert.equal(invalidChild.entryCount, 0);
  assert.equal(missingChild.errorCode, 'fetch-failed');
  assert.ok(typeof missingChild.error === 'string' && missingChild.error.length > 0);
  assert.equal(brokenChild.errorCode, 'source-parse-failed');
  assert.ok(typeof brokenChild.error === 'string' && brokenChild.error.length > 0);

  const dup = await api('POST', '/api/sources', { url: listUrl });
  assert.equal(dup.status, 200);
  assert.equal(dup.body.source.id, listId);
  assert.equal(listFetchCounts['/lists/minimax-plugin-repo-list.txt'], 2, 'duplicate list source add triggers refresh');

  const sourcesRes = await api('GET', '/api/sources');
  const listed = sourcesRes.body.sources.find((s) => s.id === listId);
  assert.ok(listed);
  assert.equal(listed.kind, 'list');
  assert.equal(listed.children.length, 5);

  const catalog = await api('GET', '/api/catalog');
  const alphaEntry = catalog.body.items.find((item) => item.name === 'alpha-plugin');
  const betaEntry = catalog.body.items.find((item) => item.name === 'beta-plugin');
  assert.ok(alphaEntry && betaEntry, 'child plugins aggregated');
  assert.equal(alphaEntry.sourceId, alphaChild.id);
  assert.equal(alphaEntry.sourceName, 'Alpha 仓库源');
  assert.equal(alphaEntry.parentSourceId, listId);
  assert.equal(alphaEntry.parentSourceName, 'minimax-plugin-repo-list.txt');
  assert.equal(alphaEntry.latestVersion, '1.0.0');
  assert.equal(betaEntry.sourceId, betaChild.id);
  assert.equal(betaEntry.sourceName, 'Beta 仓库源');
  assert.equal(betaEntry.parentSourceId, listId);
  const demoEntry = catalog.body.items.find((item) => item.name === 'demo-plugin');
  assert.ok(demoEntry);
  assert.equal(demoEntry.parentSourceId, null);
  assert.equal(demoEntry.parentSourceName, null);

  const byList = await api('GET', '/api/catalog?source=' + encodeURIComponent(listId));
  assert.equal(byList.status, 200);
  assert.deepEqual(byList.body.items, [], 'subscription source id does not expand its children');
  const byChild = await api('GET', '/api/catalog?source=' + encodeURIComponent(alphaChild.id));
  assert.deepEqual(byChild.body.items.map((item) => item.name), ['alpha-plugin']);

  const detail = await api('GET', '/api/plugin/' + encodeURIComponent(alphaChild.id) + '/alpha-plugin');
  assert.equal(detail.status, 200, JSON.stringify(detail.body));
  const plugin = detail.body.plugin;
  assert.equal(plugin.sourceId, alphaChild.id);
  assert.equal(plugin.source.id, alphaChild.id);
  assert.equal(plugin.source.name, 'Alpha 仓库源');
  assert.equal(plugin.source.author, 'alpha');
  assert.equal(plugin.source.url, 'https://github.com/acme/alpha-repo');
  assert.equal(plugin.source.parentSourceId, listId);
  assert.equal(plugin.source.parentSourceName, 'minimax-plugin-repo-list.txt');
  assert.equal(plugin.source.enabled, true);

  const childInspect = await api('POST', '/api/package/inspect', {
    sourceId: alphaChild.id,
    name: 'alpha-plugin',
    version: '1.0.0',
  });
  assert.equal(childInspect.status, 200, JSON.stringify(childInspect.body));
  assert.equal(childInspect.body.manifest.name, 'alpha-plugin');
  assert.equal(childInspect.body.archiveSha256, fixtures.alphaZip.sha256);

  const childInstall = await api('POST', '/api/install', {
    sourceId: alphaChild.id,
    name: 'alpha-plugin',
    version: '1.0.0',
    mode: 'direct',
    confirm: 'alpha-plugin',
  });
  assert.equal(childInstall.status, 200, JSON.stringify(childInstall.body));
  const childMarker = JSON.parse(await readFile(join(pluginsDir, 'alpha-plugin', MARKER_FILENAME), 'utf8'));
  assert.deepEqual(childMarker.source, {
    type: 'source',
    sourceId: alphaChild.id,
    sourceName: 'Alpha 仓库源',
    sourceUrl: 'https://github.com/acme/alpha-repo',
    entryName: 'alpha-plugin',
    version: '1.0.0',
  });
  assert.equal(childMarker.sha256, fixtures.alphaZip.sha256);
  const installed = await api('GET', '/api/installed');
  const alphaInstalled = installed.body.items.find((item) => item.name === 'alpha-plugin');
  assert.ok(alphaInstalled);
  assert.equal(alphaInstalled.managed, true);
  assert.equal(alphaInstalled.latestVersion, '1.0.0');
  assert.equal(alphaInstalled.updateAvailable, false);

  const disabled = await api('POST', '/api/sources/' + encodeURIComponent(listId) + '/enable', { enabled: false });
  assert.equal(disabled.status, 200);
  assert.equal(disabled.body.source.enabled, false);
  const catalogDisabled = await api('GET', '/api/catalog?source=' + encodeURIComponent(listId));
  assert.deepEqual(catalogDisabled.body.items, []);
  const inspectDisabled = await api('POST', '/api/package/inspect', {
    sourceId: alphaChild.id,
    name: 'alpha-plugin',
    version: '1.0.0',
  });
  assert.equal(inspectDisabled.status, 400);
  assert.equal(inspectDisabled.body.error.code, 'source-disabled');
  const installDisabled = await api('POST', '/api/install', {
    sourceId: alphaChild.id,
    name: 'alpha-plugin',
    version: '1.0.0',
  });
  assert.equal(installDisabled.status, 400);
  assert.equal(installDisabled.body.error.code, 'source-disabled');
  const enabled = await api('POST', '/api/sources/' + encodeURIComponent(listId) + '/enable', { enabled: true });
  assert.equal(enabled.status, 200);
  assert.equal(enabled.body.source.enabled, true);

  const alphaRawKey = '/acme/alpha-repo/HEAD/minimax-plugin-bazaar.json';
  const rawBefore = githubRawFetchCounts[alphaRawKey] ?? 0;
  const refreshed = await api('POST', '/api/sources/' + encodeURIComponent(listId) + '/refresh');
  assert.equal(refreshed.status, 200, JSON.stringify(refreshed.body));
  assert.equal(refreshed.body.source.kind, 'list');
  assert.equal(refreshed.body.source.error, null);
  assert.equal(listFetchCounts['/lists/minimax-plugin-repo-list.txt'], 3);
  assert.equal(githubRawFetchCounts[alphaRawKey], rawBefore + 1, 'child repo refetched on list refresh');
  assert.deepEqual(
    refreshed.body.source.children.map((c) => c.id),
    listSource.children.map((c) => c.id),
    'child ids stay stable across refresh',
  );

  const childRefresh = await api('POST', '/api/sources/' + encodeURIComponent(alphaChild.id) + '/refresh');
  assert.equal(childRefresh.status, 200, JSON.stringify(childRefresh.body));
  assert.equal(childRefresh.body.source.id, alphaChild.id);
  assert.equal(childRefresh.body.source.repoUrl, 'https://github.com/acme/alpha-repo');
  assert.equal(listFetchCounts['/lists/minimax-plugin-repo-list.txt'], 4);

  const deleted = await api('DELETE', '/api/sources/' + encodeURIComponent(listId));
  assert.equal(deleted.status, 200);
  assert.equal(deleted.body.ok, true);
  const cacheFiles = await readdir(join(dataDir, 'cache'));
  assert.deepEqual(cacheFiles.filter((name) => name.startsWith('c_')), [], 'child cache files removed with parent');
  const detailAfter = await api('GET', '/api/plugin/' + encodeURIComponent(alphaChild.id) + '/alpha-plugin');
  assert.equal(detailAfter.status, 404);
  assert.equal(detailAfter.body.error.code, 'source-not-found');
  const catalogAfter = await api('GET', '/api/catalog');
  assert.equal(
    catalogAfter.body.items.some((item) => item.name === 'alpha-plugin' || item.name === 'beta-plugin'),
    false,
  );

  const emptyList = await api('POST', '/api/sources', { url: httpBase + '/lists/empty-minimax-plugin-repo-list.txt' });
  assert.equal(emptyList.status, 200, JSON.stringify(emptyList.body));
  assert.equal(emptyList.body.source.kind, 'list');
  assert.equal(emptyList.body.source.error, null);
  assert.equal(emptyList.body.source.errorCode, null);
  assert.ok(typeof emptyList.body.source.lastFetchedAt === 'string');
  assert.equal(emptyList.body.source.childCount, 0);
  assert.equal(emptyList.body.source.entryCount, 0);
  await api('DELETE', '/api/sources/' + encodeURIComponent(emptyList.body.source.id));

  const invalidList = await api('POST', '/api/sources', { url: httpBase + '/lists/invalid-minimax-plugin-repo-list.txt' });
  assert.equal(invalidList.status, 200, JSON.stringify(invalidList.body));
  assert.equal(invalidList.body.source.errorCode, 'repo-list-empty');
  assert.equal(invalidList.body.source.children.length, 1);
  assert.equal(invalidList.body.source.children[0].errorCode, 'invalid-repo-url');
  assert.equal(invalidList.body.source.entryCount, 0);
  await api('DELETE', '/api/sources/' + encodeURIComponent(invalidList.body.source.id));

  const missingList = await api('POST', '/api/sources', { url: httpBase + '/lists/missing-minimax-plugin-repo-list.txt' });
  assert.equal(missingList.status, 200, JSON.stringify(missingList.body));
  assert.equal(missingList.body.source.kind, 'list');
  assert.equal(missingList.body.source.errorCode, 'fetch-failed');
  assert.equal(missingList.body.source.lastFetchedAt, null);
  await api('DELETE', '/api/sources/' + encodeURIComponent(missingList.body.source.id));

  const sniffIndex = await api('POST', '/api/sources', { url: httpBase + '/sniff-index' });
  assert.equal(sniffIndex.status, 200, JSON.stringify(sniffIndex.body));
  assert.equal(sniffIndex.body.source.kind, 'index');
  assert.equal(sniffIndex.body.source.name, '嗅探索引源');
  assert.equal(sniffIndex.body.source.error, null);
  assert.equal(sniffIndex.body.source.entryCount, 1);

  const sniffList = await api('POST', '/api/sources', { url: httpBase + '/sniff-list' });
  assert.equal(sniffList.status, 200, JSON.stringify(sniffList.body));
  assert.equal(sniffList.body.source.kind, 'list');
  assert.equal(sniffList.body.source.error, null);
  assert.equal(sniffList.body.source.childCount, 1);
  assert.equal(sniffList.body.source.children[0].name, 'Alpha 仓库源');
  assert.equal(sniffList.body.source.entryCount, 1);

  await api('DELETE', '/api/sources/' + encodeURIComponent(sniffIndex.body.source.id));
  await api('DELETE', '/api/sources/' + encodeURIComponent(sniffList.body.source.id));
});
