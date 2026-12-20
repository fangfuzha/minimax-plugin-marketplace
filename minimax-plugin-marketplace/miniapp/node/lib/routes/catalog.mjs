import { buildCatalog, getPluginDetail, resolvePluginEntry } from '../catalog.mjs';
import { MarketplaceError } from '../errors.mjs';
import { decodeSegment, sendJson } from '../http.mjs';
import { inboxForPlugin } from '../inbox.mjs';
import { scanInstalledPlugins } from '../installed.mjs';
import { logErrorCode, logEvent } from '../log-service.mjs';
import { stripBom } from '../paths.mjs';
import { exact, regex } from '../router.mjs';
import { fetchText } from '../source-url.mjs';

const README_TIMEOUT_MS = 20_000;
const README_MAX_BYTES = 512 * 1024;

async function installedVersionMap(pluginsDir) {
  const installed = await scanInstalledPlugins(pluginsDir);
  const map = new Map();
  for (const item of installed) {
    if (typeof item.version === 'string') map.set(item.name, item.version);
  }
  return map;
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
  const target = assertReadmeUrl(plugin.readmeUrl, source.url);
  try {
    const fetched = await fetchText(plugin.readmeUrl, {
      timeoutMs: README_TIMEOUT_MS,
      maxBytes: README_MAX_BYTES,
      label: 'README',
      tooLargeCode: 'readme-fetch-failed',
      settings: options.settingsStore,
    });
    const content = stripBom(fetched.text);
    await logEvent(options.logs, 'info', 'catalog', 'readme fetched', {
      sourceId,
      name,
      host: target.protocol === 'file:' ? 'file' : target.hostname,
      bytes: Buffer.byteLength(content, 'utf8'),
    });
    return { url: plugin.readmeUrl, content };
  } catch (err) {
    await logEvent(options.logs, 'warn', 'catalog', 'readme fetch failed', {
      sourceId,
      name,
      code: logErrorCode(err),
    });
    if (err instanceof MarketplaceError && err.code === 'readme-fetch-failed') throw err;
    throw new MarketplaceError('readme-fetch-failed', '拉取 README 失败: ' + (err?.message ?? err), 502);
  }
}

export function registerCatalogRoutes(router) {
  router.get(exact('/api/catalog'), async ({ response, url, options }) => {
    const installed = await installedVersionMap(options.pluginsDir);
    const items = await buildCatalog(options.store, installed, {
      q: url.searchParams.get('q') ?? undefined,
      category: url.searchParams.get('category') ?? undefined,
      source: url.searchParams.get('source') ?? undefined,
    });
    sendJson(response, 200, { ok: true, items, catalog: items, total: items.length });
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
    const installed = await installedVersionMap(options.pluginsDir);
    const plugin = await getPluginDetail(options.store, installed, sourceId, name);
    plugin.inbox = await inboxForPlugin(options.dataDir, name);
    sendJson(response, 200, { ok: true, plugin });
  });
}
