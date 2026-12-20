import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { MARKER_FILENAME } from '../../minimax-plugin-marketplace/miniapp/node/lib/markers.mjs';
import { api, state } from '../fixtures/marketplace-server.mjs';

test('install inbox: unpack to inbox, failures leave no residue', async () => {
  const { sourceMainId, sourceNegId, dataDir, pluginsDir } = state;
  assert.equal(existsSync(pluginsDir), false, 'pluginsDir untouched before direct install');

  const inbox = await api('POST', '/api/install', {
    sourceId: sourceMainId,
    name: 'demo-plugin',
    version: '1.0.0',
    mode: 'inbox',
  });
  assert.equal(inbox.status, 200, JSON.stringify(inbox.body));
  assert.equal(inbox.body.ok, true);
  assert.equal(inbox.body.mode, 'inbox');
  const expectedPath = join(dataDir, 'inbox', 'demo-plugin-1.0.0');
  assert.equal(inbox.body.path, expectedPath);
  assert.equal(inbox.body.manifest.name, 'demo-plugin');
  assert.equal(inbox.body.permissions.miniApp, true);
  assert.equal(inbox.body.inboxEntry, 'demo-plugin-1.0.0');
  assert.ok(typeof inbox.body.instructions === 'string' && inbox.body.instructions.includes(expectedPath));
  assert.ok(inbox.body.instructions.includes('预览目录'));
  assert.equal(inbox.body.instructions.includes('收件箱'), false, 'user-facing inbox wording is gone');
  assert.equal(existsSync(join(expectedPath, '.minimax-plugin', 'plugin.json')), true);
  assert.equal(existsSync(join(expectedPath, 'icon.png')), true);
  assert.equal(existsSync(join(expectedPath, 'skills', 'demo', 'SKILL.md')), true);
  const inboxEntries = await readdir(join(dataDir, 'inbox'));
  assert.deepEqual(inboxEntries, ['demo-plugin-1.0.0'], 'no staging residue in inbox');
  assert.equal(existsSync(pluginsDir), false, 'inbox install does not touch pluginsDir');

  // 默认 mode 为 inbox
  const defaultMode = await api('POST', '/api/install', { sourceId: sourceMainId, name: 'plain-plugin', version: '1.0.0' });
  assert.equal(defaultMode.status, 200, JSON.stringify(defaultMode.body));
  assert.equal(defaultMode.body.mode, 'inbox');
  assert.equal(defaultMode.body.path, join(dataDir, 'inbox', 'plain-plugin-1.0.0'));
  assert.equal(defaultMode.body.inboxEntry, 'plain-plugin-1.0.0');

  // 详情接口带出预览目录中已下载的版本（按插件名隔离）
  const demoDetail = await api('GET', '/api/plugin/' + sourceMainId + '/demo-plugin');
  assert.equal(demoDetail.status, 200, JSON.stringify(demoDetail.body));
  assert.deepEqual(demoDetail.body.plugin.inbox, {
    versions: ['1.0.0'],
    entries: [{ version: '1.0.0', entry: 'demo-plugin-1.0.0' }],
  });
  const plainDetail = await api('GET', '/api/plugin/' + sourceMainId + '/plain-plugin');
  assert.deepEqual(plainDetail.body.plugin.inbox, {
    versions: ['1.0.0'],
    entries: [{ version: '1.0.0', entry: 'plain-plugin-1.0.0' }],
  });
  const secondDetail = await api('GET', '/api/plugin/' + sourceMainId + '/second-plugin');
  assert.deepEqual(secondDetail.body.plugin.inbox, { versions: [], entries: [] }, 'other plugins stay empty');

  // 损坏/外来/直接安装标识与非目录条目都被忽略
  const inboxRoot = join(dataDir, 'inbox');
  const fakeMarker = {
    schemaVersion: 1,
    installedBy: 'minimax-plugin-marketplace',
    name: 'demo-plugin',
    version: '9.9.9',
    installMode: 'inbox',
    installedAt: new Date().toISOString(),
    sha256: 'd'.repeat(64),
    source: null,
  };
  await mkdir(join(inboxRoot, 'fake-no-marker'), { recursive: true });
  await writeFile(join(inboxRoot, 'fake-no-marker', 'note.txt'), 'no marker', 'utf8');
  await mkdir(join(inboxRoot, 'fake-bad-marker'), { recursive: true });
  await writeFile(join(inboxRoot, 'fake-bad-marker', MARKER_FILENAME), '{ not json', 'utf8');
  await mkdir(join(inboxRoot, 'fake-direct-marker'), { recursive: true });
  await writeFile(join(inboxRoot, 'fake-direct-marker', MARKER_FILENAME), JSON.stringify({ ...fakeMarker, installMode: 'direct' }), 'utf8');
  await mkdir(join(inboxRoot, 'fake-foreign-marker'), { recursive: true });
  await writeFile(join(inboxRoot, 'fake-foreign-marker', MARKER_FILENAME), JSON.stringify({ ...fakeMarker, installedBy: 'someone-else' }), 'utf8');
  await mkdir(join(inboxRoot, 'fake-inbox-marker'), { recursive: true });
  await writeFile(join(inboxRoot, 'fake-inbox-marker', MARKER_FILENAME), JSON.stringify(fakeMarker), 'utf8');
  await writeFile(join(inboxRoot, 'fake-plain-file'), 'not a directory', 'utf8');
  const mixedDetail = await api('GET', '/api/plugin/' + sourceMainId + '/demo-plugin');
  assert.deepEqual(mixedDetail.body.plugin.inbox.versions, ['9.9.9', '1.0.0']);
  assert.deepEqual(mixedDetail.body.plugin.inbox.entries, [
    { version: '9.9.9', entry: 'fake-inbox-marker' },
    { version: '1.0.0', entry: 'demo-plugin-1.0.0' },
  ]);

  // 清空预览目录后详情回到空数组
  const clearedInbox = await api('POST', '/api/storage/clear', { target: 'inbox' });
  assert.equal(clearedInbox.status, 200, JSON.stringify(clearedInbox.body));
  const emptyDetail = await api('GET', '/api/plugin/' + sourceMainId + '/demo-plugin');
  assert.deepEqual(emptyDetail.body.plugin.inbox, { versions: [], entries: [] });

  const badMode = await api('POST', '/api/install', { sourceId: sourceMainId, name: 'demo-plugin', version: '1.0.0', mode: 'weird' });
  assert.equal(badMode.status, 400);
  assert.equal(badMode.body.error.code, 'invalid-mode');

  // 恶意包安装失败不得留下目录
  const badInbox = await api('POST', '/api/install', {
    sourceId: sourceNegId,
    name: 'traversal-plugin',
    version: '1.0.0',
    mode: 'inbox',
  });
  assert.equal(badInbox.status, 400);
  assert.equal(badInbox.body.error.code, 'invalid-entry-path');
  assert.equal(existsSync(join(dataDir, 'inbox', 'traversal-plugin-1.0.0')), false);
  const inboxAfterFail = await readdir(join(dataDir, 'inbox'));
  assert.deepEqual(inboxAfterFail.filter((name) => name.startsWith('.')), [], 'no staging residue after failed inbox install');
});

