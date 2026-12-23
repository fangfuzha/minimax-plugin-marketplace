import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { MarketplaceError } from '../../minimax-plugin-marketplace/miniapp/node/lib/errors.mjs';
import {
  ensureArchive,
  resolveDownloadMethod,
  unpackAndValidate,
} from '../../minimax-plugin-marketplace/miniapp/node/lib/packages-inspect.mjs';
import { extractZip, parseZip } from '../../minimax-plugin-marketplace/miniapp/node/lib/zip.mjs';
import { buildPluginZip, sha256Hex } from '../helpers.mjs';
import { buildRepoArchive } from '../fixtures/package-builders.mjs';

async function makeContext() {
  const root = await mkdtemp(join(tmpdir(), 'download-methods-test-'));
  const dataDir = join(root, 'data');
  await mkdir(dataDir, { recursive: true });
  return { root, dataDir };
}

async function serveBuffer(buffer) {
  const server = createServer((request, response) => {
    response.writeHead(200, { 'content-type': 'application/zip', 'content-length': String(buffer.length) });
    response.end(buffer);
  });
  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  const address = server.address();
  return {
    url: 'http://127.0.0.1:' + address.port + '/package.zip',
    close: () => new Promise((resolveClose) => server.close(resolveClose)),
  };
}

function repoRelease(archiveUrl) {
  // 不带 ref：HTTP 路径直接使用 archiveUrl，不做 commit 解析。
  return { package: { kind: 'github-repo', repo: { owner: 'acme', repo: 'repo-plugin', archiveUrl, subdir: null } } };
}

function gitStub({ available = true, error = null, payload = null } = {}) {
  const calls = { available: 0, download: 0 };
  return {
    calls,
    available: async () => {
      calls.available += 1;
      return available;
    },
    download: async (options) => {
      calls.download += 1;
      if (error) throw error;
      if (payload) return payload(options);
      await mkdir(options.destinationDir, { recursive: true });
      await writeFile(join(options.destinationDir, 'marker.txt'), 'git', 'utf8');
      return { sourceCommit: 'a'.repeat(40), sha256: 'b'.repeat(64), size: 3, fileCount: 1 };
    },
  };
}

async function cleanup(dir) {
  await rm(dir, { recursive: true, force: true }).catch(() => {});
}

test('download methods: settings value resolution defaults to auto', () => {
  assert.equal(resolveDownloadMethod(null), 'auto');
  assert.equal(resolveDownloadMethod({}), 'auto');
  assert.equal(resolveDownloadMethod({ downloadMethod: 'nope' }), 'auto');
  assert.equal(resolveDownloadMethod({ downloadMethod: 'http' }), 'http');
  assert.equal(resolveDownloadMethod({ downloadMethod: 'git' }), 'git');
  assert.equal(resolveDownloadMethod({ get: () => ({ downloadMethod: 'git' }) }), 'git');
  assert.equal(resolveDownloadMethod({ get: () => { throw new Error('boom'); } }), 'auto');
});

test('download methods: auto prefers git and materializes the plugin tree', async () => {
  const { root, dataDir } = await makeContext();
  try {
    const pluginZip = buildPluginZip({ name: 'git-plugin', version: '1.0.0' });
    const stub = gitStub({
      payload: async (options) => {
        const entries = parseZip(pluginZip);
        await extractZip(pluginZip, entries, options.destinationDir);
        return {
          sourceCommit: 'd'.repeat(40),
          sha256: 'e'.repeat(64),
          size: 42,
          fileCount: entries.filter((entry) => !entry.isDirectory).length,
        };
      },
    });
    const archive = await ensureArchive({
      dataDir,
      release: repoRelease('https://codeload.github.com/acme/repo-plugin/zip/HEAD'),
      settings: { downloadMethod: 'auto' },
      gitDownloader: stub,
    });
    try {
      assert.equal(archive.kind, 'git');
      assert.equal(archive.sourceCommit, 'd'.repeat(40));
      assert.equal(archive.sha256, 'e'.repeat(64));
      assert.equal(archive.size, 42);
      assert.equal(stub.calls.download, 1);
      const materialized = join(root, 'materialized');
      await mkdir(materialized, { recursive: true });
      const { report, fileCount } = await unpackAndValidate({ archive, dir: materialized, expectedName: 'git-plugin' });
      assert.equal(report.manifest.name, 'git-plugin');
      assert.ok(fileCount > 0);
      assert.equal(existsSync(join(materialized, '.minimax-plugin', 'plugin.json')), true);
    } finally {
      await archive.cleanup();
    }
    assert.deepEqual(await readdir(join(dataDir, 'tmp')), [], 'git archive temp dir cleaned');
  } finally {
    await cleanup(root);
  }
});

