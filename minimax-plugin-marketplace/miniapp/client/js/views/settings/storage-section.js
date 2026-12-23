// Settings section: storage directories, cache cleanup and auto-clean toggle.
import { ui, CLEARABLE_STORAGE_TARGETS, formatBytes } from '../../state.js';
import { esc } from '../../dom.js';
import { t, errorText } from '../../i18n/index.js';
import { refreshButtonHtml } from '../../refresh-button.js';
import { pickerHtml } from '../../picker.js';
import { errorHtml, noticeHtml, switchHtml, statusHtml, placeholderHtml, placeholderErrorHtml } from './bits.js';

var MAX_BACKUP_OPTIONS = [1, 3, 5, 10, 20];
var TARGET_KEYS = {
  data: 'settings.storage.target.data',
  downloads: 'settings.storage.target.downloads',
  cache: 'settings.storage.target.cache',
  logs: 'settings.storage.target.logs',
  inbox: 'settings.storage.target.inbox',
  tmp: 'settings.storage.target.tmp',
  trash: 'settings.storage.target.trash',
  plugins: 'settings.storage.target.plugins'
};

function storageTargetLabel(target) {
  return TARGET_KEYS[target] ? t(TARGET_KEYS[target]) : String(target || '');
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
  var kind = 'success';
  if (report.kind === 'opened') {
    text = t('settings.storage.opened', { label: label });
  } else if (report.kind === 'open-error') {
    text = t('settings.storage.openFailed', { reason: report.reason || '' });
    kind = 'error';
  } else if (report.kind === 'cleared') {
    text = t('settings.storage.clearDone', {
      label: label,
      files: report.removedFiles,
      size: formatBytes(report.freedBytes)
    });
  } else if (report.kind === 'clear-error') {
    text = t('settings.storage.clearFailed', { error: errorText(report.error) });
    kind = 'error';
  }
  return statusHtml(text, kind);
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

function maxBackupsRowHtml(s) {
  var raw = s ? s.maxBackupsPerPlugin : undefined;
  var current = typeof raw === 'number' && Number.isInteger(raw) && raw >= 1 && raw <= 20 ? raw : 5;
  var values = MAX_BACKUP_OPTIONS.slice();
  if (values.indexOf(current) === -1) {
    values.push(current);
    values.sort(function (a, b) { return a - b; });
  }
  var options = values.map(function (value) {
    return { value: String(value), label: t('settings.storage.maxBackupsValue', { count: value }) };
  });
  return '<div class="settings-row settings-row-stack">' +
    '<label class="settings-label" id="settings-max-backups-label">' + esc(t('settings.storage.maxBackupsLabel')) + '</label>' +
    pickerHtml({
      id: 'settings-max-backups',
      options: options,
      value: String(current),
      open: ui.openPicker === 'settings-max-backups',
      ariaLabelledBy: 'settings-max-backups-label',
      focusKey: 'settings-max-backups',
      disabled: !!ui.settingsBusy.maxBackups,
      rootClass: 'settings-picker',
      rootAttrs: 'data-setting-picker="maxBackups"'
    }) +
    errorHtml('maxBackups') +
  '</div>';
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
        switchHtml('autoCleanDownloads', autoCleanChecked, 'settings-auto-clean-label', autoCleanDisabled) +
      '</div>' +
      errorHtml('autoCleanDownloads') +
      '<div class="settings-divider" aria-hidden="true"></div>' +
      maxBackupsRowHtml(s);
  }
  var body = '';
  if (loading) {
    body = placeholderHtml(t('settings.storage.loading'));
  } else if (!storage) {
    var err = ui.settingsStorageError ? errorText(ui.settingsStorageError) : t('settings.storageLoadFailed');
    body = placeholderErrorHtml(err, 'retry-storage', 'settings-storage-retry');
  } else {
    var total = typeof storage.totalSizeBytes === 'number' ? formatBytes(storage.totalSizeBytes) : '—';
    body =
      '<div class="settings-row settings-row-inline settings-storage-head">' +
        '<span class="settings-meta">' + esc(t('settings.storage.total', { size: total })) + '</span>' +
        refreshButtonHtml({ action: 'storage-refresh', focusKey: 'settings-storage-refresh', disabled: ui.settingsStorageLoading, busy: ui.settingsStorageLoading, busyLabel: t('common.refreshing'), widthKey: 'storage', label: t('common.refresh') }) +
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
