import { state, data, ui, env, hooks, loadView, loadCache, saveViewNow, saveViewSoon } from './state.js';
import { $ } from './dom.js';
import { applyLanguage, effectiveLang, loadLangMode, setLangMode } from './i18n/index.js';
import { loadAccent, loadAppearance, applyAppearance, loadBackground, loadForeground, loadForegroundColor, watchSystemTheme, setupHostUi } from './theme.js';
import { setStatus, renderOfflineBanner, clearFailure } from './feedback.js';
import { renderTabs, updateRefreshButton, switchTab, focusSourceInput, refreshCurrent, rerenderAll } from './shell.js';
import { loadCatalog, clearFilters } from './views/market.js';
import { loadInstalled, renderInstalled, revealPlugin, updatePlugin, uninstallPlugin } from './views/installed.js';
import { loadSources, renderSources, setSourcesSection, refreshSource, toggleSource, deleteSource, setAddError, handleAddSource, openSourceDetail, closeSourceDetail, retrySourceDetail, handleSourceDetailKey } from './views/sources.js';
import { openDrawer, closeDrawer, updateDirectControls, runInspect, runInstall, setDrawerTab, toggleVersionMenu, closeVersionMenu, selectVersion, openDetailUrl, openInbox, retryReadme } from './views/drawer.js';
import { enterSettings, renderSettings, setSettingsSection, activateAccentOption, activateForegroundOption, activateAppearanceOption, handleSettingsRadioKey } from './views/settings.js';
import { enterLogs, renderLogs, refreshLogs, retryLogs, setLogsLevel, requestClearLogs, clearLogs } from './views/logs.js';
import { confirmKind, renderConfirmDialog, cancelConfirm, acceptConfirm } from './dialogs.js';
import { cancelColorPicker, confirmColorPicker, isColorPickerOpen, handleColorPickerKey } from './color-picker.js';
import { commitSettingInput, rememberSettingDraft, setSyncInterval, toggleSettingBoolean, clearGithubToken, runSyncNow, runSelfUpdateCheck, runSelfUpdateApply, refreshMarketUpdateStatus, refreshSettings, refreshStorage, refreshAbout, clearStorageTarget, openStorageTarget, openRepo, openSelfUpdateUrl } from './views/settings/actions.js';

hooks.rerenderAll = rerenderAll;
hooks.renderSettings = renderSettings;
hooks.renderLogs = renderLogs;
hooks.clearLogs = clearLogs;
hooks.uninstallPlugin = uninstallPlugin;
hooks.deleteSource = deleteSource;
hooks.renderInstalled = renderInstalled;
hooks.renderSources = renderSources;
hooks.clearStorageTarget = clearStorageTarget;
hooks.refreshAfterSync = function () {
  return Promise.all([loadSources(), loadInstalled(), loadCatalog()]);
};

