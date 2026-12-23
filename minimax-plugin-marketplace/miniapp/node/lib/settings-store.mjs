import { join } from 'node:path';
import { DEFAULT_SELF_UPDATE_URL } from './about.mjs';
import { MarketplaceError } from './errors.mjs';
import { readJsonFile, writeJsonAtomic } from './json-file.mjs';
import { isPlainObject } from './paths.mjs';

export const MAX_GITHUB_PROXY_URL_LENGTH = 2048;
export const MAX_GITHUB_PROXY_URLS = 16;
export const MAX_GITHUB_TOKEN_LENGTH = 512;
export const MAX_SYNC_INTERVAL_MINUTES = 10080;
export const DEFAULT_SYNC_INTERVAL_MINUTES = 15;
export const MIN_BACKUPS_PER_PLUGIN = 1;
export const MAX_BACKUPS_PER_PLUGIN = 20;
export const DEFAULT_BACKUPS_PER_PLUGIN = 5;
export const DOWNLOAD_METHODS = Object.freeze(['auto', 'http', 'git', 'gh']);
export const DEFAULT_DOWNLOAD_METHOD = 'auto';

// 默认 GitHub 加速源：仅在用户从未自定义过加速源时生效（见 githubProxyUrlsCustomized）。
export const DEFAULT_GITHUB_PROXY_URLS = Object.freeze(['https://gh-proxy.com/']);

export function defaultSettings() {
  return {
    schemaVersion: 1,
    githubProxyUrls: [...DEFAULT_GITHUB_PROXY_URLS],
    githubProxyUrlsCustomized: false,
    githubToken: '',
    autoCleanDownloads: false,
    autoSyncIntervalMinutes: DEFAULT_SYNC_INTERVAL_MINUTES,
    autoSyncIntervalCustomized: false,
    autoUpdateInstalled: true,
    maxBackupsPerPlugin: DEFAULT_BACKUPS_PER_PLUGIN,
    downloadMethod: DEFAULT_DOWNLOAD_METHOD,
    selfUpdateEnabled: false,
    selfUpdateUrl: DEFAULT_SELF_UPDATE_URL,
  };
}

function normalizeHttpUrl(value, code, label, maxLength = 4096) {
  if (typeof value !== 'string') throw new MarketplaceError(code, label + ' 必须是字符串', 400);
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (trimmed.length > maxLength) throw new MarketplaceError(code, label + ' 超过长度上限 ' + maxLength, 400);
  let url;
  try {
    url = new URL(trimmed);
  } catch {
    throw new MarketplaceError(code, label + ' 不是合法 URL', 400);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new MarketplaceError(code, label + ' 仅支持 http/https 地址', 400);
  }
  if (url.username || url.password) {
    throw new MarketplaceError(code, label + ' 不能包含凭据', 400);
  }
  return url;
}

export function normalizeGithubProxyUrl(value) {
  if (typeof value !== 'string') throw new MarketplaceError('invalid-github-proxy', 'GitHub 加速地址必须是字符串', 400);
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (trimmed.length > MAX_GITHUB_PROXY_URL_LENGTH) {
    throw new MarketplaceError('invalid-github-proxy', 'GitHub 加速地址超过长度上限 ' + MAX_GITHUB_PROXY_URL_LENGTH, 400);
  }
  let url;
  try {
    url = new URL(trimmed);
  } catch {
    throw new MarketplaceError('invalid-github-proxy', 'GitHub 加速地址不是合法 URL', 400);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new MarketplaceError('invalid-github-proxy', 'GitHub 加速地址仅支持 http/https', 400);
  }
  if (url.username || url.password) {
    throw new MarketplaceError('invalid-github-proxy', 'GitHub 加速地址不能包含凭据', 400);
  }
  if (url.search || url.hash) {
    throw new MarketplaceError('invalid-github-proxy', 'GitHub 加速地址不能包含查询参数或锚点', 400);
  }
  let href = url.href;
  if (!href.endsWith('/')) href += '/';
  return href;
}

export function normalizeGithubProxyUrls(value) {
  if (!Array.isArray(value)) {
    throw new MarketplaceError('invalid-github-proxy', 'GitHub 加速地址列表必须是数组', 400);
  }
  if (value.length > MAX_GITHUB_PROXY_URLS) {
    throw new MarketplaceError('invalid-github-proxy', 'GitHub 加速地址最多支持 ' + MAX_GITHUB_PROXY_URLS + ' 个', 400);
  }
  const out = [];
  const seen = new Set();
  for (const item of value) {
    const normalized = normalizeGithubProxyUrl(item);
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    out.push(normalized);
  }
  return out;
}

