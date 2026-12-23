import { existsSync, realpathSync } from 'node:fs';
import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import { dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { ICON_EXTENSIONS, MANIFEST_PATH } from './manifest.mjs';
import { readMarker } from './markers.mjs';
import { computeMinHostVersion, inspectPermissions } from './miniapp-permissions.mjs';
import { isMarketAttested } from './ownership.mjs';
import { checkPackagePath, isPlainObject, stripBom } from './paths.mjs';
import { compareSemver, sortVersionsDesc } from './semver.mjs';

function normalizePathKey(value) {
  return value.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

const MAX_ICON_BYTES = 5 * 1024 * 1024;
const ICON_CONTENT_TYPES = Object.freeze({
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
});

function iconPathKey(value) {
  const normalized = value.replace(/\\/g, '/').replace(/\/+$/, '');
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

function isInsideDirectory(parent, child) {
  const rel = relative(parent, child);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

async function readMiniAppManifest(dir) {
  try {
    const text = await readFile(join(dir, 'miniapp', 'miniapp.json'), 'utf8');
    const parsed = JSON.parse(stripBom(text));
    return isPlainObject(parsed) ? parsed : {};
  } catch {
    // 缺失/损坏时按空声明处理，扫描不因单个插件失败。
    return {};
  }
}

async function readPluginManifest(dir) {
  try {
    const text = await readFile(join(dir, MANIFEST_PATH), 'utf8');
    const manifest = JSON.parse(stripBom(text));
    return isPlainObject(manifest) ? manifest : null;
  } catch {
    return null;
  }
}

function normalizeIconRef(ref) {
  if (typeof ref !== 'string') return null;
  let value = ref.trim();
  while (value.startsWith('./')) value = value.slice(2);
  return value || null;
}

// 校验清单里的图标引用并返回真实文件信息；任何异常都只视为「无图标」。
async function resolveIconFile(pluginDir, ref) {
  const normalized = normalizeIconRef(ref);
  if (!normalized) return null;
  const checked = checkPackagePath(normalized, { allowDirectory: false });
  if (!checked.ok) return null;
  const ext = extname(checked.path).toLowerCase();
  if (!ICON_EXTENSIONS.has(ext)) return null;
  try {
    const rootReal = await realpath(pluginDir);
    const targetReal = await realpath(join(pluginDir, checked.path));
    if (!isInsideDirectory(rootReal, targetReal)) return null;
    const info = await stat(targetReal);
    if (!info.isFile() || info.size <= 0 || info.size > MAX_ICON_BYTES) return null;
    return { path: targetReal, ext, key: iconPathKey(targetReal) };
  } catch {
    return null;
  }
}

function installedIconUrl(name, variant, version) {
  const params = new URLSearchParams({ name, variant });
  if (typeof version === 'string' && version) params.set('v', version);
  return '/api/installed/icon?' + params.toString();
}

async function loadDisabledSet(pluginsDir) {
  const dbPath = join(dirname(resolve(pluginsDir)), 'v2', 'sqlite', 'runtime-state.sqlite');
  if (!existsSync(dbPath)) return null;
  let sqlite;
  try {
    sqlite = await import('node:sqlite');
  } catch {
    return null;
  }
  let db = null;
  try {
    db = new sqlite.DatabaseSync(dbPath, { readOnly: true });
    const rows = db.prepare('SELECT canonical_root FROM local_runtime_plugin_local_disabled').all();
    const set = new Set();
    for (const row of rows) {
      const root = row?.canonical_root;
      if (typeof root === 'string' && root) set.add(normalizePathKey(root));
    }
    return set;
  } catch {
    return null;
  } finally {
    try {
      db?.close();
    } catch {
      /* ignore */
    }
  }
}

export async function scanInstalledPlugins(pluginsDir, { store = null, dataDir = null } = {}) {
  let dirents;
  try {
    dirents = await readdir(pluginsDir, { withFileTypes: true });
  } catch (err) {
    if (err?.code === 'ENOENT') return [];
    throw err;
  }
  const disabledSet = await loadDisabledSet(pluginsDir);
  const items = [];
  for (const dirent of dirents) {
    if (!dirent.isDirectory() || dirent.name.startsWith('.')) continue;
    const dir = join(pluginsDir, dirent.name);
    const manifest = await readPluginManifest(dir);
    if (!manifest || typeof manifest.name !== 'string') continue;
    const name = manifest.name;
    const version = typeof manifest.version === 'string' ? manifest.version : null;
    const displayName = typeof manifest.displayName === 'string' && manifest.displayName.trim() ? manifest.displayName : name;
    let disabled = null;
    if (disabledSet !== null) {
      const candidates = [dir, join(pluginsDir, dirent.name)];
      try {
        candidates.push(realpathSync.native(dir));
      } catch {
        /* ignore */
      }
      disabled = candidates.some((candidate) => disabledSet.has(normalizePathKey(candidate)));
    }
    const marker = await readMarker(dir, name);
    // 有 dataDir 时，签名见证本身也足以证明 managed（旧标识仍兼容）。
    const attested = dataDir ? isMarketAttested(dataDir, dir, dir, name) : false;
    const managed = marker !== null || attested;
    let latestVersion = null;
    let updateAvailable = null;
    if (managed && store && marker) {
      const sourceId = marker.source?.sourceId ?? '';
      const sourceUrl = marker.source?.sourceUrl ?? '';
      const entryName = marker.source?.entryName ?? '';
      if (sourceId && entryName) {
        let index = null;
        try {
          // 生效来源：被订阅子仓库覆盖的独立源映射到子源；旧 sourceId 已不存在时按 marker.sourceUrl 回退；
          // 禁用/冲突禁用的源不参与更新检测。解析不到插件仓库源（含 marker 指向订阅源且无法按 URL 回退）
          // 时不再兜底读取可能残留的旧缓存，保持 latestVersion/updateAvailable 为 null。
          const effective =
            typeof store.resolveEffectiveSource === 'function'
              ? await store.resolveEffectiveSource(sourceId, sourceUrl ? { sourceUrl } : {})
              : null;
          if (effective && effective.enabled) index = await store.readIndex(effective.id);
        } catch {
          index = null;
        }
        const plugin = index && isPlainObject(index.plugins) ? index.plugins[entryName] : null;
        if (plugin && isPlainObject(plugin.releases)) {
          const versions = sortVersionsDesc(Object.keys(plugin.releases));
          latestVersion = versions[0] ?? null;
        }
      }
      if (latestVersion !== null) {
        try {
          updateAvailable = version !== null && compareSemver(latestVersion, version) > 0;
        } catch {
          updateAvailable = null;
        }
      }
    }
    const miniappManifest = await readMiniAppManifest(dir);
    const permissionsAudit = inspectPermissions(miniappManifest);
    const minHostVersion = computeMinHostVersion(miniappManifest, manifest);
    const icon = await resolveIconFile(dir, manifest.icon);
    const darkCandidate = await resolveIconFile(dir, manifest.darkIcon);
    const darkIcon = darkCandidate && (!icon || darkCandidate.key !== icon.key) ? darkCandidate : null;
    items.push({
      name,
      version,
      displayName,
      path: resolve(dir),
      disabled,
      managed,
      attested,
      permissionsAudit,
      minHostVersion,
      marker: managed ? marker : null,
      latestVersion,
      updateAvailable,
      iconUrl: icon ? installedIconUrl(name, 'light', version) : null,
      darkIconUrl: darkIcon ? installedIconUrl(name, 'dark', version) : null,
    });
  }
  items.sort((a, b) => a.name.localeCompare(b.name));
  return items;
}

/**
 * 读取已安装插件清单中的图标文件（供 GET /api/installed/icon 使用）。
 * 按 manifest.name 找第一个插件目录，并完整重做路径/realpath/扩展名/大小校验，
 * 防止扫描与请求之间目录被替换。找不到或无效时返回 null，不抛出。
 */
export async function readInstalledIcon(pluginsDir, name, variant = 'light') {
  if (typeof name !== 'string' || !name) return null;
  let dirents;
  try {
    dirents = await readdir(pluginsDir, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const dirent of dirents) {
    if (!dirent.isDirectory() || dirent.name.startsWith('.')) continue;
    const dir = join(pluginsDir, dirent.name);
    const manifest = await readPluginManifest(dir);
    if (!manifest || manifest.name !== name) continue;
    const light = await resolveIconFile(dir, manifest.icon);
    const dark = variant === 'dark' ? (await resolveIconFile(dir, manifest.darkIcon)) || light : light;
    const wanted = variant === 'dark' ? dark : light;
    if (!wanted) return null;
    try {
      const data = await readFile(wanted.path);
      return { data, contentType: ICON_CONTENT_TYPES[wanted.ext] ?? 'application/octet-stream' };
    } catch {
      return null;
    }
  }
  return null;
}
