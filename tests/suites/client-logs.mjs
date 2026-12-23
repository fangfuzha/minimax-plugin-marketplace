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
  const classes = new Set();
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
    classList: { add(name) { classes.add(name); }, remove(name) { classes.delete(name); }, contains(name) { return classes.has(name); } },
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
      { ts: '2026-12-17T10:00:00.000Z', level: 'info', category: 'app', message: 'started', meta: { version: '1.4.0', port: 1234 } },
      { ts: '2026-12-17T10:01:00.000Z', level: 'error', category: 'source', message: '<script>alert(1)</script>', meta: { code: 'refresh-failed' } },
    ];
    let nextHandler = null;
    function queryParam(url, name) {
      const query = url.indexOf('?') === -1 ? '' : url.split('?')[1];
      for (const pair of query.split('&')) {
        const eq = pair.indexOf('=');
        if (eq === -1) continue;
        if (pair.slice(0, eq) === name) return decodeURIComponent(pair.slice(eq + 1));
      }
      return null;
    }
    function categoriesOf(list) {
      const counts = new Map();
      for (const entry of list) counts.set(entry.category, (counts.get(entry.category) || 0) + 1);
      return [...counts.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    }
    function defaultHandler(url, init) {
      const method = init && init.method ? init.method : 'GET';
      if (url.indexOf('/api/logs?') === 0 && method === 'GET') {
        const level = queryParam(url, 'level') || '';
        const category = queryParam(url, 'category') || '';
        const q = (queryParam(url, 'q') || '').toLowerCase();
        const offset = Number(queryParam(url, 'offset') || 0);
        const limit = Number(queryParam(url, 'limit') || 200);
        const filtered = entries.filter((entry) => {
          if (level && entry.level !== level) return false;
          if (category && entry.category !== category) return false;
          if (q && !(entry.message.toLowerCase().includes(q) || entry.category.toLowerCase().includes(q) || JSON.stringify(entry.meta || {}).toLowerCase().includes(q))) return false;
          return true;
        });
        return jsonResponse(200, { ok: true, entries: filtered.slice(offset, offset + limit), total: filtered.length, storeTotal: entries.length, categories: categoriesOf(entries) });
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
    assert.ok(panelLogs.innerHTML.includes('data-action="logs-copy"') && panelLogs.innerHTML.includes('data-log-index="0"') && panelLogs.innerHTML.includes('data-focus-key="logs-copy-0"'), 'each log row renders an indexed copy button');
    assert.ok(panelLogs.innerHTML.includes('aria-label="复制此条日志"') && !panelLogs.innerHTML.includes('<img'), 'copy button is labelled and uses an inline SVG icon');
    assert.ok(/<p class="log-message" title="started">started<\/p>/.test(panelLogs.innerHTML), 'message keeps the full text in its title');
    assert.ok(/<span class="log-lead">/.test(panelLogs.innerHTML) && /<div class="log-flow">/.test(panelLogs.innerHTML), 'entry splits into a lead, a wrapping flow and a fixed copy button');
    assert.ok(/<span class="log-meta" title="version=1.4.0 port=1234">version=1.4.0 port=1234<\/span>/.test(panelLogs.innerHTML), 'meta renders as one inline key=value block with the full text in its title');
    assert.ok(!panelLogs.innerHTML.includes('log-meta-item') && !panelLogs.innerHTML.includes('log-meta-key'), 'meta is not split into per-item shrinkable wrappers');
    assert.ok(/<time class="log-time" datetime="2026-12-17T10:00:00.000Z" title="[^"]+">\d{2}-\d{2} \d{2}:\d{2}:\d{2}<\/time>/.test(panelLogs.innerHTML), 'time keeps ISO datetime, a full title and a compact label');
    assert.ok(!panelLogs.innerHTML.includes('log-entry-head'), 'the old multi-line head wrapper is gone');
    assert.ok(panelLogs.innerHTML.includes('data-action="logs-refresh"') && panelLogs.innerHTML.includes('data-action="logs-clear"'), 'logs toolbar rendered');
    assert.equal(getEl('view-title').textContent, '日志');
    assert.equal(getEl('toolbar').hidden, false, 'main toolbar stays visible on logs page');
    assert.ok(!panelLogs.innerHTML.includes('refresh-current') && panelLogs.innerHTML.includes('data-action="logs-refresh"'), 'logs page uses its own refresh action instead of a toolbar refresh button');

    // Level filter re-queries the API and renders a filtered empty state.
    await logs.setLogsLevel('warn');
    assert.equal(requests[requests.length - 1].url, '/api/logs?limit=200&level=warn');
    assert.equal(ui.logsNextOffset, 0, 'level filter resets the pagination offset');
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

    // Query builder keeps a fixed parameter order and omits a zero offset.
    assert.equal(logs.buildLogsPath({ limit: 200 }), '/api/logs?limit=200');
    assert.equal(logs.buildLogsPath({}), '/api/logs?limit=200');
    assert.equal(logs.buildLogsPath({ limit: 200, offset: 0, level: 'warn' }), '/api/logs?limit=200&level=warn');
    assert.equal(logs.buildLogsPath({ limit: 50, offset: 40, level: 'error', category: 'source', q: 'boom' }), '/api/logs?limit=50&offset=40&level=error&category=source&q=boom');
    assert.equal(logs.buildLogsPath({ limit: 10, q: 'a b&c' }), '/api/logs?limit=10&q=a%20b%26c');
    assert.equal(logs.buildLogsPath({ limit: 10, category: 'a b' }), '/api/logs?limit=10&category=a%20b');
    assert.equal(logs.buildLogsPath({ limit: 10, q: '   ' }), '/api/logs?limit=10', 'blank search is omitted');

    // Category picker lists counts and keeps a stale selection visible.
    logs.renderLogs();
    assert.ok(panelLogs.innerHTML.includes('data-picker-root="logs-category"'), 'category picker rendered');
    assert.ok(panelLogs.innerHTML.includes('id="logs-category-menu"') && panelLogs.innerHTML.includes('data-focus-key="logs-category"'), 'category trigger is focusable');
    assert.ok(panelLogs.innerHTML.includes('全部类别') && panelLogs.innerHTML.includes('logs (1)'), 'category options include labels and counts');
    await logs.applyLogsCategory('source');
    assert.equal(ui.logsCategory, 'source');
    assert.equal(requests[requests.length - 1].url, '/api/logs?limit=200&category=source');
    assert.equal(requests[requests.length - 1].url.includes('offset='), false, 'category change restarts at offset 0');
    assert.equal(ui.logsEntries.length, 0);
    assert.ok(panelLogs.innerHTML.includes('当前筛选条件下暂无日志'), 'filtered empty state is distinct from the plain empty state');
    assert.ok(panelLogs.innerHTML.includes('data-value="source"'), 'selected category stays listed without a server category');
    assert.ok(!/data-action="logs-clear"[^>]*disabled/.test(panelLogs.innerHTML), 'clear stays enabled when only the filtered result is empty');
    logs.requestClearLogs();
    assert.equal(ui.pendingLogsClear, true, 'clear confirmation opens while the store still has entries');
    dialogs.cancelConfirm();
    assert.equal(ui.pendingLogsClear, false);
    await logs.applyLogsCategory('');
    assert.equal(ui.logsCategory, '');
    assert.equal(ui.logsEntries.length, 1);

    // Search input is debounced and can be cancelled.
    const beforeSearch = requests.length;
    logs.handleLogsSearchInput('cleared');
    assert.equal(ui.logsQuery, 'cleared');
    assert.equal(requests.length, beforeSearch, 'search waits for the debounce window');
    await new Promise((resolveTick) => setTimeout(resolveTick, 300));
    assert.ok(requests.length > beforeSearch);
    assert.ok(requests[requests.length - 1].url.includes('q=cleared'), 'debounced search sends q');
    logs.handleLogsSearchInput('never-sent');
    logs.cancelLogsSearch();
    assert.equal(ui.logsSearchTimer, null);
    const afterCancel = requests.length;
    await new Promise((resolveTick) => setTimeout(resolveTick, 300));
    assert.equal(requests.length, afterCancel, 'cancelled search does not fetch');
    logs.handleLogsSearchInput('');
    await new Promise((resolveTick) => setTimeout(resolveTick, 300));

    // Load more appends the next page, de-duplicates by signature and survives failures.
    ui.logsEntries = [
      { ts: '2026-12-17T10:00:00.000Z', level: 'info', category: 'app', message: 'one', meta: null },
      { ts: '2026-12-17T10:01:00.000Z', level: 'info', category: 'app', message: 'two', meta: null }
    ];
    ui.logsTotal = 5;
    ui.logsStoreTotal = 5;
    ui.logsNextOffset = 2;
    ui.logsCategories = [{ name: 'app', count: 5 }];
    ui.logsError = null;
    ui.logsLoaded = true;
    logs.renderLogs();
    assert.ok(panelLogs.innerHTML.includes('data-action="logs-load-more"'), 'load-more control appears when more entries exist');
    assert.ok(panelLogs.innerHTML.includes('已显示 2 / 共 5 条'), 'showing summary reports the visible slice');
    let moreUrl = null;
    let releaseMore;
    nextHandler = (url) => { moreUrl = url; return new Promise((resolveMore) => { releaseMore = resolveMore; }); };
    const pendingMore = logs.loadMoreLogs(null);
    await new Promise((resolveTick) => setTimeout(resolveTick, 0));
    assert.ok(panelLogs.innerHTML.includes('aria-busy="true"') && panelLogs.innerHTML.includes('加载更多…'), 'busy load-more state');
    releaseMore({ ok: true, status: 200, async text() { return JSON.stringify({ ok: true, entries: [
      { ts: '2026-12-17T10:01:00.000Z', level: 'info', category: 'app', message: 'two' },
      { ts: '2026-12-17T10:02:00.000Z', level: 'info', category: 'app', message: 'three' }
    ], total: 5, storeTotal: 5, categories: [{ name: 'app', count: 5 }] }); } });
    await pendingMore;
    assert.ok(moreUrl.includes('offset=2') && moreUrl.includes('limit=200'), 'load more requests the next offset');
    assert.equal(ui.logsEntries.length, 3, 'appended page drops duplicate signatures');
    assert.equal(ui.logsEntries[2].message, 'three');
    assert.equal(ui.logsNextOffset, 4, 'offset advances by the raw consumed entries, not the de-duplicated length');
    assert.ok(panelLogs.innerHTML.includes('data-action="logs-load-more"'), 'load-more stays visible while the offset is below the total');
    assert.equal(ui.logsLoadingMore, false);
    nextHandler = () => jsonResponse(502, { ok: false, error: { code: 'internal-error', message: 'server error' } });
    const failedMore = await logs.loadMoreLogs(null);
    assert.equal(failedMore, false);
    assert.equal(ui.logsEntries.length, 3, 'failed load-more keeps the visible list');
    assert.equal(ui.logsLoadingMore, false);
    assert.ok(panelLogs.innerHTML.includes('role="alert"') && panelLogs.innerHTML.includes('log-entry'), 'load-more error line shows above the retained list');

    // An empty append page snaps the offset to the total and stops further load-more requests.
    nextHandler = () => jsonResponse(200, { ok: true, entries: [], total: 5, storeTotal: 5, categories: [{ name: 'app', count: 5 }] });
    const emptyMore = await logs.loadMoreLogs(null);
    assert.equal(emptyMore, true);
    assert.equal(ui.logsNextOffset, 5, 'empty append page snaps the offset to the total');
    assert.ok(!panelLogs.innerHTML.includes('data-action="logs-load-more"'), 'load-more footer disappears once the offset reaches the total even when fewer entries are shown');
    const beforeExhausted = requests.length;
    const exhaustedMore = await logs.loadMoreLogs(null);
    assert.equal(exhaustedMore, false, 'no further request once the offset reaches the total');
    assert.equal(requests.length, beforeExhausted, 'exhausted pagination does not hit the API');

    // Nested meta is flattened, arrays previewed, oversized lists truncated and times show seconds.
    const richMeta = { request: { status: 502, url: 'https://example.test/a' }, tags: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'], items: [{ id: 1 }] };
    for (let i = 0; i < 20; i++) richMeta['k' + i] = i;
    nextHandler = () => jsonResponse(200, { ok: true, entries: [
      { ts: '2026-12-17T10:00:00.000Z', level: 'error', category: 'source', message: 'nested', meta: richMeta }
    ], total: 1, storeTotal: 1, categories: [{ name: 'source', count: 1 }] });
    await logs.loadLogs();
    assert.ok(panelLogs.innerHTML.includes('request.status') && panelLogs.innerHTML.includes('request.url'), 'nested meta keys use dotted paths');
    assert.ok(panelLogs.innerHTML.includes('a, b, c, d, e, f, g, h, …'), 'primitive arrays are joined and capped');
    assert.ok(panelLogs.innerHTML.includes('items[0].id'), 'object arrays recurse with index paths');
    const timeText = /<time[^>]*>([^<]*)<\/time>/.exec(panelLogs.innerHTML);
    assert.ok(timeText && /\d{2}:\d{2}:\d{2}/.test(timeText[1]), 'log time includes seconds');
    assert.ok(/title="[^"]*…=\+\d+"/.test(panelLogs.innerHTML), 'oversized meta keeps the truncation hint inside the full title');

    // Dense copy button: exact one-line text, clipboard, execCommand fallback and feedback.
    ui.logsEntries = [
      { ts: '2026-12-17T10:00:00.000Z', level: 'warn', category: 'sync', message: 'sync completed', meta: [{ key: 'port', value: '123' }, { key: 'errors', value: '0' }] },
      { ts: '2026-12-17T10:05:00.000Z', level: 'info', category: 'app', message: '<b>plain</b> & text', meta: null }
    ];
    ui.logsTotal = 2;
    ui.logsStoreTotal = 2;
    ui.logsNextOffset = 2;
    ui.logsLoaded = true;
    ui.logsError = null;
    ui.logsCategories = [];
    logs.renderLogs();
    const denseEntries = panelLogs.innerHTML.match(/<li class="log-entry[\s\S]*?<\/li>/g) || [];
    assert.equal(denseEntries.length, 2);
    assert.ok(denseEntries[0].includes('class="log-meta"'), 'entry with meta renders the meta block');
    assert.ok(!denseEntries[1].includes('log-meta'), 'entries without meta render no meta block at all');
    assert.equal(logs.formatLogCopyText(ui.logsEntries[0]), '2026-12-17T10:00:00.000Z [warn] [sync] sync completed port=123 errors=0', 'copy text is one line with meta pairs');
    assert.equal(logs.formatLogCopyText(ui.logsEntries[1]), '2026-12-17T10:05:00.000Z [info] [app] <b>plain</b> & text', 'copy text keeps raw HTML characters and skips empty meta');
    assert.equal(logs.formatLogCopyText(null), '', 'missing entry copies nothing');

    const navDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    const realSetTimeout = globalThis.setTimeout;
    let copyTimer = null;
    try {
      let clipboardText = null;
      Object.defineProperty(globalThis, 'navigator', { configurable: true, writable: true, value: { clipboard: { writeText(text) { clipboardText = text; return Promise.resolve(); } } } });
      globalThis.setTimeout = (fn) => { copyTimer = fn; return 'copy-timer'; };
      const copyButton = makeElement('');
      const beforeCopy = requests.length;
      const copyOk = await logs.copyLogEntry(0, copyButton);
      assert.equal(copyOk, true, 'clipboard copy resolves success');
      assert.equal(clipboardText, '2026-12-17T10:00:00.000Z [warn] [sync] sync completed port=123 errors=0', 'clipboard receives the exact single-line text');
      assert.equal(copyButton.classList.contains('is-copied'), true, 'copy button shows its success state');
      assert.equal(copyButton.getAttribute('aria-label'), '已复制', 'copy button success label');
      assert.equal(getEl('logs-copy-status').textContent, '已复制', 'live region announces the copy');
      assert.equal(ui.logsCopyTimers[0], 'copy-timer', 'copy timer is tracked on ui');
      assert.equal(requests.length, beforeCopy, 'copying does not refetch logs');
      copyTimer();
      assert.equal(copyButton.classList.contains('is-copied'), false, 'copy button returns to idle after the hold window');
      assert.equal(copyButton.getAttribute('title'), '复制此条日志', 'copy button label is restored');
      assert.equal(ui.logsCopyTimers[0], undefined, 'copy timer is cleared after restoring');

      let execCommandArg = null;
      let copiedArea = null;
      globalThis.document.createElement = () => {
        copiedArea = { tagName: 'textarea', value: '', style: {}, attrs: {}, setAttribute(key, value) { this.attrs[key] = value; }, select() { this.selected = true; } };
        return copiedArea;
      };
      globalThis.document.body = { appendChild(node) { this.child = node; }, removeChild(node) { this.removed = node; } };
      globalThis.document.execCommand = (cmd) => { execCommandArg = cmd; return true; };
      Object.defineProperty(globalThis, 'navigator', { configurable: true, writable: true, value: { clipboard: { writeText() { return Promise.reject(new Error('denied')); } } } });
      const fallbackButton = makeElement('');
      const fallbackOk = await logs.copyLogEntry(1, fallbackButton);
      assert.equal(fallbackOk, true, 'execCommand fallback reports success');
      assert.equal(execCommandArg, 'copy', 'fallback issues a copy command');
      assert.equal(copiedArea.value, '2026-12-17T10:05:00.000Z [info] [app] <b>plain</b> & text', 'fallback keeps the raw text');
      assert.equal(copiedArea.selected, true, 'fallback selects the temporary textarea');
      assert.equal(globalThis.document.body.removed, copiedArea, 'temporary textarea is removed');

      Object.defineProperty(globalThis, 'navigator', { configurable: true, writable: true, value: {} });
      globalThis.document.execCommand = () => false;
      const failButton = makeElement('');
      const failOk = await logs.copyLogEntry(0, failButton);
      assert.equal(failOk, false, 'copy reports failure when both paths fail');
      assert.equal(getEl('logs-copy-status').textContent, '复制失败', 'live region announces the failure');
      assert.equal(failButton.classList.contains('is-copied'), false, 'failed copy leaves the button idle');
      assert.equal(ui.status && ui.status.key, 'logs.copyFailed', 'failure also surfaces through the toast');
    } finally {
      globalThis.setTimeout = realSetTimeout;
      if (navDescriptor) Object.defineProperty(globalThis, 'navigator', navDescriptor);
      else delete globalThis.navigator;
      delete globalThis.document.createElement;
      delete globalThis.document.execCommand;
      delete globalThis.document.body;
    }

    // Screenshot scenario: a short message with many meta fields keeps one complete meta block
    // (it moves to a second line as a whole instead of being squeezed into `trigger… au…` fragments).
    ui.logsEntries = [{
      ts: '2026-12-17T10:10:00.000Z', level: 'warn', category: 'sync', message: 'sync completed',
      meta: [
        { key: 'triggeredBy', value: 'auto' },
        { key: 'sourcesRefreshed', value: '3' },
        { key: 'sourcesFailed', value: '1' },
        { key: 'updatedPlugins', value: '2' },
        { key: 'errors', value: '0' }
      ]
    }];
    ui.logsTotal = 1;
    ui.logsStoreTotal = 1;
    ui.logsNextOffset = 1;
    ui.logsLoaded = true;
    ui.logsError = null;
    ui.logsCategories = [];
    logs.renderLogs();
    const scenarioHtml = panelLogs.innerHTML;
    const scenarioMeta = 'triggeredBy=auto sourcesRefreshed=3 sourcesFailed=1 updatedPlugins=2 errors=0';
    assert.ok(scenarioHtml.includes('<p class="log-message" title="sync completed">sync completed</p>'), 'short message keeps its own title');
    assert.ok(scenarioHtml.includes('<span class="log-meta" title="' + scenarioMeta + '">' + scenarioMeta + '</span>'), 'all meta fields stay together in one complete titled block');
    assert.equal((scenarioHtml.match(/class="log-meta"/g) || []).length, 1, 'one meta block per entry, never one wrapper per field');
    assert.ok(scenarioHtml.indexOf('log-lead') < scenarioHtml.indexOf('log-flow') && scenarioHtml.indexOf('log-flow') < scenarioHtml.indexOf('log-copy-btn'), 'lead, wrapping flow and copy button keep their order');
    assert.ok(/<time class="log-time" datetime="2026-12-17T10:10:00.000Z"/.test(scenarioHtml), 'time keeps its ISO datetime');

    // Filters survive leaving the tab, and a pending search is dropped when it is left.
    await logs.setLogsLevel('error');
    await logs.applyLogsCategory('source');
    logs.handleLogsSearchInput('nested');
    await new Promise((resolveTick) => setTimeout(resolveTick, 300));
    shell.switchTab('market');
    const beforeLeave = requests.length;
    logs.handleLogsSearchInput('pending');
    await new Promise((resolveTick) => setTimeout(resolveTick, 300));
    assert.equal(requests.length, beforeLeave, 'debounced search does not fetch after leaving the logs tab');
    shell.switchTab('logs');
    await new Promise((resolveTick) => setTimeout(resolveTick, 10));
    assert.equal(ui.logsLevel, 'error');
    assert.equal(ui.logsCategory, 'source');
    assert.equal(ui.logsQuery, 'pending');
    const lastLogs = requests.filter((request) => request.url.indexOf('/api/logs?') === 0).pop();
    assert.ok(lastLogs.url.includes('level=error') && lastLogs.url.includes('category=source') && lastLogs.url.includes('q=pending'), 'filters survive leaving and re-entering the logs tab');

    // Language switch keeps filters and the open picker.
    ui.openPicker = 'logs-category';
    env.currentLang = 'en';
    logs.renderLogs();
    assert.equal(ui.logsCategory, 'source', 'language switch keeps the category filter');
    assert.ok(/id="logs-category"[^>]*aria-expanded="true"/.test(panelLogs.innerHTML), 'open picker state survives a language switch');
    assert.ok(panelLogs.innerHTML.includes('All categories') && panelLogs.innerHTML.includes('Search logs'), 'en labels render');
    env.currentLang = 'zh';
    ui.openPicker = null;
    logs.renderLogs();

    // Search caret is restored across rerenders and missing browser APIs are tolerated.
    const searchStub = makeElement('logs-search');
    searchStub.setAttribute('data-focus-key', 'logs-search');
    searchStub.selectionStart = 3;
    searchStub.selectionEnd = 5;
    globalThis.document.activeElement = searchStub;
    let restoredRange = null;
    const originalPanelQuery = panelLogs.querySelector;
    panelLogs.querySelector = function (selector) {
      if (selector === '[data-focus-key="logs-search"]') return { setSelectionRange(start, end) { restoredRange = { start, end }; } };
      return originalPanelQuery.call(panelLogs, selector);
    };
    logs.renderLogs();
    assert.deepEqual(restoredRange, { start: 3, end: 5 }, 'search caret is restored after rerender');
    panelLogs.querySelector = originalPanelQuery;
    globalThis.document.activeElement = null;
  } finally {
    if (prevFetch === undefined) delete globalThis.fetch; else globalThis.fetch = prevFetch;
    if (prevDocument === undefined) delete globalThis.document; else globalThis.document = prevDocument;
    await rm(tempRoot, { recursive: true, force: true });
  }
});
