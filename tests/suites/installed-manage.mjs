import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';

import { MARKER_FILENAME } from '../../minimax-plugin-marketplace/miniapp/node/lib/markers.mjs';
import { resolvePluginDataRoot } from '../../minimax-plugin-marketplace/miniapp/node/lib/plugin-data.mjs';
import { api, fixtures, installDirect, state, updateDirect } from '../fixtures/marketplace-server.mjs';
import { githubRawRoutes, listFetchCounts } from '../fixtures/http.mjs';
import { writeFixturePlugin } from '../fixtures/package-builders.mjs';
import { PNG_BYTES } from '../helpers.mjs';

test('install writes marketplace marker for inbox and direct with source info', async () => {
  const { httpBase, dataDir, pluginsDir } = state;
  const updSourceRes = await api('POST', '/api/sources', { url: httpBase + '/upd/minimax-plugin-bazaar.json' });
  assert.equal(updSourceRes.status, 200, JSON.stringify(updSourceRes.body));
  const updSource = updSourceRes.body.source;
  assert.equal(updSource.error, null);
  assert.equal(updSource.name, '更新源');
  const sourceUpdId = updSource.id;
  state.sourceUpdId = sourceUpdId;

  const inbox = await api('POST', '/api/install', { sourceId: sourceUpdId, name: 'same-plugin', version: '1.0.0' });
  assert.equal(inbox.status, 200, JSON.stringify(inbox.body));
  assert.equal(inbox.body.mode, 'inbox');
  const inboxPath = join(dataDir, 'inbox', 'same-plugin-1.0.0');
  assert.equal(inbox.body.path, inboxPath);
  const inboxMarker = JSON.parse(await readFile(join(inboxPath, MARKER_FILENAME), 'utf8'));
  assert.deepEqual(inbox.body.marker, inboxMarker);
  assert.equal(inboxMarker.schemaVersion, 1);
  assert.equal(inboxMarker.installedBy, 'minimax-plugin-marketplace');
  assert.equal(inboxMarker.name, 'same-plugin');
  assert.equal(inboxMarker.version, '1.0.0');
  assert.equal(inboxMarker.installMode, 'inbox');
  assert.equal(new Date(inboxMarker.installedAt).toISOString(), inboxMarker.installedAt);
  assert.equal(inboxMarker.sha256, fixtures.same100.sha256);
  assert.deepEqual(inboxMarker.source, {
    type: 'source',
    sourceId: sourceUpdId,
    sourceName: '更新源',
    sourceUrl: httpBase + '/upd/minimax-plugin-bazaar.json',
    entryName: 'same-plugin',
    version: '1.0.0',
  });

  const direct = await installDirect(sourceUpdId, 'upd-plugin', '1.0.0');
  assert.equal(direct.status, 200, JSON.stringify(direct.body));
  assert.equal(direct.body.marker.installMode, 'direct');
  const directDir = join(pluginsDir, 'upd-plugin');
  const directMarker = JSON.parse(await readFile(join(directDir, MARKER_FILENAME), 'utf8'));
  assert.deepEqual(direct.body.marker, directMarker);
  assert.equal(directMarker.schemaVersion, 1);
  assert.equal(directMarker.installedBy, 'minimax-plugin-marketplace');
  assert.equal(directMarker.name, 'upd-plugin');
  assert.equal(directMarker.version, '1.0.0');
  assert.equal(directMarker.installMode, 'direct');
  assert.equal(directMarker.sha256, fixtures.upd100.sha256);
  assert.equal(new Date(directMarker.installedAt).toISOString(), directMarker.installedAt);
  assert.deepEqual(directMarker.source, {
    type: 'source',
    sourceId: sourceUpdId,
    sourceName: '更新源',
    sourceUrl: httpBase + '/upd/minimax-plugin-bazaar.json',
    entryName: 'upd-plugin',
    version: '1.0.0',
  });
  assert.deepEqual(
    (await readdir(pluginsDir)).filter((entry) => entry.startsWith('.marketplace-staging-')),
    [],
    'no staging residue after direct install',
  );
});

