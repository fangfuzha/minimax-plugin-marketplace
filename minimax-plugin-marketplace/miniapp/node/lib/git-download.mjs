import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { MarketplaceError } from './errors.mjs';
import { isValidGithubPart } from './github.mjs';
import { checkPackagePath } from './paths.mjs';

const GIT_TIMEOUT_MS = 120_000;
const GIT_VERSION_TIMEOUT_MS = 5_000;
const COMMIT_RE = /^[0-9a-f]{40}$/;
// 复制上限：防止异常仓库耗尽磁盘（ZIP 路径有各自的上限）。
const MAX_TREE_BYTES = 256 * 1024 * 1024;
const MAX_TREE_ENTRIES = 15_000;
const MAX_ERROR_DETAIL = 300;

function truncateDetail(value) {
  const text = String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > MAX_ERROR_DETAIL ? text.slice(0, MAX_ERROR_DETAIL) + '…' : text;
}

/** Only the canonical GitHub HTTPS remote is built from validated owner/repo parts. */
export function buildGithubRemoteUrl(owner, repo) {
  if (!isValidGithubPart(owner) || !isValidGithubPart(repo)) {
    throw new MarketplaceError('invalid-repo-url', 'GitHub 仓库地址非法', 400);
  }
  return 'https://github.com/' + owner + '/' + repo + '.git';
}

/**
 * Invoke git through execFile with an argument array (never a shell).
 * Accepts both callback-style execFile implementations and promise-returning test stubs.
 */
function runGit(execFileImpl, args, options) {
  return new Promise((resolveRun, rejectRun) => {
    let settled = false;
    const settle = (fn, value) => {
      if (settled) return;
      settled = true;
      fn(value);
    };
    const callback = (error, stdout, stderr) => {
      if (error) {
        error.gitStdout = typeof stdout === 'string' ? stdout : '';
        error.gitStderr = typeof stderr === 'string' ? stderr : '';
        settle(rejectRun, error);
      } else {
        settle(resolveRun, {
          stdout: typeof stdout === 'string' ? stdout : String(stdout ?? ''),
          stderr: typeof stderr === 'string' ? stderr : String(stderr ?? ''),
        });
      }
    };
    let result;
    try {
      result = execFileImpl('git', args, options, callback);
    } catch (err) {
      settle(rejectRun, err);
      return;
    }
    if (result && typeof result.then === 'function') {
      result.then(
        (value) => settle(resolveRun, { stdout: value?.stdout ?? '', stderr: value?.stderr ?? '' }),
        (err) => settle(rejectRun, err),
      );
    }
  });
}

function gitEnv(base = process.env) {
  return {
    ...base,
    // 绝不交互：不提示用户名/密码/口令，也不拉取 LFS 对象。
    GIT_TERMINAL_PROMPT: '0',
    GIT_ASKPASS: 'echo',
    SSH_ASKPASS: 'echo',
    GIT_LFS_SKIP_SMUDGE: '1',
  };
}

/** Probe the local git executable. Never throws: a missing/broken git is reported as unavailable. */
export async function checkGitAvailable({ execFileImpl = execFile, timeoutMs = GIT_VERSION_TIMEOUT_MS } = {}) {
  try {
    const result = await runGit(execFileImpl, ['--version'], {
      timeout: timeoutMs,
      windowsHide: true,
      shell: false,
      maxBuffer: 1024 * 1024,
    });
    const match = /git version\s+([^\s]+)/i.exec(String(result.stdout || result.stderr || ''));
    return { available: true, version: match ? match[1] : null };
  } catch {
    return { available: false, version: null };
  }
}

function gitFailure(err, { signal, timeoutMs }) {
  if (err instanceof MarketplaceError) return err;
  if (signal?.aborted) return new MarketplaceError('download-cancelled', 'git 下载已取消', 502);
  const code = err?.code;
  if (code === 'ENOENT') {
    return new MarketplaceError('git-unavailable', '未找到 git，请先安装 git 并确保其在 PATH 中', 409);
  }
  if (err?.killed === true || code === 'ETIMEDOUT' || err?.signal) {
    return new MarketplaceError('git-download-failed', 'git 下载超时（' + timeoutMs + 'ms）', 502);
  }
  const detail = truncateDetail(err?.gitStderr || err?.stderr || err?.message || err);
  return new MarketplaceError('git-download-failed', 'git 下载失败: ' + (detail || '未知错误'), 502, {
    gitCode: typeof code === 'string' ? code : null,
  });
}

function validateRemoteUrl(remoteUrl) {
  let parsed;
  try {
    parsed = new URL(remoteUrl);
  } catch {
    throw new MarketplaceError('invalid-request', 'git 远程地址非法', 400);
  }
  if (parsed.username || parsed.password) {
    throw new MarketplaceError('invalid-request', 'git 远程地址不能包含凭据', 400);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'file:') {
    throw new MarketplaceError('invalid-request', 'git 远程地址仅支持 https/file 协议', 400);
  }
  return parsed.href;
}

/**
 * Copy the checked-out tree into destinationDir while computing the stable tree digest
 * (sorted relative POSIX paths + per-file content hashes). Rejects symlinks and special files.
 */
