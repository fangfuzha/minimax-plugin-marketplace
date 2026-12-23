import { state, ui, TABS, saveViewNow, lockRefreshWidth, clearRefreshWidth } from './state.js';
import { $ } from './dom.js';
import { t, errVar } from './i18n/index.js';
import { apiFetch, unwrap } from './api.js';
import { renderOfflineBanner, renderStatus, setStatus } from './feedback.js';
import { loadCatalog, renderCategoryOptions, renderSourceOptions, renderPermissionOptions, renderMarket } from './views/market.js';
import { loadInstalled, renderInstalled } from './views/installed.js';
import { loadBackups, renderBackups } from './views/backups.js';
import { loadSources, renderSources, updateAddButton, setAddError } from './views/sources.js';
import { renderDrawer } from './views/drawer.js';
import { renderSettings, enterSettings } from './views/settings.js';
import { renderLogs, enterLogs, cancelLogsSearch, clearLogsCopyTimers } from './views/logs.js';
import { renderConfirmDialog } from './dialogs.js';
import { renderUpdateIndicators } from './update-indicator.js';
import { closePicker, positionPickerMenu } from './picker.js';

function updateViewTitle() {
  var title = $('view-title');
  var titleKey = 'tabs.' + state.tab;
  if (title) title.textContent = t(titleKey);
  var toolbar = $('toolbar');
  if (toolbar) toolbar.hidden = state.tab === 'settings';
}
function renderTabs() {
  Object.keys(TABS).forEach(function (tab) {
    var btn = $('tab-' + tab);
    var panel = $('panel-' + tab);
    var selected = state.tab === tab;
    btn.setAttribute('aria-selected', selected ? 'true' : 'false');
    btn.tabIndex = selected ? 0 : -1;
    panel.hidden = !selected;
  });
  updateViewTitle();
}
function updateRefreshButton() {
  var specs = [
    { tab: 'installed', btn: 'installed-refresh-btn', label: 'installed-refresh-label' },
    { tab: 'backups', btn: 'backups-refresh-btn', label: 'backups-refresh-label' },
    { tab: 'sources', btn: 'sources-refresh-btn', label: 'sources-refresh-label' }
  ];
  specs.forEach(function (spec) {
    var btn = $(spec.btn);
    var label = $(spec.label);
    if (!btn || !label) return;
    var tab = TABS[spec.tab];
    var labelKey = tab && tab.refresh;
    if (!labelKey) {
      btn.hidden = true;
      btn.disabled = true;
      btn.tabIndex = -1;
      btn.setAttribute('aria-hidden', 'true');
      return;
    }
    btn.hidden = false;
    btn.tabIndex = 0;
    btn.removeAttribute('aria-hidden');
    btn.removeAttribute('tabindex');
    btn.disabled = ui.refreshing;
    var lockKey = 'panel-' + spec.tab;
    if (ui.refreshing) {
      if (!ui.refreshWidths[lockKey]) lockRefreshWidth(lockKey, btn);
      btn.style.width = ui.refreshWidths[lockKey] ? ui.refreshWidths[lockKey] + 'px' : '';
    } else {
      btn.style.width = '';
      clearRefreshWidth(lockKey);
    }
    btn.setAttribute('aria-busy', ui.refreshing ? 'true' : 'false');
    // The label text is hidden on narrow screens, so the accessible name must live on the button.
    btn.setAttribute('aria-label', ui.refreshing ? t('common.refreshing') : t(labelKey));
    // Busy: hide the text and let the inline refresh icon spin in place.
    label.hidden = ui.refreshing;
    label.textContent = t(labelKey);
  });
}
function switchTab(tab) {
  if (!TABS[tab]) return;
  closePicker(false);
  var fromLogs = state.tab === 'logs' && tab !== 'logs';
  var fromSettings = state.tab === 'settings';
  state.tab = tab;
  if (fromLogs) {
    cancelLogsSearch();
    clearLogsCopyTimers();
  }
  renderTabs();
  updateRefreshButton();
  saveViewNow();
  if (tab === 'market') loadCatalog();
  else if (tab === 'installed') loadInstalled();
  else if (tab === 'backups') loadBackups();
  else if (tab === 'sources') loadSources();
  else if (tab === 'logs') enterLogs();
  else if (tab === 'settings') {
    if (!fromSettings && ui.marketUpdate.updateAvailable && ui.settingsSection !== 'sync') ui.settingsSection = 'sync';
    enterSettings();
  }
}
function focusSourceInput() {
  var input = $('source-url');
  if (input) input.focus();
}
async function reloadAllSources() {
  var report = null;
  var failure = null;
  try {
    var payload = await apiFetch('/api/sources/refresh', { method: 'POST' });
    var raw = unwrap(payload) || {};
    report = {
      refreshed: typeof raw.refreshed === 'number' && isFinite(raw.refreshed) ? raw.refreshed : 0,
      failed: typeof raw.failed === 'number' && isFinite(raw.failed) ? raw.failed : 0
    };
  } catch (err) {
    failure = err;
  }
  await Promise.all([loadSources(), loadCatalog(), loadInstalled()]);
  if (failure) {
    setStatus('status.reloadSourcesFailed', { error: errVar(failure) }, 'error');
    return false;
  }
  if (report.failed > 0) {
    setStatus('status.reloadedSourcesWithErrors', { count: report.refreshed, failed: report.failed }, 'warning');
  } else {
    setStatus('status.reloadedSources', { count: report.refreshed }, 'success');
  }
  return true;
}
async function refreshCurrent() {
  if (ui.refreshing) return;
  var tab = state.tab;
  var labelKey = TABS[tab] && TABS[tab].refresh;
  if (!labelKey) return;
  ui.refreshing = true;
  updateRefreshButton();
  try {
    if (tab === 'installed') {
      var ok = await loadInstalled();
      if (ok) setStatus('status.updatedInstalled', {}, 'success');
    } else if (tab === 'backups') {
      var okBackups = await loadBackups();
      if (okBackups) setStatus('status.updatedBackups', {}, 'success');
    } else if (tab === 'sources') {
      await reloadAllSources();
    }
  } finally {
    ui.refreshing = false;
    updateRefreshButton();
  }
}

function rerenderAll() {
  updateViewTitle();
  updateRefreshButton();
  updateAddButton();
  renderCategoryOptions();
  renderPermissionOptions();
  if (renderSourceOptions()) loadCatalog();
  renderMarket();
  renderInstalled();
  renderBackups();
  renderSources();
  renderOfflineBanner();
  renderStatus();
  if (ui.addError) setAddError(ui.addError);
  renderDrawer();
  renderConfirmDialog();
  renderSettings();
  renderUpdateIndicators();
  renderLogs();
  if (ui.openPicker) positionPickerMenu(ui.openPicker);
}

export { updateViewTitle, renderTabs, updateRefreshButton, switchTab, focusSourceInput, refreshCurrent, rerenderAll };
