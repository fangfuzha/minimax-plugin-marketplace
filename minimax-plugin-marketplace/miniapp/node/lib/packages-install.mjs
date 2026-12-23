import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { cp, lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import {
  BACKUP_ID_RE,
  createBackup,
  inspectBackup,
  pruneOldBackups,
  settleMutationBackup,
} from './backups.mjs';
import { MarketplaceError } from './errors.mjs';
import {
  declarationPermissionIds,
  permissionsMatchAudit,
  resolveVersionPermissions,
} from './index-permissions.mjs';
import { PREVIEW_DIR_PREFIX, PREVIEW_TTL_MS } from './install-previews.mjs';
import { buildMarker, readMarker, writeMarker } from './markers.mjs';
import { validateExtractedPackage } from './manifest.mjs';
import { readSettings } from './net.mjs';
import { computeOwnershipDigest, hasOwnershipAttestation, isMarketAttested, isMarketOwned, stampOwnership } from './ownership.mjs';
import { appendPendingAction } from './pending-actions.mjs';
import { auditMiniappPackage, ensureArchive, resolveRelease, sizeWarnings, unpackAndValidate } from './packages-inspect.mjs';
import { PLUGIN_NAME_RE, isPlainObject, stripBom } from './paths.mjs';
import { compareSemver, isSemver, sortVersionsDesc } from './semver.mjs';
import { clearDownloadsDir } from './storage.mjs';
import {
  OLD_DIR_PREFIX,
  STAGE_DIR_PREFIX,
  directoryIdentity,
  publishSwapRecord,
  randomSwapSuffix,
  retireSwapRecord,
} from './swap-journal.mjs';

const NOT_MANAGED_MESSAGE = '插件不是由插件市场安装的，无法更新或卸载';
const PREVIEW_INTENTS = new Set(['install', 'update', 'reinstall']);

function targetChanged() {
  return new MarketplaceError('target-changed', '目标插件已变化，请重新预览', 409);
}

function confirmationRequired(message = '预览已失效或不匹配，请重新预览') {
  return new MarketplaceError('confirmation-required', message, 409);
}

/** Public permission fields of an operation: the index declaration and whether the package matches it. */
function declaredPermissionFields(declaration, audit) {
  return {
    declaredPermissions: declarationPermissionIds(declaration),
    permissionsMatch: declaration === null ? null : permissionsMatchAudit(declaration, audit),
  };
}

/** Reject a package whose audited permissions differ from the declaration (undeclared always passes). */
function assertDeclarationMatches(declaration, audit) {
  if (declaration === null) return;
  if (!permissionsMatchAudit(declaration, audit.permissionsAudit)) {
    throw new MarketplaceError('permissions-mismatch', '索引声明的权限与实际包权限不一致，拒绝安装', 400);
  }
}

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

/* ------------------------------------------------------------------------------------------- */
/* Inbox (preview directory) install: unchanged legacy behaviour                                */
/* ------------------------------------------------------------------------------------------- */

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
  gitDownloader = null,
  ghDownloader = null,
}) {
  const selectedMode = mode === undefined || mode === null || mode === '' ? 'inbox' : mode;
  if (selectedMode !== 'inbox' && selectedMode !== 'direct') {
    throw new MarketplaceError('invalid-mode', '不支持的安装模式: ' + JSON.stringify(mode), 400);
  }
  if (selectedMode === 'direct') {
    throw confirmationRequired('直接安装需要先调用 /api/install/preview 并携带 previewToken');
  }
  const resolved = await resolveRelease(store, { sourceId, name, version });
  const targetDir = join(dataDir, 'inbox', name + '-' + resolved.version);
  const archive = await ensureArchive({
    dataDir,
    release: resolved.release,
    signal,
    version: resolved.version,
    settings,
    gitDownloader,
    ghDownloader,
  });
  const warnings = archive.kind === 'git' || archive.sizeComparable === false ? [] : sizeWarnings(resolved.release, archive.size);
  const parentDir = join(dataDir, 'inbox');
  await mkdir(parentDir, { recursive: true });
  const stagingDir = await mkdtemp(join(parentDir, '.marketplace-staging-'));
  try {
    const { report, fileCount } = await unpackAndValidate({
      archive,
      dir: stagingDir,
      expectedName: name,
    });
    const declaration = resolveVersionPermissions(resolved.plugin, resolved.release);
    let permissionFields = { declaredPermissions: null, permissionsMatch: null };
    if (declaration !== null) {
      const audit = await auditMiniappPackage({ dir: stagingDir, manifest: report.manifest });
      if (!audit.permissionsAudit.permissionsValid) {
        throw new MarketplaceError('invalid-permissions', 'MiniApp 权限声明畸形，拒绝安装', 400);
      }
      assertDeclarationMatches(declaration, audit);
      permissionFields = declaredPermissionFields(declaration, audit.permissionsAudit);
    }
    const marker = buildMarker({
      name,
      version: resolved.version,
      installMode: 'inbox',
      installedAt: new Date().toISOString(),
      sha256: archive.sha256,
      source: {
        sourceId: resolved.source.id,
        sourceName: resolved.sourceName,
        sourceUrl: resolved.source.url,
        entryName: name,
        version: resolved.version,
      },
      sourceCommit: archive.sourceCommit ?? null,
    });
    await writeMarker(stagingDir, marker);
    await rm(targetDir, { recursive: true, force: true });
    try {
      await rename(stagingDir, targetDir);
    } catch (err) {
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
      ...permissionFields,
      warnings: [...warnings, ...report.warnings],
      marker,
      inboxEntry: basename(targetDir),
      instructions:
        '已下载到预览目录：' +
        targetDir +
        '。可在 MiniMax Code 中使用该目录，或把它复制到 ' +
        pluginsDir +
        ' 后重新加载插件；也可以改用直接安装。',
    };
    await maybeCleanDownloads({ dataDir, settings });
    return result;
  } catch (err) {
    await rm(stagingDir, { recursive: true, force: true }).catch(() => {});
    throw err;
  } finally {
    if (typeof archive.cleanup === 'function') await archive.cleanup();
  }
}

