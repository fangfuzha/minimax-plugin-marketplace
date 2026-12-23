import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile as execFileCallback } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

import { MarketplaceError } from '../../minimax-plugin-marketplace/miniapp/node/lib/errors.mjs';
import {
  buildGithubRemoteUrl,
  checkGitAvailable,
  downloadGitPackage,
} from '../../minimax-plugin-marketplace/miniapp/node/lib/git-download.mjs';

const execFile = promisify(execFileCallback);

async function git(cwd, args) {
  return execFile('git', args, { cwd, windowsHide: true });
}

async function makeRepo() {
  const repoDir = await mkdtemp(join(tmpdir(), 'git-source-repo-'));
  await mkdir(join(repoDir, '.minimax-plugin'), { recursive: true });
  await writeFile(
    join(repoDir, '.minimax-plugin', 'plugin.json'),
    JSON.stringify({ name: 'git-plugin', version: '1.0.0' }),
    'utf8',
  );
  await writeFile(join(repoDir, 'README.md'), 'root readme\n', 'utf8');
  await mkdir(join(repoDir, 'plugins', 'sub-plugin', '.minimax-plugin'), { recursive: true });
  await writeFile(
    join(repoDir, 'plugins', 'sub-plugin', '.minimax-plugin', 'plugin.json'),
    JSON.stringify({ name: 'sub-plugin', version: '0.5.0' }),
    'utf8',
  );
  await writeFile(join(repoDir, 'plugins', 'sub-plugin', 'entry.js'), 'export default 1;\n', 'utf8');
  await git(repoDir, ['init', '-q']);
  await git(repoDir, ['config', 'user.email', 'tester@example.test']);
  await git(repoDir, ['config', 'user.name', 'Tester']);
  // 允许按任意 commit SHA fetch（测试用本地仓库）。
  await git(repoDir, ['config', 'uploadpack.allowAnySHA1InWant', 'true']);
  await git(repoDir, ['add', '-A']);
  await git(repoDir, ['commit', '-q', '-m', 'initial']);
  return repoDir;
}

async function makeContext() {
  const root = await mkdtemp(join(tmpdir(), 'git-download-test-'));
  const dataDir = join(root, 'data');
  await mkdir(dataDir, { recursive: true });
  return { root, dataDir };
}

async function cleanup(dir) {
  await rm(dir, { recursive: true, force: true }).catch(() => {});
}

test('git download: root checkout, subdir, refs and deterministic digest', async (t) => {
  const gitInfo = await checkGitAvailable();
  if (!gitInfo.available) {
    t.skip('git is not available on this machine');
    return;
  }
  const { root, dataDir } = await makeContext();
  const repoDir = await makeRepo();
  try {
    await git(repoDir, ['branch', 'feature']);
    await git(repoDir, ['tag', 'v1.0.0']);
    const head = (await git(repoDir, ['rev-parse', 'HEAD'])).stdout.trim();
    const remoteUrl = pathToFileURL(repoDir).href;

    const rootDest = join(root, 'root-dest');
    const rootResult = await downloadGitPackage({ dataDir, remoteUrl, ref: 'HEAD', destinationDir: rootDest });
    assert.equal(rootResult.sourceCommit, head);
    assert.match(rootResult.sha256, /^[0-9a-f]{64}$/);
    assert.ok(rootResult.fileCount >= 4);
    assert.ok(rootResult.size > 0);
    assert.equal(existsSync(join(rootDest, '.git')), false, 'no .git in destination');
    assert.equal(existsSync(join(rootDest, '.minimax-plugin', 'plugin.json')), true);
    assert.equal(existsSync(join(rootDest, 'README.md')), true);

    const again = await downloadGitPackage({ dataDir, remoteUrl, ref: 'HEAD', destinationDir: join(root, 'root-dest-2') });
    assert.equal(again.sha256, rootResult.sha256, 'tree digest is stable across runs');
    assert.equal(again.fileCount, rootResult.fileCount);

    const subDest = join(root, 'sub-dest');
    const subResult = await downloadGitPackage({
      dataDir,
      remoteUrl,
      ref: 'HEAD',
      subdir: 'plugins/sub-plugin',
      destinationDir: subDest,
    });
    assert.equal(existsSync(join(subDest, '.minimax-plugin', 'plugin.json')), true);
    assert.equal(existsSync(join(subDest, 'entry.js')), true);
    assert.equal(existsSync(join(subDest, 'README.md')), false, 'outer repo files are not copied');
    assert.match(subResult.sourceCommit, /^[0-9a-f]{40}$/);

    for (const ref of ['feature', 'v1.0.0', head]) {
      const dest = join(root, 'ref-' + ref.replace(/[^A-Za-z0-9]/g, '_'));
      const result = await downloadGitPackage({ dataDir, remoteUrl, ref, destinationDir: dest });
      assert.equal(result.sourceCommit, head, 'ref ' + ref + ' resolves to HEAD');
      assert.equal(existsSync(join(dest, '.minimax-plugin', 'plugin.json')), true);
    }
    assert.deepEqual(await readdir(join(dataDir, 'tmp')), [], 'no git work dirs left behind');
  } finally {
    await cleanup(repoDir);
    await cleanup(root);
  }
});

