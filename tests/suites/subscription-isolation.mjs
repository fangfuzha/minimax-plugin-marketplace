import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { BUILTIN_LIST_ID, SourceStore } from '../../minimax-plugin-marketplace/miniapp/node/lib/source-store.mjs';
import { MARKER_FILENAME } from '../../minimax-plugin-marketplace/miniapp/node/lib/markers.mjs';
import { api, state } from '../fixtures/marketplace-server.mjs';
import { listFetchCounts } from '../fixtures/http.mjs';
import { writeFixturePlugin } from '../fixtures/package-builders.mjs';

const LIST_PATH = '/lists/minimax-plugin-repo-list.txt';
const ALPHA_REPO = 'https://github.com/acme/alpha-repo';

function childIndex(label) {
  return {
    schemaVersion: 1,
    format: 'v2',
    sourceInfo: { name: label + ' 源', author: 'tester', homepage: null, description: null, i18n: {} },
    plugins: {
      'alpha-plugin': {
        displayName: label,
        description: label,
        categories: [],
        releases: { '1.0.0': { package: {} } },
      },
    },
  };
}

async function withSubscription(run) {
  const listCountBefore = listFetchCounts[LIST_PATH];
  const added = await api('POST', '/api/sources', { url: state.httpBase + LIST_PATH });
  assert.equal(added.status, 200, JSON.stringify(added.body));
  const list = added.body.source;
  assert.equal(list.kind, 'list');
  const alphaChild = list.children.find((child) => child.repoUrl === ALPHA_REPO);
  assert.ok(alphaChild, JSON.stringify(list.children));
  try {
    await run({ listId: list.id, alphaChild });
  } finally {
    const removed = await api('DELETE', '/api/sources/' + encodeURIComponent(list.id));
    assert.equal(removed.status, 200, JSON.stringify(removed.body));
    if (listCountBefore === undefined) delete listFetchCounts[LIST_PATH];
    else listFetchCounts[LIST_PATH] = listCountBefore;
  }
}

test('subscription source id is isolated from catalog, detail, readme, inspect and install', async () => {
  await withSubscription(async ({ listId, alphaChild }) => {
    const byList = await api('GET', '/api/catalog?source=' + encodeURIComponent(listId));
    assert.equal(byList.status, 200);
    assert.deepEqual(byList.body.items, [], 'subscription id expands no children');
    const byChild = await api('GET', '/api/catalog?source=' + encodeURIComponent(alphaChild.id));
    assert.ok(byChild.body.items.some((item) => item.name === 'alpha-plugin'), 'child id still resolves');

    const detail = await api('GET', '/api/plugin/' + encodeURIComponent(listId) + '/alpha-plugin');
    assert.equal(detail.status, 404, JSON.stringify(detail.body));
    assert.equal(detail.body.error.code, 'source-not-found');

    const readme = await api('GET', '/api/plugin/' + encodeURIComponent(listId) + '/alpha-plugin/readme');
    assert.equal(readme.status, 404, JSON.stringify(readme.body));
    assert.equal(readme.body.error.code, 'source-not-found');

    const inspect = await api('POST', '/api/package/inspect', {
      sourceId: listId,
      name: 'alpha-plugin',
      version: '1.0.0',
    });
    assert.equal(inspect.status, 404, JSON.stringify(inspect.body));
    assert.equal(inspect.body.error.code, 'source-not-found');

    const installName = 'isolation-install-plugin';
    const install = await api('POST', '/api/install', {
      sourceId: listId,
      name: installName,
      version: '1.0.0',
      mode: 'direct',
      confirm: installName,
    });
    assert.equal(install.status, 404, JSON.stringify(install.body));
    assert.equal(install.body.error.code, 'source-not-found');
    assert.equal(existsSync(join(state.pluginsDir, installName)), false, 'no install side effect');
  });
});

test('installed scan and update do not consume a subscription source index', async () => {
  const { pluginsDir } = state;
  const name = 'list-backed-plugin';
  await withSubscription(async ({ listId }) => {
    const marker = {
      schemaVersion: 1,
      installedBy: 'minimax-plugin-marketplace',
      name,
      version: '1.0.0',
      installMode: 'direct',
      installedAt: new Date().toISOString(),
      sha256: 'd'.repeat(64),
      source: {
        type: 'source',
        sourceId: listId,
        sourceName: '订阅源',
        sourceUrl: 'https://github.com/acme/not-subscribed',
        entryName: 'alpha-plugin',
        version: '1.0.0',
      },
    };
    try {
      await writeFixturePlugin(pluginsDir, name, '1.0.0', marker);
      const scan = await api('GET', '/api/installed');
      const item = scan.body.items.find((entry) => entry.name === name);
      assert.equal(item.managed, true);
      assert.equal(item.latestVersion, null, 'no index fallback for a subscription source id');
      assert.equal(item.updateAvailable, null);

      const markerPath = join(pluginsDir, name, MARKER_FILENAME);
      const before = await readFile(markerPath, 'utf8');
      const update = await api('POST', '/api/update', { name });
      assert.equal(update.status, 409, JSON.stringify(update.body));
      assert.equal(update.body.error.code, 'source-unavailable');
      assert.equal(await readFile(markerPath, 'utf8'), before, 'marker is not rewritten');
    } finally {
      const removed = await api('POST', '/api/uninstall', { name });
      assert.equal(removed.status, 200, JSON.stringify(removed.body));
    }
  });
});

test('source store: subscription ids resolve to no repository source and never expose a stale index', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'subscription-isolation-'));
  const listPath = join(root, 'list.txt');
  await writeFile(listPath, ALPHA_REPO + '\n', 'utf8');
  const store = new SourceStore({
    dataDir: join(root, 'data'),
    fetcher: async (url) => ({ index: childIndex('Alpha'), baseUrl: url + '/', fetchUrl: url }),
    builtinListPath: listPath,
  });
  await store.load();
  t.after(async () => {
    store.dispose();
    await rm(root, { recursive: true, force: true });
  });

  await store.refresh(BUILTIN_LIST_ID);
  assert.equal(await store.resolveEffectiveSource(BUILTIN_LIST_ID), null);
  const byUrl = await store.resolveEffectiveSource(BUILTIN_LIST_ID, { sourceUrl: ALPHA_REPO });
  assert.ok(byUrl);
  assert.equal(byUrl.matchedBy, 'url');
  assert.equal(byUrl.id, store.get(BUILTIN_LIST_ID).children[0].id, 'URL fallback lands on the subscription child');

  const residual = childIndex('Residual');
  const cachePath = join(store.cacheDir, BUILTIN_LIST_ID + '.json');
  await writeFile(cachePath, JSON.stringify({ index: residual }), 'utf8');
  store.cache.set(BUILTIN_LIST_ID, residual);
  assert.equal(await store.readIndex(BUILTIN_LIST_ID), null, 'residual index cache of a subscription is ignored');

  store._raw(BUILTIN_LIST_ID).kind = 'index';
  await store._fetchListTextInto(store._raw(BUILTIN_LIST_ID), { fetchedText: '' }, new Date().toISOString());
  assert.equal(store.cache.has(BUILTIN_LIST_ID), false, 'index -> list conversion drops the old memory cache');
  assert.equal(existsSync(cachePath), false, 'index -> list conversion drops the old cache file');
});