/* ------------------------------------------------------------------------------------------- */
/* Filesystem helpers                                                                           */
/* ------------------------------------------------------------------------------------------- */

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

function copyFilter(source) {
  const name = basename(source);
  return name !== 'node_modules' && name !== '.DS_Store';
}

async function collectStageEntries(rootDir) {
  const entries = [];
  async function visit(dir, prefix) {
    const dirents = await readdir(dir, { withFileTypes: true });
    for (const entry of dirents) {
      const relative = prefix + entry.name;
      if (entry.isDirectory()) {
        entries.push({ path: relative, isDirectory: true });
        await visit(join(dir, entry.name), relative + '/');
      } else if (entry.isFile()) {
        entries.push({ path: relative, isDirectory: false });
      } else {
        throw new MarketplaceError('install-failed', '插件包包含符号链接或特殊文件', 400);
      }
    }
  }
  await visit(rootDir, '');
  return entries;
}

async function removeDirectory(dirPath) {
  try {
    await rm(dirPath, { recursive: true, force: true });
    return true;
  } catch {
    return false;
  }
}

function maxBackupsFrom(settings) {
  const value = settings?.get?.().maxBackupsPerPlugin;
  return Number.isInteger(value) ? value : undefined;
}

async function pruneAfterMutation({ dataDir, pluginsDir, name, backupId, settings }) {
  try {
    await pruneOldBackups({
      dataDir,
      pluginsDir,
      pluginId: name,
      maxBackupsPerPlugin: maxBackupsFrom(settings),
      preservedBackupId: backupId,
      targetDir: join(pluginsDir, name),
    });
  } catch {
    /* 清理是尽力而为，不影响变更结果 */
  }
}

/* ------------------------------------------------------------------------------------------- */
/* Target inspection                                                                            */
/* ------------------------------------------------------------------------------------------- */

async function inspectTarget({ dataDir, pluginsDir, name }) {
  const targetDir = join(pluginsDir, name);
  let info;
  try {
    info = await lstat(targetDir);
  } catch (err) {
    if (err?.code === 'ENOENT') {
      return {
        targetDir,
        exists: false,
        managed: false,
        attested: false,
        ownershipInvalid: false,
        installedVersion: null,
        manifest: null,
        marker: null,
      };
    }
    throw err;
  }
  if (!info.isDirectory() || info.isSymbolicLink()) {
    return {
      targetDir,
      exists: true,
      managed: false,
      attested: false,
      ownershipInvalid: false,
      installedVersion: null,
      manifest: null,
      marker: null,
    };
  }
  let manifest = null;
  try {
    manifest = JSON.parse(stripBom(await readFile(join(targetDir, '.minimax-plugin', 'plugin.json'), 'utf8')));
  } catch {
    manifest = null;
  }
  const manifestValid = isPlainObject(manifest) && typeof manifest.name === 'string' && manifest.name === name;
  const marker = manifestValid ? await readMarker(targetDir, name) : null;
  const attested = dataDir && manifestValid ? isMarketAttested(dataDir, targetDir, targetDir, name) : false;
  const owned = dataDir && attested ? isMarketOwned(dataDir, targetDir, targetDir, name) : false;
  let installedVersion = null;
  if (manifestValid && typeof manifest.version === 'string' && isSemver(manifest.version)) installedVersion = manifest.version;
  else if (isSemver(marker?.version)) installedVersion = marker.version;
  return {
    targetDir,
    exists: true,
    managed: manifestValid && (marker !== null || attested),
    attested,
    ownershipInvalid: attested && !owned,
    installedVersion,
    manifest: manifestValid ? manifest : null,
    marker,
  };
}

