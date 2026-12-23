import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeSync } from 'node:fs';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { MarketplaceError } from '../../minimax-plugin-marketplace/miniapp/node/lib/errors.mjs';
import {
  checkGhStatus,
  downloadGithubReleaseAssetWithGh,
  downloadGithubRepoWithGh,
  ghEnv,
  truncateGhDetail,
} from '../../minimax-plugin-marketplace/miniapp/node/lib/gh-download.mjs';
import { parseGithubReleaseAssetUrl } from '../../minimax-plugin-marketplace/miniapp/node/lib/github.mjs';
import {
  ensureArchive,
  inspectPackage,
  resolveDownloadMethod,
  unpackAndValidate,
} from '../../minimax-plugin-marketplace/miniapp/node/lib/packages-inspect.mjs';
import { buildPluginZip, sha256Hex } from '../helpers.mjs';
import { buildRepoArchive } from '../fixtures/package-builders.mjs';

async function makeContext() {
  const root = await mkdtemp(join(tmpdir(), 'gh-download-test-'));
  const dataDir = join(root, 'data');
  await mkdir(dataDir, { recursive: true });
  return { root, dataDir };
}

async function cleanup(dir) {
  await rm(dir, { recursive: true, force: true }).catch(() => {});
}

function repoRelease(archiveUrl) {
  return { package: { kind: 'github-repo', repo: { owner: 'acme', repo: 'repo-plugin', archiveUrl, subdir: null } } };
}

function ghExecStub({ version = 'gh version 2.40.0 (2024-01-01)', versionError = null, authError = null, authOutput = '' } = {}) {
  const calls = [];
  const exec = (file, args, options, callback) => {
    calls.push({ file, args, options });
    if (args[0] === '--version') {
      if (versionError) return callback(versionError);
      return callback(null, version, '');
    }
    if (args[0] === 'auth') {
      if (authError) return callback(authError, '', authOutput || 'not logged in');
      return callback(null, 'Logged in to github.com account tester', '');
    }
    return callback(new Error('unexpected gh call: ' + args.join(' ')));
  };
  return { exec, calls };
}

function spawnStub({ payload = null, code = 0, stderr = '', hang = false } = {}) {
  const calls = [];
  const spawn = (command, args, options) => {
    calls.push({ command, args, options });
    const listeners = new Map();
    const child = {
      stderr: { on: (event, fn) => { if (event === 'data') listeners.set('stderr', fn); } },
      once: (event, fn) => listeners.set(event, fn),
      kill: () => {
        if (!hang) return;
        setImmediate(() => listeners.get('close')?.(null, 'SIGKILL'));
      },
    };
    if (!hang) {
      setImmediate(() => {
        if (stderr) listeners.get('stderr')?.(stderr);
        if (payload) writeSync(options.stdio[1], Buffer.from(payload));
        listeners.get('close')?.(code, null);
      });
    }
    return child;
  };
  return { spawn, calls };
}

function ghDownloaderStub({ status = { installed: true, authenticated: true, available: true }, repoZip = null, releaseZip = null, error = null } = {}) {
  const calls = { status: 0, downloadRepo: 0, downloadReleaseAsset: 0, repo: [], release: [] };
  return {
    calls,
    status: async () => {
      calls.status += 1;
      return status;
    },
    downloadRepo: async (options) => {
      calls.downloadRepo += 1;
      calls.repo.push(options);
      if (error) throw error;
      await writeFile(options.destinationZip, repoZip);
      return { sourceCommit: 'd'.repeat(40), size: repoZip.length };
    },
    downloadReleaseAsset: async (options) => {
      calls.downloadReleaseAsset += 1;
      calls.release.push(options);
      if (error) throw error;
      await writeFile(options.destinationFile, releaseZip);
      return { size: releaseZip.length };
    },
  };
}

