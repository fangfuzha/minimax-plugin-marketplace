import { MarketplaceError } from '../errors.mjs';
import { sendJson, serveStatic } from '../http.mjs';
import { exact } from '../router.mjs';

export const VERSION = '1.30.0';

export function registerHealthRoutes(router) {
  router.get(
    (pathname) => (pathname === '/marketplace' || pathname === '/marketplace/' || pathname.startsWith('/marketplace/') ? [] : null),
    async ({ response, url, options }) => {
      const served = await serveStatic(response, options.clientDir, url.pathname);
      if (served) return;
      throw new MarketplaceError('not-found', '资源不存在', 404);
    },
  );
  router.get(exact('/api/health'), async ({ response, options }) => {
    sendJson(response, 200, { ok: true, version: VERSION, pluginsDir: options.pluginsDir, dataDir: options.dataDir });
  });
}