function computeIntent(target, stagedVersion) {
  if (!target.exists) return 'install';
  if (!isSemver(stagedVersion) || !isSemver(target.installedVersion)) throw targetChanged();
  const order = compareSemver(stagedVersion, target.installedVersion);
  if (order > 0) return 'update';
  if (order === 0) return 'reinstall';
  throw new MarketplaceError(
    'version-downgrade',
    '不能降级：预览版本 ' + stagedVersion + ' 低于已安装版本 ' + target.installedVersion,
    409,
  );
}

/* ------------------------------------------------------------------------------------------- */
/* Managed target resolution and crash-safe replacement                                        */
/* ------------------------------------------------------------------------------------------- */

async function resolveManagedTarget({ dataDir, pluginsDir, name }) {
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
  if (!isPlainObject(manifest) || manifestName !== name) {
    throw new MarketplaceError('not-managed', '插件 ' + name + ' ' + NOT_MANAGED_MESSAGE, 409);
  }
  const marker = await readMarker(targetDir, name);
  if (dataDir) {
    if (await hasOwnershipAttestation(targetDir)) {
      if (!(await isMarketOwned(dataDir, targetDir, targetDir, name))) {
        throw new MarketplaceError('not-managed', '插件 ' + name + ' ' + NOT_MANAGED_MESSAGE, 409);
      }
    } else if (marker) {
      try {
        await stampOwnership(dataDir, targetDir, targetDir, name);
      } catch {
        throw new MarketplaceError('not-managed', '插件 ' + name + ' ' + NOT_MANAGED_MESSAGE, 409);
      }
    } else {
      throw new MarketplaceError('not-managed', '插件 ' + name + ' ' + NOT_MANAGED_MESSAGE, 409);
    }
  } else if (!marker) {
    throw new MarketplaceError('not-managed', '插件 ' + name + ' ' + NOT_MANAGED_MESSAGE, 409);
  }
  let installedVersion = null;
  if (typeof manifest.version === 'string' && isSemver(manifest.version)) installedVersion = manifest.version;
  else if (isSemver(marker?.version)) installedVersion = marker.version;
  return { targetDir, manifest, marker, installedVersion };
}

/**
 * Crash-safe replacement shared by update, rollback, uninstall and preview application.
 * The backup publishes a swap record before the first rename; the record is only retired
 * after the backup is committed and the old directory is gone.
 */
