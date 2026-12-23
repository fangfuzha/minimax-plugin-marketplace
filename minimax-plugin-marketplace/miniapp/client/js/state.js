// Shared client state, storage keys, view/cache persistence, and formatting helpers.

export const KEY_VIEW = 'minimax-plugin-marketplace.view.v1';
export const KEY_CACHE = 'minimax-plugin-marketplace.cache.v1';
export const KEY_LANG = 'minimax-plugin-marketplace.lang.v1';
export const KEY_ACCENT = 'minimax-plugin-marketplace.accent.v1';
export const KEY_APPEARANCE = 'minimax-plugin-marketplace.appearance.v1';
export const KEY_BACKGROUND = 'minimax-plugin-marketplace.background.v1';
export const KEY_FOREGROUND = 'minimax-plugin-marketplace.foreground.v1';
export const KEY_FOREGROUND_COLOR = 'minimax-plugin-marketplace.foreground-color.v1';
export const SCHEME_PREFIX = 'https' + '://';
export const TABS = {
  market: {},
  installed: { refresh: 'refresh.installed' },
  backups: { refresh: 'refresh.backups' },
  sources: { refresh: 'refresh.sources' },
  logs: {},
  settings: {}
};
export const ACCENT_ORDER = ['system', 'purple', 'pink', 'orange', 'green'];
export const ACCENTS = {
  system: { labelKey: 'settings.accent.system' },
  purple: { labelKey: 'settings.accent.purple' },
  pink: { labelKey: 'settings.accent.pink' },
  orange: { labelKey: 'settings.accent.orange' },
  green: { labelKey: 'settings.accent.green' }
};
export const LANG_MODES = [
  { value: 'auto', labelKey: 'lang.auto' },
  { value: 'zh', labelKey: 'lang.zh' },
  { value: 'en', labelKey: 'lang.en' }
];
export const APPEARANCE_MODES = [
  { value: 'auto', labelKey: 'settings.appearance.auto' },
  { value: 'dark', labelKey: 'settings.appearance.dark' },
  { value: 'light', labelKey: 'settings.appearance.light' },
  { value: 'custom', labelKey: 'settings.appearance.custom' }
];
export const FOREGROUND_MODES = [
  { value: 'auto', labelKey: 'settings.foreground.auto' },
  { value: 'dark', labelKey: 'settings.foreground.dark' },
  { value: 'light', labelKey: 'settings.foreground.light' },
  { value: 'custom', labelKey: 'settings.foreground.custom' }
];
export const AUTO_SYNC_INTERVALS = [0, 15, 30, 60, 360, 1440];
export const STORAGE_TARGET_KEYS = ['data', 'downloads', 'cache', 'logs', 'inbox', 'tmp', 'trash', 'plugins'];
export const CLEARABLE_STORAGE_TARGETS = ['cache', 'downloads', 'trash', 'tmp', 'inbox', 'logs'];

