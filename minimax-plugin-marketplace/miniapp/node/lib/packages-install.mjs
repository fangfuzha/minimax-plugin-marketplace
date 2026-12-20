import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rename, rm, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { MarketplaceError } from './errors.mjs';
import { buildMarker, readMarker, writeMarker } from './markers.mjs';
import { readSettings } from './net.mjs';
import { ensureArchive, resolveRelease, sizeWarnings, unpackAndValidate } from './packages-inspect.mjs';
import { PLUGIN_NAME_RE, isPlainObject, stripBom } from './paths.mjs';
import { compareSemver, isSemver, sortVersionsDesc } from './semver.mjs';
import { clearDownloadsDir } from './storage.mjs';

async function maybeCleanDownloads({ dataDir, settings }) {
  const config = readSettings(settings);
  if (config?.autoCleanDownloads !== true) return;
  await clearDownloadsDir(dataDir).catch(() => {});
}

async function alreadyInstalledError(targetDir, name) {
  let installedVersion = null;
  try {
    const manifest = JSON.parse(await readFile(join(targetDir, '.minimax-plugin', 'plugin.json'), 'utf8'));
    if (typeof manifest?.version === 'string') installedVersion = manifest.version;
  } catch {
    /* ignore */
  }
  return new MarketplaceError(
    'already-installed',
    '插件 ' + name + ' 已存在于 ' + targetDir + (installedVersion ? '（版本 ' + installedVersion + '）' : ''),
    409,
    { installedVersion },
  );
}

export async function installPackage({
  store,
  dataDir,
  pluginsDir,
  sourceId,
  name,
  version,
  mode = 'inbox',
  confirm,
  signal = null,
  settings = null,
}) {
  const selectedMode = mode === undefined || mode === null || mode === '' ? 'inbox' : mode;
  if (selectedMode !== 'inbox' && selectedMode !== 'direct') {
    throw new MarketplaceError('invalid-mode', '不支持的安装模式: ' + JSON.stringify(mode), 400);
  }
  const resolved = await resolveRelease(store, { sourceId, name, version });
  if (selectedMode === 'direct' && confirm !== name) {
    throw new MarketplaceError('confirm-required', '直接安装需要 confirm 字段与插件名完全一致', 400);
  }
  const targetDir =
    selectedMode === 'inbox' ? join(dataDir, 'inbox', name + '-' + resolved.version) : join(pluginsDir, name);
  if (selectedMode === 'direct' && existsSync(targetDir)) throw await alreadyInstalledError(targetDir, name);

  const archive = await ensureArchive({ dataDir, release: resolved.release, signal, version: resolved.version, settings });
  const warnings = sizeWarnings(resolved.release, archive.size);
  const parentDir = selectedMode === 'inbox' ? join(dataDir, 'inbox') : pluginsDir;
  await mkdir(parentDir, { recursive: true });
  const stagingDir = await mkdtemp(join(parentDir, '.marketplace-staging-'));
  try {
    const { report, fileCount } = await unpackAndValidate({
      archive: archive.buffer,
      dir: stagingDir,
      expectedName: name,
      layout: archive.layout,
    });
    const marker = buildMarker({
      name,
      version: resolved.version,
      installMode: selectedMode,
      installedAt: new Date().toISOString(),
      sha256: archive.sha256,
      source: {
        sourceId: resolved.source.id,
        sourceName: resolved.sourceName,
        sourceUrl: resolved.source.url,
        entryName: name,
        version: resolved.version,
      },
    });
    await writeMarker(stagingDir, marker);
    if (selectedMode === 'direct' && existsSync(targetDir)) throw await alreadyInstalledError(targetDir, name);
    if (selectedMode === 'inbox') await rm(targetDir, { recursive: true, force: true });
    try {
      await rename(stagingDir, targetDir);
    } catch (err) {
      if (selectedMode === 'direct' && existsSync(targetDir)) throw await alreadyInstalledError(targetDir, name);
      throw new MarketplaceError('install-failed', '写入目标目录失败: ' + (err?.message ?? err), 400);
    }
    const result = {
      ok: true,
      mode: selectedMode,
      path: targetDir,
      name,
      version: resolved.version,
      archiveSha256: archive.sha256,
      size: archive.size,
      fileCount,
      manifest: report.manifest,
      permissions: report.permissions,
      warnings: [...warnings, ...report.warnings],
      marker,
    };
    if (selectedMode === 'inbox') {
      result.inboxEntry = basename(targetDir);
      result.instructions =
        '已下载到预览目录：' +
        targetDir +
        '。可在 MiniMax Code 中使用该目录，或把它复制到 ' +
        pluginsDir +
        ' 后重新加载插件；也可以改用直接安装。';
    }
    await maybeCleanDownloads({ dataDir, settings });
    return result;
  } catch (err) {
    await rm(stagingDir, { recursive: true, force: true }).catch(() => {});
    throw err;
  }
}

