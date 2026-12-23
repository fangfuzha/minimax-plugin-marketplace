import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
  childSourceIdFor,
  parseGithubRepoUrl,
  parseMarketplaceIndex,
  parseRepoListLines,
  parseRepoListText,
} from '../../minimax-plugin-marketplace/miniapp/node/lib/sources.mjs';
import { state } from '../fixtures/marketplace-server.mjs';

test('examples/minimax-plugin-bazaar.json and repo list examples parse', async () => {
  const { repoRoot } = state;
  const examplePath = join(repoRoot, 'examples', 'minimax-plugin-bazaar.json');
  assert.equal(existsSync(examplePath), true, 'example index exists');
  const raw = JSON.parse(await readFile(examplePath, 'utf8'));
  assert.equal(raw.schema_version, '1');
  const index = parseMarketplaceIndex(raw, 'https://example.com/');
  assert.equal(index.schemaVersion, 1);
  assert.equal(index.format, 'v2');
  assert.ok(Object.keys(index.plugins).length >= 1);
  const example = index.plugins['example-plugin'];
  assert.ok(example, 'example-plugin present');
  assert.deepEqual(example.permissions, { device: ['notifications'] }, 'example declares plugin permissions');
  assert.equal(example.iconUrl, 'https://example.com/assets/example-plugin.png');
  assert.equal(example.releases['1.0.0'].package.kind, 'zip');
  assert.equal(example.releases['1.0.0'].package.sha256.length, 64);
  const helper = index.plugins['markdown-helper'];
  assert.ok(helper, 'markdown-helper present');
  assert.equal(helper.releases['0.2.0'].package.kind, 'github-repo');
  assert.equal(helper.releases['0.2.0'].package.sha256, null);
  assert.equal(helper.releases['0.2.0'].package.archiveUrl, 'https://codeload.github.com/example/markdown-helper/zip/main');
  assert.equal(helper.releases['0.2.0'].package.repo.subdir, 'plugins/markdown-helper');
  assert.deepEqual(helper.releases['0.2.0'].permissions, { host: ['navigation.read'] }, 'example release declares its own permissions');

  const listExamplePath = join(repoRoot, 'examples', 'minimax-plugin-repo-list.txt');
  assert.equal(existsSync(listExamplePath), true, 'example repo list exists');
  const listText = await readFile(listExamplePath, 'utf8');
  const entries = parseRepoListText(listText);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].valid, true);
  assert.equal(entries[0].repoUrl, 'https://github.com/fangfuzha/minimax-code-plugins');
});

