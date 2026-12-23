import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { api, fixtures, state } from '../fixtures/marketplace-server.mjs';
import { githubRawFetchCounts, githubRawRoutes } from '../fixtures/http.mjs';
import { BUILTIN_REMOTE_LIST_CACHE, builtinRemoteListUrls } from '../../minimax-plugin-marketplace/miniapp/node/lib/source-store.mjs';

const BUILTIN_ID = 'builtin-repo-list';
const BUILTIN_FILE = 'minimax-plugin-repo-list.txt';

test('builtin subscription source: seeded from bundled repo list, empty list valid, refresh adds repo children, delete rejected, toggle affects catalog', async () => {
  const listPath = join(state.pluginRoot, BUILTIN_FILE);
  try {
    const initial = await api('GET', '/api/sources');
    assert.equal(initial.status, 200);
    assert.equal(initial.body.sources[0].id, BUILTIN_ID, 'builtin source is listed first');
    const builtin = initial.body.sources.find((source) => source.id === BUILTIN_ID);
    assert.ok(builtin, 'builtin source present');
    assert.equal(builtin.builtin, true);
    assert.equal(builtin.kind, 'list');
    assert.equal(builtin.name, BUILTIN_FILE);
    assert.equal(builtin.url, BUILTIN_FILE);
    assert.equal(builtin.enabled, true);
    assert.equal(builtin.error, null);
    assert.equal(builtin.errorCode, null);
    assert.equal(builtin.childCount, 0);
    assert.deepEqual(builtin.children, []);

    const emptyRefresh = await api('POST', '/api/sources/' + BUILTIN_ID + '/refresh');
    assert.equal(emptyRefresh.status, 200, JSON.stringify(emptyRefresh.body));
    assert.equal(emptyRefresh.body.source.error, null);
    assert.equal(emptyRefresh.body.source.errorCode, null);
    assert.equal(emptyRefresh.body.source.childCount, 0);
    assert.equal(emptyRefresh.body.source.entryCount, 0);
    assert.ok(typeof emptyRefresh.body.source.lastFetchedAt === 'string');

    await writeFile(listPath, 'https://github.com/acme/alpha-repo\nhttps://github.com/acme/beta-repo\n', 'utf8');
    const refreshed = await api('POST', '/api/sources/' + BUILTIN_ID + '/refresh');
    assert.equal(refreshed.status, 200, JSON.stringify(refreshed.body));
    assert.equal(refreshed.body.source.error, null);
    assert.equal(refreshed.body.source.children.length, 2);
    const alphaChild = refreshed.body.source.children.find((child) => child.repoUrl === 'https://github.com/acme/alpha-repo');
    const betaChild = refreshed.body.source.children.find((child) => child.repoUrl === 'https://github.com/acme/beta-repo');
    assert.ok(alphaChild && betaChild);
    assert.equal(alphaChild.name, 'Alpha 仓库源');
    assert.equal(betaChild.name, 'Beta 仓库源');
    assert.equal(alphaChild.entryCount, 1);
    assert.equal(betaChild.entryCount, 1);
    assert.equal(alphaChild.error, null);
    assert.equal(betaChild.error, null);

    const catalog = await api('GET', '/api/catalog');
    const alphaEntry = catalog.body.items.find((item) => item.name === 'alpha-plugin');
    const betaEntry = catalog.body.items.find((item) => item.name === 'beta-plugin');
    assert.ok(alphaEntry && betaEntry, 'builtin child plugins aggregated');
    assert.equal(alphaEntry.sourceId, alphaChild.id);
    assert.equal(alphaEntry.sourceName, 'Alpha 仓库源');
    assert.equal(alphaEntry.parentSourceId, BUILTIN_ID);
    assert.equal(alphaEntry.parentSourceName, BUILTIN_FILE);
    assert.equal(betaEntry.sourceId, betaChild.id);
    assert.equal(betaEntry.sourceName, 'Beta 仓库源');
    assert.equal(betaEntry.parentSourceId, BUILTIN_ID);
    assert.equal(betaEntry.parentSourceName, BUILTIN_FILE);

    const deleted = await api('DELETE', '/api/sources/' + BUILTIN_ID);
    assert.equal(deleted.status, 400);
    assert.equal(deleted.body.error.code, 'builtin-source-readonly');
    const afterDelete = await api('GET', '/api/sources');
    const stillThere = afterDelete.body.sources.find((source) => source.id === BUILTIN_ID);
    assert.ok(stillThere, 'builtin source still present after rejected delete');
    assert.equal(stillThere.children.length, 2);

    const disabled = await api('POST', '/api/sources/' + BUILTIN_ID + '/enable', { enabled: false });
    assert.equal(disabled.status, 200);
    assert.equal(disabled.body.source.enabled, false);
    const catalogDisabled = await api('GET', '/api/catalog');
    assert.equal(
      catalogDisabled.body.items.some((item) => item.name === 'alpha-plugin' || item.name === 'beta-plugin'),
      false,
      'disabled builtin source hidden from catalog',
    );

    const enabled = await api('POST', '/api/sources/' + BUILTIN_ID + '/enable', { enabled: true });
    assert.equal(enabled.status, 200);
    assert.equal(enabled.body.source.enabled, true);
    const catalogEnabled = await api('GET', '/api/catalog');
    assert.ok(catalogEnabled.body.items.some((item) => item.name === 'alpha-plugin'));
    assert.ok(catalogEnabled.body.items.some((item) => item.name === 'beta-plugin'));
  } finally {
    await writeFile(listPath, '', 'utf8');
    await api('POST', '/api/sources/' + BUILTIN_ID + '/enable', { enabled: true });
    await api('POST', '/api/sources/' + BUILTIN_ID + '/refresh');
  }
});

