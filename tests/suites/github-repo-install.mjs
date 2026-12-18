import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { MARKER_FILENAME } from '../../minimax-plugin-marketplace/miniapp/node/lib/markers.mjs';
import { parseZip } from '../../minimax-plugin-marketplace/miniapp/node/lib/zip.mjs';
import { api, fixtures, state } from '../fixtures/marketplace-server.mjs';

test('github repo link packages: inspect and install from repository archives', async () => {
  const { httpBase, dataDir, pluginsDir } = state;
  // 仓库归档 fixture 带显式嵌套目录条目（与真实 codeload 归档一致），检查/安装必须走通。
  assert.ok(
    parseZip(fixtures.repoZipRoot.zip).some((entry) => entry.isDirectory && entry.path === 'repo-plugin-HEAD/.minimax-plugin'),
    'repo archive fixture includes explicit nested directory entries',
  );
  assert.ok(
    parseZip(fixtures.repoZipTree.zip).some((entry) => entry.isDirectory && entry.path === 'mono-v1.2.0/plugins/tree-plugin'),
    'tree archive fixture includes explicit directory entry at subdir root',
  );
  const added = await api('POST', '/api/sources', { url: httpBase + '/new/minimax-plugin-bazaar.json' });
  assert.equal(added.status, 200, JSON.stringify(added.body));
  const source = added.body.source;
  assert.equal(source.error, null);
  assert.equal(source.name, '新格式源');
  assert.equal(source.author, 'tester');
  assert.equal(source.kind, 'index');
  assert.equal(source.entryCount, 7);
  const sourceId = source.id;

  const newCatalog = await api('GET', '/api/catalog?source=' + sourceId);
  const repoItem = newCatalog.body.items.find((item) => item.name === 'repo-plugin');
  assert.ok(repoItem, 'new-format repo plugin listed in catalog');
  assert.equal(repoItem.darkIconUrl, httpBase + '/new/assets/demo-dark.png');
  const repoDetail = await api('GET', '/api/plugin/' + sourceId + '/repo-plugin');
  assert.equal(repoDetail.status, 200);
  const repoPlugin = repoDetail.body.plugin;
  assert.equal(repoPlugin.darkIconUrl, httpBase + '/new/assets/demo-dark.png');
  assert.deepEqual(repoPlugin.previewUrls, [httpBase + '/new/preview/one.png']);
  assert.equal(repoPlugin.readmeUrl, httpBase + '/new/README.md');
  assert.equal(repoPlugin.bugReportUrl, httpBase + '/new/issues');
  assert.equal(repoPlugin.maintainer, 'alice');
  assert.equal(repoPlugin.maintainerUrl, httpBase + '/new/maintainer');
  assert.equal(repoPlugin.distributor, 'bob');
  assert.equal(repoPlugin.distributorUrl, httpBase + '/new/distributor');
  assert.equal(repoPlugin.source.homepage, 'https://example.test/new');
  assert.equal(repoPlugin.source.description, '新格式 fixture');

  const rootInspect = await api('POST', '/api/package/inspect', { sourceId, name: 'repo-plugin', version: '1.0.0' });
  assert.equal(rootInspect.status, 200, JSON.stringify(rootInspect.body));
  assert.equal(rootInspect.body.manifest.name, 'repo-plugin');
  assert.equal(rootInspect.body.fileCount, 5);
  assert.equal(rootInspect.body.archiveSha256, fixtures.repoZipRoot.sha256);
  assert.equal(rootInspect.body.size, fixtures.repoZipRoot.zip.length);
  assert.deepEqual(rootInspect.body.warnings, []);
  assert.equal(rootInspect.body.permissions.skills, 1);
  assert.equal(rootInspect.body.permissions.miniApp, false);
  const downloads = await readdir(join(dataDir, 'downloads'));
  assert.ok(
    downloads.some((name) => name.startsWith('repo-') && name.endsWith('.zip')),
    'repo archive cached',
  );
  assert.deepEqual(await readdir(join(dataDir, 'tmp')), [], 'inspect temp dirs cleaned for repo archives');

  const treeInspect = await api('POST', '/api/package/inspect', { sourceId, name: 'tree-plugin', version: '0.9.0' });
  assert.equal(treeInspect.status, 200, JSON.stringify(treeInspect.body));
  assert.equal(treeInspect.body.manifest.name, 'tree-plugin');
  assert.equal(treeInspect.body.manifest.version, '0.9.0');
  assert.equal(treeInspect.body.fileCount, 4);
  assert.equal(treeInspect.body.archiveSha256, fixtures.repoZipTree.sha256);
  assert.equal(treeInspect.body.permissions.skills, 1);

  const shaInspect = await api('POST', '/api/package/inspect', { sourceId, name: 'repo-sha-plugin', version: '1.0.0' });
  assert.equal(shaInspect.status, 200, JSON.stringify(shaInspect.body));
  assert.equal(shaInspect.body.archiveSha256, fixtures.repoZipSha.sha256);

  const expectInspectError = async (name, status, code) => {
    const res = await api('POST', '/api/package/inspect', { sourceId, name, version: '1.0.0' });
    assert.equal(res.status, status, name + ': ' + JSON.stringify(res.body));
    assert.equal(res.body.ok, false, name);
    assert.equal(res.body.error.code, code, name);
  };
  await expectInspectError('badsha-repo', 502, 'sha256-mismatch');
  await expectInspectError('missing-subdir-plugin', 400, 'repo-subdir-invalid');
  await expectInspectError('nomanifest-plugin', 400, 'missing-manifest');
  await expectInspectError('multiroot-plugin', 400, 'repo-archive-invalid');
  assert.deepEqual(await readdir(join(dataDir, 'tmp')), [], 'failed repo inspect temp dirs cleaned');

  const inbox = await api('POST', '/api/install', {
    sourceId,
    name: 'repo-plugin',
    version: '1.0.0',
    mode: 'inbox',
  });
  assert.equal(inbox.status, 200, JSON.stringify(inbox.body));
  const inboxPath = join(dataDir, 'inbox', 'repo-plugin-1.0.0');
  assert.equal(inbox.body.path, inboxPath);
  assert.equal(existsSync(join(inboxPath, '.minimax-plugin', 'plugin.json')), true);
  assert.equal(inbox.body.marker.sha256, fixtures.repoZipRoot.sha256);
  assert.equal(inbox.body.marker.source.sourceId, sourceId);
  assert.equal(inbox.body.marker.source.sourceName, '新格式源');
  assert.equal(inbox.body.marker.source.entryName, 'repo-plugin');
  assert.equal(inbox.body.marker.source.version, '1.0.0');

  const direct = await api('POST', '/api/install', {
    sourceId,
    name: 'tree-plugin',
    version: '0.9.0',
    mode: 'direct',
    confirm: 'tree-plugin',
  });
  assert.equal(direct.status, 200, JSON.stringify(direct.body));
  const treeDir = join(pluginsDir, 'tree-plugin');
  assert.equal(direct.body.path, treeDir);
  assert.equal(existsSync(join(treeDir, '.minimax-plugin', 'plugin.json')), true);
  assert.equal(existsSync(join(treeDir, 'README.md')), false, 'subdir plugin root installed without wrapper files');
  const treeMarker = JSON.parse(await readFile(join(treeDir, MARKER_FILENAME), 'utf8'));
  assert.equal(treeMarker.sha256, fixtures.repoZipTree.sha256);
  assert.equal(treeMarker.installMode, 'direct');
  assert.equal(treeMarker.source.sourceUrl, httpBase + '/new/minimax-plugin-bazaar.json');
  assert.deepEqual(
    (await readdir(pluginsDir)).filter((entry) => entry.startsWith('.marketplace-staging-') || entry.startsWith('.repo-extract-')),
    [],
    'no staging or extract residue after repo install',
  );

  const installed = await api('GET', '/api/installed');
  const treeItem = installed.body.items.find((item) => item.name === 'tree-plugin');
  assert.ok(treeItem, 'tree-plugin installed');
  assert.equal(treeItem.managed, true);
  assert.equal(treeItem.version, '0.9.0');
  assert.equal(treeItem.latestVersion, '0.9.0');
  assert.equal(treeItem.updateAvailable, false);
});
