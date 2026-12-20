import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { resolveSourceTarget } from '../../minimax-plugin-marketplace/miniapp/node/lib/sources.mjs';
import { api, negSpecs, state } from '../fixtures/marketplace-server.mjs';
import { fetchCounts, routeBuffer, routeJson } from '../fixtures/http.mjs';

const fetchCountOf = (pathname) => fetchCounts[pathname];

test('source URLs: resolution rules and validation', async () => {
  const gh = resolveSourceTarget('https://github.com/owner/repo');
  assert.equal(gh.kind, 'github');
  assert.deepEqual(
    gh.candidates.map((c) => c.fetchUrl),
    [
      'https://raw.githubusercontent.com/owner/repo/HEAD/minimax-plugin-bazaar.json',
      'https://raw.githubusercontent.com/owner/repo/main/minimax-plugin-bazaar.json',
      'https://raw.githubusercontent.com/owner/repo/master/minimax-plugin-bazaar.json',
    ],
  );
  assert.equal(gh.candidates[0].baseUrl, 'https://raw.githubusercontent.com/owner/repo/HEAD/');

  const json = resolveSourceTarget('https://example.test/dir/minimax-plugin-bazaar.json');
  assert.equal(json.kind, 'json');
  assert.equal(json.candidates[0].baseUrl, 'https://example.test/dir/');

  const listTarget = resolveSourceTarget('https://example.test/lists/minimax-plugin-repo-list.txt');
  assert.equal(listTarget.kind, 'list');
  assert.equal(listTarget.url, 'https://example.test/lists/minimax-plugin-repo-list.txt');
  assert.equal(resolveSourceTarget('https://example.test/LISTS/MINIMAX-PLUGIN-REPO-LIST.TXT').kind, 'list');
  const sniffTarget = resolveSourceTarget('https://example.test/feed');
  assert.equal(sniffTarget.kind, 'sniff');
  assert.equal(sniffTarget.url, 'https://example.test/feed');

  const saved = process.env.MARKETPLACE_ALLOW_FILE;
  delete process.env.MARKETPLACE_ALLOW_FILE;
  assert.throws(() => resolveSourceTarget('file:///C:/x/minimax-plugin-bazaar.json'), (err) => err.code === 'invalid-source-url');
  process.env.MARKETPLACE_ALLOW_FILE = saved;

  for (const badUrl of ['', 'not a url', 'ftp://example.test/minimax-plugin-bazaar.json', 'https://github.com/onlyowner']) {
    const res = await api('POST', '/api/sources', { url: badUrl });
    assert.equal(res.status, 400, 'bad url: ' + JSON.stringify(badUrl));
    assert.equal(res.body.ok, false);
    assert.equal(res.body.error.code, 'invalid-source-url', 'bad url code: ' + JSON.stringify(badUrl));
  }
  const noBody = await api('POST', '/api/sources', {});
  assert.equal(noBody.status, 400);
  assert.equal(noBody.body.error.code, 'invalid-source-url');
  const sources = await api('GET', '/api/sources');
  assert.equal(sources.body.sources.length, 1);
  assert.equal(sources.body.sources[0].id, 'builtin-repo-list');
});

