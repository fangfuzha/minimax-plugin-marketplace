import { lstat, mkdir } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { MarketplaceError } from '../errors.mjs';
import { readJsonBody, sendJson } from '../http.mjs';
import { logErrorCode, logEvent } from '../log-service.mjs';
import { exact } from '../router.mjs';
import {
  CLEARABLE_STORAGE_TARGETS,
  STORAGE_TARGET_KEYS,
  clearDirectoryContents,
  ensureStorageTarget,
  measureDirectory,
  resolveStorageDirs,
} from '../storage.mjs';

function dirsFor(options) {
  return resolveStorageDirs({ dataDir: options.dataDir, pluginsDir: options.pluginsDir });
}

function invalidStorageTarget(message) {
  return new MarketplaceError('invalid-storage-target', message, 400);
}

/**
 * Validate an optional inbox entry: one plain path segment that resolves to an existing real
 * directory directly inside <dataDir>/inbox. Never creates anything, never follows symlinks.
 */
async function resolveInboxEntryDir(inboxRoot, entry) {
  if (typeof entry !== 'string' || entry.length === 0) throw invalidStorageTarget('预览目录条目必须是非空字符串');
  if (entry === '.' || entry === '..') throw invalidStorageTarget('预览目录条目不能是 . 或 ..');
  if (entry.includes('/') || entry.includes('\\') || entry.includes('\0') || entry.includes(':')) {
    throw invalidStorageTarget('预览目录条目必须是单个路径段');
  }
  if (isAbsolute(entry)) throw invalidStorageTarget('预览目录条目不能是绝对路径');
  const resolved = resolve(inboxRoot, entry);
  const rel = relative(inboxRoot, resolved);
  if (rel === '' || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) {
    throw invalidStorageTarget('预览目录条目超出预览目录');
  }
  let info;
  try {
    info = await lstat(resolved);
  } catch {
    throw invalidStorageTarget('预览目录条目不存在');
  }
  if (!info.isDirectory() || info.isSymbolicLink()) {
    throw invalidStorageTarget('预览目录条目不是普通目录');
  }
  return resolved;
}

export function registerStorageRoutes(router) {
  router.get(exact('/api/storage'), async ({ response, options }) => {
    const dirs = dirsFor(options);
    const items = [];
    let totalSizeBytes = 0;
    for (const key of STORAGE_TARGET_KEYS) {
      const path = dirs[key];
      const measured = await measureDirectory(path);
      items.push({ key, path, exists: measured.exists, fileCount: measured.fileCount, sizeBytes: measured.sizeBytes });
      totalSizeBytes += measured.sizeBytes;
    }
    sendJson(response, 200, { ok: true, dirs: items, totalSizeBytes });
  });

  router.post(exact('/api/storage/open'), async ({ request, response, options }) => {
    let target = null;
    let entry = null;
    try {
      const body = await readJsonBody(request);
      target = ensureStorageTarget(body.target);
      const requestedEntry = body.entry;
      let dirPath;
      if (requestedEntry !== undefined && requestedEntry !== null) {
        if (target !== 'inbox') throw invalidStorageTarget('仅预览目录支持 entry');
        dirPath = await resolveInboxEntryDir(dirsFor(options).inbox, requestedEntry);
        entry = requestedEntry;
      } else {
        dirPath = dirsFor(options)[target];
        await mkdir(dirPath, { recursive: true });
      }
      const opened = await options.directoryOpener(dirPath);
      const fields = entry ? { target, entry } : { target };
      if (opened?.ok) {
        await logEvent(options.logs, 'info', 'storage', 'storage opened', fields);
        sendJson(response, 200, { ok: true, ...fields });
      } else {
        const reason = opened?.reason ?? 'open-failed';
        await logEvent(options.logs, 'warn', 'storage', 'storage open failed', { ...fields, reason });
        sendJson(response, 200, { ok: false, ...fields, reason });
      }
    } catch (err) {
      await logEvent(options.logs, 'warn', 'storage', 'storage open failed', { target, code: logErrorCode(err) });
      throw err;
    }
  });

  router.post(exact('/api/storage/clear'), async ({ request, response, options }) => {
    let target = null;
    try {
      const body = await readJsonBody(request);
      target = ensureStorageTarget(body.target);
      target = ensureStorageTarget(body.target, CLEARABLE_STORAGE_TARGETS, 'storage-target-not-clearable');
      const dirPath = dirsFor(options)[target];
      let cleared;
      if (target === 'logs') {
        // Log files are managed by LogService: clear its in-memory entries and managed files, then
        // sweep any leftovers inside the same queued task so a concurrent append cannot be lost.
        const measured = await measureDirectory(dirPath);
        if (options.logs && typeof options.logs.clear === 'function') {
          await options.logs.clear({ sweep: () => clearDirectoryContents(dirPath) });
          cleared = { removedFiles: measured.fileCount, freedBytes: measured.sizeBytes };
        } else {
          cleared = await clearDirectoryContents(dirPath);
        }
      } else {
        cleared = await clearDirectoryContents(dirPath);
      }
      await logEvent(options.logs, 'info', 'storage', 'storage cleared', {
        target,
        removedFiles: cleared.removedFiles,
        freedBytes: cleared.freedBytes,
      });
      sendJson(response, 200, {
        ok: true,
        target,
        removedFiles: cleared.removedFiles,
        freedBytes: cleared.freedBytes,
      });
    } catch (err) {
      await logEvent(options.logs, 'warn', 'storage', 'storage clear failed', { target, code: logErrorCode(err) });
      throw err;
    }
  });
}
