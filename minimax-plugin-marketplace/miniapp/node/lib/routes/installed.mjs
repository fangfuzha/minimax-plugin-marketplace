import { MarketplaceError } from '../errors.mjs';
import { readJsonBody, sendJson } from '../http.mjs';
import { scanInstalledPlugins } from '../installed.mjs';
import { logErrorCode, logEvent } from '../log-service.mjs';
import { uninstallPackage, updatePackage } from '../packages-install.mjs';
import { PLUGIN_NAME_RE } from '../paths.mjs';
import { exact } from '../router.mjs';

export function registerInstalledRoutes(router) {
  router.get(exact('/api/installed'), async ({ response, options }) => {
    const items = await scanInstalledPlugins(options.pluginsDir, { store: options.store });
    sendJson(response, 200, { ok: true, pluginsDir: options.pluginsDir, items, installed: items });
  });

  router.post(exact('/api/uninstall'), async ({ request, response, options }) => {
    let name = null;
    try {
      const body = await readJsonBody(request);
      if (typeof body.name === 'string') name = body.name;
      if (typeof body.name !== 'string' || !body.name) throw new MarketplaceError('invalid-request', '缺少 name', 400);
      if (!PLUGIN_NAME_RE.test(body.name)) throw new MarketplaceError('invalid-name', '插件名非法', 400);
      const result = await uninstallPackage({
        dataDir: options.dataDir,
        pluginsDir: options.pluginsDir,
        name: body.name,
      });
      await logEvent(options.logs, 'info', 'plugin', 'plugin uninstalled', { name: result.name ?? name });
      sendJson(response, 200, result);
    } catch (err) {
      await logEvent(options.logs, 'warn', 'plugin', 'plugin uninstall failed', { name, code: logErrorCode(err) });
      throw err;
    }
  });

  router.post(exact('/api/update'), async ({ request, response, options }) => {
    let name = null;
    try {
      const body = await readJsonBody(request);
      if (typeof body.name === 'string') name = body.name;
      if (typeof body.name !== 'string' || !body.name) throw new MarketplaceError('invalid-request', '缺少 name', 400);
      if (!PLUGIN_NAME_RE.test(body.name)) throw new MarketplaceError('invalid-name', '插件名非法', 400);
      const result = await updatePackage({
        store: options.store,
        dataDir: options.dataDir,
        pluginsDir: options.pluginsDir,
        name: body.name,
        signal: options.signal,
        settings: options.settingsStore,
      });
      if (result?.updated === true) {
        await logEvent(options.logs, 'info', 'plugin', 'plugin updated', {
          name,
          fromVersion: result.fromVersion ?? null,
          toVersion: result.toVersion ?? null,
        });
      } else {
        await logEvent(options.logs, 'info', 'plugin', 'plugin up to date', {
          name,
          version: result?.version ?? null,
        });
      }
      sendJson(response, 200, result);
    } catch (err) {
      await logEvent(options.logs, 'warn', 'plugin', 'plugin update failed', { name, code: logErrorCode(err) });
      throw err;
    }
  });
}
