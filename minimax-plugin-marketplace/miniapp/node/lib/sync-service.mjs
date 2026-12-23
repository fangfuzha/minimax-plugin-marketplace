import { join } from 'node:path';
import { MarketplaceError } from './errors.mjs';
import { scanInstalledPlugins } from './installed.mjs';
import { readJsonFile, writeJsonAtomic } from './json-file.mjs';
import { autoUpdatePackage } from './packages-install.mjs';
import { logErrorCode, logEvent } from './log-service.mjs';
import { clearDownloadsDir } from './storage.mjs';

const DEFAULT_TIMERS = {
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (id) => globalThis.clearTimeout(id),
};

const MAX_INTERVAL_MINUTES = 10080;

export class SyncService {
  constructor({
    store,
    dataDir,
    pluginsDir,
    pluginRoot,
    settingsStore,
    coordination = null,
    logs = null,
    logger = null,
    signal = null,
    timers = DEFAULT_TIMERS,
    gitDownloader = null,
    ghDownloader = null,
  } = {}) {
    this.store = store;
    this.logs = logs;
    this.dataDir = dataDir;
    this.pluginsDir = pluginsDir;
    this.pluginRoot = pluginRoot;
    this.settingsStore = settingsStore;
    this.coordination = coordination;
    this.logger = logger;
    this.timers = timers;
    this.gitDownloader = gitDownloader;
    this.ghDownloader = ghDownloader;
    this.statePath = join(dataDir, 'sync-state.json');
    this.lastSyncAt = null;
    this.lastResult = null;
    this._running = false;
    this._timer = null;
    this.disposed = false;
    this._abort = new AbortController();
    this.externalSignal = signal ?? null;
    this._onExternalAbort = () => {
      this.dispose();
    };
    if (this.externalSignal) {
      if (this.externalSignal.aborted) this.disposed = true;
      else this.externalSignal.addEventListener('abort', this._onExternalAbort, { once: true });
    }
  }