export const state = { tab: 'market', q: '', category: '', source: '', permission: 'all', drawer: null };
export const data = {
  sources: [], sourceConflicts: [], sourcesLoaded: false, sourcesError: null,
  catalog: [], catalogAll: null, catalogLoaded: false, catalogError: null, catalogOffline: false, catalogFetching: false,
  installed: [], installedLoaded: false, installedError: null, pendingActions: [],
  backups: [], backupsLoaded: false, backupsError: null,
  catalogMeta: null,
  failures: {}, cache: { savedAt: 0, sources: null, catalogAll: null, installed: null, details: {} },
  cacheSavedAt: 0, detailCache: {}
};
export const ui = {
  openPicker: null, pendingDeleteId: null, sourceBusy: {}, addError: null, addBusy: false, revealBusy: null,
  pendingUninstallName: null, uninstallDeleteData: false, uninstallBusy: null, updateBusy: null,
  pendingInstallPreview: null, pendingUpdatePreview: null, installPreviewBusy: false, updatePreviewBusy: false,
  backupsBusy: false, pendingBackup: null, pendingBackupAction: null, focusBackups: null, pendingDismissBusy: false,
  refreshing: false, refreshWidths: {}, lastFocus: null, searchTimer: null, viewTimer: null,
  focusDrawer: null, focusSources: null, sourcesSection: 'subscriptions', sourceDetail: null, focusInstalled: null, focusConfirm: null, status: null,
  focusSettings: null, settingsSection: 'appearance',
  settingsData: null, settingsSync: null, settingsAbout: null, settingsStorage: null,
  settingsLoading: false, settingsStorageLoading: false, settingsAboutLoading: false,
  settingsError: null, settingsStorageError: null, settingsAboutError: null,
  settingsBusy: {}, settingsErrors: {}, settingsDrafts: {}, settingsNotices: {},
  syncBusy: false, syncError: null, syncReport: null,
  selfUpdateCheck: null, selfUpdateCheckedAt: 0, selfUpdateChecking: false, selfUpdateApplying: false, selfUpdateResult: null,
  marketUpdate: { updateAvailable: false, currentVersion: null, latestVersion: null, checkedAt: null, checking: false },
  settingsStorageBusy: {}, settingsStorageReport: null,
  pendingClearTarget: null, aboutBusy: false, aboutReport: null,
  selfUpdateLinkBusy: false, selfUpdateLinkReport: null,
  logsEntries: [], logsTotal: 0, logsStoreTotal: 0, logsCategories: [], logsLoaded: false, logsNextOffset: 0,
  logsLoading: false, logsLoadingMore: false, logsClearing: false, logsLevel: '', logsError: null, logsReport: null,
  logsCategory: '', logsQuery: '', logsComposing: false, logsSearchTimer: null, logsCopyTimers: {},
  pendingLogsClear: false, colorPickerOpen: false
};
export const env = { langMode: 'auto', accentMode: 'system', accentCustom: '#007aff', appearanceMode: 'auto', backgroundCustom: '', foregroundMode: 'auto', foregroundCustom: '', hostTheme: null, hostLanguage: null, currentLang: 'zh' };
export const runtime = { catalogSeq: 0 };
export const hooks = {};

