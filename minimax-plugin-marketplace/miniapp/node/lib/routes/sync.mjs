import { sendJson } from '../http.mjs';
import { logErrorCode, logEvent } from '../log-service.mjs';
import { exact } from '../router.mjs';

export function registerSyncRoutes(router) {
  router.post(exact('/api/sync'), async ({ request, response, options }) => {
    request.resume?.();
    try {
      const result = await options.syncService.run({ triggeredBy: 'manual' });
      sendJson(response, 200, result);
    } catch (err) {
      await logEvent(options.logs, 'warn', 'sync', 'sync failed', { triggeredBy: 'manual', code: logErrorCode(err) });
      throw err;
    }
  });
}
