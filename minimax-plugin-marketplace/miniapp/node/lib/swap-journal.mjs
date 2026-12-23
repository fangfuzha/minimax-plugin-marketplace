import { randomBytes } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
  BACKUP_ID_RE,
  inspectBackup,
  readBackupMeta,
  settleMutationBackup,
} from './backups.mjs';
import { MarketplaceError } from './errors.mjs';
import { readJsonFile } from './json-file.mjs';
import { logEvent } from './log-service.mjs';
import { isMarketOwned } from './ownership.mjs';
import { PLUGIN_NAME_RE } from './paths.mjs';

export const SWAP_RECORD_PREFIX = 'install-swap-';
export const SWAP_RECORD_FILENAME = 'record.json';
export const OLD_DIR_PREFIX = '.marketplace-old-';
export const STAGE_DIR_PREFIX = '.marketplace-staging-';
export const SWAP_SUFFIX_RE = /^[a-f0-9]{8}$/u;

const RECORD_DIR_RE = /^install-swap-(.+)$/u;
const STAGE_NAME_RE = /^\.marketplace-staging-[A-Za-z0-9._-]+$/u;

function isDirectoryName(value) {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value !== '.' &&
    value !== '..' &&
    !/[\\/\u0000]/u.test(value)
  );
}

/**
 * Stable filesystem identity of a directory, so a copied directory (or a copied
 * attestation) can never stand in for the original.
 */
export async function directoryIdentity(directory) {
  try {
    const stats = await lstat(directory, { bigint: true });
    if (!stats.isDirectory() || stats.ino === 0n) return null;
    return [stats.dev, stats.ino, stats.birthtimeNs, stats.mtimeNs].join(':');
  } catch (err) {
    if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') return null;
    throw err;
  }
}

export function randomSwapSuffix() {
  return randomBytes(4).toString('hex');
}

export function swapRecordPath(dataDir, pluginId) {
  return join(dataDir, SWAP_RECORD_PREFIX + pluginId);
}

export async function readSwapRecord(dataDir, pluginId) {
  return readJsonFile(join(swapRecordPath(dataDir, pluginId), SWAP_RECORD_FILENAME));
}

/**
 * Publish a complete swap record under a fixed name before the first rename.
 * The record is written to a temporary directory and renamed into place, so readers
 * never observe a partial record. An existing record means a conflicting mutation.
 */
export async function publishSwapRecord({ dataDir, pluginId, record }) {
  if (!PLUGIN_NAME_RE.test(pluginId)) throw new MarketplaceError('invalid-name', '插件名非法', 400);
  await mkdir(dataDir, { recursive: true });
  const recordDir = swapRecordPath(dataDir, pluginId);
  const temporaryDir = await mkdtemp(join(dataDir, '.install-swap-'));
  let published = false;
  try {
    await writeFile(join(temporaryDir, SWAP_RECORD_FILENAME), JSON.stringify(record), {
      encoding: 'utf8',
      mode: 0o600,
      flush: true,
    });
    try {
      await rename(temporaryDir, recordDir);
      published = true;
    } catch (err) {
      let occupied = false;
      try {
        occupied = (await lstat(recordDir)).isDirectory();
      } catch {
        occupied = false;
      }
      if (!occupied) throw err;
      throw new MarketplaceError('mutation-busy', '该插件仍有未完成的操作，请重启插件市场后再试', 409);
    }
  } finally {
    if (!published) await rm(temporaryDir, { recursive: true, force: true }).catch(() => {});
  }
  return recordDir;
}

export async function retireSwapRecord({ dataDir, pluginId }) {
  await rm(swapRecordPath(dataDir, pluginId), { recursive: true, force: true });
}

function processAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0 || pid > 0x7fffffff) return false;
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

