import { lstat, rm } from 'node:fs/promises';
import { basename, dirname, join, parse, resolve, sep } from 'node:path';

import { MarketplaceError } from './errors.mjs';
import { PLUGIN_NAME_RE } from './paths.mjs';

const DATA_ROOT_SEGMENT = 'v2';
const PLUGIN_DATA_SEGMENT = 'plugin-data';
const TARGET_KINDS = ['liveboards', 'hooks'];

function derivePluginDataRootFromDataDir(dataDir) {
  if (typeof dataDir !== 'string' || dataDir.trim() === '') return null;
  const resolved = resolve(dataDir);
  const { root } = parse(resolved);
  const segments = resolved.slice(root.length).split(sep).filter(Boolean);
  // 需要 v2 紧跟 plugin-data，且其后至少还有两层（如 liveboards/<id>）。
  for (let i = 0; i < segments.length - 3; i += 1) {
    if (
      segments[i].toLowerCase() === DATA_ROOT_SEGMENT &&
      segments[i + 1].toLowerCase() === PLUGIN_DATA_SEGMENT
    ) {
      return join(root, ...segments.slice(0, i), segments[i], segments[i + 1]);
    }
  }
  return null;
}

/**
 * 解析宿主插件数据根目录 <数据根>/v2/plugin-data：
 * 1. 从 dataDir 的 v2/plugin-data 路径段推导（保留实际段大小写）；
 * 2. 否则在 pluginsDir 的目录名为 plugins 时取 <父目录>/v2/plugin-data；
 * 3. 都无法确定时返回 null。
 */
export function resolvePluginDataRoot({ dataDir, pluginsDir } = {}) {
  const derived = derivePluginDataRootFromDataDir(dataDir);
  if (derived !== null) return derived;
  if (typeof pluginsDir === 'string' && pluginsDir.trim() !== '') {
    const resolvedPluginsDir = resolve(pluginsDir);
    if (basename(resolvedPluginsDir).toLowerCase() === 'plugins') {
      return join(dirname(resolvedPluginsDir), DATA_ROOT_SEGMENT, PLUGIN_DATA_SEGMENT);
    }
  }
  return null;
}

// 与宿主 normalizedPluginName 一致：trim + NFKC + en-US 小写。
function normalizeHookName(name) {
  return name.trim().normalize('NFKC').toLocaleLowerCase('en-US');
}

function targetLeaf(kind, name) {
  return kind === 'liveboards' ? encodeURIComponent(name) : normalizeHookName(name);
}

async function removeTarget({ root, kind, name, removed, failed }) {
  const kindDir = join(root, kind);
  let kindStat;
  try {
    kindStat = await lstat(kindDir);
  } catch (err) {
    if (err?.code === 'ENOENT') return;
    failed.push({ kind, code: err?.code || 'kind-error' });
    return;
  }
  if (kindStat.isSymbolicLink() || !kindStat.isDirectory()) {
    failed.push({ kind, code: 'invalid-kind-dir' });
    return;
  }
  const target = join(kindDir, targetLeaf(kind, name));
  let targetStat;
  try {
    targetStat = await lstat(target);
  } catch (err) {
    if (err?.code === 'ENOENT') return;
    failed.push({ kind, code: err?.code || 'stat-failed' });
    return;
  }
  if (targetStat.isSymbolicLink()) {
    failed.push({ kind, code: 'symlink' });
    return;
  }
  if (!targetStat.isDirectory()) {
    failed.push({ kind, code: 'not-directory' });
    return;
  }
  try {
    await rm(target, { recursive: true, force: false, maxRetries: 3, retryDelay: 200 });
    removed.push(kind);
  } catch (err) {
    failed.push({ kind, code: err?.code || 'delete-failed' });
  }
}

/**
 * 删除宿主为该插件保存的运行数据：仅 <root>/liveboards/<encodeURIComponent(name)>
 * 与 <root>/hooks/<规范化名>。不跟随符号链接，不因单个目标失败抛错，
 * 永远返回 { removed, failed } 结构化结果（插件名非法除外）。
 */
export async function removePluginData({ dataDir, pluginsDir, name } = {}) {
  if (typeof name !== 'string' || !PLUGIN_NAME_RE.test(name)) {
    throw new MarketplaceError('invalid-name', '插件名非法', 400);
  }
  const root = resolvePluginDataRoot({ dataDir, pluginsDir });
  if (root === null) return { removed: [], failed: [{ kind: 'root', code: 'data-root-unavailable' }] };
  let rootStat;
  try {
    rootStat = await lstat(root);
  } catch (err) {
    if (err?.code === 'ENOENT') return { removed: [], failed: [] };
    return { removed: [], failed: [{ kind: 'root', code: err?.code || 'root-error' }] };
  }
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    return { removed: [], failed: [{ kind: 'root', code: 'invalid-root' }] };
  }
  const removed = [];
  const failed = [];
  for (const kind of TARGET_KINDS) {
    await removeTarget({ root, kind, name, removed, failed });
  }
  return { removed, failed };
}
