// Settings data loading and server actions (settings, sync, self-update, storage, about).
import { ui, hooks, lockRefreshWidth, clearRefreshWidth } from '../../state.js';
import { apiFetch, toErrorInfo, validateSettingsResponse } from '../../api.js';
import { errorText } from '../../i18n/index.js';
import { renderUpdateIndicators } from '../../update-indicator.js';

var seq = { settings: 0, storage: 0, about: 0 };
var saveChain = Promise.resolve();

function rerender() {
  if (typeof hooks.renderSettings === 'function') hooks.renderSettings();
}
function reasonFrom(err) {
  var details = err && err.details && typeof err.details === 'object' ? err.details : null;
  if (details && typeof details.reason === 'string' && details.reason) return details.reason;
  return errorText(err);
}
function clearFieldError(field) {
  if (field && ui.settingsErrors[field]) delete ui.settingsErrors[field];
}

function applyMarketUpdate(check) {
  if (!check || check.ok !== true || check.error) return false;
  ui.marketUpdate.updateAvailable = check.updateAvailable === true;
  if (check.currentVersion) ui.marketUpdate.currentVersion = check.currentVersion;
  if (check.latestVersion) ui.marketUpdate.latestVersion = check.latestVersion;
  ui.marketUpdate.checkedAt = Date.now();
  return true;
}
function clearMarketUpdate() {
  ui.marketUpdate.updateAvailable = false;
  ui.marketUpdate.checkedAt = Date.now();
  // Drop any stale manual check so the sync pane cannot keep showing "update available" after apply.
  if (ui.selfUpdateCheck && ui.selfUpdateCheck.updateAvailable) {
    ui.selfUpdateCheck = {
      ok: true,
      currentVersion: ui.marketUpdate.currentVersion || null,
      latestVersion: ui.marketUpdate.latestVersion || ui.marketUpdate.currentVersion || null,
      updateAvailable: false,
      error: null
    };
  }
  ui.selfUpdateCheckedAt = Date.now();
}

// Background self-update check: never surfaces a toast or error UI, only the red dot on success.
async function refreshMarketUpdateStatus(options) {
  var opts = options || {};
  if (ui.marketUpdate.checking) return false;
  var now = Date.now();
  if (opts.minIntervalMs && ui.marketUpdate.checkedAt && now - ui.marketUpdate.checkedAt < opts.minIntervalMs) return false;
  ui.marketUpdate.checking = true;
  try {
    var res = await apiFetch('/api/self-update/check', { method: 'POST' });
    var check = res && typeof res === 'object' ? res : null;
    // A 200 response can still describe a failed check; throttle those too without touching availability.
    if (!applyMarketUpdate(check)) ui.marketUpdate.checkedAt = Date.now();
    // With auto self-update on, the server applies the update during the check. Remember its outcome for
    // the settings page; the background check stays silent and the top-level result already cleared the dot.
    if (check && check.autoUpdate && typeof check.autoUpdate === 'object') ui.selfUpdateResult = check.autoUpdate;
    return true;
  } catch (err) {
    // Record the attempt so focus/visibility events stay throttled, but keep the last known availability.
    ui.marketUpdate.checkedAt = Date.now();
    return false;
  } finally {
    ui.marketUpdate.checking = false;
    renderUpdateIndicators();
  }
}

async function refreshSettings() {
  var mySeq = ++seq.settings;
  ui.settingsLoading = true;
  rerender();
  try {
    var payload = await apiFetch('/api/settings');
    if (mySeq !== seq.settings) return false;
    var validated = validateSettingsResponse(payload);
    ui.settingsData = validated.settings;
    ui.settingsSync = validated.sync;
    ui.settingsError = null;
    return true;
  } catch (err) {
    if (mySeq !== seq.settings) return false;
    ui.settingsError = toErrorInfo(err);
    return false;
  } finally {
    if (mySeq === seq.settings) {
      ui.settingsLoading = false;
      rerender();
    }
  }
}