test('installed scan reports managed marker, latestVersion and updateAvailable', async () => {
  const { sourceUpdId, sourceMainId, pluginsDir } = state;
  const sameDirect = await installDirect(sourceUpdId, 'same-plugin', '1.0.0');
  assert.equal(sameDirect.status, 200, JSON.stringify(sameDirect.body));

  const externalDir = await writeFixturePlugin(pluginsDir, 'external-plugin', '9.9.9');
  assert.equal(existsSync(join(externalDir, MARKER_FILENAME)), false);

  const baseMarker = {
    schemaVersion: 1,
    installedBy: 'minimax-plugin-marketplace',
    name: 'orphan-plugin',
    version: '1.0.0',
    installMode: 'direct',
    installedAt: new Date().toISOString(),
    sha256: 'a'.repeat(64),
    source: {
      type: 'source',
      sourceId: 'missing-source',
      sourceName: '缺失源',
      sourceUrl: 'https://example.test/x.json',
      entryName: 'orphan-plugin',
      version: '1.0.0',
    },
  };
  await writeFixturePlugin(pluginsDir, 'orphan-plugin', '1.0.0', baseMarker);
  await writeFixturePlugin(pluginsDir, 'tampered-plugin', '1.0.0', {
    ...baseMarker,
    name: 'tampered-plugin',
    installedBy: 'someone-else',
  });
  await writeFixturePlugin(pluginsDir, 'mismatch-plugin', '1.0.0', { ...baseMarker, name: 'other-name' });

  const res = await api('GET', '/api/installed');
  assert.equal(res.status, 200);
  const byName = new Map(res.body.items.map((item) => [item.name, item]));

  const demo = byName.get('demo-plugin');
  assert.equal(demo.managed, true);
  assert.equal(demo.marker.name, 'demo-plugin');
  assert.equal(demo.marker.installMode, 'direct');
  assert.equal(demo.marker.source.sourceId, sourceMainId);
  assert.equal(demo.marker.source.sourceName, '测试主源');
  assert.equal(demo.latestVersion, '1.1.0');
  assert.equal(demo.updateAvailable, true);

  const upd = byName.get('upd-plugin');
  assert.equal(upd.managed, true);
  assert.equal(upd.latestVersion, '2.0.0');
  assert.equal(upd.updateAvailable, true);

  const same = byName.get('same-plugin');
  assert.equal(same.managed, true);
  assert.equal(same.latestVersion, '1.0.0');
  assert.equal(same.updateAvailable, false);

  const external = byName.get('external-plugin');
  assert.equal(external.managed, false);
  assert.equal(external.marker, null);
  assert.equal(external.latestVersion, null);
  assert.equal(external.updateAvailable, null);

  // 已安装插件图标来自插件自身清单，并由 /api/installed/icon 提供
  assert.ok(demo.iconUrl.startsWith('/api/installed/icon?name=demo-plugin&variant=light'), demo.iconUrl);
  assert.equal(demo.darkIconUrl, null);
  assert.equal(external.iconUrl, null);
  assert.equal(external.darkIconUrl, null);
  const iconResponse = await fetch(state.marketplaceBase + demo.iconUrl);
  assert.equal(iconResponse.status, 200);
  assert.equal(iconResponse.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await iconResponse.arrayBuffer()), PNG_BYTES);

  for (const [query, status, code] of [
    ['?name=no-such-plugin', 404, 'not-found'],
    ['', 400, 'invalid-request'],
    ['?name=' + encodeURIComponent('../evil'), 400, 'invalid-name'],
    ['?name=demo-plugin&variant=bogus', 400, 'invalid-request'],
  ]) {
    const res = await api('GET', '/api/installed/icon' + query);
    assert.equal(res.status, status, query);
    assert.equal(res.body.error.code, code, query);
  }

  // 亮/暗图标：两个不同字节的合法文件，按 variant 返回对应内容
  const bothDir = await writeFixturePlugin(pluginsDir, 'icon-both-plugin', '1.0.0');
  const lightBytes = Buffer.concat([PNG_BYTES, Buffer.from([0x01])]);
  const darkBytes = Buffer.concat([PNG_BYTES, Buffer.from([0x02])]);
  await writeFile(join(bothDir, 'icon.png'), lightBytes);
  await writeFile(join(bothDir, 'icon-dark.png'), darkBytes);
  const bothManifest = { schemaVersion: 1, name: 'icon-both-plugin', displayName: 'Icon Both', version: '1.0.0', icon: './icon.png', darkIcon: 'icon-dark.png' };
  const writeBothManifest = (extra) => writeFile(join(bothDir, '.minimax-plugin', 'plugin.json'), JSON.stringify({ ...bothManifest, ...extra }));
  await writeBothManifest({});
  const scanWithIcons = await api('GET', '/api/installed');
  const both = scanWithIcons.body.items.find((item) => item.name === 'icon-both-plugin');
  assert.ok(both.iconUrl.includes('variant=light'), both.iconUrl);
  assert.ok(both.darkIconUrl.includes('variant=dark'), both.darkIconUrl);
  const lightRes = await fetch(state.marketplaceBase + both.iconUrl);
  assert.deepEqual(Buffer.from(await lightRes.arrayBuffer()), lightBytes);
  const darkRes = await fetch(state.marketplaceBase + both.darkIconUrl);
  assert.deepEqual(Buffer.from(await darkRes.arrayBuffer()), darkBytes);

  // darkIcon 非法：扫描不报错、不输出 darkIconUrl，dark 请求回退亮色
  await writeBothManifest({ darkIcon: '../outside.png' });
  const scanBadDark = await api('GET', '/api/installed');
  const badDark = scanBadDark.body.items.find((item) => item.name === 'icon-both-plugin');
  assert.ok(badDark.iconUrl, 'light icon still exposed');
  assert.equal(badDark.darkIconUrl, null);
  const fallbackRes = await fetch(state.marketplaceBase + '/api/installed/icon?name=icon-both-plugin&variant=dark');
  assert.equal(fallbackRes.status, 200);
  assert.deepEqual(Buffer.from(await fallbackRes.arrayBuffer()), lightBytes);

  // darkIcon 与 icon 同路径：不额外输出 darkIconUrl
  await writeBothManifest({ darkIcon: 'icon.png' });
  const scanSameDark = await api('GET', '/api/installed');
  const sameDark = scanSameDark.body.items.find((item) => item.name === 'icon-both-plugin');
  assert.ok(sameDark.iconUrl);
  assert.equal(sameDark.darkIconUrl, null);

  const orphan = byName.get('orphan-plugin');
  assert.equal(orphan.managed, true);
  assert.equal(orphan.marker.source.sourceId, 'missing-source');
  assert.equal(orphan.latestVersion, null);
  assert.equal(orphan.updateAvailable, null);

  for (const name of ['tampered-plugin', 'mismatch-plugin']) {
    const item = byName.get(name);
    assert.equal(item.managed, false, name + ' with invalid or mismatched marker is external');
    assert.equal(item.marker, null);
    assert.equal(item.latestVersion, null);
    assert.equal(item.updateAvailable, null);
  }
});