function normalizeStoredGithubProxyUrls(raw) {
  let candidates = null;
  if (Array.isArray(raw.githubProxyUrls)) candidates = raw.githubProxyUrls.slice(0, MAX_GITHUB_PROXY_URLS);
  else if (typeof raw.githubProxyUrl === 'string') candidates = [raw.githubProxyUrl];
  if (!candidates) return [];
  const out = [];
  const seen = new Set();
  for (const item of candidates) {
    try {
      const normalized = normalizeGithubProxyUrl(item);
      if (!normalized || seen.has(normalized)) continue;
      seen.add(normalized);
      out.push(normalized);
    } catch {
      /* ignore invalid stored proxy entry */
    }
  }
  return out;
}

export function normalizeGithubToken(value) {
  if (typeof value !== 'string') throw new MarketplaceError('invalid-github-token', 'GitHub Token 必须是字符串', 400);
  if (value.length === 0) return null;
  if (value.length > MAX_GITHUB_TOKEN_LENGTH) {
    throw new MarketplaceError('invalid-github-token', 'GitHub Token 超过长度上限 ' + MAX_GITHUB_TOKEN_LENGTH, 400);
  }
  if (/\s/.test(value)) throw new MarketplaceError('invalid-github-token', 'GitHub Token 不能包含空白字符', 400);
  return value;
}

export function normalizeSelfUpdateUrl(value) {
  const url = normalizeHttpUrl(value, 'invalid-self-update-url', '自我更新地址');
  return url ? url.href : '';
}

export function normalizeStoredSettings(raw) {
  const defaults = defaultSettings();
  if (!isPlainObject(raw)) return defaults;
  const out = { ...defaults };
  const storedProxyUrls = normalizeStoredGithubProxyUrls(raw);
  if (raw.githubProxyUrlsCustomized === true) {
    // 用户显式保存过（可能清空为 []），保持原样，不再回落默认。
    out.githubProxyUrls = storedProxyUrls;
    out.githubProxyUrlsCustomized = true;
  } else if (storedProxyUrls.length > 0) {
    // 历史设置中的自定义加速源：保留并视为已自定义。
    out.githubProxyUrls = storedProxyUrls;
    out.githubProxyUrlsCustomized = true;
  } else {
    // 空数组/空串/缺失/全部非法：启用默认加速源。
    out.githubProxyUrls = [...DEFAULT_GITHUB_PROXY_URLS];
    out.githubProxyUrlsCustomized = false;
  }
  if (typeof raw.githubToken === 'string') {
    try {
      const token = normalizeGithubToken(raw.githubToken);
      out.githubToken = token ?? '';
    } catch {
      out.githubToken = '';
    }
  }
  for (const key of ['autoCleanDownloads', 'autoUpdateInstalled', 'selfUpdateEnabled']) {
    if (typeof raw[key] === 'boolean') out[key] = raw[key];
  }
  out.downloadMethod = DOWNLOAD_METHODS.includes(raw.downloadMethod) ? raw.downloadMethod : DEFAULT_DOWNLOAD_METHOD;
  out.maxBackupsPerPlugin =
    Number.isInteger(raw.maxBackupsPerPlugin) &&
    raw.maxBackupsPerPlugin >= MIN_BACKUPS_PER_PLUGIN &&
    raw.maxBackupsPerPlugin <= MAX_BACKUPS_PER_PLUGIN
      ? raw.maxBackupsPerPlugin
      : DEFAULT_BACKUPS_PER_PLUGIN;
  // 自动同步间隔迁移：显式标记过的设置（含显式 0 关闭）原样保留；旧文件中的
  // 正整数视为用户自定义；旧默认 0 或非法值迁移为新的默认间隔。
  if (raw.autoSyncIntervalCustomized === true) {
    const stored = raw.autoSyncIntervalMinutes;
    out.autoSyncIntervalMinutes =
      Number.isInteger(stored) && stored >= 0 && stored <= MAX_SYNC_INTERVAL_MINUTES
        ? stored
        : DEFAULT_SYNC_INTERVAL_MINUTES;
    out.autoSyncIntervalCustomized = true;
  } else if (
    Number.isInteger(raw.autoSyncIntervalMinutes) &&
    raw.autoSyncIntervalMinutes >= 1 &&
    raw.autoSyncIntervalMinutes <= MAX_SYNC_INTERVAL_MINUTES
  ) {
    out.autoSyncIntervalMinutes = raw.autoSyncIntervalMinutes;
    out.autoSyncIntervalCustomized = true;
  } else {
    out.autoSyncIntervalMinutes = DEFAULT_SYNC_INTERVAL_MINUTES;
    out.autoSyncIntervalCustomized = false;
  }
  // 自我更新地址固定为官方仓库：忽略历史存储中的自定义值（含非法值）。
  out.selfUpdateUrl = DEFAULT_SELF_UPDATE_URL;
  return out;
}

