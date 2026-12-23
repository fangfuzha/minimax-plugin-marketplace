import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { SettingsStore, defaultSettings, normalizeGithubProxyUrls } from '../../minimax-plugin-marketplace/miniapp/node/lib/settings-store.mjs';
import { api, state } from '../fixtures/marketplace-server.mjs';

const REPO_URL = 'https://github.com/fangfuzha/minimax-plugin-marketplace';

async function resetSettings() {
  const res = await api('POST', '/api/settings', {
    githubProxyUrls: [],
    githubTokenClear: true,
    autoCleanDownloads: false,
    autoSyncIntervalMinutes: 0,
    autoUpdateInstalled: true,
    maxBackupsPerPlugin: 5,
    downloadMethod: 'auto',
    selfUpdateEnabled: false,
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body;
}

test('settings: defaults, about metadata and open-repo opener', async () => {
  await resetSettings();
  const res = await api('GET', '/api/settings');
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.deepEqual(res.body.settings, {
    githubProxyUrls: [],
    githubTokenConfigured: false,
    autoCleanDownloads: false,
    autoSyncIntervalMinutes: 0,
    autoUpdateInstalled: true,
    maxBackupsPerPlugin: 5,
    downloadMethod: 'auto',
    selfUpdateEnabled: false,
    selfUpdateUrl: REPO_URL,
  });
  assert.equal(
    Object.prototype.hasOwnProperty.call(res.body.settings, 'githubProxyUrlsCustomized'),
    false,
    'internal proxy customization flag is never exposed by the API',
  );
  assert.equal(
    Object.prototype.hasOwnProperty.call(res.body.settings, 'autoSyncIntervalCustomized'),
    false,
    'internal sync interval customization flag is never exposed by the API',
  );
  assert.deepEqual(res.body.sync, { lastSyncAt: null, lastResult: null, running: false });

  const manifest = JSON.parse(await readFile(join(state.packageRoot, '.minimax-plugin', 'plugin.json'), 'utf8'));
  const about = await api('GET', '/api/about');
  assert.equal(about.status, 200);
  assert.deepEqual(about.body, {
    ok: true,
    name: 'minimax-plugin-marketplace',
    displayName: '插件市场',
    version: manifest.version,
    description: '第三方插件市场：添加多个市场源，浏览、校验并安装插件包。',
    repoUrl: REPO_URL,
  });

  const prevOpened = state.openedUrls;
  const prevResult = state.openerResult;
  try {
    state.openedUrls = [];
    state.openerResult = { ok: true };
    const opened = await api('POST', '/api/open-repo', { url: 'https://evil.example/steal' });
    assert.equal(opened.status, 200);
    assert.deepEqual(opened.body, { ok: true, url: REPO_URL });
    assert.deepEqual(state.openedUrls, [REPO_URL]);
    state.openerResult = { ok: false, reason: 'boom' };
    const failed = await api('POST', '/api/open-repo');
    assert.equal(failed.status, 200);
    assert.deepEqual(failed.body, { ok: false, reason: 'boom' });
  } finally {
    state.openedUrls = prevOpened;
    state.openerResult = prevResult;
  }
});

test('settings: open-url validates http/https targets and reports opener results', async () => {
  const prevOpened = state.openedUrls;
  const prevResult = state.openerResult;
  try {
    state.openedUrls = [];
    state.openerResult = { ok: true };
    const opened = await api('POST', '/api/open-url', { url: '  https://example.test/docs?x=1  ' });
    assert.equal(opened.status, 200, JSON.stringify(opened.body));
    assert.deepEqual(opened.body, { ok: true, url: 'https://example.test/docs?x=1' });
    assert.deepEqual(state.openedUrls, ['https://example.test/docs?x=1']);
    const httpOpened = await api('POST', '/api/open-url', { url: 'http://example.test/plain' });
    assert.equal(httpOpened.status, 200);
    assert.deepEqual(state.openedUrls, ['https://example.test/docs?x=1', 'http://example.test/plain']);

    state.openerResult = { ok: false, reason: 'boom' };
    const failed = await api('POST', '/api/open-url', { url: 'https://example.test/fail' });
    assert.equal(failed.status, 200);
    assert.deepEqual(failed.body, { ok: false, reason: 'boom' });

    for (const bad of [
      '',
      '   ',
      'javascript:alert(1)',
      'file:///C:/tmp/x',
      'ftp://example.test/x',
      'https://user:pass@example.test/',
      'not a url',
      'https://example.test/' + 'a'.repeat(2100),
      123,
      null,
    ]) {
      const res = await api('POST', '/api/open-url', { url: bad });
      assert.equal(res.status, 400, 'rejected: ' + JSON.stringify(bad).slice(0, 60));
      assert.equal(res.body.error.code, 'invalid-request');
    }
    const missing = await api('POST', '/api/open-url', {});
    assert.equal(missing.status, 400);
    assert.equal(missing.body.error.code, 'invalid-request');
  } finally {
    state.openedUrls = prevOpened;
    state.openerResult = prevResult;
  }
});

test('settings: validation, partial updates, token masking and clearing', async () => {
  await resetSettings();
  const { dataDir } = state;

  const proxies = await api('POST', '/api/settings', {
    githubProxyUrls: [
      'https://proxy1.example.test',
      'http://127.0.0.1:8080/base',
      'https://proxy1.example.test/',
      '   ',
      'https://proxy2.example.test/',
    ],
  });
  assert.equal(proxies.status, 200, JSON.stringify(proxies.body));
  assert.deepEqual(
    proxies.body.settings.githubProxyUrls,
    ['https://proxy1.example.test/', 'http://127.0.0.1:8080/base/', 'https://proxy2.example.test/'],
    'proxies keep order, normalize trailing slash and dedupe',
  );
  assert.equal(Object.prototype.hasOwnProperty.call(proxies.body.settings, 'githubProxyUrl'), false, 'public settings no longer expose single proxy field');
  assert.equal(proxies.body.settings.autoUpdateInstalled, true, 'partial update keeps other fields');
  const emptyProxies = await api('POST', '/api/settings', { githubProxyUrls: [] });
  assert.equal(emptyProxies.status, 200);
  assert.deepEqual(emptyProxies.body.settings.githubProxyUrls, []);
  const storedAfterEmpty = JSON.parse(await readFile(join(dataDir, 'settings.json'), 'utf8'));
  assert.deepEqual(storedAfterEmpty.githubProxyUrls, [], 'explicit clear persists an empty list');
  assert.equal(storedAfterEmpty.githubProxyUrlsCustomized, true, 'explicit clear marks proxies as customized');
  const reloadedAfterClear = await new SettingsStore({ dataDir }).load();
  assert.deepEqual(reloadedAfterClear.githubProxyUrls, [], 'explicit clear survives reload instead of falling back to defaults');
  const legacyProxy = await api('POST', '/api/settings', { githubProxyUrl: 'https://legacy.example.test' });
  assert.equal(legacyProxy.status, 200, 'legacy single proxy field still accepted');
  assert.deepEqual(legacyProxy.body.settings.githubProxyUrls, ['https://legacy.example.test/']);
  const legacyEmpty = await api('POST', '/api/settings', { githubProxyUrl: '' });
  assert.equal(legacyEmpty.status, 200);
  assert.deepEqual(legacyEmpty.body.settings.githubProxyUrls, []);
  const bothProxyFields = await api('POST', '/api/settings', {
    githubProxyUrls: ['https://winner.example.test'],
    githubProxyUrl: 'https://loser.example.test',
  });
  assert.equal(bothProxyFields.status, 200);
  assert.deepEqual(bothProxyFields.body.settings.githubProxyUrls, ['https://winner.example.test/'], 'array field wins when both are sent');

  for (const badProxy of [
    'javascript:alert(1)',
    'file:///C:/tmp/proxy',
    'ftp://proxy.example.test/',
    'https://user:pass@proxy.example.test/',
    'https://proxy.example.test/?a=1',
    'https://proxy.example.test/#frag',
    'not a url',
    'https://proxy.example.test/' + 'a'.repeat(2100),
    123,
  ]) {
    const bad = await api('POST', '/api/settings', { githubProxyUrls: [badProxy] });
    assert.equal(bad.status, 400, 'proxy rejected: ' + JSON.stringify(badProxy).slice(0, 60));
    assert.equal(bad.body.error.code, 'invalid-github-proxy');
    const badLegacy = await api('POST', '/api/settings', { githubProxyUrl: badProxy });
    assert.equal(badLegacy.status, 400, 'legacy proxy rejected: ' + JSON.stringify(badProxy).slice(0, 60));
    assert.equal(badLegacy.body.error.code, 'invalid-github-proxy');
  }
  for (const badBody of [
    { githubProxyUrls: 'https://proxy.example.test/' },
    { githubProxyUrls: {} },
    { githubProxyUrls: 123 },
    { githubProxyUrls: null },
    { githubProxyUrls: [123] },
    { githubProxyUrls: ['https://ok.example.test/', null] },
  ]) {
    const bad = await api('POST', '/api/settings', badBody);
    assert.equal(bad.status, 400, JSON.stringify(badBody));
    assert.equal(bad.body.error.code, 'invalid-github-proxy');
  }
  const tooMany = await api('POST', '/api/settings', {
    githubProxyUrls: Array.from({ length: 17 }, (_, i) => 'https://p' + i + '.example.test/'),
  });
  assert.equal(tooMany.status, 400);
  assert.equal(tooMany.body.error.code, 'invalid-github-proxy');
  assert.throws(() => normalizeGithubProxyUrls('not-an-array'), (err) => err.code === 'invalid-github-proxy' && err.status === 400);

  const token = 'ghp_' + 'super_secret_token_value_123';
  const withToken = await api('POST', '/api/settings', { githubToken: token });
  assert.equal(withToken.status, 200, JSON.stringify(withToken.body));
  assert.equal(withToken.body.settings.githubTokenConfigured, true);
  assert.equal(JSON.stringify(withToken.body).includes(token), false, 'token never echoed');
  const getAfterToken = await api('GET', '/api/settings');
  assert.equal(JSON.stringify(getAfterToken.body).includes(token), false, 'GET never exposes token');
  assert.equal(getAfterToken.body.settings.githubTokenConfigured, true);
  const stored = JSON.parse(await readFile(join(dataDir, 'settings.json'), 'utf8'));
  assert.equal(stored.githubToken, token, 'token persisted in settings.json');

  for (const badToken of ['with space', 'tab\ttoken', 'x'.repeat(513), 42, { token: 'x' }]) {
    const bad = await api('POST', '/api/settings', { githubToken: badToken });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.error.code, 'invalid-github-token');
  }
  const emptyToken = await api('POST', '/api/settings', { githubToken: '' });
  assert.equal(emptyToken.status, 200);
  assert.equal(emptyToken.body.settings.githubTokenConfigured, true, 'empty string does not clear token');
  const nullToken = await api('POST', '/api/settings', { githubToken: null });
  assert.equal(nullToken.status, 200);
  assert.equal(nullToken.body.settings.githubTokenConfigured, true, 'null does not clear token');
  const cleared = await api('POST', '/api/settings', { githubTokenClear: true });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.body.settings.githubTokenConfigured, false);
  const storedAfterClear = JSON.parse(await readFile(join(dataDir, 'settings.json'), 'utf8'));
  assert.equal(storedAfterClear.githubToken, '');

  for (const [body, code] of [
    [{ autoCleanDownloads: 'yes' }, 'invalid-settings'],
    [{ autoUpdateInstalled: 1 }, 'invalid-settings'],
    [{ selfUpdateEnabled: null }, 'invalid-settings'],
    [{ autoSyncIntervalMinutes: -1 }, 'invalid-sync-interval'],
    [{ autoSyncIntervalMinutes: 10081 }, 'invalid-sync-interval'],
    [{ autoSyncIntervalMinutes: 1.5 }, 'invalid-sync-interval'],
    [{ autoSyncIntervalMinutes: '30' }, 'invalid-sync-interval'],
    [{ maxBackupsPerPlugin: 0 }, 'invalid-settings'],
    [{ maxBackupsPerPlugin: 21 }, 'invalid-settings'],
    [{ maxBackupsPerPlugin: 1.5 }, 'invalid-settings'],
    [{ maxBackupsPerPlugin: '5' }, 'invalid-settings'],
    [{ downloadMethod: 'ftp' }, 'invalid-settings'],
    [{ downloadMethod: 1 }, 'invalid-settings'],
  ]) {
    const bad = await api('POST', '/api/settings', body);
    assert.equal(bad.status, 400, JSON.stringify(body));
    assert.equal(bad.body.error.code, code, JSON.stringify(body));
  }

  // selfUpdateUrl 固定为官方仓库：API 传入任何值（含非法值）都被忽略。
  for (const ignored of ['ftp://example.test/repo', 'javascript:alert(1)', 12, '', 'https://custom.example.test/index.json']) {
    const res = await api('POST', '/api/settings', { selfUpdateUrl: ignored });
    assert.equal(res.status, 200, 'selfUpdateUrl is ignored: ' + JSON.stringify(ignored));
    assert.equal(res.body.settings.selfUpdateUrl, REPO_URL);
  }

  const toggles = await api('POST', '/api/settings', {
    autoCleanDownloads: true,
    autoUpdateInstalled: false,
    selfUpdateEnabled: true,
    autoSyncIntervalMinutes: 10080,
  });
  assert.equal(toggles.status, 200, JSON.stringify(toggles.body));
  assert.equal(toggles.body.settings.autoCleanDownloads, true);
  assert.equal(toggles.body.settings.autoUpdateInstalled, false);
  assert.equal(toggles.body.settings.selfUpdateEnabled, true);
  assert.equal(toggles.body.settings.autoSyncIntervalMinutes, 10080);
  assert.equal(toggles.body.settings.selfUpdateUrl, REPO_URL, 'selfUpdateUrl stays fixed');
  const emptyUrl = await api('POST', '/api/settings', { selfUpdateUrl: '' });
  assert.equal(emptyUrl.status, 200);
  assert.equal(emptyUrl.body.settings.selfUpdateUrl, REPO_URL, 'empty selfUpdateUrl is ignored');
  const maxBackups = await api('POST', '/api/settings', { maxBackupsPerPlugin: 20 });
  assert.equal(maxBackups.status, 200, JSON.stringify(maxBackups.body));
  assert.equal(maxBackups.body.settings.maxBackupsPerPlugin, 20);
  const storedMaxBackups = JSON.parse(await readFile(join(dataDir, 'settings.json'), 'utf8'));
  assert.equal(storedMaxBackups.maxBackupsPerPlugin, 20);
  const downloadMethod = await api('POST', '/api/settings', { downloadMethod: 'git' });
  assert.equal(downloadMethod.status, 200, JSON.stringify(downloadMethod.body));
  assert.equal(downloadMethod.body.settings.downloadMethod, 'git');
  const storedDownloadMethod = JSON.parse(await readFile(join(dataDir, 'settings.json'), 'utf8'));
  assert.equal(storedDownloadMethod.downloadMethod, 'git');
  const ghDownloadMethod = await api('POST', '/api/settings', { downloadMethod: 'gh' });
  assert.equal(ghDownloadMethod.status, 200, JSON.stringify(ghDownloadMethod.body));
  assert.equal(ghDownloadMethod.body.settings.downloadMethod, 'gh');
  const storedGhDownloadMethod = JSON.parse(await readFile(join(dataDir, 'settings.json'), 'utf8'));
  assert.equal(storedGhDownloadMethod.downloadMethod, 'gh', 'gh download method persists');
  const zeroInterval = await api('POST', '/api/settings', { autoSyncIntervalMinutes: 0 });
  assert.equal(zeroInterval.status, 200);
  assert.equal(zeroInterval.body.settings.autoSyncIntervalMinutes, 0);
  const storedZeroInterval = JSON.parse(await readFile(join(dataDir, 'settings.json'), 'utf8'));
  assert.equal(storedZeroInterval.autoSyncIntervalMinutes, 0);
  assert.equal(storedZeroInterval.autoSyncIntervalCustomized, true, 'API save marks the interval as customized');
  const reloadedZeroInterval = await new SettingsStore({ dataDir }).load();
  assert.equal(reloadedZeroInterval.autoSyncIntervalMinutes, 0, 'explicitly disabled interval survives reload');

  const reset = await resetSettings();
  assert.deepEqual(reset.settings, {
    githubProxyUrls: [],
    githubTokenConfigured: false,
    autoCleanDownloads: false,
    autoSyncIntervalMinutes: 0,
    autoUpdateInstalled: true,
    maxBackupsPerPlugin: 5,
    downloadMethod: 'auto',
    selfUpdateEnabled: false,
    selfUpdateUrl: REPO_URL,
  });
});