async function copyJsTree(srcDir, destDir) {
  await mkdir(destDir, { recursive: true });
  const entries = await readdir(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    const src = join(srcDir, entry.name);
    if (entry.isDirectory()) await copyJsTree(src, join(destDir, entry.name));
    else if (entry.name.endsWith('.js')) {
      let text = await readFile(src, 'utf8');
      text = text.replace(/(from\s+['"])(\.\.?\/[^'"]+)\.js(['"])/g, '$1$2.mjs$3');
      await writeFile(join(destDir, entry.name.slice(0, -3) + '.mjs'), text, 'utf8');
    }
  }
}

function makeElement(id) {
  return {
    id: id || '',
    hidden: false,
    disabled: false,
    tabIndex: 0,
    value: '',
    textContent: '',
    className: '',
    innerHTML: '',
    style: {},
    dataset: {},
    attrs: Object.create(null),
    setAttribute(key, value) { this.attrs[key] = String(value); },
    getAttribute(key) { return Object.prototype.hasOwnProperty.call(this.attrs, key) ? this.attrs[key] : null; },
    removeAttribute(key) { delete this.attrs[key]; },
    hasAttribute(key) { return Object.prototype.hasOwnProperty.call(this.attrs, key); },
    addEventListener() {},
    querySelector() { return null; },
    querySelectorAll() { return []; },
    closest() { return null; },
    focus() { if (globalThis.document) globalThis.document.activeElement = this; },
    contains() { return false; },
  };
}