async function refreshStorage(button) {
  var mySeq = ++seq.storage;
  lockRefreshWidth('storage', button);
  ui.settingsStorageLoading = true;
  rerender();
  try {
    var payload = await apiFetch('/api/storage');
    if (mySeq !== seq.storage) return false;
    ui.settingsStorage = payload && Array.isArray(payload.dirs) ? { dirs: payload.dirs, totalSizeBytes: payload.totalSizeBytes } : null;
    ui.settingsStorageError = null;
    return true;
  } catch (err) {
    if (mySeq !== seq.storage) return false;
    ui.settingsStorageError = toErrorInfo(err);
    return false;
  } finally {
    if (mySeq === seq.storage) {
      ui.settingsStorageLoading = false;
      clearRefreshWidth('storage');
      rerender();
    }
  }
}

async function refreshAbout() {
  var mySeq = ++seq.about;
  ui.settingsAboutLoading = true;
  rerender();
  try {
    var payload = await apiFetch('/api/about');
    if (mySeq !== seq.about) return false;
    ui.settingsAbout = payload && typeof payload === 'object' ? payload : null;
    ui.settingsAboutError = null;
    return true;
  } catch (err) {
    if (mySeq !== seq.about) return false;
    ui.settingsAboutError = toErrorInfo(err);
    return false;
  } finally {
    if (mySeq === seq.about) {
      ui.settingsAboutLoading = false;
      rerender();
    }
  }
}

function loadSettingsBundle() {
  return Promise.all([refreshSettings(), refreshStorage(), refreshAbout()]).catch(function () {});
}

function saveSettings(patch, options) {
  var opts = options || {};
  var field = opts.field || 'general';
  var busyKey = opts.busyKey || field;
  var run = async function () {
    ui.settingsBusy[busyKey] = true;
    clearFieldError(field);
    rerender();
    try {
      var payload = await apiFetch('/api/settings', { method: 'POST', body: patch });
      ui.settingsData = payload && payload.settings ? payload.settings : ui.settingsData;
      ui.settingsSync = payload && payload.sync ? payload.sync : ui.settingsSync;
      clearFieldError(field);
      if (typeof opts.onSuccess === 'function') opts.onSuccess(payload);
      return true;
    } catch (err) {
      ui.settingsErrors[field] = toErrorInfo(err);
      if (typeof opts.onError === 'function') opts.onError(err);
      return false;
    } finally {
      ui.settingsBusy[busyKey] = false;
      rerender();
    }
  };
  var next = saveChain.then(run, run);
  saveChain = next.then(function () { return undefined; }, function () { return undefined; });
  return next;
}

function rememberSettingDraft(kind, value) {
  if (kind === 'githubProxyUrls') ui.settingsDrafts[kind] = String(value === undefined || value === null ? '' : value);
}

function parseProxyList(rawValue) {
  var text = String(rawValue === undefined || rawValue === null ? '' : rawValue);
  var lines = text.split(/\r?\n/);
  var out = [];
  for (var i = 0; i < lines.length; i++) {
    var value = lines[i].trim();
    if (!value) continue;
    if (out.indexOf(value) === -1) out.push(value);
  }
  return out;
}