test('uninstall backs up managed plugin dir and rejects external plugins', async () => {
  const { pluginsDir, dataDir, pluginDataRoot } = state;
  const sameLiveDir = join(pluginDataRoot, 'liveboards', 'same-plugin');
  const sameHooksDir = join(pluginDataRoot, 'hooks', 'same-plugin');
  const externalLiveDir = join(pluginDataRoot, 'liveboards', 'external-plugin');
  await mkdir(sameLiveDir, { recursive: true });
  await mkdir(sameHooksDir, { recursive: true });
  await mkdir(externalLiveDir, { recursive: true });
  const managed = await api('POST', '/api/uninstall', { name: 'same-plugin' });
  assert.equal(managed.status, 200, JSON.stringify(managed.body));
  assert.equal(managed.body.ok, true);
  assert.equal(managed.body.name, 'same-plugin');
  assert.equal(managed.body.removed, true);
  assert.equal(managed.body.trashedTo, undefined, 'uninstall no longer moves the plugin to trash');
  assert.match(managed.body.backupId, /^[0-9]{8}T[0-9]{6}Z-[a-f0-9]{6}$/);
  const backupDir = join(dataDir, 'backups', 'same-plugin', managed.body.backupId);
  const trashedMarker = JSON.parse(await readFile(join(backupDir, 'payload', MARKER_FILENAME), 'utf8'));
  assert.equal(trashedMarker.name, 'same-plugin');
  const backupMeta = JSON.parse(await readFile(join(backupDir, 'meta.json'), 'utf8'));
  assert.equal(backupMeta.reason, 'uninstall');
  assert.equal(backupMeta.pluginId, 'same-plugin');
  const trashEntries = existsSync(join(dataDir, 'trash')) ? await readdir(join(dataDir, 'trash')) : [];
  assert.equal(trashEntries.some((entry) => entry.startsWith('same-plugin-')), false, 'uninstall does not use trash');
  assert.equal(existsSync(join(pluginsDir, 'same-plugin')), false);
  assert.equal(existsSync(sameLiveDir), true, '默认卸载不删除插件数据');
  assert.equal(existsSync(sameHooksDir), true, '默认卸载不删除插件 Hook 数据');

  const afterUninstall = await api('GET', '/api/installed');
  assert.equal(afterUninstall.body.items.some((item) => item.name === 'same-plugin'), false);

  for (const name of ['external-plugin', 'tampered-plugin', 'mismatch-plugin']) {
    const refused = await api('POST', '/api/uninstall', name === 'external-plugin' ? { name, deleteData: true } : { name });
    assert.equal(refused.status, 409, name);
    assert.equal(refused.body.ok, false);
    assert.equal(refused.body.error.code, 'not-managed');
    assert.ok(refused.body.error.message.includes('不是由插件市场安装'), refused.body.error.message);
    assert.equal(existsSync(join(pluginsDir, name)), true);
  }

  assert.equal(existsSync(externalLiveDir), true, '被拒绝的卸载不删除插件数据');

  const orphan = await api('POST', '/api/uninstall', { name: 'orphan-plugin' });
  assert.equal(orphan.status, 200, 'managed plugin with unavailable source can still be uninstalled');
  assert.equal(existsSync(join(pluginsDir, 'orphan-plugin')), false);

  const missing = await api('POST', '/api/uninstall', { name: 'no-such-plugin' });
  assert.equal(missing.status, 404);
  assert.equal(missing.body.error.code, 'not-installed');

  const invalid = await api('POST', '/api/uninstall', { name: '../evil' });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.body.error.code, 'invalid-name');
});

