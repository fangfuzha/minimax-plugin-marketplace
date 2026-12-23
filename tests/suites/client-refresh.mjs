import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { state } from '../fixtures/marketplace-server.mjs';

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

function jsonResponse(status, payload) {
  return Promise.resolve({
    ok: status >= 200 && status < 300,
    status,
    async text() { return JSON.stringify(payload); },
  });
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
    getClientRects() { return [{ width: 10, height: 10 }]; },
    getBoundingClientRect() { return { left: 0, top: 0, width: 100, height: 40 }; },
    setPointerCapture() {},
    releasePointerCapture() {},
  };
}

test('client refresh button: hidden on market, sources reload posts refresh-all before reloading local data', async () => {
  const { packageRoot } = state;
  const tempRoot = await mkdtemp(join(tmpdir(), 'mcode-refresh-view-'));
  const prevFetch = globalThis.fetch;
  const prevDocument = globalThis.document;
  const prevLocalStorageDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  let feedback = null;
  try {
    await copyJsTree(join(packageRoot, 'miniapp', 'client', 'js'), join(tempRoot, 'js'));
    const stateModule = await import(pathToFileURL(join(tempRoot, 'js', 'state.mjs')).href);
    const shell = await import(pathToFileURL(join(tempRoot, 'js', 'shell.mjs')).href);
    feedback = await import(pathToFileURL(join(tempRoot, 'js', 'feedback.mjs')).href);
    const i18n = await import(pathToFileURL(join(tempRoot, 'js', 'i18n', 'index.mjs')).href);
    const sourcesView = await import(pathToFileURL(join(tempRoot, 'js', 'views', 'sources.mjs')).href);
    const installedView = await import(pathToFileURL(join(tempRoot, 'js', 'views', 'installed.mjs')).href);
    const models = await import(pathToFileURL(join(tempRoot, 'js', 'models.mjs')).href);
    const marketView = await import(pathToFileURL(join(tempRoot, 'js', 'views', 'market.mjs')).href);
    const drawerView = await import(pathToFileURL(join(tempRoot, 'js', 'views', 'drawer.mjs')).href);
    const pickerModule = await import(pathToFileURL(join(tempRoot, 'js', 'picker.mjs')).href);
    const { state: viewState, data, ui, env, hooks } = stateModule;
    env.currentLang = 'zh';
    env.langMode = 'zh';
    hooks.rerenderAll = shell.rerenderAll;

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
      contains(node) { return node !== null && node !== undefined; },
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

    const requests = [];
    let nextHandler = null;
    const sourcePayload = { id: 'src1', url: 'https://example.test/index.json', kind: 'index', enabled: true, error: null, entryCount: 1, name: 'Src One' };
    function defaultHandler(url, init) {
      const method = init && init.method ? init.method : 'GET';
      if (url === '/api/sources/refresh' && method === 'POST') {
        return jsonResponse(200, { ok: true, refreshed: 2, failed: 0, errors: [], sources: [] });
      }
      if (url === '/api/sources' && method === 'GET') {
        return jsonResponse(200, { ok: true, sources: [sourcePayload] });
      }
      if (url.indexOf('/api/catalog') === 0 && method === 'GET') {
        return jsonResponse(200, { ok: true, items: [] });
      }
      if (url === '/api/installed' && method === 'GET') {
        return jsonResponse(200, { ok: true, items: [] });
      }
      if (url === '/api/settings' && method === 'GET') {
        return jsonResponse(200, { ok: true, settings: { githubProxyUrls: [], githubTokenConfigured: false, autoCleanDownloads: false, autoSyncIntervalMinutes: 0, autoUpdateInstalled: true, selfUpdateEnabled: false, selfUpdateUrl: 'https://github.com/fangfuzha/minimax-plugin-marketplace' }, sync: { lastSyncAt: null, lastResult: null, running: false } });
      }
      if (url === '/api/storage' && method === 'GET') {
        return jsonResponse(200, { ok: true, dirs: [], totalSizeBytes: 0 });
      }
      if (url === '/api/about' && method === 'GET') {
        return jsonResponse(200, { ok: true, name: 'minimax-plugin-marketplace', displayName: '插件市场', version: '1.4.0', description: 'demo', repoUrl: 'https://github.com/fangfuzha/minimax-plugin-marketplace' });
      }
      if (url === '/api/logs?limit=200' && method === 'GET') {
        return jsonResponse(200, { ok: true, entries: [], total: 0 });
      }
      if (url === '/api/sources/src1/refresh' && method === 'POST') {
        return jsonResponse(200, { ok: true, source: { ...sourcePayload, name: 'Src One Refreshed', entryCount: 2 } });
      }
      return jsonResponse(404, { ok: false, error: { code: 'not-found', message: 'not found' } });
    }
    globalThis.fetch = function (url, init) {
      requests.push({ url, method: init && init.method ? init.method : 'GET', body: init && init.body ? JSON.parse(init.body) : undefined });
      const handler = nextHandler;
      nextHandler = null;
      return (handler || defaultHandler)(url, init);
    };

    const installedBtn = globalThis.document.getElementById('installed-refresh-btn');
    const installedLabel = globalThis.document.getElementById('installed-refresh-label');
    const sourcesBtn = globalThis.document.getElementById('sources-refresh-btn');
    const sourcesLabel = globalThis.document.getElementById('sources-refresh-label');
    const toolbar = globalThis.document.getElementById('toolbar');
    const toastEl = globalThis.document.getElementById('toast');
    const toastTextEl = globalThis.document.getElementById('toast-text');

    // 1) Market tab has no refresh action: panel refresh buttons keep their labels and refreshCurrent is a no-op.
    viewState.tab = 'market';
    viewState.q = 'demo';
    shell.updateRefreshButton();
    assert.equal(toolbar.hidden, false, 'toolbar visible on market tab');
    assert.equal(installedBtn.hidden, false, 'installed rescan button lives in its panel');
    assert.equal(sourcesBtn.hidden, false, 'sources reload button lives in its panel');
    assert.equal(installedLabel.textContent, '重新扫描');
    assert.equal(sourcesLabel.textContent, '重新加载源');
    await shell.refreshCurrent();
    assert.equal(requests.length, 0, 'market refresh does not fetch');
    assert.equal(ui.refreshing, false);
    assert.equal(viewState.q, 'demo');

    // 1b) Settings/logs are content pages: no refresh action; only the settings page hides the main toolbar.
    viewState.tab = 'settings';
    shell.updateViewTitle();
    shell.updateRefreshButton();
    assert.equal(toolbar.hidden, true, 'toolbar hidden on settings page');
    requests.length = 0;
    await shell.refreshCurrent();
    assert.equal(requests.length, 0, 'settings refresh does not fetch');
    viewState.tab = 'logs';
    shell.updateViewTitle();
    shell.updateRefreshButton();
    assert.equal(toolbar.hidden, false, 'toolbar visible on logs tab');
    await shell.refreshCurrent();
    assert.equal(requests.length, 0, 'logs refresh does not fetch');

    requests.length = 0;
    shell.switchTab('settings');
    await new Promise((resolveTick) => setTimeout(resolveTick, 10));
    assert.equal(viewState.tab, 'settings');
    assert.deepEqual(requests.map((item) => item.method + ' ' + item.url).sort(), [
      'GET /api/about',
      'GET /api/settings',
      'GET /api/storage',
    ]);
    assert.equal(toolbar.hidden, true, 'toolbar stays hidden after entering settings');
    assert.equal(globalThis.document.getElementById('view-title').textContent, '设置');
    assert.equal(globalThis.document.getElementById('panel-settings').hidden, false, 'settings panel visible');
    assert.equal(stateModule.loadView().tab, 'settings', 'saved view restores settings tab');
    assert.equal(JSON.parse(storage.get(stateModule.KEY_VIEW)).tab, 'settings', 'view storage persists settings tab');
    assert.equal(globalThis.document.getElementById('panel-logs').hidden, true, 'logs panel hidden on settings tab');
    assert.equal(stateModule.ui.settingsSection, 'appearance', 'entering settings keeps the current section when no update is available');
    const settingsHtmlOut = globalThis.document.getElementById('panel-settings').innerHTML;
    assert.ok(settingsHtmlOut.includes('data-group="accent"') && settingsHtmlOut.includes('data-settings-section="network"'), 'settings page rendered into content panel');
    assert.ok(settingsHtmlOut.includes('settings-nav') && settingsHtmlOut.includes('data-action="set-settings-section"'), 'settings page renders its own top navigation instead of the main toolbar');
    assert.ok(!settingsHtmlOut.includes('close-settings') && !settingsHtmlOut.includes('id="settings-title"'), 'settings page has no modal header');

    // v1.27: an available marketplace update guides the user straight to the sync section.
    ui.marketUpdate.updateAvailable = true;
    viewState.tab = 'market';
    shell.switchTab('settings');
    assert.equal(stateModule.ui.settingsSection, 'sync', 'available update opens the sync section on entering settings');
    ui.marketUpdate.updateAvailable = false;
    stateModule.ui.settingsSection = 'appearance';

    // Language switch rerenders the settings page and keeps the current tab.
    i18n.setLangMode('en');
    assert.equal(viewState.tab, 'settings', 'language switch keeps settings tab');
    assert.equal(globalThis.document.getElementById('view-title').textContent, 'Settings');
    assert.equal(globalThis.document.getElementById('panel-settings').hidden, false);
    assert.equal(toolbar.hidden, true, 'toolbar stays hidden after language switch');
    i18n.setLangMode('zh');
    assert.equal(viewState.tab, 'settings', 'switching back keeps settings tab');
    assert.equal(globalThis.document.getElementById('view-title').textContent, '设置');

    requests.length = 0;
    shell.switchTab('logs');
    await new Promise((resolveTick) => setTimeout(resolveTick, 10));
    assert.equal(viewState.tab, 'logs');
    assert.equal(requests[0].method + ' ' + requests[0].url, 'GET /api/logs?limit=200');
    assert.equal(toolbar.hidden, false, 'toolbar visible again after entering logs');
    assert.equal(globalThis.document.getElementById('view-title').textContent, '日志');
    assert.equal(globalThis.document.getElementById('panel-logs').hidden, false, 'logs panel visible');
    assert.equal(globalThis.document.getElementById('panel-settings').hidden, true, 'settings panel hidden on logs tab');
    assert.equal(stateModule.loadView().tab, 'logs', 'saved view restores logs tab');
    assert.ok(globalThis.document.getElementById('panel-logs').innerHTML.includes('data-action="logs-refresh"'), 'logs page rendered into content panel');

    // 2) Sources tab reload button lives in the panel and disables while refresh-all is in flight.
    requests.length = 0;
    viewState.tab = 'sources';
    shell.updateRefreshButton();
    assert.equal(sourcesBtn.hidden, false);
    assert.equal(sourcesBtn.getAttribute('aria-hidden'), null);
    assert.equal(sourcesBtn.disabled, false);
    assert.equal(sourcesLabel.textContent, '重新加载源');

    let releasePost;
    nextHandler = () => new Promise((resolvePost) => { releasePost = resolvePost; });
    const pending = shell.refreshCurrent();
    await new Promise((resolveTick) => setTimeout(resolveTick, 0));
    assert.equal(requests.length, 1);
    assert.equal(requests[0].method, 'POST');
    assert.equal(requests[0].url, '/api/sources/refresh');
    assert.equal(ui.refreshing, true);
    assert.equal(sourcesBtn.disabled, true);
    assert.equal(installedBtn.disabled, true, 'both panel refresh buttons disable while refreshing');
    assert.equal(sourcesLabel.hidden, true, 'busy sources button hides its text label');
    assert.equal(installedLabel.hidden, true, 'busy installed button hides its text label');
    assert.equal(sourcesBtn.getAttribute('aria-busy'), 'true', 'busy sources button reports aria-busy');
    assert.equal(installedBtn.getAttribute('aria-busy'), 'true', 'busy installed button reports aria-busy');
    assert.equal(sourcesBtn.style.width, '100px', 'busy sources button locks its pre-click width');
    assert.equal(installedBtn.style.width, '100px', 'busy installed button locks its pre-click width');
    assert.equal(sourcesBtn.getAttribute('aria-label'), '刷新中…', 'busy sources button keeps an accessible name');
    assert.equal(installedBtn.getAttribute('aria-label'), '刷新中…', 'busy installed button keeps an accessible name');
    releasePost({
      ok: true,
      status: 200,
      async text() { return JSON.stringify({ ok: true, refreshed: 2, failed: 1, errors: [{ sourceId: 'bad', code: 'fetch-failed', message: 'boom' }], sources: [] }); },
    });
    await pending;
    assert.deepEqual(requests.map((item) => item.method + ' ' + item.url), [
      'POST /api/sources/refresh',
      'GET /api/sources',
      'GET /api/catalog?mode=cacheOnly',
      'GET /api/catalog?q=demo&mode=cacheOnly',
      'GET /api/installed',
    ]);
    assert.equal(ui.refreshing, false);
    assert.equal(sourcesBtn.disabled, false);
    assert.equal(sourcesLabel.textContent, '重新加载源');
    assert.equal(sourcesLabel.hidden, false, 'sources label returns after refresh');
    assert.equal(installedBtn.disabled, false);
    assert.equal(installedLabel.textContent, '重新扫描');
    assert.equal(installedLabel.hidden, false, 'installed label returns after refresh');
    assert.equal(sourcesBtn.style.width, '', 'sources width lock cleared');
    assert.equal(installedBtn.style.width, '', 'installed width lock cleared');
    assert.equal(sourcesBtn.getAttribute('aria-busy'), 'false');
    assert.equal(sourcesBtn.getAttribute('aria-label'), '重新加载源');
    assert.equal(installedBtn.getAttribute('aria-label'), '重新扫描');
    assert.equal(ui.status.key, 'status.reloadedSourcesWithErrors');
    assert.deepEqual(ui.status.vars, { count: 2, failed: 1 });
    assert.equal(ui.status.kind, 'warning');
    assert.equal(toastTextEl.textContent, '已重新加载 2 个源，1 个失败。');
    assert.equal(toastEl.hidden, false, 'warning toast is visible');
    assert.ok(toastEl.className.includes('toast-warning'), 'toast carries warning kind class');
    assert.equal(viewState.tab, 'sources');
    assert.equal(viewState.q, 'demo', 'refresh keeps current tab and search state');
    viewState.q = '';

    // 3) Successful refresh-all reports the localised count summary.
    requests.length = 0;
    await shell.refreshCurrent();
    assert.deepEqual(requests.map((item) => item.method + ' ' + item.url), [
      'POST /api/sources/refresh',
      'GET /api/sources',
      'GET /api/catalog?mode=sync',
      'GET /api/installed',
    ]);
    assert.equal(ui.status.key, 'status.reloadedSources');
    assert.deepEqual(ui.status.vars, { count: 2 });
    assert.equal(ui.status.kind, 'success');
    assert.equal(toastTextEl.textContent, '已重新加载 2 个源。');
    assert.equal(toastEl.hidden, false, 'success toast is visible');
    assert.ok(toastEl.className.includes('toast-success'), 'toast carries success kind class');

    // 4) Refresh-all API failure reports an error but still reloads local data.
    requests.length = 0;
    nextHandler = () => jsonResponse(500, { ok: false, error: { code: 'refresh-failed', message: 'boom' } });
    await shell.refreshCurrent();
    assert.deepEqual(requests.map((item) => item.method + ' ' + item.url), [
      'POST /api/sources/refresh',
      'GET /api/sources',
      'GET /api/catalog?mode=sync',
      'GET /api/installed',
    ]);
    assert.equal(ui.status.key, 'status.reloadSourcesFailed');
    assert.equal(ui.status.kind, 'error');
    assert.ok(toastTextEl.textContent.startsWith('重新加载源失败：'));
    assert.ok(toastEl.className.includes('toast-error'), 'toast carries error kind class');
    assert.equal(ui.refreshing, false);
    assert.equal(sourcesBtn.disabled, false);

    // 5) Installed tab keeps its rescan button in its panel head and disables it while rescanning.
    viewState.tab = 'installed';
    shell.updateRefreshButton();
    assert.equal(installedBtn.hidden, false);
    assert.equal(installedBtn.disabled, false);
    assert.equal(installedLabel.textContent, '重新扫描');
    requests.length = 0;
    let releaseInstalled;
    nextHandler = () => new Promise((resolveGet) => { releaseInstalled = resolveGet; });
    const pendingInstalled = shell.refreshCurrent();
    await new Promise((resolveTick) => setTimeout(resolveTick, 0));
    assert.equal(ui.refreshing, true);
    assert.equal(installedBtn.disabled, true);
    assert.equal(installedLabel.hidden, true);
    assert.equal(installedBtn.getAttribute('aria-busy'), 'true');
    assert.equal(installedBtn.style.width, '100px');
    assert.equal(installedBtn.getAttribute('aria-label'), '刷新中…');
    releaseInstalled({ ok: true, status: 200, async text() { return JSON.stringify({ ok: true, items: [] }); } });
    await pendingInstalled;
    assert.deepEqual(requests.map((item) => item.method + ' ' + item.url), ['GET /api/installed']);
    assert.equal(ui.refreshing, false);
    assert.equal(installedBtn.disabled, false);
    assert.equal(installedLabel.textContent, '重新扫描');
    assert.equal(installedLabel.hidden, false);
    assert.equal(installedBtn.style.width, '');
    assert.equal(installedBtn.getAttribute('aria-label'), '重新扫描');
    assert.equal(ui.status.key, 'status.updatedInstalled');

    // 5b) The market source filter and source warning only consume repository sources:
    // standalone index sources plus subscription children, never the subscription list itself.
    const parent = {
      id: 'list1', url: 'https://example.test/list.txt', kind: 'list', name: 'Sub List',
      enabled: true, error: 'list boom', errorCode: '', entryCount: null, lastFetchedAt: null,
      children: [{ id: 'child1', repoUrl: 'https://github.com/acme/child-repo', name: 'Child Repo', enabled: true, error: 'child boom', errorCode: '', entryCount: 1, lastFetchedAt: null }],
    };
    data.sources = [parent, sourcePayload];
    data.sourcesLoaded = true;
    viewState.source = '';
    marketView.renderSourceOptions();
    const sourceMenu = globalThis.document.getElementById('market-source-menu');
    const sourceValue = globalThis.document.getElementById('market-source-value');
    assert.ok(sourceMenu.innerHTML.includes('data-value="child1"') && sourceMenu.innerHTML.includes('Child Repo'), 'subscription child is a source option');
    assert.ok(sourceMenu.innerHTML.includes('data-value="src1"'), 'standalone index source is a source option');
    assert.equal(sourceMenu.innerHTML.includes('data-value="list1"'), false, 'subscription list source is never a source option');
    assert.equal(sourceValue.textContent, '全部来源', 'trigger shows the all-sources label when unfiltered');
    ui.openPicker = 'market-source';
    marketView.renderSourceOptions();
    assert.equal(globalThis.document.getElementById('market-source').getAttribute('aria-expanded'), 'true', 'open picker expands its trigger');
    assert.equal(sourceMenu.hidden, false, 'open picker shows its menu');
    ui.openPicker = null;
    marketView.renderSourceOptions();
    assert.equal(globalThis.document.getElementById('market-source').getAttribute('aria-expanded'), 'false', 'closed picker collapses its trigger');
    assert.equal(sourceMenu.hidden, true, 'closed picker hides its menu');

    // The shared picker module toggles open/closed, restores focus and handles its own keys.
    ui.openPicker = null;
    globalThis.document.activeElement = null;
    assert.equal(pickerModule.togglePicker('market-source'), true, 'togglePicker opens a picker');
    assert.equal(ui.openPicker, 'market-source');
    assert.equal(globalThis.document.getElementById('market-source').getAttribute('aria-expanded'), 'true');
    assert.equal(sourceMenu.hidden, false);
    assert.equal(pickerModule.togglePicker('market-source'), false, 'togglePicker on the same picker closes it');
    assert.equal(ui.openPicker, null);
    assert.equal(sourceMenu.hidden, true);
    assert.equal(globalThis.document.activeElement, globalThis.document.getElementById('market-source'), 'closing restores focus to the trigger');
    pickerModule.togglePicker('market-source');
    const escEvent = { key: 'Escape', target: globalThis.document.getElementById('market-source'), prevented: false, stopped: false, preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; } };
    assert.equal(pickerModule.handlePickerKey(escEvent), true, 'Escape is handled by the open picker');
    assert.equal(escEvent.prevented, true);
    assert.equal(escEvent.stopped, true);
    assert.equal(ui.openPicker, null);
    assert.equal(sourceMenu.hidden, true);
    assert.equal(globalThis.document.activeElement, globalThis.document.getElementById('market-source'), 'Escape restores focus to the trigger');
    globalThis.document.activeElement = null;
    const sourceTrigger = globalThis.document.getElementById('market-source');
    sourceTrigger.setAttribute('data-action', 'toggle-picker');
    sourceTrigger.setAttribute('data-picker-id', 'market-source');
    const downEvent = { key: 'ArrowDown', target: sourceTrigger, prevented: false, preventDefault() { this.prevented = true; } };
    assert.equal(pickerModule.handlePickerKey(downEvent), true, 'ArrowDown on a closed trigger opens the picker');
    assert.equal(downEvent.prevented, true);
    assert.equal(ui.openPicker, 'market-source');
    assert.equal(sourceMenu.hidden, false);
    pickerModule.closePicker(false);
    assert.equal(ui.openPicker, null);
    assert.equal(sourceMenu.hidden, true);
    const originalQsa = sourceMenu.querySelectorAll;
    const fakeOptions = [0, 1, 2].map(() => ({ focused: false, getAttribute(key) { return key === 'data-action' ? 'pick-option' : null; }, focus() { this.focused = true; } }));
    sourceMenu.querySelectorAll = (sel) => (sel === '[data-action="pick-option"]' ? fakeOptions : []);
    pickerModule.togglePicker('market-source');
    const optionDownEvent = { key: 'ArrowDown', target: fakeOptions[0], prevented: false, preventDefault() { this.prevented = true; } };
    assert.equal(pickerModule.handlePickerKey(optionDownEvent), true, 'ArrowDown moves focus to the next option');
    assert.equal(fakeOptions[1].focused, true);
    assert.equal(optionDownEvent.prevented, true);
    const optionEndEvent = { key: 'End', target: fakeOptions[0], prevented: false, preventDefault() { this.prevented = true; } };
    assert.equal(pickerModule.handlePickerKey(optionEndEvent), true, 'End jumps to the last option');
    assert.equal(fakeOptions[2].focused, true);
    const optionHomeEvent = { key: 'Home', target: fakeOptions[2], prevented: false, preventDefault() { this.prevented = true; } };
    assert.equal(pickerModule.handlePickerKey(optionHomeEvent), true, 'Home jumps to the first option');
    assert.equal(fakeOptions[0].focused, true);
    sourceMenu.querySelectorAll = originalQsa;
    pickerModule.closePicker(false);

    // Open menus stay inside the viewport: right-align near the right edge, flip above near the bottom.
    const prevWindow = globalThis.window;
    const rectTrigger = globalThis.document.getElementById('market-source');
    const originalTriggerRect = rectTrigger.getBoundingClientRect;
    const originalMenuRect = sourceMenu.getBoundingClientRect;
    try {
      globalThis.window = { innerWidth: 600, innerHeight: 600 };
      rectTrigger.getBoundingClientRect = () => ({ left: 480, right: 580, top: 40, bottom: 72, width: 100, height: 32 });
      sourceMenu.getBoundingClientRect = () => ({ left: 0, top: 0, width: 220, height: 160 });
      pickerModule.togglePicker('market-source');
      assert.equal(sourceMenu.getAttribute('data-align'), 'end', 'menu right-aligns when it would overflow the right edge');
      assert.equal(sourceMenu.getAttribute('data-flip'), null, 'no vertical flip when there is room below');
      rectTrigger.getBoundingClientRect = () => ({ left: 20, right: 120, top: 20, bottom: 52, width: 100, height: 32 });
      pickerModule.positionPickerMenu('market-source');
      assert.equal(sourceMenu.getAttribute('data-align'), null, 'repositioning recomputes the horizontal alignment after a geometry change');
      assert.equal(sourceMenu.getAttribute('data-flip'), null, 'repositioning keeps the vertical placement when there is room');
      pickerModule.closePicker(false);

      rectTrigger.getBoundingClientRect = () => ({ left: 100, right: 200, top: 560, bottom: 592, width: 100, height: 32 });
      pickerModule.togglePicker('market-source');
      assert.equal(sourceMenu.getAttribute('data-flip'), 'up', 'menu flips above the trigger near the bottom edge');
      assert.equal(sourceMenu.getAttribute('data-align'), null, 'no horizontal shift when the menu fits');
      pickerModule.closePicker(false);

      rectTrigger.getBoundingClientRect = () => ({ left: 20, right: 120, top: 20, bottom: 52, width: 100, height: 32 });
      pickerModule.togglePicker('market-source');
      assert.equal(sourceMenu.getAttribute('data-align'), null, 'no right alignment when there is room on the right');
      assert.equal(sourceMenu.getAttribute('data-flip'), null, 'no flip when there is room below');
      pickerModule.closePicker(false);
      assert.equal(ui.openPicker, null, 'viewport positioning leaves the picker closed');
    } finally {
      rectTrigger.getBoundingClientRect = originalTriggerRect;
      sourceMenu.getBoundingClientRect = originalMenuRect;
      if (prevWindow === undefined) delete globalThis.window; else globalThis.window = prevWindow;
    }

    assert.equal(models.sourceById('child1').isChild, true, 'sourceById resolves subscription children');
    assert.equal(models.sourceById('child1').parentSourceId, 'list1');
    assert.equal(models.sourceById('list1').kind, 'list', 'sourceById still resolves top-level list sources');
    assert.equal(models.flattenRepositorySources(data.sources).length, 2, 'flatten yields one child plus one standalone source');

    // The market warning shows child errors, never the subscription list's own fetch error.
    data.catalogLoaded = true;
    data.catalog = [];
    data.catalogFetching = false;
    marketView.renderMarket();
    const warningEl = globalThis.document.getElementById('market-sources-warning');
    assert.ok(warningEl.innerHTML.includes('child boom') && warningEl.innerHTML.includes('Child Repo'), 'child source error is shown');
    assert.equal(warningEl.innerHTML.includes('list boom'), false, 'subscription error is not shown in the market');

    // Selecting a child queries the catalog by the child id.
    requests.length = 0;
    viewState.source = 'child1';
    await marketView.loadCatalog();
    assert.ok(requests.some((item) => item.url === '/api/catalog?source=child1&mode=cacheOnly'), 'catalog is queried by child id');

    // Permission filter: picker options, request parameters, persistence and card pills.
    viewState.q = '';
    viewState.category = '';
    viewState.source = '';
    viewState.permission = 'all';
    marketView.renderPermissionOptions();
    const permMenu = globalThis.document.getElementById('market-permission-menu');
    const permValue = globalThis.document.getElementById('market-permission-value');
    assert.ok(permMenu.innerHTML.includes('data-value="has"') && permMenu.innerHTML.includes('data-value="zero"') && permMenu.innerHTML.includes('data-value="unknown"'), 'permission picker lists all four filters');
    assert.equal(permValue.textContent, '全部权限', 'permission picker defaults to all');
    requests.length = 0;
    await marketView.loadCatalog();
    assert.ok(requests.some((item) => item.url === '/api/catalog?mode=sync'), 'default catalog request carries no permission parameters');
    assert.equal(requests.some((item) => item.url.indexOf('permission=') !== -1), false, 'all never sends permission or withPermissions');
    viewState.permission = 'has';
    requests.length = 0;
    await marketView.loadCatalog();
    assert.ok(requests.some((item) => item.url === '/api/catalog?permission=has&withPermissions=1&mode=cacheOnly'), 'permission filter requests permission fields');
    stateModule.saveViewNow();
    assert.equal(JSON.parse(storage.get(stateModule.KEY_VIEW)).permission, 'has', 'permission filter is persisted');
    viewState.permission = 'all';
    marketView.renderPermissionOptions();

    data.catalogLoaded = true;
    data.catalogFetching = false;
    data.catalog = [
      { name: 'perm-high-item', displayName: 'Perm High', sourceId: 'src1', sourceName: 'Src One', latestVersion: '1.0.0', versions: ['1.0.0'], permissionsAudit: { permissions: [{ id: 'agent:run', risk: 'high' }], permissionsValid: true, permissionsKnown: true }, permissionsFrom: 'index' },
      { name: 'perm-none-item', displayName: 'Perm None', sourceId: 'src1', sourceName: 'Src One', latestVersion: '1.0.0', versions: ['1.0.0'], permissionsAudit: { permissions: [], permissionsValid: true, permissionsKnown: true }, permissionsFrom: 'index' },
      { name: 'perm-unknown-item', displayName: 'Perm Unknown', sourceId: 'src1', sourceName: 'Src One', latestVersion: '1.0.0', versions: ['1.0.0'], permissionsAudit: null, permissionsFrom: null }
    ];
    marketView.renderMarket();
    const permGrid = globalThis.document.getElementById('market-grid');
    assert.ok(permGrid.innerHTML.includes('pill-danger') && permGrid.innerHTML.includes('1 项权限'), 'known permissions use the highest-risk pill');
    assert.ok(permGrid.innerHTML.includes('pill-success') && permGrid.innerHTML.includes('无额外权限'), 'empty permissions use the success pill');
    assert.ok(permGrid.innerHTML.includes('权限未核实'), 'unknown permissions use the muted pill');
    const cardHtml = permGrid.innerHTML;
    assert.ok(cardHtml.includes('<span class="pill pill-muted card-version">v1.0.0</span>'), 'market cards show the version pill');
    assert.ok(cardHtml.indexOf('card-badges') < cardHtml.indexOf('card-version'), 'version pill sits in the bottom-right badges');
    const cardTops = cardHtml.match(/<div class="card-top">[\s\S]*?<p class="card-desc">/g) || [];
    assert.ok(cardTops.length === 3 && cardTops.every((top) => !top.includes('card-version')), 'top row no longer carries the version');

    // Card badges de-duplicate the version: one plain version pill, status pills carry no latest version.
    data.catalog = [
      { name: 'same-version-item', displayName: 'Same Version', sourceId: 'src1', sourceName: 'Src One', latestVersion: '1.0.0', versions: ['1.0.0'], installedVersion: '1.0.0' },
      { name: 'old-version-item', displayName: 'Old Version', sourceId: 'src1', sourceName: 'Src One', latestVersion: '1.1.0', versions: ['1.1.0', '1.0.0'], installedVersion: '1.0.0' },
      { name: 'not-installed-item', displayName: 'Not Installed', sourceId: 'src1', sourceName: 'Src One', latestVersion: '2.0.0', versions: ['2.0.0'] }
    ];
    marketView.renderMarket();
    const badgeGrid = globalThis.document.getElementById('market-grid').innerHTML;
    const badgeCards = badgeGrid.match(/<article class="plugin-card">[\s\S]*?<\/article>/g) || [];
    const cardOf = (name) => badgeCards.find((card) => card.includes('data-name="' + name + '"')) || '';
    const sameCard = cardOf('same-version-item');
    assert.equal((sameCard.match(/v1\.0\.0/g) || []).length, 1, 'installed-at-latest card shows the version only once');
    assert.ok(sameCard.includes('>已安装</span>') && !sameCard.includes('已安装 v1.0.0'), 'installed-at-latest card shows a plain installed pill');
    const oldCard = cardOf('old-version-item');
    assert.ok(oldCard.includes('<span class="pill pill-muted card-version">v1.1.0</span>') && oldCard.includes('已安装 v1.0.0') && oldCard.includes('>可更新</span>'), 'outdated card shows latest, installed and update pills');
    assert.equal((oldCard.match(/v1\.1\.0/g) || []).length, 1, 'outdated card repeats the latest version only in the version pill');
    assert.equal(oldCard.includes('可更新至'), false, 'outdated card does not repeat the latest version in the update pill');
    const freshCard = cardOf('not-installed-item');
    assert.ok(freshCard.includes('<span class="pill pill-muted card-version">v2.0.0</span>') && !freshCard.includes('已安装'), 'not-installed card shows only the version pill');

    // A persisted filter pointing at a subscription id is cleared and saved.
    viewState.source = 'list1';
    marketView.renderSourceOptions();
    assert.equal(viewState.source, '', 'invalid persisted source filter is cleared');
    assert.equal(JSON.parse(storage.get(stateModule.KEY_VIEW)).source, '', 'cleared filter is persisted');

    // loadSources prunes the stale filter and reloads the unfiltered catalog.
    viewState.source = 'list1';
    requests.length = 0;
    await sourcesView.loadSources();
    assert.equal(viewState.source, '');
    assert.ok(requests.some((item) => item.url === '/api/catalog?mode=sync'), 'stale filter triggers an unfiltered catalog reload');

    // 6) Single source refresh posts to the per-source route then reloads sources, catalog and installed.
    viewState.tab = 'sources';
    data.sources = [{
      id: 'src1', url: 'https://example.test/index.json', kind: 'index', name: 'Src One', author: '',
      enabled: true, error: null, errorCode: '', entryCount: 1, lastFetchedAt: null, childCount: null, children: [],
    }];
    const sourceButton = makeElement('');
    sourceButton.getBoundingClientRect = () => ({ left: 0, top: 0, width: 64, height: 26 });
    let releaseSource;
    nextHandler = () => new Promise((resolveSource) => { releaseSource = resolveSource; });
    const pendingSource = sourcesView.refreshSource('src1', sourceButton);
    await new Promise((resolveTick) => setTimeout(resolveTick, 0));
    const busySourceHtml = globalThis.document.getElementById('sources-list').innerHTML;
    assert.ok(busySourceHtml.includes('aria-busy="true"') && busySourceHtml.includes('refresh-icon'), 'busy source card renders the refresh icon');
    assert.ok(busySourceHtml.includes('style="width:64px"'), 'busy source card keeps the measured button width');
    assert.ok(!busySourceHtml.includes('>刷新中…<'), 'busy source card hides the refreshing text');
    releaseSource({ ok: true, status: 200, async text() { return JSON.stringify({ ok: true, source: sourcePayload }); } });
    await pendingSource;
    assert.equal(ui.refreshWidths['source-src1'], undefined, 'source width lock cleared after refresh');
    const idleSourceHtml = globalThis.document.getElementById('sources-list').innerHTML;
    assert.ok(idleSourceHtml.includes('>刷新</button>') && !idleSourceHtml.includes('refresh-icon'), 'source card returns to its text label');

    requests.length = 0;
    await sourcesView.refreshSource('src1');
    assert.deepEqual(requests.map((item) => item.method + ' ' + item.url), [
      'POST /api/sources/src1/refresh',
      'GET /api/sources',
      'GET /api/catalog?mode=sync',
      'GET /api/installed',
    ]);
    assert.equal(ui.status.key, 'status.sourceRefreshed');
    assert.deepEqual(ui.status.vars, { name: 'Src One' });
    assert.equal(ui.sourceBusy.src1, undefined);

    // A stale detail response (success or failure) never writes into a newer drawer for the same plugin.
    let resolveFirst;
    nextHandler = () => new Promise((resolve) => { resolveFirst = resolve; });
    const firstOpen = drawerView.openDrawer('s1', 'demo');
    nextHandler = () => jsonResponse(200, { ok: true, plugin: { name: 'demo', sourceId: 's1', versions: ['1.0.0'], latestVersion: '1.0.0' } });
    await drawerView.openDrawer('s1', 'demo');
    resolveFirst({ ok: true, status: 200, async text() { return JSON.stringify({ ok: true, plugin: { name: 'demo', sourceId: 's1', versions: ['2.0.0'], latestVersion: '2.0.0' } }); } });
    await firstOpen;
    assert.deepEqual(viewState.drawer.detail.versions, ['1.0.0'], 'stale success response does not overwrite the newer drawer');
    let rejectFirst;
    nextHandler = () => new Promise((resolve, reject) => { rejectFirst = reject; });
    const failedOpen = drawerView.openDrawer('s1', 'demo');
    nextHandler = () => jsonResponse(200, { ok: true, plugin: { name: 'demo', sourceId: 's1', versions: ['3.0.0'], latestVersion: '3.0.0' } });
    await drawerView.openDrawer('s1', 'demo');
    rejectFirst(new Error('boom'));
    await failedOpen;
    assert.equal(viewState.drawer.error, null, 'stale failure does not blank the newer drawer');
    assert.deepEqual(viewState.drawer.detail.versions, ['3.0.0']);
    data.failures.detail = { network: true };
    drawerView.closeDrawer();
    assert.equal(data.failures.detail, undefined, 'closing the drawer clears the detail failure banner');

    // Preview directory: downloaded versions are recognised, openable and updated after an install.
    nextHandler = () => jsonResponse(200, {
      ok: true,
      plugin: {
        name: 'demo', sourceId: 's1', versions: ['1.0.0', '2.0.0'], latestVersion: '2.0.0',
        inbox: { versions: ['1.0.0'], entries: [{ version: '1.0.0', entry: 'demo-1.0.0' }] }
      }
    });
    await drawerView.openDrawer('s1', 'demo');
    assert.deepEqual(viewState.drawer.detail.inbox, { versions: ['1.0.0'], entries: [{ version: '1.0.0', entry: 'demo-1.0.0' }] }, 'detail model keeps the preview directory entries');
    assert.deepEqual(models.normalizeDetail({ plugin: { name: 'plain' } }).inbox, { versions: [], entries: [] }, 'missing preview info falls back to empty lists');
    assert.deepEqual(models.normalizeDetail({ plugin: { name: 'bad', inbox: { versions: [1, '2.0.0'], entries: [{ version: '2.0.0', entry: 'bad-2.0.0' }, { version: '', entry: 'skip' }] } } }).inbox, { versions: ['2.0.0'], entries: [{ version: '2.0.0', entry: 'bad-2.0.0' }] }, 'invalid preview entries are dropped and versions stay strings');
    assert.equal(models.normalizeInstallResult({ ok: true, inboxEntry: 'demo-2.0.0' }, 'inbox').inboxEntry, 'demo-2.0.0', 'install result keeps the preview entry name');
    assert.equal(models.normalizeInstallResult({ ok: true }, 'inbox').inboxEntry, '', 'missing preview entry name becomes an empty string');

    assert.equal(viewState.drawer.tab, 'install', 'drawer opens on the install tab');
    let drawerHtml = globalThis.document.getElementById('drawer').innerHTML;
    assert.ok(drawerHtml.includes('class="drawer-overview"') && drawerHtml.indexOf('drawer-overview') < drawerHtml.indexOf('drawer-nav'), 'overview renders above the tab navigation');
    assert.ok(!drawerHtml.includes('drawer-pane-overview') && !drawerHtml.includes('drawer-pane-versions'), 'overview and versions are no longer panes');
    assert.ok(drawerHtml.includes('id="drawer-pane-install"') && drawerHtml.includes('data-picker-id="version-select"') && drawerHtml.includes('data-action="install-inbox"') && drawerHtml.includes('data-action="install-direct"'), 'install pane holds the version picker and install actions');
    assert.ok(!drawerHtml.includes('id="drawer-tab-readme"'), 'no README tab without a readme URL');
    drawerView.setDrawerTab('package');
    assert.equal(viewState.drawer.tab, 'package');
    drawerView.setDrawerTab('overview');
    assert.equal(viewState.drawer.tab, 'install', 'legacy overview tab falls back to install');
    drawerView.setDrawerTab('versions');
    assert.equal(viewState.drawer.tab, 'install', 'legacy versions tab falls back to install');
    drawerView.setDrawerTab('readme');
    assert.equal(viewState.drawer.tab, 'install', 'README tab falls back when the plugin has no README');
    drawerView.setDrawerTab('install');
    let installHtml = globalThis.document.getElementById('drawer').innerHTML;
    assert.ok(!installHtml.includes('data-action="open-inbox"'), 'no open button when the selected version was not downloaded');
    assert.ok(installHtml.includes('>下载到预览目录</button>'), 'inbox button uses the download label');
    drawerView.changeVersion('1.0.0');
    installHtml = globalThis.document.getElementById('drawer').innerHTML;
    assert.ok(installHtml.includes('已下载到预览目录（v1.0.0）'), 'downloaded version shows its badge');
    assert.ok(installHtml.includes('data-action="open-inbox"') && installHtml.includes('data-entry="demo-1.0.0"') && installHtml.includes('data-focus-key="open-inbox-pane"'), 'downloaded version offers the open shortcut');
    assert.ok(installHtml.includes('>重新下载到预览目录</button>'), 'downloaded version offers a redownload label');
    drawerView.changeVersion('2.0.0');
    installHtml = globalThis.document.getElementById('drawer').innerHTML;
    assert.ok(!installHtml.includes('data-action="open-inbox"') && !installHtml.includes('已下载到预览目录'), 'switching to an undownloaded version resets the pane');

    // Opening the preview directory posts the entry (or just the target) and reports failures.
    drawerView.changeVersion('1.0.0');
    nextHandler = () => jsonResponse(200, { ok: true, target: 'inbox' });
    await drawerView.openInbox('demo-1.0.0', 'open-inbox-pane');
    assert.deepEqual(requests[requests.length - 1].body, { target: 'inbox', entry: 'demo-1.0.0' }, 'opening a downloaded entry targets it');
    nextHandler = () => jsonResponse(200, { ok: true, target: 'inbox' });
    await drawerView.openInbox('', 'open-inbox-result');
    assert.deepEqual(requests[requests.length - 1].body, { target: 'inbox' }, 'opening without an entry targets the preview root');
    nextHandler = () => jsonResponse(200, { ok: false, reason: 'boom' });
    await drawerView.openInbox('demo-1.0.0', 'open-inbox-pane');
    assert.equal(ui.status.key, 'status.openInboxFailed');
    assert.equal(ui.status.vars.error, 'boom', 'failure reason reaches the toast');
    let releaseOpen;
    nextHandler = () => new Promise((resolve) => { releaseOpen = resolve; });
    const pendingOpen = drawerView.openInbox('demo-1.0.0', 'open-inbox-pane');
    await new Promise((resolveTick) => setTimeout(resolveTick, 0));
    assert.ok(/data-action="open-inbox"[^>]*disabled[^>]*aria-busy="true"/.test(globalThis.document.getElementById('drawer').innerHTML), 'open button is disabled while opening');
    releaseOpen({ ok: true, status: 200, async text() { return JSON.stringify({ ok: true }); } });
    await pendingOpen;

    // Installing into the preview directory updates the pane immediately and uses download copy while busy.
    drawerView.changeVersion('2.0.0');
    let releaseInstall;
    nextHandler = () => new Promise((resolve) => { releaseInstall = resolve; });
    const pendingInstall = drawerView.runInstall('inbox');
    await new Promise((resolveTick) => setTimeout(resolveTick, 0));
    const busyInstallHtml = globalThis.document.getElementById('drawer').innerHTML;
    assert.ok(busyInstallHtml.includes('下载中…') && !busyInstallHtml.includes('安装中…'), 'inbox busy copy says downloading');
    releaseInstall({ ok: true, status: 200, async text() { return JSON.stringify({ ok: true, mode: 'inbox', name: 'demo', version: '2.0.0', path: 'C:/inbox/demo-2.0.0', inboxEntry: 'demo-2.0.0', instructions: 'saved to the preview directory' }); } });
    await pendingInstall;
    assert.equal(viewState.drawer.installResult.inboxEntry, 'demo-2.0.0');
    assert.ok(viewState.drawer.detail.inbox.versions.includes('2.0.0'), 'successful download marks the version');
    installHtml = globalThis.document.getElementById('drawer').innerHTML;
    assert.ok(installHtml.includes('已下载到预览目录（v2.0.0）'), 'pane refreshes before reopening the drawer');
    assert.equal((installHtml.match(/data-action="open-inbox"/g) || []).length, 2, 'pane and result both offer the open shortcut');
    assert.ok(installHtml.includes('data-focus-key="open-inbox-result"') && installHtml.includes('data-entry="demo-2.0.0"'), 'result shortcut reuses the install entry');
    assert.equal(ui.status.key, 'status.installInboxDone');

    // Direct install is two-phase: a preview with the permission audit, then a confirmed apply.
    viewState.drawer.detail.inbox = { versions: [], entries: [] };
    viewState.drawer.installResult = null;
    viewState.drawer.confirm = 'demo';
    nextHandler = () => jsonResponse(200, {
      ok: true, previewToken: 'preview-token', sourceId: 's1', name: 'demo', version: '2.0.0', intent: 'install',
      installedVersion: null, archiveSha256: 'abc', size: 1024, fileCount: 3,
      manifest: { name: 'demo', displayName: 'Demo', version: '2.0.0' }, permissions: {},
      permissionsAudit: { permissions: [{ domain: 'agent', item: 'run', id: 'agent:run', risk: 'high' }], permissionsValid: true, permissionsKnown: true, permissionsDeclaration: {}, unknownPermissions: [] },
      warnings: [], minHostVersion: '3.1.20', sourceCommit: 'abcdef1234567890', targetRevision: 't1', sourceRevision: 's1', expiresAt: '2026-01-01T00:00:00Z'
    });
    await drawerView.runInstall('direct');
    assert.equal(ui.pendingInstallPreview && ui.pendingInstallPreview.previewToken, 'preview-token', 'direct install preview stays in memory');
    const previewDialogHtml = globalThis.document.getElementById('confirm-dialog').innerHTML;
    assert.ok(previewDialogHtml.includes('权限审计') && previewDialogHtml.includes('高风险') && previewDialogHtml.includes('agent:run'), 'preview dialog shows the permission audit and risk');
    assert.ok(previewDialogHtml.includes('3.1.20') && previewDialogHtml.includes('abcdef123456'), 'preview dialog shows the host version and the truncated commit');
    nextHandler = () => jsonResponse(200, { ok: true, mode: 'direct', action: 'installed', name: 'demo', version: '2.0.0', path: 'C:/plugins/demo' });
    await drawerView.applyInstallPreview();
    assert.equal(ui.pendingInstallPreview, null, 'preview is cleared after apply');
    installHtml = globalThis.document.getElementById('drawer').innerHTML;
    assert.equal((installHtml.match(/data-action="open-inbox"/g) || []).length, 0, 'direct install result has no preview shortcut');
    assert.ok(installHtml.includes('已直接安装'), 'direct result keeps its own title');

    // README tab appears and loads only when the detail exposes a readme URL.
    nextHandler = () => jsonResponse(200, { ok: true, url: 'https://example.test/readme.md', content: '# Demo' });
    viewState.drawer.detail.readmeUrl = 'https://example.test/readme.md';
    drawerView.setDrawerTab('readme');
    assert.equal(viewState.drawer.tab, 'readme', 'README tab is available when the plugin provides one');
    await new Promise((resolveTick) => setTimeout(resolveTick, 10));
    const readmeHtml = globalThis.document.getElementById('drawer').innerHTML;
    assert.ok(readmeHtml.includes('drawer-tab-readme') && readmeHtml.includes('drawer-pane-readme') && readmeHtml.includes('md-heading'), 'README pane renders the fetched markdown');
    drawerView.setDrawerTab('install');
    drawerView.closeDrawer();

    // One in-flight row action locks every installed row so two operations cannot race.
    data.installed = [
      { name: 'one', version: '1.0.0', displayName: 'One', managed: true, marker: { source: { sourceName: 's' } }, latestVersion: '1.1.0', updateAvailable: true, disabled: false },
      { name: 'two', version: '2.0.0', displayName: 'Two', managed: true, marker: { source: { sourceName: 's' } }, latestVersion: '2.1.0', updateAvailable: true, disabled: false }
    ];
    data.installedLoaded = true;
    ui.focusInstalled = null;
    globalThis.document.activeElement = null;
    ui.updateBusy = 'one';
    installedView.renderInstalled();
    const installedHtml = globalThis.document.getElementById('installed-list').innerHTML;
    const actionTags = installedHtml.match(/<button[^>]*data-action="(?:update-plugin|uninstall-request|reveal-plugin)"[^>]*>/g) || [];
    assert.ok(actionTags.length >= 6 && actionTags.every((tag) => tag.includes('disabled')), 'all row actions disabled while one row is busy');
    ui.updateBusy = null;
    installedView.renderInstalled();
    const reenabledTags = globalThis.document.getElementById('installed-list').innerHTML.match(/<button[^>]*data-action="update-plugin"[^>]*>/g) || [];
    assert.ok(reenabledTags.some((tag) => !tag.includes('disabled')), 'row actions re-enabled after the operation finishes');

    // Installed entries render as cards in a responsive grid with one action set per card.
    const installedCardsHtml = globalThis.document.getElementById('installed-list').innerHTML;
    const installedCards = installedCardsHtml.match(/<article class="installed-card">[\s\S]*?<\/article>/g) || [];
    assert.equal(installedCards.length, 2, 'each installed entry renders one card');
    assert.ok(installedCards.every((card) => card.includes('class="installed-heading"') && card.includes('class="installed-meta"') && card.includes('class="installed-actions"')), 'cards keep heading, meta and action areas');
    assert.ok(installedCards.every((card) => /data-focus-key="update-/.test(card) && /data-focus-key="reveal-/.test(card) && /data-focus-key="uninstall-/.test(card)), 'managed cards keep every action focus key');
    assert.ok(installedCards.every((card) => card.indexOf('installed-name') < card.indexOf('installed-meta')), 'card title comes before the meta line');

    // An externally installed plugin gets a card with only the detail action and the external note.
    data.installed = [{ name: 'ext', version: '3.0.0', displayName: 'External One', managed: false, disabled: null }];
    installedView.renderInstalled();
    const externalHtml = globalThis.document.getElementById('installed-list').innerHTML;
    assert.ok(externalHtml.includes('<article class="installed-card">') && externalHtml.includes('>外部安装</span>'), 'external plugin renders a card with its badge');
    assert.ok(externalHtml.includes('data-action="reveal-plugin"') && externalHtml.includes('data-focus-key="reveal-ext"'), 'external card keeps the detail action');
    assert.equal(externalHtml.includes('data-action="update-plugin"') || externalHtml.includes('data-action="uninstall-request"'), false, 'external card offers no update or uninstall');
    assert.ok(externalHtml.includes('外部安装的插件仅可查看'), 'external card keeps its explanatory note');

    // A malformed catalog response keeps the existing list instead of wiping the cache.
    data.catalogAll = [{ name: 'keep', displayName: 'Keep', versions: ['1.0.0'], latestVersion: '1.0.0', sourceId: 'src1' }];
    data.catalog = data.catalogAll.slice();
    data.catalogLoaded = true;
    viewState.q = '';
    viewState.category = '';
    viewState.source = '';
    nextHandler = () => ({ ok: true, status: 200, async text() { return '{bad json'; } });
    await marketView.loadCatalog();
    assert.equal(data.catalog.length, 1, 'catalog list survives a malformed response');
    assert.equal(data.catalog[0].name, 'keep');
    assert.equal(data.catalogOffline, true, 'offline cache state is reported when falling back');
  } finally {
    if (feedback && feedback.clearStatus) feedback.clearStatus();
    globalThis.fetch = prevFetch;
    if (prevDocument === undefined) delete globalThis.document; else globalThis.document = prevDocument;
    if (prevLocalStorageDescriptor) Object.defineProperty(globalThis, 'localStorage', prevLocalStorageDescriptor);
    else delete globalThis.localStorage;
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test('client source detail modal: card triggers, sync and conflict content, stale responses, retry, Esc and language rerender', async () => {
  const { packageRoot } = state;
  const tempRoot = await mkdtemp(join(tmpdir(), 'mcode-source-detail-'));
  const prevFetch = globalThis.fetch;
  const prevDocument = globalThis.document;
  try {
    await copyJsTree(join(packageRoot, 'miniapp', 'client', 'js'), join(tempRoot, 'js'));
    const stateModule = await import(pathToFileURL(join(tempRoot, 'js', 'state.mjs')).href);
    const sourcesView = await import(pathToFileURL(join(tempRoot, 'js', 'views', 'sources.mjs')).href);
    const { data, ui, env, hooks } = stateModule;
    env.currentLang = 'zh';
    env.langMode = 'zh';
    hooks.rerenderAll = function () { sourcesView.renderSources(); };

    const elements = new Map();
    globalThis.document = {
      activeElement: null,
      getElementById(id) {
        if (!elements.has(id)) elements.set(id, makeElement(id));
        return elements.get(id);
      },
      querySelector() { return null; },
      querySelectorAll() { return []; },
      contains(node) { return node !== null && node !== undefined; },
      documentElement: { lang: '', dataset: {} },
      title: '',
      body: { classList: { add() {}, remove() {} } },
    };

    const parent = {
      id: 'list1', url: 'https://example.test/list.txt', kind: 'list', name: 'Sub List', enabled: true,
      error: null, entryCount: null, lastFetchedAt: null,
      children: [{ id: 'child1', repoUrl: 'https://github.com/acme/child-repo', name: 'Child Repo', enabled: true, error: null, entryCount: 1, lastFetchedAt: '2026-01-01T00:00:00Z' }],
    };
    const repo = {
      id: 'src1', url: 'https://github.com/acme/one.git', kind: 'index', name: 'Src One', author: 'A',
      enabled: true, error: null, errorCode: '', entryCount: 2, lastFetchedAt: '2026-02-02T03:04:00Z', children: [],
    };
    data.sources = [parent, repo];
    data.sourcesLoaded = true;
    data.sourcesError = null;
    data.sourceConflicts = [];

    sourcesView.renderSources();
    const listEl = globalThis.document.getElementById('sources-list');
    const dialogEl = globalThis.document.getElementById('source-detail-dialog');
    const layerEl = globalThis.document.getElementById('source-detail-layer');
    const appEl = globalThis.document.getElementById('app');
    assert.ok(listEl.innerHTML.includes('data-focus-key="source-open-src1"'), 'index source card has an open entry');
    assert.ok(listEl.innerHTML.includes('data-focus-key="source-open-child1"'), 'subscription child card has an open entry');
    assert.equal(listEl.innerHTML.includes('source-open-list1'), false, 'subscription list card has no detail entry');
    assert.ok(listEl.innerHTML.includes('data-action="source-refresh"') && listEl.innerHTML.includes('data-action="source-toggle"'), 'card action buttons keep their own actions');

    const requests = [];
    const deferred = [];
    globalThis.fetch = function (url) {
      requests.push(url);
      return new Promise((resolve) => deferred.push(resolve));
    };
    function respond(index, payload, status) {
      deferred[index]({ ok: (status || 200) < 300, status: status || 200, async text() { return JSON.stringify(payload); } });
    }

    // Subscription child opens the sync variant and shows the parent source line.
    const childPending = sourcesView.openSourceDetail('child1');
    assert.equal(requests[0], '/api/catalog?source=child1');
    assert.equal(ui.sourceDetail.sourceId, 'child1');
    assert.equal(layerEl.hidden, false);
    assert.equal(appEl.inert, true, 'opening the modal makes the app inert');
    assert.ok(dialogEl.innerHTML.includes('来源同步详情'));
    assert.ok(dialogEl.innerHTML.includes('Child Repo'));
    assert.ok(dialogEl.innerHTML.includes('acme/child-repo'));
    assert.ok(dialogEl.innerHTML.includes('来自订阅源：Sub List'));
    assert.ok(dialogEl.innerHTML.includes('data-action="close-source-detail"'));
    respond(0, { ok: true, items: [{ name: 'beta', displayName: 'Beta', latestVersion: '2.0.0', sourceId: 'child1' }] });
    await childPending;
    assert.ok(dialogEl.innerHTML.includes('Beta') && dialogEl.innerHTML.includes('2.0.0'), 'app list renders name and version');

    // A stale response for a previously opened source never overwrites the newer modal.
    const stalePending = sourcesView.openSourceDetail('src1');
    assert.equal(requests[1], '/api/catalog?source=src1');
    const freshPending = sourcesView.openSourceDetail('child1');
    assert.equal(requests[2], '/api/catalog?source=child1');
    respond(2, { ok: true, items: [{ name: 'gamma', displayName: 'Gamma', latestVersion: '3.0.0', sourceId: 'child1' }] });
    await freshPending;
    respond(1, { ok: true, items: [{ name: 'alpha', displayName: 'Alpha', latestVersion: '1.0.0', sourceId: 'src1' }] });
    await stalePending;
    assert.equal(ui.sourceDetail.sourceId, 'child1');
    assert.ok(dialogEl.innerHTML.includes('Gamma'));
    assert.equal(dialogEl.innerHTML.includes('Alpha'), false, 'stale response is discarded');

    // Language switch rerenders all modal copy and keeps the open source.
    env.currentLang = 'en';
    sourcesView.renderSources();
    assert.equal(ui.sourceDetail.sourceId, 'child1');
    assert.ok(dialogEl.innerHTML.includes('Source sync details'));
    assert.ok(dialogEl.innerHTML.includes('Upstream repository: acme/child-repo'));
    assert.ok(dialogEl.innerHTML.includes('From subscription: Sub List'));
    env.currentLang = 'zh';
    sourcesView.renderSources();

    // Failed app-list request offers a retry that reloads the list.
    const failedPending = sourcesView.openSourceDetail('src1');
    respond(deferred.length - 1, { ok: false, error: { code: 'fetch-failed', message: 'boom' } }, 502);
    await failedPending;
    assert.ok(dialogEl.innerHTML.includes('无法加载该来源的应用'));
    assert.ok(dialogEl.innerHTML.includes('data-action="retry-source-detail"'));
    const retryPending = sourcesView.retrySourceDetail();
    respond(deferred.length - 1, { ok: true, items: [{ name: 'alpha', displayName: 'Alpha', latestVersion: '1.0.0', sourceId: 'src1' }] });
    await retryPending;
    assert.ok(dialogEl.innerHTML.includes('Alpha'));

    // Conflict variant takes priority over the sync variant and renders both sides and metrics.
    data.sourceConflicts = [{
      id: 'c1',
      sourceA: { id: 'src1', name: 'Src One', url: 'https://github.com/acme/one', kind: 'source', enabled: true },
      sourceB: { id: 'src2', name: 'Src Two', url: 'https://github.com/acme/two', kind: 'source', enabled: false },
      nameOverlap: 60, versionOverlap: 40, sharedNameCount: 1, sharedVersionCount: 1,
      fullDuplicate: false, active: true, autoDisabledSourceId: null,
    }];
    const beforeConflict = requests.length;
    assert.equal(sourcesView.openSourceDetail('src1'), null, 'conflict variant does not fetch the app list');
    assert.equal(requests.length, beforeConflict);
    assert.ok(dialogEl.innerHTML.includes('来源冲突详情'));
    assert.ok(dialogEl.innerHTML.includes('当前来源') && dialogEl.innerHTML.includes('冲突来源'));
    assert.ok(dialogEl.innerHTML.includes('Src Two'));
    assert.ok(dialogEl.innerHTML.includes('acme/one') && dialogEl.innerHTML.includes('acme/two'));
    assert.ok(dialogEl.innerHTML.includes('60%') && dialogEl.innerHTML.includes('40%'));
    assert.ok(dialogEl.innerHTML.includes('请结合仓库信息和版本信息人工确认'));

    data.sourceConflicts[0].autoDisabledSourceId = 'src2';
    data.sourceConflicts[0].fullDuplicate = true;
    data.sourceConflicts[0].nameOverlap = 100;
    data.sourceConflicts[0].versionOverlap = 100;
    sourcesView.openSourceDetail('src1');
    assert.ok(dialogEl.innerHTML.includes('该来源与冲突来源内容完全重合，冲突来源已自动禁用。'));

    data.sourceConflicts[0].autoDisabledSourceId = 'src1';
    sourcesView.openSourceDetail('src1');
    assert.ok(dialogEl.innerHTML.includes('该来源被判定为高风险重复来源，已自动禁用。'));

    // Escape closes the modal, restores focus to the card trigger and releases inert.
    data.sourceConflicts = [];
    sourcesView.openSourceDetail('src1');
    const cardButton = makeElement('');
    cardButton.setAttribute('data-focus-key', 'source-open-src1');
    listEl.querySelectorAll = () => [cardButton];
    const escEvent = { key: 'Escape', defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
    assert.equal(sourcesView.handleSourceDetailKey(escEvent), true);
    assert.equal(escEvent.defaultPrevented, true);
    assert.equal(ui.sourceDetail, null);
    assert.equal(layerEl.hidden, true);
    assert.equal(appEl.inert, false, 'closing the modal releases inert');
    assert.equal(globalThis.document.activeElement, cardButton, 'focus returns to the card trigger');

    // Tab is trapped inside the modal while it is open.
    sourcesView.openSourceDetail('src1');
    const tabEvent = { key: 'Tab', shiftKey: false, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
    assert.equal(sourcesView.handleSourceDetailKey(tabEvent), true);
    assert.equal(tabEvent.defaultPrevented, true);
    sourcesView.closeSourceDetail({ restoreFocus: false });
  } finally {
    globalThis.fetch = prevFetch;
    if (prevDocument === undefined) delete globalThis.document; else globalThis.document = prevDocument;
    await rm(tempRoot, { recursive: true, force: true });
  }
});
