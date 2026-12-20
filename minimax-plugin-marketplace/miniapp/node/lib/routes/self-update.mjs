import { MarketplaceError } from '../errors.mjs';
import { sendJson } from '../http.mjs';
import { logErrorCode, logErrorReason, logEvent } from '../log-service.mjs';
import { exact } from '../router.mjs';
import { applySelfUpdate, checkSelfUpdate } from '../self-update.mjs';

// Last logged "update available" signature per LogService instance. Periodic checks
// must not grow the log while the update state is unchanged.
const lastUpdateSignature = new WeakMap();

function updateSignature(result) {
  return [result?.currentVersion ?? '', result?.latestVersion ?? '', result?.error?.code ?? ''].join('|');
}

async function logApplyResult(options, result, fallbackCurrentVersion = null) {
  const message = result?.ok ? (result.updated ? 'self-update applied' : 'self-update up to date') : 'self-update failed';
  await logEvent(options.logs, result?.ok ? 'info' : 'warn', 'self-update', message, {
    ok: result?.ok === true,
    updated: result?.updated === true,
    upToDate: result?.upToDate === true,
    fromVersion: result?.fromVersion ?? result?.currentVersion ?? fallbackCurrentVersion ?? null,
    toVersion: result?.toVersion ?? result?.latestVersion ?? null,
    errorCode: result?.error?.code ?? null,
  });
}

async function applyForAutoUpdate(options, check) {
  try {
    return await applySelfUpdate({
      pluginsDir: options.pluginsDir,
      pluginRoot: options.pluginRoot,
      dataDir: options.dataDir,
      settingsStore: options.settingsStore,
      signal: options.signal,
      selfUpdateUrl: options.selfUpdateUrl,
    });
  } catch (err) {
    return {
      ok: false,
      updated: false,
      upToDate: false,
      currentVersion: check?.currentVersion ?? null,
      latestVersion: check?.latestVersion ?? null,
      error: {
        code: err instanceof MarketplaceError ? err.code : logErrorCode(err),
        message: err?.message ? String(err.message) : String(err),
      },
    };
  }
}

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
      const failed = !result || result.ok !== true || Boolean(result.error);
      const updateAvailable = result?.updateAvailable === true;
      const logKey = options.logs && typeof options.logs === 'object' ? options.logs : null;
      if (failed) {
        if (logKey) lastUpdateSignature.delete(logKey);
        await logEvent(options.logs, 'warn', 'self-update', 'self-update checked', {
          ok: false,
          currentVersion: result?.currentVersion ?? null,
          latestVersion: result?.latestVersion ?? null,
          updateAvailable: false,
          errorCode: result?.error?.code ?? null,
        });
      } else if (updateAvailable) {
        const signature = updateSignature(result);
        if (!logKey || lastUpdateSignature.get(logKey) !== signature) {
          if (logKey) lastUpdateSignature.set(logKey, signature);
          await logEvent(options.logs, 'info', 'self-update', 'self-update checked', {
            ok: true,
            currentVersion: result?.currentVersion ?? null,
            latestVersion: result?.latestVersion ?? null,
            updateAvailable: true,
            errorCode: result?.error?.code ?? null,
          });
        }
      } else if (logKey) {
        // Up to date: forget the signature so a later update is logged again.
        lastUpdateSignature.delete(logKey);
      }

      // 开启自动自我更新时，检测到新版本立即应用，并把结果随检查响应返回给调用方。
      const settings = options.settingsStore?.get?.() ?? {};
      const shouldAutoUpdate =
        settings.selfUpdateEnabled === true && result?.ok === true && !result.error && updateAvailable;
      if (!shouldAutoUpdate) {
        sendJson(response, 200, result);
        return;
      }
      const autoUpdate = await applyForAutoUpdate(options, result);
      await logApplyResult(options, autoUpdate, result.currentVersion);
      const payload = { ...result, autoUpdate };
      if (autoUpdate?.ok && (autoUpdate.updated === true || autoUpdate.upToDate === true)) {
        payload.currentVersion = autoUpdate.toVersion ?? autoUpdate.currentVersion ?? result.currentVersion;
        payload.updateAvailable = false;
        payload.error = null;
      }
      sendJson(response, 200, payload);
    } catch (err) {
      await logEvent(options.logs, 'warn', 'self-update', 'self-update check failed', { code: logErrorCode(err), reason: logErrorReason(err) });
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
      await logApplyResult(options, result);
      sendJson(response, 200, result);
    } catch (err) {
      await logEvent(options.logs, 'warn', 'self-update', 'self-update failed', { code: logErrorCode(err) });
      throw err;
    }
  });
}
