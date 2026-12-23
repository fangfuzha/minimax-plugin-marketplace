import { MarketplaceError } from '../errors.mjs';
import { readJsonBody, sendJson } from '../http.mjs';
import { readInstalledIcon, scanInstalledPlugins } from '../installed.mjs';
import { logErrorCode, logEvent } from '../log-service.mjs';
import { applyUpdatePackage, previewUpdatePackage, uninstallPackage } from '../packages-install.mjs';
import { clearPendingActions, readPendingActions } from '../pending-actions.mjs';
import { PLUGIN_NAME_RE } from '../paths.mjs';
import { removePluginData } from '../plugin-data.mjs';
import { exact } from '../router.mjs';

async function installedPayload(options) {
  const items = await scanInstalledPlugins(options.pluginsDir, { store: options.store, dataDir: options.dataDir });
  for (const item of items) {
    try {
      item.targetRevision = options.coordination.targetRevision(options.pluginsDir, item.name);
    } catch {
      item.targetRevision = null;
    }
  }
  const pendingActions = await readPendingActions(options.dataDir);
  return {
    items,
    pendingActions,
    sourceRevision: options.coordination.sourceRevision(),
  };
}

export function registerInstalledRoutes(router) {
  router.get(exact('/api/installed'), async ({ response, options }) => {
    const payload = await options.coordination.read(() => installedPayload(options));
    sendJson(response, 200, {
      ok: true,
      pluginsDir: options.pluginsDir,
      items: payload.items,
      installed: payload.items,
      pendingActions: payload.pendingActions,
      sourceRevision: payload.sourceRevision,
    });
  });

  router.get(exact('/api/installed/icon'), async ({ response, url, options }) => {
    const name = url.searchParams.get('name');
    if (!name) throw new MarketplaceError('invalid-request', '缺少 name', 400);
    if (!PLUGIN_NAME_RE.test(name)) throw new MarketplaceError('invalid-name', '插件名非法', 400);
    const rawVariant = url.searchParams.get('variant');
    const variant = rawVariant === null || rawVariant === 'light'
      ? 'light'
      : rawVariant === 'dark'
        ? 'dark'
        : null;
    if (!variant) throw new MarketplaceError('invalid-request', 'variant 仅支持 light/dark', 400);
    const icon = await options.coordination.read(() => readInstalledIcon(options.pluginsDir, name, variant));
    if (!icon) throw new MarketplaceError('not-found', '插件图标不存在', 404);
    response.writeHead(200, {
      'content-type': icon.contentType,
      'content-length': icon.data.length,
      'cache-control': 'private, max-age=3600',
      'x-content-type-options': 'nosniff',
    });
    response.end(icon.data);
  });

  router.post(exact('/api/uninstall'), async ({ request, response, options }) => {
    let name = null;
    let deleteData = false;
    try {
      const body = await readJsonBody(request);
      if (typeof body.name === 'string') name = body.name;
      if (typeof body.name !== 'string' || !body.name) throw new MarketplaceError('invalid-request', '缺少 name', 400);
      if (!PLUGIN_NAME_RE.test(body.name)) throw new MarketplaceError('invalid-name', '插件名非法', 400);
      if (body.deleteData !== undefined && typeof body.deleteData !== 'boolean') {
        throw new MarketplaceError('invalid-request', 'deleteData 必须为布尔值', 400);
      }
      deleteData = body.deleteData === true;
      const result = await options.coordination.write(async () => {
        const removed = await uninstallPackage({
          dataDir: options.dataDir,
          pluginsDir: options.pluginsDir,
          name: body.name,
          settings: options.settingsStore,
        });
        if (deleteData) {
          const dataResult = await removePluginData({
            dataDir: options.dataDir,
            pluginsDir: options.pluginsDir,
            name: body.name,
          });
          removed.data = {
            requested: true,
            deleted: dataResult.failed.length === 0,
            removed: dataResult.removed,
            failed: dataResult.failed,
          };
        }
        options.coordination.changed(options.pluginsDir, body.name);
        return removed;
      });
      const logMeta = { name: result.name ?? name, deleteData };
      if (deleteData) {
        logMeta.dataDeleted = result.data?.deleted === true;
        logMeta.dataFailed = result.data?.failed?.length ?? 0;
      }
      await logEvent(options.logs, 'info', 'plugin', 'plugin uninstalled', logMeta);
      sendJson(response, 200, result);
    } catch (err) {
      await logEvent(options.logs, 'warn', 'plugin', 'plugin uninstall failed', { name, code: logErrorCode(err) });
      throw err;
    }
  });

  router.post(exact('/api/update/preview'), async ({ request, response, options }) => {
    let name = null;
    try {
      const body = await readJsonBody(request);
      if (typeof body.name === 'string') name = body.name;
      if (typeof body.name !== 'string' || !body.name) throw new MarketplaceError('invalid-request', '缺少 name', 400);
      if (!PLUGIN_NAME_RE.test(body.name)) throw new MarketplaceError('invalid-name', '插件名非法', 400);
      const result = await previewUpdatePackage({
        store: options.store,
        dataDir: options.dataDir,
        pluginsDir: options.pluginsDir,
        settings: options.settingsStore,
        coordination: options.coordination,
        previews: options.previews,
        name: body.name,
        signal: options.signal,
        gitDownloader: options.gitDownloader,
        ghDownloader: options.ghDownloader,
      });
      await logEvent(
        options.logs,
        'info',
        'plugin',
        result.upToDate ? 'plugin up to date' : 'plugin update previewed',
        result.upToDate
          ? { name, version: result.version ?? null }
          : { name, fromVersion: result.installedVersion ?? null, toVersion: result.version ?? null },
      );
      sendJson(response, 200, result);
    } catch (err) {
      await logEvent(options.logs, 'warn', 'plugin', 'plugin update preview failed', {
        name,
        code: logErrorCode(err),
      });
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
      if (typeof body.previewToken !== 'string' || !body.previewToken) {
        throw new MarketplaceError('confirmation-required', '更新需要先预览并携带 previewToken', 409);
      }
      const result = await applyUpdatePackage({
        dataDir: options.dataDir,
        pluginsDir: options.pluginsDir,
        settings: options.settingsStore,
        coordination: options.coordination,
        previews: options.previews,
        name: body.name,
        previewToken: body.previewToken,
      });
      await logEvent(options.logs, 'info', 'plugin', 'plugin updated', {
        name,
        fromVersion: result.fromVersion ?? null,
        toVersion: result.toVersion ?? null,
      });
      sendJson(response, 200, result);
    } catch (err) {
      await logEvent(options.logs, 'warn', 'plugin', 'plugin update failed', { name, code: logErrorCode(err) });
      throw err;
    }
  });

  router.post(exact('/api/pending-actions/dismiss'), async ({ request, response, options }) => {
    request.resume?.();
    await options.coordination.write(() => clearPendingActions(options.dataDir));
    sendJson(response, 200, { ok: true });
  });
}
