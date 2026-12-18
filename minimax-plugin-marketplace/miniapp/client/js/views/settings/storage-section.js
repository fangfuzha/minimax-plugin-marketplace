// Settings section: storage directories, cache cleanup and auto-clean toggle.
import { ui, CLEARABLE_STORAGE_TARGETS, formatBytes, refreshWidthAttr } from '../../state.js';
import { esc } from '../../dom.js';
import { t, errorText } from '../../i18n/index.js';
import { ICONS } from '../../icons.js';

var TARGET_KEYS = {
  data: 'settings.storage.target.data',
  downloads: 'settings.storage.target.downloads',
  cache: 'settings.storage.target.cache',
  inbox: 'settings.storage.target.inbox',
  tmp: 'settings.storage.target.tmp',
  trash: 'settings.storage.target.trash',
  plugins: 'settings.storage.target.plugins'
};

function storageTargetLabel(target) {
  return TARGET_KEYS[target] ? t(TARGET_KEYS[target]) : String(target || '');
}
function errorHtml(field) {
  var err = ui.settingsErrors[field];
  if (!err) return '';
  return '<p class="settings-error" role="alert">' + esc(errorText(err)) + '</p>';
}
function noticeHtml(key) {
  var notice = ui.settingsNotices[key];
  if (!notice) return '';
  return '<p class="settings-notice" role="status">' + esc(t(notice)) + '</p>';
}
function sizeText(dir) {
  if (!dir || dir.exists !== true || typeof dir.sizeBytes !== 'number') return '—';
  return formatBytes(dir.sizeBytes);
}
function storageReportHtml() {
  var report = ui.settingsStorageReport;
  if (!report) return '';
  var label = storageTargetLabel(report.target);
  var text = '';
  var cls = 'settings-status-success';
  if (report.kind === 'opened') {
    text = t('settings.storage.opened', { label: label });
  } else if (report.kind === 'open-error') {
    text = t('settings.storage.openFailed', { reason: report.reason || '' });
    cls = 'settings-status-error';
  } else if (report.kind === 'cleared') {
    text = t('settings.storage.clearDone', {
      label: label,
      files: report.removedFiles,
      size: formatBytes(report.freedBytes)
    });
  } else if (report.kind === 'clear-error') {
    text = t('settings.storage.clearFailed', { error: errorText(report.error) });
    cls = 'settings-status-error';
  }
  return '<p class="settings-status ' + cls + '" role="status">' + esc(text) + '</p>';
}
function storageDirsHtml(storage) {
  var dirs = Array.isArray(storage.dirs) ? storage.dirs : [];
  return dirs.map(function (dir) {
    var key = dir && typeof dir.key === 'string' ? dir.key : '';
    if (!key) return '';
    var label = storageTargetLabel(key);
    var busy = !!ui.settingsStorageBusy[key];
    var clearable = CLEARABLE_STORAGE_TARGETS.indexOf(key) !== -1;
    var path = typeof dir.path === 'string' ? dir.path : '';
    return '<div class="storage-row" data-storage-target="' + esc(key) + '">' +
      '<div class="storage-row-info">' +
        '<div class="storage-row-line">' +
          '<span class="storage-row-label">' + esc(label) + '</span>' +
          '<span class="storage-row-size">' + esc(sizeText(dir)) + '</span>' +
        '</div>' +
        '<span class="storage-row-path" title="' + esc(path) + '">' + esc(path) + '</span>' +
      '</div>' +
      '<div class="storage-row-actions">' +
        '<button type="button" class="btn btn-secondary btn-sm" data-action="storage-open" data-target="' + esc(key) + '" data-focus-key="settings-storage-open-' + esc(key) + '"' + (busy ? ' disabled' : '') + '>' + esc(t('settings.storage.open')) + '</button>' +
        (clearable ? '<button type="button" class="btn btn-danger-outline btn-sm" data-action="storage-clear" data-target="' + esc(key) + '" data-focus-key="settings-storage-clear-' + esc(key) + '"' + (busy ? ' disabled' : '') + '>' + esc(busy ? t('settings.storage.clearing') : t('settings.storage.clear')) + '</button>' : '') +
      '</div>' +
    '</div>';
  }).join('');
}

function storageSectionHtml() {
  var storage = ui.settingsStorage;
  var s = ui.settingsData;
  var loading = ui.settingsStorageLoading && !storage;
  var toggle = '';
  if (s) {
    var autoCleanChecked = s.autoCleanDownloads === true;
    var autoCleanDisabled = !!ui.settingsBusy.autoCleanDownloads;
    toggle =
      '<div class="settings-row settings-row-inline">' +
        '<span class="settings-label" id="settings-auto-clean-label">' + esc(t('settings.storage.autoCleanLabel')) + '</span>' +
        '<button type="button" class="switch' + (autoCleanChecked ? ' switch-on' : '') + '" role="switch" aria-checked="' + (autoCleanChecked ? 'true' : 'false') + '" aria-labelledby="settings-auto-clean-label" data-action="toggle-setting" data-setting="autoCleanDownloads" data-focus-key="settings-autoCleanDownloads"' + (autoCleanDisabled ? ' disabled' : '') + '>' +
          '<span class="switch-thumb" aria-hidden="true"></span>' +
        '</button>' +
      '</div>' +
      errorHtml('autoCleanDownloads') +
      '<div class="settings-divider" aria-hidden="true"></div>';
  }
  var body = '';
  if (loading) {
    body = '<div class="settings-placeholder" role="status"><span class="spinner" aria-hidden="true"></span><span>' + esc(t('settings.storage.loading')) + '</span></div>';
  } else if (!storage) {
    var err = ui.settingsStorageError ? errorText(ui.settingsStorageError) : t('settings.storageLoadFailed');
    body = '<div class="settings-placeholder settings-placeholder-error" role="alert"><span>' + esc(err) + '</span>' +
      '<button type="button" class="btn btn-secondary btn-sm" data-action="retry-storage" data-focus-key="settings-storage-retry">' + esc(t('common.retry')) + '</button></div>';
  } else {
    var total = typeof storage.totalSizeBytes === 'number' ? formatBytes(storage.totalSizeBytes) : '—';
    body =
      '<div class="settings-row settings-row-inline settings-storage-head">' +
        '<span class="settings-meta">' + esc(t('settings.storage.total', { size: total })) + '</span>' +
        '<button type="button" class="btn btn-secondary btn-sm" data-action="storage-refresh" data-focus-key="settings-storage-refresh"' + (ui.settingsStorageLoading ? ' disabled aria-busy="true" aria-label="' + esc(t('common.refreshing')) + '"' + refreshWidthAttr('storage') : '') + '>' + (ui.settingsStorageLoading ? ICONS.refresh : esc(t('common.refresh'))) + '</button>' +
      '</div>' +
      (ui.settingsStorageError ? '<p class="settings-error" role="alert">' + esc(errorText(ui.settingsStorageError)) + '</p>' : '') +
      storageReportHtml() +
      '<div class="storage-list">' + storageDirsHtml(storage) + '</div>';
  }
  return '<section class="settings-group" data-settings-section="storage">' +
    '<h3 class="settings-group-title" id="settings-storage-title">' + esc(t('settings.storageTitle')) + '</h3>' +
    '<div class="settings-card settings-card-padded">' + toggle + body + noticeHtml('storage') + '</div>' +
  '</section>';
}

export { storageSectionHtml, storageTargetLabel };
