import { MarketplaceError } from '../errors.mjs';
import { readJsonBody, sendJson } from '../http.mjs';
import { logErrorCode, logEvent } from '../log-service.mjs';
import { PLUGIN_NAME_RE } from '../paths.mjs';
import { buildPluginDetailsUrl } from '../reveal.mjs';
import { exact } from '../router.mjs';

export function registerRevealRoutes(router) {
  router.post(exact('/api/reveal'), async ({ request, response, options }) => {
    let name = null;
    try {
      const body = await readJsonBody(request);
      if (typeof body.name === 'string') name = body.name;
      if (typeof body.name !== 'string' || !PLUGIN_NAME_RE.test(body.name)) {
        throw new MarketplaceError('invalid-name', '插件名非法', 400);
      }
      const targetUrl = buildPluginDetailsUrl(body.name);
      const opened = await options.opener(targetUrl);
      if (opened?.ok) {
        sendJson(response, 200, { ok: true, url: targetUrl });
      } else {
        const reason = opened?.reason ?? 'open-failed';
        await logEvent(options.logs, 'warn', 'plugin', 'reveal failed', { name, reason });
        sendJson(response, 200, { ok: false, reason });
      }
    } catch (err) {
      await logEvent(options.logs, 'warn', 'plugin', 'reveal failed', { name, code: logErrorCode(err) });
      throw err;
    }
  });
}
