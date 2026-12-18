import { mkdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { createRequestListener } from './lib/http.mjs';
import { resolvePluginsDir } from './lib/plugins-dir.mjs';
import { setAllowPrivateNetwork } from './lib/net.mjs';
import { openDirectory, openExternal } from './lib/reveal.mjs';
import { createRouter } from './lib/router.mjs';
import { registerCatalogRoutes } from './lib/routes/catalog.mjs';
import { VERSION, registerHealthRoutes } from './lib/routes/health.mjs';
import { registerLogRoutes } from './lib/routes/logs.mjs';
import { LogService, logEvent } from './lib/log-service.mjs';
import { registerInstalledRoutes } from './lib/routes/installed.mjs';
import { registerPackageRoutes } from './lib/routes/packages.mjs';
import { registerRevealRoutes } from './lib/routes/reveal.mjs';
import { registerSelfUpdateRoutes } from './lib/routes/self-update.mjs';
import { registerSettingsRoutes } from './lib/routes/settings.mjs';
import { registerSourceRoutes } from './lib/routes/sources.mjs';
import { registerStorageRoutes } from './lib/routes/storage.mjs';
import { registerSyncRoutes } from './lib/routes/sync.mjs';
import { SettingsStore } from './lib/settings-store.mjs';
import { BUILTIN_LIST_FILENAME, SourceStore, builtinRemoteListUrls } from './lib/source-store.mjs';
import { SyncService } from './lib/sync-service.mjs';

export async function start(context) {
  const pluginRoot = resolve(context.pluginRoot);
  const dataDir = resolve(context.dataDir);
  const pluginsDir = resolvePluginsDir({ pluginRoot, dataDir });
  const clientDir = join(pluginRoot, 'miniapp', 'client');
  const logger = context.logger;
  // 仅测试/显式宿主配置放开私网抓取；生产默认禁止（SSRF 防护）。
  setAllowPrivateNetwork(context.allowPrivateNetwork === true);
  const host = context.listen.host ?? '127.0.0.1';
  const opener = typeof context.openExternal === 'function' ? context.openExternal : openExternal;
  // Host openExternal handlers are URL deep-link openers; only an explicit host openDirectory may open local folders.
  const directoryOpener = typeof context.openDirectory === 'function' ? context.openDirectory : openDirectory;

  await mkdir(dataDir, { recursive: true });
  await mkdir(join(dataDir, 'cache'), { recursive: true });
  await mkdir(join(dataDir, 'downloads'), { recursive: true });
  await mkdir(join(dataDir, 'inbox'), { recursive: true });
  await mkdir(join(dataDir, 'tmp'), { recursive: true });
  await mkdir(join(dataDir, 'trash'), { recursive: true });

  const logs = new LogService({ dataDir });
  await logs.load();

  const settingsStore = new SettingsStore({ dataDir });
  await settingsStore.load();

  const store = new SourceStore({
    dataDir,
    settings: settingsStore,
    builtinListPath: join(pluginRoot, BUILTIN_LIST_FILENAME),
    // 内置订阅源 = 安装目录自带清单 + 官方仓库远程清单（失败静默降级）。
    remoteListUrls: builtinRemoteListUrls(),
  });
  await store.load();

  // 自我更新地址固定为官方仓库；仅测试可通过 start({ resolveSelfUpdateUrl }) 注入。
  const selfUpdateUrl =
    typeof context.resolveSelfUpdateUrl === 'function'
      ? context.resolveSelfUpdateUrl
      : typeof context.selfUpdateUrl === 'string'
        ? context.selfUpdateUrl
        : null;

  const internalAbort = new AbortController();
  const syncService = new SyncService({
    store,
    dataDir,
    pluginsDir,
    pluginRoot,
    settingsStore,
    logger,
    logs,
    signal: internalAbort.signal,
    selfUpdateUrl,
  });
  await syncService.load();
  syncService.reschedule();

  const options = {
    pluginRoot,
    dataDir,
    pluginsDir,
    clientDir,
    store,
    settingsStore,
    syncService,
    logs,
    logger,
    opener,
    directoryOpener,
    selfUpdateUrl,
    signal: internalAbort.signal,
  };

  const router = createRouter();
  registerHealthRoutes(router);
  registerSourceRoutes(router);
  registerCatalogRoutes(router);
  registerInstalledRoutes(router);
  registerPackageRoutes(router);
  registerRevealRoutes(router);
  registerSettingsRoutes(router);
  registerSyncRoutes(router);
  registerSelfUpdateRoutes(router);
  registerStorageRoutes(router);
  registerLogRoutes(router);
  const server = createServer(createRequestListener(router, options));

  await new Promise((resolveListen, rejectListen) => {
    const onError = (error) => rejectListen(error);
    server.once('error', onError);
    server.listen(context.listen.port, host, () => {
      server.off('error', onError);
      resolveListen();
    });
  });
  const address = server.address();
  const port = address && typeof address === 'object' ? address.port : context.listen.port;
  logger?.info?.('marketplace.listening', { port });
  await logEvent(logs, 'info', 'app', 'started', { port, version: VERSION });

  let disposal = null;
  const dispose = () => {
    if (disposal) return disposal;
    context.signal?.removeEventListener?.('abort', onAbort);
    syncService.dispose();
    store.dispose?.();
    internalAbort.abort();
    disposal = new Promise((resolveClose) => {
      try {
        server.close(() => resolveClose());
      } catch {
        resolveClose();
        return;
      }
      server.closeAllConnections?.();
    }).then(async () => {
      try {
        await logs.dispose();
      } catch {
        /* ignore log flush failures */
      }
    });
    return disposal;
  };
  const onAbort = () => {
    void dispose().catch(() => undefined);
  };
  if (context.signal) {
    context.signal.addEventListener('abort', onAbort, { once: true });
    if (context.signal.aborted) await dispose();
  }

  return { dispose, port, url: 'http://' + host + ':' + port };
}
