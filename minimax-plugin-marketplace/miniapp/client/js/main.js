import { state, data, ui, env, hooks, loadView, loadCache, saveViewNow, saveViewSoon } from './state.js';
import { $, trapFocus, nextNavIndex } from './dom.js';
import { applyLanguage, effectiveLang, loadLangMode, setLangMode } from './i18n/index.js';
import { loadAccent, loadAppearance, applyAppearance, loadBackground, loadForeground, loadForegroundColor, watchSystemTheme, setupHostUi } from './theme.js';
import { setStatus, renderOfflineBanner, clearFailure } from './feedback.js';
import { renderTabs, updateRefreshButton, switchTab, focusSourceInput, refreshCurrent, rerenderAll } from './shell.js';
import { loadCatalog, clearFilters, applyCategoryFilter, applySourceFilter, applyPermissionFilter } from './views/market.js';
import { loadInstalled, renderInstalled, revealPlugin, updatePlugin, applyUpdatePreview, uninstallPlugin, dismissPendingActions } from './views/installed.js';
import { loadBackups, renderBackups, requestRestoreBackup, requestDeleteBackup, restoreBackup, deleteBackup } from './views/backups.js';
import { loadSources, renderSources, setSourcesSection, refreshSource, toggleSource, deleteSource, setAddError, handleAddSource, openSourceDetail, closeSourceDetail, retrySourceDetail, handleSourceDetailKey } from './views/sources.js';
import { openDrawer, closeDrawer, renderDrawer, setDirectConfirm, runInspect, runInstall, applyInstallPreview, setDrawerTab, selectVersion, openDetailUrl, openInbox, retryReadme } from './views/drawer.js';
import { enterSettings, renderSettings, setSettingsSection, activateAccentOption, activateForegroundOption, activateAppearanceOption, handleSettingsRadioKey } from './views/settings.js';
import { enterLogs, renderLogs, refreshLogs, retryLogs, setLogsLevel, requestClearLogs, clearLogs, applyLogsCategory, loadMoreLogs, handleLogsSearchInput, copyLogEntry } from './views/logs.js';
import { confirmKind, renderConfirmDialog, cancelConfirm, acceptConfirm } from './dialogs.js';
import { cancelColorPicker, confirmColorPicker, isColorPickerOpen, handleColorPickerKey } from './color-picker.js';
import { togglePicker, closePicker, handlePickerKey, focusPickerTrigger, positionPickerMenu } from './picker.js';
import { initCustomScrollbars } from './scrollbar.js';
import { commitSettingInput, rememberSettingDraft, setSyncInterval, setMaxBackups, setDownloadMethod, toggleSettingBoolean, clearGithubToken, runSyncNow, runSelfUpdateCheck, runSelfUpdateApply, refreshMarketUpdateStatus, refreshSettings, refreshStorage, refreshAbout, clearStorageTarget, openStorageTarget, openRepo, openSelfUpdateUrl } from './views/settings/actions.js';

hooks.rerenderAll = rerenderAll;
hooks.renderSettings = renderSettings;
hooks.renderLogs = renderLogs;
hooks.clearLogs = clearLogs;
hooks.uninstallPlugin = uninstallPlugin;
hooks.deleteSource = deleteSource;
hooks.renderInstalled = renderInstalled;
hooks.renderSources = renderSources;
hooks.clearStorageTarget = clearStorageTarget;
hooks.renderDrawer = renderDrawer;
hooks.renderBackups = renderBackups;
hooks.refreshBackups = loadBackups;
hooks.applyInstallPreview = applyInstallPreview;
hooks.applyUpdatePreview = applyUpdatePreview;
hooks.restoreBackup = restoreBackup;
hooks.deleteBackup = deleteBackup;
hooks.refreshAfterSync = function () {
  return Promise.all([loadSources(), loadInstalled(), loadCatalog()]);
};