  async load() {
    const parsed = await readJsonFile(this.statePath);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      if (typeof parsed.lastSyncAt === 'string') this.lastSyncAt = parsed.lastSyncAt;
      if (parsed.lastResult && typeof parsed.lastResult === 'object' && !Array.isArray(parsed.lastResult)) {
        this.lastResult = parsed.lastResult;
      }
    }
    return this.getSummary();
  }

  get running() {
    return this._running;
  }

  getSummary() {
    return { lastSyncAt: this.lastSyncAt, lastResult: this.lastResult, running: this._running };
  }

  _settings() {
    try {
      const value = this.settingsStore?.get?.();
      return value && typeof value === 'object' ? value : {};
    } catch {
      return {};
    }
  }

  _clearTimer() {
    if (this._timer !== null && this._timer !== undefined) {
      try {
        this.timers.clearTimeout(this._timer);
      } catch {
        /* ignore */
      }
      this._timer = null;
    }
  }

  reschedule() {
    this._clearTimer();
    if (this.disposed) return;
    const minutes = this._settings().autoSyncIntervalMinutes;
    if (!Number.isInteger(minutes) || minutes <= 0) return;
    const interval = Math.min(minutes, MAX_INTERVAL_MINUTES) * 60_000;
    this._timer = this.timers.setTimeout(() => this._onTimer(), interval);
    try {
      this._timer?.unref?.();
    } catch {
      /* ignore */
    }
  }

  _onTimer() {
    this._timer = null;
    if (this.disposed) return Promise.resolve();
    if (this._running) {
      this.reschedule();
      return Promise.resolve();
    }
    return this.run({ triggeredBy: 'auto' })
      .catch(async (err) => {
        this.logger?.warn?.('marketplace.sync.failed', {
          code: err?.code,
          message: String(err?.message ?? err).slice(0, 300),
        });
        await logEvent(this.logs, 'warn', 'sync', 'sync failed', {
          triggeredBy: 'auto',
          code: logErrorCode(err),
          message: String(err?.message ?? err).slice(0, 300),
        });
      })
      .finally(() => {
        this.reschedule();
      });
  }

  async run({ triggeredBy = 'manual' } = {}) {
    if (this.disposed) throw new MarketplaceError('sync-disposed', '同步服务已停止', 503);
    if (this._running) throw new MarketplaceError('sync-busy', '同步正在进行中', 409);
    this._running = true;
    await logEvent(this.logs, 'info', 'sync', 'sync started', { triggeredBy });
    const settings = this._settings();
    const syncedAt = new Date().toISOString();
    const errors = [];
    const updatedPlugins = [];
    let sourcesRefreshed = 0;
    let sourcesFailed = 0;
    try {
      const sources = typeof this.store?.rawList === 'function' ? this.store.rawList() : [];
      for (const source of sources) {
        if (!source?.enabled) continue;
        try {
          const refreshed = await this.store.refresh(source.id);
          const status = refreshed ?? this.store.get?.(source.id) ?? null;
          if (status?.error) {
            sourcesFailed += 1;
            errors.push({
              name: status.name ?? source.name ?? source.id,
              code: status.errorCode ?? 'fetch-failed',
              message: String(status.error),
            });
          } else {
            sourcesRefreshed += 1;
          }
          if (Array.isArray(status?.children)) {
            for (const child of status.children) {
              if (child?.error) {
                errors.push({
                  name: child.name ?? child.repoUrl ?? child.id,
                  code: child.errorCode ?? 'fetch-failed',
                  message: String(child.error),
                  parentSourceId: source.id,
                });
              }
            }
          }
        } catch (err) {
          sourcesFailed += 1;
          errors.push({
            name: source.name ?? source.id,
            code: err instanceof MarketplaceError ? err.code : 'refresh-failed',
            message: err?.message ? String(err.message) : String(err),
          });
        }
      }

      if (settings.autoUpdateInstalled === true) {
        let installed = [];
        try {
          installed = await scanInstalledPlugins(this.pluginsDir, { store: this.store, dataDir: this.dataDir });
        } catch (err) {
          errors.push({
            code: 'installed-scan-failed',
            message: err?.message ? String(err.message) : String(err),
          });
        }
        for (const item of installed) {
          if (!item?.managed) continue;
          if (item.updateAvailable !== true) continue;
          const sourceId = item.marker?.source?.sourceId ?? '';
          const entryName = item.marker?.source?.entryName ?? '';
          if (!sourceId || !entryName) continue;
          try {
            const result = await autoUpdatePackage({
              store: this.store,
              dataDir: this.dataDir,
              pluginsDir: this.pluginsDir,
              coordination: this.coordination,
              name: item.name,
              signal: this._abort.signal,
              settings: this.settingsStore,
              gitDownloader: this.gitDownloader,
              ghDownloader: this.ghDownloader,
            });
            if (result?.updated === true) {
              updatedPlugins.push({
                name: item.name,
                fromVersion: result.fromVersion ?? item.version ?? null,
                toVersion: result.toVersion ?? null,
              });
            }
          } catch (err) {
            errors.push({
              name: item.name,
              code: err instanceof MarketplaceError ? err.code : 'update-failed',
              message: err?.message ? String(err.message) : String(err),
            });
          }
        }
      }

      if (settings.autoCleanDownloads === true && updatedPlugins.length > 0) {
        await clearDownloadsDir(this.dataDir).catch(() => {});
      }

      const lastResult = {
        triggeredBy,
        syncedAt,
        sourcesRefreshed,
        sourcesFailed,
        updatedPlugins,
        errors,
      };
      this.lastSyncAt = syncedAt;
      this.lastResult = lastResult;
      try {
        await writeJsonAtomic(this.statePath, { lastSyncAt: syncedAt, lastResult });
      } catch (err) {
        this.logger?.warn?.('marketplace.sync.persist-failed', {
          message: String(err?.message ?? err).slice(0, 300),
        });
      }
      await logEvent(this.logs, errors.length > 0 ? 'warn' : 'info', 'sync', 'sync completed', {
        triggeredBy,
        sourcesRefreshed,
        sourcesFailed,
        updatedPlugins: updatedPlugins.length,
        errors: errors.length,
        firstErrorCode: errors[0]?.code ?? null,
      });
      return { ok: true, ...lastResult };
    } finally {
      this._running = false;
    }
  }

  dispose() {
    if (this.disposed) {
      this._clearTimer();
      return;
    }
    this.disposed = true;
    this._clearTimer();
    try {
      this._abort.abort();
    } catch {
      /* ignore */
    }
    this.externalSignal?.removeEventListener?.('abort', this._onExternalAbort);
  }
}
