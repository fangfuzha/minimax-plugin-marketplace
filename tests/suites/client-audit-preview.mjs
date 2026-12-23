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
      const text = (await readFile(src, 'utf8')).replace(/(from\s+['"])(\.\.?\/[^'"]+)\.js(['"])/g, '$1$2.mjs$3');
      await writeFile(join(destDir, entry.name.slice(0, -3) + '.mjs'), text, 'utf8');
    }
  }
}
function tick() { return new Promise((resolve) => setTimeout(resolve, 5)); }
function jsonResponse(status, payload) {
  return Promise.resolve({ ok: status >= 200 && status < 300, status, async text() { return JSON.stringify(payload); } });
}
function makeElement(id) {
  return {
    id: id || '', hidden: false, disabled: false, tabIndex: 0, value: '', textContent: '', className: '', innerHTML: '',
    style: {}, dataset: {}, attrs: Object.create(null),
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
    getBoundingClientRect() { return { left: 0, top: 0, width: 100, height: 40 }; }
  };
}

test('client audit and response validation: risk levels, escaping, malformed and unknown permissions', async () => {
  const { packageRoot } = state;
  const tempRoot = await mkdtemp(join(tmpdir(), 'mcode-audit-'));
  try {
    await copyJsTree(join(packageRoot, 'miniapp', 'client', 'js'), join(tempRoot, 'js'));
    const stateModule = await import(pathToFileURL(join(tempRoot, 'js', 'state.mjs')).href);
    stateModule.env.currentLang = 'zh';
    stateModule.env.langMode = 'zh';
    const audit = await import(pathToFileURL(join(tempRoot, 'js', 'audit.mjs')).href);
    const api = await import(pathToFileURL(join(tempRoot, 'js', 'api.mjs')).href);

    const html = audit.permissionAuditHtml({
      permissions: [
        { domain: 'agent', item: 'run', id: 'agent:run', risk: 'high' },
        { domain: 'connector', item: 'github', id: 'connector:github', risk: 'medium' },
        { domain: 'host', item: 'navigation.read', id: 'host:navigation.read', risk: 'low' }
      ],
      permissionsValid: true,
      permissionsKnown: false,
      permissionsDeclaration: {},
      unknownPermissions: ['<img src=x onerror=alert(1)>']
    }, '3.1.20', '<script>bad()</script>');
    assert.ok(html.includes('权限审计'));
    assert.ok(html.includes('risk-high') && html.includes('risk-medium') && html.includes('risk-low'), 'each risk level gets its own pill');
    assert.ok(html.includes('运行 Agent') && html.includes('连接器：github') && html.includes('读取导航信息'), 'known permissions and connector providers are localised');
    assert.ok(html.includes('3.1.20'), 'minimum host version shown');
    assert.equal(html.includes('<img'), false, 'unknown permission values are escaped');
    assert.equal(html.includes('<script>'), false, 'source commit is escaped');
    assert.ok(html.includes('&lt;img') && html.includes('&lt;script&gt;'), 'escaped content is preserved as text');
    assert.ok(html.includes('未识别权限'), 'unknown note is rendered');

    const malformed = audit.permissionAuditHtml({ permissions: [], permissionsValid: false, permissionsKnown: false, unknownPermissions: [] }, null, null);
    assert.ok(malformed.includes('权限声明畸形') && malformed.includes('role="alert"'), 'malformed declarations are an alert');
    assert.ok(malformed.includes('未声明任何权限'), 'empty permission list has an empty state');
    assert.equal(audit.permissionAuditHtml(null, null, null), '', 'missing audit renders nothing');

    assert.throws(() => api.validateCatalogResponse({ ok: true, nope: 1 }), (err) => err.code === 'INVALID_RESPONSE', 'catalog without items is invalid');
    const catalog = api.validateCatalogResponse({ ok: true, items: [], sourceRevision: 's1', snapshotRevision: 'n1', fromCache: true, staleWarning: 'remote_fetch_failed' });
    assert.deepEqual({ ...catalog, items: catalog.items.length }, { items: 0, sourceRevision: 's1', snapshotRevision: 'n1', fromCache: true, staleWarning: 'remote_fetch_failed' });
    assert.equal(api.validateCatalogResponse({ ok: true, items: [], staleWarning: 'bogus' }).staleWarning, null, 'unknown stale warnings are dropped');
    assert.throws(() => api.validateInstalledResponse({ ok: true }), (err) => err.code === 'INVALID_RESPONSE', 'installed without items is invalid');
    assert.deepEqual(api.validateInstalledResponse({ ok: true, items: [], pendingActions: 'bad' }).pendingActions, [], 'corrupt pending actions fall back to empty');
    assert.throws(() => api.validateBackupsResponse({ ok: true, backups: {} }), (err) => err.code === 'INVALID_RESPONSE');
    assert.throws(() => api.validateSettingsResponse({ ok: true }), (err) => err.code === 'INVALID_RESPONSE');
    assert.throws(() => api.validatePreviewResponse({ ok: true, intent: 'install', name: 'a', version: '1.0.0' }), (err) => err.code === 'INVALID_RESPONSE', 'preview without a token is invalid');
    assert.throws(() => api.validatePreviewResponse({ ok: true, previewToken: 'tok', intent: 'bogus', name: 'a', version: '1.0.0' }), (err) => err.code === 'INVALID_RESPONSE', 'preview with an unknown intent is invalid');
    assert.equal(api.validatePreviewResponse({ ok: true, upToDate: true, name: 'a', version: '1.0.0' }).upToDate, true, 'up-to-date previews pass');
    assert.throws(() => api.validateApplyResponse({ ok: false }), (err) => err.code === 'INVALID_RESPONSE', 'apply requires ok true');
    assert.equal(api.validateOkResponse({ ok: true }).ok, true);
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test('client update preview, stale catalog warning and backup retention setting', async () => {
  const { packageRoot } = state;
  const tempRoot = await mkdtemp(join(tmpdir(), 'mcode-preview-'));
  const prevFetch = globalThis.fetch;
  const prevDocument = globalThis.document;
  const prevLocalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  try {
    await copyJsTree(join(packageRoot, 'miniapp', 'client', 'js'), join(tempRoot, 'js'));
    const stateModule = await import(pathToFileURL(join(tempRoot, 'js', 'state.mjs')).href);
    const installed = await import(pathToFileURL(join(tempRoot, 'js', 'views', 'installed.mjs')).href);
    const market = await import(pathToFileURL(join(tempRoot, 'js', 'views', 'market.mjs')).href);
    const dialogs = await import(pathToFileURL(join(tempRoot, 'js', 'dialogs.mjs')).href);
    const actions = await import(pathToFileURL(join(tempRoot, 'js', 'views', 'settings', 'actions.mjs')).href);
    const storageSection = await import(pathToFileURL(join(tempRoot, 'js', 'views', 'settings', 'storage-section.mjs')).href);
    const { data, ui, env, hooks } = stateModule;
    env.currentLang = 'zh';
    env.langMode = 'zh';
    hooks.renderSettings = function () {};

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
      documentElement: { lang: '', dataset: {}, style: { setProperty() {}, removeProperty() {}, getPropertyValue() { return ''; } } },
      title: '',
      body: { classList: { add() {}, remove() {} } }
    };
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      writable: true,
      value: { getItem() { return null; }, setItem() {}, removeItem() {} }
    });

    const requests = [];
    let nextHandler = null;
    function defaultHandler(url, init) {
      const method = init && init.method ? init.method : 'GET';
      if (url === '/api/installed') return jsonResponse(200, { ok: true, items: [], pendingActions: [] });
      if (url.indexOf('/api/catalog') === 0) return jsonResponse(200, { ok: true, items: [] });
      if (url === '/api/backups') return jsonResponse(200, { ok: true, backups: [] });
      return jsonResponse(404, { ok: false, error: { code: 'not-found', message: 'not found' } });
    }
    globalThis.fetch = function (url, init) {
      requests.push({ url, method: init && init.method ? init.method : 'GET', body: init && init.body ? JSON.parse(init.body) : undefined });
      const handler = nextHandler;
      nextHandler = null;
      return (handler || defaultHandler)(url, init);
    };

    data.installed = [{
      name: 'one', version: '1.0.0', displayName: 'One', managed: true, marker: { source: { sourceName: 's' } },
      latestVersion: '2.0.0', updateAvailable: true, disabled: false
    }];
    data.installedLoaded = true;
    const previewPayload = {
      ok: true, previewToken: 'tok', sourceId: 's1', name: 'one', version: '2.0.0', intent: 'update',
      installedVersion: '1.0.0', archiveSha256: 'x', size: 10, fileCount: 2, manifest: { displayName: 'One' },
      permissions: {}, permissionsAudit: { permissions: [], permissionsValid: true, permissionsKnown: true, permissionsDeclaration: {}, unknownPermissions: [] },
      warnings: [], minHostVersion: null, sourceCommit: null, targetRevision: 't1', sourceRevision: 's1', expiresAt: '2026-01-01T00:00:00Z'
    };
    nextHandler = () => jsonResponse(200, previewPayload);
    await installed.updatePlugin('one');
    assert.equal(ui.pendingUpdatePreview && ui.pendingUpdatePreview.previewToken, 'tok', 'update preview is stored in memory');
    const dialogEl = globalThis.document.getElementById('confirm-dialog');
    assert.ok(dialogEl.innerHTML.includes('确认更新') && dialogEl.innerHTML.includes('v1.0.0') && dialogEl.innerHTML.includes('v2.0.0'), 'update dialog shows from and to versions');
    hooks.applyUpdatePreview = installed.applyUpdatePreview;
    nextHandler = () => jsonResponse(200, { ok: true, name: 'one', updated: true, fromVersion: '1.0.0', toVersion: '2.0.0' });
    dialogs.acceptConfirm();
    await tick();
    const updateReq = requests.find((item) => item.url === '/api/update');
    assert.deepEqual(updateReq.body, { name: 'one', previewToken: 'tok' }, 'apply sends name and preview token');
    assert.equal(ui.pendingUpdatePreview, null);
    assert.equal(ui.status.key, 'status.updateDone');

    // Up-to-date previews never open a dialog.
    nextHandler = () => jsonResponse(200, { ok: true, upToDate: true, name: 'one', version: '2.0.0' });
    await installed.updatePlugin('one');
    assert.equal(ui.pendingUpdatePreview, null, 'up-to-date preview keeps the dialog closed');
    assert.equal(ui.status.key, 'status.updateUpToDate');

    // A malformed preview is rejected instead of opening a confirmable dialog.
    nextHandler = () => jsonResponse(200, { ok: true, name: 'one', version: '2.0.0' });
    await installed.updatePlugin('one');
    assert.equal(ui.pendingUpdatePreview, null, 'invalid preview is discarded');
    assert.equal(ui.status.key, 'status.updateFailed');

    // Stale catalog warnings are localised and never duplicated with the offline warning.
    data.catalogLoaded = true;
    data.catalog = [];
    data.catalogFetching = false;
    data.catalogOffline = false;
    data.catalogMeta = { staleWarning: 'remote_fetch_failed', fromCache: true };
    market.renderMarket();
    const warnEl = globalThis.document.getElementById('market-sources-warning');
    assert.ok(warnEl.innerHTML.includes('远端刷新失败'), 'remote fetch failure is reported');
    data.catalogMeta = { staleWarning: 'cache_expired' };
    market.renderMarket();
    assert.ok(warnEl.innerHTML.includes('缓存可能已过期'), 'expired cache is reported');
    data.catalogOffline = true;
    data.catalogMeta = { staleWarning: 'remote_fetch_failed' };
    market.renderMarket();
    assert.equal(warnEl.innerHTML.includes('远端刷新失败'), false, 'offline warning replaces the stale warning');
    data.catalogOffline = false;
    data.catalogMeta = null;

    // Backup retention picker renders the current value and saves the chosen one.
    ui.settingsData = { maxBackupsPerPlugin: 5, autoCleanDownloads: false, githubProxyUrls: [] };
    ui.settingsStorage = null;
    ui.settingsStorageLoading = false;
    ui.settingsStorageError = null;
    ui.settingsBusy = {};
    ui.settingsNotices = {};
    const settingsHtml = storageSection.storageSectionHtml();
    assert.ok(settingsHtml.includes('id="settings-max-backups"') && settingsHtml.includes('data-setting-picker="maxBackups"'), 'backup retention picker rendered');
    assert.ok(settingsHtml.includes('5 份'), 'current retention count is shown');
    nextHandler = () => jsonResponse(200, { ok: true, settings: { maxBackupsPerPlugin: 10 } });
    const saved = await actions.setMaxBackups('10');
    assert.equal(saved, true);
    const saveReq = requests.find((item) => item.url === '/api/settings' && item.method === 'POST');
    assert.deepEqual(saveReq.body, { maxBackupsPerPlugin: 10 }, 'retention count is saved as a number');
    assert.equal(ui.settingsNotices.storage, 'settings.saved');
  } finally {
    globalThis.fetch = prevFetch;
    if (prevDocument === undefined) delete globalThis.document; else globalThis.document = prevDocument;
    if (prevLocalStorage) Object.defineProperty(globalThis, 'localStorage', prevLocalStorage);
    else delete globalThis.localStorage;
    await rm(tempRoot, { recursive: true, force: true });
  }
});