async function serveBuffer(buffer) {
  const hits = { count: 0 };
  const server = createServer((request, response) => {
    hits.count += 1;
    response.writeHead(200, { 'content-type': 'application/zip', 'content-length': String(buffer.length) });
    response.end(buffer);
  });
  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  const address = server.address();
  return {
    url: 'http://127.0.0.1:' + address.port + '/package.zip',
    hits,
    close: () => new Promise((resolveClose) => server.close(resolveClose)),
  };
}

function fakeStore(release, name) {
  return {
    get: (id) => ({ id, kind: 'index', enabled: true, url: 'https://example.test/index.json', name: 'fake' }),
    readIndex: async () => ({ sourceInfo: { name: 'fake' }, plugins: { [name]: { releases: { '1.0.0': release } } } }),
  };
}

test('gh download: release asset URL parsing', () => {
  const basic = parseGithubReleaseAssetUrl('https://github.com/acme/plugin/releases/download/v1.0.0/plugin.zip');
  assert.deepEqual(basic, {
    owner: 'acme',
    repo: 'plugin',
    tag: 'v1.0.0',
    assetName: 'plugin.zip',
    url: 'https://github.com/acme/plugin/releases/download/v1.0.0/plugin.zip',
  });
  assert.equal(parseGithubReleaseAssetUrl('https://www.github.com/acme/plugin/releases/download/v1.0.0/a.zip').owner, 'acme');
  assert.equal(
    parseGithubReleaseAssetUrl('https://github.com/acme/plugin/releases/download/release/v1/a.zip').tag,
    'release/v1',
    'multi-segment tag',
  );
  assert.equal(
    parseGithubReleaseAssetUrl('https://github.com/acme/plugin/releases/download/release%2Fv1/a.zip').tag,
    'release/v1',
    'percent-encoded tag segment',
  );
  assert.equal(
    parseGithubReleaseAssetUrl('https://github.com/acme/plugin/releases/download/v1/plugin%20name.zip').assetName,
    'plugin name.zip',
    'asset name is decoded',
  );

  for (const value of [
    'http://github.com/acme/plugin/releases/download/v1/a.zip',
    'https://user:pass@github.com/acme/plugin/releases/download/v1/a.zip',
    'https://github.com/acme/plugin/releases/download/v1/a.zip?x=1',
    'https://github.com/acme/plugin/releases/download/v1/a.zip#frag',
    'https://gitlab.com/acme/plugin/releases/download/v1/a.zip',
    'https://github.com/acme/plugin/tree/main',
    'https://github.com/acme/plugin/releases/download/v1/',
    'https://github.com/acme/plugin/releases/download/v1/.',
    'https://github.com/acme/plugin/releases/download/v1/..',
    'https://github.com/acme/plugin/releases/download/-bad/a.zip',
    'https://github.com/acme/plugin/releases/download/v1/a%2Fb.zip',
    'https://github.com/acme/plugin/releases/download/v1/a%5Cb.zip',
    'https://github.com/acme/plugin/releases/download/v1/a%00.zip',
    'https://github.com/acme/plugin/releases//download/v1/a.zip',
    'https://github.com/acme/plugin/releases/download/./a.zip',
    'not a url',
    '',
    null,
  ]) {
    assert.equal(parseGithubReleaseAssetUrl(value), null, 'rejected: ' + String(value));
  }
});