async function copyTree(sourceDir, destinationDir) {
  const hash = createHash('sha256');
  let size = 0;
  let fileCount = 0;
  let entriesSeen = 0;

  async function visit(dir, prefix) {
    const dirents = await readdir(dir, { withFileTypes: true });
    dirents.sort((left, right) => (left.name === right.name ? 0 : left.name < right.name ? -1 : 1));
    for (const entry of dirents) {
      if (prefix === '' && entry.name === '.git') continue;
      const relative = prefix + entry.name;
      const source = join(dir, entry.name);
      entriesSeen += 1;
      if (entriesSeen > MAX_TREE_ENTRIES) {
        throw new MarketplaceError('git-download-failed', '插件树条目数超过上限 ' + MAX_TREE_ENTRIES, 502);
      }
      if (entry.isDirectory()) {
        hash.update(JSON.stringify(['directory', relative]));
        await mkdir(join(destinationDir, ...relative.split('/')), { recursive: true });
        await visit(source, relative + '/');
      } else if (entry.isFile()) {
        const buffer = await readFile(source);
        size += buffer.length;
        if (size > MAX_TREE_BYTES) {
          throw new MarketplaceError('git-download-failed', '插件树总大小超过上限 ' + MAX_TREE_BYTES + ' 字节', 502);
        }
        fileCount += 1;
        const target = join(destinationDir, ...relative.split('/'));
        await mkdir(dirname(target), { recursive: true });
        await writeFile(target, buffer);
        hash.update(JSON.stringify(['file', relative, createHash('sha256').update(buffer).digest('hex')]));
      } else {
        throw new MarketplaceError('git-download-failed', '插件包包含符号链接或特殊文件，拒绝下载', 502);
      }
    }
  }

  await visit(sourceDir, '');
  return { sha256: hash.digest('hex'), size, fileCount };
}

/**
 * Download a GitHub repository plugin package with a shallow, non-interactive git fetch.
 *
 * - destinationDir receives the plugin package root (subdir already applied, no outer repo files).
 * - On success returns { sourceCommit, sha256, size, fileCount }; sha256 is the tree digest.
 * - On failure destinationDir is removed (never left half-written) and an error is thrown.
 * - remoteUrl is only for internal/test use; production always builds the GitHub HTTPS remote.
 */
export async function downloadGitPackage({
  dataDir,
  owner = null,
  repo = null,
  ref = 'HEAD',
  subdir = null,
  destinationDir,
  remoteUrl = null,
  signal = null,
  timeoutMs = GIT_TIMEOUT_MS,
  execFileImpl = execFile,
} = {}) {
  if (typeof dataDir !== 'string' || !dataDir) throw new MarketplaceError('invalid-request', '缺少数据目录', 400);
  if (typeof destinationDir !== 'string' || !destinationDir) throw new MarketplaceError('invalid-request', '缺少目标目录', 400);
  const remote = validateRemoteUrl(remoteUrl ?? buildGithubRemoteUrl(owner, repo));
  const refValue = typeof ref === 'string' && ref ? ref : 'HEAD';
  let subPath = null;
  if (subdir) {
    const checked = checkPackagePath(subdir, { allowDirectory: false });
    if (!checked.ok) throw new MarketplaceError('repo-subdir-invalid', '仓库子目录路径非法: ' + checked.message, 400);
    subPath = checked.path;
  }

  const tmpParent = join(dataDir, 'tmp');
  await mkdir(tmpParent, { recursive: true });
  const workDir = await mkdtemp(join(tmpParent, 'git-download-'));
  const execOptions = {
    cwd: workDir,
    env: gitEnv(),
    timeout: timeoutMs,
    signal: signal ?? undefined,
    killSignal: 'SIGKILL',
    windowsHide: true,
    shell: false,
    maxBuffer: 8 * 1024 * 1024,
  };
  const run = (args) => runGit(execFileImpl, ['-c', 'credential.helper=', '-c', 'advice.detachedHead=false', ...args], execOptions);

  try {
    await run(['init', '-q']);
    await run(['remote', 'add', 'origin', remote]);
    try {
      await run(['fetch', '--depth=1', '--no-tags', '--filter=blob:none', 'origin', refValue]);
    } catch (err) {
      const text = String(err?.gitStderr || err?.stderr || err?.message || '');
      // 服务器不支持 partial clone 时，去掉 filter 重试一次；其他失败（ref 不存在、超时）直接抛出。
      if (!/filter|blob:none|partial/i.test(text)) throw err;
      await run(['fetch', '--depth=1', '--no-tags', 'origin', refValue]);
    }
    if (subPath) {
      await run(['sparse-checkout', 'init', '--cone']);
      await run(['sparse-checkout', 'set', '--cone', subPath]);
    }
    await run(['checkout', '--detach', '--no-recurse-submodules', 'FETCH_HEAD']);
    const head = await run(['rev-parse', 'HEAD']);
    const sourceCommit = String(head.stdout ?? '').trim().toLowerCase();
    if (!COMMIT_RE.test(sourceCommit)) {
      throw new MarketplaceError('git-download-failed', 'git rev-parse 未返回合法的 commit SHA', 502);
    }
    const sourceDir = subPath ? join(workDir, ...subPath.split('/')) : workDir;
    let info;
    try {
      info = await stat(sourceDir);
    } catch {
      throw new MarketplaceError('repo-subdir-invalid', '仓库中不存在子目录: ' + subPath, 400);
    }
    if (!info.isDirectory()) throw new MarketplaceError('repo-subdir-invalid', '仓库子目录不是目录: ' + subPath, 400);
    await mkdir(destinationDir, { recursive: true });
    const digest = await copyTree(sourceDir, destinationDir);
    return { sourceCommit, ...digest };
  } catch (err) {
    await rm(destinationDir, { recursive: true, force: true }).catch(() => {});
    throw gitFailure(err, { signal, timeoutMs });
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

/** Default injectable downloader used by the server (tests replace it wholesale). */
export const defaultGitDownloader = Object.freeze({
  available: () => checkGitAvailable(),
  download: (options) => downloadGitPackage(options),
});
