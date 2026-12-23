import { createHash } from 'node:crypto';
import { buildCatalog, getPluginDetail, resolvePluginEntry } from '../catalog.mjs';
import { MarketplaceError } from '../errors.mjs';
import { decodeSegment, sendJson } from '../http.mjs';
import { inboxForPlugin } from '../inbox.mjs';
import { scanInstalledPlugins } from '../installed.mjs';
import { logErrorCode, logErrorReason, logEvent } from '../log-service.mjs';
import { stripBom } from '../paths.mjs';
import { PERMISSION_FILTERS } from '../index-permissions.mjs';
import { exact, regex } from '../router.mjs';
import { fetchText } from '../source-url.mjs';

const README_TIMEOUT_MS = 20_000;
const README_MAX_BYTES = 512 * 1024;
// 与参考实现一致的目录缓存 TTL。
const CATALOG_TTL_MS = 15 * 60 * 1000;
const CATALOG_MODES = new Set(['cacheOnly', 'sync', 'refresh']);

/**
 * Scan installed plugins once and derive both the name→version map and the
 * name→permission audit records used as a catalog fallback.
 */
async function scanInstalledForCatalog(pluginsDir, options) {
  const installed = await scanInstalledPlugins(pluginsDir, {
    store: options.store ?? null,
    dataDir: options.dataDir ?? null,
  });
  const versions = new Map();
  const records = new Map();
  for (const item of installed) {
    if (typeof item.version === 'string') versions.set(item.name, item.version);
    if (item.permissionsAudit) {
      records.set(item.name, {
        permissionsAudit: item.permissionsAudit,
        minHostVersion: typeof item.minHostVersion === 'string' ? item.minHostVersion : null,
      });
    }
  }
  return { versions, records };
}

/** Empty/absent means all; anything outside the fixed list is a request error. */
function parsePermissionFilter(url) {
  const raw = url.searchParams.get('permission');
  if (raw === null || raw === '') return 'all';
  if (!PERMISSION_FILTERS.includes(raw)) {
    throw new MarketplaceError('invalid-request', 'permission 仅支持 all、has、zero 或 unknown', 400);
  }
  return raw;
}

/** 参与目录聚合的启用来源（顶层源与启用中的订阅子仓库）。 */
function enabledCatalogSources(store) {
  const refs = [];
  for (const source of store.rawList()) {
    if (!source.enabled) continue;
    if (source.kind === 'list') {
      refs.push({ id: source.id, lastFetchedAt: source.lastFetchedAt, error: source.error });
      for (const child of source.children ?? []) {
        if (child.enabled === false) continue;
        refs.push({ id: child.id, lastFetchedAt: child.lastFetchedAt, error: child.error });
      }
      continue;
    }
    refs.push({ id: source.id, lastFetchedAt: source.lastFetchedAt, error: source.error });
  }
  return refs;
}

function fetchedTime(value) {
  const stamp = Date.parse(value);
  return Number.isFinite(stamp) ? stamp : null;
}

function staleWarningFor(store) {
  const refs = enabledCatalogSources(store);
  if (refs.some((ref) => ref.error)) return 'remote_fetch_failed';
  const now = Date.now();
  const expired = refs.some((ref) => {
    const stamp = fetchedTime(ref.lastFetchedAt);
    return ref.lastFetchedAt === null || stamp === null || now - stamp > CATALOG_TTL_MS;
  });
  return expired ? 'cache_expired' : null;
}

/** 稳定快照：参与聚合的启用源 id + 各自缓存索引内容。缓存未变则值不变。 */
async function snapshotRevisionFor(store) {
  const refs = enabledCatalogSources(store);
  const parts = [];
  for (const ref of refs) {
    const index = await store.readIndex(ref.id);
    if (index) parts.push([ref.id, index]);
  }
  parts.sort((left, right) => (left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0));
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

/**
 * 目录模式的远程刷新（不在 coordination.read 内执行，避免网络阻塞本机读）：
 * - sync：只刷新从未成功、有错误或缓存超过 TTL 的启用顶层源；
 * - refresh：强制刷新所有启用顶层源。
 * 单源失败不影响其他源，旧缓存与错误状态由 SourceStore 保留。
 */
async function refreshCatalogSources({ store, mode }) {
  const now = Date.now();
  const targets = store.rawList().filter((source) => {
    if (!source.enabled) return false;
    if (mode === 'refresh') return true;
    const stamp = fetchedTime(source.lastFetchedAt);
    return Boolean(source.error) || source.lastFetchedAt === null || stamp === null || now - stamp > CATALOG_TTL_MS;
  });
  let failed = 0;
  for (const source of targets) {
    try {
      const result = await store.refresh(source.id);
      const status = result ?? store.get(source.id) ?? null;
      if (status?.error) failed += 1;
    } catch {
      failed += 1;
    }
  }
  return { attempted: targets.length, failed };
}

// Only http(s) READMEs are fetched remotely; file:// stays a test-only path for file:// sources.
function assertReadmeUrl(raw, sourceUrl) {
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new MarketplaceError('readme-fetch-failed', 'README 地址非法', 502);
  }
  if (parsed.username || parsed.password) {
    throw new MarketplaceError('readme-fetch-failed', 'README 地址不允许包含凭据', 502);
  }
  if (parsed.protocol === 'file:') {
    let sourceParsed = null;
    try {
      sourceParsed = new URL(sourceUrl);
    } catch {
      sourceParsed = null;
    }
    if (process.env.MARKETPLACE_ALLOW_FILE !== '1' || !sourceParsed || sourceParsed.protocol !== 'file:') {
      throw new MarketplaceError('readme-fetch-failed', '不允许从该源读取本地 README', 502);
    }
    return parsed;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new MarketplaceError('readme-fetch-failed', '不支持的 README 协议: ' + parsed.protocol, 502);
  }
  return parsed;
}