document.addEventListener('click', function (event) {
  if (state.drawer && state.drawer.versionMenuOpen) {
    var inVersionPicker = event.target && event.target.closest ? event.target.closest('[data-version-picker]') : null;
    if (!inVersionPicker) closeVersionMenu();
  }
  var target = event.target && event.target.closest ? event.target.closest('[data-action]') : null;
  if (!target) return;
  var action = target.getAttribute('data-action');
  if (action === 'close-drawer') { closeDrawer(); }
  else if (action === 'open-detail') { openDrawer(target.getAttribute('data-source-id'), target.getAttribute('data-name'), null); }
  else if (action === 'retry-market') { loadCatalog(); }
  else if (action === 'clear-filters') { clearFilters(); }
  else if (action === 'go-sources') { switchTab('sources'); focusSourceInput(); }
  else if (action === 'refresh-current') { refreshCurrent(); }
  else if (action === 'inspect') { runInspect(); }
  else if (action === 'install-inbox') { runInstall('inbox'); }
  else if (action === 'open-inbox') { openInbox(target.getAttribute('data-entry') || '', target.getAttribute('data-focus-key') || ''); }
  else if (action === 'install-direct') { runInstall('direct'); }
  else if (action === 'retry-detail') { openDrawer(target.getAttribute('data-source-id'), target.getAttribute('data-name'), null); }
  else if (action === 'set-drawer-tab') { setDrawerTab(target.getAttribute('data-drawer-tab')); }
  else if (action === 'toggle-version-menu') { toggleVersionMenu(); }
  else if (action === 'select-version') { selectVersion(target.getAttribute('data-version')); }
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
  else if (action === 'reveal-plugin') { revealPlugin(target.getAttribute('data-name')); }
  else if (action === 'update-plugin') { updatePlugin(target.getAttribute('data-name')); }
  else if (action === 'uninstall-request') {
    ui.pendingUninstallName = target.getAttribute('data-name');
    ui.focusConfirm = 'confirm-cancel';
    renderInstalled();
    renderConfirmDialog();
  }
  else if (action === 'retry-installed') { loadInstalled(); }
  else if (action === 'retry-sources') { loadSources(); }
  else if (action === 'set-sources-section') { setSourcesSection(target.getAttribute('data-sources-tab')); }
  else if (action === 'open-source-detail') { openSourceDetail(target.getAttribute('data-id')); }
  else if (action === 'close-source-detail') { closeSourceDetail(); }
  else if (action === 'retry-source-detail') { retrySourceDetail(); }
  else if (action === 'logs-refresh') { refreshLogs(target); }
  else if (action === 'logs-retry') { retryLogs(); }
  else if (action === 'logs-clear') { requestClearLogs(); }
  else if (action === 'logs-filter') { setLogsLevel(target.getAttribute('data-logs-level') || ''); }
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
  var order = ['market', 'installed', 'sources', 'logs', 'settings'];
  var idx = order.indexOf(state.tab);
  if (event.key === 'ArrowRight' || event.key === 'ArrowDown') idx = (idx + 1) % order.length;
  else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') idx = (idx - 1 + order.length) % order.length;
  else if (event.key === 'Home') idx = 0;
  else idx = order.length - 1;
  event.preventDefault();
  var next = order[idx];
  switchTab(next);
  $('tab-' + next).focus();
});
window.addEventListener('resize', updateTablistOrientation);