test('gh download: status probe reports installed/authenticated without exposing output', async () => {
  const enoent = Object.assign(new Error('spawn gh ENOENT'), { code: 'ENOENT' });
  const missing = ghExecStub({ versionError: enoent });
  assert.deepEqual(await checkGhStatus({ execFileImpl: missing.exec }), {
    installed: false,
    authenticated: false,
    available: false,
    version: null,
  });

  const loggedOut = ghExecStub({ authError: Object.assign(new Error('exit 1'), { code: 'GH_EXIT_1' }), authOutput: 'ghp_secret_token' });
  const notAuth = await checkGhStatus({ execFileImpl: loggedOut.exec });
  assert.deepEqual(notAuth, { installed: true, authenticated: false, available: false, version: '2.40.0' });
  assert.equal(JSON.stringify(notAuth).includes('ghp_secret_token'), false, 'auth output is never returned');

  const ok = ghExecStub();
  assert.deepEqual(await checkGhStatus({ execFileImpl: ok.exec }), {
    installed: true,
    authenticated: true,
    available: true,
    version: '2.40.0',
  });
  const flatArgs = ok.calls.flatMap((call) => call.args).join(' ');
  assert.equal(/auth\s+token/.test(flatArgs), false, 'never runs gh auth token');
  const authCall = ok.calls.find((call) => call.args[0] === 'auth');
  assert.deepEqual(authCall.args, ['auth', 'status', '--hostname', 'github.com']);
  assert.equal(authCall.options.env.GH_PROMPT_DISABLED, '1');
  assert.equal(authCall.options.env.GH_NO_UPDATE_NOTIFIER, '1');
  assert.equal(authCall.options.env.GH_HOST, 'github.com');
  assert.equal(authCall.options.env.NO_COLOR, '1');
  assert.equal(ghEnv({ EXISTING: 'kept' }).EXISTING, 'kept', 'user env is preserved');
});