test('add sources: http json, file://, duplicate, invalid index', async () => {
  const { httpBase, tempRoot, dataDir } = state;
  const main = await api('POST', '/api/sources', { url: httpBase + '/source/minimax-plugin-bazaar.json' });
  assert.equal(main.status, 200, JSON.stringify(main.body));
  assert.equal(main.body.ok, true);
  const mainSource = main.body.source;
  assert.ok(typeof mainSource.id === 'string' && mainSource.id.length > 0);
  assert.equal(mainSource.url, httpBase + '/source/minimax-plugin-bazaar.json');
  assert.equal(mainSource.enabled, true);
  assert.equal(mainSource.error, null);
  assert.equal(mainSource.entryCount, 5);
  assert.equal(mainSource.name, '测试主源');
  assert.equal(mainSource.author, 'tester');
  assert.ok(typeof mainSource.lastFetchedAt === 'string');
  const sourceMainId = mainSource.id;
  state.sourceMainId = sourceMainId;
  assert.equal(fetchCountOf('/source/minimax-plugin-bazaar.json'), 1);

  const dup = await api('POST', '/api/sources', { url: httpBase + '/source/minimax-plugin-bazaar.json' });
  assert.equal(dup.status, 200);
  assert.equal(dup.body.source.id, sourceMainId);
  assert.equal(fetchCountOf('/source/minimax-plugin-bazaar.json'), 2, 'duplicate add triggers refresh');

  const file = await api('POST', '/api/sources', { url: 'file:///' + join(tempRoot, 'fixture-file', 'minimax-plugin-bazaar.json').replaceAll('\\', '/') });
  assert.equal(file.status, 200, JSON.stringify(file.body));
  assert.equal(file.body.ok, true);
  assert.equal(file.body.source.error, null);
  assert.equal(file.body.source.entryCount, 1);
  assert.equal(file.body.source.name, '文件源');
  state.sourceFileId = file.body.source.id;

  const neg = await api('POST', '/api/sources', { url: httpBase + '/neg/minimax-plugin-bazaar.json' });
  assert.equal(neg.status, 200, JSON.stringify(neg.body));
  assert.equal(neg.body.source.error, null);
  assert.equal(neg.body.source.entryCount, negSpecs.length);
  state.sourceNegId = neg.body.source.id;

  const bad = await api('POST', '/api/sources', { url: httpBase + '/bad/minimax-plugin-bazaar.json' });
  assert.equal(bad.status, 200);
  assert.equal(bad.body.ok, true);
  assert.equal(bad.body.source.errorCode, 'source-parse-failed');
  assert.ok(typeof bad.body.source.error === 'string' && bad.body.source.error.length > 0);
  assert.equal(bad.body.source.entryCount, 0);
  assert.equal(bad.body.source.lastFetchedAt, null);
  assert.equal(bad.body.source.name, null);
  state.sourceBadId = bad.body.source.id;

  const missingFile = await api('POST', '/api/sources', { url: 'file:///' + join(tempRoot, 'fixture-file', 'missing.json').replaceAll('\\', '/') });
  assert.equal(missingFile.status, 200);
  assert.equal(missingFile.body.source.errorCode, 'fetch-failed');
  assert.ok(missingFile.body.source.error.length > 0);
  await api('DELETE', '/api/sources/' + missingFile.body.source.id);

  const list = await api('GET', '/api/sources');
  assert.equal(list.body.sources.length, 5);
  assert.equal(list.body.sources[0].id, 'builtin-repo-list');
  const persisted = JSON.parse(await readFile(join(dataDir, 'sources.json'), 'utf8'));
  assert.equal(persisted.sources.length, 5);
  assert.equal(persisted.sources[0].id, 'builtin-repo-list');
  assert.ok(existsSync(join(dataDir, 'cache', sourceMainId + '.json')));
});

