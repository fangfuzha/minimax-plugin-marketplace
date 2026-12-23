import { MarketplaceError } from '../errors.mjs';
import { readJsonBody, sendJson } from '../http.mjs';
import { logErrorCode, logErrorReason, logEvent } from '../log-service.mjs';
import { inspectPackage } from '../packages-inspect.mjs';
import { applyInstallPackage, installPackage, previewInstallPackage } from '../packages-install.mjs';
import { exact } from '../router.mjs';

export function registerPackageRoutes(router) {
  router.post(exact('/api/package/inspect'), async ({ request, response, options }) => {
    let sourceId = null;
    let name = null;
    try {
      const body = await readJsonBody(request);
      if (typeof body.sourceId === 'string') sourceId = body.sourceId;
      if (typeof body.name === 'string') name = body.name;
      if (typeof body.sourceId !== 'string' || !body.sourceId) throw new MarketplaceError('invalid-request', '缺少 sourceId', 400);
      if (typeof body.name !== 'string' || !body.name) throw new MarketplaceError('invalid-request', '缺少 name', 400);
      if (body.version !== undefined && body.version !== null && typeof body.version !== 'string') {
        throw new MarketplaceError('invalid-request', 'version 必须是字符串', 400);
      }
      const result = await inspectPackage({
        store: options.store,
        dataDir: options.dataDir,
        sourceId: body.sourceId,
        name: body.name,
        version: body.version,
        signal: options.signal,
        settings: options.settingsStore,
        logger: options.logger,
        gitDownloader: options.gitDownloader,
        ghDownloader: options.ghDownloader,
      });
      await logEvent(options.logs, 'info', 'package', 'package inspected', {
        sourceId,
        name,
        version: result.version,
        fileCount: result.fileCount,
        warnings: Array.isArray(result.warnings) ? result.warnings.length : 0,
      });
      sendJson(response, 200, result);
    } catch (err) {
      await logEvent(options.logs, 'warn', 'package', 'package inspect failed', {
        sourceId,
        name,
        code: logErrorCode(err),
        reason: logErrorReason(err),
      });
      throw err;
    }
  });

  router.post(exact('/api/install/preview'), async ({ request, response, options }) => {
    let sourceId = null;
    let name = null;
    try {
      const body = await readJsonBody(request);
      if (typeof body.sourceId === 'string') sourceId = body.sourceId;
      if (typeof body.name === 'string') name = body.name;
      if (typeof body.sourceId !== 'string' || !body.sourceId) throw new MarketplaceError('invalid-request', '缺少 sourceId', 400);
      if (typeof body.name !== 'string' || !body.name) throw new MarketplaceError('invalid-request', '缺少 name', 400);
      if (body.version !== undefined && body.version !== null && typeof body.version !== 'string') {
        throw new MarketplaceError('invalid-request', 'version 必须是字符串', 400);
      }
      const result = await previewInstallPackage({
        store: options.store,
        dataDir: options.dataDir,
        pluginsDir: options.pluginsDir,
        settings: options.settingsStore,
        coordination: options.coordination,
        previews: options.previews,
        sourceId: body.sourceId,
        name: body.name,
        version: body.version,
        signal: options.signal,
        gitDownloader: options.gitDownloader,
        ghDownloader: options.ghDownloader,
      });
      await logEvent(options.logs, 'info', 'package', 'package previewed', {
        sourceId,
        name,
        version: result.version,
        intent: result.intent,
      });
      sendJson(response, 200, result);
    } catch (err) {
      await logEvent(options.logs, 'warn', 'package', 'package preview failed', {
        sourceId,
        name,
        code: logErrorCode(err),
        reason: logErrorReason(err),
      });
      throw err;
    }
  });

  router.post(exact('/api/install'), async ({ request, response, options }) => {
    let sourceId = null;
    let name = null;
    let mode = null;
    try {
      const body = await readJsonBody(request);
      if (typeof body.sourceId === 'string') sourceId = body.sourceId;
      if (typeof body.name === 'string') name = body.name;
      if (typeof body.mode === 'string') mode = body.mode;
      if (body.version !== undefined && body.version !== null && typeof body.version !== 'string') {
        throw new MarketplaceError('invalid-request', 'version 必须是字符串', 400);
      }
      if (body.mode !== undefined && typeof body.mode !== 'string') throw new MarketplaceError('invalid-mode', 'mode 必须是字符串', 400);

      const hasPreviewToken = typeof body.previewToken === 'string' && body.previewToken.length > 0;
      const wantsDirect = hasPreviewToken || body.mode === 'direct';
      let result;
      if (wantsDirect) {
        if (!hasPreviewToken) {
          throw new MarketplaceError(
            'confirmation-required',
            '直接安装需要先调用 /api/install/preview 并携带 previewToken',
            409,
          );
        }
        result = await applyInstallPackage({
          dataDir: options.dataDir,
          pluginsDir: options.pluginsDir,
          settings: options.settingsStore,
          coordination: options.coordination,
          previews: options.previews,
          previewToken: body.previewToken,
          confirm: body.confirm,
        });
      } else {
        if (typeof body.sourceId !== 'string' || !body.sourceId) throw new MarketplaceError('invalid-request', '缺少 sourceId', 400);
        if (typeof body.name !== 'string' || !body.name) throw new MarketplaceError('invalid-request', '缺少 name', 400);
        result = await installPackage({
          store: options.store,
          dataDir: options.dataDir,
          pluginsDir: options.pluginsDir,
          sourceId: body.sourceId,
          name: body.name,
          version: body.version,
          mode: body.mode,
          confirm: body.confirm,
          signal: options.signal,
          settings: options.settingsStore,
          gitDownloader: options.gitDownloader,
        ghDownloader: options.ghDownloader,
        });
      }
      await logEvent(options.logs, 'info', 'package', 'package installed', {
        sourceId,
        name: result.name ?? name,
        version: result.version,
        mode: result.mode,
        action: result.action ?? null,
        warnings: Array.isArray(result.warnings) ? result.warnings.length : 0,
      });
      sendJson(response, 200, result);
    } catch (err) {
      await logEvent(options.logs, 'warn', 'package', 'package install failed', {
        sourceId,
        name,
        mode,
        code: logErrorCode(err),
        reason: logErrorReason(err),
      });
      throw err;
    }
  });
}