document.addEventListener('click', function (event) {
  if (ui.openPicker) {
    var pickerRoot = event.target && event.target.closest ? event.target.closest('[data-picker-root]') : null;
    if (!pickerRoot || pickerRoot.getAttribute('data-picker-root') !== ui.openPicker) closePicker(false);
  }
  var target = event.target && event.target.closest ? event.target.closest('[data-action]') : null;
  if (!target) return;
  var action = target.getAttribute('data-action');
  if (action === 'close-drawer') { closeDrawer(); }
  else if (action === 'open-detail') { openDrawer(target.getAttribute('data-source-id'), target.getAttribute('data-name'), null); }
  else if (action === 'retry-market') { loadCatalog(); }
  else if (action === 'clear-filters') { clearFilters(); }
  else if (action === 'toggle-picker') { togglePicker(target.getAttribute('data-picker-id')); }
  else if (action === 'pick-option') {
    var pickedId = target.getAttribute('data-picker-id');
    var pickedValue = target.getAttribute('data-value');
    if (pickedValue === null) pickedValue = '';
    closePicker(false);
    if (pickedId === 'market-category') applyCategoryFilter(pickedValue);
    else if (pickedId === 'market-source') applySourceFilter(pickedValue);
    else if (pickedId === 'market-permission') applyPermissionFilter(pickedValue);
    else if (pickedId === 'logs-category') { applyLogsCategory(pickedValue); }
    else if (pickedId === 'settings-sync-interval') {
      ui.focusSettings = 'settings-interval';
      setSyncInterval(pickedValue);
      focusPickerTrigger('settings-sync-interval');
    }
    else if (pickedId === 'settings-max-backups') {
      ui.focusSettings = 'settings-max-backups';
      setMaxBackups(pickedValue);
      focusPickerTrigger('settings-max-backups');
    }
    else if (pickedId === 'settings-download-method') {
      ui.focusSettings = 'settings-download-method';
      setDownloadMethod(pickedValue);
      focusPickerTrigger('settings-download-method');
    }
    else if (pickedId === 'version-select') { selectVersion(pickedValue); }
  }
  else if (action === 'go-sources') { switchTab('sources'); focusSourceInput(); }
  else if (action === 'refresh-current') { refreshCurrent(); }
  else if (action === 'inspect') { runInspect(); }
  else if (action === 'install-inbox') { runInstall('inbox'); }
  else if (action === 'open-inbox') { openInbox(target.getAttribute('data-entry') || '', target.getAttribute('data-focus-key') || ''); }
  else if (action === 'install-direct') { runInstall('direct'); }
  else if (action === 'retry-detail') { openDrawer(target.getAttribute('data-source-id'), target.getAttribute('data-name'), null); }
  else if (action === 'set-drawer-tab') { setDrawerTab(target.getAttribute('data-drawer-tab')); }
  else if (action === 'open-detail-url') { openDetailUrl(target.getAttribute('data-url')); }
  else if (action === 'retry-readme') { retryReadme(); }
  else if (action === 'source-refresh') { refreshSource(target.getAttribute('data-id'), target); }
  else if (action === 'source-toggle') { toggleSource(target.getAttribute('data-id')); }
  else if (action === 'source-delete') {
    ui.pendingDeleteId = target.getAttribute('data-id');
    ui.focusConfirm = 'confirm-cancel';
    renderSources();
    renderConfirmDialog();
  }
  else if (action === 'confirm-cancel') { cancelConfirm(); }
  else if (action === 'confirm-accept') { acceptConfirm(); }
  else if (action === 'toggle-uninstall-delete-data') {
    if (ui.pendingUninstallName && !(ui.uninstallBusy || ui.updateBusy)) {
      ui.uninstallDeleteData = !ui.uninstallDeleteData;
      ui.focusConfirm = 'uninstall-delete-data';
      renderConfirmDialog();
    }
  }
  else if (action === 'reveal-plugin') { revealPlugin(target.getAttribute('data-name')); }
  else if (action === 'update-plugin') { updatePlugin(target.getAttribute('data-name')); }
  else if (action === 'uninstall-request') {
    ui.pendingUninstallName = target.getAttribute('data-name');
    ui.uninstallDeleteData = false;
    ui.focusConfirm = 'confirm-cancel';
    renderInstalled();
    renderConfirmDialog();
  }
  else if (action === 'retry-installed') { loadInstalled(); }
  else if (action === 'retry-backups') { loadBackups(); }
  else if (action === 'backup-restore-request') { requestRestoreBackup(target.getAttribute('data-plugin-id'), target.getAttribute('data-backup-id')); }
  else if (action === 'backup-delete-request') { requestDeleteBackup(target.getAttribute('data-plugin-id'), target.getAttribute('data-backup-id')); }
  else if (action === 'dismiss-pending-actions') { dismissPendingActions(); }
  else if (action === 'retry-sources') { loadSources(); }
  else if (action === 'set-sources-section') { setSourcesSection(target.getAttribute('data-sources-tab')); }
  else if (action === 'open-source-detail') { openSourceDetail(target.getAttribute('data-id')); }
  else if (action === 'close-source-detail') { closeSourceDetail(); }
  else if (action === 'retry-source-detail') { retrySourceDetail(); }
  else if (action === 'logs-refresh') { refreshLogs(target); }
  else if (action === 'logs-retry') { retryLogs(); }
  else if (action === 'logs-clear') { requestClearLogs(); }
  else if (action === 'logs-filter') { setLogsLevel(target.getAttribute('data-logs-level') || ''); }
  else if (action === 'logs-load-more') { loadMoreLogs(target); }
  else if (action === 'logs-copy') { copyLogEntry(target.getAttribute('data-log-index'), target); }
  else if (action === 'set-settings-section') { setSettingsSection(target.getAttribute('data-settings-tab')); }
  else if (action === 'set-accent') { activateAccentOption(target, { openPicker: true }); }
  else if (action === 'set-foreground') { activateForegroundOption(target.getAttribute('data-foreground-mode'), { openPicker: true }); }
  else if (action === 'set-appearance') { activateAppearanceOption(target.getAttribute('data-appearance-mode'), { openPicker: true }); }
  else if (action === 'set-lang') { setLangMode(target.getAttribute('data-lang-mode')); }
  else if (action === 'retry-settings') { refreshSettings(); }
  else if (action === 'retry-storage') { refreshStorage(); }
  else if (action === 'retry-about') { refreshAbout(); }
  else if (action === 'clear-github-token') { clearGithubToken(); }
  else if (action === 'sync-now') { runSyncNow(); }
  else if (action === 'toggle-setting') {
    var setting = target.getAttribute('data-setting');
    if (setting) toggleSettingBoolean(setting, target.getAttribute('aria-checked') !== 'true');
  }
  else if (action === 'self-update-check') { runSelfUpdateCheck(); }
  else if (action === 'self-update-apply') { runSelfUpdateApply(); }
  else if (action === 'storage-refresh') { refreshStorage(target); }
  else if (action === 'storage-open') { openStorageTarget(target.getAttribute('data-target')); }
  else if (action === 'storage-clear') {
    var clearTarget = target.getAttribute('data-target');
    if (clearTarget) {
      ui.pendingClearTarget = clearTarget;
      ui.focusConfirm = 'confirm-cancel';
      renderConfirmDialog();
    }
  }
  else if (action === 'open-repo') { openRepo(); }
  else if (action === 'open-self-update-url') { openSelfUpdateUrl(); }
  else if (action === 'close-color-picker' || action === 'cancel-color-picker') { cancelColorPicker(); }
  else if (action === 'confirm-color-picker') { confirmColorPicker(); }
});

