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
    const level = parseLevel(url.searchParams.get('level'));
    const category = parseCategory(url.searchParams.get('category'));
    const result = options.logs.list({ limit, level, category });
    sendJson(response, 200, { ok: true, entries: result.entries, total: result.total });
  });

  router.post(exact('/api/logs/clear'), async ({ request, response, options }) => {
    request.resume?.();
    const cleared = await options.logs.clear();
    await logEvent(options.logs, 'info', 'logs', 'logs cleared', { cleared });
    sendJson(response, 200, { ok: true, cleared });
  });
}