async function replaceInstalledPlugin({
  dataDir,
  pluginsDir,
  name,
  stageDir = null,
  reason,
  version,
  settings = null,
}) {
  const targetDir = join(pluginsDir, name);
  const previous = await directoryIdentity(targetDir);
  if (previous === null) throw new MarketplaceError('not-installed', '插件 ' + name + ' 未安装', 404);
  if (!(await isMarketOwned(dataDir, targetDir, targetDir, name))) {
    throw new MarketplaceError('not-managed', '插件 ' + name + ' ' + NOT_MANAGED_MESSAGE, 409);
  }
  const stage = stageDir ? { name: basename(stageDir), identity: await directoryIdentity(stageDir) } : null;
  const suffix = randomSwapSuffix();
  const oldDir = join(pluginsDir, OLD_DIR_PREFIX + name + '-' + suffix);
  if (existsSync(oldDir)) {
    throw new MarketplaceError('mutation-busy', '该插件仍有未完成的操作，请重启插件市场后再试', 409);
  }

  const backup = await createBackup({
    dataDir,
    pluginsDir,
    pluginId: name,
    reason,
    version,
    maxBackupsPerPlugin: maxBackupsFrom(settings),
    deferPruning: true,
    mutationId: suffix,
    beforeCopy: async (backupId) => {
      await publishSwapRecord({
        dataDir,
        pluginId: name,
        record: { pid: process.pid, pluginsDir, previous, stage, suffix, backupId },
      });
    },
  });

  const discardUncommitted = async () => {
    try {
      await settleMutationBackup({ dataDir, pluginId: name, backupId: backup.backupId, mutationId: suffix, discard: true });
    } catch {
      /* keep the record for recovery when the backup cannot be discarded */
    }
    await retireSwapRecord({ dataDir, pluginId: name }).catch(() => {});
  };

  try {
    if ((await directoryIdentity(targetDir)) !== previous || existsSync(oldDir)) {
      throw new Error('插件目录在备份期间发生变化');
    }
    if (!(await isMarketOwned(dataDir, targetDir, targetDir, name))) {
      throw new MarketplaceError('not-managed', '插件 ' + name + ' ' + NOT_MANAGED_MESSAGE, 409);
    }
    await renameWithRetry(targetDir, oldDir);
  } catch (err) {
    await discardUncommitted();
    if (err instanceof MarketplaceError) throw err;
    throw new MarketplaceError(
      reason === 'uninstall' ? 'uninstall-failed' : 'update-failed',
      '准备替换插件目录失败: ' + (err?.message ?? err),
      400,
    );
  }

  if (stageDir) {
    try {
      if (stage.identity !== null && (await directoryIdentity(stageDir)) !== stage.identity) {
        throw new Error('暂存目录在替换期间发生变化');
      }
      if (!(await isMarketOwned(dataDir, stageDir, targetDir, name))) {
        throw new MarketplaceError('not-managed', '暂存插件包归属校验失败', 409);
      }
      if (existsSync(targetDir)) throw new Error('安装位置已被占用');
      await renameWithRetry(stageDir, targetDir);
    } catch (err) {
      let restored = false;
      try {
        if (!existsSync(targetDir) && (await directoryIdentity(oldDir)) === previous) {
          await renameWithRetry(oldDir, targetDir);
          restored = true;
        }
      } catch {
        restored = false;
      }
      if (restored) {
        await discardUncommitted();
        if (err instanceof MarketplaceError) throw err;
        throw new MarketplaceError('update-failed', '激活新版本失败，已回滚旧版本: ' + (err?.message ?? err), 400);
      }
      throw new MarketplaceError('update-failed', '激活新版本失败且无法自动回滚: ' + (err?.message ?? err), 400, {
        backupId: backup.backupId,
      });
    }
  }

  let committed = false;
  try {
    committed = await settleMutationBackup({
      dataDir,
      pluginId: name,
      backupId: backup.backupId,
      mutationId: suffix,
      discard: false,
    });
  } catch {
    committed = false;
  }
  const removedOld = await removeDirectory(oldDir);
  if (committed && removedOld) await retireSwapRecord({ dataDir, pluginId: name }).catch(() => {});
  await pruneAfterMutation({ dataDir, pluginsDir, name, backupId: backup.backupId, settings });
  return backup;
}

/* ------------------------------------------------------------------------------------------- */
/* Update source resolution                                                                     */
/* ------------------------------------------------------------------------------------------- */

async function resolveUpdateCandidate({ store, dataDir, pluginsDir, name }) {
  const target = await inspectTarget({ dataDir, pluginsDir, name });
  if (!target.exists) throw new MarketplaceError('not-installed', '插件 ' + name + ' 未安装', 404);
  if (!target.managed || !target.manifest) {
    throw new MarketplaceError('not-managed', '插件 ' + name + ' ' + NOT_MANAGED_MESSAGE, 409);
  }
  if (target.ownershipInvalid) {
    throw new MarketplaceError('not-managed', '插件 ' + name + ' ' + NOT_MANAGED_MESSAGE, 409);
  }
  if (!target.marker) throw new MarketplaceError('not-managed', '插件 ' + name + ' ' + NOT_MANAGED_MESSAGE, 409);
  if (!target.installedVersion) {
    throw new MarketplaceError('target-changed', '无法确定插件 ' + name + ' 的已安装版本，请刷新后重试', 409);
  }
  const marker = target.marker;
  const sourceId = marker.source?.sourceId ?? '';
  const sourceUrl = marker.source?.sourceUrl ?? '';
  const entryName = marker.source?.entryName || name;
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
  const release = plugin.releases[latestVersion];
  if (!isPlainObject(release)) {
    throw new MarketplaceError('source-unavailable', '来源不可用：版本 ' + latestVersion + ' 缺少发布信息', 409);
  }
  return {
    target,
    source,
    sourceName: index.sourceInfo?.name ?? marker.source?.sourceName ?? '',
    plugin,
    entryName,
    latestVersion,
    release,
  };
}

/* ------------------------------------------------------------------------------------------- */
/* Preview preparation                                                                          */
/* ------------------------------------------------------------------------------------------- */