$('tablist').addEventListener('click', function (event) {
  var tabBtn = event.target && event.target.closest ? event.target.closest('[data-tab]') : null;
  if (!tabBtn) return;
  switchTab(tabBtn.getAttribute('data-tab'));
});
function updateTablistOrientation() {
  var tablist = $('tablist');
  if (!tablist) return;
  var horizontal = false;
  try {
    horizontal = typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 760px)').matches;
  } catch (e) {}
  tablist.setAttribute('aria-orientation', horizontal ? 'horizontal' : 'vertical');
}
$('tablist').addEventListener('keydown', function (event) {
  var keys = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'];
  if (keys.indexOf(event.key) === -1) return;
  var order = ['market', 'installed', 'backups', 'sources', 'logs', 'settings'];
  var idx = nextNavIndex(event.key, order.indexOf(state.tab), order.length);
  if (idx === -1) return;
  event.preventDefault();
  var next = order[idx];
  switchTab(next);
  $('tab-' + next).focus();
});
// Viewport changes re-orient the tablists and re-anchor an open picker menu.
function handleViewportChange() {
  updateTablistOrientation();
  if (ui.openPicker) positionPickerMenu(ui.openPicker);
}
window.addEventListener('resize', handleViewportChange);
// Scrolling the content area moves the trigger under the menu, so reposition while it is open.
var contentEl = document.querySelector ? document.querySelector('.content') : null;
if (contentEl && typeof contentEl.addEventListener === 'function') {
  contentEl.addEventListener('scroll', function () {
    if (ui.openPicker) positionPickerMenu(ui.openPicker);
  }, { passive: true });
}

$('market-search').addEventListener('input', function (event) {
  state.q = event.target.value;
  saveViewSoon();
  if (ui.searchTimer) clearTimeout(ui.searchTimer);
  ui.searchTimer = setTimeout(function () {
    ui.searchTimer = null;
    loadCatalog();
  }, 260);
});

