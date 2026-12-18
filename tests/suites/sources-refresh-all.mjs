import { test } from 'node:test';
import assert from 'node:assert/strict';

import { api, state } from '../fixtures/marketplace-server.mjs';
import { countRouteFetch, listFetchCounts, routeJson, routes } from '../fixtures/http.mjs';

function indexDoc(name, pluginName = 'refresh-all-plugin') {
  return {
    schema_version: '1',
    source_info: { name, author: 'tester' },
    plugins: {
      [pluginName]: {
        display_name: 'Refresh All Plugin',
        desc: 'refresh all fixture',
        categories: ['Tools'],
        releases: {
          '1.0.0': { download_url: 'https://example.test/refresh-all.zip', sha256: 'a'.repeat(64) },
        },
      },
    },
  };
}

test('sources refresh all: refreshes enabled sources, skips disabled, isolates failures and logs summary', async () => {
  const { httpBase } = state;
  const counts = {};
  const badDoc = {
    schema_version: '1',
    source_info: { name: 'Refresh All Bad', author: 'tester' },
    plugins: {
      'bad-version-plugin': {
        display_name: 'Bad Version',
        desc: 'bad fixture',
        categories: ['Tools'],
        releases: { 'v1.0': { download_url: 'https://example.test/bad.zip', sha256: 'a'.repeat(64) } },
      },
    },
  };
  const paths = ['/refresh-all/good-a.json', '/refresh-all/good-b.json', '/refresh-all/disabled.json', '/refresh-all/bad.json'];
  routeJson('/refresh-all/good-a.json', indexDoc('Refresh All A', 'refresh-all-a-plugin'));
  countRouteFetch('/refresh-all/good-a.json', counts);
  routeJson('/refresh-all/good-b.json', indexDoc('Refresh All B', 'refresh-all-b-plugin'));
  countRouteFetch('/refresh-all/good-b.json', counts);
  routeJson('/refresh-all/disabled.json', indexDoc('Refresh All Disabled', 'refresh-all-disabled-plugin'));
  countRouteFetch('/refresh-all/disabled.json', counts);
  routeJson('/refresh-all/bad.json', badDoc);
  countRouteFetch('/refresh-all/bad.json', counts);

  const addedIds = [];
  const addSource = async (url) => {
    const res = await api('POST', '/api/sources', { url });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    addedIds.push(res.body.source.id);
    return res.body.source;
  };
  try {
    const goodA = await addSource(httpBase + '/refresh-all/good-a.json');
    assert.equal(goodA.error, null);
    const goodB = await addSource(httpBase + '/refresh-all/good-b.json');
    assert.equal(goodB.error, null);
    const disabledGood = await addSource(httpBase + '/refresh-all/disabled.json');
    assert.equal(disabledGood.error, null);
    const bad = await addSource(httpBase + '/refresh-all/bad.json');
    assert.ok(bad.errorCode, 'bad source records an error code');
    const listSource = await addSource(httpBase + '/lists/minimax-plugin-repo-list.txt');
    assert.equal(listSource.kind, 'list');
    assert.equal(listSource.error, null);
    assert.ok(listSource.children.length > 0);

    const disabledRes = await api('POST', '/api/sources/' + encodeURIComponent(disabledGood.id) + '/enable', { enabled: false });
    assert.equal(disabledRes.status, 200);
    assert.equal(disabledRes.body.source.enabled, false);

    const beforeSnapshot = await api('GET', '/api/sources');
    assert.equal(beforeSnapshot.status, 200);
    const enabledBefore = beforeSnapshot.body.sources.filter((source) => source.enabled !== false);
    assert.ok(enabledBefore.some((source) => source.id === disabledGood.id) === false);
    const expectedRefreshed = enabledBefore.filter((source) => source.id !== bad.id).length;
    const beforeCounts = { ...counts };
    const beforeListFetches = listFetchCounts['/lists/minimax-plugin-repo-list.txt'];

    const res = await api('POST', '/api/sources/refresh');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.ok, true);
    assert.equal(res.body.refreshed, expectedRefreshed);
    assert.equal(res.body.failed, 1);
    assert.equal(res.body.errors.length, 1);
    assert.equal(res.body.errors[0].sourceId, bad.id);
    assert.equal(res.body.errors[0].code, bad.errorCode);
    assert.ok(typeof res.body.errors[0].message === 'string' && res.body.errors[0].message.length > 0);
    assert.ok(Array.isArray(res.body.sources));
    assert.equal(res.body.sources.length, beforeSnapshot.body.sources.length);

    assert.equal(counts['/refresh-all/good-a.json'], beforeCounts['/refresh-all/good-a.json'] + 1);
    assert.equal(counts['/refresh-all/good-b.json'], beforeCounts['/refresh-all/good-b.json'] + 1);
    assert.equal(counts['/refresh-all/disabled.json'], beforeCounts['/refresh-all/disabled.json'], 'disabled source skipped');
    assert.equal(counts['/refresh-all/bad.json'], beforeCounts['/refresh-all/bad.json'] + 1, 'failing source still attempted');
    assert.equal(
      listFetchCounts['/lists/minimax-plugin-repo-list.txt'],
      beforeListFetches + 1,
      'repo list source re-fetches its .txt during refresh all',
    );

    const refreshedById = new Map(res.body.sources.map((source) => [source.id, source]));
    assert.equal(refreshedById.get(goodA.id).error, null);
    assert.equal(refreshedById.get(goodB.id).error, null);
    assert.equal(refreshedById.get(bad.id).errorCode, bad.errorCode);
    assert.equal(refreshedById.get(disabledGood.id).enabled, false);
    assert.equal(refreshedById.get(disabledGood.id).error, null);
    const refreshedList = refreshedById.get(listSource.id);
    assert.equal(refreshedList.kind, 'list');
    assert.equal(refreshedList.children.length, listSource.children.length);

    const logs = await api('GET', '/api/logs?limit=50');
    assert.equal(logs.status, 200);
    const logged = logs.body.entries.find((entry) => entry.message === 'sources refreshed all');
    assert.ok(logged, 'refresh-all summary event logged');
    assert.equal(logged.category, 'source');
    assert.equal(logged.level, 'warn');
    assert.equal(logged.meta.refreshed, expectedRefreshed);
    assert.equal(logged.meta.failed, 1);
  } finally {
    for (const id of addedIds) {
      await api('DELETE', '/api/sources/' + encodeURIComponent(id));
    }
    for (const path of paths) routes.delete(path);
  }
});