async function preparePreviewRecord({
  store,
  dataDir,
  pluginsDir,
  settings = null,
  coordination,
  previews = null,
  register = true,
  sourceId,
  name,
  version,
  signal = null,
  resolvedOverride = null,
  gitDownloader = null,
  ghDownloader = null,
}) {
  if (typeof name !== 'string' || !PLUGIN_NAME_RE.test(name)) {
    throw new MarketplaceError('invalid-name', '插件名非法', 400);
  }
  return coordination.prepare(async () => {
    const baseline = await coordination.read(async () => ({
      sourceRevision: coordination.sourceRevision(),
      targetRevision: coordination.targetRevision(pluginsDir, name),
      targetEpoch: coordination.targetEpoch(pluginsDir, name),
      target: await inspectTarget({ dataDir, pluginsDir, name }),
    }));
    if (baseline.target.exists) {
      if (!baseline.target.managed) throw await alreadyInstalledError(join(pluginsDir, name), name);
      if (baseline.target.ownershipInvalid) {
        throw new MarketplaceError('not-managed', '插件 ' + name + ' ' + NOT_MANAGED_MESSAGE, 409);
      }
      if (!baseline.target.installedVersion) throw targetChanged();
    }

    const resolved = resolvedOverride ?? (await resolveRelease(store, { sourceId, name, version }));
    const archive = await ensureArchive({
      dataDir,
      release: resolved.release,
      signal,
      version: resolved.version,
      settings,
      gitDownloader,
    ghDownloader,
    });
    const warnings = archive.kind === 'git' || archive.sizeComparable === false ? [] : sizeWarnings(resolved.release, archive.size);
    await mkdir(dataDir, { recursive: true });
    const previewDir = await mkdtemp(join(dataDir, PREVIEW_DIR_PREFIX + process.pid + '-'));
    let kept = false;
    try {
      const { report, fileCount } = await unpackAndValidate({
        archive,
        dir: previewDir,
        expectedName: name,
      });
      const audit = await auditMiniappPackage({ dir: previewDir, manifest: report.manifest });
      if (!audit.permissionsAudit.permissionsValid) {
        throw new MarketplaceError('invalid-permissions', 'MiniApp 权限声明畸形，拒绝安装', 400);
      }
      const declaration = resolveVersionPermissions(resolved.plugin, resolved.release);
      assertDeclarationMatches(declaration, audit);
      const stagedVersion = report.manifest.version;
      const digest = computeOwnershipDigest(previewDir);
      const intent = computeIntent(baseline.target, stagedVersion);
      return await coordination.read(async () => {
        coordination.assertSource(baseline.sourceRevision);
        if (coordination.targetRevision(pluginsDir, name) !== baseline.targetRevision) throw targetChanged();
        if (coordination.targetEpoch(pluginsDir, name) !== baseline.targetEpoch) throw targetChanged();
        const current = await inspectTarget({ dataDir, pluginsDir, name });
        if (current.exists !== baseline.target.exists || current.installedVersion !== baseline.target.installedVersion) {
          throw targetChanged();
        }
        const actualIntent = computeIntent(current, stagedVersion);
        if (actualIntent !== intent) throw targetChanged();
        const record = {
          previewToken: randomBytes(32).toString('hex'),
          pluginId: name,
          stageDir: previewDir,
          digest,
          sourceId: resolved.source.id,
          sourceName: resolved.sourceName,
          sourceUrl: resolved.source.url,
          entryName: name,
          version: stagedVersion,
          archiveSha256: archive.sha256,
          archiveSize: archive.size,
          fileCount,
          pluginsDir,
          sourceRevision: baseline.sourceRevision,
          targetRevision: baseline.targetRevision,
          targetEpoch: baseline.targetEpoch,
          intent: actualIntent,
          expires: Date.now() + PREVIEW_TTL_MS,
          manifest: report.manifest,
          permissions: report.permissions,
          warnings: [...warnings, ...report.warnings],
          permissionsAudit: audit.permissionsAudit,
          minHostVersion: audit.minHostVersion,
          permissionsDeclaration: declaration,
          ...declaredPermissionFields(declaration, audit.permissionsAudit),
          sourceCommit: archive.sourceCommit ?? null,
          installedVersion: baseline.target.installedVersion,
        };
        if (register) {
          if (!previews) throw new MarketplaceError('internal-error', '预览管理器不可用', 500);
          await previews.set(record);
        }
        kept = true;
        return record;
      });
    } finally {
      if (typeof archive.cleanup === 'function') await archive.cleanup();
      if (!kept) await rm(previewDir, { recursive: true, force: true }).catch(() => {});
    }
  });
}