$('add-source-form').addEventListener('submit', handleAddSource);
$('source-url').addEventListener('input', function () {
  if (ui.addError) setAddError('');
});

function commitSettingsInputField(input) {
  if (!input) return;
  var kind = input.getAttribute('data-setting-input');
  if (!kind) return;
  var value = input.value;
  if (kind === 'githubToken') input.value = '';
  commitSettingInput(kind, value);
}
var settingsPanelEl = $('panel-settings');
if (settingsPanelEl) {
  settingsPanelEl.addEventListener('focusout', function (event) {
    var input = event.target && event.target.closest ? event.target.closest('[data-setting-input]') : null;
    if (input) commitSettingsInputField(input);
  });
  settingsPanelEl.addEventListener('keydown', function (event) {
    var navTab = event.target && event.target.closest ? event.target.closest('[data-settings-tab]') : null;
    if (navTab && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].indexOf(event.key) !== -1) {
      event.preventDefault();
      var order = ['appearance', 'network', 'sync', 'storage', 'about'];
      var idx = nextNavIndex(event.key, order.indexOf(navTab.getAttribute('data-settings-tab')), order.length);
      if (idx !== -1) setSettingsSection(order[idx]);
      return;
    }
    if (event.key !== 'Enter') return;
    var input = event.target && event.target.closest ? event.target.closest('[data-setting-input]') : null;
    if (!input) return;
    if (input.tagName && input.tagName.toLowerCase() === 'textarea') {
      // Plain Enter inserts a newline in multi-line settings; Ctrl/Cmd+Enter commits.
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      commitSettingsInputField(input);
      return;
    }
    event.preventDefault();
    commitSettingsInputField(input);
  });
  settingsPanelEl.addEventListener('input', function (event) {
    var input = event.target && event.target.closest ? event.target.closest('[data-setting-input]') : null;
    if (!input) return;
    var kind = input.getAttribute('data-setting-input');
    if (kind && kind !== 'githubToken') rememberSettingDraft(kind, input.value);
  });
}

var sourcesPanelEl = $('panel-sources');
if (sourcesPanelEl) {
  sourcesPanelEl.addEventListener('keydown', function (event) {
    var navTab = event.target && event.target.closest ? event.target.closest('[data-sources-tab]') : null;
    if (!navTab || ['ArrowLeft', 'ArrowRight', 'Home', 'End'].indexOf(event.key) === -1) return;
    event.preventDefault();
    var order = ['subscriptions', 'repositories'];
    var idx = nextNavIndex(event.key, order.indexOf(navTab.getAttribute('data-sources-tab')), order.length);
    if (idx !== -1) setSourcesSection(order[idx]);
  });
}

var logsPanelEl = $('panel-logs');
if (logsPanelEl) {
  logsPanelEl.addEventListener('input', function (event) {
    var target = event.target;
    if (!target || target.id !== 'logs-search' || ui.logsComposing) return;
    handleLogsSearchInput(target.value);
  });
  logsPanelEl.addEventListener('compositionstart', function () {
    ui.logsComposing = true;
  });
  logsPanelEl.addEventListener('compositionend', function (event) {
    ui.logsComposing = false;
    var target = event.target;
    if (target && target.id === 'logs-search') handleLogsSearchInput(target.value);
  });
}

$('drawer').addEventListener('input', function (event) {
  if (event.target && event.target.id === 'direct-confirm') {
    var d = state.drawer;
    if (!d) return;
    setDirectConfirm(event.target.value);
  }
});

$('drawer').addEventListener('keydown', function (event) {
  var d = state.drawer;
  if (!d) return;
  var target = event.target;
  var tabBtn = target && target.closest ? target.closest('.drawer-nav [data-drawer-tab]') : null;
  if (tabBtn && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].indexOf(event.key) !== -1) {
    event.preventDefault();
    // Follow the tabs actually rendered: the README tab is conditional.
    var order = Array.prototype.map.call($('drawer').querySelectorAll('.drawer-nav [data-drawer-tab]'), function (el) { return el.getAttribute('data-drawer-tab'); });
    if (!order.length) return;
    var ti = order.indexOf(tabBtn.getAttribute('data-drawer-tab'));
    if (ti === -1) ti = 0;
    ti = nextNavIndex(event.key, ti, order.length);
    if (ti !== -1) setDrawerTab(order[ti]);
  }
});