test('gh download: repository zipball resolves the commit, streams to disk and cleans up', async () => {
  const { root, dataDir } = await makeContext();
  try {
    const zip = buildRepoArchive({ wrapper: 'repo-plugin-HEAD', pluginName: 'repo-plugin', version: '1.0.0', includeDirectories: true });
    const sha = 'a'.repeat(40);
    const execCalls = [];
    const exec = (file, args, options, callback) => {
      execCalls.push(args);
      callback(null, JSON.stringify({ sha: sha.toUpperCase() }), '');
    };
    const sp = spawnStub({ payload: zip });
    const destinationZip = join(root, 'out.zip');
    const result = await downloadGithubRepoWithGh({
      dataDir,
      owner: 'acme',
      repo: 'repo-plugin',
      ref: 'main',
      destinationZip,
      execFileImpl: exec,
      spawnImpl: sp.spawn,
    });
    assert.deepEqual(result, { sourceCommit: sha, size: zip.length });
    assert.deepEqual(await readFile(destinationZip), zip);
    assert.ok(execCalls[0].includes('repos/acme/repo-plugin/commits/main'), 'commit API uses encoded ref');
    assert.deepEqual(sp.calls[0].args.slice(-1), ['repos/acme/repo-plugin/zipball/' + sha]);
    assert.equal(sp.calls[0].options.shell, false);
    assert.equal(sp.calls[0].options.windowsHide, true);
    assert.equal(sp.calls[0].options.stdio[0], 'ignore');
    assert.equal(typeof sp.calls[0].options.stdio[1], 'number', 'stdout streams into the destination fd');
    assert.equal(sp.calls[0].options.stdio[2], 'pipe');

    // A 40-hex ref is used directly: no commit API call.
    let commitCalls = 0;
    const noExec = () => {
      commitCalls += 1;
      throw new Error('commit API must not run for a sha ref');
    };
    const directDest = join(root, 'direct.zip');
    await downloadGithubRepoWithGh({
      dataDir,
      owner: 'acme',
      repo: 'repo-plugin',
      ref: sha,
      destinationZip: directDest,
      execFileImpl: noExec,
      spawnImpl: spawnStub({ payload: zip }).spawn,
    });
    assert.equal(commitCalls, 0);

    // Non-sha commit response fails and removes the destination.
    const badDest = join(root, 'bad.zip');
    await assert.rejects(
      downloadGithubRepoWithGh({
        dataDir,
        owner: 'acme',
        repo: 'repo-plugin',
        ref: 'main',
        destinationZip: badDest,
        execFileImpl: (file, args, options, callback) => callback(null, JSON.stringify({ sha: 'nope' }), ''),
        spawnImpl: spawnStub({ payload: zip }).spawn,
      }),
      (err) => err instanceof MarketplaceError && err.code === 'gh-download-failed' && err.status === 502,
    );
    assert.equal(existsSync(badDest), false);

    // Spawn failure is bounded and leaves no half-written file.
    const failDest = join(root, 'fail.zip');
    await assert.rejects(
      downloadGithubRepoWithGh({
        dataDir,
        owner: 'acme',
        repo: 'repo-plugin',
        ref: sha,
        destinationZip: failDest,
        spawnImpl: spawnStub({ payload: Buffer.from('partial'), code: 1, stderr: 'fatal: ' + 'x'.repeat(5000) }).spawn,
      }),
      (err) =>
        err instanceof MarketplaceError &&
        err.code === 'gh-download-failed' &&
        err.status === 502 &&
        err.message.length < 400 &&
        !err.message.includes('x'.repeat(400)),
    );
    assert.equal(existsSync(failDest), false);

    // Size limit.
    const bigDest = join(root, 'big.zip');
    await assert.rejects(
      downloadGithubRepoWithGh({
        dataDir,
        owner: 'acme',
        repo: 'repo-plugin',
        ref: sha,
        destinationZip: bigDest,
        maxBytes: 4,
        spawnImpl: spawnStub({ payload: Buffer.from('0123456789') }).spawn,
      }),
      (err) => err instanceof MarketplaceError && err.code === 'gh-download-failed',
    );
    assert.equal(existsSync(bigDest), false);

    // Timeout.
    const timeoutDest = join(root, 'timeout.zip');
    await assert.rejects(
      downloadGithubRepoWithGh({
        dataDir,
        owner: 'acme',
        repo: 'repo-plugin',
        ref: sha,
        destinationZip: timeoutDest,
        timeoutMs: 5,
        spawnImpl: spawnStub({ hang: true }).spawn,
      }),
      (err) => err instanceof MarketplaceError && err.code === 'gh-download-failed' && /超时/.test(err.message),
    );
    assert.equal(existsSync(timeoutDest), false);

    // Abort.
    const controller = new AbortController();
    const abortDest = join(root, 'abort.zip');
    const pending = downloadGithubRepoWithGh({
      dataDir,
      owner: 'acme',
      repo: 'repo-plugin',
      ref: sha,
      destinationZip: abortDest,
      signal: controller.signal,
      timeoutMs: 1000,
      spawnImpl: spawnStub({ hang: true }).spawn,
    });
    controller.abort();
    await assert.rejects(pending, (err) => err instanceof MarketplaceError && err.code === 'gh-download-failed' && /取消/.test(err.message));
    assert.equal(existsSync(abortDest), false);
  } finally {
    await cleanup(root);
  }
});