const RENAME_RETRY_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);
const RENAME_RETRY_DELAYS_MS = [20, 60, 150, 300];

export async function renameWithRetry(from, to) {
  let lastError = null;
  for (let attempt = 0; attempt <= RENAME_RETRY_DELAYS_MS.length; attempt += 1) {
    try {
      await rename(from, to);
      return;
    } catch (err) {
      lastError = err;
      if (!RENAME_RETRY_CODES.has(err?.code) || attempt === RENAME_RETRY_DELAYS_MS.length) break;
      await new Promise((resolveDelay) => setTimeout(resolveDelay, RENAME_RETRY_DELAYS_MS[attempt]));
    }
  }
  throw lastError;
}

function trashTimestamp() {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

async function moveToTrash({ dataDir, name, targetDir }) {
  const trashDir = join(dataDir, 'trash');
  await mkdir(trashDir, { recursive: true });
  const base = join(trashDir, name + '-' + trashTimestamp());
  let trashedTo = base;
  let counter = 1;
  while (existsSync(trashedTo)) {
    trashedTo = base + '-' + counter;
    counter += 1;
  }
  await renameWithRetry(targetDir, trashedTo);
  return trashedTo;
}

async function resolveManagedTarget(pluginsDir, name) {
  if (typeof name !== 'string' || !PLUGIN_NAME_RE.test(name)) {
    throw new MarketplaceError('invalid-name', '插件名非法', 400);
  }
  const targetDir = join(pluginsDir, name);
  let info;
  try {
    info = await stat(targetDir);
  } catch (err) {
    if (err?.code === 'ENOENT') throw new MarketplaceError('not-installed', '插件 ' + name + ' 未安装', 404);
    throw err;
  }
  if (!info.isDirectory()) throw new MarketplaceError('not-installed', '插件 ' + name + ' 未安装', 404);
  let manifest = null;
  try {
    manifest = JSON.parse(stripBom(await readFile(join(targetDir, '.minimax-plugin', 'plugin.json'), 'utf8')));
  } catch {
    manifest = null;
  }
  const manifestName = isPlainObject(manifest) && typeof manifest.name === 'string' ? manifest.name : null;
  const marker = manifestName === name ? await readMarker(targetDir, name) : null;
  if (!isPlainObject(manifest) || manifestName !== name || !marker) {
    throw new MarketplaceError('not-managed', '插件 ' + name + ' 不是由插件市场安装的，无法更新或卸载', 409);
  }
  let installedVersion = null;
  if (typeof manifest.version === 'string' && isSemver(manifest.version)) installedVersion = manifest.version;
  else if (isSemver(marker.version)) installedVersion = marker.version;
  return { targetDir, manifest, marker, installedVersion };
}

export async function uninstallPackage({ dataDir, pluginsDir, name }) {
  const { targetDir } = await resolveManagedTarget(pluginsDir, name);
  let trashedTo;
  try {
    trashedTo = await moveToTrash({ dataDir, name, targetDir });
  } catch (err) {
    if (err instanceof MarketplaceError) throw err;
    throw new MarketplaceError('uninstall-failed', '移动插件目录到回收站失败: ' + (err?.message ?? err), 400);
  }
  return { ok: true, name, trashedTo };
}

export async function updatePackage({ store, dataDir, pluginsDir, name, signal = null, settings = null }) {
  const { targetDir, marker, installedVersion } = await resolveManagedTarget(pluginsDir, name);
  const sourceId = marker.source?.sourceId ?? '';
  const sourceUrl = marker.source?.sourceUrl ?? '';
  const entryName = marker.source?.entryName || name;
  // 与 inspect 一致：源被停用/冲突禁用/父订阅停用时拒绝更新；被订阅覆盖的独立源读子源索引；
  // 旧 sourceId 已不存在（如独立源被订阅源取代）时按 marker.sourceUrl 回退匹配。
  const effective =
    typeof store.resolveEffectiveSource === 'function'
      ? await store.resolveEffectiveSource(sourceId, sourceUrl ? { sourceUrl } : {})
      : sourceId
        ? store.get(sourceId)
        : null;
  if (effective && !effective.enabled) {
    throw new MarketplaceError('source-disabled', '该源已停用，无法检查或更新', 400);
  }
  const effectiveId = effective?.id ?? sourceId;
  const source = effectiveId ? store.get(effectiveId) : null;
  const index = source ? await store.readIndex(effectiveId) : null;
  const plugin = index && isPlainObject(index.plugins) ? index.plugins[entryName] : null;
  if (!source || !index || !isPlainObject(plugin) || !isPlainObject(plugin.releases)) {
    throw new MarketplaceError('source-unavailable', '来源不可用：找不到插件 ' + name + ' 对应的源或条目，无法检查更新', 409);
  }
  const versions = sortVersionsDesc(Object.keys(plugin.releases));
  const latestVersion = versions[0] ?? null;
  if (!latestVersion) {
    throw new MarketplaceError('source-unavailable', '来源不可用：源条目没有可用版本，无法更新', 409);
  }
  if (!installedVersion) {
    throw new MarketplaceError('not-managed', '无法确定插件 ' + name + ' 的已安装版本，无法更新', 409);
  }
  if (compareSemver(latestVersion, installedVersion) <= 0) {
    return { ok: true, name, upToDate: true, version: installedVersion };
  }
  const release = plugin.releases[latestVersion];
  if (!isPlainObject(release)) {
    throw new MarketplaceError('source-unavailable', '来源不可用：版本 ' + latestVersion + ' 缺少发布信息', 409);
  }
  const archive = await ensureArchive({ dataDir, release, signal, version: latestVersion, settings });
  await mkdir(pluginsDir, { recursive: true });
  const stagingDir = await mkdtemp(join(pluginsDir, '.marketplace-staging-'));
  let trashedTo = null;
  try {
    await unpackAndValidate({
      archive: archive.buffer,
      dir: stagingDir,
      expectedName: name,
      layout: archive.layout,
    });
    const newMarker = buildMarker({
      name,
      version: latestVersion,
      installMode: 'direct',
      installedAt: new Date().toISOString(),
      sha256: archive.sha256,
      source: {
        sourceId: source.id,
        sourceName: index.sourceInfo?.name ?? marker.source?.sourceName ?? '',
        sourceUrl: source.url,
        entryName,
        version: latestVersion,
      },
    });
    await writeMarker(stagingDir, newMarker);
    trashedTo = await moveToTrash({ dataDir, name, targetDir });
    try {
      await renameWithRetry(stagingDir, targetDir);
    } catch (err) {
      try {
        await renameWithRetry(trashedTo, targetDir);
      } catch (rollbackErr) {
        throw new MarketplaceError(
          'update-failed',
          '替换插件目录失败且回滚失败: ' + (rollbackErr?.message ?? rollbackErr),
          400,
          { trashedTo },
        );
      }
      throw new MarketplaceError('update-failed', '替换插件目录失败，已回滚旧版本: ' + (err?.message ?? err), 400);
    }
    await maybeCleanDownloads({ dataDir, settings });
    return {
      ok: true,
      name,
      updated: true,
      fromVersion: installedVersion,
      toVersion: latestVersion,
      marker: newMarker,
    };
  } catch (err) {
    await rm(stagingDir, { recursive: true, force: true }).catch(() => {});
    if (err instanceof MarketplaceError) throw err;
    throw new MarketplaceError('update-failed', '更新失败: ' + (err?.message ?? err), 400);
  }
}