function normalizeRecord(record) {
  if (record === null || typeof record !== 'object' || Array.isArray(record)) return null;
  const { pid, pluginsDir, suffix, backupId } = record;
  if (!Number.isInteger(pid) || pid <= 0) return null;
  if (typeof pluginsDir !== 'string' || !pluginsDir) return null;
  if (typeof suffix !== 'string' || !SWAP_SUFFIX_RE.test(suffix)) return null;
  if (typeof backupId !== 'string' || !BACKUP_ID_RE.test(backupId)) return null;
  const previous = typeof record.previous === 'string' && record.previous ? record.previous : null;
  let stage = null;
  if (record.stage !== null && record.stage !== undefined) {
    const name = record.stage?.name;
    const identity = record.stage?.identity;
    if (!isDirectoryName(name) || !STAGE_NAME_RE.test(name)) return null;
    if (identity !== null && typeof identity !== 'string') return null;
    stage = { name, identity: typeof identity === 'string' && identity ? identity : null };
  }
  return { pid, pluginsDir, previous, stage, suffix, backupId };
}

async function matchesOwned(dataDir, dir, identity, targetDir, pluginId) {
  if (typeof identity !== 'string' || identity.length === 0) return false;
  if ((await directoryIdentity(dir)) !== identity) return false;
  return isMarketOwned(dataDir, dir, targetDir, pluginId);
}

async function safeRemove(dirPath) {
  try {
    await rm(dirPath, { recursive: true, force: true });
    return true;
  } catch {
    return false;
  }
}

async function discardUncommittedBackup({ dataDir, pluginsDir, pluginId, backupId, mutationId }) {
  const meta = await readBackupMeta(dataDir, pluginId, backupId);
  if (meta === null || meta.mutationId !== mutationId || meta.mutationCommitted === true) return true;
  // Only discard a backup that is still provably a copy of this plugin; otherwise it stays protected.
  const backup = await inspectBackup({ dataDir, pluginsDir, pluginId, backupId, verifyFiles: true });
  if (!backup?.managed) return false;
  return settleMutationBackup({ dataDir, pluginId, backupId, mutationId, discard: true });
}

async function commitBackup({ dataDir, pluginId, backupId, mutationId }) {
  const meta = await readBackupMeta(dataDir, pluginId, backupId);
  if (meta === null || meta.mutationId !== mutationId) return false;
  return settleMutationBackup({ dataDir, pluginId, backupId, mutationId, discard: false });
}

async function recoverOne({ dataDir, pluginsDir, pluginId, record, logs = null }) {
  const targetDir = join(pluginsDir, pluginId);
  const stageDir = record.stage ? join(pluginsDir, record.stage.name) : null;
  const oldDir = join(pluginsDir, OLD_DIR_PREFIX + pluginId + '-' + record.suffix);

  const previousIsLive = await matchesOwned(dataDir, targetDir, record.previous, targetDir, pluginId);
  const stageIsIntact = stageDir !== null
    ? await matchesOwned(dataDir, stageDir, record.stage.identity, targetDir, pluginId)
    : false;
  const oldIsIntact = await matchesOwned(dataDir, oldDir, record.previous, targetDir, pluginId);
  const activationFinished = record.stage !== null
    ? await matchesOwned(dataDir, targetDir, record.stage.identity, targetDir, pluginId)
    : false;
  const targetExists = await directoryIdentity(targetDir) !== null;

  if (previousIsLive) {
    // 尚未替换：原目录仍在使用，丢弃未提交的备份副本与残留 staging。
    const discarded = await discardUncommittedBackup({
      dataDir,
      pluginsDir,
      pluginId,
      backupId: record.backupId,
      mutationId: record.suffix,
    });
    if (!discarded) return 'unverified';
    if (stageIsIntact) await safeRemove(stageDir);
    if (oldIsIntact) await safeRemove(oldDir);
    await retireSwapRecord({ dataDir, pluginId });
    await logEvent(logs, 'info', 'plugin', 'interrupted plugin change recovered', { name: pluginId, outcome: 'previous-kept' });
    return 'discarded';
  }

  if (activationFinished) {
    // 替换已完成：提交备份并清理旧目录。
    if (!(await commitBackup({ dataDir, pluginId, backupId: record.backupId, mutationId: record.suffix }))) return 'unverified';
    if (oldIsIntact && !(await safeRemove(oldDir))) return 'unverified';
    await retireSwapRecord({ dataDir, pluginId });
    await logEvent(logs, 'info', 'plugin', 'interrupted plugin change recovered', { name: pluginId, outcome: 'committed' });
    return 'committed';
  }

  if (record.stage === null && !targetExists && oldIsIntact) {
    // 卸载已完成：提交备份并清理旧目录。
    if (!(await commitBackup({ dataDir, pluginId, backupId: record.backupId, mutationId: record.suffix }))) return 'unverified';
    if (!(await safeRemove(oldDir))) return 'unverified';
    await retireSwapRecord({ dataDir, pluginId });
    await logEvent(logs, 'info', 'plugin', 'interrupted plugin change recovered', { name: pluginId, outcome: 'uninstalled' });
    return 'committed';
  }

  if (!targetExists && oldIsIntact && stageIsIntact) {
    // 崩溃发生在两次 rename 之间：把旧目录恢复为正式目录。
    await rename(oldDir, targetDir);
    await discardUncommittedBackup({ dataDir, pluginsDir, pluginId, backupId: record.backupId, mutationId: record.suffix });
    await safeRemove(stageDir);
    await retireSwapRecord({ dataDir, pluginId });
    await logEvent(logs, 'info', 'plugin', 'interrupted plugin change recovered', { name: pluginId, outcome: 'restored' });
    return 'restored';
  }

  // 无法确认结果：保留备份（保护中）与所有目录，等待人工处理。
  await logEvent(logs, 'warn', 'plugin', 'interrupted plugin change needs manual recovery', {
    name: pluginId,
    backupId: record.backupId,
  });
  return 'unverified';
}

