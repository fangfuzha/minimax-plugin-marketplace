import { MarketplaceError } from '../errors.mjs';
import { readJsonBody, sendJson } from '../http.mjs';
import { logErrorCode, logErrorReason, logEvent } from '../log-service.mjs';
import { inspectPackage } from '../packages-inspect.mjs';
import { installPackage } from '../packages-install.mjs';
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

  router.post(exact('/api/install'), async ({ request, response, options }) => {
    let sourceId = null;
    let name = null;
    let mode = null;
    try {
      const body = await readJsonBody(request);
      if (typeof body.sourceId === 'string') sourceId = body.sourceId;
      if (typeof body.name === 'string') name = body.name;
      if (typeof body.mode === 'string') mode = body.mode;
      if (typeof body.sourceId !== 'string' || !body.sourceId) throw new MarketplaceError('invalid-request', '缺少 sourceId', 400);
      if (typeof body.name !== 'string' || !body.name) throw new MarketplaceError('invalid-request', '缺少 name', 400);
      if (body.version !== undefined && body.version !== null && typeof body.version !== 'string') {
        throw new MarketplaceError('invalid-request', 'version 必须是字符串', 400);
      }
      if (body.mode !== undefined && typeof body.mode !== 'string') throw new MarketplaceError('invalid-mode', 'mode 必须是字符串', 400);
      const result = await installPackage({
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
      });
      await logEvent(options.logs, 'info', 'package', 'package installed', {
        sourceId,
        name,
        version: result.version,
        mode: result.mode,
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
