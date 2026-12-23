import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { logEvent } from './log-service.mjs';

export const PREVIEW_TTL_MS = 5 * 60 * 1000;
export const PREVIEW_DIR_PREFIX = 'install-preview-';
// install-preview-<pid>-<6 位随机字母数字>
export const PREVIEW_DIR_RE = /^install-preview-([1-9][0-9]{0,9})-[A-Za-z0-9]{6}$/u;

async function removeStage(stageDir) {
  if (typeof stageDir !== 'string' || !stageDir) return;
  await rm(stageDir, { recursive: true, force: true }).catch(() => {});
}

function processAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0 || pid > 0x7fffffff) return false;
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // 只有 ESRCH 才证明进程已退出；EPERM/未知状态一律视为存活。
    return err?.code !== 'ESRCH';
  }
}

/**
 * Holds at most one pending install preview. Creating a new preview retires and removes the
 * previous stage directory; the token is single use and expires after PREVIEW_TTL_MS.
 */
export function createPreviewStore({
  dataDir,
  ttlMs = PREVIEW_TTL_MS,
  now = () => Date.now(),
  timers = { setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms), clearTimeout: (id) => globalThis.clearTimeout(id) },
} = {}) {
  let current = null;

  function clearTimer(preview) {
    if (preview?.timer === undefined || preview?.timer === null) return;
    try {
      timers.clearTimeout(preview.timer);
    } catch {
      /* ignore */
    }
  }

  async function set(record) {
    const previous = current;
    current = null;
    if (previous) {
      clearTimer(previous);
      await removeStage(previous.stageDir);
    }
    const expires = typeof record.expires === 'number' ? record.expires : now() + ttlMs;
    const timer = timers.setTimeout(() => {
      if (current?.previewToken !== record.previewToken) return;
      const expired = current;
      current = null;
      void removeStage(expired.stageDir);
    }, Math.max(0, expires - now()));
    timer?.unref?.();
    current = { ...record, expires, timer };
    return current;
  }

  function peek() {
    return current;
  }

  async function take(previewToken, pluginId = null) {
    const preview = current;
    if (!preview) return null;
    if (preview.previewToken !== previewToken) return null;
    if (pluginId !== null && preview.pluginId !== pluginId) return null;
    if (preview.expires <= now()) {
      current = null;
      clearTimer(preview);
      await removeStage(preview.stageDir);
      return null;
    }
    current = null;
    clearTimer(preview);
    return preview;
  }

  async function dispose() {
    const preview = current;
    current = null;
    if (!preview) return;
    clearTimer(preview);
    await removeStage(preview.stageDir);
  }

  return { set, peek, take, dispose };
}

/**
 * Remove abandoned preview directories left by dead processes. Live (or unknown) pids are kept.
 */
export async function cleanupAbandonedPreviews({ dataDir, logs = null, logger = null } = {}) {
  let entries;
  try {
    entries = await readdir(dataDir, { withFileTypes: true });
  } catch {
    return { removed: 0, kept: 0 };
  }
  let removed = 0;
  let kept = 0;
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const match = PREVIEW_DIR_RE.exec(entry.name);
    if (!match) continue;
    if (processAlive(Number(match[1]))) {
      kept += 1;
      continue;
    }
    try {
      await rm(join(dataDir, entry.name), { recursive: true, force: true });
      removed += 1;
    } catch (err) {
      logger?.warn?.('marketplace.preview.cleanup-failed', {
        name: entry.name,
        message: String(err?.message ?? err).slice(0, 200),
      });
    }
  }
  if (removed > 0) {
    await logEvent(logs, 'warn', 'package', 'abandoned install previews removed', { removed, kept });
  }
  return { removed, kept };
}
