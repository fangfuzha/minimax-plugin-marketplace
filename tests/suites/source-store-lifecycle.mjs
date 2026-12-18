import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { BUILTIN_LIST_ID, SourceStore } from '../../minimax-plugin-marketplace/miniapp/node/lib/source-store.mjs';

function childIndex(label, version = '1.0.0') {
  return {
    schemaVersion: 1,
    format: 'v2',
    sourceInfo: { name: label + ' 源', author: 'tester', homepage: null, description: null, i18n: {} },
    plugins: {
      [label + '-plugin']: {
        displayName: label,
        description: label,
        categories: [],
        releases: { [version]: { package: {} } },
      },
    },
  };
}

async function setupStore(t, { fetcher, childConcurrency = 2, repos }) {
  const root = await mkdtemp(join(tmpdir(), 'source-store-'));
  const listPath = join(root, 'list.txt');
  await writeFile(listPath, repos.map((repo) => 'https://github.com/acme/' + repo).join('\n') + '\n', 'utf8');
  const store = new SourceStore({
    dataDir: join(root, 'data'),
    fetcher,
    childConcurrency,
    builtinListPath: listPath,
  });
  await store.load();
  t.after(async () => {
    store.dispose();
    await rm(root, { recursive: true, force: true });
  });
  return store;
}

test('source store: parent refresh skips disabled children and keeps their previous result', async (t) => {
  const calls = new Map();
  const fetcher = async (url) => {
    calls.set(url, (calls.get(url) ?? 0) + 1);
    const label = new URL(url).pathname.split('/').pop();
    return { index: childIndex(label), baseUrl: url + '/', fetchUrl: url };
  };
  const store = await setupStore(t, { fetcher, repos: ['alpha', 'beta'] });
  await store.refresh(BUILTIN_LIST_ID);
  const first = store.get(BUILTIN_LIST_ID);
  const alpha = first.children.find((child) => child.repoUrl === 'https://github.com/acme/alpha');
  assert.ok(alpha);
  assert.equal(alpha.error, null);

  await store.setEnabled(alpha.id, false);
  const before = calls.get('https://github.com/acme/alpha');
  await store.refresh(BUILTIN_LIST_ID);

  assert.equal(calls.get('https://github.com/acme/alpha'), before, 'disabled child is not fetched again');
  assert.equal(calls.get('https://github.com/acme/beta') >= 2, true, 'enabled child is fetched');
  const refreshed = store.get(BUILTIN_LIST_ID).children.find((child) => child.id === alpha.id);
  assert.equal(refreshed.enabled, false);
  assert.equal(refreshed.lastFetchedAt, alpha.lastFetchedAt, 'disabled child keeps lastFetchedAt');
  assert.equal(refreshed.entryCount, alpha.entryCount);
});

test('source store: child fetches are bounded and keep list order', async (t) => {
  let active = 0;
  let maxActive = 0;
  const fetcher = async (url) => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 5));
    active -= 1;
    const label = new URL(url).pathname.split('/').pop();
    return { index: childIndex(label), baseUrl: url + '/', fetchUrl: url };
  };
  const repos = ['r1', 'r2', 'r3', 'r4', 'r5', 'r6'];
  const store = await setupStore(t, { fetcher, childConcurrency: 2, repos });
  await store.refresh(BUILTIN_LIST_ID);
  assert.equal(maxActive, 2, 'concurrency is capped');
  const children = store.get(BUILTIN_LIST_ID).children;
  assert.deepEqual(
    children.map((child) => child.repoUrl),
    repos.map((repo) => 'https://github.com/acme/' + repo),
    'results keep sources order',
  );
});

test('source store: dispose aborts remaining child fetches', async (t) => {
  let fetched = 0;
  let storeRef = null;
  const fetcher = async (url) => {
    fetched += 1;
    storeRef.dispose();
    const label = new URL(url).pathname.split('/').pop();
    return { index: childIndex(label), baseUrl: url + '/', fetchUrl: url };
  };
  const store = await setupStore(t, { fetcher, childConcurrency: 1, repos: ['c1', 'c2', 'c3', 'c4'] });
  storeRef = store;
  await store.refresh(BUILTIN_LIST_ID);
  assert.equal(fetched, 1, 'no new child fetch starts after dispose');
  assert.equal(store.signal.aborted, true);
});
