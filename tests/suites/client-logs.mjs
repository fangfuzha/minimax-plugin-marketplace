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
  const listeners = new Map();
  const attrs = new Map();
  const keyEls = new Map();
  let html = '';
  function keyEl(key) {
    if (!keyEls.has(key)) {
      const el = makeElement('');
      el.setAttribute('data-focus-key', key);
      keyEls.set(key, el);
    }
    return keyEls.get(key);
  }
  return {
    id: id || '',
    hidden: false,
    inert: false,
    disabled: false,
    value: '',
    textContent: '',
    className: '',
    focused: false,
    style: {},
    dataset: {},
    scrollTop: 0,
    get innerHTML() { return html; },
    set innerHTML(v) { html = String(v); },
    setAttribute(key, value) { attrs.set(key, String(value)); },
    getAttribute(key) { return attrs.has(key) ? attrs.get(key) : null; },
    removeAttribute(key) { attrs.delete(key); },
    hasAttribute(key) { return attrs.has(key); },
    addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, []); listeners.get(type).push(fn); },
    querySelector(sel) {
      const m = /^\[data-focus-key="([^"]+)"\]$/.exec(sel);
      if (m) return html.includes('data-focus-key="' + m[1] + '"') ? keyEl(m[1]) : null;
      return null;
    },
    querySelectorAll(sel) {
      if (sel === '[data-focus-key]') {
        const out = [];
        const re = /data-focus-key="([^"]+)"/g;
        let m;
        while ((m = re.exec(html))) out.push(keyEl(m[1]));
        return out;
      }
      return [];
    },
    closest() { return null; },
    focus() { this.focused = true; if (globalThis.document) globalThis.document.activeElement = this; },
    contains(node) { return node === this; },
    getClientRects() { return [{ width: 10, height: 10 }]; },
    getBoundingClientRect() { return { left: 0, top: 0, width: 100, height: 40 }; },
  };
}