test('catalog aggregation, filters and plugin detail', async () => {
  const { sourceMainId, sourceFileId, sourceBadId, httpBase } = state;
  const all = await api('GET', '/api/catalog');
  assert.equal(all.status, 200);
  assert.equal(all.body.ok, true);
  assert.equal(all.body.items.length, 6 + negSpecs.length, '5 main + 1 file + neg source, bad source excluded');
  assert.equal(all.body.total, 6 + negSpecs.length);
  assert.deepEqual(all.body.catalog, all.body.items);

  const demo = all.body.items.find((item) => item.name === 'demo-plugin');
  assert.ok(demo);
  assert.equal(demo.sourceId, sourceMainId);
  assert.equal(demo.sourceName, '测试主源');
  assert.equal(demo.displayName, 'Demo Plugin');
  assert.equal(demo.description, '演示插件，提供 MCP、Hook 与 Mini App。');
  assert.deepEqual(demo.categories, ['Code', 'Tools']);
  assert.equal(demo.iconUrl, httpBase + '/source/assets/demo.png');
  assert.equal(demo.darkIconUrl, httpBase + '/source/assets/demo-dark.png');
  assert.equal(demo.latestVersion, '1.1.0');
  assert.deepEqual(demo.versions, ['1.1.0', '1.0.0']);
  assert.equal(demo.installedVersion, null);

  const fileItem = all.body.items.find((item) => item.name === 'file-plugin');
  assert.ok(fileItem);
  assert.equal(fileItem.sourceId, sourceFileId);
  assert.equal(fileItem.iconUrl, null);
  assert.equal(fileItem.darkIconUrl, null);

  assert.equal(all.body.items.some((item) => item.name === 'bad-version-plugin'), false);

  const byQuery = await api('GET', '/api/catalog?q=demo');
  assert.deepEqual(byQuery.body.items.map((item) => item.name), ['demo-plugin']);
  const byQuery2 = await api('GET', '/api/catalog?q=' + encodeURIComponent('仅 Skill'));
  assert.deepEqual(byQuery2.body.items.map((item) => item.name), ['plain-plugin']);
  const byCategory = await api('GET', '/api/catalog?category=Code');
  assert.deepEqual(byCategory.body.items.map((item) => item.name), ['demo-plugin', 'second-plugin']);
  const bySource = await api('GET', '/api/catalog?source=' + sourceFileId);
  assert.deepEqual(bySource.body.items.map((item) => item.name), ['file-plugin']);

  const detail = await api('GET', '/api/plugin/' + sourceMainId + '/demo-plugin');
  assert.equal(detail.status, 200);
  assert.equal(detail.body.ok, true);
  const plugin = detail.body.plugin;
  assert.equal(plugin.name, 'demo-plugin');
  assert.equal(plugin.latestVersion, '1.1.0');
  assert.deepEqual(plugin.versions, ['1.1.0', '1.0.0']);
  assert.deepEqual(Object.keys(plugin.releases).sort(), ['1.0.0', '1.1.0']);
  assert.equal(plugin.releases['1.0.0'].package.downloadUrl, httpBase + '/packages/demo-plugin-1.0.0.zip');
  assert.equal(plugin.releases['1.0.0'].package.sha256.length, 64);
  assert.equal(plugin.source.id, sourceMainId);
  assert.equal(plugin.source.name, '测试主源');
  assert.equal(plugin.source.author, 'tester');
  assert.equal(plugin.source.url, httpBase + '/source/minimax-plugin-bazaar.json');
  assert.equal(plugin.darkIconUrl, httpBase + '/source/assets/demo-dark.png');
  assert.deepEqual(plugin.inbox, { versions: [], entries: [] }, 'no inbox downloads yet');

  const noSource = await api('GET', '/api/plugin/deadbeef0000/demo-plugin');
  assert.equal(noSource.status, 404);
  assert.equal(noSource.body.error.code, 'source-not-found');

  const noPlugin = await api('GET', '/api/plugin/' + sourceMainId + '/missing-plugin');
  assert.equal(noPlugin.status, 404);
  assert.equal(noPlugin.body.error.code, 'plugin-not-found');

  const badSourceDetail = await api('GET', '/api/plugin/' + sourceBadId + '/anything');
  assert.equal(badSourceDetail.status, 400);
  assert.equal(badSourceDetail.body.error.code, 'source-unavailable');
});