function previewResponse(record) {
  return {
    ok: true,
    previewToken: record.previewToken,
    sourceId: record.sourceId,
    name: record.pluginId,
    version: record.version,
    intent: record.intent,
    installedVersion: record.installedVersion ?? null,
    archiveSha256: record.archiveSha256,
    size: record.archiveSize,
    fileCount: record.fileCount,
    manifest: record.manifest,
    permissions: record.permissions,
    permissionsAudit: record.permissionsAudit,
    declaredPermissions: record.declaredPermissions ?? null,
    permissionsMatch: record.permissionsMatch ?? null,
    warnings: record.warnings,
    minHostVersion: record.minHostVersion ?? null,
    sourceCommit: record.sourceCommit ?? null,
    targetRevision: record.targetRevision,
    sourceRevision: record.sourceRevision,
    expiresAt: new Date(record.expires).toISOString(),
  };
}

export async function previewInstallPackage({
  store,
  dataDir,
  pluginsDir,
  settings = null,
  coordination,
  previews,
  sourceId,
  name,
  version,
  signal = null,
  gitDownloader = null,
  ghDownloader = null,
}) {
  if (typeof sourceId !== 'string' || !sourceId) throw new MarketplaceError('invalid-request', '缺少 sourceId', 400);
  if (typeof name !== 'string' || !name) throw new MarketplaceError('invalid-request', '缺少 name', 400);
  const record = await preparePreviewRecord({
    store,
    dataDir,
    pluginsDir,
    settings,
    coordination,
    previews,
    sourceId,
    name,
    version,
    signal,
    gitDownloader,
    ghDownloader,
  });
  return previewResponse(record);
}

export async function previewUpdatePackage({
  store,
  dataDir,
  pluginsDir,
  settings = null,
  coordination,
  previews,
  name,
  signal = null,
  gitDownloader = null,
  ghDownloader = null,
}) {
  if (typeof name !== 'string' || !name) throw new MarketplaceError('invalid-request', '缺少 name', 400);
  const candidate = await resolveUpdateCandidate({ store, dataDir, pluginsDir, name });
  if (compareSemver(candidate.latestVersion, candidate.target.installedVersion) <= 0) {
    return { ok: true, upToDate: true, name, version: candidate.target.installedVersion };
  }
  const record = await preparePreviewRecord({
    store,
    dataDir,
    pluginsDir,
    settings,
    coordination,
    previews,
    name,
    signal,
    gitDownloader,
    ghDownloader,
    resolvedOverride: {
      source: candidate.source,
      sourceName: candidate.sourceName,
      plugin: candidate.plugin,
      version: candidate.latestVersion,
      release: candidate.release,
    },
  });
  return previewResponse(record);
}

/* ------------------------------------------------------------------------------------------- */
/* Applying a preview                                                                           */
/* ------------------------------------------------------------------------------------------- */

