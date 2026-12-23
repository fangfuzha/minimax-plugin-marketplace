import { randomBytes } from 'node:crypto';
import { cp, lstat, mkdir, readdir, readFile, rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { MarketplaceError } from './errors.mjs';
import { readJsonFile, writeJsonAtomic } from './json-file.mjs';
import { isMarketAttested, isMarketOwned } from './ownership.mjs';
import { PLUGIN_NAME_RE, isPlainObject, stripBom } from './paths.mjs';
import { isSemver } from './semver.mjs';

export const BACKUP_ROOT_NAME = 'backups';
export const BACKUP_PAYLOAD_DIR_NAME = 'payload';
export const BACKUP_META_FILENAME = 'meta.json';
export const BACKUP_ID_RE = /^[0-9]{8}T[0-9]{6}Z-[a-f0-9]{6}$/u;
export const DEFAULT_MAX_BACKUPS_PER_PLUGIN = 5;
export const MIN_BACKUPS_PER_PLUGIN = 1;
export const MAX_BACKUPS_PER_PLUGIN = 20;

const SKIPPED_DIRECTORY_NAMES = new Set(['node_modules']);
const FINDER_METADATA = '.DS_Store';
const MANIFEST_SEGMENTS = ['.minimax-plugin', 'plugin.json'];
const DEFAULT_VERSION = '0.0.0';

function compareText(left, right) {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

function readTextValue(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function padTwo(value) {
  return String(value).padStart(2, '0');
}

export function createBackupId(date = new Date()) {
  const stamp = [
    date.getUTCFullYear(),
    padTwo(date.getUTCMonth() + 1),
    padTwo(date.getUTCDate()),
    'T',
    padTwo(date.getUTCHours()),
    padTwo(date.getUTCMinutes()),
    padTwo(date.getUTCSeconds()),
    'Z',
  ].join('');
  return stamp + '-' + randomBytes(3).toString('hex');
}

function copyFilter(source) {
  const name = basename(source);
  return name !== FINDER_METADATA && !SKIPPED_DIRECTORY_NAMES.has(name);
}

async function lstatOrNull(targetPath) {
  try {
    return await lstat(targetPath);
  } catch (err) {
    if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') return null;
    throw err;
  }
}

async function readdirOrNull(targetPath) {
  try {
    return await readdir(targetPath);
  } catch (err) {
    if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') return null;
    throw err;
  }
}

async function readManifest(payloadDir) {
  try {
    const text = await readFile(join(payloadDir, ...MANIFEST_SEGMENTS), 'utf8');
    const parsed = JSON.parse(stripBom(text));
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export async function countBackupFiles(dir) {
  let total = 0;
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop();
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (SKIPPED_DIRECTORY_NAMES.has(entry.name)) continue;
        stack.push(join(current, entry.name));
      } else if (entry.isFile()) {
        total += 1;
      }
    }
  }
  return total;
}

export function backupDirPath(dataDir, pluginId, backupId) {
  return join(dataDir, BACKUP_ROOT_NAME, pluginId, backupId);
}

export async function readBackupMeta(dataDir, pluginId, backupId) {
  if (!PLUGIN_NAME_RE.test(pluginId) || !BACKUP_ID_RE.test(backupId)) return null;
  const meta = await readJsonFile(join(backupDirPath(dataDir, pluginId, backupId), BACKUP_META_FILENAME));
  return isPlainObject(meta) ? meta : null;
}

export function isBackupProtected(meta) {
  if (!isPlainObject(meta)) return false;
  return (
    (Object.hasOwn(meta, 'mutationId') || Object.hasOwn(meta, 'mutationCommitted')) &&
    (readTextValue(meta.mutationId) === null || meta.mutationCommitted !== true)
  );
}

export async function readActiveSwapBackupId(dataDir, pluginId) {
  if (!PLUGIN_NAME_RE.test(pluginId)) return null;
  const record = await readJsonFile(join(dataDir, 'install-swap-' + pluginId, 'record.json'));
  return isPlainObject(record) && typeof record.backupId === 'string' && BACKUP_ID_RE.test(record.backupId)
    ? record.backupId
    : null;
}

/**
 * Copy an installed plugin into dataDir/backups/<pluginId>/<backupId>/payload and write meta.json.
 * beforeCopy runs after the backup directory is reserved but before any payload is copied, so it
 * can publish a crash-recovery record before the first directory rename.
 */
export async function createBackup({
  dataDir,
  pluginsDir,
  pluginId,
  reason = 'update',
  version = DEFAULT_VERSION,
  maxBackupsPerPlugin = DEFAULT_MAX_BACKUPS_PER_PLUGIN,
  deferPruning = false,
  beforeCopy = null,
  mutationId = null,
} = {}) {
  if (!PLUGIN_NAME_RE.test(pluginId)) throw new MarketplaceError('invalid-name', '插件名非法', 400);
  const sourceDir = join(pluginsDir, pluginId);
  const sourceStats = await lstatOrNull(sourceDir);
  if (!sourceStats || !sourceStats.isDirectory() || sourceStats.isSymbolicLink()) {
    throw new MarketplaceError('not-installed', '插件 ' + pluginId + ' 未安装', 404);
  }

  const backupId = createBackupId();
  const backupDir = backupDirPath(dataDir, pluginId, backupId);
  const payloadDir = join(backupDir, BACKUP_PAYLOAD_DIR_NAME);
  await mkdir(join(dataDir, BACKUP_ROOT_NAME, pluginId), { recursive: true });
  await mkdir(backupDir);

  let meta;
  try {
    if (beforeCopy) await beforeCopy(backupId);
    await mkdir(payloadDir);
    await cp(sourceDir, payloadDir, { recursive: true, dereference: false, filter: copyFilter });
    meta = {
      pluginId,
      backupId,
      version: readTextValue(version) ?? DEFAULT_VERSION,
      reason: readTextValue(reason) ?? 'update',
      createdAt: new Date().toISOString(),
      fileCount: await countBackupFiles(payloadDir),
      ...(typeof mutationId === 'string' && mutationId ? { mutationId } : {}),
    };
    await writeJsonAtomic(join(backupDir, BACKUP_META_FILENAME), meta);
  } catch (err) {
    await rm(backupDir, { recursive: true, force: true }).catch(() => {});
    throw err;
  }
  if (!deferPruning) await pruneOldBackups({ dataDir, pluginsDir, pluginId, maxBackupsPerPlugin, preservedBackupId: backupId });
  return { ...meta, path: backupDir };
}

/**
 * Keep at most maxBackupsPerPlugin backups for a plugin. Protected backups (unfinished
 * mutation or referenced by an active swap record) and the preserved backup are never removed.
 * Pruning is best effort and never fails the mutation that produced the new backup.
 */
export async function pruneOldBackups({
  dataDir,
  pluginsDir = null,
  pluginId,
  maxBackupsPerPlugin = DEFAULT_MAX_BACKUPS_PER_PLUGIN,
  preservedBackupId = null,
  targetDir = null,
} = {}) {
  if (!PLUGIN_NAME_RE.test(pluginId)) return;
  const limit =
    Number.isInteger(maxBackupsPerPlugin) && maxBackupsPerPlugin >= 0
      ? maxBackupsPerPlugin
      : DEFAULT_MAX_BACKUPS_PER_PLUGIN;
  const pluginBackupRoot = join(dataDir, BACKUP_ROOT_NAME, pluginId);
  const entries = await readdirOrNull(pluginBackupRoot);
  if (entries === null) return;
  const activeSwapBackupId = await readActiveSwapBackupId(dataDir, pluginId);
  const resolvedTarget = targetDir ?? join(pluginsDir ?? '', pluginId);

  const dated = [];
  for (const backupId of entries) {
    if (!BACKUP_ID_RE.test(backupId)) continue;
    const backupDir = join(pluginBackupRoot, backupId);
    const payload = join(backupDir, BACKUP_PAYLOAD_DIR_NAME);
    if (targetDir !== null && !isMarketAttested(dataDir, payload, resolvedTarget, pluginId)) continue;
    const meta = await readJsonFile(join(backupDir, BACKUP_META_FILENAME));
    if (!isPlainObject(meta) || isBackupProtected(meta) || activeSwapBackupId === backupId) continue;
    const recorded = typeof meta.createdAt === 'string' ? Date.parse(meta.createdAt) : NaN;
    const byId = backupId.replace(/^(d{4})(d{2})(d{2})T(d{2})(d{2})(d{2})Z-.+$/u, '$1-$2-$3T$4:$5:$6Z');
    dated.push({ backupId, at: Number.isFinite(recorded) ? recorded : Date.parse(byId) });
  }
  dated.sort((left, right) => left.at - right.at || compareText(left.backupId, right.backupId));
  let overflow = dated.length - limit;
  if (overflow <= 0) return;
  for (const { backupId } of dated) {
    if (overflow <= 0) break;
    if (backupId === preservedBackupId) continue;
    try {
      await rm(join(pluginBackupRoot, backupId), { recursive: true, force: true });
      overflow -= 1;
    } catch {
      /* best effort: a locked backup must not fail the mutation */
    }
  }
}

/**
 * Commit or discard a mutation backup. The mutation id prevents a stale recovery record
 * from settling a different backup.
 */
export async function settleMutationBackup({ dataDir, pluginId, backupId, mutationId, discard = false } = {}) {
  if (!PLUGIN_NAME_RE.test(pluginId) || typeof backupId !== 'string' || !BACKUP_ID_RE.test(backupId) || typeof mutationId !== 'string') {
    return false;
  }
  const metaPath = join(backupDirPath(dataDir, pluginId, backupId), BACKUP_META_FILENAME);
  const meta = await readJsonFile(metaPath);
  if (!isPlainObject(meta) || meta.mutationId !== mutationId) return false;
  if (meta.mutationCommitted === true) return !discard;
  if (discard) {
    await deleteBackup({ dataDir, pluginId, backupId });
  } else {
    meta.mutationCommitted = true;
    await writeJsonAtomic(metaPath, meta);
  }
  return true;
}

function readRecordVersion(meta, manifest) {
  const stored = readTextValue(meta.version);
  const fromMeta = stored && stored !== DEFAULT_VERSION && isSemver(stored) ? stored : null;
  if (fromMeta) return fromMeta;
  const declared = readTextValue(manifest?.version);
  return declared && isSemver(declared) ? declared : null;
}

/**
 * Read one backup record. verifyFiles additionally re-hashes the payload (required before restore).
 * managed means the payload attestation still authenticates for pluginsDir/<pluginId>.
 */
export async function inspectBackup({
  dataDir,
  pluginsDir,
  pluginId,
  backupId,
  verifyFiles = false,
} = {}) {
  if (!PLUGIN_NAME_RE.test(pluginId) || typeof backupId !== 'string' || !BACKUP_ID_RE.test(backupId)) return null;
  const backupRoot = join(dataDir, BACKUP_ROOT_NAME);
  const pluginBackupRoot = join(backupRoot, pluginId);
  const backupDir = join(pluginBackupRoot, backupId);
  for (const dir of [backupRoot, pluginBackupRoot, backupDir]) {
    const info = await lstatOrNull(dir);
    if (!info || !info.isDirectory() || info.isSymbolicLink()) return null;
  }
  const metaInfo = await lstatOrNull(join(backupDir, BACKUP_META_FILENAME));
  if (!metaInfo || !metaInfo.isFile() || metaInfo.isSymbolicLink()) return null;
  const meta = await readJsonFile(join(backupDir, BACKUP_META_FILENAME));
  if (!isPlainObject(meta)) return null;
  const payload = join(backupDir, BACKUP_PAYLOAD_DIR_NAME);
  const payloadInfo = await lstatOrNull(payload);
  const hasPayload = payloadInfo !== null && payloadInfo.isDirectory() && !payloadInfo.isSymbolicLink();
  const manifest = hasPayload ? await readManifest(payload) : null;
  const version = readRecordVersion(meta, manifest);
  const matchesRecord =
    (!Object.hasOwn(meta, 'pluginId') || meta.pluginId === pluginId) &&
    (!Object.hasOwn(meta, 'backupId') || meta.backupId === backupId);
  const targetDir = join(pluginsDir, pluginId);
  const managed =
    hasPayload &&
    matchesRecord &&
    (verifyFiles
      ? isMarketOwned(dataDir, payload, targetDir, pluginId)
      : isMarketAttested(dataDir, payload, targetDir, pluginId));
  const activeSwapBackupId = await readActiveSwapBackupId(dataDir, pluginId);
  return {
    pluginId,
    name: pluginId,
    backupId,
    displayName: readTextValue(manifest?.displayName) ?? pluginId,
    version,
    versionKnown: version !== null,
    reason: readTextValue(meta.reason) ?? 'unknown',
    createdAt: readTextValue(meta.createdAt) ?? '',
    fileCount: Number.isInteger(meta.fileCount) && meta.fileCount >= 0 ? meta.fileCount : 0,
    path: backupDir,
    managed,
    protected: activeSwapBackupId === backupId || isBackupProtected(meta),
  };
}

export async function listBackups({ dataDir, pluginsDir } = {}) {
  const backupRoot = join(dataDir, BACKUP_ROOT_NAME);
  const rootInfo = await lstatOrNull(backupRoot);
  if (rootInfo === null) return [];
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) {
    throw new MarketplaceError('backup-unavailable', '备份目录不可用', 409);
  }
  const records = [];
  for (const pluginEntry of await readdir(backupRoot, { withFileTypes: true })) {
    if (!pluginEntry.isDirectory() || pluginEntry.name.startsWith('.')) continue;
    const pluginId = pluginEntry.name;
    if (!PLUGIN_NAME_RE.test(pluginId)) continue;
    let backupEntries;
    try {
      backupEntries = await readdir(join(backupRoot, pluginId), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const backupEntry of backupEntries) {
      if (!backupEntry.isDirectory()) continue;
      const record = await inspectBackup({ dataDir, pluginsDir, pluginId, backupId: backupEntry.name });
      if (record !== null) records.push(record);
    }
  }
  records.sort((left, right) => {
    const byDate = compareText(right.createdAt, left.createdAt);
    return byDate !== 0 ? byDate : compareText(right.backupId, left.backupId);
  });
  return records;
}

export async function deleteBackup({ dataDir, pluginId, backupId } = {}) {
  if (!PLUGIN_NAME_RE.test(pluginId)) throw new MarketplaceError('invalid-name', '插件名非法', 400);
  if (typeof backupId !== 'string' || !BACKUP_ID_RE.test(backupId)) {
    throw new MarketplaceError('invalid-request', '备份标识非法', 400);
  }
  await rm(backupDirPath(dataDir, pluginId, backupId), { recursive: true, force: true });
}