test('plugin README endpoint: fetch, limits and URL safety', async () => {
  const { httpBase, tempRoot } = state;
  const readmeDir = join(tempRoot, 'readme-fixture');
  await mkdir(readmeDir, { recursive: true });
  const secretPath = join(readmeDir, 'secret.md');
  await writeFile(secretPath, '# SECRET README CONTENT', 'utf8');
  const secretUrl = pathToFileURL(secretPath).href;
  routeBuffer('/readme/OK.md', Buffer.from('# Readme Title\n\nHello **world**.', 'utf8'), 'text/markdown; charset=utf-8');
  routeBuffer('/readme/HUGE.md', Buffer.alloc(512 * 1024 + 16, 97), 'text/markdown');
  const release = { download_url: httpBase + '/packages/demo-plugin-1.0.0.zip', sha256: 'a'.repeat(64) };
  routeJson('/readme/minimax-plugin-bazaar.json', {
    schema_version: '1',
    source_info: { name: 'README 源', author: 'tester' },
    plugins: {
      'readme-plugin': { display_name: 'Readme Plugin', desc: 'has readme', readme_url: './OK.md', releases: { '1.0.0': release } },
      'no-readme-plugin': { display_name: 'No Readme', desc: 'none', releases: { '1.0.0': release } },
      'file-readme-plugin': { display_name: 'File Readme', desc: 'file url', readme_url: secretUrl, releases: { '1.0.0': release } },
      'broken-readme-plugin': { display_name: 'Broken Readme', desc: 'missing', readme_url: './MISSING.md', releases: { '1.0.0': release } },
      'huge-readme-plugin': { display_name: 'Huge Readme', desc: 'huge', readme_url: './HUGE.md', releases: { '1.0.0': release } },
    },
  });
  const added = await api('POST', '/api/sources', { url: httpBase + '/readme/minimax-plugin-bazaar.json' });
  assert.equal(added.status, 200, JSON.stringify(added.body));
  const sourceId = added.body.source.id;

  const fileSourceDir = join(tempRoot, 'readme-file-src');
  await mkdir(fileSourceDir, { recursive: true });
  await writeFile(join(fileSourceDir, 'README.md'), '# File Readme\n\nFrom a file source.', 'utf8');
  await writeFile(join(fileSourceDir, 'minimax-plugin-bazaar.json'), JSON.stringify({
    schema_version: '1',
    source_info: { name: 'README 文件源', author: 'tester' },
    plugins: {
      'file-readme-plugin': { display_name: 'File Readme', desc: 'local', readme_url: './README.md', releases: { '1.0.0': release } },
    },
  }), 'utf8');
  const fileAdded = await api('POST', '/api/sources', { url: pathToFileURL(join(fileSourceDir, 'minimax-plugin-bazaar.json')).href });
  assert.equal(fileAdded.status, 200, JSON.stringify(fileAdded.body));
  const fileSourceId = fileAdded.body.source.id;

  try {
    const ok = await api('GET', '/api/plugin/' + sourceId + '/readme-plugin/readme');
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.ok, true);
    assert.equal(ok.body.url, httpBase + '/readme/OK.md');
    assert.ok(ok.body.content.includes('# Readme Title') && ok.body.content.includes('Hello **world**.'));
    assert.ok(typeof ok.body.fetchedAt === 'string');

    const none = await api('GET', '/api/plugin/' + sourceId + '/no-readme-plugin/readme');
    assert.equal(none.status, 404);
    assert.equal(none.body.error.code, 'readme-not-found');

    // A remote source may never read local files, even when MARKETPLACE_ALLOW_FILE=1.
    const blocked = await api('GET', '/api/plugin/' + sourceId + '/file-readme-plugin/readme');
    assert.equal(blocked.status, 502);
    assert.equal(blocked.body.error.code, 'readme-fetch-failed');
    assert.equal(JSON.stringify(blocked.body).includes('SECRET README CONTENT'), false, 'local README was not read');

    const broken = await api('GET', '/api/plugin/' + sourceId + '/broken-readme-plugin/readme');
    assert.equal(broken.status, 502);
    assert.equal(broken.body.error.code, 'readme-fetch-failed');

    const huge = await api('GET', '/api/plugin/' + sourceId + '/huge-readme-plugin/readme');
    assert.equal(huge.status, 502);
    assert.equal(huge.body.error.code, 'readme-fetch-failed');

    const unknownPlugin = await api('GET', '/api/plugin/' + sourceId + '/missing-plugin/readme');
    assert.equal(unknownPlugin.status, 404);
    assert.equal(unknownPlugin.body.error.code, 'plugin-not-found');
    const unknownSource = await api('GET', '/api/plugin/deadbeef0000/readme-plugin/readme');
    assert.equal(unknownSource.status, 404);
    assert.equal(unknownSource.body.error.code, 'source-not-found');

    // file:// sources may fetch file:// READMEs in tests.
    const fileOk = await api('GET', '/api/plugin/' + fileSourceId + '/file-readme-plugin/readme');
    assert.equal(fileOk.status, 200, JSON.stringify(fileOk.body));
    assert.ok(fileOk.body.content.includes('# File Readme'));

    // Successful README reads are not logged; failures are (with a sanitized reason).
    const readmeLogs = await api('GET', '/api/logs?category=catalog&limit=500');
    assert.equal(readmeLogs.status, 200, JSON.stringify(readmeLogs.body));
    const readmeEntries = readmeLogs.body.entries.filter((entry) => entry.message.startsWith('readme'));
    assert.equal(
      readmeEntries.some((entry) => entry.message === 'readme fetched'),
      false,
      'successful README reads are not logged',
    );
    const readmeFailure = readmeEntries.find((entry) => entry.message === 'readme fetch failed');
    assert.ok(readmeFailure, 'failed README reads are logged');
    assert.equal(readmeFailure.meta.code, 'readme-fetch-failed');
    assert.equal(typeof readmeFailure.meta.reason, 'string');
  } finally {
    await api('DELETE', '/api/sources/' + sourceId);
    await api('DELETE', '/api/sources/' + fileSourceId);
  }
});