async function applyPreviewRecord({ preview, dataDir, pluginsDir, settings = null, coordination }) {
  const name = preview.pluginId;
  if (!PLUGIN_NAME_RE.test(name)) throw new MarketplaceError('invalid-name', '插件名非法', 400);
  const targetDir = join(pluginsDir, name);
  let stageDir = null;
  try {
    coordination.assertSource(preview.sourceRevision);
    if (preview.pluginsDir !== pluginsDir) throw targetChanged();
    if (coordination.targetRevision(pluginsDir, name) !== preview.targetRevision) throw targetChanged();
    if (coordination.targetEpoch(pluginsDir, name) !== preview.targetEpoch) throw targetChanged();

    // 预览目录必须仍然可用且内容未变。
    let validated;
    try {
      const entries = await collectStageEntries(preview.stageDir);
      validated = await validateExtractedPackage({ rootDir: preview.stageDir, entries, expectedName: name });
    } catch {
      throw confirmationRequired('预览包已失效，请重新预览');
    }
    if (validated.manifest.version !== preview.version) {
      throw confirmationRequired('预览包版本已变化，请重新预览');
    }
    if (computeOwnershipDigest(preview.stageDir) !== preview.digest) {
      throw confirmationRequired('预览包内容已变化，请重新预览');
    }
    const audit = await auditMiniappPackage({ dir: preview.stageDir, manifest: validated.manifest });
    if (!audit.permissionsAudit.permissionsValid) {
      throw new MarketplaceError('invalid-permissions', 'MiniApp 权限声明畸形，拒绝安装', 400);
    }
    // Re-check the declaration bound to the preview against the staging content before applying.
    const declaration = preview.permissionsDeclaration === undefined ? null : preview.permissionsDeclaration;
    assertDeclarationMatches(declaration, audit);
    const permissionFields = declaredPermissionFields(declaration, audit.permissionsAudit);

    const current = await inspectTarget({ dataDir, pluginsDir, name });
    if (current.ownershipInvalid) throw targetChanged();
    const intent = computeIntent(current, preview.version);
    if (intent !== preview.intent) throw targetChanged();

    // 旧标识安装：在写锁内补写归属见证后再替换。
    if (current.exists && !current.attested) {
      await stampOwnership(dataDir, targetDir, targetDir, name);
    }

    await mkdir(pluginsDir, { recursive: true });
    stageDir = await mkdtemp(join(pluginsDir, STAGE_DIR_PREFIX));
    await cp(preview.stageDir, stageDir, { recursive: true, dereference: false, filter: copyFilter });
    if (computeOwnershipDigest(stageDir) !== preview.digest) {
      throw confirmationRequired('预览包内容已变化，请重新预览');
    }
    const marker = buildMarker({
      name,
      version: preview.version,
      installMode: 'direct',
      installedAt: new Date().toISOString(),
      sha256: preview.archiveSha256,
      source: {
        sourceId: preview.sourceId,
        sourceName: preview.sourceName,
        sourceUrl: preview.sourceUrl,
        entryName: preview.entryName,
        version: preview.version,
      },
      sourceCommit: preview.sourceCommit ?? null,
    });
    await writeMarker(stageDir, marker);
    await stampOwnership(dataDir, stageDir, targetDir, name);

    const action = preview.intent === 'install' ? 'installed' : preview.intent === 'update' ? 'updated' : 'reinstalled';
    let backupId = null;
    if (preview.intent === 'install') {
      if (existsSync(targetDir)) throw targetChanged();
      try {
        await renameWithRetry(stageDir, targetDir);
        stageDir = null;
      } catch (err) {
        throw new MarketplaceError('install-failed', '写入目标目录失败: ' + (err?.message ?? err), 400);
      }
      coordination.changed(pluginsDir, name);
    } else {
      const backup = await replaceInstalledPlugin({
        dataDir,
        pluginsDir,
        name,
        stageDir,
        reason: preview.intent,
        version: current.installedVersion,
        settings,
      });
      stageDir = null;
      backupId = backup.backupId;
      coordination.changed(pluginsDir, name);
    }
    await appendPendingAction(dataDir, { type: action, name, version: preview.version });
    await maybeCleanDownloads({ dataDir, settings });
    return {
      ok: true,
      mode: 'direct',
      action,
      path: targetDir,
      name,
      version: preview.version,
      archiveSha256: preview.archiveSha256,
      size: preview.archiveSize,
      fileCount: preview.fileCount,
      manifest: { ...validated.manifest, permissionsAudit: audit.permissionsAudit, minHostVersion: audit.minHostVersion },
      permissions: preview.permissions,
      permissionsAudit: audit.permissionsAudit,
      minHostVersion: audit.minHostVersion,
      ...permissionFields,
      sourceCommit: preview.sourceCommit ?? null,
      warnings: preview.warnings,
      marker,
      backupId,
      targetRevision: coordination.targetRevision(pluginsDir, name),
      sourceRevision: coordination.sourceRevision(),
    };
  } finally {
    await rm(preview.stageDir, { recursive: true, force: true }).catch(() => {});
    if (stageDir) await rm(stageDir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function applyInstallPackage({
  dataDir,
  pluginsDir,
  settings = null,
  coordination,
  previews,
  previewToken,
  confirm,
}) {
  const pending = previews.peek();
  if (pending && pending.previewToken === previewToken && confirm !== pending.pluginId) {
    throw new MarketplaceError('confirm-required', '直接安装需要 confirm 字段与插件名完全一致', 400);
  }
  return coordination.write(async () => {
    const preview = await previews.take(previewToken);
    if (!preview) throw confirmationRequired();
    if (confirm !== preview.pluginId) {
      // token 已消费：确认失败也不能留下预览目录。
      await rm(preview.stageDir, { recursive: true, force: true }).catch(() => {});
      throw new MarketplaceError('confirm-required', '直接安装需要 confirm 字段与插件名完全一致', 400);
    }
    return applyPreviewRecord({ preview, dataDir, pluginsDir, settings, coordination });
  });
}

export async function applyUpdatePackage({
  dataDir,
  pluginsDir,
  settings = null,
  coordination,
  previews,
  name,
  previewToken,
}) {
  if (typeof name !== 'string' || !name) throw new MarketplaceError('invalid-request', '缺少 name', 400);
  return coordination.write(async () => {
    const preview = await previews.take(previewToken, name);
    if (!preview) throw confirmationRequired();
    const result = await applyPreviewRecord({ preview, dataDir, pluginsDir, settings, coordination });
    return {
      ...result,
      updated: true,
      fromVersion: preview.installedVersion,
      toVersion: preview.version,
    };
  });
}

/**
 * Internal automatic update used by the sync service: prepare and apply in one call,
 * with the same binding checks, backup, swap and pending action as the HTTP flow.
 */
export async function autoUpdatePackage({
  store,
  dataDir,
  pluginsDir,
  settings = null,
  coordination,
  name,
  signal = null,
  gitDownloader = null,
  ghDownloader = null,
}) {
  const candidate = await resolveUpdateCandidate({ store, dataDir, pluginsDir, name });
  if (compareSemver(candidate.latestVersion, candidate.target.installedVersion) <= 0) {
    return { ok: true, name, upToDate: true, version: candidate.target.installedVersion };
  }
  const preview = await preparePreviewRecord({
    store,
    dataDir,
    pluginsDir,
    settings,
    coordination,
    register: false,
    name,
    signal,
    gitDownloader,
    ghDownloader,
    resolvedOverride: {
      source: candidate.source,
      sourceName: candidate.sourceName,
      plugin: candidate.plugin,
      version: candidate.latestVersion,
      release: candidate.release,
    },
  });
  return coordination.write(async () => {
    const result = await applyPreviewRecord({ preview, dataDir, pluginsDir, settings, coordination });
    return {
      ...result,
      updated: true,
      fromVersion: candidate.target.installedVersion,
      toVersion: preview.version,
    };
  });
}

/* ------------------------------------------------------------------------------------------- */
/* Uninstall and rollback                                                                      */
/* ------------------------------------------------------------------------------------------- */

export async function uninstallPackage({ dataDir, pluginsDir, name, settings = null }) {
  const { installedVersion, marker } = await resolveManagedTarget({ dataDir, pluginsDir, name });
  const backup = await replaceInstalledPlugin({
    dataDir,
    pluginsDir,
    name,
    reason: 'uninstall',
    version: installedVersion ?? marker?.version ?? '0.0.0',
    settings,
  });
  await appendPendingAction(dataDir, {
    type: 'uninstalled',
    name,
    version: installedVersion ?? marker?.version ?? null,
  });
  return { ok: true, name, backupId: backup.backupId, removed: true };
}

/**
 * Restore a stored backup. The current installation (if any) is backed up first with
 * reason "rollback", so the restore itself can be undone.
 */
export async function rollbackPackage({ dataDir, pluginsDir, name, backupId, settings = null }) {
  if (typeof name !== 'string' || !PLUGIN_NAME_RE.test(name)) {
    throw new MarketplaceError('invalid-name', '插件名非法', 400);
  }
  if (typeof backupId !== 'string' || !BACKUP_ID_RE.test(backupId)) {
    throw new MarketplaceError('invalid-request', '备份标识非法', 400);
  }
  const record = await inspectBackup({ dataDir, pluginsDir, pluginId: name, backupId, verifyFiles: true });
  if (record === null) throw new MarketplaceError('backup-not-found', '备份不存在', 404);
  if (!record.managed) throw new MarketplaceError('not-managed', '该备份不是由插件市场创建的，无法恢复', 409);

  const targetDir = join(pluginsDir, name);
  const targetExists = existsSync(targetDir);
  if (targetExists) await resolveManagedTarget({ dataDir, pluginsDir, name });

  await mkdir(pluginsDir, { recursive: true });
  const stageDir = await mkdtemp(join(pluginsDir, STAGE_DIR_PREFIX));
  try {
    await cp(join(record.path, 'payload'), stageDir, {
      recursive: true,
      dereference: false,
      filter: copyFilter,
    });
    await rm(join(stageDir, '.minimax-plugin-marketplace.attestation'), { force: true });
    const entries = await collectStageEntries(stageDir);
    const validated = await validateExtractedPackage({ rootDir: stageDir, entries, expectedName: name });
    await stampOwnership(dataDir, stageDir, targetDir, name);

    let safetyBackupId = null;
    if (targetExists) {
      const currentVersion = (await resolveManagedTarget({ dataDir, pluginsDir, name })).installedVersion;
      const safety = await replaceInstalledPlugin({
        dataDir,
        pluginsDir,
        name,
        stageDir,
        reason: 'rollback',
        version: currentVersion ?? undefined,
        settings,
      });
      safetyBackupId = safety.backupId;
    } else {
      try {
        await renameWithRetry(stageDir, targetDir);
      } catch (err) {
        throw new MarketplaceError('update-failed', '恢复备份失败: ' + (err?.message ?? err), 400);
      }
    }
    await appendPendingAction(dataDir, {
      type: 'rolled-back',
      name,
      version: validated.manifest.version,
    });
    return {
      ok: true,
      name,
      restored: true,
      backupId,
      restoredVersion: validated.manifest.version,
      safetyBackupId,
    };
  } finally {
    await rm(stageDir, { recursive: true, force: true }).catch(() => {});
  }
}