test('uninstall deleteData removes only the plugin host data directories', async () => {
  const { sourceUpdId, pluginsDir, pluginDataRoot, dataDir, tempRoot } = state;
  const installed = await installDirect(sourceUpdId, 'same-plugin', '1.0.0');
  assert.equal(installed.status, 200, JSON.stringify(installed.body));
  const pluginDir = join(pluginsDir, 'same-plugin');
  assert.equal(existsSync(pluginDir), true);

  const pluginLiveDir = join(pluginDataRoot, 'liveboards', 'same-plugin');
  const pluginHooksDir = join(pluginDataRoot, 'hooks', 'same-plugin');
  await mkdir(pluginLiveDir, { recursive: true });
  await mkdir(pluginHooksDir, { recursive: true });
  await writeFile(join(pluginLiveDir, 'settings.json'), '{"ok":true}');
  await writeFile(join(pluginHooksDir, 'state.json'), '{"ok":true}');
  const keepLiveDir = join(pluginDataRoot, 'liveboards', 'keep-plugin');
  const keepHooksDir = join(pluginDataRoot, 'hooks', 'keep-plugin');
  await mkdir(keepLiveDir, { recursive: true });
  await mkdir(keepHooksDir, { recursive: true });
  await writeFile(join(keepLiveDir, 'x'), 'x');
  await writeFile(join(keepHooksDir, 'x'), 'x');

  const invalid = await api('POST', '/api/uninstall', { name: 'same-plugin', deleteData: 'yes' });
  assert.equal(invalid.status, 400, JSON.stringify(invalid.body));
  assert.equal(invalid.body.error.code, 'invalid-request');
  assert.equal(existsSync(pluginDir), true, '非法 deleteData 不产生副作用');
  assert.equal(existsSync(pluginLiveDir), true);
  assert.equal(existsSync(pluginHooksDir), true);

  const removed = await api('POST', '/api/uninstall', { name: 'same-plugin', deleteData: true });
  assert.equal(removed.status, 200, JSON.stringify(removed.body));
  assert.equal(removed.body.ok, true);
  assert.equal(removed.body.removed, true);
  assert.equal(removed.body.data.requested, true);
  assert.equal(removed.body.data.deleted, true);
  assert.deepEqual(new Set(removed.body.data.removed), new Set(['liveboards', 'hooks']));
  assert.deepEqual(removed.body.data.failed, []);

  assert.equal(existsSync(pluginDir), false);
  assert.equal(existsSync(pluginLiveDir), false);
  assert.equal(existsSync(pluginHooksDir), false);
  assert.equal(existsSync(join(keepLiveDir, 'x')), true, '兄弟插件数据不受影响');
  assert.equal(existsSync(join(keepHooksDir, 'x')), true, '兄弟插件 Hook 数据不受影响');

  assert.equal(
    resolvePluginDataRoot({ dataDir: join(pluginDataRoot, 'liveboards', 'minimax-plugin-marketplace') }),
    pluginDataRoot,
  );
  assert.equal(resolvePluginDataRoot({ pluginsDir }), pluginDataRoot);
  assert.equal(resolvePluginDataRoot({ dataDir: join(dataDir, 'plain'), pluginsDir: join(tempRoot, 'not-plugins') }), null);
});