test('git download: failures are mapped, bounded and leave no residue', async (t) => {
  const gitInfo = await checkGitAvailable();
  if (!gitInfo.available) {
    t.skip('git is not available on this machine');
    return;
  }
  const { root, dataDir } = await makeContext();
  const repoDir = await makeRepo();
  try {
    const remoteUrl = pathToFileURL(repoDir).href;
    await assert.rejects(
      downloadGitPackage({ dataDir, remoteUrl, subdir: 'plugins/missing', destinationDir: join(root, 'missing-sub') }),
      (err) => err instanceof MarketplaceError && err.code === 'repo-subdir-invalid' && err.status === 400,
    );
    assert.equal(existsSync(join(root, 'missing-sub')), false, 'failed destination is removed');

    await assert.rejects(
      downloadGitPackage({ dataDir, remoteUrl, ref: 'no-such-ref', destinationDir: join(root, 'bad-ref') }),
      (err) => err instanceof MarketplaceError && err.code === 'git-download-failed' && err.status === 502,
    );
    assert.deepEqual(await readdir(join(dataDir, 'tmp')), [], 'failed fetch cleans its work dir');
  } finally {
    await cleanup(repoDir);
    await cleanup(root);
  }
});

test('git download: injected exec failures map to git errors without leaking output', async () => {
  const { root, dataDir } = await makeContext();
  try {
    const enoent = Object.assign(new Error('spawn git ENOENT'), { code: 'ENOENT' });
    await assert.rejects(
      downloadGitPackage({ dataDir, remoteUrl: 'https://github.com/acme/repo.git', destinationDir: join(root, 'a'), execFileImpl: (file, args, options, cb) => cb(enoent) }),
      (err) => err instanceof MarketplaceError && err.code === 'git-unavailable' && err.status === 409,
    );
    const longOutput = 'fatal: ' + 'x'.repeat(5000);
    const failed = Object.assign(new Error('git failed'), { code: 'EACCES', gitStderr: longOutput });
    await assert.rejects(
      downloadGitPackage({ dataDir, remoteUrl: 'https://github.com/acme/repo.git', destinationDir: join(root, 'b'), execFileImpl: (file, args, options, cb) => cb(failed) }),
      (err) =>
        err instanceof MarketplaceError &&
        err.code === 'git-download-failed' &&
        err.status === 502 &&
        err.message.length < 400 &&
        !err.message.includes('x'.repeat(400)),
    );
    const killed = Object.assign(new Error('killed'), { killed: true, signal: 'SIGKILL' });
    await assert.rejects(
      downloadGitPackage({ dataDir, remoteUrl: 'https://github.com/acme/repo.git', destinationDir: join(root, 'c'), timeoutMs: 1234, execFileImpl: (file, args, options, cb) => cb(killed) }),
      (err) => err instanceof MarketplaceError && err.code === 'git-download-failed' && /1234ms/.test(err.message),
    );
  } finally {
    await cleanup(root);
  }
});

test('git download: symlinks in the checkout are rejected', async (t) => {
  if (process.platform === 'win32') {
    t.skip('symlink creation needs extra privileges on Windows');
    return;
  }
  const gitInfo = await checkGitAvailable();
  if (!gitInfo.available) {
    t.skip('git is not available on this machine');
    return;
  }
  const { root, dataDir } = await makeContext();
  const repoDir = await makeRepo();
  try {
    await symlink('README.md', join(repoDir, 'link.md'));
    await git(repoDir, ['add', '-A']);
    await git(repoDir, ['commit', '-q', '-m', 'link']);
    await assert.rejects(
      downloadGitPackage({ dataDir, remoteUrl: pathToFileURL(repoDir).href, destinationDir: join(root, 'linked') }),
      (err) => err instanceof MarketplaceError && err.code === 'git-download-failed',
    );
    assert.equal(existsSync(join(root, 'linked')), false, 'destination removed after a rejected copy');
  } finally {
    await cleanup(repoDir);
    await cleanup(root);
  }
});

test('git download: availability probe and remote URL builder', async () => {
  const unavailable = await checkGitAvailable({
    execFileImpl: (file, args, options, cb) => cb(Object.assign(new Error('missing'), { code: 'ENOENT' })),
  });
  assert.deepEqual(unavailable, { available: false, version: null });
  const real = await checkGitAvailable();
  if (real.available) assert.equal(typeof real.version, 'string');
  assert.equal(buildGithubRemoteUrl('acme', 'demo'), 'https://github.com/acme/demo.git');
  assert.throws(() => buildGithubRemoteUrl('bad owner', 'demo'), (err) => err.code === 'invalid-repo-url');
});