test('gh download: release asset resolves by exact name and validates input', async () => {
  const { root, dataDir } = await makeContext();
  try {
    const payload = Buffer.from('release-asset-bytes');
    const execCalls = [];
    const exec = (file, args, options, callback) => {
      execCalls.push(args);
      callback(null, JSON.stringify({ assets: [{ id: 42, name: 'plugin.zip', size: payload.length }, { id: 7, name: 'other.zip' }] }), '');
    };
    const destinationFile = join(root, 'asset.zip');
    const result = await downloadGithubReleaseAssetWithGh({
      dataDir,
      owner: 'acme',
      repo: 'plugin',
      tag: 'v1.0.0',
      assetName: 'plugin.zip',
      destinationFile,
      execFileImpl: exec,
      spawnImpl: spawnStub({ payload }).spawn,
    });
    assert.deepEqual(result, { size: payload.length });
    assert.deepEqual(await readFile(destinationFile), payload);
    assert.deepEqual(execCalls[0], ['release', 'view', 'v1.0.0', '--repo', 'acme/plugin', '--json', 'assets']);
    assert.equal(execCalls[0].includes('--pattern'), false, 'never uses gh release download --pattern');

    // Missing asset fails with a clear message and no file.
    const missingDest = join(root, 'missing.zip');
    await assert.rejects(
      downloadGithubReleaseAssetWithGh({
        dataDir,
        owner: 'acme',
        repo: 'plugin',
        tag: 'v1.0.0',
        assetName: 'absent.zip',
        destinationFile: missingDest,
        execFileImpl: exec,
        spawnImpl: spawnStub({ payload }).spawn,
      }),
      (err) => err instanceof MarketplaceError && err.code === 'gh-download-failed' && /不存在资产/.test(err.message),
    );
    assert.equal(existsSync(missingDest), false);

    // Invalid tag/asset are rejected before running any process.
    let processCalls = 0;
    const neverExec = () => {
      processCalls += 1;
      throw new Error('must not run');
    };
    for (const options of [
      { tag: '-bad', assetName: 'a.zip' },
      { tag: 'v1', assetName: 'a/b.zip' },
      { tag: 'v1', assetName: 'a\\b.zip' },
      { tag: '..', assetName: 'a.zip' },
    ]) {
      await assert.rejects(
        downloadGithubReleaseAssetWithGh({
          dataDir,
          owner: 'acme',
          repo: 'plugin',
          destinationFile: join(root, 'invalid.zip'),
          execFileImpl: neverExec,
          spawnImpl: spawnStub({ payload }).spawn,
          ...options,
        }),
        (err) => err instanceof MarketplaceError && err.code === 'invalid-request',
      );
    }
    assert.equal(processCalls, 0);

    // Known size over the limit is rejected before spawning.
    const oversizeDest = join(root, 'oversize.zip');
    await assert.rejects(
      downloadGithubReleaseAssetWithGh({
        dataDir,
        owner: 'acme',
        repo: 'plugin',
        tag: 'v1',
        assetName: 'plugin.zip',
        destinationFile: oversizeDest,
        maxBytes: 4,
        execFileImpl: exec,
        spawnImpl: spawnStub({ payload }).spawn,
      }),
      (err) => err instanceof MarketplaceError && err.code === 'gh-download-failed',
    );
    assert.equal(existsSync(oversizeDest), false);
  } finally {
    await cleanup(root);
  }
});

test('gh download: explicit gh repository packages use the zipball and never fall back', async () => {
  const { root, dataDir } = await makeContext();
  const repoZip = buildRepoArchive({ wrapper: 'repo-plugin-HEAD', pluginName: 'repo-plugin', version: '1.0.0', includeDirectories: true });
  const httpServer = await serveBuffer(repoZip);
  try {
    const stub = ghDownloaderStub({ repoZip });
    const archive = await ensureArchive({
      dataDir,
      release: repoRelease(httpServer.url),
      settings: { downloadMethod: 'gh' },
      ghDownloader: stub,
    });
    assert.equal(archive.kind, 'zip');
    assert.equal(archive.viaGh, true);
    assert.equal(archive.sizeComparable, false);
    assert.equal(archive.sourceCommit, 'd'.repeat(40));
    assert.equal(archive.layout.type, 'github-repo');
    assert.equal(stub.calls.downloadRepo, 1);
    assert.equal(httpServer.hits.count, 0, 'no HTTP fallback in gh mode');
    const dir = join(root, 'materialized');
    await mkdir(dir, { recursive: true });
    const { report } = await unpackAndValidate({ archive, dir, expectedName: 'repo-plugin' });
    assert.equal(report.manifest.name, 'repo-plugin');
    assert.deepEqual(await readdir(join(dataDir, 'tmp')), [], 'gh temp zip is cleaned');

    for (const [status, code, httpStatus] of [
      [{ installed: false, authenticated: false, available: false }, 'gh-unavailable', 409],
      [{ installed: true, authenticated: false, available: false }, 'gh-not-authenticated', 409],
    ]) {
      await assert.rejects(
        ensureArchive({
          dataDir,
          release: repoRelease(httpServer.url),
          settings: { downloadMethod: 'gh' },
          ghDownloader: ghDownloaderStub({ status, repoZip }),
        }),
        (err) => err instanceof MarketplaceError && err.code === code && err.status === httpStatus,
      );
    }

    await assert.rejects(
      ensureArchive({
        dataDir,
        release: repoRelease(httpServer.url),
        settings: { downloadMethod: 'gh' },
        ghDownloader: ghDownloaderStub({ error: new Error('boom') }),
      }),
      (err) => err instanceof MarketplaceError && err.code === 'gh-download-failed' && err.status === 502,
    );
    assert.equal(httpServer.hits.count, 0, 'failures never fall back to HTTP');
  } finally {
    await httpServer.close();
    await cleanup(root);
  }
});