test('install direct: confirm guard, atomic write, already-installed, installed scan', async () => {
  const { sourceMainId, sourceNegId, pluginsDir } = state;
  const noConfirm = await api('POST', '/api/install', {
    sourceId: sourceMainId,
    name: 'demo-plugin',
    version: '1.0.0',
    mode: 'direct',
  });
  assert.equal(noConfirm.status, 400);
  assert.equal(noConfirm.body.error.code, 'confirm-required');

  const wrongConfirm = await api('POST', '/api/install', {
    sourceId: sourceMainId,
    name: 'demo-plugin',
    version: '1.0.0',
    mode: 'direct',
    confirm: 'other-plugin',
  });
  assert.equal(wrongConfirm.status, 400);
  assert.equal(wrongConfirm.body.error.code, 'confirm-required');
  assert.equal(existsSync(join(pluginsDir, 'demo-plugin')), false);

  const badDirect = await api('POST', '/api/install', {
    sourceId: sourceNegId,
    name: 'traversal-plugin',
    version: '1.0.0',
    mode: 'direct',
    confirm: 'traversal-plugin',
  });
  assert.equal(badDirect.status, 400);
  assert.equal(badDirect.body.error.code, 'invalid-entry-path');
  assert.equal(existsSync(join(pluginsDir, 'traversal-plugin')), false);
  if (existsSync(pluginsDir)) {
    const left = await readdir(pluginsDir);
    assert.deepEqual(left.filter((name) => name.startsWith('.')), [], 'no staging residue after failed direct install');
  }

  const direct = await api('POST', '/api/install', {
    sourceId: sourceMainId,
    name: 'demo-plugin',
    version: '1.0.0',
    mode: 'direct',
    confirm: 'demo-plugin',
  });
  assert.equal(direct.status, 200, JSON.stringify(direct.body));
  assert.equal(direct.body.ok, true);
  assert.equal(direct.body.mode, 'direct');
  assert.equal(direct.body.inboxEntry, undefined, 'direct installs do not report an inbox entry');
  const targetDir = join(pluginsDir, 'demo-plugin');
  assert.equal(direct.body.path, targetDir);
  assert.equal(existsSync(join(targetDir, '.minimax-plugin', 'plugin.json')), true);
  assert.equal(existsSync(join(targetDir, 'icon.png')), true);
  const writtenManifest = JSON.parse(await readFile(join(targetDir, '.minimax-plugin', 'plugin.json'), 'utf8'));
  assert.equal(writtenManifest.name, 'demo-plugin');
  assert.equal(writtenManifest.version, '1.0.0');
  assert.deepEqual(await readdir(pluginsDir), ['demo-plugin'], 'only final plugin dir in pluginsDir');

  const installed = await api('GET', '/api/installed');
  assert.equal(installed.status, 200);
  assert.equal(installed.body.ok, true);
  assert.equal(installed.body.pluginsDir, pluginsDir);
  assert.equal(installed.body.items.length, 1);
  assert.ok(Array.isArray(installed.body.installed));
  const item = installed.body.items[0];
  assert.equal(item.name, 'demo-plugin');
  assert.equal(item.version, '1.0.0');
  assert.equal(item.displayName, 'Demo Plugin');
  assert.equal(item.path, targetDir);
  assert.equal(item.disabled, null, 'no sqlite db in temp pluginsDir parent -> disabled null');

  const catalog = await api('GET', '/api/catalog');
  const demo = catalog.body.items.find((entry) => entry.name === 'demo-plugin');
  assert.equal(demo.installedVersion, '1.0.0');
  const detail = await api('GET', '/api/plugin/' + sourceMainId + '/demo-plugin');
  assert.equal(detail.body.plugin.installedVersion, '1.0.0');

  const again = await api('POST', '/api/install', {
    sourceId: sourceMainId,
    name: 'demo-plugin',
    version: '1.1.0',
    mode: 'direct',
    confirm: 'demo-plugin',
  });
  assert.equal(again.status, 409);
  assert.equal(again.body.ok, false);
  assert.equal(again.body.error.code, 'already-installed');
  assert.equal(again.body.error.installedVersion, '1.0.0');
  assert.deepEqual(await readdir(pluginsDir), ['demo-plugin']);
});