$('market-search').addEventListener('input', function (event) {
  state.q = event.target.value;
  saveViewSoon();
  if (ui.searchTimer) clearTimeout(ui.searchTimer);
  ui.searchTimer = setTimeout(function () {
    ui.searchTimer = null;
    loadCatalog();
  }, 260);
});
$('market-category').addEventListener('change', function (event) {
  state.category = event.target.value;
  saveViewNow();
  loadCatalog();
});
$('market-source').addEventListener('change', function (event) {
  state.source = event.target.value;
  saveViewNow();
  loadCatalog();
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
      var idx = order.indexOf(navTab.getAttribute('data-settings-tab'));
      if (event.key === 'ArrowRight') idx = (idx + 1) % order.length;
      else if (event.key === 'ArrowLeft') idx = (idx - 1 + order.length) % order.length;
      else if (event.key === 'Home') idx = 0;
      else idx = order.length - 1;
      setSettingsSection(order[idx]);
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
  settingsPanelEl.addEventListener('change', function (event) {
    var select = event.target && event.target.closest ? event.target.closest('[data-setting-select]') : null;
    if (!select) return;
    if (select.getAttribute('data-setting-select') === 'syncInterval') setSyncInterval(select.value);
  });
}

var sourcesPanelEl = $('panel-sources');
if (sourcesPanelEl) {
  sourcesPanelEl.addEventListener('keydown', function (event) {
    var navTab = event.target && event.target.closest ? event.target.closest('[data-sources-tab]') : null;
    if (!navTab || ['ArrowLeft', 'ArrowRight', 'Home', 'End'].indexOf(event.key) === -1) return;
    event.preventDefault();
    var order = ['subscriptions', 'repositories'];
    var idx = order.indexOf(navTab.getAttribute('data-sources-tab'));
    if (event.key === 'ArrowRight') idx = (idx + 1) % order.length;
    else if (event.key === 'ArrowLeft') idx = (idx - 1 + order.length) % order.length;
    else if (event.key === 'Home') idx = 0;
    else idx = order.length - 1;
    setSourcesSection(order[idx]);
  });
}

$('drawer').addEventListener('input', function (event) {
  if (event.target && event.target.id === 'direct-confirm') {
    var d = state.drawer;
    if (!d) return;
    d.confirm = event.target.value;
    updateDirectControls();
  }
});

$('drawer').addEventListener('keydown', function (event) {
  var d = state.drawer;
  if (!d) return;
  var target = event.target;
  if (d.versionMenuOpen) {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeVersionMenu();
      return;
    }
    if (['ArrowDown', 'ArrowUp', 'Home', 'End'].indexOf(event.key) !== -1) {
      var options = Array.prototype.slice.call($('drawer').querySelectorAll('[data-action="select-version"]'));
      if (!options.length) return;
      event.preventDefault();
      var oi = options.indexOf(target);
      if (oi === -1) oi = 0;
      if (event.key === 'ArrowDown') oi = (oi + 1) % options.length;
      else if (event.key === 'ArrowUp') oi = (oi - 1 + options.length) % options.length;
      else if (event.key === 'Home') oi = 0;
      else oi = options.length - 1;
      options[oi].focus();
      return;
    }
  }
  if (target && target.id === 'version-select' && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
    event.preventDefault();
    toggleVersionMenu();
    return;
  }
  var tabBtn = target && target.closest ? target.closest('[data-drawer-tab]') : null;
  if (tabBtn && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].indexOf(event.key) !== -1) {
    event.preventDefault();
    // Follow the tabs actually rendered: the README tab is conditional.
    var order = Array.prototype.map.call($('drawer').querySelectorAll('[data-drawer-tab]'), function (el) { return el.getAttribute('data-drawer-tab'); });
    if (!order.length) return;
    var ti = order.indexOf(tabBtn.getAttribute('data-drawer-tab'));
    if (ti === -1) ti = 0;
    if (event.key === 'ArrowRight') ti = (ti + 1) % order.length;
    else if (event.key === 'ArrowLeft') ti = (ti - 1 + order.length) % order.length;
    else if (event.key === 'Home') ti = 0;
    else ti = order.length - 1;
    setDrawerTab(order[ti]);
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
    var dialog = $('confirm-dialog');
    var dlgCandidates = dialog.querySelectorAll('button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])');
    var dlgFocusables = [];
    for (var di = 0; di < dlgCandidates.length; di++) {
      if (dlgCandidates[di].getClientRects().length > 0) dlgFocusables.push(dlgCandidates[di]);
    }
    if (!dlgFocusables.length) {
      event.preventDefault();
      dialog.focus();
      return;
    }
    var dFirst = dlgFocusables[0];
    var dLast = dlgFocusables[dlgFocusables.length - 1];
    var dActive = document.activeElement;
    if (event.shiftKey) {
      if (dActive === dFirst || !dialog.contains(dActive)) { event.preventDefault(); dLast.focus(); }
    } else if (dActive === dLast || !dialog.contains(dActive)) {
      event.preventDefault();
      dFirst.focus();
    }
    return;
  }
  if (handleSourceDetailKey(event)) return;
  if (state.tab === 'settings' && handleSettingsRadioKey(event)) return;
  if (!state.drawer) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    closeDrawer();
    return;
  }
  if (event.key !== 'Tab') return;
  var drawer = $('drawer');
  var candidates = drawer.querySelectorAll('button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])');
  var focusables = [];
  for (var i = 0; i < candidates.length; i++) {
    if (candidates[i].getClientRects().length > 0) focusables.push(candidates[i]);
  }
  if (!focusables.length) {
    event.preventDefault();
    drawer.focus();
    return;
  }
  var first = focusables[0];
  var last = focusables[focusables.length - 1];
  var active = document.activeElement;
  if (event.shiftKey) {
    if (active === first || !drawer.contains(active)) { event.preventDefault(); last.focus(); }
  } else if (active === last || !drawer.contains(active)) {
    event.preventDefault();
    first.focus();
  }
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
  var saved = loadView();
  if (saved) {
    state.tab = saved.tab;
    state.q = saved.q;
    state.category = saved.category;
    state.source = saved.source;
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
  var tasks = [loadSources(), loadInstalled(), loadCatalog()];
  if (saved && saved.drawer) {
    tasks.push(openDrawer(saved.drawer.sourceId, saved.drawer.name, saved.drawer.version));
  }
  Promise.all(tasks).catch(function () {}).then(function () { refreshMarketUpdateStatus(); });
}

init();
