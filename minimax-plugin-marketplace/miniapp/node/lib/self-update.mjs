import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { DEFAULT_SELF_UPDATE_URL, PACKAGE_ID } from './about.mjs';
import { MarketplaceError } from './errors.mjs';
import { isGithubHost, parseGithubRepoUrl } from './github.mjs';
import { isPlainObject, stripBom } from './paths.mjs';
import { ensureArchive, unpackAndValidate } from './packages-inspect.mjs';
import { renameWithRetry } from './packages-install.mjs';
import { compareSemver, isSemver } from './semver.mjs';
import { FETCH_TIMEOUT_MS, fetchText } from './source-url.mjs';
import { clearDownloadsDir } from './storage.mjs';
import { parseZip, readEntryData } from './zip.mjs';

const CHECKSUM_MAX_BYTES = 64 * 1024;

/**
 * 解析本次自我更新使用的地址：
 * - 未注入时为固定的官方仓库 DEFAULT_SELF_UPDATE_URL；
 * - 测试可通过 start({ resolveSelfUpdateUrl }) 注入函数或字符串（不暴露在设置 API）。
 */
function resolveSelfUpdateUrl(provider = null) {
  const value = typeof provider === 'function' ? provider() : provider;
  return typeof value === 'string' ? value.trim() : DEFAULT_SELF_UPDATE_URL;
}

function invalidUrl(message) {
  return new MarketplaceError('invalid-self-update-url', message, 400);
}

/**
 * 把自我更新地址解析为 GitHub Releases API 端点：
 * - GitHub 仓库根 https://github.com/<owner>/<repo> → https://api.github.com/repos/<owner>/<repo>/releases/latest；
 * - 普通 http/https 地址视为 Releases API JSON 端点（仅供内部测试注入）。
 */
function resolveReleaseApiUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw invalidUrl('自我更新地址不是合法 URL');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw invalidUrl('自我更新地址协议不支持: ' + parsed.protocol);
  }
  if (parsed.username || parsed.password) throw invalidUrl('自我更新地址不允许包含凭据');
  const host = parsed.hostname.toLowerCase();
  if (isGithubHost(host)) {
    const segments = parsed.pathname.split('/').filter((segment) => segment.length > 0);
    if (segments.length !== 2) throw invalidUrl('GitHub 自我更新地址格式应为 https://github.com/<owner>/<repo>');
    let repo;
    try {
      repo = parseGithubRepoUrl(rawUrl);
    } catch (err) {
      throw invalidUrl(err?.message ? String(err.message) : String(err));
    }
    return 'https://api.github.com/repos/' + repo.owner + '/' + repo.repo + '/releases/latest';
  }
  return parsed.href;
}

function normalizeError(err) {
  if (err instanceof MarketplaceError) return { code: err.code, message: err.message };
  return { code: 'self-update-failed', message: err?.message ? String(err.message) : String(err) };
}

async function fetchReleaseDoc(apiUrl, { settings = null, timeoutMs = FETCH_TIMEOUT_MS, signal = null } = {}) {
  const fetched = await fetchText(apiUrl, { timeoutMs, settings, signal, label: '自我更新发布信息' });
  let json;
  try {
    json = JSON.parse(stripBom(fetched.text));
  } catch (err) {
    throw new MarketplaceError('source-parse-failed', '自我更新发布信息不是合法 JSON: ' + (err?.message ?? err), 400);
  }
  if (!isPlainObject(json)) throw new MarketplaceError('source-parse-failed', '自我更新发布信息根必须是对象', 400);
  return json;
}

