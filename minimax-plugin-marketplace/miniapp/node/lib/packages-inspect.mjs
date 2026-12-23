import { createHash, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readdir, readFile, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { MarketplaceError } from './errors.mjs';
import { downloadArchive, sha256Hex, SHA256_RE } from './download.mjs';
import { defaultGhDownloader } from './gh-download.mjs';
import { defaultGitDownloader } from './git-download.mjs';
import { parseGithubReleaseAssetUrl, repoLayoutFor, unpackRepoArchive } from './github.mjs';
import { declarationPermissionIds, permissionsMatchAudit, resolveVersionPermissions } from './index-permissions.mjs';
import { validateExtractedPackage } from './manifest.mjs';
import { computeMinHostVersion, inspectPermissions } from './miniapp-permissions.mjs';
import { PLUGIN_NAME_RE, isPlainObject, stripBom } from './paths.mjs';
import { sortVersionsDesc } from './semver.mjs';
import { fetchText } from './source-url.mjs';
import { ZIP_LIMITS, extractZip, parseZip } from './zip.mjs';

const COMMIT_RE = /^[0-9a-f]{40}$/i;
const COMMIT_API_TIMEOUT_MS = 15_000;
const COMMIT_API_MAX_BYTES = 512 * 1024;
const MINIAPP_MANIFEST_SEGMENTS = ['miniapp', 'miniapp.json'];

export function isCommitSha(value) {
  return typeof value === 'string' && COMMIT_RE.test(value);
}

function codeloadArchiveUrl(owner, repo, ref) {
  return 'https://codeload.github.com/' + owner + '/' + repo + '/zip/' + encodeURIComponent(ref);
}

/**
 * Read miniapp/miniapp.json from an unpacked package and audit its permission declaration.
 * A missing manifest is a valid empty declaration; unreadable or invalid JSON is invalid.
 */
export async function auditMiniappPackage({ dir, manifest }) {
  let miniappJson;
  try {
    const text = await readFile(join(dir, ...MINIAPP_MANIFEST_SEGMENTS), 'utf8');
    const parsed = JSON.parse(stripBom(text));
    miniappJson = isPlainObject(parsed) ? parsed : null;
  } catch (err) {
    miniappJson = err?.code === 'ENOENT' || err?.code === 'ENOTDIR' ? {} : null;
  }
  const permissionsAudit = inspectPermissions(miniappJson);
  const minHostVersion = computeMinHostVersion(miniappJson, manifest);
  return {
    miniappJson,
    permissionsAudit,
    minHostVersion,
    warnings: permissionsAudit.permissionsValid ? [] : ['permissions-malformed'],
  };
}

export async function resolveRelease(store, { sourceId, name, version }) {
  if (typeof sourceId !== 'string' || !sourceId) throw new MarketplaceError('invalid-request', '缺少 sourceId', 400);
  if (typeof name !== 'string' || !PLUGIN_NAME_RE.test(name)) throw new MarketplaceError('plugin-not-found', '插件不存在', 404);
  const source = store.get(sourceId);
  // 订阅源（list）只管理插件仓库源：inspect/install 一律按仓库源不存在处理，不读其索引缓存。
  if (!source || source.kind === 'list') throw new MarketplaceError('source-not-found', '源不存在', 404);
  if (!source.enabled) throw new MarketplaceError('source-disabled', '该源已停用，无法检查或安装', 400);
  const index = await store.readIndex(sourceId);
  if (!index) throw new MarketplaceError('source-unavailable', '该源尚未成功拉取，暂无可用索引', 400);
  const plugin = index.plugins[name];
  if (!plugin) throw new MarketplaceError('plugin-not-found', '源中不存在插件 ' + name, 404);
  const versions = sortVersionsDesc(Object.keys(plugin.releases));
  let selected = version;
  if (selected === undefined || selected === null || selected === '') selected = versions[0];
  if (typeof selected !== 'string') throw new MarketplaceError('invalid-request', 'version 必须是字符串', 400);
  const release = plugin.releases[selected];
  if (!release) throw new MarketplaceError('version-not-found', '插件 ' + name + ' 不存在版本 ' + selected, 404);
  return { source, sourceName: index.sourceInfo.name, plugin, version: selected, release, versions };
}

async function resolveGithubCommit({ owner, repo, ref, settings, signal, logger = null }) {
  const url = 'https://api.github.com/repos/' + owner + '/' + repo + '/commits/' + encodeURIComponent(ref);
  try {
    const fetched = await fetchText(url, {
      timeoutMs: COMMIT_API_TIMEOUT_MS,
      maxBytes: COMMIT_API_MAX_BYTES,
      label: 'GitHub commit',
      settings,
      signal,
    });
    const parsed = JSON.parse(fetched.text);
    const sha = typeof parsed?.sha === 'string' ? parsed.sha : '';
    return COMMIT_RE.test(sha) ? sha.toLowerCase() : null;
  } catch (err) {
    // 失败静默回退到分支归档；日志不包含 Token 或完整查询串。
    logger?.warn?.('marketplace.github.commit_unresolved', {
      repo: owner + '/' + repo,
      ref,
      code: typeof err?.code === 'string' ? err.code : 'fetch-failed',
    });
    return null;
  }
}

function settingsSnapshot(settings) {
  if (!settings) return {};
  if (typeof settings.get === 'function') {
    try {
      const value = settings.get();
      return value && typeof value === 'object' ? value : {};
    } catch {
      return {};
    }
  }
  return typeof settings === 'object' ? settings : {};
}

/** Resolve the effective download method; missing or invalid values behave as auto. */
export function resolveDownloadMethod(settings) {
  const value = settingsSnapshot(settings).downloadMethod;
  return value === 'http' || value === 'git' || value === 'gh' ? value : 'auto';
}

/**
 * Try the git download path for a GitHub repository package.
 * Returns a git archive entry on success, null when auto should fall back to HTTP,
 * and throws in explicit git mode.
 */
async function tryGitArchive({ dataDir, layout, method, signal, gitDownloader, logger }) {
  if (!layout.owner || !layout.repo) return null;
  const downloader = gitDownloader ?? defaultGitDownloader;
  let availability = null;
  try {
    availability = await downloader.available();
  } catch {
    availability = null;
  }
  const gitAvailable = availability === true || availability?.available === true;
  if (!gitAvailable) {
    if (method === 'git') {
      throw new MarketplaceError('git-unavailable', '未找到可用的 git，请先安装 git 并确保其在 PATH 中', 409);
    }
    logger?.warn?.('marketplace.git.download_failed', {
      repo: layout.owner + '/' + layout.repo,
      ref: layout.ref || 'HEAD',
      code: 'git-unavailable',
    });
    return null;
  }
  const tmpRoot = join(dataDir, 'tmp');
  await mkdir(tmpRoot, { recursive: true });
  const destinationDir = await mkdtemp(join(tmpRoot, 'archive-git-'));
  try {
    const result = await downloader.download({
      dataDir,
      owner: layout.owner,
      repo: layout.repo,
      ref: layout.ref || 'HEAD',
      subdir: layout.subdir ?? null,
      destinationDir,
      signal,
    });
    if (!result || typeof result.sha256 !== 'string' || !SHA256_RE.test(result.sha256)) {
      throw new MarketplaceError('git-download-failed', 'git 下载结果缺少插件树摘要', 502);
    }
    return {
      kind: 'git',
      sourceDir: destinationDir,
      sourceCommit: typeof result.sourceCommit === 'string' ? result.sourceCommit : null,
      sha256: result.sha256,
      size: Number.isInteger(result.size) ? result.size : 0,
      fileCount: Number.isInteger(result.fileCount) ? result.fileCount : 0,
      layout: null,
      cleanup: () => rm(destinationDir, { recursive: true, force: true }).catch(() => {}),
    };
  } catch (err) {
    await rm(destinationDir, { recursive: true, force: true }).catch(() => {});
    if (method === 'git') {
      if (err instanceof MarketplaceError) throw err;
      throw new MarketplaceError('git-download-failed', 'git 下载失败', 502);
    }
    logger?.warn?.('marketplace.git.download_failed', {
      repo: layout.owner + '/' + layout.repo,
      ref: layout.ref || 'HEAD',
      code: typeof err?.code === 'string' ? err.code : 'git-download-failed',
    });
    return null;
  }
}

async function requireGh(downloader) {
  let status = null;
  try {
    status = await downloader.status();
  } catch {
    status = null;
  }
  if (status?.installed !== true) {
    throw new MarketplaceError('gh-unavailable', '未找到 gh CLI，请先安装 GitHub CLI 并登录', 409);
  }
  if (status?.authenticated !== true) {
    throw new MarketplaceError('gh-not-authenticated', 'gh 尚未登录 github.com，请先运行 gh auth login', 409);
  }
}

/** Explicit gh mode for repository-shaped packages: zipball via gh, no HTTP fallback. */
async function tryGhRepoArchive({ dataDir, layout, signal, ghDownloader }) {
  if (!layout.owner || !layout.repo) {
    throw new MarketplaceError('invalid-repo-url', 'GitHub 仓库地址非法', 400);
  }
  const downloader = ghDownloader ?? defaultGhDownloader;
  await requireGh(downloader);
  const tmpRoot = join(dataDir, 'tmp');
  await mkdir(tmpRoot, { recursive: true });
  const destinationZip = join(tmpRoot, 'gh-archive-' + randomBytes(8).toString('hex') + '.zip');
  try {
    const result = await downloader.downloadRepo({
      dataDir,
      owner: layout.owner,
      repo: layout.repo,
      ref: layout.ref || 'HEAD',
      destinationZip,
      signal,
    });
    const sourceCommit = typeof result?.sourceCommit === 'string' ? result.sourceCommit.toLowerCase() : '';
    if (!COMMIT_RE.test(sourceCommit)) {
      throw new MarketplaceError('gh-download-failed', 'gh 下载结果缺少合法的 commit SHA', 502);
    }
    const buffer = await readFile(destinationZip);
    if (!buffer.length) throw new MarketplaceError('gh-download-failed', 'gh 下载结果为空', 502);
    if (buffer.length > ZIP_LIMITS.maxArchiveBytes) {
      throw new MarketplaceError('gh-download-failed', 'gh 下载大小超过上限 ' + ZIP_LIMITS.maxArchiveBytes + ' 字节', 502);
    }
    return {
      kind: 'zip',
      archivePath: null,
      buffer,
      sha256: sha256Hex(buffer),
      size: buffer.length,
      layout: { ...layout },
      sourceCommit,
      viaGh: true,
      sizeComparable: false,
    };
  } catch (err) {
    if (err instanceof MarketplaceError) throw err;
    throw new MarketplaceError('gh-download-failed', 'gh 下载失败', 502);
  } finally {
    await rm(destinationZip, { force: true }).catch(() => {});
  }
}

/**
 * Explicit gh mode for GitHub Release asset links. Returns null when the URL is
 * not a Release asset link, so other direct ZIP links keep using HTTP.
 */
async function tryGhReleaseAsset({ dataDir, downloadUrl, expectedSha, signal, ghDownloader }) {
  const parsed = parseGithubReleaseAssetUrl(downloadUrl);
  if (!parsed) return null;
  const downloader = ghDownloader ?? defaultGhDownloader;
  await requireGh(downloader);
  const downloadsDir = join(dataDir, 'downloads');
  await mkdir(downloadsDir, { recursive: true });
  const archivePath = join(downloadsDir, expectedSha + '.zip');
  const partPath = join(downloadsDir, '.' + expectedSha + '.zip.part-gh-' + randomBytes(8).toString('hex'));
  try {
    await downloader.downloadReleaseAsset({
      dataDir,
      owner: parsed.owner,
      repo: parsed.repo,
      tag: parsed.tag,
      assetName: parsed.assetName,
      destinationFile: partPath,
      signal,
    });
    const buffer = await readFile(partPath);
    if (!buffer.length) throw new MarketplaceError('gh-download-failed', 'gh 下载结果为空', 502);
    if (buffer.length > ZIP_LIMITS.maxArchiveBytes) {
      throw new MarketplaceError('gh-download-failed', 'gh 下载大小超过上限 ' + ZIP_LIMITS.maxArchiveBytes + ' 字节', 502);
    }
    const actual = sha256Hex(buffer);
    if (actual !== expectedSha) {
      throw new MarketplaceError(
        'sha256-mismatch',
        'SHA-256 不匹配：期望 ' + expectedSha + '，实际 ' + actual,
        502,
        { expectedSha256: expectedSha, actualSha256: actual },
      );
    }
    try {
      await rename(partPath, archivePath);
    } catch {
      await rm(archivePath, { force: true }).catch(() => {});
      await rename(partPath, archivePath);
    }
    const finalBuffer = await readFile(archivePath);
    return {
      kind: 'zip',
      archivePath,
      buffer: finalBuffer,
      sha256: expectedSha,
      size: finalBuffer.length,
      layout: null,
      sourceCommit: null,
      viaGh: true,
      sizeComparable: true,
    };
  } catch (err) {
    if (err instanceof MarketplaceError) throw err;
    throw new MarketplaceError('gh-download-failed', 'gh 下载失败', 502);
  } finally {
    await rm(partPath, { force: true }).catch(() => {});
  }
}

export async function ensureArchive({
  dataDir,
  release,
  signal,
  version = null,
  settings = null,
  logger = null,
  gitDownloader = null,
  ghDownloader = null,
}) {
  const downloadsDir = join(dataDir, 'downloads');
  await mkdir(downloadsDir, { recursive: true });
  const pkg = release.package;
  const layout = repoLayoutFor(pkg);
  const method = resolveDownloadMethod(settings);
  if (layout) {
    // gh：只走 gh，不回退；auto：优先 git，失败回退 HTTP；git：只走 git；http：保持原流程。
    if (method === 'gh') return tryGhRepoArchive({ dataDir, layout, signal, ghDownloader });
    if (method !== 'http') {
      const gitArchive = await tryGitArchive({ dataDir, layout, method, signal, gitDownloader, logger });
      if (gitArchive) return gitArchive;
    }
    const expectedSha = typeof pkg.sha256 === 'string' && SHA256_RE.test(pkg.sha256) ? pkg.sha256.toLowerCase() : null;
    if (pkg.sha256 !== undefined && pkg.sha256 !== null && expectedSha === null) {
      throw new MarketplaceError('sha256-mismatch', '期望的 SHA-256 格式非法', 400);
    }
    // 尽量把分支/tag 固定成 commit，用不可变的 codeload 归档地址；失败静默回退分支归档。
    let archiveUrl = layout.archiveUrl;
    let sourceCommit = null;
    if (layout.owner && layout.repo && layout.ref) {
      if (COMMIT_RE.test(layout.ref)) {
        sourceCommit = layout.ref.toLowerCase();
        archiveUrl = codeloadArchiveUrl(layout.owner, layout.repo, sourceCommit);
      } else {
        const sha = await resolveGithubCommit({
          owner: layout.owner,
          repo: layout.repo,
          ref: layout.ref,
          settings,
          signal,
          logger,
        });
        if (sha) {
          sourceCommit = sha;
          archiveUrl = codeloadArchiveUrl(layout.owner, layout.repo, sha);
        }
      }
    }
    const effectiveLayout = { ...layout, archiveUrl };
    let archivePath;
    if (expectedSha) {
      archivePath = join(downloadsDir, expectedSha + '.zip');
      if (existsSync(archivePath)) {
        const cached = await readFile(archivePath);
        if (sha256Hex(cached) === expectedSha) {
          return { kind: 'zip', archivePath, buffer: cached, sha256: expectedSha, size: cached.length, layout: effectiveLayout, sourceCommit };
        }
        await rm(archivePath, { force: true });
      }
    } else {
      const key = createHash('sha256')
        .update(archiveUrl + '@' + (version ?? ''), 'utf8')
        .digest('hex')
        .slice(0, 32);
      archivePath = join(downloadsDir, 'repo-' + key + '.zip');
    }
    const downloaded = await downloadArchive(archiveUrl, archivePath, { expectedSha256: expectedSha, signal, settings });
    const buffer = await readFile(archivePath);
    return { kind: 'zip', archivePath, buffer, sha256: downloaded.sha256, size: downloaded.size, layout: effectiveLayout, sourceCommit };
  }
  const expectedSha = pkg.sha256;
  if (typeof expectedSha !== 'string' || !SHA256_RE.test(expectedSha)) {
    throw new MarketplaceError('sha256-mismatch', '源索引缺少合法的 SHA-256', 400);
  }
  const archivePath = join(downloadsDir, expectedSha + '.zip');
  if (existsSync(archivePath)) {
    const cached = await readFile(archivePath);
    if (sha256Hex(cached) === expectedSha) {
      return { kind: 'zip', archivePath, buffer: cached, sha256: expectedSha, size: cached.length, layout: null, sourceCommit: null };
    }
    await rm(archivePath, { force: true });
  }
  if (method === 'gh') {
    // 仅 GitHub Release 资产直链走 gh；其他直链 ZIP 仍走 HTTP（gh 无法拉任意地址）。
    const viaGh = await tryGhReleaseAsset({ dataDir, downloadUrl: pkg.downloadUrl, expectedSha, signal, ghDownloader });
    if (viaGh) return viaGh;
  }
  const downloaded = await downloadArchive(pkg.downloadUrl, archivePath, { expectedSha256: expectedSha, signal, settings });
  const buffer = await readFile(archivePath);
  return { kind: 'zip', archivePath, buffer, sha256: downloaded.sha256, size: downloaded.size, layout: null, sourceCommit: null };
}

async function materializeGitPackage({ archiveEntry, dir, expectedName }) {
  const entries = [];
  let fileCount = 0;
  async function visit(sourceDir, prefix) {
    const dirents = await readdir(sourceDir, { withFileTypes: true });
    dirents.sort((left, right) => (left.name === right.name ? 0 : left.name < right.name ? -1 : 1));
    for (const entry of dirents) {
      const relative = prefix + entry.name;
      if (entry.isDirectory()) {
        entries.push({ path: relative, isDirectory: true });
        await mkdir(join(dir, ...relative.split('/')), { recursive: true });
        await visit(join(sourceDir, entry.name), relative + '/');
      } else if (entry.isFile()) {
        entries.push({ path: relative, isDirectory: false });
        fileCount += 1;
        const target = join(dir, ...relative.split('/'));
        await mkdir(dirname(target), { recursive: true });
        await copyFile(join(sourceDir, entry.name), target);
      } else {
        throw new MarketplaceError('download-failed', '插件包包含符号链接或特殊文件', 502);
      }
    }
  }
  await visit(archiveEntry.sourceDir, '');
  const report = await validateExtractedPackage({ rootDir: dir, entries, expectedName });
  return { entries, report, fileCount };
}

/**
 * Materialize and validate an archive entry from ensureArchive.
 * Accepts a ZIP entry object, a git entry object, or (legacy) a raw ZIP Buffer.
 */
export async function unpackAndValidate({ archive, dir, expectedName, layout = null }) {
  if (archive && typeof archive === 'object' && !Buffer.isBuffer(archive) && archive.kind === 'git') {
    return materializeGitPackage({ archiveEntry: archive, dir, expectedName });
  }
  const buffer = Buffer.isBuffer(archive) ? archive : archive?.buffer;
  const effectiveLayout = layout ?? archive?.layout ?? null;
  const entries = parseZip(buffer);
  if (!effectiveLayout || effectiveLayout.type !== 'github-repo') {
    await extractZip(buffer, entries, dir);
    const report = await validateExtractedPackage({ rootDir: dir, entries, expectedName });
    const fileCount = entries.filter((entry) => !entry.isDirectory).length;
    return { entries, report, fileCount };
  }
  return unpackRepoArchive({ archive: buffer, entries, dir, expectedName, layout: effectiveLayout });
}

export function sizeWarnings(release, actualSize) {
  const warnings = [];
  const expectedSize = release.package.size;
  if (typeof expectedSize === 'number' && expectedSize !== actualSize) {
    warnings.push('size-mismatch: 索引记录 ' + expectedSize + ' 字节，实际下载 ' + actualSize + ' 字节');
  }
  return warnings;
}

export async function inspectPackage({
  store,
  dataDir,
  sourceId,
  name,
  version,
  signal = null,
  settings = null,
  logger = null,
  gitDownloader = null,
  ghDownloader = null,
}) {
  const resolved = await resolveRelease(store, { sourceId, name, version });
  const archive = await ensureArchive({
    dataDir,
    release: resolved.release,
    signal,
    version: resolved.version,
    settings,
    logger,
    gitDownloader,
    ghDownloader,
  });
  // git 模式 size 为插件树字节数、gh 仓库 zipball 为归档字节数，均与索引中的 ZIP size 口径不同，不做比较。
  const warnings = archive.kind === 'git' || archive.sizeComparable === false ? [] : sizeWarnings(resolved.release, archive.size);
  const tmpRoot = join(dataDir, 'tmp');
  let tempDir = null;
  try {
    await mkdir(tmpRoot, { recursive: true });
    tempDir = await mkdtemp(join(tmpRoot, 'inspect-'));
    const { report, fileCount } = await unpackAndValidate({
      archive,
      dir: tempDir,
      expectedName: name,
    });
    const audit = await auditMiniappPackage({ dir: tempDir, manifest: report.manifest });
    const declaration = resolveVersionPermissions(resolved.plugin, resolved.release);
    const declaredPermissions = declarationPermissionIds(declaration);
    const permissionsMatch = declaration === null ? null : permissionsMatchAudit(declaration, audit.permissionsAudit);
    const permissionWarnings = permissionsMatch === false ? ['permissions-mismatch'] : [];
    return {
      ok: true,
      name,
      version: resolved.version,
      archiveSha256: archive.sha256,
      size: archive.size,
      fileCount,
      manifest: { ...report.manifest, permissionsAudit: audit.permissionsAudit, minHostVersion: audit.minHostVersion },
      permissions: report.permissions,
      permissionsAudit: audit.permissionsAudit,
      minHostVersion: audit.minHostVersion,
      declaredPermissions,
      permissionsMatch,
      sourceCommit: archive.sourceCommit ?? null,
      warnings: [...warnings, ...report.warnings, ...audit.warnings, ...permissionWarnings],
    };
  } finally {
    if (typeof archive.cleanup === 'function') await archive.cleanup();
    if (tempDir) await rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}
