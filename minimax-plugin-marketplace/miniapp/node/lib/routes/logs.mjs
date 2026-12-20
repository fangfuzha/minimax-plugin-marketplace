import { MarketplaceError } from '../errors.mjs';
import { sendJson } from '../http.mjs';
import { DEFAULT_LOG_LIMIT, LOG_LEVELS, MAX_LOG_LIMIT, logEvent } from '../log-service.mjs';
import { exact } from '../router.mjs';

function parseLimit(raw) {
  if (raw === null || raw === undefined || raw === '') return DEFAULT_LOG_LIMIT;
  if (!/^\d+$/.test(raw)) throw new MarketplaceError('invalid-log-query', 'limit 必须是 1..' + MAX_LOG_LIMIT + ' 的整数', 400);
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > MAX_LOG_LIMIT) {
    throw new MarketplaceError('invalid-log-query', 'limit 必须是 1..' + MAX_LOG_LIMIT + ' 的整数', 400);
  }
  return value;
}

const MAX_LOG_OFFSET = 100000;
const MAX_LOG_QUERY_LENGTH = 128;

function parseOffset(raw) {
  if (raw === null || raw === undefined || raw === '') return 0;
  if (!/^\d+$/.test(raw)) throw new MarketplaceError('invalid-log-query', 'offset 必须是 0..' + MAX_LOG_OFFSET + ' 的整数', 400);
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0 || value > MAX_LOG_OFFSET) {
    throw new MarketplaceError('invalid-log-query', 'offset 必须是 0..' + MAX_LOG_OFFSET + ' 的整数', 400);
  }
  return value;
}

function parseQuery(raw) {
  if (raw === null || raw === undefined) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.length > MAX_LOG_QUERY_LENGTH) {
    throw new MarketplaceError('invalid-log-query', 'q 最多 ' + MAX_LOG_QUERY_LENGTH + ' 个字符', 400);
  }
  return trimmed;
}

function parseLevel(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  if (!LOG_LEVELS.includes(raw)) throw new MarketplaceError('invalid-log-query', 'level 仅支持 info/warn/error', 400);
  return raw;
}

function parseCategory(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 64) throw new MarketplaceError('invalid-log-query', 'category 非法', 400);
  return trimmed;
}

export function registerLogRoutes(router) {
  router.get(exact('/api/logs'), async ({ response, url, options }) => {
    const limit = parseLimit(url.searchParams.get('limit'));
    const offset = parseOffset(url.searchParams.get('offset'));
    const level = parseLevel(url.searchParams.get('level'));
    const category = parseCategory(url.searchParams.get('category'));
    const q = parseQuery(url.searchParams.get('q'));
    const result = options.logs.list({ limit, offset, level, category, q });
    const summary = typeof options.logs.summary === 'function'
      ? options.logs.summary()
      : { storeTotal: typeof options.logs.count === 'function' ? options.logs.count() : result.total, categories: [] };
    const storeTotal = Number.isInteger(summary?.storeTotal) ? summary.storeTotal : result.total;
    const categories = Array.isArray(summary?.categories) ? summary.categories : [];
    sendJson(response, 200, { ok: true, entries: result.entries, total: result.total, storeTotal, categories });
  });

  router.post(exact('/api/logs/clear'), async ({ request, response, options }) => {
    request.resume?.();
    const cleared = await options.logs.clear();
    await logEvent(options.logs, 'info', 'logs', 'logs cleared', { cleared });
    sendJson(response, 200, { ok: true, cleared });
  });
}