test('new index format: parsing, validation, relative URLs, semver and sha256 rules', () => {
  const baseUrl = 'https://example.test/source/';
  const doc = {
    schema_version: '1',
    source_info: {
      name: '新源',
      author: 'tester',
      homepage: 'https://example.test',
      description: '新格式说明',
      i18n: { en: { name: 'New Source' } },
    },
    platform: 'fnos',
    is_docker: true,
    run_as: 'root',
    plugins: {
      'demo-one': {
        display_name: 'Demo One',
        desc: 'Demo description',
        categories: ['Code', 'Tools'],
        icon_url: './assets/icon.png',
        dark_icon_url: './assets/icon-dark.png',
        preview_urls: ['./preview/one.png', 'https://cdn.example.test/two.png'],
        readme_url: './README.md',
        bug_report_url: './issues',
        maintainer: 'alice',
        maintainer_url: './alice',
        distributor: 'bob',
        distributor_url: 'https://example.test/bob',
        packages: { x86_64: 'ignored' },
        permissions: { device: ['camera'], agent: ['run'] },
        releases: {
          '1.0.0': {
            changelog: 'first',
            updated_at: '2026-12-17T00:00:00Z',
            download_url: '../pkg/demo-1.0.0.zip',
            sha256: 'A'.repeat(64),
            size: 10,
            permissions: { connector: ['github'] },
          },
          '1.1.0-beta.1': {
            download_url: 'https://github.com/acme/demo',
            size: 20,
          },
          '1.2.0': {
            download_url: 'https://github.com/acme/demo/tree/main/plugins/demo',
            sha256: 'b'.repeat(64),
            size: 30,
          },
        },
      },
    },
  };
  const index = parseMarketplaceIndex(doc, baseUrl);
  assert.equal(index.schemaVersion, 1);
  assert.equal(index.format, 'v2');
  assert.equal(index.sourceInfo.name, '新源');
  assert.equal(index.sourceInfo.i18n.en.name, 'New Source');
  const plugin = index.plugins['demo-one'];
  assert.equal(plugin.displayName, 'Demo One');
  assert.equal(plugin.description, 'Demo description');
  assert.deepEqual(plugin.categories, ['Code', 'Tools']);
  assert.equal(plugin.iconUrl, 'https://example.test/source/assets/icon.png');
  assert.equal(plugin.darkIconUrl, 'https://example.test/source/assets/icon-dark.png');
  assert.deepEqual(plugin.previewUrls, ['https://example.test/source/preview/one.png', 'https://cdn.example.test/two.png']);
  assert.equal(plugin.readmeUrl, 'https://example.test/source/README.md');
  assert.equal(plugin.bugReportUrl, 'https://example.test/source/issues');
  assert.equal(plugin.maintainer, 'alice');
  assert.equal(plugin.maintainerUrl, 'https://example.test/source/alice');
  assert.equal(plugin.distributor, 'bob');
  assert.equal(plugin.distributorUrl, 'https://example.test/bob');
  assert.deepEqual(plugin.permissions, { agent: ['run'], device: ['camera'] }, 'plugin permissions are normalised');

  const zipRelease = plugin.releases['1.0.0'];
  assert.equal(zipRelease.updatedAt, '2026-12-17T00:00:00Z');
  assert.equal(zipRelease.package.kind, 'zip');
  assert.equal(zipRelease.package.downloadUrl, 'https://example.test/pkg/demo-1.0.0.zip');
  assert.equal(zipRelease.package.sha256, 'a'.repeat(64));
  assert.equal(zipRelease.package.size, 10);
  assert.deepEqual(zipRelease.permissions, { connector: ['github'] }, 'release permissions stay separate from the plugin default');

  const rootRepo = plugin.releases['1.1.0-beta.1'];
  assert.equal(rootRepo.package.kind, 'github-repo');
  assert.equal(rootRepo.package.sha256, null);
  assert.equal(rootRepo.package.downloadUrl, 'https://github.com/acme/demo');
  assert.equal(rootRepo.package.archiveUrl, 'https://codeload.github.com/acme/demo/zip/HEAD');
  assert.equal(rootRepo.package.repo.subdir, null);
  assert.equal(rootRepo.permissions, null, 'a release without its own declaration is null (inheritance happens on read)');

  const treeRepo = plugin.releases['1.2.0'];
  assert.equal(treeRepo.package.kind, 'github-repo');
  assert.equal(treeRepo.package.sha256, 'b'.repeat(64));
  assert.equal(treeRepo.package.archiveUrl, 'https://codeload.github.com/acme/demo/zip/main');
  assert.equal(treeRepo.package.repo.subdir, 'plugins/demo');

  const expectFail = (mutate, label) => {
    const bad = JSON.parse(JSON.stringify(doc));
    mutate(bad);
    assert.throws(
      () => parseMarketplaceIndex(bad, baseUrl),
      (err) => err.code === 'source-parse-failed',
      label || 'expected source-parse-failed',
    );
  };
  expectFail((d) => { d.schema_version = 1; }, 'numeric schema_version');
  expectFail((d) => { delete d.source_info.author; }, 'missing author');
  expectFail((d) => { d.plugins = {}; }, 'empty plugins');
  expectFail((d) => {
    d.plugins['BadName'] = d.plugins['demo-one'];
    delete d.plugins['demo-one'];
  }, 'bad plugin name');
  expectFail((d) => { delete d.plugins['demo-one'].display_name; }, 'missing display_name');
  expectFail((d) => { delete d.plugins['demo-one'].desc; }, 'missing desc');
  expectFail((d) => { d.plugins['demo-one'].categories = 'Code'; }, 'bad categories');
  expectFail((d) => { d.plugins['demo-one'].preview_urls = 'x'; }, 'bad preview_urls');
  expectFail((d) => { d.plugins['demo-one'].icon_url = ''; }, 'empty icon_url');
  expectFail((d) => { d.plugins['demo-one'].dark_icon_url = ''; }, 'empty dark_icon_url');
  expectFail((d) => { d.plugins['demo-one'].dark_icon_url = 42; }, 'non-string dark_icon_url');
  expectFail((d) => { d.plugins['demo-one'].releases = {}; }, 'empty releases');
  expectFail((d) => { delete d.plugins['demo-one'].releases['1.0.0'].download_url; }, 'missing download_url');
  expectFail((d) => { delete d.plugins['demo-one'].releases['1.0.0'].sha256; }, 'zip missing sha256');
  expectFail((d) => { d.plugins['demo-one'].releases['1.0.0'].sha256 = 'xyz'; }, 'bad sha256');
  expectFail((d) => { d.plugins['demo-one'].releases['1.0.0'].size = -1; }, 'negative size');
  expectFail((d) => { d.plugins['demo-one'].releases['1.0.0'].size = 1.5; }, 'non integer size');
  expectFail((d) => {
    d.plugins['demo-one'].releases.v1 = { download_url: 'https://example.test/x.zip', sha256: 'a'.repeat(64) };
  }, 'bad semver');
  expectFail((d) => { d.plugins['demo-one'].releases['1.0.0'].download_url = 'http://github.com/acme/demo'; }, 'http repo link');
  expectFail((d) => { d.plugins['demo-one'].permissions = { mystery: [] }; }, 'unknown permission domain');
  expectFail((d) => { d.plugins['demo-one'].permissions = { device: ['foo'] }; }, 'unknown permission item');
  expectFail((d) => { d.plugins['demo-one'].permissions = { device: 'camera' }; }, 'non-array permission items');
  expectFail((d) => { d.plugins['demo-one'].permissions = { device: ['camera', 'camera'] }; }, 'duplicate permission item');
  expectFail((d) => { d.plugins['demo-one'].permissions = ['camera']; }, 'array declaration');
  expectFail((d) => { d.plugins['demo-one'].permissions = null; }, 'null declaration');
  expectFail((d) => { d.plugins['demo-one'].permissions = { connector: ['BAD NAME'] }; }, 'bad connector provider');
  expectFail((d) => { d.plugins['demo-one'].releases['1.0.0'].permissions = { host: ['navigation.write'] }; }, 'unknown release permission');
  expectFail((d) => {
    d.plugins['demo-one'].releases['1.0.0'].download_url = 'https://user:pass@github.com/acme/demo';
  }, 'credential repo link');

  const legacy = parseMarketplaceIndex(
    {
      schemaVersion: 1,
      sourceInfo: { name: '旧源', author: 'tester' },
      plugins: {
        'old-plugin': {
          displayName: 'Old Plugin',
          description: 'legacy',
          permissions: { session: ['read'] },
          releases: {
            '1.0.0': {
              package: { downloadUrl: 'https://example.test/old.zip', sha256: 'c'.repeat(64), size: 1, fileCount: 2 },
            },
          },
        },
      },
    },
    baseUrl,
  );
  assert.equal(legacy.format, 'v1');
  assert.equal(legacy.plugins['old-plugin'].releases['1.0.0'].package.kind, 'zip');
  assert.deepEqual(legacy.plugins['old-plugin'].permissions, { session: ['read'] }, 'legacy camelCase indexes accept the same permissions field');
  assert.equal(legacy.plugins['old-plugin'].releases['1.0.0'].permissions, null);
});