export class SettingsStore {
  constructor({ dataDir = null, filePath = null } = {}) {
    this.filePath = filePath ?? join(dataDir, 'settings.json');
    this.settings = defaultSettings();
    this._chain = Promise.resolve();
  }

  async load() {
    const parsed = await readJsonFile(this.filePath);
    this.settings = normalizeStoredSettings(parsed);
    return this.get();
  }

  get() {
    return { ...this.settings, githubProxyUrls: [...this.settings.githubProxyUrls] };
  }

  publicSettings() {
    return {
      githubProxyUrls: [...this.settings.githubProxyUrls],
      githubTokenConfigured: typeof this.settings.githubToken === 'string' && this.settings.githubToken.length > 0,
      autoCleanDownloads: this.settings.autoCleanDownloads,
      autoSyncIntervalMinutes: this.settings.autoSyncIntervalMinutes,
      autoUpdateInstalled: this.settings.autoUpdateInstalled,
      maxBackupsPerPlugin: this.settings.maxBackupsPerPlugin,
      downloadMethod: this.settings.downloadMethod,
      selfUpdateEnabled: this.settings.selfUpdateEnabled,
      selfUpdateUrl: DEFAULT_SELF_UPDATE_URL,
    };
  }

  update(patch) {
    const run = () => this._update(patch);
    const next = this._chain.then(run, run);
    this._chain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  async _update(patch) {
    const input = isPlainObject(patch) ? patch : {};
    const next = { ...this.settings };

    if (input.githubProxyUrls !== undefined) {
      next.githubProxyUrls = normalizeGithubProxyUrls(input.githubProxyUrls);
      next.githubProxyUrlsCustomized = true;
    } else if (input.githubProxyUrl !== undefined) {
      const legacy = normalizeGithubProxyUrl(input.githubProxyUrl);
      next.githubProxyUrls = legacy ? [legacy] : [];
      next.githubProxyUrlsCustomized = true;
    }
    if (input.githubTokenClear === true) {
      next.githubToken = '';
    } else if (input.githubToken !== undefined && input.githubToken !== null && input.githubToken !== '') {
      const token = normalizeGithubToken(input.githubToken);
      if (token !== null) next.githubToken = token;
    }
    for (const key of ['autoCleanDownloads', 'autoUpdateInstalled', 'selfUpdateEnabled']) {
      if (input[key] !== undefined) {
        if (typeof input[key] !== 'boolean') {
          throw new MarketplaceError('invalid-settings', key + ' 必须是布尔值', 400);
        }
        next[key] = input[key];
      }
    }
    if (input.maxBackupsPerPlugin !== undefined) {
      const value = input.maxBackupsPerPlugin;
      if (!Number.isInteger(value) || value < MIN_BACKUPS_PER_PLUGIN || value > MAX_BACKUPS_PER_PLUGIN) {
        throw new MarketplaceError(
          'invalid-settings',
          'maxBackupsPerPlugin 必须是 ' + MIN_BACKUPS_PER_PLUGIN + '..' + MAX_BACKUPS_PER_PLUGIN + ' 的整数',
          400,
        );
      }
      next.maxBackupsPerPlugin = value;
    }
    if (input.downloadMethod !== undefined) {
      if (!DOWNLOAD_METHODS.includes(input.downloadMethod)) {
        throw new MarketplaceError('invalid-settings', 'downloadMethod 必须是 auto、http、git 或 gh', 400);
      }
      next.downloadMethod = input.downloadMethod;
    }
    if (input.autoSyncIntervalMinutes !== undefined) {
      const value = input.autoSyncIntervalMinutes;
      if (!Number.isInteger(value) || value < 0 || value > MAX_SYNC_INTERVAL_MINUTES) {
        throw new MarketplaceError(
          'invalid-sync-interval',
          'autoSyncIntervalMinutes 必须是 0..' + MAX_SYNC_INTERVAL_MINUTES + ' 的整数',
          400,
        );
      }
      next.autoSyncIntervalMinutes = value;
      next.autoSyncIntervalCustomized = true;
    }
    // selfUpdateUrl 固定为官方仓库，不接受 API 修改（旧客户端传入时静默忽略）。
    next.selfUpdateUrl = DEFAULT_SELF_UPDATE_URL;

    await writeJsonAtomic(this.filePath, { ...next, schemaVersion: 1 });
    this.settings = next;
    return this.get();
  }
}