test('client logs page: tab enter/load, filter, refresh, language rerender, error retry, clear confirm and focus restore', async () => {
  const { packageRoot } = state;
  const tempRoot = await mkdtemp(join(tmpdir(), 'mcode-logs-view-'));
  const prevFetch = globalThis.fetch;
  const prevDocument = globalThis.document;
  try {
    await copyJsTree(join(packageRoot, 'miniapp', 'client', 'js'), join(tempRoot, 'js'));
    const stateModule = await import(pathToFileURL(join(tempRoot, 'js', 'state.mjs')).href);
    const shell = await import(pathToFileURL(join(tempRoot, 'js', 'shell.mjs')).href);
    const logs = await import(pathToFileURL(join(tempRoot, 'js', 'views', 'logs.mjs')).href);
    const dialogs = await import(pathToFileURL(join(tempRoot, 'js', 'dialogs.mjs')).href);
    const { state: viewState, ui, env, hooks } = stateModule;
    env.currentLang = 'zh';
    env.langMode = 'zh';
    hooks.clearLogs = logs.clearLogs;
    hooks.renderLogs = logs.renderLogs;

    const elements = new Map();
    function getEl(id) {
      if (!elements.has(id)) elements.set(id, makeElement(id));
      return elements.get(id);
    }
    getEl('confirm-layer').hidden = true;
    globalThis.document = {
      activeElement: null,
      getElementById(id) { return getEl(id); },
      querySelector() { return null; },
      querySelectorAll() { return []; },
      contains(node) { return node !== null && node !== undefined; },
    };

    const requests = [];
    let entries = [
      { ts: '2026-12-17T10:00:00.000Z', level: 'info', category: 'app', message: 'started', meta: { version: '1.30.0', port: 1234 } },
      { ts: '2026-12-17T10:01:00.000Z', level: 'error', category: 'source', message: '<script>alert(1)</script>', meta: { code: 'refresh-failed' } },
    ];
    let nextHandler = null;
    function defaultHandler(url, init) {
      const method = init && init.method ? init.method : 'GET';
      if (url.indexOf('/api/logs?') === 0 && method === 'GET') {
        let level = '';
        if (url.indexOf('level=') !== -1) level = url.split('level=')[1].split('&')[0];
        const filtered = level ? entries.filter((entry) => entry.level === level) : entries;
        return jsonResponse(200, { ok: true, entries: filtered, total: filtered.length });
      }
      if (url === '/api/logs/clear' && method === 'POST') {
        const cleared = entries.length;
        entries = [{ ts: '2026-12-17T10:02:00.000Z', level: 'info', category: 'logs', message: 'logs cleared', meta: { cleared } }];
        return jsonResponse(200, { ok: true, cleared });
      }
      return jsonResponse(404, { ok: false, error: { code: 'not-found', message: 'not found' } });
    }
    globalThis.fetch = function (url, init) {
      requests.push({ url, method: init && init.method ? init.method : 'GET' });
      const handler = nextHandler;
      nextHandler = null;
      return (handler || defaultHandler)(url, init);
    };

    const tabLogs = getEl('tab-logs');
    const panelLogs = getEl('panel-logs');
    const app = getEl('app');
    const confirmLayer = getEl('confirm-layer');
    const confirmDialog = getEl('confirm-dialog');

    // Entering the logs tab renders the logs page inside main content (no modal, no inert background).
    shell.switchTab('logs');
    await new Promise((resolveTick) => setTimeout(resolveTick, 10));
    assert.equal(viewState.tab, 'logs');
    assert.equal(panelLogs.hidden, false, 'logs panel visible after switching tab');
    assert.equal(tabLogs.getAttribute('aria-selected'), 'true');
    assert.equal(app.inert, false, 'app is not inert for the logs page');
    assert.equal(requests[0].url, '/api/logs?limit=200');
    assert.equal(requests[0].method, 'GET');
    assert.equal(ui.logsEntries.length, 2);
    assert.equal(ui.logsTotal, 2);
    assert.ok(panelLogs.innerHTML.includes('id="logs-title"') === false && panelLogs.innerHTML.includes('close-logs') === false, 'logs page has no modal header or close button');
    assert.ok(panelLogs.innerHTML.includes('started') && panelLogs.innerHTML.includes('app') && panelLogs.innerHTML.includes('log-pill-error'));
    assert.ok(panelLogs.innerHTML.includes('&lt;script&gt;alert(1)&lt;/script&gt;') && !panelLogs.innerHTML.includes('<script>'), 'server text is escaped');
    assert.ok(panelLogs.innerHTML.includes('data-action="logs-refresh"') && panelLogs.innerHTML.includes('data-action="logs-clear"'), 'logs toolbar rendered');
    assert.equal(getEl('view-title').textContent, '日志');
    assert.equal(getEl('toolbar').hidden, false, 'main toolbar stays visible on logs page');
    assert.ok(!panelLogs.innerHTML.includes('refresh-current') && panelLogs.innerHTML.includes('data-action="logs-refresh"'), 'logs page uses its own refresh action instead of a toolbar refresh button');

    // Level filter re-queries the API and renders a filtered empty state.
    await logs.setLogsLevel('warn');
    assert.equal(requests[requests.length - 1].url, '/api/logs?limit=200&level=warn');
    assert.equal(ui.logsEntries.length, 0);
    assert.ok(panelLogs.innerHTML.includes('当前筛选条件下暂无日志'));
    await logs.setLogsLevel('');
    assert.equal(ui.logsEntries.length, 2);

    // Manual refresh reports a localized status role.
    await logs.refreshLogs();
    assert.ok(panelLogs.innerHTML.includes('已刷新日志（共 2 条）') && panelLogs.innerHTML.includes('role="status"'));

    // Busy refresh swaps the label for a spinning icon and keeps the measured width.
    const logsButton = makeElement('');
    logsButton.getBoundingClientRect = () => ({ left: 0, top: 0, width: 72, height: 26 });
    let releaseLogs;
    nextHandler = () => new Promise((resolveLogs) => { releaseLogs = resolveLogs; });
    const pendingLogs = logs.refreshLogs(logsButton);
    assert.ok(panelLogs.innerHTML.includes('aria-busy="true"') && panelLogs.innerHTML.includes('refresh-icon'), 'busy logs refresh renders the icon');
    assert.ok(panelLogs.innerHTML.includes('style="width:72px"'), 'busy logs refresh keeps the measured width');
    assert.ok(!panelLogs.innerHTML.includes('>刷新中…<'), 'busy logs refresh hides the text');
    releaseLogs({ ok: true, status: 200, async text() { return JSON.stringify({ ok: true, entries: entries, total: entries.length }); } });
    await pendingLogs;
    assert.equal(ui.refreshWidths.logs, undefined, 'logs width lock cleared');
    assert.ok(!panelLogs.innerHTML.includes('aria-busy="true"'), 'logs refresh returns to idle');

    // Language switch rerenders the logs page while keeping the current tab.
    env.currentLang = 'en';
    logs.renderLogs();
    assert.equal(viewState.tab, 'logs', 'language switch keeps logs tab');
    assert.ok(panelLogs.innerHTML.includes('Refresh') && panelLogs.innerHTML.includes('Clear'));
    env.currentLang = 'zh';
    logs.renderLogs();

    // Failed load shows error placeholder with retry; retry recovers.
    nextHandler = function () { return jsonResponse(502, { ok: false, error: { code: 'internal-error', message: '服务器内部错误' } }); };
    await logs.setLogsLevel('error');
    assert.equal(ui.logsError.code, 'internal-error');
    assert.ok(panelLogs.innerHTML.includes('settings-placeholder-error') && panelLogs.innerHTML.includes('data-action="logs-retry"'));
    await logs.retryLogs();
    assert.equal(ui.logsError, null);
    assert.equal(ui.logsEntries.length, 1);
    assert.ok(panelLogs.innerHTML.includes('log-pill-error'));
    await logs.setLogsLevel('');
    assert.equal(ui.logsEntries.length, 2);

    // Clear uses the shared alert confirmation; background app stays inert only while confirm is open.
    logs.requestClearLogs();
    assert.equal(ui.pendingLogsClear, true);
    assert.equal(dialogs.confirmKind(), 'logs-clear');
    assert.equal(confirmLayer.hidden, false);
    assert.equal(app.inert, true);
    assert.ok(confirmDialog.innerHTML.includes('要清空全部日志吗？') && confirmDialog.innerHTML.includes('确认清空') && confirmDialog.innerHTML.includes('data-action="confirm-accept"'));
    dialogs.cancelConfirm();
    assert.equal(ui.pendingLogsClear, false);
    assert.equal(dialogs.confirmKind(), null);
    assert.equal(confirmLayer.hidden, true);
    assert.equal(app.inert, false, 'app no longer inert after confirm closes');
    assert.equal(globalThis.document.activeElement.getAttribute('data-focus-key'), 'logs-clear', 'focus restored to logs clear button');

    logs.requestClearLogs();
    dialogs.acceptConfirm();
    await new Promise((resolveTick) => setTimeout(resolveTick, 20));
    assert.ok(requests.some((request) => request.url === '/api/logs/clear' && request.method === 'POST'));
    assert.equal(ui.pendingLogsClear, false);
    assert.equal(ui.logsReport.kind, 'cleared');
    assert.equal(ui.logsReport.count, 2);
    assert.equal(ui.logsEntries.length, 1);
    assert.equal(ui.logsEntries[0].message, 'logs cleared');
    assert.ok(panelLogs.innerHTML.includes('已清空 2 条日志') && panelLogs.innerHTML.includes('logs cleared'));

    // Busy rerender keeps the pending focus key, then restores it when the control re-enables.
    const realQuerySelectorAll = panelLogs.querySelectorAll;
    ui.logsLoading = true;
    ui.focusLogs = 'logs-refresh';
    panelLogs.querySelectorAll = () => [{ getAttribute: () => 'logs-refresh', disabled: true, focus() {} }];
    logs.renderLogs();
    assert.equal(ui.focusLogs, 'logs-refresh', 'busy logs rerender keeps the focus key');
    let logsFocusRestored = false;
    ui.logsLoading = false;
    panelLogs.querySelectorAll = () => [{ getAttribute: () => 'logs-refresh', disabled: false, focus() { logsFocusRestored = true; } }];
    logs.renderLogs();
    assert.equal(logsFocusRestored, true, 'logs focus restored once the control is enabled');
    panelLogs.querySelectorAll = realQuerySelectorAll;
  } finally {
    if (prevFetch === undefined) delete globalThis.fetch; else globalThis.fetch = prevFetch;
    if (prevDocument === undefined) delete globalThis.document; else globalThis.document = prevDocument;
    await rm(tempRoot, { recursive: true, force: true });
  }
});
