import { DESCRIPTION, DISPLAY_NAME, PACKAGE_ID, REPO_URL } from '../about.mjs';
import { MarketplaceError } from '../errors.mjs';
import { readJsonBody, sendJson } from '../http.mjs';
import { logErrorCode, logEvent } from '../log-service.mjs';
import { exact } from '../router.mjs';
import { VERSION } from './health.mjs';

const SETTINGS_FIELDS = Object.freeze([
  'githubProxyUrls',
  'githubProxyUrl',
  'githubToken',
  'githubTokenClear',
  'autoCleanDownloads',
  'autoSyncIntervalMinutes',
  'autoUpdateInstalled',
  'maxBackupsPerPlugin',
  'downloadMethod',
  'selfUpdateEnabled',
]);

const OPEN_URL_MAX_LENGTH = 2048;

function parseOpenUrl(raw) {
  if (typeof raw !== 'string') throw new MarketplaceError('invalid-request', 'url 必须是字符串', 400);
  const value = raw.trim();
  if (!value) throw new MarketplaceError('invalid-request', 'url 不能为空', 400);
  if (value.length > OPEN_URL_MAX_LENGTH) throw new MarketplaceError('invalid-request', 'url 过长', 400);
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new MarketplaceError('invalid-request', 'url 不是合法地址', 400);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new MarketplaceError('invalid-request', '仅支持 http/https 链接', 400);
  }
  if (parsed.username || parsed.password) {
    throw new MarketplaceError('invalid-request', 'url 不允许包含凭据', 400);
  }
  return parsed;
}

const SOURCE_SETTING_FIELDS = Object.freeze([
  'githubProxyUrls',
  'githubProxyUrl',
  'githubToken',
  'githubTokenClear',
]);

function settingsPayload(options) {
  return {
    ok: true,
    settings: options.settingsStore.publicSettings(),
    sync: options.syncService.getSummary(),
    sourceRevision: options.coordination.sourceRevision(),
  };
}

export function registerSettingsRoutes(router) {
  router.get(exact('/api/settings'), async ({ response, options }) => {
    const payload = await options.coordination.read(() => settingsPayload(options));
    sendJson(response, 200, payload);
  });

  router.post(exact('/api/settings'), async ({ request, response, options }) => {
    let fields = [];
    try {
      const body = await readJsonBody(request);
      fields = SETTINGS_FIELDS.filter((key) => body[key] !== undefined);
      const payload = await options.coordination.write(async () => {
        await options.settingsStore.update(body);
        // 来源相关设置变化后让所有在途下载/预览的 sourceRevision 失效。
        if (SOURCE_SETTING_FIELDS.some((key) => fields.includes(key))) options.coordination.invalidateSource();
        options.syncService?.reschedule?.();
        return settingsPayload(options);
      });
      await logEvent(options.logs, 'info', 'settings', 'settings saved', { fields });
      sendJson(response, 200, payload);
    } catch (err) {
      await logEvent(options.logs, 'warn', 'settings', 'settings save failed', { fields, code: logErrorCode(err) });
      throw err;
    }
  });

  router.get(exact('/api/about'), async ({ response }) => {
    sendJson(response, 200, {
      ok: true,
      name: PACKAGE_ID,
      displayName: DISPLAY_NAME,
      version: VERSION,
      description: DESCRIPTION,
      repoUrl: REPO_URL,
    });
  });

  router.post(exact('/api/open-url'), async ({ request, response, options }) => {
    const body = await readJsonBody(request);
    const target = parseOpenUrl(body && body.url);
    try {
      const opened = await options.opener(target.href);
      if (opened?.ok) {
        await logEvent(options.logs, 'info', 'app', 'url opened', { host: target.host });
        sendJson(response, 200, { ok: true, url: target.href });
      } else {
        const reason = opened?.reason ?? 'open-failed';
        await logEvent(options.logs, 'warn', 'app', 'url open failed', { host: target.host, reason });
        sendJson(response, 200, { ok: false, reason });
      }
    } catch (err) {
      await logEvent(options.logs, 'warn', 'app', 'url open failed', { host: target.host, code: logErrorCode(err) });
      throw err;
    }
  });

  router.post(exact('/api/open-repo'), async ({ request, response, options }) => {
    request.resume?.();
    try {
      const opened = await options.opener(REPO_URL);
      if (opened?.ok) {
        await logEvent(options.logs, 'info', 'app', 'repo opened');
        sendJson(response, 200, { ok: true, url: REPO_URL });
      } else {
        const reason = opened?.reason ?? 'open-failed';
        await logEvent(options.logs, 'warn', 'app', 'repo open failed', { reason });
        sendJson(response, 200, { ok: false, reason });
      }
    } catch (err) {
      await logEvent(options.logs, 'warn', 'app', 'repo open failed', { code: logErrorCode(err) });
      throw err;
    }
  });
}
