import { execFile, spawn } from 'node:child_process';
import { mkdir, open, rm, stat } from 'node:fs/promises';
import { dirname } from 'node:path';
import { MarketplaceError } from './errors.mjs';
import { isValidGithubPart } from './github.mjs';
import { ZIP_LIMITS } from './zip.mjs';

const GH_TIMEOUT_MS = 120_000;
const GH_STATUS_TIMEOUT_MS = 5_000;
const MAX_ERROR_DETAIL = 300;
const MAX_STDERR_BYTES = 64 * 1024;
const COMMIT_RE = /^[0-9a-f]{40}$/i;

function invalidRequest(message) {
  return new MarketplaceError('invalid-request', message, 400);
}

function ghFailed(message, extra = undefined) {
  return new MarketplaceError('gh-download-failed', message, 502, extra);
}

function redactDetail(text) {
  return String(text ?? '')
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9]{8,}|github_pat_[A-Za-z0-9_]{8,})/g, '[redacted]')
    .replace(/Bearer\s+[^\s"']+/gi, 'Bearer [redacted]');
}

export function truncateGhDetail(value) {
  const text = redactDetail(value)
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > MAX_ERROR_DETAIL ? text.slice(0, MAX_ERROR_DETAIL) + '…' : text;
}

/** Non-interactive gh environment: keep the user env so gh finds its own credentials. */
export function ghEnv(base = process.env) {
  return {
    ...(base && typeof base === 'object' ? base : {}),
    GH_PROMPT_DISABLED: '1',
    GH_NO_UPDATE_NOTIFIER: '1',
    GH_HOST: 'github.com',
    NO_COLOR: '1',
  };
}

function ghExecOptions(timeoutMs) {
  return {
    env: ghEnv(),
    timeout: timeoutMs,
    killSignal: 'SIGKILL',
    windowsHide: true,
    shell: false,
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
  };
}

/** Run gh through execFile with an argument array. Accepts callback and promise style stubs. */
function runGhExec(execFileImpl, args, options) {
  return new Promise((resolveRun, rejectRun) => {
    let settled = false;
    const settle = (fn, value) => {
      if (settled) return;
      settled = true;
      fn(value);
    };
    const callback = (error, stdout, stderr) => {
      if (error) {
        error.ghStdout = typeof stdout === 'string' ? stdout : '';
        error.ghStderr = typeof stderr === 'string' ? stderr : '';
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
      result = execFileImpl('gh', args, options, callback);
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

/**
 * Stream a gh command's stdout into an already-open file descriptor.
 * stderr is collected with a hard bound; timeout and abort kill the child.
 */
function runGhSpawn(spawnImpl, args, options, { timeoutMs, signal }) {
  return new Promise((resolveRun, rejectRun) => {
    let settled = false;
    let timedOut = false;
    let aborted = false;
    let timer = null;
    let child = null;
    const onAbort = () => {
      aborted = true;
      try {
        child?.kill?.('SIGKILL');
      } catch {
        /* ignore */
      }
    };
    const cleanup = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (signal) signal.removeEventListener?.('abort', onAbort);
    };
    const settle = (fn, value) => {
      if (settled) return;
      settled = true;
      cleanup();
      fn(value);
    };
    try {
      child = spawnImpl('gh', args, options);
    } catch (err) {
      rejectRun(err);
      return;
    }
    let stderr = '';
    if (child?.stderr && typeof child.stderr.on === 'function') {
      child.stderr.on('data', (chunk) => {
        if (stderr.length >= MAX_STDERR_BYTES) return;
        stderr = (stderr + String(chunk)).slice(0, MAX_STDERR_BYTES);
      });
    }
    if (timeoutMs && timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        try {
          child?.kill?.('SIGKILL');
        } catch {
          /* ignore */
        }
      }, timeoutMs);
    }
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener?.('abort', onAbort, { once: true });
    }
    child?.once?.('error', (err) => {
      err.ghStderr = stderr;
      settle(rejectRun, err);
    });
    child?.once?.('close', (code, signalName) => {
      if (timedOut) {
        const err = new Error('gh command timed out');
        err.killed = true;
        err.ghStderr = stderr;
        settle(rejectRun, err);
        return;
      }
      if (aborted) {
        const err = new Error('gh command aborted');
        err.code = 'ABORT_ERR';
        err.ghStderr = stderr;
        settle(rejectRun, err);
        return;
      }
      if (code !== 0) {
        const err = new Error('gh exited with code ' + code);
        err.code = 'GH_EXIT_' + code;
        err.exitCode = code;
        err.ghStderr = stderr;
        err.signal = signalName ?? null;
        settle(rejectRun, err);
        return;
      }
      settle(resolveRun, { stderr });
    });
  });
}

function ghFailure(err, { signal = null, timeoutMs = GH_TIMEOUT_MS } = {}) {
  if (err instanceof MarketplaceError) return err;
  if (err?.code === 'ENOENT') {
    return new MarketplaceError('gh-unavailable', '未找到 gh CLI，请先安装 GitHub CLI 并登录', 409);
  }
  if (signal?.aborted || err?.code === 'ABORT_ERR') {
    return ghFailed('gh 下载已取消');
  }
  if (err?.killed === true || err?.code === 'ETIMEDOUT' || err?.signal === 'SIGKILL') {
    return ghFailed('gh 下载超时（' + timeoutMs + 'ms）');
  }
  const detail = truncateGhDetail(err?.ghStderr || err?.stderr || err?.message || err);
  return ghFailed('gh 下载失败: ' + (detail || '未知错误'), {
    ghCode: typeof err?.code === 'string' ? err.code : null,
  });
}

function assertRepo(owner, repo) {
  if (!isValidGithubPart(owner) || !isValidGithubPart(repo)) {
    throw new MarketplaceError('invalid-repo-url', 'GitHub 仓库地址非法', 400);
  }
}

function normalizeRef(ref) {
  const value = ref === undefined || ref === null ? 'HEAD' : String(ref).trim();
  if (!value || value.length > 255 || /[\u0000-\u001f\u007f]/.test(value)) {
    throw invalidRequest('仓库 ref 非法');
  }
  return value;
}

function normalizeTag(tag) {
  const value = typeof tag === 'string' ? tag.trim() : '';
  if (
    !value ||
    value.length > 255 ||
    value === '.' ||
    value === '..' ||
    value.startsWith('-') ||
    /[\u0000-\u001f\u007f]/.test(value)
  ) {
    throw invalidRequest('Release tag 非法');
  }
  return value;
}

function normalizeAssetName(assetName) {
  const value = typeof assetName === 'string' ? assetName : '';
  if (
    !value ||
    value === '.' ||
    value === '..' ||
    value.includes('/') ||
    value.includes('\\') ||
    /[\u0000-\u001f\u007f]/.test(value)
  ) {
    throw invalidRequest('Release 资产名非法');
  }
  return value;
}

async function openDestination(path) {
  await mkdir(dirname(path), { recursive: true });
  return open(path, 'w');
}

async function finalizeDownloadedFile(path, maxBytes) {
  let info;
  try {
    info = await stat(path);
  } catch {
    throw ghFailed('gh 未生成下载文件');
  }
  if (!info.isFile()) throw ghFailed('gh 下载结果不是普通文件');
  if (info.size <= 0) throw ghFailed('gh 下载结果为空');
  if (info.size > maxBytes) {
    throw ghFailed('gh 下载大小 ' + info.size + ' 字节超过上限 ' + maxBytes);
  }
  return info.size;
}

/** Probe the local gh CLI. Never throws and never runs "gh auth token". */
export async function checkGhStatus({ execFileImpl = execFile, timeoutMs = GH_STATUS_TIMEOUT_MS } = {}) {
  let version = null;
  try {
    const result = await runGhExec(execFileImpl, ['--version'], ghExecOptions(timeoutMs));
    const match = /gh version\s+([^\s]+)/i.exec(String(result.stdout || result.stderr || ''));
    version = match ? match[1] : null;
  } catch {
    return { installed: false, authenticated: false, available: false, version: null };
  }
  try {
    await runGhExec(execFileImpl, ['auth', 'status', '--hostname', 'github.com'], ghExecOptions(timeoutMs));
    return { installed: true, authenticated: true, available: true, version };
  } catch {
    return { installed: true, authenticated: false, available: false, version };
  }
}

/**
 * Download a GitHub repository zipball through gh into destinationZip.
 * Resolves the requested ref to a commit with the gh API first.
 * Returns { sourceCommit, size }; on failure the file is removed.
 */
export async function downloadGithubRepoWithGh({
  dataDir,
  owner = null,
  repo = null,
  ref = 'HEAD',
  destinationZip,
  signal = null,
  timeoutMs = GH_TIMEOUT_MS,
  maxBytes = ZIP_LIMITS.maxArchiveBytes,
  execFileImpl = execFile,
  spawnImpl = spawn,
} = {}) {
  if (typeof dataDir !== 'string' || !dataDir) throw invalidRequest('缺少数据目录');
  if (typeof destinationZip !== 'string' || !destinationZip) throw invalidRequest('缺少目标文件');
  assertRepo(owner, repo);
  const refValue = normalizeRef(ref);
  let sourceCommit;
  if (COMMIT_RE.test(refValue)) {
    sourceCommit = refValue.toLowerCase();
  } else {
    const url = 'repos/' + owner + '/' + repo + '/commits/' + encodeURIComponent(refValue);
    let resolved;
    try {
      resolved = await runGhExec(
        execFileImpl,
        ['api', '-H', 'Accept: application/vnd.github+json', url],
        ghExecOptions(timeoutMs),
      );
    } catch (err) {
      throw ghFailure(err, { signal, timeoutMs });
    }
    let sha = null;
    try {
      sha = JSON.parse(resolved.stdout)?.sha;
    } catch {
      sha = null;
    }
    if (typeof sha !== 'string' || !COMMIT_RE.test(sha)) {
      throw ghFailed('无法解析仓库 ' + owner + '/' + repo + ' 的提交');
    }
    sourceCommit = sha.toLowerCase();
  }

  const args = [
    'api',
    '-H',
    'Accept: application/vnd.github+json',
    'repos/' + owner + '/' + repo + '/zipball/' + sourceCommit,
  ];
  let handle = null;
  try {
    handle = await openDestination(destinationZip);
    await runGhSpawn(
      spawnImpl,
      args,
      { windowsHide: true, shell: false, env: ghEnv(), stdio: ['ignore', handle.fd, 'pipe'] },
      { timeoutMs, signal },
    );
    await handle.close();
    handle = null;
    const size = await finalizeDownloadedFile(destinationZip, maxBytes);
    return { sourceCommit, size };
  } catch (err) {
    if (handle) await handle.close().catch(() => {});
    await rm(destinationZip, { force: true }).catch(() => {});
    throw ghFailure(err, { signal, timeoutMs });
  }
}

/**
 * Download one GitHub Release asset through gh into destinationFile.
 * The asset id is resolved by exact name from "gh release view --json assets".
 * Returns { size }; on failure the file is removed.
 */
export async function downloadGithubReleaseAssetWithGh({
  dataDir,
  owner = null,
  repo = null,
  tag = null,
  assetName = null,
  destinationFile,
  signal = null,
  timeoutMs = GH_TIMEOUT_MS,
  maxBytes = ZIP_LIMITS.maxArchiveBytes,
  execFileImpl = execFile,
  spawnImpl = spawn,
} = {}) {
  if (typeof dataDir !== 'string' || !dataDir) throw invalidRequest('缺少数据目录');
  if (typeof destinationFile !== 'string' || !destinationFile) throw invalidRequest('缺少目标文件');
  assertRepo(owner, repo);
  const tagValue = normalizeTag(tag);
  const assetValue = normalizeAssetName(assetName);

  let view;
  try {
    view = await runGhExec(
      execFileImpl,
      ['release', 'view', tagValue, '--repo', owner + '/' + repo, '--json', 'assets'],
      ghExecOptions(timeoutMs),
    );
  } catch (err) {
    throw ghFailure(err, { signal, timeoutMs });
  }
  let assets = null;
  try {
    assets = JSON.parse(view.stdout)?.assets;
  } catch {
    assets = null;
  }
  if (!Array.isArray(assets)) throw ghFailed('无法解析 Release 资产列表');
  const asset = assets.find((item) => item && item.name === assetValue);
  if (!asset) throw ghFailed('Release 中不存在资产 ' + assetValue);
  const id = asset.id;
  if ((typeof id !== 'number' && typeof id !== 'string') || String(id) === '') {
    throw ghFailed('Release 资产缺少 id');
  }
  if (typeof asset.size === 'number' && asset.size > maxBytes) {
    throw ghFailed('Release 资产大小 ' + asset.size + ' 字节超过上限 ' + maxBytes);
  }

  const args = [
    'api',
    '-H',
    'Accept: application/octet-stream',
    'repos/' + owner + '/' + repo + '/releases/assets/' + encodeURIComponent(String(id)),
  ];
  let handle = null;
  try {
    handle = await openDestination(destinationFile);
    await runGhSpawn(
      spawnImpl,
      args,
      { windowsHide: true, shell: false, env: ghEnv(), stdio: ['ignore', handle.fd, 'pipe'] },
      { timeoutMs, signal },
    );
    await handle.close();
    handle = null;
    const size = await finalizeDownloadedFile(destinationFile, maxBytes);
    return { size };
  } catch (err) {
    if (handle) await handle.close().catch(() => {});
    await rm(destinationFile, { force: true }).catch(() => {});
    throw ghFailure(err, { signal, timeoutMs });
  }
}

/** Default injectable gh downloader used by the server (tests replace it wholesale). */
export const defaultGhDownloader = Object.freeze({
  status: () => checkGhStatus(),
  downloadRepo: (options) => downloadGithubRepoWithGh(options),
  downloadReleaseAsset: (options) => downloadGithubReleaseAssetWithGh(options),
});
