import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { start } from '../../minimax-plugin-marketplace/miniapp/node/server.mjs';
import { ZIP_LIMITS } from '../../minimax-plugin-marketplace/miniapp/node/lib/zip.mjs';
import { buildPluginZip, buildZip, PNG_BYTES, sha256Hex } from '../helpers.mjs';
import { snapshotRealMinimax } from '../real-state.mjs';
import {
  codeloadArchives,
  closeFixtureHttpServer,
  countRouteFetch,
  fetchCounts,
  githubRawFetchCounts,
  githubRawRoutes,
  installGithubFetchInterception,
  listFetchCounts,
  newIndexFetchCounts,
  routeBuffer,
  routeJson,
  routes,
  startFixtureHttpServer,
} from './http.mjs';
import { registerNegativePackages } from './negative-packages.mjs';
import { buildRepoArchive, releaseFor } from './package-builders.mjs';

export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const packageRoot = join(repoRoot, 'minimax-plugin-marketplace');
export const fixtures = {};
export const negSpecs = [];

export const state = {
  repoRoot,
  packageRoot,
  tempRoot: null,
  pluginRoot: null,
  dataDir: null,
  pluginsDir: null,
  pluginDataRoot: null,
  httpBase: null,
  marketplaceBase: null,
  marketplaceServer: null,
  httpServer: null,
  abortController: null,
  sourceMainId: null,
  sourceFileId: null,
  sourceBadId: null,
  sourceNegId: null,
  sourceUpdId: null,
  openedUrls: [],
  openedDirs: [],
  openerResult: { ok: true },
  realBefore: null,
  originalFetch: null,
};

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function requestHeadersFor(method) {
  return MUTATING_METHODS.has(String(method).toUpperCase()) ? { 'x-requested-with': 'minimax-plugin-marketplace' } : {};
}

export async function api(method, path, body) {
  const init = { method, headers: requestHeadersFor(method) };
  if (body !== undefined) {
    init.headers = { ...init.headers, 'content-type': 'application/json' };
    init.body = JSON.stringify(body);
  }
  const response = await fetch(state.marketplaceBase + path, init);
  const text = await response.text();
  let parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = { raw: text };
  }
  return { status: response.status, body: parsed, headers: response.headers };
}

export async function previewInstall(sourceId, name, version) {
  return api('POST', '/api/install/preview', { sourceId, name, version });
}

export async function installDirect(sourceId, name, version, { confirm = name } = {}) {
  const preview = await previewInstall(sourceId, name, version);
  if (preview.status !== 200) return preview;
  const applied = await api('POST', '/api/install', {
    previewToken: preview.body.previewToken,
    confirm,
    mode: 'direct',
  });
  applied.preview = preview;
  return applied;
}

export async function updateDirect(name) {
  const preview = await api('POST', '/api/update/preview', { name });
  if (preview.status !== 200 || preview.body.upToDate) return preview;
  const applied = await api('POST', '/api/update', { name, previewToken: preview.body.previewToken });
  applied.preview = preview;
  return applied;
}

export async function apiRaw(method, path) {
  const response = await fetch(state.marketplaceBase + path, { method, headers: requestHeadersFor(method) });
  return { status: response.status, text: await response.text(), headers: response.headers };
}

function registerNegPackage(name, zip, options = {}) {
  const fileName = 'neg-' + name + '.zip';
  routeBuffer('/packages/' + fileName, zip, 'application/zip');
  const extraPackage = {};
  if (options.shaOverride) extraPackage.sha256 = options.shaOverride;
  const doc = releaseFor(zip, fileName, extraPackage);
  if (options.downloadUrl) doc.package.downloadUrl = options.downloadUrl;
  return { name, status: options.expectStatus, code: options.expectCode, doc };
}