test('uninstall deleteData reports partial failure without rolling back', async () => {
  const { sourceUpdId, pluginsDir, pluginDataRoot } = state;
  const installed = await installDirect(sourceUpdId, 'same-plugin', '1.0.0');
  assert.equal(installed.status, 200, JSON.stringify(installed.body));
  const pluginDir = join(pluginsDir, 'same-plugin');
  const liveTarget = join(pluginDataRoot, 'liveboards', 'same-plugin');
  const hooksTarget = join(pluginDataRoot, 'hooks', 'same-plugin');
  await mkdir(dirname(liveTarget), { recursive: true });
  await writeFile(liveTarget, 'not a directory');
  await mkdir(hooksTarget, { recursive: true });

  const res = await api('POST', '/api/uninstall', { name: 'same-plugin', deleteData: true });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(existsSync(pluginDir), false, '部分失败不回滚卸载');
  assert.equal(res.body.data.requested, true);
  assert.equal(res.body.data.deleted, false);
  assert.ok(res.body.data.removed.includes('hooks'));
  assert.ok(res.body.data.failed.some((entry) => entry.kind === 'liveboards' && entry.code === 'not-directory'));
  assert.equal(existsSync(liveTarget), true, '非目录目标不会被删除');
});

test('update replaces managed plugin, handles up-to-date, failures and rejections', async () => {
  const { sourceUpdId, pluginsDir, dataDir, httpBase } = state;
  const badInstall = await installDirect(sourceUpdId, 'badupd-plugin', '1.0.0');
  assert.equal(badInstall.status, 200, JSON.stringify(badInstall.body));
  const badDir = join(pluginsDir, 'badupd-plugin');
  const badMarkerBefore = await readFile(join(badDir, MARKER_FILENAME), 'utf8');
  const badFailed = await updateDirect('badupd-plugin');
  assert.equal(badFailed.status, 400, JSON.stringify(badFailed.body));
  assert.equal(badFailed.body.error.code, 'invalid-entry-path');
  const badManifestAfter = JSON.parse(await readFile(join(badDir, '.minimax-plugin', 'plugin.json'), 'utf8'));
  assert.equal(badManifestAfter.version, '1.0.0', 'old version remains after failed update');
  assert.equal(await readFile(join(badDir, MARKER_FILENAME), 'utf8'), badMarkerBefore);
  assert.equal(existsSync(join(dataDir, 'backups', 'badupd-plugin')), false, 'failed update leaves no backup');
  assert.deepEqual(
    (await readdir(pluginsDir)).filter((entry) => entry.startsWith('.marketplace-staging-')),
    [],
    'staging cleaned after failed update',
  );

  const updated = await updateDirect('upd-plugin');
  assert.equal(updated.status, 200, JSON.stringify(updated.body));
  assert.equal(updated.body.ok, true);
  assert.equal(updated.body.updated, true);
  assert.equal(updated.body.name, 'upd-plugin');
  assert.equal(updated.body.fromVersion, '1.0.0');
  assert.equal(updated.body.toVersion, '2.0.0');
  const updDir = join(pluginsDir, 'upd-plugin');
  const updMarker = JSON.parse(await readFile(join(updDir, MARKER_FILENAME), 'utf8'));
  assert.deepEqual(updated.body.marker, updMarker);
  assert.equal(updMarker.version, '2.0.0');
  assert.equal(updMarker.installMode, 'direct');
  assert.equal(updMarker.sha256, fixtures.upd200.sha256);
  assert.equal(new Date(updMarker.installedAt).toISOString(), updMarker.installedAt);
  assert.deepEqual(updMarker.source, {
    type: 'source',
    sourceId: sourceUpdId,
    sourceName: '更新源',
    sourceUrl: httpBase + '/upd/minimax-plugin-bazaar.json',
    entryName: 'upd-plugin',
    version: '2.0.0',
  });
  const updManifest = JSON.parse(await readFile(join(updDir, '.minimax-plugin', 'plugin.json'), 'utf8'));
  assert.equal(updManifest.version, '2.0.0');
  assert.match(updated.body.backupId, /^[0-9]{8}T[0-9]{6}Z-[a-f0-9]{6}$/);
  const updBackupDir = join(dataDir, 'backups', 'upd-plugin', updated.body.backupId);
  const updMeta = JSON.parse(await readFile(join(updBackupDir, 'meta.json'), 'utf8'));
  assert.equal(updMeta.reason, 'update');
  assert.equal(updMeta.version, '1.0.0');
  const oldManifest = JSON.parse(await readFile(join(updBackupDir, 'payload', '.minimax-plugin', 'plugin.json'), 'utf8'));
  assert.equal(oldManifest.version, '1.0.0');
  const trashNames = await readdir(join(dataDir, 'trash'));
  assert.equal(trashNames.some((entry) => entry.startsWith('upd-plugin-')), false, 'update keeps a backup instead of trash');
  assert.deepEqual(
    (await readdir(pluginsDir)).filter((entry) => entry.startsWith('.marketplace-staging-')),
    [],
    'no staging residue after update',
  );

  const upToDate = await updateDirect('upd-plugin');
  assert.equal(upToDate.status, 200);
  assert.equal(upToDate.body.ok, true);
  assert.equal(upToDate.body.upToDate, true);
  assert.equal(upToDate.body.version, '2.0.0');
  assert.equal(upToDate.body.updated, undefined);

  const installedAfter = await api('GET', '/api/installed');
  const updItem = installedAfter.body.items.find((item) => item.name === 'upd-plugin');
  assert.equal(updItem.version, '2.0.0');
  assert.equal(updItem.latestVersion, '2.0.0');
  assert.equal(updItem.updateAvailable, false);

  for (const name of ['external-plugin', 'tampered-plugin']) {
    const refused = await api('POST', '/api/update/preview', { name });
    assert.equal(refused.status, 409, name);
    assert.equal(refused.body.error.code, 'not-managed');
    assert.ok(refused.body.error.message.includes('不是由插件市场安装'), refused.body.error.message);
  }
  const missing = await api('POST', '/api/update/preview', { name: 'no-such-plugin' });
  assert.equal(missing.status, 404);
  assert.equal(missing.body.error.code, 'not-installed');

  const ghostMarker = {
    schemaVersion: 1,
    installedBy: 'minimax-plugin-marketplace',
    name: 'ghost-missing',
    version: '1.0.0',
    installMode: 'direct',
    installedAt: new Date().toISOString(),
    sha256: 'b'.repeat(64),
    source: {
      type: 'source',
      sourceId: 'missing-source',
      sourceName: '缺失源',
      sourceUrl: 'https://example.test/x.json',
      entryName: 'ghost-missing',
      version: '1.0.0',
    },
  };
  await writeFixturePlugin(pluginsDir, 'ghost-missing', '1.0.0', ghostMarker);
  const noSource = await api('POST', '/api/update/preview', { name: 'ghost-missing' });
  assert.equal(noSource.status, 409);
  assert.equal(noSource.body.error.code, 'source-unavailable');

  await writeFixturePlugin(pluginsDir, 'ghost-entry', '1.0.0', {
    ...ghostMarker,
    name: 'ghost-entry',
    source: {
      type: 'source',
      sourceId: sourceUpdId,
      sourceName: '更新源',
      sourceUrl: httpBase + '/upd/minimax-plugin-bazaar.json',
      entryName: 'ghost-entry',
      version: '1.0.0',
    },
  });
  const noEntry = await api('POST', '/api/update/preview', { name: 'ghost-entry' });
  assert.equal(noEntry.status, 409);
  assert.equal(noEntry.body.error.code, 'source-unavailable');
});

