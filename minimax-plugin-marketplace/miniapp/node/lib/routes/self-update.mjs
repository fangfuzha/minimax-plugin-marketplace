import { sendJson } from '../http.mjs';
import { logErrorCode, logEvent } from '../log-service.mjs';
import { exact } from '../router.mjs';
import { applySelfUpdate, checkSelfUpdate } from '../self-update.mjs';

export function registerSelfUpdateRoutes(router) {
  router.post(exact('/api/self-update/check'), async ({ request, response, options }) => {
    request.resume?.();
    try {
      const result = await checkSelfUpdate({
        pluginsDir: options.pluginsDir,
        pluginRoot: options.pluginRoot,
        dataDir: options.dataDir,
        settingsStore: options.settingsStore,
        selfUpdateUrl: options.selfUpdateUrl,
        signal: options.signal,
      });
      await logEvent(options.logs, result?.error ? 'warn' : 'info', 'self-update', 'self-update checked', {
        ok: result?.ok === true,
        currentVersion: result?.currentVersion ?? null,
        latestVersion: result?.latestVersion ?? null,
        updateAvailable: result?.updateAvailable === true,
        errorCode: result?.error?.code ?? null,
      });
      sendJson(response, 200, result);
    } catch (err) {
      await logEvent(options.logs, 'warn', 'self-update', 'self-update check failed', { code: logErrorCode(err) });
      throw err;
    }
  });

  router.post(exact('/api/self-update/apply'), async ({ request, response, options }) => {
    request.resume?.();
    try {
      const result = await applySelfUpdate({
        pluginsDir: options.pluginsDir,
        pluginRoot: options.pluginRoot,
        dataDir: options.dataDir,
        settingsStore: options.settingsStore,
        signal: options.signal,
        selfUpdateUrl: options.selfUpdateUrl,
      });
      const message = result?.ok ? (result.updated ? 'self-update applied' : 'self-update up to date') : 'self-update failed';
      await logEvent(options.logs, result?.ok ? 'info' : 'warn', 'self-update', message, {
        ok: result?.ok === true,
        updated: result?.updated === true,
        upToDate: result?.upToDate === true,
        fromVersion: result?.fromVersion ?? result?.currentVersion ?? null,
        toVersion: result?.toVersion ?? result?.latestVersion ?? null,
        errorCode: result?.error?.code ?? null,
      });
      sendJson(response, 200, result);
    } catch (err) {
      await logEvent(options.logs, 'warn', 'self-update', 'self-update failed', { code: logErrorCode(err) });
      throw err;
    }
  });
}