test('github repository download links: parsing rules and archive URL', () => {
  const root = parseGithubRepoUrl('https://github.com/Owner/Repo.git');
  assert.equal(root.owner, 'Owner');
  assert.equal(root.repo, 'Repo');
  assert.equal(root.ref, 'HEAD');
  assert.equal(root.subdir, null);
  assert.equal(root.url, 'https://github.com/Owner/Repo');
  assert.equal(root.archiveUrl, 'https://codeload.github.com/Owner/Repo/zip/HEAD');

  const www = parseGithubRepoUrl('https://www.github.com/acme/tool/');
  assert.equal(www.url, 'https://github.com/acme/tool');
  assert.equal(www.archiveUrl, 'https://codeload.github.com/acme/tool/zip/HEAD');

  const tree = parseGithubRepoUrl('https://github.com/acme/mono/tree/v1.2.0/plugins/tree-plugin');
  assert.equal(tree.owner, 'acme');
  assert.equal(tree.repo, 'mono');
  assert.equal(tree.ref, 'v1.2.0');
  assert.equal(tree.subdir, 'plugins/tree-plugin');
  assert.equal(tree.url, 'https://github.com/acme/mono/tree/v1.2.0/plugins/tree-plugin');
  assert.equal(tree.archiveUrl, 'https://codeload.github.com/acme/mono/zip/v1.2.0');

  const refOnly = parseGithubRepoUrl('https://github.com/acme/mono/tree/main');
  assert.equal(refOnly.ref, 'main');
  assert.equal(refOnly.subdir, null);
  assert.equal(refOnly.url, 'https://github.com/acme/mono/tree/main');

  const commit = parseGithubRepoUrl('https://github.com/acme/mono/tree/0123456789abcdef0123456789abcdef01234567/plugins/a-b');
  assert.equal(commit.ref, '0123456789abcdef0123456789abcdef01234567');
  assert.equal(commit.subdir, 'plugins/a-b');

  for (const bad of [
    '',
    'not a url',
    'http://github.com/acme/repo',
    'https://user:pass@github.com/acme/repo',
    'https://gitlab.com/acme/repo',
    'https://github.com/acme',
    'https://github.com/acme/repo/tree',
    'https://github.com/acme/repo/tree/main/../evil',
    'https://github.com/acme/repo/tree/main/plugins/CON',
    'https://github.com/acme/repo/blob/main/x',
    'https://github.com/acme/repo?x=1',
    'https://github.com/acme/repo#frag',
  ]) {
    assert.throws(
      () => parseGithubRepoUrl(bad),
      (err) => err.code === 'invalid-repo-url',
      'expected invalid-repo-url for ' + JSON.stringify(bad),
    );
  }
});