test('update and installed scan respect the effective source state', async () => {
  const { sourceUpdId, httpBase } = state;
  const disabled = await api('POST', '/api/sources/' + encodeURIComponent(sourceUpdId) + '/enable', { enabled: false });
  assert.equal(disabled.status, 200, JSON.stringify(disabled.body));
  try {
    const res = await api('POST', '/api/update/preview', { name: 'upd-plugin' });
    assert.equal(res.status, 400, JSON.stringify(res.body));
    assert.equal(res.body.error.code, 'source-disabled');
    const installed = await api('GET', '/api/installed');
    const upd = installed.body.items.find((item) => item.name === 'upd-plugin');
    assert.equal(upd.latestVersion, null, 'disabled source is skipped by the installed scan');
    assert.equal(upd.updateAvailable, null);
  } finally {
    const reenabled = await api('POST', '/api/sources/' + encodeURIComponent(sourceUpdId) + '/enable', { enabled: true });
    assert.equal(reenabled.status, 200);
  }

  // 被已启用订阅源子仓库覆盖的独立源：更新检测应读取子源最新索引，而不是独立源的旧缓存。
  const rawPath = '/acme/alpha-repo/HEAD/minimax-plugin-bazaar.json';
  const originalRaw = githubRawRoutes.get(rawPath);
  const listCountPath = '/lists/minimax-plugin-repo-list.txt';
  const listCountBefore = listFetchCounts[listCountPath];
  let independentId = null;
  let listSourceId = null;
  try {
    const independent = await api('POST', '/api/sources', { url: 'https://github.com/acme/alpha-repo' });
    assert.equal(independent.status, 200, JSON.stringify(independent.body));
    independentId = independent.body.source.id;
    const installedAlpha = await installDirect(independentId, 'alpha-plugin', '1.0.0');
    assert.equal(installedAlpha.status, 200, JSON.stringify(installedAlpha.body));

    const listAdded = await api('POST', '/api/sources', { url: httpBase + '/lists/minimax-plugin-repo-list.txt' });
    assert.equal(listAdded.status, 200, JSON.stringify(listAdded.body));
    listSourceId = listAdded.body.source.id;
    const listed = await api('GET', '/api/sources');
    assert.equal(
      listed.body.sources.some((source) => source.id === independentId),
      false,
      'covered independent source is hidden from the source list',
    );

    const originalIndex = JSON.parse(originalRaw.body);
    originalIndex.plugins['alpha-plugin'].releases['1.1.0'] = {
      ...originalIndex.plugins['alpha-plugin'].releases['1.0.0'],
    };
    githubRawRoutes.set(rawPath, { status: 200, body: JSON.stringify(originalIndex) });
    const refreshed = await api('POST', '/api/sources/' + encodeURIComponent(listSourceId) + '/refresh');
    assert.equal(refreshed.status, 200, JSON.stringify(refreshed.body));

    const installed = await api('GET', '/api/installed');
    const alpha = installed.body.items.find((item) => item.name === 'alpha-plugin');
    assert.equal(alpha.latestVersion, '1.1.0', 'latest version comes from the covering subscription child');
    assert.equal(alpha.updateAvailable, true);
  } finally {
    if (githubRawRoutes.has(rawPath) && originalRaw) githubRawRoutes.set(rawPath, originalRaw);
    // 该计数由其它套件断言，恢复本次测试前的值。
    if (listCountBefore === undefined) delete listFetchCounts[listCountPath];
    else listFetchCounts[listCountPath] = listCountBefore;
    const uninstall = await api('POST', '/api/uninstall', { name: 'alpha-plugin' });
    assert.ok([200, 404].includes(uninstall.status), JSON.stringify(uninstall.body));
    if (listSourceId) await api('DELETE', '/api/sources/' + encodeURIComponent(listSourceId));
    if (independentId) await api('DELETE', '/api/sources/' + encodeURIComponent(independentId));
  }
});