function firstText() {
  for (var i = 0; i < arguments.length; i++) {
    var v = arguments[i];
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return '';
}

function formatBytes(n) {
  if (typeof n !== 'number' || !isFinite(n) || n < 0) return '—';
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  return (n / (1024 * 1024)).toFixed(1) + ' MB';
}
function formatDateTime(value) {
  if (value === null || value === undefined || value === '') return '—';
  var d = value instanceof Date ? value : new Date(value);
  if (isNaN(d.getTime())) return '—';
  try {
    return d.toLocaleString(env.currentLang === 'zh' ? 'zh-CN' : 'en-US', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  } catch (e) {
    return d.toISOString();
  }
}

function parseVersion(v) {
  var m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(String(v).trim());
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), pre: m[4] || '' };
}
function comparePrerelease(a, b) {
  if (a === b) return 0;
  if (!a) return 1;
  if (!b) return -1;
  var pa = a.split('.');
  var pb = b.split('.');
  var len = Math.max(pa.length, pb.length);
  for (var i = 0; i < len; i++) {
    var x = pa[i];
    var y = pb[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    var xn = /^\d+$/.test(x);
    var yn = /^\d+$/.test(y);
    if (xn && yn) {
      var diff = Number(x) - Number(y);
      if (diff !== 0) return diff < 0 ? -1 : 1;
    } else if (xn) {
      return -1;
    } else if (yn) {
      return 1;
    } else if (x !== y) {
      return x < y ? -1 : 1;
    }
  }
  return 0;
}
function compareSemver(a, b) {
  var pa = parseVersion(a);
  var pb = parseVersion(b);
  if (pa && pb) {
    if (pa.major !== pb.major) return pa.major - pb.major;
    if (pa.minor !== pb.minor) return pa.minor - pb.minor;
    if (pa.patch !== pb.patch) return pa.patch - pb.patch;
    return comparePrerelease(pa.pre, pb.pre);
  }
  if (pa) return 1;
  if (pb) return -1;
  return String(a) < String(b) ? -1 : (String(a) > String(b) ? 1 : 0);
}

function loadCache() {
  try {
    var raw = localStorage.getItem(KEY_CACHE);
    if (!raw) return null;
    var parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    return {
      savedAt: typeof parsed.savedAt === 'number' ? parsed.savedAt : 0,
      sources: Array.isArray(parsed.sources) ? parsed.sources : null,
      catalogAll: Array.isArray(parsed.catalogAll) ? parsed.catalogAll : null,
      installed: Array.isArray(parsed.installed) ? parsed.installed : null,
      backups: Array.isArray(parsed.backups) ? parsed.backups : null,
      details: parsed.details && typeof parsed.details === 'object' && !Array.isArray(parsed.details) ? parsed.details : {}
    };
  } catch (e) {
    return null;
  }
}
function updateCache(patch) {
  if (!data.cache || typeof data.cache !== 'object') data.cache = {};
  Object.keys(patch).forEach(function (k) { data.cache[k] = patch[k]; });
  data.cacheSavedAt = Date.now();
  data.cache.savedAt = data.cacheSavedAt;
  try { localStorage.setItem(KEY_CACHE, JSON.stringify(data.cache)); } catch (e) {}
}

function rememberDetail(key, detail) {
  data.detailCache[key] = { savedAt: Date.now(), detail: detail };
  var keys = Object.keys(data.detailCache);
  if (keys.length > 6) {
    keys.sort(function (a, b) { return (data.detailCache[a].savedAt || 0) - (data.detailCache[b].savedAt || 0); });
    keys.slice(0, keys.length - 6).forEach(function (k) { delete data.detailCache[k]; });
  }
  updateCache({ details: data.detailCache });
}

function loadView() {
  try {
    var raw = localStorage.getItem(KEY_VIEW);
    if (!raw) return null;
    var v = JSON.parse(raw);
    if (!v || typeof v !== 'object') return null;
    var tab = Object.prototype.hasOwnProperty.call(TABS, v.tab) ? v.tab : 'market';
    var drawer = null;
    if (v.drawer && typeof v.drawer === 'object' && typeof v.drawer.sourceId === 'string' && typeof v.drawer.name === 'string' && v.drawer.sourceId && v.drawer.name) {
      drawer = { sourceId: v.drawer.sourceId, name: v.drawer.name, version: typeof v.drawer.version === 'string' && v.drawer.version ? v.drawer.version : null };
    }
    return {
      tab: tab,
      q: typeof v.q === 'string' ? v.q : '',
      category: typeof v.category === 'string' ? v.category : '',
      source: typeof v.source === 'string' ? v.source : '',
      permission: ['all', 'has', 'zero', 'unknown'].indexOf(v.permission) !== -1 ? v.permission : 'all',
      drawer: drawer
    };
  } catch (e) {
    return null;
  }
}
function saveViewNow() {
  try {
    var view = {
      tab: state.tab,
      q: state.q,
      category: state.category,
      source: state.source,
      permission: state.permission,
      drawer: state.drawer ? { sourceId: state.drawer.sourceId, name: state.drawer.name, version: state.drawer.version || null } : null,
      savedAt: Date.now()
    };
    localStorage.setItem(KEY_VIEW, JSON.stringify(view));
  } catch (e) {}
}
function saveViewSoon() {
  if (ui.viewTimer) return;
  ui.viewTimer = setTimeout(function () { ui.viewTimer = null; saveViewNow(); }, 200);
}

// Refresh buttons swap their label for a spinning icon; lock the measured width so the
// button does not resize mid-flight. Renders re-apply the stored width after a rerender.
function lockRefreshWidth(key, el) {
  if (!key || !el) return 0;
  var rect = typeof el.getBoundingClientRect === 'function' ? el.getBoundingClientRect() : null;
  var width = rect && typeof rect.width === 'number' && rect.width > 0 ? rect.width : 0;
  if (!width && typeof el.offsetWidth === 'number' && el.offsetWidth > 0) width = el.offsetWidth;
  if (width > 0) ui.refreshWidths[key] = width;
  return width;
}
function refreshWidthAttr(key) {
  var width = ui.refreshWidths[key];
  return width ? ' style="width:' + width + 'px"' : '';
}
function clearRefreshWidth(key) {
  delete ui.refreshWidths[key];
}

// Which confirmation dialog is pending, if any. Lives here so dom.js can compute
// background inertness without importing dialogs.js (which imports dom.js).
function confirmKind() {
  if (ui.pendingInstallPreview) return 'install-preview';
  if (ui.pendingUpdatePreview) return 'update-preview';
  if (ui.pendingBackup) return ui.pendingBackupAction === 'delete' ? 'backup-delete' : 'backup-restore';
  if (ui.pendingUninstallName) return 'uninstall';
  if (ui.pendingDeleteId) return 'source-delete';
  if (ui.pendingClearTarget) return 'storage-clear';
  if (ui.pendingLogsClear) return 'logs-clear';
  return null;
}

export { firstText, formatBytes, formatDateTime, parseVersion, compareSemver, loadCache, updateCache, rememberDetail, loadView, saveViewNow, saveViewSoon, lockRefreshWidth, refreshWidthAttr, clearRefreshWidth, confirmKind };
