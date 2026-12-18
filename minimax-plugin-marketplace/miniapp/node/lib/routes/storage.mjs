import { mkdir } from 'node:fs/promises';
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
    try {
      const body = await readJsonBody(request);
      target = ensureStorageTarget(body.target);
      const dirPath = dirsFor(options)[target];
      await mkdir(dirPath, { recursive: true });
      const opened = await options.directoryOpener(dirPath);
      if (opened?.ok) {
        await logEvent(options.logs, 'info', 'storage', 'storage opened', { target });
        sendJson(response, 200, { ok: true, target });
      } else {
        const reason = opened?.reason ?? 'open-failed';
        await logEvent(options.logs, 'warn', 'storage', 'storage open failed', { target, reason });
        sendJson(response, 200, { ok: false, target, reason });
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
      const cleared = await clearDirectoryContents(dirPath);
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
