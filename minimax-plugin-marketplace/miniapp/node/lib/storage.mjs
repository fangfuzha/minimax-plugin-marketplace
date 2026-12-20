import { lstat, mkdir, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { MarketplaceError } from './errors.mjs';
import { LOG_DIR_NAME } from './log-service.mjs';

export const STORAGE_TARGET_KEYS = Object.freeze(['data', 'downloads', 'cache', 'logs', 'inbox', 'tmp', 'trash', 'plugins']);
export const CLEARABLE_STORAGE_TARGETS = Object.freeze(['cache', 'downloads', 'trash', 'tmp', 'inbox', 'logs']);

const MAX_MEASURE_ENTRIES = 20_000;
const MAX_MEASURE_DEPTH = 32;

export function resolveStorageDirs({ dataDir, pluginsDir }) {
  return {
    data: dataDir,
    downloads: join(dataDir, 'downloads'),
    cache: join(dataDir, 'cache'),
    logs: join(dataDir, LOG_DIR_NAME),
    inbox: join(dataDir, 'inbox'),
    tmp: join(dataDir, 'tmp'),
    trash: join(dataDir, 'trash'),
    plugins: pluginsDir,
  };
}

export function ensureStorageTarget(target, allowed = STORAGE_TARGET_KEYS, code = 'invalid-storage-target') {
  if (typeof target !== 'string' || !allowed.includes(target)) {
    throw new MarketplaceError(code, '不支持的存储目录: ' + JSON.stringify(target), 400);
  }
  return target;
}

/**
 * Recursively measure a directory without following symbolic links.
 * Missing or inaccessible paths resolve to exists:false with zero counts (never throws).
 */
export async function measureDirectory(dir) {
  let rootInfo;
  try {
    rootInfo = await lstat(dir);
  } catch {
    return { exists: false, fileCount: 0, sizeBytes: 0 };
  }
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) {
    return { exists: false, fileCount: 0, sizeBytes: 0 };
  }
  let fileCount = 0;
  let sizeBytes = 0;
  let visited = 0;
  const stack = [{ path: dir, depth: 0 }];
  while (stack.length > 0 && visited < MAX_MEASURE_ENTRIES) {
    const current = stack.pop();
    let entries;
    try {
      entries = await readdir(current.path, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (visited >= MAX_MEASURE_ENTRIES) break;
      visited += 1;
      if (entry.isSymbolicLink()) continue;
      const full = join(current.path, entry.name);
      let info;
      try {
        info = await lstat(full);
      } catch {
        continue;
      }
      if (info.isSymbolicLink()) continue;
      if (info.isDirectory()) {
        if (current.depth + 1 < MAX_MEASURE_DEPTH) stack.push({ path: full, depth: current.depth + 1 });
        continue;
      }
      if (info.isFile()) {
        fileCount += 1;
        sizeBytes += info.size;
      }
    }
  }
  return { exists: true, fileCount, sizeBytes };
}

/**
 * Safely empty a directory (kept as an empty directory afterwards). Symlinks are never followed
 * and are removed as links only.
 */
export async function clearDirectoryContents(dir) {
  let info;
  try {
    info = await lstat(dir);
  } catch (err) {
    if (err?.code === 'ENOENT') {
      await mkdir(dir, { recursive: true });
      return { removedFiles: 0, freedBytes: 0 };
    }
    throw err;
  }
  if (info.isSymbolicLink() || !info.isDirectory()) {
    throw new MarketplaceError('storage-target-not-clearable', '目标目录不是普通目录，拒绝清理', 400);
  }
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    entries = [];
  }
  let removedFiles = 0;
  let freedBytes = 0;
  for (const entry of entries) {
    const full = join(dir, entry.name);
    let entryInfo;
    try {
      entryInfo = await lstat(full);
    } catch {
      continue;
    }
    if (entryInfo.isDirectory() && !entryInfo.isSymbolicLink()) {
      const measured = await measureDirectory(full);
      removedFiles += measured.fileCount;
      freedBytes += measured.sizeBytes;
      await rm(full, { recursive: true, force: true });
    } else {
      if (entryInfo.isFile()) {
        removedFiles += 1;
        freedBytes += entryInfo.size;
      }
      await rm(full, { recursive: true, force: true });
    }
  }
  await mkdir(dir, { recursive: true });
  return { removedFiles, freedBytes };
}

export async function clearDownloadsDir(dataDir) {
  return clearDirectoryContents(join(dataDir, 'downloads'));
}