async function readPluginReadme(options, sourceId, name) {
  const { source, plugin } = await resolvePluginEntry(options.store, sourceId, name);
  if (!plugin.readmeUrl) throw new MarketplaceError('readme-not-found', '该插件未提供 README', 404);
  assertReadmeUrl(plugin.readmeUrl, source.url);
  try {
    const fetched = await fetchText(plugin.readmeUrl, {
      timeoutMs: README_TIMEOUT_MS,
      maxBytes: README_MAX_BYTES,
      label: 'README',
      tooLargeCode: 'readme-fetch-failed',
      settings: options.settingsStore,
    });
    // Successful README reads are high-frequency; only failures are logged.
    return { url: plugin.readmeUrl, content: stripBom(fetched.text) };
  } catch (err) {
    await logEvent(options.logs, 'warn', 'catalog', 'readme fetch failed', {
      sourceId,
      name,
      code: logErrorCode(err),
      reason: logErrorReason(err),
    });
    if (err instanceof MarketplaceError && err.code === 'readme-fetch-failed') throw err;
    throw new MarketplaceError('readme-fetch-failed', '拉取 README 失败: ' + (err?.message ?? err), 502);
  }
}

export function registerCatalogRoutes(router) {
  router.get(exact('/api/catalog'), async ({ response, url, options }) => {
    const rawMode = url.searchParams.get('mode');
    const mode = rawMode === null || rawMode === '' ? 'cacheOnly' : rawMode;
    if (!CATALOG_MODES.has(mode)) {
      throw new MarketplaceError('invalid-request', 'mode 仅支持 cacheOnly、sync 或 refresh', 400);
    }
    const permission = parsePermissionFilter(url);
    // Any active permission filter needs permission fields; withPermissions=1 forces them for all.
    const withPermissions = url.searchParams.get('withPermissions') === '1' || permission !== 'all';
    let remote = { attempted: 0, failed: 0 };
    if (mode !== 'cacheOnly') {
      remote = await refreshCatalogSources({ store: options.store, mode });
    }
    const fromCache = mode === 'cacheOnly' ? true : mode === 'sync' ? remote.attempted === 0 : false;
    const payload = await options.coordination.read(async () => {
      const scanned = await scanInstalledForCatalog(options.pluginsDir, options);
      const items = await buildCatalog(options.store, scanned.versions, {
        q: url.searchParams.get('q') ?? undefined,
        category: url.searchParams.get('category') ?? undefined,
        source: url.searchParams.get('source') ?? undefined,
        permission,
        withPermissions,
        installedRecords: scanned.records,
        signal: options.signal ?? null,
      });
      return {
        items,
        snapshotRevision: await snapshotRevisionFor(options.store),
        staleWarning: staleWarningFor(options.store),
        sourceRevision: options.coordination.sourceRevision(),
      };
    });
    if (mode === 'refresh' && remote.attempted > 0 && remote.failed === remote.attempted && payload.items.length === 0) {
      throw new MarketplaceError('source-unavailable', '所有来源刷新失败且没有可用缓存', 502);
    }
    sendJson(response, 200, {
      ok: true,
      items: payload.items,
      catalog: payload.items,
      total: payload.items.length,
      sourceRevision: payload.sourceRevision,
      snapshotRevision: payload.snapshotRevision,
      fromCache,
      staleWarning: payload.staleWarning,
    });
  });

  router.get(regex(/^\/api\/plugin\/([^/]+)\/([^/]+)\/readme$/), async ({ response, options, params }) => {
    const sourceId = decodeSegment(params[1]);
    const name = decodeSegment(params[2]);
    const readme = await readPluginReadme(options, sourceId, name);
    sendJson(response, 200, { ok: true, url: readme.url, content: readme.content, fetchedAt: new Date().toISOString() });
  });

  router.get(regex(/^\/api\/plugin\/([^/]+)\/([^/]+)$/), async ({ response, options, params }) => {
    const sourceId = decodeSegment(params[1]);
    const name = decodeSegment(params[2]);
    const payload = await options.coordination.read(async () => {
      const scanned = await scanInstalledForCatalog(options.pluginsDir, options);
      const detail = await getPluginDetail(options.store, scanned.versions, sourceId, name);
      detail.inbox = await inboxForPlugin(options.dataDir, name);
      return {
        plugin: detail,
        snapshotRevision: await snapshotRevisionFor(options.store),
        sourceRevision: options.coordination.sourceRevision(),
      };
    });
    sendJson(response, 200, {
      ok: true,
      plugin: payload.plugin,
      sourceRevision: payload.sourceRevision,
      snapshotRevision: payload.snapshotRevision,
    });
  });
}