test('gh download: GitHub Release assets are cached and SHA-256 verified', async () => {
  const { root, dataDir } = await makeContext();
  try {
    const zip = buildPluginZip({ name: 'release-plugin', version: '1.0.0' });
    const sha = sha256Hex(zip);
    const release = {
      package: {
        downloadUrl: 'https://github.com/acme/release-repo/releases/download/v1.0.0/release-plugin.zip',
        sha256: sha,
        size: zip.length,
      },
    };
    const stub = ghDownloaderStub({ releaseZip: zip });
    const archive = await ensureArchive({
      dataDir,
      release,
      settings: { downloadMethod: 'gh' },
      ghDownloader: stub,
    });
    assert.equal(archive.kind, 'zip');
    assert.equal(archive.viaGh, true);
    assert.equal(archive.sizeComparable, true);
    assert.equal(archive.sha256, sha);
    assert.equal(archive.sourceCommit, null);
    assert.equal(archive.archivePath, join(dataDir, 'downloads', sha + '.zip'));
    assert.deepEqual(archive.buffer, zip);
    assert.deepEqual(stub.calls.release[0].tag, 'v1.0.0');
    assert.deepEqual(stub.calls.release[0].assetName, 'release-plugin.zip');

    // Cache hit: gh is not called again.
    const cacheStub = ghDownloaderStub({ error: new Error('must not download') });
    const cached = await ensureArchive({
      dataDir,
      release,
      settings: { downloadMethod: 'gh' },
      ghDownloader: cacheStub,
    });
    assert.equal(cached.viaGh, undefined);
    assert.deepEqual(cached.buffer, zip);
    assert.equal(cacheStub.calls.status + cacheStub.calls.downloadReleaseAsset, 0);

    // SHA mismatch: no cache file and no part file left behind.
    const other = buildPluginZip({ name: 'release-plugin', version: '1.0.1' });
    const mismatchRelease = { package: { ...release.package, sha256: sha256Hex(other) } };
    await assert.rejects(
      ensureArchive({
        dataDir,
        release: mismatchRelease,
        settings: { downloadMethod: 'gh' },
        ghDownloader: ghDownloaderStub({ releaseZip: zip }),
      }),
      (err) => err instanceof MarketplaceError && err.code === 'sha256-mismatch' && err.status === 502,
    );
    assert.equal(existsSync(join(dataDir, 'downloads', sha256Hex(other) + '.zip')), false);
    assert.deepEqual(
      (await readdir(join(dataDir, 'downloads'))).filter((name) => name.includes('.part-')),
      [],
      'partial gh download removed',
    );
  } finally {
    await cleanup(root);
  }
});