/**
 * Recover crash-interrupted plugin replacements recorded under dataDir/install-swap-*.
 * Records owned by a live process, or for another plugins directory, are skipped.
 * A single failure never stops the others and nothing unproven is ever deleted.
 */
export async function recoverInterruptedSwaps({ dataDir, pluginsDir, logger = null, logs = null } = {}) {
  const summary = { scanned: 0, recovered: 0, committed: 0, discarded: 0, restored: 0, unverified: 0, skipped: 0 };
  let dirents;
  try {
    dirents = await readdir(dataDir, { withFileTypes: true });
  } catch {
    return summary;
  }
  const resolvedPluginsDir = resolve(pluginsDir);
  for (const dirent of dirents) {
    if (!dirent.isDirectory()) continue;
    const match = RECORD_DIR_RE.exec(dirent.name);
    if (!match) continue;
    const pluginId = match[1];
    if (!PLUGIN_NAME_RE.test(pluginId)) continue;
    summary.scanned += 1;
    const recordDir = join(dataDir, dirent.name);
    const raw = await readSwapRecord(dataDir, pluginId);
    if (raw === null) {
      // 记录清理后可能留下空目录；绝不删除无法识别的内容。
      await rm(recordDir, { recursive: false, force: false }).catch(() => {});
      summary.skipped += 1;
      continue;
    }
    if (processAlive(raw.pid)) {
      summary.skipped += 1;
      continue;
    }
    const record = normalizeRecord(raw);
    if (record === null || resolve(record.pluginsDir) !== resolvedPluginsDir) {
      summary.skipped += 1;
      continue;
    }
    try {
      const outcome = await recoverOne({ dataDir, pluginsDir: resolvedPluginsDir, pluginId, record, logs });
      if (outcome === 'committed') summary.committed += 1;
      else if (outcome === 'discarded') summary.discarded += 1;
      else if (outcome === 'restored') summary.restored += 1;
      else summary.unverified += 1;
      if (outcome !== 'unverified') summary.recovered += 1;
    } catch (err) {
      summary.unverified += 1;
      logger?.warn?.('marketplace.swap.recovery-failed', {
        name: pluginId,
        code: err?.code,
        message: String(err?.message ?? err).slice(0, 300),
      });
      await logEvent(logs, 'warn', 'plugin', 'interrupted plugin change recovery failed', {
        name: pluginId,
        code: typeof err?.code === 'string' ? err.code : 'recovery-failed',
      });
    }
  }
  return summary;
}