function managedMarker({ name, version, sourceId, sourceUrl, entryName }) {
  return {
    schemaVersion: 1,
    installedBy: 'minimax-plugin-marketplace',
    name,
    version,
    installMode: 'direct',
    installedAt: new Date().toISOString(),
    sha256: 'c'.repeat(64),
    source: { type: 'source', sourceId, sourceName: '旧独立源', sourceUrl, entryName, version },
  };
}

test('installed scan and update fall back to marker sourceUrl when sourceId is stale', async () => {
  const { httpBase, pluginsDir } = state;
  // 该计数由 repo-list-sources 套件断言，须在新增订阅源前捕获，并在 finally 中恢复。
  const listCountPath = '/lists/minimax-plugin-repo-list.txt';
  const listCountBefore = listFetchCounts[listCountPath];
  const listAdded = await api('POST', '/api/sources', { url: httpBase + '/lists/minimax-plugin-repo-list.txt' });
  assert.equal(listAdded.status, 200, JSON.stringify(listAdded.body));
  const listSourceId = listAdded.body.source.id;
  const sourcesRes = await api('GET', '/api/sources');
  const listSource = sourcesRes.body.sources.find((source) => source.id === listSourceId);
  const alphaChild = listSource?.children?.find((child) => child.repoUrl === 'https://github.com/acme/alpha-repo');
  assert.ok(alphaChild, 'subscription child for acme/alpha-repo exists');
  const rawPath = '/acme/alpha-repo/HEAD/minimax-plugin-bazaar.json';
  const originalRaw = githubRawRoutes.get(rawPath);
  const staleId = 'stale00000000';
  try {
    await writeFixturePlugin(
      pluginsDir,
      'alpha-plugin',
      '1.0.0',
      managedMarker({
        name: 'alpha-plugin',
        version: '1.0.0',
        sourceId: staleId,
        sourceUrl: 'https://github.com/acme/alpha-repo',
        entryName: 'alpha-plugin',
      }),
    );
    const scan = await api('GET', '/api/installed');
    const item = scan.body.items.find((entry) => entry.name === 'alpha-plugin');
    assert.equal(item.managed, true);
    assert.equal(item.latestVersion, '1.0.0', 'stale sourceId falls back to the subscription child index');
    assert.equal(item.updateAvailable, false);

    const upToDate = await updateDirect('alpha-plugin');
    assert.equal(upToDate.status, 200, JSON.stringify(upToDate.body));
    assert.equal(upToDate.body.upToDate, true, 'update resolves the fallback source instead of source-unavailable');

    // 子仓库索引出现新版本 -> 扫描与更新都能看到
    const originalIndex = JSON.parse(originalRaw.body);
    originalIndex.plugins['alpha-plugin'].releases['1.1.0'] = {
      ...originalIndex.plugins['alpha-plugin'].releases['1.0.0'],
    };
    githubRawRoutes.set(rawPath, { status: 200, body: JSON.stringify(originalIndex) });
    const refreshed = await api('POST', '/api/sources/' + encodeURIComponent(listSourceId) + '/refresh');
    assert.equal(refreshed.status, 200, JSON.stringify(refreshed.body));
    const scanNew = await api('GET', '/api/installed');
    const newItem = scanNew.body.items.find((entry) => entry.name === 'alpha-plugin');
    assert.equal(newItem.latestVersion, '1.1.0');
    assert.equal(newItem.updateAvailable, true);

    // 匹配到的子仓库被停用 -> 扫描不给更新，更新报 source-disabled
    const disabled = await api('POST', '/api/sources/' + encodeURIComponent(alphaChild.id) + '/enable', {
      enabled: false,
    });
    assert.equal(disabled.status, 200, JSON.stringify(disabled.body));
    const scanDisabled = await api('GET', '/api/installed');
    const disabledItem = scanDisabled.body.items.find((entry) => entry.name === 'alpha-plugin');
    assert.equal(disabledItem.latestVersion, null);
    assert.equal(disabledItem.updateAvailable, null);
    const updateDisabled = await api('POST', '/api/update/preview', { name: 'alpha-plugin' });
    assert.equal(updateDisabled.status, 400, JSON.stringify(updateDisabled.body));
    assert.equal(updateDisabled.body.error.code, 'source-disabled');
    const reenabled = await api('POST', '/api/sources/' + encodeURIComponent(alphaChild.id) + '/enable', {
      enabled: true,
    });
    assert.equal(reenabled.status, 200, JSON.stringify(reenabled.body));

    // sourceId 与 sourceUrl 都匹配不到 -> 保持旧语义
    await writeFixturePlugin(
      pluginsDir,
      'stale-miss-plugin',
      '1.0.0',
      managedMarker({
        name: 'stale-miss-plugin',
        version: '1.0.0',
        sourceId: staleId,
        sourceUrl: 'https://github.com/acme/not-subscribed',
        entryName: 'alpha-plugin',
      }),
    );
    const scanMiss = await api('GET', '/api/installed');
    const missItem = scanMiss.body.items.find((entry) => entry.name === 'stale-miss-plugin');
    assert.equal(missItem.latestVersion, null);
    assert.equal(missItem.updateAvailable, null);
    const updateMiss = await api('POST', '/api/update/preview', { name: 'stale-miss-plugin' });
    assert.equal(updateMiss.status, 409, JSON.stringify(updateMiss.body));
    assert.equal(updateMiss.body.error.code, 'source-unavailable');
  } finally {
    if (originalRaw) githubRawRoutes.set(rawPath, originalRaw);
    if (listCountBefore === undefined) delete listFetchCounts[listCountPath];
    else listFetchCounts[listCountPath] = listCountBefore;
    await api('POST', '/api/sources/' + encodeURIComponent(alphaChild.id) + '/enable', { enabled: true });
    await api('DELETE', '/api/sources/' + encodeURIComponent(listSourceId));
    for (const name of ['alpha-plugin', 'stale-miss-plugin']) {
      const removed = await api('POST', '/api/uninstall', { name });
      assert.ok([200, 404].includes(removed.status), name + ': ' + JSON.stringify(removed.body));
    }
  }
});