test('download methods: auto falls back to HTTP when git is unavailable or fails', async () => {
  const { root, dataDir } = await makeContext();
  const repoZip = buildRepoArchive({ wrapper: 'repo-plugin-HEAD', pluginName: 'repo-plugin', version: '1.0.0', includeDirectories: true });
  const server = await serveBuffer(repoZip);
  try {
    const unavailable = gitStub({ available: false });
    const unavailableWarnings = [];
    const viaHttp = await ensureArchive({
      dataDir,
      release: repoRelease(server.url),
      settings: { downloadMethod: 'auto' },
      gitDownloader: unavailable,
      logger: { warn: (key, fields) => unavailableWarnings.push({ key, fields }) },
    });
    assert.equal(viaHttp.kind, 'zip');
    assert.equal(unavailable.calls.available, 1);
    assert.equal(unavailable.calls.download, 0);
    assert.equal(unavailableWarnings.length, 1);
    assert.equal(unavailableWarnings[0].fields.code, 'git-unavailable');

    const failing = gitStub({ available: true, error: new MarketplaceError('git-download-failed', 'git 下载失败', 502) });
    const warnings = [];
    const fallback = await ensureArchive({
      dataDir,
      release: repoRelease(server.url),
      settings: { downloadMethod: 'auto' },
      gitDownloader: failing,
      logger: { warn: (key, fields) => warnings.push({ key, fields }) },
    });
    assert.equal(fallback.kind, 'zip');
    assert.equal(failing.calls.download, 1);
    assert.equal(warnings.length, 1);
    assert.equal(warnings[0].key, 'marketplace.git.download_failed');
    assert.equal(warnings[0].fields.repo, 'acme/repo-plugin');
    assert.equal(warnings[0].fields.code, 'git-download-failed');
    assert.equal(JSON.stringify(warnings).includes('token'), false);
  } finally {
    await server.close();
    await cleanup(root);
  }
});

test('download methods: explicit git never falls back and reports clear errors', async () => {
  const { root, dataDir } = await makeContext();
  try {
    const release = repoRelease('https://codeload.github.com/acme/repo-plugin/zip/HEAD');
    await assert.rejects(
      ensureArchive({ dataDir, release, settings: { downloadMethod: 'git' }, gitDownloader: gitStub({ available: false }) }),
      (err) => err instanceof MarketplaceError && err.code === 'git-unavailable' && err.status === 409,
    );
    await assert.rejects(
      ensureArchive({
        dataDir,
        release,
        settings: { downloadMethod: 'git' },
        gitDownloader: gitStub({ available: true, error: new MarketplaceError('git-download-failed', 'git 下载失败', 502) }),
      }),
      (err) => err instanceof MarketplaceError && err.code === 'git-download-failed' && err.status === 502,
    );
  } finally {
    await cleanup(root);
  }
});

test('download methods: explicit http never probes git', async () => {
  const { root, dataDir } = await makeContext();
  const repoZip = buildRepoArchive({ wrapper: 'repo-plugin-HEAD', pluginName: 'repo-plugin', version: '1.0.0' });
  const server = await serveBuffer(repoZip);
  try {
    const stub = gitStub({ available: true });
    const archive = await ensureArchive({
      dataDir,
      release: repoRelease(server.url),
      settings: { downloadMethod: 'http' },
      gitDownloader: stub,
    });
    assert.equal(archive.kind, 'zip');
    assert.equal(stub.calls.available, 0);
    assert.equal(stub.calls.download, 0);
  } finally {
    await server.close();
    await cleanup(root);
  }
});

test('download methods: git materialization keeps package validation', async () => {
  const { root, dataDir } = await makeContext();
  try {
    const invalidZip = buildPluginZip({
      name: 'git-plugin',
      version: '1.0.0',
      extraEntries: [{ name: '.minimax-plugin-marketplace.attestation', data: Buffer.from('forged') }],
    });
    const stub = gitStub({
      payload: async (options) => {
        const entries = parseZip(invalidZip);
        await extractZip(invalidZip, entries, options.destinationDir);
        return {
          sourceCommit: 'f'.repeat(40),
          sha256: '0'.repeat(64),
          size: 1,
          fileCount: entries.filter((entry) => !entry.isDirectory).length,
        };
      },
    });
    const archive = await ensureArchive({
      dataDir,
      release: repoRelease('https://codeload.github.com/acme/repo-plugin/zip/HEAD'),
      settings: { downloadMethod: 'git' },
      gitDownloader: stub,
    });
    try {
      const dir = join(root, 'invalid');
      await mkdir(dir, { recursive: true });
      await assert.rejects(
        unpackAndValidate({ archive, dir, expectedName: 'git-plugin' }),
        (err) => err instanceof MarketplaceError && err.code === 'invalid-manifest',
      );
    } finally {
      await archive.cleanup();
    }
  } finally {
    await cleanup(root);
  }
});

test('download methods: direct ZIP packages stay HTTP under git and auto', async () => {
  const { root, dataDir } = await makeContext();
  const zip = buildPluginZip({ name: 'direct-plugin', version: '1.0.0' });
  const server = await serveBuffer(zip);
  try {
    for (const method of ['git', 'auto']) {
      const stub = gitStub({ available: true });
      const archive = await ensureArchive({
        dataDir,
        release: { package: { downloadUrl: server.url, sha256: sha256Hex(zip), size: zip.length } },
        settings: { downloadMethod: method },
        gitDownloader: stub,
      });
      assert.equal(archive.kind, 'zip', method);
      assert.equal(archive.layout, null, method);
      assert.equal(stub.calls.available, 0, method);
      assert.equal(stub.calls.download, 0, method);
    }
  } finally {
    await server.close();
    await cleanup(root);
  }
});