function sameProxyList(a, b) {
  if (a.length !== b.length) return false;
  for (var i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function commitGithubProxyUrls(rawValue) {
  if (!ui.settingsData || ui.settingsBusy.githubProxyUrls) return Promise.resolve(false);
  var rawText = String(rawValue === undefined || rawValue === null ? '' : rawValue);
  var next = parseProxyList(rawText);
  var current = Array.isArray(ui.settingsData.githubProxyUrls) ? ui.settingsData.githubProxyUrls : [];
  if (sameProxyList(next, current)) {
    ui.settingsDrafts.githubProxyUrls = null;
    if (ui.settingsErrors.githubProxyUrls) { delete ui.settingsErrors.githubProxyUrls; rerender(); }
    return Promise.resolve(true);
  }
  ui.settingsDrafts.githubProxyUrls = rawText;
  return saveSettings({ githubProxyUrls: next }, {
    field: 'githubProxyUrls',
    busyKey: 'githubProxyUrls',
    onSuccess: function () {
      ui.settingsDrafts.githubProxyUrls = null;
      ui.settingsNotices.network = 'settings.saved';
    }
  });
}

function commitGithubToken(rawValue) {
  if (!ui.settingsData || ui.settingsBusy.githubToken) return Promise.resolve(false);
  var value = String(rawValue === undefined || rawValue === null ? '' : rawValue);
  if (!value) return Promise.resolve(false);
  return saveSettings({ githubToken: value }, {
    field: 'githubToken',
    busyKey: 'githubToken',
    onSuccess: function () {
      ui.settingsNotices.token = 'settings.network.tokenSaved';
    }
  });
}

function clearGithubToken() {
  if (!ui.settingsData || ui.settingsBusy.githubToken) return Promise.resolve(false);
  ui.settingsNotices.token = null;
  return saveSettings({ githubTokenClear: true }, {
    field: 'githubToken',
    busyKey: 'githubToken',
    onSuccess: function () {
      ui.settingsNotices.token = 'settings.network.tokenCleared';
    }
  });
}

function commitSettingInput(kind, rawValue) {
  if (kind === 'githubProxyUrls') return commitGithubProxyUrls(rawValue);
  if (kind === 'githubToken') return commitGithubToken(rawValue);
  return Promise.resolve(false);
}

function setSyncInterval(value) {
  if (!ui.settingsData || ui.settingsBusy.syncInterval) return Promise.resolve(false);
  var minutes = Number(value);
  if (!isFinite(minutes) || Math.floor(minutes) !== minutes || minutes < 0) return Promise.resolve(false);
  if (ui.settingsData.autoSyncIntervalMinutes === minutes) return Promise.resolve(true);
  return saveSettings({ autoSyncIntervalMinutes: minutes }, {
    field: 'syncInterval',
    busyKey: 'syncInterval',
    onSuccess: function () { ui.settingsNotices.sync = 'settings.saved'; }
  });
}

function setMaxBackups(value) {
  if (!ui.settingsData || ui.settingsBusy.maxBackups) return Promise.resolve(false);
  var count = Number(value);
  if (!isFinite(count) || Math.floor(count) !== count || count < 1) return Promise.resolve(false);
  if (ui.settingsData.maxBackupsPerPlugin === count) return Promise.resolve(true);
  return saveSettings({ maxBackupsPerPlugin: count }, {
    field: 'maxBackups',
    busyKey: 'maxBackups',
    onSuccess: function () { ui.settingsNotices.storage = 'settings.saved'; }
  });
}

function setDownloadMethod(value) {
  if (!ui.settingsData || ui.settingsBusy.downloadMethod) return Promise.resolve(false);
  var method = String(value);
  if (method !== 'auto' && method !== 'http' && method !== 'git' && method !== 'gh') return Promise.resolve(false);
  if (ui.settingsData.downloadMethod === method) return Promise.resolve(true);
  return saveSettings({ downloadMethod: method }, {
    field: 'downloadMethod',
    busyKey: 'downloadMethod',
    onSuccess: function () { ui.settingsNotices.network = 'settings.saved'; }
  });
}

function toggleSettingBoolean(key, next) {
  if (!ui.settingsData || ui.settingsBusy[key]) return Promise.resolve(false);
  var patch = {};
  patch[key] = !!next;
  return saveSettings(patch, {
    field: key,
    busyKey: key,
    onSuccess: function () {
      if (key === 'autoCleanDownloads') ui.settingsNotices.storage = 'settings.saved';
      else ui.settingsNotices.sync = 'settings.saved';
    }
  }).then(function (saved) {
    // Enabling auto self-update takes effect immediately: check now so a new release is applied right away.
    if (saved && key === 'selfUpdateEnabled' && next === true) {
      return runSelfUpdateCheck().then(function () { return saved; });
    }
    return saved;
  });
}

async function runSyncNow() {
  if (ui.syncBusy) return false;
  ui.syncBusy = true;
  ui.syncError = null;
  ui.syncReport = null;
  rerender();
  try {
    var body = await apiFetch('/api/sync', { method: 'POST' });
    var updatedPlugins = body && Array.isArray(body.updatedPlugins) ? body.updatedPlugins : [];
    var errors = body && Array.isArray(body.errors) ? body.errors : [];
    ui.settingsSync = {
      lastSyncAt: body && body.syncedAt ? body.syncedAt : null,
      lastResult: {
        triggeredBy: body ? body.triggeredBy : 'manual',
        syncedAt: body ? body.syncedAt : null,
        sourcesRefreshed: body && typeof body.sourcesRefreshed === 'number' ? body.sourcesRefreshed : 0,
        sourcesFailed: body && typeof body.sourcesFailed === 'number' ? body.sourcesFailed : 0,
        updatedPlugins: updatedPlugins,
        errors: errors
      },
      running: false
    };
    ui.syncReport = {
      kind: errors.length > 0 ? 'warning' : 'success',
      sourcesRefreshed: body && typeof body.sourcesRefreshed === 'number' ? body.sourcesRefreshed : 0,
      updatedPlugins: updatedPlugins.length,
      errors: errors.length,
      firstError: errors.length > 0 ? errors[0] : null
    };
    if (typeof hooks.refreshAfterSync === 'function') {
      try { await hooks.refreshAfterSync(); } catch (e) { /* ignore refresh errors */ }
    }
    refreshSettings();
    refreshStorage();
    refreshAbout();
    return true;
  } catch (err) {
    ui.syncError = toErrorInfo(err);
    return false;
  } finally {
    ui.syncBusy = false;
    rerender();
  }
}

async function runSelfUpdateCheck() {
  if (ui.selfUpdateChecking) return false;
  ui.selfUpdateChecking = true;
  clearFieldError('selfUpdateCheck');
  ui.selfUpdateResult = null;
  rerender();
  try {
    var res = await apiFetch('/api/self-update/check', { method: 'POST' });
    ui.selfUpdateCheck = res && typeof res === 'object' ? res : null;
    ui.selfUpdateCheckedAt = Date.now();
    clearFieldError('selfUpdateCheck');
    if (ui.selfUpdateCheck && ui.selfUpdateCheck.ok === true && !ui.selfUpdateCheck.error) {
      applyMarketUpdate(ui.selfUpdateCheck);
    }
    // An auto-update attempt rides along with the check: keep its report and refresh the views it changed.
    if (ui.selfUpdateCheck && ui.selfUpdateCheck.autoUpdate && typeof ui.selfUpdateCheck.autoUpdate === 'object') {
      ui.selfUpdateResult = ui.selfUpdateCheck.autoUpdate;
      if (ui.selfUpdateResult.ok === true && ui.selfUpdateResult.updated === true) {
        await refreshAbout();
        await refreshSettings();
        await refreshStorage();
      }
    }
    return true;
  } catch (err) {
    ui.selfUpdateCheck = {
      ok: false,
      currentVersion: ui.marketUpdate.currentVersion || null,
      latestVersion: ui.marketUpdate.latestVersion || null,
      updateAvailable: ui.marketUpdate.updateAvailable === true,
      error: toErrorInfo(err)
    };
    ui.selfUpdateCheckedAt = Date.now();
    ui.settingsErrors.selfUpdateCheck = toErrorInfo(err);
    return false;
  } finally {
    ui.selfUpdateChecking = false;
    renderUpdateIndicators();
    rerender();
  }
}

async function runSelfUpdateApply() {
  if (ui.selfUpdateApplying) return false;
  ui.selfUpdateApplying = true;
  clearFieldError('selfUpdateApply');
  rerender();
  try {
    var res = await apiFetch('/api/self-update/apply', { method: 'POST' });
    ui.selfUpdateResult = res && typeof res === 'object' ? res : null;
    if (res && res.ok && (res.updated === true || res.upToDate === true)) {
      if (res.currentVersion) ui.marketUpdate.currentVersion = res.currentVersion;
      if (res.toVersion || res.currentVersion) ui.marketUpdate.latestVersion = res.toVersion || res.currentVersion;
      clearMarketUpdate();
    }
    if (res && res.ok && res.updated) {
      await refreshAbout();
      await refreshSettings();
      await refreshStorage();
    }
    return true;
  } catch (err) {
    var details = err && err.details && typeof err.details === 'object' ? err.details : {};
    ui.selfUpdateResult = {
      ok: false,
      updated: false,
      currentVersion: details.currentVersion !== undefined ? details.currentVersion : null,
      latestVersion: details.latestVersion !== undefined ? details.latestVersion : null,
      error: toErrorInfo(err)
    };
    refreshAbout();
    refreshSettings();
    refreshStorage();
    return false;
  } finally {
    ui.selfUpdateApplying = false;
    renderUpdateIndicators();
    rerender();
  }
}

async function openStorageTarget(target) {
  if (!target || ui.settingsStorageBusy[target]) return false;
  ui.settingsStorageBusy[target] = true;
  ui.settingsStorageReport = null;
  rerender();
  try {
    await apiFetch('/api/storage/open', { method: 'POST', body: { target: target } });
    ui.settingsStorageReport = { kind: 'opened', target: target };
    return true;
  } catch (err) {
    ui.settingsStorageReport = { kind: 'open-error', target: target, reason: reasonFrom(err) };
    return false;
  } finally {
    ui.settingsStorageBusy[target] = false;
    rerender();
  }
}

async function clearStorageTarget(target) {
  if (!target || ui.settingsStorageBusy[target]) return false;
  ui.settingsStorageBusy[target] = true;
  ui.settingsStorageReport = null;
  rerender();
  try {
    var res = await apiFetch('/api/storage/clear', { method: 'POST', body: { target: target } });
    ui.settingsStorageReport = {
      kind: 'cleared',
      target: target,
      removedFiles: res && typeof res.removedFiles === 'number' ? res.removedFiles : 0,
      freedBytes: res && typeof res.freedBytes === 'number' ? res.freedBytes : 0
    };
    return true;
  } catch (err) {
    ui.settingsStorageReport = { kind: 'clear-error', target: target, error: toErrorInfo(err) };
    return false;
  } finally {
    ui.settingsStorageBusy[target] = false;
    await refreshStorage();
  }
}

// Shared flow for the about/repo and self-update links: one busy flag and one report slot each.
async function runOpenRepoAction(busyKey, reportKey) {
  if (ui[busyKey]) return false;
  ui[busyKey] = true;
  ui[reportKey] = null;
  rerender();
  try {
    await apiFetch('/api/open-repo', { method: 'POST' });
    ui[reportKey] = { kind: 'opened' };
    return true;
  } catch (err) {
    ui[reportKey] = { kind: 'open-error', reason: reasonFrom(err) };
    return false;
  } finally {
    ui[busyKey] = false;
    rerender();
  }
}

function openRepo() {
  return runOpenRepoAction('aboutBusy', 'aboutReport');
}

function openSelfUpdateUrl() {
  return runOpenRepoAction('selfUpdateLinkBusy', 'selfUpdateLinkReport');
}

export {
  refreshSettings,
  refreshStorage,
  refreshAbout,
  loadSettingsBundle,
  saveSettings,
  rememberSettingDraft,
  commitSettingInput,
  commitGithubProxyUrls,
  parseProxyList,
  commitGithubToken,
  clearGithubToken,
  setSyncInterval,
  setMaxBackups,
  setDownloadMethod,
  toggleSettingBoolean,
  runSyncNow,
  refreshMarketUpdateStatus,
  runSelfUpdateCheck,
  runSelfUpdateApply,
  openStorageTarget,
  clearStorageTarget,
  openRepo,
  openSelfUpdateUrl
};