test('settings store: corrupt or missing file falls back to defaults and writes atomically', async () => {
  const tempRoot = await mkdtemp(join(tmpdir(), 'marketplace-settings-test-'));
  try {
    const store = new SettingsStore({ dataDir: tempRoot });
    assert.deepEqual(await store.load(), defaultSettings(), 'missing file yields defaults');
    await writeFile(join(tempRoot, 'settings.json'), '{ broken json', 'utf8');
    assert.deepEqual(await store.load(), defaultSettings(), 'corrupt file yields defaults');
    await writeFile(join(tempRoot, 'settings.json'), JSON.stringify({ downloadMethod: 'nope' }), 'utf8');
    assert.equal((await store.load()).downloadMethod, 'auto', 'invalid stored download method falls back to auto');
    await writeFile(join(tempRoot, 'settings.json'), JSON.stringify({ downloadMethod: 'http' }), 'utf8');
    assert.equal((await store.load()).downloadMethod, 'http', 'valid stored download method is kept');
    await writeFile(join(tempRoot, 'settings.json'), JSON.stringify({ downloadMethod: 'gh' }), 'utf8');
    assert.equal((await store.load()).downloadMethod, 'gh', 'stored gh download method is kept');
    // Legacy single-proxy file migrates into the array field without throwing.
    await writeFile(
      join(tempRoot, 'settings.json'),
      JSON.stringify({
        githubProxyUrl: 'https://legacy.example.test',
        githubToken: 'has space',
        autoCleanDownloads: 'yes',
        autoSyncIntervalMinutes: 99999,
        autoUpdateInstalled: false,
        selfUpdateEnabled: true,
        selfUpdateUrl: 'https://custom.example.test/minimax-plugin-bazaar.json',
      }),
      'utf8',
    );
    const normalized = await store.load();
    assert.deepEqual(normalized, {
      ...defaultSettings(),
      githubProxyUrls: ['https://legacy.example.test/'],
      githubProxyUrlsCustomized: true,
      autoUpdateInstalled: false,
      selfUpdateEnabled: true,
    });

    // New array field takes precedence and invalid stored entries are filtered out.
    await writeFile(
      join(tempRoot, 'settings.json'),
      JSON.stringify({
        githubProxyUrls: ['https://good.example.test', 'ftp://bad', 123, 'https://good.example.test/', 'https://second.example.test/'],
        githubProxyUrl: 'https://ignored-legacy.example.test',
      }),
      'utf8',
    );
    const fromArray = await store.load();
    assert.deepEqual(fromArray.githubProxyUrls, ['https://good.example.test/', 'https://second.example.test/']);
    assert.equal(fromArray.githubProxyUrlsCustomized, true, 'non-empty stored proxies count as customized');

    // Invalid legacy value falls back to the default proxy list.
    await writeFile(join(tempRoot, 'settings.json'), JSON.stringify({ githubProxyUrl: 'ftp://bad' }), 'utf8');
    const fromBadLegacy = await store.load();
    assert.deepEqual(fromBadLegacy.githubProxyUrls, ['https://gh-proxy.com/']);
    assert.equal(fromBadLegacy.githubProxyUrlsCustomized, false);

    await writeFile(join(tempRoot, 'settings.json'), JSON.stringify({ githubProxyUrl: 'https://legacy.example.test' }), 'utf8');
    await store.load();
    await store.update({ githubProxyUrls: ['https://proxy1.example.test', 'https://proxy2.example.test'] });
    assert.equal(normalized.selfUpdateUrl, REPO_URL, 'stored custom self-update URL normalizes to the fixed official repo');
    await store.update({ selfUpdateUrl: 'https://other.example.test/index.json' });
    assert.equal(store.publicSettings().selfUpdateUrl, REPO_URL, 'update ignores selfUpdateUrl');
    const written = JSON.parse(await readFile(join(tempRoot, 'settings.json'), 'utf8'));
    assert.equal(written.selfUpdateUrl, REPO_URL, 'fixed self-update URL persisted');
    assert.deepEqual(written.githubProxyUrls, ['https://proxy1.example.test/', 'https://proxy2.example.test/']);
    assert.equal(written.githubProxyUrlsCustomized, true);
    assert.equal(written.githubProxyUrl, undefined, 'legacy single proxy field is not written back');
    assert.equal(written.schemaVersion, 1);
    assert.equal(store.publicSettings().githubTokenConfigured, false);
    assert.equal(Object.prototype.hasOwnProperty.call(store.publicSettings(), 'githubProxyUrl'), false);
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test('settings store: default GitHub proxy, legacy migration and explicit clear', async () => {
  const tempRoot = await mkdtemp(join(tmpdir(), 'marketplace-proxy-default-test-'));
  try {
    const store = new SettingsStore({ dataDir: tempRoot });
    const initial = await store.load();
    assert.deepEqual(initial, defaultSettings(), 'new data dir uses defaults');
    assert.deepEqual(initial.githubProxyUrls, ['https://gh-proxy.com/'], 'default proxy is enabled');
    assert.equal(initial.githubProxyUrlsCustomized, false);
    const publicInitial = store.publicSettings();
    assert.deepEqual(publicInitial.githubProxyUrls, ['https://gh-proxy.com/']);
    assert.equal(
      Object.prototype.hasOwnProperty.call(publicInitial, 'githubProxyUrlsCustomized'),
      false,
      'customization flag stays internal',
    );
    assert.equal(initial.autoSyncIntervalMinutes, 15, 'new data dir defaults to a 15 minute auto sync interval');
    assert.equal(initial.autoSyncIntervalCustomized, false);
    assert.equal(
      Object.prototype.hasOwnProperty.call(publicInitial, 'autoSyncIntervalCustomized'),
      false,
      'sync interval customization flag stays internal',
    );

    const intervalCases = [
      [{ autoSyncIntervalMinutes: 0 }, 15, false, 'legacy default 0 migrates to 15'],
      [{ autoSyncIntervalMinutes: 30 }, 30, true, 'legacy positive interval counts as customized'],
      [{ autoSyncIntervalMinutes: 0, autoSyncIntervalCustomized: true }, 0, true, 'explicitly disabled interval is kept'],
      [{ autoSyncIntervalMinutes: 10081 }, 15, false, 'out-of-range interval falls back to the default'],
      [{ autoSyncIntervalMinutes: '30' }, 15, false, 'non-integer interval falls back to the default'],
    ];
    for (const [raw, minutes, customized, label] of intervalCases) {
      await writeFile(join(tempRoot, 'settings.json'), JSON.stringify(raw), 'utf8');
      const loaded = await store.load();
      assert.equal(loaded.autoSyncIntervalMinutes, minutes, label);
      assert.equal(loaded.autoSyncIntervalCustomized, customized, label);
    }

    const cases = [
      [{ githubProxyUrls: [] }, ['https://gh-proxy.com/'], false, 'empty legacy array enables the default proxy'],
      [{ githubProxyUrls: ['https://custom.example.test'] }, ['https://custom.example.test/'], true, 'non-empty legacy array is kept'],
      [{ githubProxyUrl: 'https://legacy.example.test' }, ['https://legacy.example.test/'], true, 'legacy single value migrates'],
      [{ githubProxyUrls: ['ftp://bad', 123, ''] }, ['https://gh-proxy.com/'], false, 'all invalid falls back to default'],
      [{ githubProxyUrls: [], githubProxyUrlsCustomized: true }, [], true, 'customized empty list is respected'],
    ];
    for (const [raw, urls, customized, label] of cases) {
      await writeFile(join(tempRoot, 'settings.json'), JSON.stringify(raw), 'utf8');
      const loaded = await store.load();
      assert.deepEqual(loaded.githubProxyUrls, urls, label);
      assert.equal(loaded.githubProxyUrlsCustomized, customized, label);
    }

    // Explicit clear through update survives reloads instead of being replaced by the default.
    await writeFile(join(tempRoot, 'settings.json'), JSON.stringify({}), 'utf8');
    await store.load();
    await store.update({ githubProxyUrls: [] });
    const written = JSON.parse(await readFile(join(tempRoot, 'settings.json'), 'utf8'));
    assert.deepEqual(written.githubProxyUrls, []);
    assert.equal(written.githubProxyUrlsCustomized, true);
    const reloaded = await new SettingsStore({ dataDir: tempRoot }).load();
    assert.deepEqual(reloaded.githubProxyUrls, []);
    assert.equal(reloaded.githubProxyUrlsCustomized, true);

    await store.update({ githubProxyUrls: ['https://proxy.example.test'] });
    assert.deepEqual(store.get().githubProxyUrls, ['https://proxy.example.test/']);
    assert.equal(store.get().githubProxyUrlsCustomized, true);
    await store.update({ autoSyncIntervalMinutes: 15 });
    assert.equal(store.get().githubProxyUrlsCustomized, true, 'unrelated updates keep the customization flag');
    await store.update({ autoSyncIntervalMinutes: 0 });
    const intervalWritten = JSON.parse(await readFile(join(tempRoot, 'settings.json'), 'utf8'));
    assert.equal(intervalWritten.autoSyncIntervalMinutes, 0);
    assert.equal(intervalWritten.autoSyncIntervalCustomized, true, 'explicit save marks the interval as customized');
    const intervalReloaded = await new SettingsStore({ dataDir: tempRoot }).load();
    assert.equal(intervalReloaded.autoSyncIntervalMinutes, 0, 'explicitly disabled interval survives reload');
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});