document.addEventListener('keydown', function (event) {
  if (isColorPickerOpen()) {
    handleColorPickerKey(event);
    return;
  }
  if (confirmKind()) {
    if (event.key === 'Escape') {
      event.preventDefault();
      cancelConfirm();
      return;
    }
    if (event.key !== 'Tab') return;
    trapFocus(event, $('confirm-dialog'));
    return;
  }
  if (handlePickerKey(event)) return;
  if (handleSourceDetailKey(event)) return;
  if (state.tab === 'settings' && handleSettingsRadioKey(event)) return;
  if (!state.drawer) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    closeDrawer();
    return;
  }
  if (event.key !== 'Tab') return;
  trapFocus(event, $('drawer'));
});

document.addEventListener('error', function (event) {
  var target = event.target;
  if (!target || target.tagName !== 'IMG' || !target.classList) return;
  if (target.classList.contains('icon-img')) {
    var box = target.parentNode;
    var imgs = box && box.querySelectorAll ? box.querySelectorAll('.icon-img') : [];
    for (var i = 0; i < imgs.length; i++) imgs[i].hidden = true;
    var fallback = box && box.querySelector ? box.querySelector('.icon-fallback') : null;
    if (fallback) fallback.hidden = false;
  } else if (target.classList.contains('preview-img')) {
    target.hidden = true;
    var item = target.parentNode;
    if (item && item.classList && item.classList.contains('preview-item')) item.hidden = true;
  } else if (target.classList.contains('md-img')) {
    target.hidden = true;
  }
}, true);

document.addEventListener('visibilitychange', function () {
  if (document.visibilityState === 'hidden') saveViewNow();
  else {
    renderOfflineBanner();
    refreshMarketUpdateStatus({ minIntervalMs: 600000 });
  }
});
window.addEventListener('focus', function () { refreshMarketUpdateStatus({ minIntervalMs: 600000 }); });
// Periodic background check while the page is visible: with auto self-update on the server applies a new
// release during the check, so the red dot clears without any user action.
var UPDATE_CHECK_INTERVAL_MS = 15 * 60 * 1000;
if (typeof window !== 'undefined' && typeof window.setInterval === 'function') {
  window.setInterval(function () {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    refreshMarketUpdateStatus({ minIntervalMs: 600000 });
  }, UPDATE_CHECK_INTERVAL_MS);
}
window.addEventListener('pagehide', function () { saveViewNow(); });
window.addEventListener('offline', function () {
  data.failures.offline = { messageKey: 'offline.disconnected', network: true };
  renderOfflineBanner();
});
window.addEventListener('online', function () {
  delete data.failures.offline;
  clearFailure('detail');
  renderOfflineBanner();
  setStatus('status.networkRestored', {}, 'info');
  refreshMarketUpdateStatus({ minIntervalMs: 600000 });
  loadSources();
  loadInstalled();
  loadCatalog();
});

function init() {
  env.langMode = loadLangMode();
  env.accentMode = loadAccent();
  env.backgroundCustom = loadBackground();
  env.appearanceMode = loadAppearance();
  env.foregroundMode = loadForeground();
  env.foregroundCustom = loadForegroundColor();
  applyAppearance();
  env.currentLang = effectiveLang();
  setupHostUi();
  watchSystemTheme();
  applyLanguage();
  initCustomScrollbars();
  var saved = loadView();
  if (saved) {
    state.tab = saved.tab;
    state.q = saved.q;
    state.category = saved.category;
    state.source = saved.source;
    state.permission = saved.permission;
  }
  $('market-search').value = state.q;
  var cached = loadCache();
  if (cached) {
    data.cache = cached;
    data.cacheSavedAt = cached.savedAt || 0;
    data.detailCache = cached.details || {};
  }
  renderTabs();
  updateTablistOrientation();
  updateRefreshButton();
  renderInstalled();
  renderSources();
  renderOfflineBanner();
  if (state.tab === 'settings') enterSettings();
  else if (state.tab === 'logs') enterLogs();
  else if (state.tab === 'backups') loadBackups();
  var tasks = [loadSources(), loadInstalled(), loadCatalog()];
  if (saved && saved.drawer) {
    tasks.push(openDrawer(saved.drawer.sourceId, saved.drawer.name, saved.drawer.version));
  }
  Promise.all(tasks).catch(function () {}).then(function () { refreshMarketUpdateStatus(); });
}

init();