export async function setupFixture() {
  state.realBefore = await snapshotRealMinimax();

  const tempRoot = await mkdtemp(join(tmpdir(), 'marketplace-test-'));
  const pluginRoot = join(tempRoot, 'plugin-root');
  const dataDir = join(tempRoot, 'data');
  const pluginsDir = join(tempRoot, 'plugins');
  const pluginDataRoot = join(tempRoot, 'v2', 'plugin-data');
  state.tempRoot = tempRoot;
  state.pluginRoot = pluginRoot;
  state.dataDir = dataDir;
  state.pluginsDir = pluginsDir;
  state.pluginDataRoot = pluginDataRoot;

  await mkdir(join(pluginRoot, 'miniapp', 'client', 'nested'), { recursive: true });
  await mkdir(join(pluginRoot, 'miniapp', 'client', 'css'), { recursive: true });
  await mkdir(join(pluginRoot, 'miniapp', 'client', 'js'), { recursive: true });
  await mkdir(join(tempRoot, 'fixture-file'), { recursive: true });
  await writeFile(join(pluginRoot, 'minimax-plugin-repo-list.txt'), '', 'utf8');
  await writeFile(join(pluginRoot, 'miniapp', 'client', 'index.html'), '<!doctype html><title>Plugin Marketplace</title><main>marketplace-client</main>');
  await writeFile(join(pluginRoot, 'miniapp', 'client', 'app.js'), 'console.log("marketplace-app");');
  await writeFile(join(pluginRoot, 'miniapp', 'client', 'css', 'tokens.css'), ':root { --mcp-test-token: 1; }');
  await writeFile(join(pluginRoot, 'miniapp', 'client', 'js', 'main.js'), 'console.log("marketplace-main");');
  await writeFile(join(pluginRoot, 'miniapp', 'client', 'nested', 'data.json'), '{"ok":true}');

  // --- 合法插件包 ---
  const demo100 = buildPluginZip({ name: 'demo-plugin', version: '1.0.0', deflate: false });
  const demo110 = buildPluginZip({ name: 'demo-plugin', version: '1.1.0', deflate: true });
  const miniOnly = buildPluginZip({
    name: 'mini-only-plugin',
    manifestOverrides: { displayName: 'Mini Only', apps: [], mcpServers: [], skills: [], hooks: [] },
  });
  const plain = buildPluginZip({
    name: 'plain-plugin',
    includePackageJson: false,
    manifestOverrides: { displayName: 'Plain Plugin', apps: [], mcpServers: [], hooks: [], skills: ['skills/demo/SKILL.md'] },
  });
  const warningZip = buildPluginZip({ name: 'warning-plugin', manifestOverrides: { displayName: 'Warning Plugin' } });
  const secondZip = buildPluginZip({
    name: 'second-plugin',
    version: '2.0.0',
    deflate: true,
    includePackageJson: false,
    manifestOverrides: { displayName: 'Second Plugin', apps: [], mcpServers: [], hooks: [], skills: ['skills/demo/SKILL.md'] },
  });
  const filePluginZip = buildPluginZip({
    name: 'file-plugin',
    includePackageJson: false,
    manifestOverrides: { displayName: 'File Source Plugin', apps: [], mcpServers: [], hooks: [], skills: ['skills/demo/SKILL.md'] },
  });

  // --- 负向包 ---
  registerNegativePackages({ registerNegPackage, negSpecs });

  // --- 主源（HTTP，相对 URL）---
  const mainDoc = {
    schemaVersion: 1,
    sourceInfo: {
      name: '测试主源',
      author: 'tester',
      homepage: 'https://example.test/marketplace',
      description: '用于测试的 fixture 源',
      i18n: {},
    },
    plugins: {
      'demo-plugin': {
        displayName: 'Demo Plugin',
        description: '演示插件，提供 MCP、Hook 与 Mini App。',
        categories: ['Code', 'Tools'],
        iconUrl: './assets/demo.png',
        darkIconUrl: './assets/demo-dark.png',
        homepage: 'https://example.test/demo',
        repoUrl: 'https://github.com/example/demo-plugin',
        maintainer: 'tester',
        distributor: 'tester',
        releases: {
          '1.0.0': releaseFor(demo100, 'demo-plugin-1.0.0.zip'),
          '1.1.0': releaseFor(demo110, 'demo-plugin-1.1.0.zip'),
        },
      },
      'mini-only-plugin': {
        displayName: 'Mini Only',
        description: '仅含 Mini App 的插件。',
        categories: ['Tools'],
        iconUrl: './assets/demo.png',
        releases: { '1.0.0': releaseFor(miniOnly, 'mini-only-plugin-1.0.0.zip') },
      },
      'plain-plugin': {
        displayName: 'Plain Plugin',
        description: '仅 Skill 的普通插件。',
        categories: ['Productivity'],
        releases: { '1.0.0': releaseFor(plain, 'plain-plugin-1.0.0.zip') },
      },
      'warning-plugin': {
        displayName: 'Warning Plugin',
        description: '索引 size 字段不一致。',
        categories: ['Tools'],
        releases: { '1.0.0': releaseFor(warningZip, 'warning-plugin-1.0.0.zip', { size: 1 }) },
      },
      'second-plugin': {
        displayName: 'Second Plugin',
        description: '第二个插件。',
        categories: ['Code'],
        releases: { '2.0.0': releaseFor(secondZip, 'second-plugin-2.0.0.zip') },
      },
    },
  };
  routeJson('/source/minimax-plugin-bazaar.json', mainDoc);
  countRouteFetch('/source/minimax-plugin-bazaar.json', fetchCounts);
  routeBuffer('/source/assets/demo.png', PNG_BYTES, 'image/png');
  routeBuffer('/packages/demo-plugin-1.0.0.zip', demo100, 'application/zip');
  routeBuffer('/packages/demo-plugin-1.1.0.zip', demo110, 'application/zip');
  routeBuffer('/packages/mini-only-plugin-1.0.0.zip', miniOnly, 'application/zip');
  routeBuffer('/packages/plain-plugin-1.0.0.zip', plain, 'application/zip');
  routeBuffer('/packages/warning-plugin-1.0.0.zip', warningZip, 'application/zip');
  routeBuffer('/packages/second-plugin-2.0.0.zip', secondZip, 'application/zip');
  routeBuffer('/packages/file-plugin-1.0.0.zip', filePluginZip, 'application/zip');

  // --- 更新/卸载 fixture 源 ---
  const upd100 = buildPluginZip({ name: 'upd-plugin', version: '1.0.0' });
  const upd200 = buildPluginZip({ name: 'upd-plugin', version: '2.0.0', deflate: true });
  const badupd100 = buildPluginZip({ name: 'badupd-plugin', version: '1.0.0' });
  const badupd200 = buildPluginZip({
    name: 'badupd-plugin',
    version: '2.0.0',
    extraEntries: [{ name: '../evil.txt', data: Buffer.from('evil') }],
  });
  const same100 = buildPluginZip({ name: 'same-plugin', version: '1.0.0', deflate: true });
  fixtures.upd100 = { zip: upd100, sha256: sha256Hex(upd100) };
  fixtures.upd200 = { zip: upd200, sha256: sha256Hex(upd200) };
  fixtures.same100 = { zip: same100, sha256: sha256Hex(same100) };
  routeBuffer('/packages/upd-plugin-1.0.0.zip', upd100, 'application/zip');
  routeBuffer('/packages/upd-plugin-2.0.0.zip', upd200, 'application/zip');
  routeBuffer('/packages/badupd-plugin-1.0.0.zip', badupd100, 'application/zip');
  routeBuffer('/packages/badupd-plugin-2.0.0.zip', badupd200, 'application/zip');
  routeBuffer('/packages/same-plugin-1.0.0.zip', same100, 'application/zip');
  routeJson('/upd/minimax-plugin-bazaar.json', {
    schemaVersion: 1,
    sourceInfo: { name: '更新源', author: 'tester' },
    plugins: {
      'upd-plugin': {
        displayName: 'Upd Plugin',
        description: 'update fixture',
        categories: ['Tools'],
        releases: {
          '1.0.0': releaseFor(upd100, 'upd-plugin-1.0.0.zip'),
          '2.0.0': releaseFor(upd200, 'upd-plugin-2.0.0.zip'),
        },
      },
      'badupd-plugin': {
        displayName: 'Bad Upd Plugin',
        description: 'rollback fixture',
        categories: ['Tools'],
        releases: {
          '1.0.0': releaseFor(badupd100, 'badupd-plugin-1.0.0.zip'),
          '2.0.0': releaseFor(badupd200, 'badupd-plugin-2.0.0.zip'),
        },
      },
      'same-plugin': {
        displayName: 'Same Plugin',
        description: 'up-to-date fixture',
        categories: ['Tools'],
        releases: { '1.0.0': releaseFor(same100, 'same-plugin-1.0.0.zip') },
      },
    },
  });

  const negDoc = {
    schemaVersion: 1,
    sourceInfo: { name: '负向源', author: 'tester' },
    plugins: {},
  };
  for (const spec of negSpecs) {
    negDoc.plugins[spec.name] = {
      displayName: spec.name,
      description: 'negative fixture',
      categories: ['Other'],
      releases: { '1.0.0': spec.doc },
    };
  }
  routeJson('/neg/minimax-plugin-bazaar.json', negDoc);

  routeJson('/bad/minimax-plugin-bazaar.json', {
    schemaVersion: 1,
    sourceInfo: { name: '坏源', author: 'tester' },
    plugins: {
      'bad-version-plugin': {
        displayName: 'Bad Version',
        categories: [],
        releases: { 'v1.0': { package: { downloadUrl: '../packages/demo-plugin-1.0.0.zip', sha256: 'a'.repeat(64) } } },
      },
    },
  });

  routes.set('/slow/pkg.zip', (req, res) => {
    const timer = setTimeout(() => {
      if (!res.writableEnded) {
        res.writeHead(200, { 'content-type': 'application/zip' });
        res.end('late');
      }
    }, 800);
    timer.unref?.();
    res.on('close', () => clearTimeout(timer));
  });
  routes.set('/toobig/pkg.zip', (req, res) => {
    res.writeHead(200, { 'content-type': 'application/zip', 'content-length': String(64 * 1024 * 1024 + 1) });
    res.flushHeaders();
  });

  const { server: httpServer, base: httpBase } = await startFixtureHttpServer();
  state.httpServer = httpServer;
  state.httpBase = httpBase;

  // --- 文件源（file://，绝对下载 URL）---
  await writeFile(
    join(tempRoot, 'fixture-file', 'minimax-plugin-bazaar.json'),
    JSON.stringify({
      schemaVersion: 1,
      sourceInfo: { name: '文件源', author: 'tester' },
      plugins: {
        'file-plugin': {
          displayName: 'File Source Plugin',
          description: '来自 file:// 源。',
          categories: ['Other'],
          releases: {
            '1.0.0': {
              changelog: 'file release',
              updatedAt: '2026-12-17T00:00:00Z',
              package: {
                downloadUrl: httpBase + '/packages/file-plugin-1.0.0.zip',
                sha256: sha256Hex(filePluginZip),
                size: filePluginZip.length,
                fileCount: 6,
              },
            },
          },
        },
      },
    }),
  );

  // --- 新格式索引与 GitHub 仓库链接归档 fixture ---
  // 显式目录条目（父目录先于子目录与文件），模拟 codeload 真实归档结构。
  const repoZipRoot = buildRepoArchive({
    wrapper: 'repo-plugin-HEAD',
    pluginName: 'repo-plugin',
    version: '1.0.0',
    includeDirectories: true,
  });
  const repoZipTree = buildRepoArchive({
    wrapper: 'mono-v1.2.0',
    subdir: 'plugins/tree-plugin',
    pluginName: 'tree-plugin',
    version: '0.9.0',
    includeDirectories: true,
  });
  const repoZipSha = buildRepoArchive({ wrapper: 'repo-sha-HEAD', pluginName: 'repo-sha-plugin', version: '1.0.0' });
  const repoZipNoManifest = buildRepoArchive({
    wrapper: 'nomanifest-main',
    subdir: 'plugins/nomanifest',
    pluginName: 'nomanifest-plugin',
    version: '1.0.0',
    includeManifest: false,
  });
  const repoZipMultiRoot = buildZip([
    { name: 'root-a/file.txt', data: Buffer.from('a') },
    { name: 'root-b/file.txt', data: Buffer.from('b') },
  ]);
  fixtures.repoZipRoot = { zip: repoZipRoot, sha256: sha256Hex(repoZipRoot) };
  fixtures.repoZipTree = { zip: repoZipTree, sha256: sha256Hex(repoZipTree) };
  fixtures.repoZipSha = { zip: repoZipSha, sha256: sha256Hex(repoZipSha) };
  codeloadArchives.set('/acme/repo-plugin/zip/HEAD', repoZipRoot);
  codeloadArchives.set('/acme/mono/zip/v1.2.0', repoZipTree);
  codeloadArchives.set('/acme/repo-sha/zip/HEAD', repoZipSha);
  codeloadArchives.set('/acme/nomanifest/zip/main', repoZipNoManifest);
  codeloadArchives.set('/acme/multiroot/zip/HEAD', repoZipMultiRoot);

  const newIndexDoc = {
    schema_version: '1',
    source_info: { name: '新格式源', author: 'tester', homepage: 'https://example.test/new', description: '新格式 fixture' },
    platform: 'ignored-platform',
    is_docker: false,
    run_as: 'ignored',
    plugins: {
      'repo-plugin': {
        display_name: 'Repo Plugin',
        desc: '来自 GitHub 仓库链接的插件。',
        categories: ['Tools'],
        icon_url: './assets/demo.png',
        dark_icon_url: './assets/demo-dark.png',
        preview_urls: ['./preview/one.png'],
        readme_url: './README.md',
        bug_report_url: './issues',
        maintainer: 'alice',
        maintainer_url: './maintainer',
        distributor: 'bob',
        distributor_url: './distributor',
        releases: {
          '1.0.0': {
            changelog: 'repo archive release',
            updated_at: '2026-12-17T00:00:00Z',
            download_url: 'https://github.com/acme/repo-plugin',
            size: repoZipRoot.length,
          },
        },
      },
      'tree-plugin': {
        display_name: 'Tree Plugin',
        desc: '来自仓库子目录的插件。',
        categories: ['Tools'],
        releases: {
          '0.9.0': {
            download_url: 'https://github.com/acme/mono/tree/v1.2.0/plugins/tree-plugin',
            size: repoZipTree.length,
          },
        },
      },
      'repo-sha-plugin': {
        display_name: 'Repo Sha Plugin',
        desc: '仓库链接带 sha256 校验。',
        categories: ['Tools'],
        releases: {
          '1.0.0': {
            download_url: 'https://github.com/acme/repo-sha',
            sha256: fixtures.repoZipSha.sha256,
          },
        },
      },
      'badsha-repo': {
        display_name: 'Bad Sha Repo',
        desc: '仓库链接 sha256 不匹配。',
        categories: ['Tools'],
        releases: {
          '1.0.0': {
            download_url: 'https://github.com/acme/repo-sha/tree/HEAD',
            sha256: '0'.repeat(64),
          },
        },
      },
      'missing-subdir-plugin': {
        display_name: 'Missing Subdir',
        desc: '仓库链接指向不存在的子目录。',
        categories: ['Tools'],
        releases: {
          '1.0.0': { download_url: 'https://github.com/acme/mono/tree/v1.2.0/plugins/nope' },
        },
      },
      'nomanifest-plugin': {
        display_name: 'No Manifest',
        desc: '仓库子目录缺少 plugin.json。',
        categories: ['Tools'],
        releases: {
          '1.0.0': { download_url: 'https://github.com/acme/nomanifest/tree/main/plugins/nomanifest' },
        },
      },
      'multiroot-plugin': {
        display_name: 'Multi Root',
        desc: '仓库归档包含多个顶层目录。',
        categories: ['Tools'],
        releases: {
          '1.0.0': { download_url: 'https://github.com/acme/multiroot' },
        },
      },
    },
  };
  routeJson('/new/minimax-plugin-bazaar.json', newIndexDoc);
  countRouteFetch('/new/minimax-plugin-bazaar.json', newIndexFetchCounts);
  routeBuffer('/new/assets/demo.png', PNG_BYTES, 'image/png');

  // --- 仓库清单订阅源 fixture ---
  const alphaZip = buildPluginZip({
    name: 'alpha-plugin',
    version: '1.0.0',
    includePackageJson: false,
    manifestOverrides: { displayName: 'Alpha Plugin', apps: [], mcpServers: [], hooks: [], skills: ['skills/demo/SKILL.md'] },
  });
  const betaZip = buildPluginZip({
    name: 'beta-plugin',
    version: '1.0.0',
    includePackageJson: false,
    manifestOverrides: { displayName: 'Beta Plugin', apps: [], mcpServers: [], hooks: [], skills: ['skills/demo/SKILL.md'] },
  });
  fixtures.alphaZip = { zip: alphaZip, sha256: sha256Hex(alphaZip) };
  fixtures.betaZip = { zip: betaZip, sha256: sha256Hex(betaZip) };
  routeBuffer('/packages/alpha-plugin-1.0.0.zip', alphaZip, 'application/zip');
  routeBuffer('/packages/beta-plugin-1.0.0.zip', betaZip, 'application/zip');
  const alphaIndex = {
    schema_version: '1',
    source_info: { name: 'Alpha 仓库源', author: 'alpha', homepage: 'https://example.test/alpha', description: 'alpha child' },
    plugins: {
      'alpha-plugin': {
        display_name: 'Alpha Plugin',
        desc: 'alpha plugin',
        categories: ['Tools'],
        releases: {
          '1.0.0': {
            download_url: httpBase + '/packages/alpha-plugin-1.0.0.zip',
            sha256: sha256Hex(alphaZip),
            size: alphaZip.length,
          },
        },
      },
    },
  };
  const betaIndex = {
    schema_version: '1',
    source_info: { name: 'Beta 仓库源', author: 'beta', homepage: 'https://example.test/beta', description: 'beta child' },
    plugins: {
      'beta-plugin': {
        display_name: 'Beta Plugin',
        desc: 'beta plugin',
        categories: ['Tools'],
        releases: {
          '1.0.0': {
            download_url: httpBase + '/packages/beta-plugin-1.0.0.zip',
            sha256: sha256Hex(betaZip),
            size: betaZip.length,
          },
        },
      },
    },
  };
  githubRawRoutes.set('/acme/alpha-repo/HEAD/minimax-plugin-bazaar.json', { status: 200, body: JSON.stringify(alphaIndex) });
  githubRawRoutes.set('/acme/beta-repo/main/minimax-plugin-bazaar.json', { status: 200, body: JSON.stringify(betaIndex) });
  githubRawRoutes.set('/acme/broken-repo/HEAD/minimax-plugin-bazaar.json', { status: 200, body: '{ broken json' });
  const repoListText = [
    '# 仓库清单 fixture',
    '',
    'https://github.com/acme/alpha-repo',
    'https://github.com/acme/beta-repo.git',
    '  https://github.com/acme/alpha-repo/  # duplicate',
    'https://example.com/acme/other',
    'https://github.com/acme/missing-repo',
    'https://github.com/acme/broken-repo',
  ].join('\n');
  routeBuffer('/lists/minimax-plugin-repo-list.txt', Buffer.from(repoListText, 'utf8'), 'text/plain; charset=utf-8');
  countRouteFetch('/lists/minimax-plugin-repo-list.txt', listFetchCounts);
  routeBuffer('/lists/empty-minimax-plugin-repo-list.txt', Buffer.from('# only comments\n\n', 'utf8'), 'text/plain; charset=utf-8');
  routeBuffer('/lists/invalid-minimax-plugin-repo-list.txt', Buffer.from('https://gitlab.com/acme/repo\n', 'utf8'), 'text/plain; charset=utf-8');
  routeJson('/sniff-index', {
    schema_version: '1',
    source_info: { name: '嗅探索引源', author: 'tester' },
    plugins: {
      'sniff-plugin': {
        display_name: 'Sniff Plugin',
        desc: 'sniffed json index',
        categories: ['Tools'],
        releases: { '1.0.0': { download_url: httpBase + '/packages/alpha-plugin-1.0.0.zip', sha256: sha256Hex(alphaZip) } },
      },
    },
  });
  routeBuffer('/sniff-list', Buffer.from('https://github.com/acme/alpha-repo\n', 'utf8'), 'text/plain; charset=utf-8');

  state.originalFetch = installGithubFetchInterception();

  process.env.MARKETPLACE_PLUGINS_DIR = pluginsDir;
  process.env.MARKETPLACE_ALLOW_FILE = '1';

  // 默认 GitHub 加速源会让未配置的 dataDir 先请求真实代理：共享夹具显式禁用代理，
  // 保持直连并由 installGithubFetchInterception 拦截 GitHub 请求。
  await mkdir(dataDir, { recursive: true });
  await writeFile(
    join(dataDir, 'settings.json'),
    JSON.stringify({ schemaVersion: 1, githubProxyUrls: [], githubProxyUrlsCustomized: true }),
    'utf8',
  );

  state.abortController = new AbortController();
  const started = await start({
    pluginRoot,
    dataDir,
    listen: { host: '127.0.0.1', port: 0 },
    signal: state.abortController.signal,
    // 测试夹具使用 127.0.0.1 上的本地 HTTP 源；生产默认禁止私网抓取。
    allowPrivateNetwork: true,
    logger: { info() {}, warn() {} },
    openExternal: async (targetUrl) => {
      state.openedUrls.push(targetUrl);
      return state.openerResult;
    },
    openDirectory: async (dirPath) => {
      state.openedDirs.push(dirPath);
      return state.openerResult;
    },
    // 夹具绝不调用真实 git 网络：默认「git 不可用」，使 auto 下载全部走 HTTP fixture。
    gitDownloader: {
      available: async () => false,
      download: async () => {
        throw new Error('git downloader is not used by the shared fixture');
      },
    },
    // 夹具绝不调用真实 gh：默认「未安装」，需要 gh 的测试自行注入。
    ghDownloader: {
      status: async () => ({ installed: false, authenticated: false, available: false }),
      downloadRepo: async () => {
        throw new Error('gh downloader is not used by the shared fixture');
      },
      downloadReleaseAsset: async () => {
        throw new Error('gh downloader is not used by the shared fixture');
      },
    },
  });
  state.marketplaceServer = started;
  state.marketplaceBase = 'http://127.0.0.1:' + started.port;
}

export async function teardownFixture() {
  if (state.originalFetch) {
    globalThis.fetch = state.originalFetch;
    state.originalFetch = null;
  }
  try {
    await state.marketplaceServer?.dispose();
  } catch {
    /* ignore */
  }
  state.abortController?.abort();
  await closeFixtureHttpServer(state.httpServer);
  delete process.env.MARKETPLACE_PLUGINS_DIR;
  delete process.env.MARKETPLACE_ALLOW_FILE;
  if (state.tempRoot && existsSync(state.tempRoot)) await rm(state.tempRoot, { recursive: true, force: true }).catch(() => {});
}
