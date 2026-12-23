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

test('client settings actions: load, save, token masking, sync, self-update, storage and about', async () => {
  const { packageRoot } = state;
  const tempRoot = await mkdtemp(join(tmpdir(), 'mcode-settings-actions-'));
  const prevFetch = globalThis.fetch;
  const prevDocument = globalThis.document;
  try {
    await copyJsTree(join(packageRoot, 'miniapp', 'client', 'js'), join(tempRoot, 'js'));
    const stateModule = await import(pathToFileURL(join(tempRoot, 'js', 'state.mjs')).href);
    const i18n = await import(pathToFileURL(join(tempRoot, 'js', 'i18n', 'index.mjs')).href);
    const actions = await import(pathToFileURL(join(tempRoot, 'js', 'views', 'settings', 'actions.mjs')).href);
    const network = await import(pathToFileURL(join(tempRoot, 'js', 'views', 'settings', 'network-section.mjs')).href);
    const sync = await import(pathToFileURL(join(tempRoot, 'js', 'views', 'settings', 'sync-section.mjs')).href);
    const storage = await import(pathToFileURL(join(tempRoot, 'js', 'views', 'settings', 'storage-section.mjs')).href);
    const about = await import(pathToFileURL(join(tempRoot, 'js', 'views', 'settings', 'about-section.mjs')).href);
    const updateIndicator = await import(pathToFileURL(join(tempRoot, 'js', 'update-indicator.mjs')).href);
    const theme = await import(pathToFileURL(join(tempRoot, 'js', 'theme.mjs')).href);
    const api = await import(pathToFileURL(join(tempRoot, 'js', 'api.mjs')).href);
    const settingsView = await import(pathToFileURL(join(tempRoot, 'js', 'views', 'settings.mjs')).href);
    const drawerView = await import(pathToFileURL(join(tempRoot, 'js', 'views', 'drawer.mjs')).href);
    const { ui, env, hooks } = stateModule;
    env.currentLang = 'zh';
    env.langMode = 'zh';
    let renders = 0;
    hooks.renderSettings = function () { renders += 1; };
    let refreshAfterSyncCalls = 0;
    hooks.refreshAfterSync = async function () { refreshAfterSyncCalls += 1; };
    const indicatorElements = new Map();
    globalThis.document = {
      getElementById(id) {
        if (!indicatorElements.has(id)) {
          indicatorElements.set(id, {
            hidden: false,
            textContent: '',
            attrs: new Map(),
            setAttribute(name, value) { this.attrs.set(name, String(value)); },
            removeAttribute(name) { this.attrs.delete(name); },
            getAttribute(name) { return this.attrs.has(name) ? this.attrs.get(name) : null; },
            querySelectorAll() { return []; },
          });
        }
        return indicatorElements.get(id);
      },
    };
    const dot = () => indicatorElements.get('settings-update-dot');

    const token = 'ghp_' + 'super_secret_token_value_123';
    const repoUrl = 'https://github.com/fangfuzha/minimax-plugin-marketplace';
    let serverSettings = {
      githubProxyUrls: [],
      githubTokenConfigured: false,
      autoCleanDownloads: false,
      autoSyncIntervalMinutes: 15,
      autoUpdateInstalled: true,
      selfUpdateEnabled: false,
      selfUpdateUrl: repoUrl,
      maxBackupsPerPlugin: 5,
      downloadMethod: 'auto',
    };
    let syncSummary = { lastSyncAt: null, lastResult: null, running: false };
    let storageDirs = [
      { key: 'data', path: 'C:/data', exists: true, fileCount: 2, sizeBytes: 2048 },
      { key: 'downloads', path: 'C:/data/downloads', exists: true, fileCount: 1, sizeBytes: 1024 },
      { key: 'cache', path: 'C:/data/cache', exists: true, fileCount: 3, sizeBytes: 4096 },
      { key: 'logs', path: 'C:/data/logs', exists: true, fileCount: 1, sizeBytes: 123 },
      { key: 'inbox', path: 'C:/data/inbox', exists: true, fileCount: 0, sizeBytes: 0 },
      { key: 'tmp', path: 'C:/data/tmp', exists: true, fileCount: 1, sizeBytes: 10 },
      { key: 'trash', path: 'C:/data/trash', exists: true, fileCount: 1, sizeBytes: 20 },
      { key: 'plugins', path: 'C:/plugins', exists: true, fileCount: 4, sizeBytes: 8192 },
    ];
    const requests = [];
    let nextHandler = null;
    let selfUpdateCheckResponse = { ok: true, currentVersion: '1.18.0', latestVersion: '1.30.0', updateAvailable: true, error: null };
    function defaultHandler(url, init) {
      const method = init && init.method ? init.method : 'GET';
      const body = init && init.body ? JSON.parse(init.body) : undefined;
      if (url === '/api/settings' && method === 'GET') {
        return jsonResponse(200, { ok: true, settings: serverSettings, sync: syncSummary, sourceRevision: 'rev-1' });
      }
      if (url === '/api/settings' && method === 'POST') {
        if (body.githubProxyUrls !== undefined) {
          if (!Array.isArray(body.githubProxyUrls)) {
            return jsonResponse(400, { ok: false, error: { code: 'invalid-github-proxy', message: 'GitHub 加速地址列表必须是数组' } });
          }
          const list = [];
          for (const item of body.githubProxyUrls) {
            const value = typeof item === 'string' ? item.trim() : '';
            if (!value) continue;
            if (value === 'bad url' || !/^https?:\/\//.test(value)) {
              return jsonResponse(400, { ok: false, error: { code: 'invalid-github-proxy', message: 'GitHub 加速地址不是合法 URL' } });
            }
            const proxy = value.endsWith('/') ? value : value + '/';
            if (!list.includes(proxy)) list.push(proxy);
          }
          serverSettings = { ...serverSettings, githubProxyUrls: list };
        }
        if (typeof body.githubToken === 'string' && body.githubToken) {
          if (/\s/.test(body.githubToken)) {
            return jsonResponse(400, { ok: false, error: { code: 'invalid-github-token', message: 'GitHub Token 不能包含空白字符' } });
          }
          serverSettings = { ...serverSettings, githubTokenConfigured: true };
        }
        if (body.githubTokenClear === true) serverSettings = { ...serverSettings, githubTokenConfigured: false };
        if (body.autoSyncIntervalMinutes !== undefined) serverSettings = { ...serverSettings, autoSyncIntervalMinutes: body.autoSyncIntervalMinutes };
        if (body.autoUpdateInstalled !== undefined) serverSettings = { ...serverSettings, autoUpdateInstalled: body.autoUpdateInstalled };
        if (body.selfUpdateEnabled !== undefined) serverSettings = { ...serverSettings, selfUpdateEnabled: body.selfUpdateEnabled };
        if (body.maxBackupsPerPlugin !== undefined) serverSettings = { ...serverSettings, maxBackupsPerPlugin: body.maxBackupsPerPlugin };
        if (body.downloadMethod !== undefined) {
          if (!['auto', 'http', 'git', 'gh'].includes(body.downloadMethod)) {
            return jsonResponse(400, { ok: false, error: { code: 'invalid-settings', message: 'downloadMethod 非法' } });
          }
          serverSettings = { ...serverSettings, downloadMethod: body.downloadMethod };
        }
        return jsonResponse(200, { ok: true, settings: serverSettings, sync: syncSummary });
      }
      if (url === '/api/storage' && method === 'GET') {
        return jsonResponse(200, { ok: true, dirs: storageDirs, totalSizeBytes: storageDirs.reduce((sum, dir) => sum + dir.sizeBytes, 0) });
      }
      if (url === '/api/storage/open' && method === 'POST') {
        if (body.target === 'tmp') return jsonResponse(200, { ok: false, target: 'tmp', reason: 'boom' });
        return jsonResponse(200, { ok: true, target: body.target });
      }
      if (url === '/api/storage/clear' && method === 'POST') {
        storageDirs = storageDirs.map((dir) => (dir.key === body.target ? { ...dir, fileCount: 0, sizeBytes: 0 } : dir));
        return jsonResponse(200, { ok: true, target: body.target, removedFiles: 3, freedBytes: 4096 });
      }
      if (url === '/api/about' && method === 'GET') {
        return jsonResponse(200, {
          ok: true,
          name: 'minimax-plugin-marketplace',
          displayName: '插件市场',
          version: '1.4.0',
          description: '第三方插件市场：添加多个市场源，浏览、校验并安装插件包。',
          repoUrl,
        });
      }
      if (url === '/api/open-repo' && method === 'POST') return jsonResponse(200, { ok: true, url: repoUrl });
      if (url === '/api/sync' && method === 'POST') {
        if (nextHandler) { const fn = nextHandler; nextHandler = null; return fn(url, init); }
        const syncedAt = '2026-12-17T10:00:00.000Z';
        const result = {
          ok: true,
          triggeredBy: 'manual',
          syncedAt,
          sourcesRefreshed: 2,
          sourcesFailed: 0,
          updatedPlugins: [{ name: 'demo', fromVersion: '1.0.0', toVersion: '2.0.0' }],
          errors: [],
        };
        syncSummary = { lastSyncAt: syncedAt, lastResult: result, running: false };
        return jsonResponse(200, result);
      }
      if (url === '/api/self-update/check' && method === 'POST') {
        return jsonResponse(200, selfUpdateCheckResponse);
      }
      if (url === '/api/self-update/apply' && method === 'POST') {
        return jsonResponse(200, { ok: true, updated: true, fromVersion: '1.18.0', toVersion: '1.30.0', restartRequired: true });
      }
      return jsonResponse(404, { ok: false, error: { code: 'not-found', message: 'not found' } });
    }
    globalThis.fetch = function (url, init) {
      requests.push({ url, method: init && init.method ? init.method : 'GET', body: init && init.body ? JSON.parse(init.body) : undefined, headers: init && init.headers ? init.headers : undefined });
      const handler = nextHandler;
      nextHandler = null;
      return (handler || defaultHandler)(url, init);
    };

    await actions.loadSettingsBundle();
    assert.equal(ui.settingsData.githubTokenConfigured, false);
    assert.equal(ui.settingsStorage.dirs.length, 8);
    assert.equal(ui.settingsAbout.version, '1.4.0');
    assert.ok(renders > 0, 'settings rerendered during load');
    assert.ok(network.networkSectionHtml().includes('data-settings-section="network"') && network.networkSectionHtml().includes('GitHub Token'));
    const syncPickerHtml = sync.syncSectionHtml();
    assert.ok(syncPickerHtml.includes('data-settings-section="sync"'));
    assert.ok(syncPickerHtml.includes('data-setting-picker="syncInterval"') && syncPickerHtml.includes('id="settings-sync-interval"') && syncPickerHtml.includes('id="settings-sync-interval-menu"') && syncPickerHtml.includes('data-action="toggle-picker"') && syncPickerHtml.includes('data-picker-id="settings-sync-interval"') && syncPickerHtml.includes('aria-haspopup="listbox"'));
    assert.ok(syncPickerHtml.includes('data-value="30"') && syncPickerHtml.includes('role="option"') && syncPickerHtml.includes('aria-selected="true"') && !syncPickerHtml.includes('<select'));
    ui.openPicker = 'settings-sync-interval';
    assert.ok(sync.syncSectionHtml().includes('aria-expanded="true"'), 'open interval picker renders expanded');
    ui.openPicker = null;
    assert.ok(sync.syncSectionHtml().includes('aria-expanded="false"'), 'closed interval picker renders collapsed');
    assert.ok(storage.storageSectionHtml().includes('data-settings-section="storage"') && storage.storageSectionHtml().includes('data-setting="autoCleanDownloads"'));
    assert.ok(about.aboutSectionHtml().includes('data-settings-section="about"') && about.aboutSectionHtml().includes(repoUrl));

    // Multi-line proxy textarea feeds the array field; invalid input keeps the draft and shows a localized error.
    assert.ok(network.networkSectionHtml().includes('<textarea') && network.networkSectionHtml().includes('data-setting-input="githubProxyUrls"') && network.networkSectionHtml().includes('settings-textarea'), 'proxy control is a multi-line textarea');
    assert.deepEqual(actions.parseProxyList(' https://a.test \n\n https://b.test\nhttps://a.test \n'), ['https://a.test', 'https://b.test'], 'draft parsing trims, drops blank lines and dedupes');
    await actions.commitGithubProxyUrls('bad url');
    assert.equal(ui.settingsErrors.githubProxyUrls.code, 'invalid-github-proxy');
    assert.equal(ui.settingsDrafts.githubProxyUrls, 'bad url');
    assert.ok(network.networkSectionHtml().includes('GitHub 加速源地址非法'), 'localized proxy error rendered');
    assert.ok(network.networkSectionHtml().includes('>bad url</textarea>'), 'invalid proxy draft preserved in textarea');
    await actions.rememberSettingDraft('githubProxyUrls', 'https://draft1.example.test\nhttps://draft2.example.test');
    assert.equal(ui.settingsDrafts.githubProxyUrls, 'https://draft1.example.test\nhttps://draft2.example.test');
    assert.ok(network.networkSectionHtml().includes('>https://draft1.example.test\nhttps://draft2.example.test</textarea>'), 'typed draft rendered in textarea');
    await actions.commitGithubProxyUrls('https://proxy1.example.test\n\n  https://proxy2.example.test/ \nhttps://proxy1.example.test\n');
    assert.deepEqual(ui.settingsData.githubProxyUrls, ['https://proxy1.example.test/', 'https://proxy2.example.test/']);
    const savedProxyRequest = requests.filter((r) => r.url === '/api/settings' && r.body && r.body.githubProxyUrls !== undefined).pop();
    assert.deepEqual(savedProxyRequest.body.githubProxyUrls, ['https://proxy1.example.test', 'https://proxy2.example.test/'], 'client submits trimmed, ordered array without blank lines or duplicates');
    assert.equal(ui.settingsDrafts.githubProxyUrls, null);
    assert.equal(ui.settingsErrors.githubProxyUrls, undefined);
    assert.equal(ui.settingsNotices.network, 'settings.saved');
    assert.ok(network.networkSectionHtml().includes('>https://proxy1.example.test/\nhttps://proxy2.example.test/</textarea>'), 'saved proxies render one per line');
    await actions.commitGithubProxyUrls('   \n  ');
    assert.deepEqual(ui.settingsData.githubProxyUrls, [], 'clearing proxies saves an empty list');
    assert.equal(ui.settingsDrafts.githubProxyUrls, null);
    await actions.commitGithubProxyUrls('https://proxy1.example.test\nhttps://proxy2.example.test/');
    assert.deepEqual(ui.settingsData.githubProxyUrls, ['https://proxy1.example.test/', 'https://proxy2.example.test/']);

    // Token is sent only in the request body, never stored/rendered, and can be cleared.
    await actions.commitGithubToken(token);
    assert.equal(ui.settingsData.githubTokenConfigured, true);
    assert.equal(ui.settingsNotices.token, 'settings.network.tokenSaved');
    assert.equal(requests.some((r) => r.url === '/api/settings' && r.body && r.body.githubToken === token), true);
    assert.equal(JSON.stringify(ui).includes(token), false, 'token never retained in client state');
    const tokenHtml = network.networkSectionHtml();
    assert.equal(tokenHtml.includes(token), false, 'token never rendered');
    assert.ok(tokenHtml.includes('data-setting-input="githubToken"') && tokenHtml.includes('value=""') && tokenHtml.includes('type="password"'));
    assert.ok(tokenHtml.includes('已配置') && tokenHtml.includes('留空保持不变'));
    await actions.clearGithubToken();
    assert.equal(ui.settingsData.githubTokenConfigured, false);
    assert.equal(ui.settingsNotices.token, 'settings.network.tokenCleared');
    assert.ok(network.networkSectionHtml().includes('disabled'), 'clear token disabled when not configured');

    // Download method picker: auto by default, saved immediately, inline error on failure.
    const networkHtml = network.networkSectionHtml();
    assert.ok(
      networkHtml.includes('data-setting-picker="downloadMethod"') &&
        networkHtml.includes('id="settings-download-method"') &&
        networkHtml.includes('id="settings-download-method-menu"'),
      'download method picker rendered',
    );
    assert.ok(networkHtml.includes('data-value="auto"') && networkHtml.includes('aria-selected="true"'), 'auto selected by default');
    assert.ok(networkHtml.includes('data-value="gh"') && networkHtml.includes('GitHub CLI（gh）'), 'gh option rendered');
    assert.equal(networkHtml.includes('<select'), false, 'download method is a custom picker');
    await actions.setDownloadMethod('git');
    assert.equal(ui.settingsData.downloadMethod, 'git');
    assert.equal(ui.settingsNotices.network, 'settings.saved');
    const savedDownloadMethod = requests.filter((r) => r.url === '/api/settings' && r.body && r.body.downloadMethod !== undefined).pop();
    assert.equal(savedDownloadMethod.body.downloadMethod, 'git');
    await actions.setDownloadMethod('gh');
    assert.equal(ui.settingsData.downloadMethod, 'gh');
    const savedGhDownloadMethod = requests.filter((r) => r.url === '/api/settings' && r.body && r.body.downloadMethod !== undefined).pop();
    assert.equal(savedGhDownloadMethod.body.downloadMethod, 'gh');
    nextHandler = () => jsonResponse(400, { ok: false, error: { code: 'invalid-settings', message: 'downloadMethod 非法' } });
    await actions.setDownloadMethod('http');
    assert.equal(ui.settingsErrors.downloadMethod.code, 'invalid-settings');
    assert.ok(network.networkSectionHtml().includes(i18n.t('errors.invalid-settings')), 'localized download method error rendered');
    assert.equal(network.networkSectionHtml().includes('settings-download-method-hint'), false, 'no explanatory hint');

    // Settings partial updates.
    await actions.setSyncInterval(30);
    assert.equal(ui.settingsData.autoSyncIntervalMinutes, 30);
    await actions.toggleSettingBoolean('autoUpdateInstalled', false);
    assert.equal(ui.settingsData.autoUpdateInstalled, false);
    // The self-update URL is fixed: rendered read-only and opened through the repo endpoint.
    const fixedUrlHtml = sync.syncSectionHtml();
    assert.ok(fixedUrlHtml.includes(repoUrl), 'fixed self-update URL rendered from settings');
    assert.ok(fixedUrlHtml.includes('data-action="open-self-update-url"'), 'fixed URL is an open action');
    assert.equal(fixedUrlHtml.includes('data-setting-input="selfUpdateUrl"'), false, 'self-update URL is no longer editable');

    // Opening the fixed URL posts to the repo opener and reports busy/success/failure states.
    let releaseOpen;
    nextHandler = () => new Promise((resolveOpen) => { releaseOpen = resolveOpen; });
    const pendingOpen = actions.openSelfUpdateUrl();
    const busyOpenHtml = sync.syncSectionHtml();
    assert.ok(busyOpenHtml.includes('aria-busy="true"') && busyOpenHtml.includes('disabled'), 'self-update link is busy while opening');
    assert.ok(busyOpenHtml.includes(i18n.t('settings.sync.selfUpdateUrlOpening')), 'busy copy rendered');
    releaseOpen(await jsonResponse(200, { ok: true, url: repoUrl }));
    await pendingOpen;
    assert.equal(ui.selfUpdateLinkReport.kind, 'opened');
    assert.ok(sync.syncSectionHtml().includes(i18n.t('settings.sync.selfUpdateUrlOpened')), 'success reported inline');
    nextHandler = () => jsonResponse(200, { ok: false, reason: 'boom' });
    await actions.openSelfUpdateUrl();
    assert.equal(ui.selfUpdateLinkReport.kind, 'open-error');
    assert.ok(sync.syncSectionHtml().includes(i18n.t('settings.sync.selfUpdateUrlOpenFailed', { reason: 'boom' })), 'failure reason reported inline');
    // Language switch rerenders the fixed URL control without dropping it.
    env.currentLang = 'en';
    const enFixedUrlHtml = sync.syncSectionHtml();
    assert.ok(enFixedUrlHtml.includes(repoUrl) && enFixedUrlHtml.includes('data-action="open-self-update-url"'), 'fixed URL survives a language switch');
    assert.ok(enFixedUrlHtml.includes(i18n.t('settings.sync.selfUpdateUrlOpen')), 'control copy is localized');
    env.currentLang = 'zh';

    // The background availability check only drives the red dot.
    await actions.refreshMarketUpdateStatus();
    assert.equal(ui.marketUpdate.updateAvailable, true, 'background check marks an available update');
    assert.equal(dot().hidden, false, 'sidebar settings dot shown after a successful background check');
    assert.equal(indicatorElements.get('settings-sync-update-dot').hidden, false, 'sync section dot shown');
    assert.equal(indicatorElements.get('settings-update-note').hidden, false, 'accessible update note shown');
    assert.ok(indicatorElements.get('settings-update-note').textContent.includes('1.30.0'), 'note names the latest version');
    assert.equal(indicatorElements.get('tab-settings').getAttribute('title'), i18n.t('update.availableTitle'), 'settings tab title localised');

    // No update clears the dot; a failed check stays silent and keeps the previous state.
    selfUpdateCheckResponse = { ok: true, currentVersion: '1.30.0', latestVersion: '1.30.0', updateAvailable: false, error: null };
    await actions.refreshMarketUpdateStatus();
    assert.equal(ui.marketUpdate.updateAvailable, false);
    assert.equal(dot().hidden, true, 'dot hidden when no update is available');
    assert.equal(indicatorElements.get('settings-update-note').hidden, true, 'accessible note hidden when no update is available');
    selfUpdateCheckResponse = { ok: false, currentVersion: null, latestVersion: null, updateAvailable: false, error: { code: 'self-update-failed', message: 'boom' } };
    await actions.refreshMarketUpdateStatus();
    assert.equal(ui.marketUpdate.updateAvailable, false, 'failed check keeps the previous dot state');
    assert.equal(dot().hidden, true, 'failed check does not surface an error indicator');
    assert.equal(ui.settingsErrors.selfUpdateCheck, undefined, 'silent check never records a settings error');
    selfUpdateCheckResponse = { ok: true, currentVersion: '1.18.0', latestVersion: '1.30.0', updateAvailable: true, error: null };

    // Manual sync reports summary and refreshes views; it no longer runs or reports a self-update; 409 maps to busy message.
    ui.marketUpdate.updateAvailable = true;
    await actions.runSyncNow();
    assert.equal(refreshAfterSyncCalls, 1);
    assert.equal(ui.syncReport.sourcesRefreshed, 2);
    assert.equal(ui.syncReport.updatedPlugins, 1);
    assert.equal(ui.syncError, null);
    assert.equal(ui.settingsSync.lastResult.selfUpdate, undefined, 'sync result carries no self-update field');
    assert.equal(ui.marketUpdate.updateAvailable, true, 'sync never clears the update dot');
    ui.marketUpdate.updateAvailable = false;
    const syncHtml = sync.syncSectionHtml();
    assert.ok(syncHtml.includes('role="status"') && syncHtml.includes('已同步'));
    nextHandler = function () {
      return jsonResponse(409, { ok: false, error: { code: 'sync-busy', message: '同步正在进行中' } });
    };
    await actions.runSyncNow();
    assert.equal(ui.syncError.code, 'sync-busy');
    assert.ok(sync.syncSectionHtml().includes(i18n.t('errors.sync-busy')));

    // Self-update check shows apply button and mirrors the dot; apply reports new version and clears it.
    await actions.runSelfUpdateCheck();
    assert.equal(ui.selfUpdateCheck.updateAvailable, true);
    assert.equal(ui.marketUpdate.updateAvailable, true, 'manual check syncs the background update state');
    assert.equal(dot().hidden, false, 'manual check shows the dot');
    assert.ok(sync.syncSectionHtml().includes('data-action="self-update-apply"'));
    await actions.runSelfUpdateApply();
    assert.equal(ui.selfUpdateResult.updated, true);
    assert.ok(sync.syncSectionHtml().includes('已更新到 v1.30.0'));
    assert.equal(ui.marketUpdate.updateAvailable, false, 'successful apply clears the update state');
    assert.equal(dot().hidden, true, 'successful apply hides the dot');

    // A failed apply keeps the dot; the sync pane still offers the update from background state alone.
    await actions.runSelfUpdateCheck();
    nextHandler = () => jsonResponse(500, { ok: false, error: { code: 'self-update-failed', message: 'boom' } });
    await actions.runSelfUpdateApply();
    assert.equal(ui.selfUpdateResult.ok, false);
    assert.equal(ui.marketUpdate.updateAvailable, true, 'failed apply keeps the update state');
    assert.equal(dot().hidden, false, 'failed apply keeps the dot visible');
    ui.selfUpdateCheck = null;
    ui.selfUpdateResult = null;
    ui.marketUpdate.currentVersion = '1.30.0';
    ui.marketUpdate.latestVersion = '1.99.0';
    assert.equal(updateIndicator.updateAvailable(), true, 'indicator helper reflects the background update state');
    const guidedHtml = sync.syncSectionHtml();
    assert.ok(guidedHtml.includes('data-action="self-update-apply"'), 'background update state alone renders the apply button');
    assert.ok(guidedHtml.includes(i18n.t('settings.sync.updateAvailable', { latest: '1.99.0', current: '1.30.0' })), 'background update state alone renders the update message');
    ui.marketUpdate.updateAvailable = false;

    // Storage open/clear and whitelist rendering.
    const storageHtml = storage.storageSectionHtml();
    assert.equal((storageHtml.match(/data-action="storage-open"/g) || []).length, 8, 'all storage targets can be opened');
    assert.equal((storageHtml.match(/data-action="storage-clear"/g) || []).length, 6, 'clearable storage targets (including the preview directory and logs) show clear');
    assert.ok(storageHtml.includes('data-action="storage-clear" data-target="inbox"'), 'preview directory row offers clear');
    assert.ok(storageHtml.includes('>预览目录</span>'), 'preview directory row uses the new label');
    assert.ok(storageHtml.includes('data-action="storage-open" data-target="logs"'), 'logs row can be opened');
    assert.ok(storageHtml.includes('data-action="storage-clear" data-target="logs"'), 'logs row offers clear');
    assert.ok(storageHtml.includes('>日志</span>'), 'logs row uses the logs label');
    assert.ok(storageHtml.includes('title="C:/data/logs"'), 'logs row shows its path');
    assert.ok(storageHtml.includes('title="C:/data/cache"'));
    await actions.openStorageTarget('cache');
    assert.equal(ui.settingsStorageReport.kind, 'opened');
    await actions.openStorageTarget('tmp');
    assert.equal(ui.settingsStorageReport.kind, 'open-error');
    assert.equal(ui.settingsStorageReport.reason, 'boom');
    assert.ok(storage.storageSectionHtml().includes('无法打开目录：boom'));
    await actions.clearStorageTarget('cache');
    assert.equal(ui.settingsStorageReport.kind, 'cleared');
    assert.equal(ui.settingsStorageReport.removedFiles, 3);
    assert.equal(ui.settingsStorage.dirs.find((dir) => dir.key === 'cache').sizeBytes, 0);
    assert.ok(storage.storageSectionHtml().includes('已清理缓存'));
    await actions.clearStorageTarget('inbox');
    const inboxClearRequest = requests.filter((r) => r.url === '/api/storage/clear' && r.body && r.body.target === 'inbox').pop();
    assert.ok(inboxClearRequest, 'clearing the preview directory posts its target');
    assert.equal(ui.settingsStorageReport.kind, 'cleared');
    assert.ok(storage.storageSectionHtml().includes('已清理预览目录'), 'preview directory clear report uses the new label');
    assert.equal(i18n.t('settings.storage.target.inbox'), '预览目录', 'confirm dialog label resolves to the preview directory');
    await actions.clearStorageTarget('logs');
    const logsClearRequest = requests.filter((r) => r.url === '/api/storage/clear' && r.body && r.body.target === 'logs').pop();
    assert.ok(logsClearRequest, 'clearing the logs directory posts its target');
    assert.equal(ui.settingsStorageReport.kind, 'cleared');
    assert.equal(ui.settingsStorageReport.target, 'logs');
    assert.ok(storage.storageSectionHtml().includes('已清理日志'), 'logs clear report uses the logs label');
    assert.equal(i18n.t('settings.storage.target.logs'), '日志', 'confirm dialog label resolves to logs');

    // Busy storage refresh swaps the label for a spinning icon and keeps the measured width.
    const storageButton = { getBoundingClientRect: () => ({ left: 0, top: 0, width: 56, height: 26 }), offsetWidth: 56 };
    let releaseStorage;
    nextHandler = () => new Promise((resolveStorage) => { releaseStorage = resolveStorage; });
    const pendingStorage = actions.refreshStorage(storageButton);
    const busyStorageHtml = storage.storageSectionHtml();
    assert.ok(busyStorageHtml.includes('aria-busy="true"') && busyStorageHtml.includes('refresh-icon'), 'busy storage refresh renders the icon');
    assert.ok(busyStorageHtml.includes('style="width:56px"'), 'busy storage refresh keeps the measured width');
    assert.ok(!busyStorageHtml.includes('>刷新中…<'), 'busy storage refresh hides the text');
    releaseStorage({ ok: true, status: 200, async text() { return JSON.stringify({ ok: true, dirs: storageDirs, totalSizeBytes: storageDirs.reduce((sum, dir) => sum + dir.sizeBytes, 0) }); } });
    await pendingStorage;
    assert.equal(ui.refreshWidths.storage, undefined, 'storage width lock cleared');
    assert.ok(!storage.storageSectionHtml().includes('aria-busy="true"'), 'storage refresh returns to idle');

    // About open-repo success and failure.
    await actions.openRepo();
    assert.equal(ui.aboutReport.kind, 'opened');
    assert.ok(about.aboutSectionHtml().includes('已在浏览器中打开源仓库'));
    nextHandler = function () {
      return jsonResponse(200, { ok: false, reason: 'boom' });
    };
    await actions.openRepo();
    assert.equal(ui.aboutReport.kind, 'open-error');
    assert.ok(about.aboutSectionHtml().includes('无法打开源仓库：boom'));

    // SemVer 2.0 prerelease identifiers compare numerically, not lexically.
    assert.equal(stateModule.compareSemver('1.0.0-beta.2', '1.0.0-beta.10'), -1, 'beta.2 precedes beta.10');
    assert.equal(stateModule.compareSemver('1.0.0-beta.10', '1.0.0-beta.2'), 1);
    assert.equal(stateModule.compareSemver('1.0.0-alpha', '1.0.0-beta'), -1);
    assert.equal(stateModule.compareSemver('1.0.0-beta', '1.0.0-beta.2'), -1, 'shorter identifier set has lower precedence');
    assert.equal(stateModule.compareSemver('1.0.0', '1.0.0-rc.1'), 1, 'release outranks prerelease');
    assert.equal(stateModule.compareSemver('1.0.0+build.2', '1.0.0+build.9'), 0, 'build metadata is ignored');

    // Quantized derived colors still meet the 4.5:1 floor at the boundary values.
    function channel(v) { const c = v / 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); }
    function luminance(hex) { return 0.2126 * channel(parseInt(hex.slice(1, 3), 16)) + 0.7152 * channel(parseInt(hex.slice(3, 5), 16)) + 0.0722 * channel(parseInt(hex.slice(5, 7), 16)); }
    function contrast(a, b) { const x = luminance(a); const y = luminance(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); }
    const accentVars = theme.deriveAccentVars('#2d0655', true);
    assert.ok(contrast(accentVars['--mcode-accent-text'], '#2c2c2e') >= 4.5, 'dark accent text keeps contrast: ' + contrast(accentVars['--mcode-accent-text'], '#2c2c2e').toFixed(3));
    const bgVars = theme.deriveBackgroundVars('#df25a9').vars;
    for (const name of ['--mcode-text', '--mcode-text-muted', '--mcode-text-subtle']) {
      const ratio = contrast(bgVars[name], bgVars['--mcode-surface-hover']);
      assert.ok(ratio >= 4.5, name + ' on custom background keeps contrast: ' + ratio.toFixed(3));
    }

    // apiFetch always identifies itself to the local API and never silently swallows bad responses.
    nextHandler = () => jsonResponse(200, { ok: true });
    await api.apiFetch('/api/ping', { method: 'POST', body: {} });
    assert.equal(requests[requests.length - 1].headers['X-Requested-With'], 'minimax-plugin-marketplace', 'requests carry the local API header');
    nextHandler = () => ({ ok: true, status: 200, async text() { return '{not json'; } });
    await assert.rejects(api.apiFetch('/api/broken'), (err) => err.code === 'INVALID_RESPONSE', 'malformed JSON is reported');
    nextHandler = (url, init) => new Promise((resolve, reject) => {
      if (init && init.signal) init.signal.addEventListener('abort', () => { const e = new Error('aborted'); e.name = 'AbortError'; reject(e); });
    });
    await assert.rejects(api.apiFetch('/api/slow', { timeoutMs: 5 }), (err) => err.code === 'TIMEOUT', 'timeouts are distinguishable');
    const controller = new AbortController();
    nextHandler = (url, init) => new Promise((resolve, reject) => {
      if (init && init.signal) init.signal.addEventListener('abort', () => { const e = new Error('aborted'); e.name = 'AbortError'; reject(e); });
    });
    const aborted = api.apiFetch('/api/slow', { signal: controller.signal });
    controller.abort();
    await assert.rejects(aborted, (err) => err.code === 'ABORTED', 'caller aborts are distinguishable');

    // An open-url reason is mapped to readable copy instead of a generic failure.
    nextHandler = () => jsonResponse(200, { ok: false, reason: 'invalid-request' });
    await drawerView.openDetailUrl('https://example.test/x');
    assert.equal(ui.status.key, 'status.openLinkFailed');
    assert.equal(ui.status.vars.error, i18n.t('errors.invalid-request'), 'known reason code is localized');

    // A failed manual check keeps the red dot but still records a timestamp and remains self-consistent.
    selfUpdateCheckResponse = { ok: true, currentVersion: '1.18.0', latestVersion: '1.30.0', updateAvailable: true, error: null };
    await actions.runSelfUpdateCheck();
    assert.equal(ui.marketUpdate.updateAvailable, true);
    nextHandler = () => jsonResponse(500, { ok: false, error: { code: 'self-update-failed', message: 'boom' } });
    await actions.runSelfUpdateCheck();
    assert.equal(ui.marketUpdate.updateAvailable, true, 'failed manual check keeps the dot');
    assert.ok(ui.selfUpdateCheckedAt > 0, 'failed manual check records its timestamp');
    const failedCheckHtml = sync.syncSectionHtml();
    assert.ok(failedCheckHtml.includes('data-action="self-update-apply"'), 'apply stays available from the retained update state');
    assert.ok(failedCheckHtml.includes(i18n.t('errors.self-update-failed')), 'manual check error is rendered');

    // A failed background check throttles instead of hammering the endpoint, without clearing the dot.
    ui.marketUpdate.checkedAt = null;
    nextHandler = () => jsonResponse(500, { ok: false, error: { code: 'self-update-failed', message: 'boom' } });
    await actions.refreshMarketUpdateStatus({ minIntervalMs: 600000 });
    assert.equal(typeof ui.marketUpdate.checkedAt, 'number', 'failed background check records checkedAt');
    assert.equal(ui.marketUpdate.updateAvailable, true, 'failed background check keeps the previous availability');

    // A manual check that auto-applies a release reports the update, clears the dot and refreshes the views.
    const aboutCallsBefore = requests.filter((r) => r.url === '/api/about').length;
    selfUpdateCheckResponse = {
      ok: true, currentVersion: '1.30.0', latestVersion: '1.30.0', updateAvailable: false, error: null,
      autoUpdate: { ok: true, updated: true, fromVersion: '1.18.0', toVersion: '1.30.0', currentVersion: '1.30.0', latestVersion: '1.30.0' },
    };
    await actions.runSelfUpdateCheck();
    assert.equal(ui.selfUpdateResult.updated, true, 'auto update report retained');
    assert.equal(ui.marketUpdate.updateAvailable, false, 'auto update clears the update state');
    assert.equal(dot().hidden, true, 'auto update hides the dot');
    assert.ok(sync.syncSectionHtml().includes(i18n.t('settings.sync.updated', { version: '1.30.0' })), 'auto update renders the updated copy');
    assert.ok(requests.filter((r) => r.url === '/api/about').length > aboutCallsBefore, 'auto update refreshes the about info');

    // A failed auto apply keeps the update available, the dot and the retry button, and shows the failure.
    selfUpdateCheckResponse = {
      ok: true, currentVersion: '1.18.0', latestVersion: '1.30.0', updateAvailable: true, error: null,
      autoUpdate: { ok: false, updated: false, error: { code: 'sha256-mismatch', message: 'bad' } },
    };
    await actions.runSelfUpdateCheck();
    assert.equal(ui.selfUpdateCheck.updateAvailable, true, 'failed auto update keeps the update available');
    assert.equal(ui.selfUpdateResult.ok, false, 'failed auto update report retained');
    assert.equal(ui.marketUpdate.updateAvailable, true, 'failed auto update keeps the dot state');
    assert.equal(dot().hidden, false, 'failed auto update keeps the dot');
    const autoFailHtml = sync.syncSectionHtml();
    assert.ok(autoFailHtml.includes(i18n.t('settings.sync.applyFailed', { error: i18n.errorText({ code: 'sha256-mismatch', message: 'bad' }) })), 'failed auto update renders the apply failure');
    assert.ok(autoFailHtml.includes('data-action="self-update-apply"'), 'failed auto update still offers retry');

    // Enabling auto self-update takes effect immediately by running a check.
    requests.length = 0;
    selfUpdateCheckResponse = { ok: true, currentVersion: '1.30.0', latestVersion: '1.30.0', updateAvailable: false, error: null };
    await actions.toggleSettingBoolean('selfUpdateEnabled', true);
    assert.equal(ui.settingsData.selfUpdateEnabled, true);
    assert.ok(requests.some((r) => r.url === '/api/self-update/check' && r.method === 'POST'), 'enabling auto self-update triggers a check');
    assert.equal(ui.selfUpdateCheck.updateAvailable, false);
    await actions.toggleSettingBoolean('selfUpdateEnabled', false);
    assert.equal(ui.settingsData.selfUpdateEnabled, false);

    // A background check that auto-applies a release clears the dot and records the result without any error UI.
    delete ui.settingsErrors.selfUpdateCheck;
    selfUpdateCheckResponse = {
      ok: true, currentVersion: '1.30.0', latestVersion: '1.30.0', updateAvailable: false, error: null,
      autoUpdate: { ok: true, updated: true, toVersion: '1.30.0' },
    };
    ui.selfUpdateResult = null;
    await actions.refreshMarketUpdateStatus();
    assert.equal(ui.marketUpdate.updateAvailable, false, 'background auto update clears the update state');
    assert.equal(ui.selfUpdateResult.updated, true, 'background auto update report retained');
    assert.equal(dot().hidden, true, 'background auto update hides the dot');
    assert.equal(ui.settingsErrors.selfUpdateCheck, undefined, 'background auto update stays silent');

    // Busy rerenders keep the pending focus key and restore it once the control is enabled.
    const settingsPanel = globalThis.document.getElementById('panel-settings');
    ui.focusSettings = 'settings-self-check';
    settingsPanel.querySelectorAll = () => [{ getAttribute: () => 'settings-self-check', disabled: true, focus() {} }];
    settingsView.renderSettings();
    assert.equal(ui.focusSettings, 'settings-self-check', 'busy rerender keeps the focus key');
    let focusRestored = false;
    settingsPanel.querySelectorAll = () => [{ getAttribute: () => 'settings-self-check', disabled: false, focus() { focusRestored = true; } }];
    settingsView.renderSettings();
    assert.equal(focusRestored, true, 'focus returns after the control is enabled');
    settingsPanel.querySelectorAll = () => [];
    await new Promise((resolveTick) => setTimeout(resolveTick, 10));
  } finally {
    if (prevFetch === undefined) delete globalThis.fetch; else globalThis.fetch = prevFetch;
    if (prevDocument === undefined) delete globalThis.document; else globalThis.document = prevDocument;
    await rm(tempRoot, { recursive: true, force: true });
  }
});