test('repository list parsing: comments, dedupe, limits and invalid entries', () => {
  const text = [
    '# 注释',
    '',
    '  https://github.com/Acme/Alpha  ',
    'https://github.com/acme/alpha.git # 重复',
    'https://www.github.com/acme/beta/',
    'https://gitlab.com/acme/gamma',
    'http://github.com/acme/http-repo',
    'not a url',
  ].join('\n');
  const { entries } = parseRepoListLines(text);
  assert.equal(entries.length, 5);
  assert.equal(entries[0].valid, true);
  assert.equal(entries[0].repoUrl, 'https://github.com/Acme/Alpha');
  assert.equal(entries[0].raw, 'https://github.com/Acme/Alpha');
  assert.equal(entries[1].valid, true);
  assert.equal(entries[1].repoUrl, 'https://github.com/acme/beta');
  for (const invalid of entries.slice(2)) {
    assert.equal(invalid.valid, false);
    assert.equal(invalid.repoUrl, null);
    assert.equal(invalid.errorCode, 'invalid-repo-url');
    assert.ok(invalid.error.length > 0);
  }
  assert.equal(parseRepoListText(text).length, 5);
  assert.equal(parseRepoListLines('# only\n\n').entries.length, 0);
  assert.deepEqual(parseRepoListText(''), []);
  assert.deepEqual(parseRepoListText('# only comments\n\n'), []);
  assert.throws(() => parseRepoListText('https://gitlab.com/acme/repo'), (err) => err.code === 'repo-list-empty');
  const tooMany = Array.from({ length: 501 }, (_, i) => 'https://github.com/acme/repo-' + i).join('\n');
  assert.throws(() => parseRepoListLines(tooMany), (err) => err.code === 'repo-list-too-many');
  assert.throws(() => parseRepoListLines('#' + 'a'.repeat(65 * 1024)), (err) => err.code === 'repo-list-too-large');
  const id1 = childSourceIdFor('abcdef123456', 'https://github.com/acme/alpha');
  const id2 = childSourceIdFor('abcdef123456', 'https://github.com/acme/alpha');
  assert.equal(id1, id2);
  assert.match(id1, /^abcdef123456:[0-9a-f]{8}$/);
  assert.equal(id1.includes('/'), false);
});