test('sources view: groups subscription and repository sources, marks built-in, hides its delete action', async () => {
  const { packageRoot } = state;
  const tempRoot = await mkdtemp(join(tmpdir(), 'mcode-sources-view-'));
  const prevDocument = globalThis.document;
  const prevLocalStorageDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  try {
    await copyJsTree(join(packageRoot, 'miniapp', 'client', 'js'), join(tempRoot, 'js'));
    const stateModule = await import(pathToFileURL(join(tempRoot, 'js', 'state.mjs')).href);
    const models = await import(pathToFileURL(join(tempRoot, 'js', 'models.mjs')).href);
    const sourcesView = await import(pathToFileURL(join(tempRoot, 'js', 'views', 'sources.mjs')).href);
    const { data, env } = stateModule;
    env.currentLang = 'zh';
    env.langMode = 'zh';

    const elements = new Map();
    const storage = new Map();
    globalThis.document = {
      activeElement: null,
      getElementById(id) {
        if (!elements.has(id)) elements.set(id, makeElement(id));
        return elements.get(id);
      },
      querySelector() { return null; },
      querySelectorAll() { return []; },
      documentElement: { lang: '', dataset: {}, style: { setProperty() {}, removeProperty() {}, getPropertyValue() { return ''; } } },
      title: '',
      body: { classList: { add() {}, remove() {} } },
    };
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      writable: true,
      value: {
        getItem(key) { return storage.has(key) ? storage.get(key) : null; },
        setItem(key, value) { storage.set(key, String(value)); },
        removeItem(key) { storage.delete(key); },
      },
    });

    const builtin = models.normalizeSource({ id: 'builtin-repo-list', url: 'minimax-plugin-repo-list.txt', kind: 'list', builtin: true, enabled: true, name: 'minimax-plugin-repo-list.txt', error: null, errorCode: '', entryCount: 1, childCount: 2, children: [{ id: 'builtin-repo-list:alpha00001', repoUrl: 'https://github.com/acme/alpha-repo', name: 'Alpha 仓库源', author: 'alpha', enabled: true, conflictDisabled: false, entryCount: 1, error: null, errorCode: null, lastFetchedAt: '2026-12-17T00:00:00Z' }, { id: 'builtin-repo-list:beta00002', repoUrl: 'https://github.com/acme/beta-repo', name: 'Beta 仓库源', author: 'beta', enabled: false, conflictDisabled: true, entryCount: 1, error: null, errorCode: null, lastFetchedAt: '2026-12-17T00:00:00Z' }], lastFetchedAt: null });
    const listSource = models.normalizeSource({ id: 'list-1', url: 'https://example.test/minimax-plugin-repo-list.txt', kind: 'list', enabled: true, name: 'custom-list.txt', error: null, entryCount: 0, childCount: 0, children: [], lastFetchedAt: null });
    const indexSource = models.normalizeSource({ id: 'idx-1', url: 'https://example.test/minimax-plugin-bazaar.json', kind: 'index', enabled: true, name: 'Example Index', author: 'tester', entryCount: 2, error: null, lastFetchedAt: null });
    assert.equal(builtin.builtin, true);
    assert.equal(listSource.builtin, false);
    assert.equal(indexSource.builtin, false);

    const fullConflict = models.normalizeConflict({
      id: 'builtin-repo-list:alpha00001::builtin-repo-list:beta00002',
      sourceA: { id: 'builtin-repo-list:alpha00001', name: 'Alpha 仓库源', url: 'https://github.com/acme/alpha-repo', kind: 'child', enabled: true, conflictDisabled: false, parentSourceId: 'builtin-repo-list', parentSourceName: 'minimax-plugin-repo-list.txt', parentBuiltin: true },
      sourceB: { id: 'builtin-repo-list:beta00002', name: 'Beta 仓库源', url: 'https://github.com/acme/beta-repo', kind: 'child', enabled: false, conflictDisabled: true, parentSourceId: 'builtin-repo-list', parentSourceName: 'minimax-plugin-repo-list.txt', parentBuiltin: true },
      nameOverlap: 100, versionOverlap: 100, sharedNameCount: 1, sharedVersionCount: 1,
      fullDuplicate: true, active: false, autoDisabledSourceId: 'builtin-repo-list:beta00002'
    });
    const partialConflict = models.normalizeConflict({
      id: 'builtin-repo-list:alpha00001::idx-1',
      sourceA: { id: 'builtin-repo-list:alpha00001', name: 'Alpha 仓库源', url: 'https://github.com/acme/alpha-repo', kind: 'child', enabled: true, conflictDisabled: false, parentSourceId: 'builtin-repo-list', parentSourceName: 'minimax-plugin-repo-list.txt' },
      sourceB: { id: 'idx-1', name: 'Example Index', url: 'https://example.test/minimax-plugin-bazaar.json', kind: 'source', enabled: true, conflictDisabled: false },
      nameOverlap: 50, versionOverlap: 0, sharedNameCount: 1, sharedVersionCount: 0,
      fullDuplicate: false, active: true, autoDisabledSourceId: null
    });
    data.sourcesLoaded = true;
    data.sourcesError = null;
    data.sources = [builtin, listSource, indexSource];
    data.sourceConflicts = [fullConflict];
    sourcesView.renderSources();

    const listEl = globalThis.document.getElementById('sources-list');
    let html = listEl.innerHTML;
    assert.equal(stateModule.ui.sourcesSection, 'subscriptions', 'sources default to the subscription section');
    assert.ok(html.includes('id="sources-nav"') && html.includes('role="tablist"'), 'source section nav rendered');
    assert.ok(html.includes('data-action="set-sources-section"') && html.includes('data-sources-tab="subscriptions"') && html.includes('data-sources-tab="repositories"'), 'source section tabs rendered');
    assert.ok(/id="sources-tab-subscriptions"[^>]*aria-selected="true"[^>]*tabindex="0"/.test(html), 'subscription tab selected by default');
    assert.ok(/id="sources-tab-repositories"[^>]*aria-selected="false"[^>]*tabindex="-1"/.test(html), 'repository tab not selected by default');
    const subTagStart = html.slice(html.indexOf('id="sources-pane-subscriptions"'), html.indexOf('>', html.indexOf('id="sources-pane-subscriptions"')));
    const repoTagStart = html.slice(html.indexOf('id="sources-pane-repositories"'), html.indexOf('>', html.indexOf('id="sources-pane-repositories"')));
    assert.ok(!subTagStart.includes('hidden'), 'subscription pane visible by default');
    assert.ok(repoTagStart.includes('hidden'), 'repository pane hidden by default');
    assert.ok(html.includes('role="tabpanel"'), 'panes expose the tabpanel role');
    assert.equal((html.match(/sources-nav-count/g) || []).length, 2, 'both tabs show their counts');
    assert.ok(html.includes('id="sources-conflicts"') && html.includes('role="alert"'), 'source conflict warning region rendered');
    assert.ok(html.indexOf('id="sources-nav"') < html.indexOf('id="sources-conflicts"'), 'conflict warning follows the source section nav');
    assert.ok(html.includes('来源冲突警告'), 'conflict warning title localised');
    assert.ok(html.includes('100%') && html.includes('已自动禁用'), 'full duplicate conflict shows 100% and the auto-disable text');
    assert.ok(html.includes('Beta 仓库源'), 'auto-disabled source named in the warning');
    assert.ok(html.includes('source-conflict-pill'), 'conflict badge rendered on cards');
    const subStart = html.indexOf('data-source-group="subscriptions"');
    const repoStart = html.indexOf('data-source-group="repositories"');
    assert.notEqual(subStart, -1, 'subscriptions group rendered');
    assert.notEqual(repoStart, -1, 'repositories group rendered');
    assert.ok(subStart < repoStart, 'subscriptions group precedes repositories group');
    const subHtml = html.slice(subStart, repoStart);
    const repoHtml = html.slice(repoStart);
    assert.ok(subHtml.includes('minimax-plugin-repo-list.txt'));
    assert.ok(subHtml.includes('custom-list.txt'));
    assert.ok(repoHtml.includes('Example Index'));
    assert.ok(!subHtml.includes('Alpha 仓库源'), 'child repository not nested in subscription card');
    assert.ok(!subHtml.includes('source-children'), 'subscription card no longer nests a child list');
    assert.ok(repoHtml.includes('Alpha 仓库源'), 'child repository rendered as a repository card');
    assert.ok(repoHtml.includes('https://github.com/acme/alpha-repo'));
    assert.ok(repoHtml.includes('来自订阅源：minimax-plugin-repo-list.txt'), 'child card names its subscription');
    assert.ok(html.includes('data-action="source-refresh" data-id="builtin-repo-list:alpha00001"'), 'child card can refresh');
    assert.ok(html.includes('data-action="source-toggle" data-id="builtin-repo-list:alpha00001"'), 'child card can toggle its own state');
    assert.ok(!html.includes('data-action="source-delete" data-id="builtin-repo-list:alpha00001"'), 'child card has no delete');
    assert.ok(html.includes('data-action="source-toggle" data-id="builtin-repo-list:beta00002"'), 'auto-disabled child keeps its toggle');
    assert.ok(!html.includes('data-action="source-delete" data-id="builtin-repo-list:beta00002"'), 'auto-disabled child has no delete');
    assert.ok(html.includes('与「Alpha 仓库源」完全重合，已自动禁用'), 'auto-disabled child card explains the conflict');
    assert.ok(repoHtml.includes('已停用'), 'auto-disabled child shows the disabled status pill');
    assert.ok(!subHtml.includes('Example Index'), 'index source not in subscription group');
    assert.ok(!repoHtml.includes('custom-list.txt'), 'list source not in repository group');
    assert.ok(html.includes('订阅源') && html.includes('插件仓库源'));
    assert.ok(html.includes('>内置<'), 'builtin badge rendered');
    assert.ok(html.includes('data-action="source-refresh" data-id="builtin-repo-list"'));
    assert.ok(html.includes('data-action="source-toggle" data-id="builtin-repo-list"'));
    assert.ok(!html.includes('data-action="source-delete" data-id="builtin-repo-list"'), 'builtin source has no delete action');
    assert.ok(html.includes('data-action="source-delete" data-id="idx-1"'), 'regular index source keeps delete');

    sourcesView.setSourcesSection('repositories');
    assert.equal(stateModule.ui.sourcesSection, 'repositories', 'setSourcesSection updates the active section');
    html = listEl.innerHTML;
    assert.ok(/id="sources-tab-repositories"[^>]*aria-selected="true"[^>]*tabindex="0"/.test(html), 'repository tab selected after switch');
    assert.ok(/id="sources-tab-subscriptions"[^>]*aria-selected="false"[^>]*tabindex="-1"/.test(html), 'subscription tab deselected after switch');
    const subTagAfter = html.slice(html.indexOf('id="sources-pane-subscriptions"'), html.indexOf('>', html.indexOf('id="sources-pane-subscriptions"')));
    const repoTagAfter = html.slice(html.indexOf('id="sources-pane-repositories"'), html.indexOf('>', html.indexOf('id="sources-pane-repositories"')));
    assert.ok(subTagAfter.includes('hidden'), 'subscription pane hidden after switch');
    assert.ok(!repoTagAfter.includes('hidden'), 'repository pane visible after switch');
    assert.ok(html.slice(html.indexOf('id="sources-pane-repositories"')).includes('Alpha 仓库源'), 'child repository card sits in the visible repository pane');

    data.sourceConflicts = [partialConflict];
    sourcesView.renderSources();
    html = listEl.innerHTML;
    assert.ok(html.includes('应用名称重合 50% · 同版本重合 0%'), 'partial conflict shows both overlap metrics');
    assert.ok(html.includes('存在内容重合，请结合来源信息人工确认'), 'partial conflict asks for manual review');
    assert.ok(html.includes('与「Example Index」重合：名称 50% · 同版本 0%'), 'child card notes the overlapping index source');
    assert.ok(html.includes('与「Alpha 仓库源」重合：名称 50% · 同版本 0%'), 'index card notes the overlapping child source');
    assert.equal((html.match(/source-conflict-note/g) || []).length, 2, 'only sources in the active conflict show a note');

    env.currentLang = 'en';
    sourcesView.renderSources();
    assert.equal(stateModule.ui.sourcesSection, 'repositories', 'language switch keeps the active source section');
    html = listEl.innerHTML;
    assert.ok(html.includes('Subscription sources'));
    assert.ok(html.includes('Plugin repository sources'));
    assert.ok(html.includes('Built-in'));
    assert.ok(html.includes('From subscription: minimax-plugin-repo-list.txt'));
    assert.ok(html.includes('Source conflict warning'));
    assert.ok(html.includes('Plugin name overlap 50%'));
    assert.ok(html.includes('Source conflict'));
    assert.ok(!html.includes('订阅源'));
    assert.ok(!html.includes('插件仓库源'));

    const prevFetch = globalThis.fetch;
    const requests = [];
    globalThis.fetch = async function (url, init) {
      const method = init && init.method ? init.method : 'GET';
      requests.push(method + ' ' + url);
      let body;
      if (url === '/api/sources/builtin-repo-list%3Aalpha00001/refresh' && method === 'POST') {
        body = { ok: true, source: { id: 'builtin-repo-list:alpha00001', url: 'https://github.com/acme/alpha-repo', repoUrl: 'https://github.com/acme/alpha-repo', kind: 'index', name: 'Alpha 仓库源', author: 'alpha', enabled: true, error: null, entryCount: 2, lastFetchedAt: '2026-12-18T00:00:00Z' } };
      } else if (url === '/api/sources' && method === 'GET') {
        body = { ok: true, sources: [builtin] };
      } else if (url.indexOf('/api/catalog') === 0 && method === 'GET') {
        body = { ok: true, items: [] };
      } else if (url === '/api/installed' && method === 'GET') {
        body = { ok: true, items: [] };
      } else {
        body = { ok: false, error: { code: 'not-found', message: 'not found' } };
      }
      return { ok: true, status: 200, async text() { return JSON.stringify(body); } };
    };
    try {
      await sourcesView.refreshSource('builtin-repo-list:alpha00001');
      assert.deepEqual(requests, [
        'POST /api/sources/builtin-repo-list%3Aalpha00001/refresh',
        'GET /api/sources',
        'GET /api/catalog?mode=sync',
        'GET /api/installed',
      ]);
      assert.equal(stateModule.ui.status.key, 'status.sourceRefreshed');
    } finally {
      globalThis.fetch = prevFetch;
    }

    data.sources = [indexSource];
    sourcesView.renderSources();
    html = listEl.innerHTML;
    assert.equal(stateModule.ui.sourcesSection, 'repositories', 'active section survives a data reload');
    assert.ok(html.includes('No subscription sources yet.'));
    assert.ok(html.includes('data-source-group="subscriptions"'));
    assert.ok(html.includes('data-source-group="repositories"'));
    const subTagFinal = html.slice(html.indexOf('id="sources-pane-subscriptions"'), html.indexOf('>', html.indexOf('id="sources-pane-subscriptions"')));
    const repoTagFinal = html.slice(html.indexOf('id="sources-pane-repositories"'), html.indexOf('>', html.indexOf('id="sources-pane-repositories"')));
    assert.ok(subTagFinal.includes('hidden'), 'empty subscription pane stays hidden while repositories is active');
    assert.ok(!repoTagFinal.includes('hidden'), 'repository pane stays visible after reload');
    assert.ok(html.slice(html.indexOf('id="sources-pane-repositories"')).includes('Example Index'), 'repository source rendered in the visible pane');
  } finally {
    if (prevDocument === undefined) delete globalThis.document; else globalThis.document = prevDocument;
    if (prevLocalStorageDescriptor) Object.defineProperty(globalThis, 'localStorage', prevLocalStorageDescriptor);
    else delete globalThis.localStorage;
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test('subscription coverage hides duplicate repository sources and restores them when uncovered', async () => {
  const listPath = join(state.pluginRoot, BUILTIN_FILE);
  const directUrl = 'https://github.com/acme/alpha-repo';
  const rawKey = '/acme/alpha-repo/HEAD/minimax-plugin-bazaar.json';
  let directId = null;
  try {
    await writeFile(listPath, '', 'utf8');
    const cleared = await api('POST', '/api/sources/' + BUILTIN_ID + '/refresh');
    assert.equal(cleared.status, 200, JSON.stringify(cleared.body));
    assert.equal(cleared.body.source.children.length, 0);

    const added = await api('POST', '/api/sources', { url: directUrl });
    assert.equal(added.status, 200, JSON.stringify(added.body));
    directId = added.body.source.id;
    assert.equal(added.body.source.kind, 'index');
    let sources = await api('GET', '/api/sources');
    assert.ok(sources.body.sources.some((source) => source.id === directId), 'direct source listed before coverage');
    let catalog = await api('GET', '/api/catalog');
    let alphaItems = catalog.body.items.filter((item) => item.name === 'alpha-plugin');
    assert.equal(alphaItems.length, 1);
    assert.equal(alphaItems[0].sourceId, directId);

    await writeFile(listPath, directUrl + '\n', 'utf8');
    const refreshed = await api('POST', '/api/sources/' + BUILTIN_ID + '/refresh');
    assert.equal(refreshed.status, 200, JSON.stringify(refreshed.body));
    const child = refreshed.body.source.children.find((item) => item.repoUrl === directUrl);
    assert.ok(child, JSON.stringify(refreshed.body.source.children));
    const childId = child.id;

    sources = await api('GET', '/api/sources');
    assert.equal(sources.body.sources.some((source) => source.id === directId), false, 'covered direct source hidden');
    assert.ok(sources.body.sources.some((source) => source.id === BUILTIN_ID), 'subscription source still listed');
    const persisted = JSON.parse(await readFile(join(state.dataDir, 'sources.json'), 'utf8'));
    assert.ok(persisted.sources.some((source) => source.id === directId), 'covered source config kept as fallback');

    catalog = await api('GET', '/api/catalog');
    alphaItems = catalog.body.items.filter((item) => item.name === 'alpha-plugin');
    assert.equal(alphaItems.length, 1, 'no duplicate catalog entries');
    assert.equal(alphaItems[0].sourceId, childId);
    assert.equal(alphaItems[0].parentSourceId, BUILTIN_ID);
    const bySubscription = await api('GET', '/api/catalog?source=' + encodeURIComponent(BUILTIN_ID));
    assert.equal(bySubscription.status, 200);
    assert.deepEqual(bySubscription.body.items, [], 'subscription source id does not expand its children');
    const byChild = await api('GET', '/api/catalog?source=' + encodeURIComponent(childId));
    assert.equal(byChild.body.items.filter((item) => item.name === 'alpha-plugin').length, 1);

    const rawBefore = githubRawFetchCounts[rawKey] ?? 0;
    const duplicate = await api('POST', '/api/sources', { url: directUrl });
    assert.equal(duplicate.status, 200, JSON.stringify(duplicate.body));
    assert.equal(duplicate.body.source.id, childId);
    assert.equal(duplicate.body.source.isChild, true);
    assert.equal(duplicate.body.source.parentSourceId, BUILTIN_ID);
    assert.equal(githubRawFetchCounts[rawKey] ?? 0, rawBefore + 1, 'covered add refetches the subscription child');
    assert.ok(typeof duplicate.body.source.lastFetchedAt === 'string', 'duplicate add returns refreshed child fields');
    sources = await api('GET', '/api/sources');
    assert.equal(sources.body.sources.some((source) => source.id === directId), false);

    const disabled = await api('POST', '/api/sources/' + BUILTIN_ID + '/enable', { enabled: false });
    assert.equal(disabled.status, 200);
    sources = await api('GET', '/api/sources');
    assert.ok(sources.body.sources.some((source) => source.id === directId), 'direct source restored when subscription disabled');
    catalog = await api('GET', '/api/catalog');
    alphaItems = catalog.body.items.filter((item) => item.name === 'alpha-plugin');
    assert.equal(alphaItems.length, 1);
    assert.equal(alphaItems[0].sourceId, directId);
    assert.equal(alphaItems[0].parentSourceId, null);

    const enabled = await api('POST', '/api/sources/' + BUILTIN_ID + '/enable', { enabled: true });
    assert.equal(enabled.status, 200);
    sources = await api('GET', '/api/sources');
    assert.equal(sources.body.sources.some((source) => source.id === directId), false);
    catalog = await api('GET', '/api/catalog');
    alphaItems = catalog.body.items.filter((item) => item.name === 'alpha-plugin');
    assert.equal(alphaItems.length, 1);
    assert.equal(alphaItems[0].sourceId, childId);
  } finally {
    await writeFile(listPath, '', 'utf8');
    await api('POST', '/api/sources/' + BUILTIN_ID + '/enable', { enabled: true });
    await api('POST', '/api/sources/' + BUILTIN_ID + '/refresh');
    if (directId) {
      await api('DELETE', '/api/sources/' + encodeURIComponent(directId));
      const remaining = await api('GET', '/api/sources');
      assert.equal(remaining.body.sources.some((source) => source.id === directId), false, 'direct source cleaned up');
    }
  }
});

const REMOTE_LIST_PATHS = builtinRemoteListUrls().map((url) => new URL(url).pathname);
const REMOTE_MAIN_PATH = REMOTE_LIST_PATHS[0];
const REMOTE_CACHE_PATH = () => join(state.dataDir, BUILTIN_REMOTE_LIST_CACHE);

function remoteRepoIndex(sourceName, pluginName) {
  return {
    schema_version: '1',
    source_info: { name: sourceName, author: 'tester' },
    plugins: {
      [pluginName]: {
        display_name: pluginName,
        desc: pluginName + ' fixture',
        categories: ['Tools'],
        releases: {
          '1.0.0': {
            download_url: state.httpBase + '/packages/alpha-plugin-1.0.0.zip',
            sha256: fixtures.alphaZip.sha256,
            size: fixtures.alphaZip.zip.length,
          },
        },
      },
    },
  };
}

async function resetBuiltinSource(listPath, routePaths) {
  await writeFile(listPath, '', 'utf8');
  for (const path of routePaths) githubRawRoutes.delete(path);
  await rm(REMOTE_CACHE_PATH(), { force: true });
  await api('POST', '/api/sources/' + BUILTIN_ID + '/enable', { enabled: true });
  const res = await api('POST', '/api/sources/' + BUILTIN_ID + '/refresh');
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body.source;
}

test('builtin subscription source merges remote repositories after the local list', async () => {
  const listPath = join(state.pluginRoot, BUILTIN_FILE);
  const gammaIndexPath = '/acme/gamma-repo/HEAD/minimax-plugin-bazaar.json';
  try {
    await writeFile(listPath, 'https://github.com/acme/alpha-repo\nhttps://github.com/acme/beta-repo\n', 'utf8');
    githubRawRoutes.set(REMOTE_MAIN_PATH, {
      status: 200,
      body: ['# remote list', 'https://github.com/acme/beta-repo', 'https://github.com/acme/gamma-repo', 'not-a-url'].join('\n'),
    });
    githubRawRoutes.set(gammaIndexPath, { status: 200, body: JSON.stringify(remoteRepoIndex('Gamma 仓库源', 'gamma-plugin')) });

    const refreshed = await api('POST', '/api/sources/' + BUILTIN_ID + '/refresh');
    assert.equal(refreshed.status, 200, JSON.stringify(refreshed.body));
    assert.equal(refreshed.body.source.error, null);
    assert.deepEqual(
      refreshed.body.source.children.map((child) => child.repoUrl),
      ['https://github.com/acme/alpha-repo', 'https://github.com/acme/beta-repo', 'https://github.com/acme/gamma-repo'],
      'local order first, remote additions appended, duplicate beta kept once',
    );
    const gamma = refreshed.body.source.children.find((child) => child.repoUrl === 'https://github.com/acme/gamma-repo');
    assert.ok(gamma);
    assert.equal(gamma.error, null);
    assert.equal(gamma.entryCount, 1);
    assert.ok((githubRawFetchCounts[REMOTE_MAIN_PATH] ?? 0) >= 1, 'remote list fetched from the production path');
    assert.equal((await readFile(REMOTE_CACHE_PATH(), 'utf8')).includes('gamma-repo'), true, 'remote list cached as last known good');

    const catalog = await api('GET', '/api/catalog');
    const gammaEntry = catalog.body.items.find((item) => item.name === 'gamma-plugin');
    assert.ok(gammaEntry, 'remote-added child plugin enters the catalog');
    assert.equal(gammaEntry.sourceId, gamma.id);
    assert.equal(gammaEntry.parentSourceId, BUILTIN_ID);
  } finally {
    await resetBuiltinSource(listPath, [REMOTE_MAIN_PATH, gammaIndexPath]);
  }
});

test('builtin subscription source ignores invalid or oversized remote lists', async () => {
  const listPath = join(state.pluginRoot, BUILTIN_FILE);
  try {
    await writeFile(listPath, 'https://github.com/acme/alpha-repo\n', 'utf8');
    githubRawRoutes.set(REMOTE_MAIN_PATH, {
      status: 200,
      body: 'https://example.com/not-github\nnot a url\n# comment\n',
    });
    let refreshed = await api('POST', '/api/sources/' + BUILTIN_ID + '/refresh');
    assert.equal(refreshed.status, 200, JSON.stringify(refreshed.body));
    assert.equal(refreshed.body.source.error, null, 'invalid remote lines never fail the source');
    assert.deepEqual(refreshed.body.source.children.map((child) => child.repoUrl), ['https://github.com/acme/alpha-repo']);
    assert.equal(
      refreshed.body.source.children.some((child) => child.repoUrl === 'https://example.com/not-github'),
      false,
      'invalid remote lines are not added as children',
    );

    await rm(REMOTE_CACHE_PATH(), { force: true });
    githubRawRoutes.set(REMOTE_MAIN_PATH, {
      status: 200,
      body: Array.from({ length: 501 }, (_, i) => 'https://github.com/acme/bulk-' + i).join('\n'),
    });
    refreshed = await api('POST', '/api/sources/' + BUILTIN_ID + '/refresh');
    assert.equal(refreshed.status, 200, JSON.stringify(refreshed.body));
    assert.equal(refreshed.body.source.error, null, 'oversized remote list degrades silently');
    assert.deepEqual(refreshed.body.source.children.map((child) => child.repoUrl), ['https://github.com/acme/alpha-repo']);
  } finally {
    await resetBuiltinSource(listPath, [REMOTE_MAIN_PATH]);
  }
});

test('builtin subscription source keeps the last known good remote list when the remote fails', async () => {
  const listPath = join(state.pluginRoot, BUILTIN_FILE);
  try {
    await writeFile(listPath, 'https://github.com/acme/alpha-repo\n', 'utf8');
    githubRawRoutes.set(REMOTE_MAIN_PATH, { status: 200, body: 'https://github.com/acme/beta-repo\n' });
    let refreshed = await api('POST', '/api/sources/' + BUILTIN_ID + '/refresh');
    assert.equal(refreshed.status, 200, JSON.stringify(refreshed.body));
    assert.deepEqual(
      refreshed.body.source.children.map((child) => child.repoUrl),
      ['https://github.com/acme/alpha-repo', 'https://github.com/acme/beta-repo'],
    );

    githubRawRoutes.set(REMOTE_MAIN_PATH, { status: 500, body: 'boom' });
    refreshed = await api('POST', '/api/sources/' + BUILTIN_ID + '/refresh');
    assert.equal(refreshed.status, 200, JSON.stringify(refreshed.body));
    assert.equal(refreshed.body.source.error, null, 'remote failure is silent');
    assert.deepEqual(
      refreshed.body.source.children.map((child) => child.repoUrl),
      ['https://github.com/acme/alpha-repo', 'https://github.com/acme/beta-repo'],
      'cached remote entries survive a temporary failure',
    );

    await rm(REMOTE_CACHE_PATH(), { force: true });
    refreshed = await api('POST', '/api/sources/' + BUILTIN_ID + '/refresh');
    assert.equal(refreshed.status, 200, JSON.stringify(refreshed.body));
    assert.deepEqual(
      refreshed.body.source.children.map((child) => child.repoUrl),
      ['https://github.com/acme/alpha-repo'],
      'without a cache only the local list is used',
    );
  } finally {
    await resetBuiltinSource(listPath, [REMOTE_MAIN_PATH]);
  }
});