function isHttpUrl(value) {
  if (typeof value !== 'string' || !value) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

function selectZipAsset(assets) {
  const zipAssets = assets.filter(
    (asset) =>
      isPlainObject(asset) &&
      typeof asset.name === 'string' &&
      /\.zip$/i.test(asset.name) &&
      !/\.sha256$/i.test(asset.name) &&
      isHttpUrl(asset.browser_download_url),
  );
  if (zipAssets.length === 0) return null;
  const prefix = PACKAGE_ID.toLowerCase() + '-';
  return zipAssets.find((asset) => asset.name.toLowerCase().startsWith(prefix)) ?? zipAssets[0];
}

function selectChecksumAsset(assets, zipAsset) {
  const usable = assets.filter(
    (asset) => isPlainObject(asset) && typeof asset.name === 'string' && isHttpUrl(asset.browser_download_url),
  );
  const expectedName = (zipAsset.name + '.sha256').toLowerCase();
  const exact = usable.find((asset) => asset.name.toLowerCase() === expectedName);
  if (exact) return exact;
  return (
    usable.find((asset) => /^(sha256sums?|checksums?)(\.txt)?$/i.test(asset.name)) ??
    usable.find((asset) => /^sha256sums?\.txt$/i.test(asset.name)) ??
    null
  );
}

function parseChecksumText(text, zipName) {
  const hexes = [];
  for (const line of String(text).split(/\r?\n/)) {
    const match = /\b([0-9a-fA-F]{64})\b/.exec(line);
    if (!match) continue;
    const hex = match[1].toLowerCase();
    if (zipName && line.includes(zipName)) return hex;
    hexes.push(hex);
  }
  return hexes[0] ?? null;
}

async function resolveExpectedSha256({ assets, zipAsset, settings, timeoutMs, signal }) {
  const checksumAsset = selectChecksumAsset(assets, zipAsset);
  if (checksumAsset) {
    const fetched = await fetchText(checksumAsset.browser_download_url, {
      timeoutMs,
      settings,
      signal,
      maxBytes: CHECKSUM_MAX_BYTES,
      label: '自我更新校验文件',
    });
    const parsed = parseChecksumText(fetched.text, zipAsset.name);
    if (!parsed) throw new MarketplaceError('self-update-failed', '自我更新校验文件内容非法（缺少 64 位 SHA-256）', 400);
    return parsed;
  }
  const digest = typeof zipAsset.digest === 'string' ? zipAsset.digest.trim() : '';
  const digestMatch = /^sha256:([0-9a-fA-F]{64})$/.exec(digest);
  if (digestMatch) return digestMatch[1].toLowerCase();
  throw new MarketplaceError('self-update-failed', '最新 Release 缺少校验文件（.sha256 / SHA256SUMS）', 400);
}

/**
 * 只读取 ZIP 内的 .minimax-plugin/plugin.json，不覆盖插件目录。
 * Release 资产约定为扁平根目录结构（清单位于 ZIP 根下的 .minimax-plugin/）。
 */
function readManifestVersionFromZip(buffer) {
  const entries = parseZip(buffer);
  const entry = entries.find((item) => !item.isDirectory && item.path === '.minimax-plugin/plugin.json');
  if (!entry) {
    throw new MarketplaceError('missing-manifest', '插件 ZIP 根目录缺少 .minimax-plugin/plugin.json', 400);
  }
  let manifest;
  try {
    manifest = JSON.parse(stripBom(readEntryData(buffer, entry).toString('utf8')));
  } catch (err) {
    if (err instanceof MarketplaceError) throw err;
    throw new MarketplaceError('invalid-manifest', 'plugin.json 不是合法 JSON: ' + (err?.message ?? err), 400);
  }
  if (!isPlainObject(manifest)) throw new MarketplaceError('invalid-manifest', 'plugin.json 必须是 JSON 对象', 400);
  if (manifest.name !== PACKAGE_ID) {
    throw new MarketplaceError('manifest-name-mismatch', 'manifest.name (' + manifest.name + ') 与预期插件名 (' + PACKAGE_ID + ') 不一致', 400);
  }
  const version = typeof manifest.version === 'string' ? manifest.version.trim() : '';
  if (!isSemver(version)) throw new MarketplaceError('invalid-manifest', 'version 必须是 SemVer 字符串', 400);
  return version;
}

export async function readCurrentVersion(pluginRoot) {
  if (typeof pluginRoot !== 'string' || !pluginRoot) return null;
  let text;
  try {
    text = await readFile(join(pluginRoot, '.minimax-plugin', 'plugin.json'), 'utf8');
  } catch {
    return null;
  }
  try {
    const manifest = JSON.parse(stripBom(text));
    return isPlainObject(manifest) && typeof manifest.version === 'string' && manifest.version.trim()
      ? manifest.version.trim()
      : null;
  } catch {
    return null;
  }
}

/**
 * 解析自我更新真正要替换的安装目录：优先显式 pluginsDir，否则由运行副本 pluginRoot 推导。
 * 宿主会把安装目录复制到临时运行副本并以它作为 pluginRoot，因此不能直接替换 pluginRoot。
 */
export function resolveSelfInstallRoot({ pluginsDir = null, pluginRoot = null } = {}) {
  if (typeof pluginsDir === 'string' && pluginsDir.trim() !== '') {
    return join(resolve(pluginsDir), PACKAGE_ID);
  }
  if (typeof pluginRoot === 'string' && pluginRoot.trim() !== '') {
    const root = resolve(pluginRoot);
    return basename(root) === PACKAGE_ID ? root : join(dirname(root), PACKAGE_ID);
  }
  return null;
}

export async function readInstalledVersion({ pluginsDir = null, pluginRoot = null } = {}) {
  const installRoot = resolveSelfInstallRoot({ pluginsDir, pluginRoot });
  return installRoot ? readCurrentVersion(installRoot) : null;
}

export async function evaluateSelfUpdate({
  pluginsDir = null,
  pluginRoot = null,
  dataDir = null,
  settingsStore = null,
  timeoutMs = FETCH_TIMEOUT_MS,
  selfUpdateUrl = null,
  signal = null,
} = {}) {
  const installRoot = resolveSelfInstallRoot({ pluginsDir, pluginRoot });
  const currentVersion = installRoot ? await readCurrentVersion(installRoot) : null;
  const fail = (error) => ({ ok: false, currentVersion, latestVersion: null, updateAvailable: false, error, release: null });
  if (!installRoot || !currentVersion)
    return fail({ code: 'self-manifest-missing', message: '无法读取安装目录中的当前插件版本（.minimax-plugin/plugin.json）' });
  const settings = settingsStore?.get?.() ?? {};
  const rawUrl = resolveSelfUpdateUrl(selfUpdateUrl);
  if (!rawUrl) return fail({ code: 'invalid-self-update-url', message: '自我更新地址为空' });

  let apiUrl;
  let releaseDoc;
  try {
    apiUrl = resolveReleaseApiUrl(rawUrl);
    releaseDoc = await fetchReleaseDoc(apiUrl, { settings: settingsStore ?? settings, timeoutMs, signal });
  } catch (err) {
    return fail(normalizeError(err));
  }

  if (releaseDoc.draft === true || releaseDoc.prerelease === true) {
    return fail({ code: 'self-plugin-not-found', message: '最新 Release 不是可用的正式版本（draft/prerelease）' });
  }

  let zipAsset;
  let sha256;
  try {
    if (releaseDoc.assets !== undefined && !Array.isArray(releaseDoc.assets)) {
      throw new MarketplaceError('source-parse-failed', 'Release 的 assets 必须是数组', 400);
    }
    const assets = Array.isArray(releaseDoc.assets) ? releaseDoc.assets : [];
    zipAsset = selectZipAsset(assets);
    if (!zipAsset) throw new MarketplaceError('self-plugin-not-found', '最新 Release 中没有插件 ZIP 资产', 400);
    sha256 = await resolveExpectedSha256({ assets, zipAsset, settings: settingsStore ?? settings, timeoutMs, signal });
  } catch (err) {
    return fail(normalizeError(err));
  }

  let tempDataDir = null;
  try {
    let effectiveDataDir = typeof dataDir === 'string' && dataDir ? dataDir : null;
    if (!effectiveDataDir) {
      tempDataDir = await mkdtemp(join(tmpdir(), 'marketplace-self-eval-'));
      effectiveDataDir = tempDataDir;
    }
    const archive = await ensureArchive({
      dataDir: effectiveDataDir,
      release: { package: { downloadUrl: zipAsset.browser_download_url, sha256, kind: 'zip' } },
      signal,
      settings: settingsStore,
    });
    const latestVersion = readManifestVersionFromZip(archive.buffer);
    let updateAvailable = false;
    try {
      updateAvailable = isSemver(currentVersion) && isSemver(latestVersion) && compareSemver(latestVersion, currentVersion) > 0;
    } catch {
      updateAvailable = false;
    }
    return {
      ok: true,
      currentVersion,
      latestVersion,
      updateAvailable,
      error: null,
      release: {
        package: {
          downloadUrl: zipAsset.browser_download_url,
          sha256: sha256.toLowerCase(),
          size: typeof zipAsset.size === 'number' ? zipAsset.size : archive.size,
          kind: 'zip',
          archiveUrl: null,
          fileCount: null,
        },
      },
      baseUrl: apiUrl,
    };
  } catch (err) {
    return fail(normalizeError(err));
  } finally {
    if (tempDataDir) await rm(tempDataDir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function checkSelfUpdate({
  pluginsDir = null,
  pluginRoot = null,
  dataDir = null,
  settingsStore = null,
  timeoutMs = FETCH_TIMEOUT_MS,
  selfUpdateUrl = null,
  signal = null,
} = {}) {
  const result = await evaluateSelfUpdate({ pluginsDir, pluginRoot, dataDir, settingsStore, timeoutMs, selfUpdateUrl, signal });
  return {
    ok: true,
    currentVersion: result.currentVersion,
    latestVersion: result.latestVersion,
    updateAvailable: result.updateAvailable,
    error: result.error,
  };
}

async function createSelfStagingDir(installRoot, dataDir) {
  const parent = dirname(installRoot);
  try {
    await mkdir(parent, { recursive: true });
    return await mkdtemp(join(parent, '.marketplace-self-staging-'));
  } catch {
    const tmpBase = join(dataDir, 'tmp');
    await mkdir(tmpBase, { recursive: true });
    return await mkdtemp(join(tmpBase, 'self-update-'));
  }
}

async function moveInstallRootToTrash({ dataDir, installRoot }) {
  const trashDir = join(dataDir, 'trash');
  await mkdir(trashDir, { recursive: true });
  const base = join(trashDir, 'marketplace-self-' + new Date().toISOString().replace(/[:.]/g, '-'));
  let target = base;
  let counter = 1;
  while (existsSync(target)) {
    target = base + '-' + counter;
    counter += 1;
  }
  await renameWithRetry(installRoot, target);
  return target;
}

/**
 * Single-flight guard for applySelfUpdate: a second concurrent apply must not touch the
 * network, staging or the install directory while the first one is replacing it.
 */
let applyInFlight = null;

function selfUpdateBusyResult() {
  return {
    ok: false,
    updated: false,
    upToDate: false,
    currentVersion: null,
    latestVersion: null,
    error: { code: 'self-update-busy', message: '自我更新正在进行中' },
  };
}

export async function applySelfUpdate(options = {}) {
  if (applyInFlight) return selfUpdateBusyResult();
  // Start the run first, then hold its promise: the lock is set synchronously before any
  // other request can observe the gap, and it covers evaluate → download → staging → rename.
  const run = runSelfUpdate(options);
  applyInFlight = run;
  try {
    return await run;
  } finally {
    if (applyInFlight === run) applyInFlight = null;
  }
}

async function runSelfUpdate({
  pluginsDir = null,
  pluginRoot = null,
  dataDir,
  settingsStore = null,
  signal = null,
  timeoutMs = FETCH_TIMEOUT_MS,
  selfUpdateUrl = null,
} = {}) {
  const evaluation = await evaluateSelfUpdate({ pluginsDir, pluginRoot, dataDir, settingsStore, timeoutMs, selfUpdateUrl, signal });
  if (!evaluation.ok) {
    return {
      ok: false,
      currentVersion: evaluation.currentVersion,
      latestVersion: evaluation.latestVersion,
      updated: false,
      error: evaluation.error,
    };
  }
  const { currentVersion, latestVersion } = evaluation;
  if (!evaluation.updateAvailable) {
    return { ok: true, updated: false, upToDate: true, currentVersion, latestVersion };
  }
  const release = evaluation.release;
  if (!isPlainObject(release) || !isPlainObject(release.package)) {
    return {
      ok: false,
      currentVersion,
      latestVersion,
      updated: false,
      error: { code: 'source-unavailable', message: '自我更新源条目缺少发布信息' },
    };
  }
  if (typeof dataDir !== 'string' || !dataDir) {
    return {
      ok: false,
      currentVersion,
      latestVersion,
      updated: false,
      error: { code: 'self-update-failed', message: '缺少数据目录，无法安装自我更新' },
    };
  }
  const installRoot = resolveSelfInstallRoot({ pluginsDir, pluginRoot });
  if (!installRoot) {
    return {
      ok: false,
      currentVersion,
      latestVersion,
      updated: false,
      error: { code: 'self-manifest-missing', message: '无法解析插件安装目录' },
    };
  }
  const settings = settingsStore?.get?.() ?? {};
  let stagingDir = null;
  let moved = false;
  try {
    const archive = await ensureArchive({ dataDir, release, signal, version: latestVersion, settings: settingsStore });
    stagingDir = await createSelfStagingDir(installRoot, dataDir);
    await unpackAndValidate({ archive: archive.buffer, dir: stagingDir, expectedName: PACKAGE_ID, layout: archive.layout });
    const stagedVersion = await readCurrentVersion(stagingDir);
    if (stagedVersion !== latestVersion) {
      throw new MarketplaceError(
        'self-update-failed',
        '解包后的插件版本 (' + (stagedVersion ?? '未知') + ') 与最新 Release (' + latestVersion + ') 不一致',
        400,
      );
    }
    const trashedTo = await moveInstallRootToTrash({ dataDir, installRoot });
    try {
      await renameWithRetry(stagingDir, installRoot);
      moved = true;
    } catch (err) {
      try {
        await renameWithRetry(trashedTo, installRoot);
      } catch (rollbackErr) {
        throw new MarketplaceError(
          'self-update-failed',
          '替换安装目录失败且回滚失败: ' + (rollbackErr?.message ?? rollbackErr),
          400,
        );
      }
      throw new MarketplaceError('self-update-failed', '替换安装目录失败，已回滚旧版本: ' + (err?.message ?? err), 400);
    }
    if (settings.autoCleanDownloads === true) {
      await clearDownloadsDir(dataDir).catch(() => {});
    }
    return { ok: true, updated: true, fromVersion: currentVersion, toVersion: latestVersion, restartRequired: true };
  } catch (err) {
    return {
      ok: false,
      currentVersion,
      latestVersion,
      updated: false,
      error: normalizeError(err),
    };
  } finally {
    if (!moved && stagingDir) await rm(stagingDir, { recursive: true, force: true }).catch(() => {});
  }
}