test('gh download: non-Release direct links stay HTTP and other methods never touch gh', async () => {
  const { root, dataDir } = await makeContext();
  const zip = buildPluginZip({ name: 'direct-plugin', version: '1.0.0' });
  const server = await serveBuffer(zip);
  const gitStub = (calls) => ({
    available: async () => {
      calls.available += 1;
      return false;
    },
    download: async () => {
      calls.download += 1;
      throw new Error('unused');
    },
  });
  try {
    for (const method of ['gh', 'auto', 'http', 'git']) {
      const ghCalls = { status: 0, downloadRepo: 0, downloadReleaseAsset: 0 };
      const ghStub = {
        status: async () => {
          ghCalls.status += 1;
          return { installed: true, authenticated: true, available: true };
        },
        downloadRepo: async () => {
          ghCalls.downloadRepo += 1;
        },
        downloadReleaseAsset: async () => {
          ghCalls.downloadReleaseAsset += 1;
        },
      };
      const gitCalls = { available: 0, download: 0 };
      const archive = await ensureArchive({
        dataDir,
        release: { package: { downloadUrl: server.url, sha256: sha256Hex(zip), size: zip.length } },
        settings: { downloadMethod: method },
        ghDownloader: ghStub,
        gitDownloader: gitStub(gitCalls),
      });
      assert.equal(archive.kind, 'zip', method);
      assert.equal(archive.layout, null, method);
      assert.equal(archive.viaGh, undefined, method);
      assert.equal(ghCalls.status + ghCalls.downloadRepo + ghCalls.downloadReleaseAsset, 0, method + ': gh untouched');
    }
    assert.ok(server.hits.count >= 1, 'non-gh paths download through HTTP (later calls may reuse the cache)');
    // gh resolution accepts the explicit value.
    assert.equal(resolveDownloadMethod({ downloadMethod: 'gh' }), 'gh');
  } finally {
    await server.close();
    await cleanup(root);
  }
});

test('gh download: inspect keeps size warnings only for comparable gh release assets', async () => {
  const { root, dataDir } = await makeContext();
  try {
    const repoZip = buildRepoArchive({ wrapper: 'gh-plugin-HEAD', pluginName: 'gh-plugin', version: '1.0.0', includeDirectories: true });
    const repoResult = await inspectPackage({
      store: fakeStore(repoRelease('https://codeload.github.com/acme/repo-plugin/zip/HEAD'), 'gh-plugin'),
      dataDir,
      sourceId: 's',
      name: 'gh-plugin',
      version: '1.0.0',
      settings: { downloadMethod: 'gh' },
      ghDownloader: ghDownloaderStub({ repoZip }),
    });
    assert.equal(repoResult.sourceCommit, 'd'.repeat(40));
    assert.equal(repoResult.warnings.some((warning) => warning.startsWith('size-mismatch')), false, 'gh zipball size is not comparable');

    const zip = buildPluginZip({ name: 'release-plugin', version: '1.0.0' });
    const releaseResult = await inspectPackage({
      store: fakeStore(
        {
          package: {
            downloadUrl: 'https://github.com/acme/release-repo/releases/download/v1.0.0/release-plugin.zip',
            sha256: sha256Hex(zip),
            size: 1,
          },
        },
        'release-plugin',
      ),
      dataDir,
      sourceId: 's',
      name: 'release-plugin',
      version: '1.0.0',
      settings: { downloadMethod: 'gh' },
      ghDownloader: ghDownloaderStub({ releaseZip: zip }),
    });
    assert.equal(releaseResult.warnings.some((warning) => warning.startsWith('size-mismatch')), true, 'real asset bytes keep the size check');
  } finally {
    await cleanup(root);
  }
});

test('gh download: error detail is bounded and redacted', () => {
  const detail = truncateGhDetail('fatal: ' + 'x'.repeat(1000) + ' token=ghp_abcdefgh12345678 Bearer abc.def');
  assert.ok(detail.length <= 301);
  assert.equal(detail.includes('x'.repeat(400)), false);
  assert.equal(detail.includes('ghp_abcdefgh12345678'), false);
  assert.equal(detail.includes('Bearer abc.def'), false);
});
