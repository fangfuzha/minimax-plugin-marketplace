// Settings section: sync, auto-update and self-update.
import { ui, AUTO_SYNC_INTERVALS, formatDateTime } from '../../state.js';
import { esc } from '../../dom.js';
import { t, errorText } from '../../i18n/index.js';

var INTERVAL_KEYS = {
  0: 'settings.sync.intervalOff',
  15: 'settings.sync.interval15',
  30: 'settings.sync.interval30',
  60: 'settings.sync.interval60',
  360: 'settings.sync.interval360',
  1440: 'settings.sync.interval1440'
};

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
function switchHtml(setting, checked, labelId, disabled) {
  return '<button type="button" class="switch' + (checked ? ' switch-on' : '') + '" role="switch" aria-checked="' + (checked ? 'true' : 'false') + '" aria-labelledby="' + esc(labelId) + '" data-action="toggle-setting" data-setting="' + esc(setting) + '" data-focus-key="settings-' + esc(setting) + '"' + (disabled ? ' disabled' : '') + '>' +
    '<span class="switch-thumb" aria-hidden="true"></span>' +
  '</button>';
}
function syncStatusText() {
  var sync = ui.settingsSync || {};
  if (ui.syncBusy || sync.running === true) return t('settings.sync.running');
  if (!sync.lastSyncAt) return t('settings.sync.never');
  var result = sync.lastResult && typeof sync.lastResult === 'object' ? sync.lastResult : {};
  var sources = typeof result.sourcesRefreshed === 'number' ? result.sourcesRefreshed : 0;
  var plugins = Array.isArray(result.updatedPlugins) ? result.updatedPlugins.length : 0;
  var errorCount = Array.isArray(result.errors) ? result.errors.length : 0;
  var summary = errorCount > 0
    ? t('settings.sync.summaryWithErrors', { sources: sources, plugins: plugins, errors: errorCount })
    : t('settings.sync.summary', { sources: sources, plugins: plugins });
  return t('settings.sync.lastSyncValue', { time: formatDateTime(sync.lastSyncAt), summary: summary });
}
function syncReportHtml() {
  var report = ui.syncReport;
  if (!report) return '';
  var text;
  if (report.errors > 0) {
    text = t('settings.sync.reportWithErrors', {
      sources: report.sourcesRefreshed,
      plugins: report.updatedPlugins,
      errors: report.errors,
      first: report.firstError ? errorText(report.firstError) : ''
    });
  } else {
    text = t('settings.sync.report', { sources: report.sourcesRefreshed, plugins: report.updatedPlugins });
  }
  return '<p class="settings-status' + (report.errors > 0 ? ' settings-status-warning' : ' settings-status-success') + '" role="status">' + esc(text) + '</p>';
}
function mergedCheck() {
  var market = ui.marketUpdate || {};
  var manual = ui.selfUpdateCheck;
  var manualAt = typeof ui.selfUpdateCheckedAt === 'number' ? ui.selfUpdateCheckedAt : 0;
  var marketAt = typeof market.checkedAt === 'number' ? market.checkedAt : 0;
  if (manual && manualAt >= marketAt) {
    return {
      ok: manual.ok === true && !manual.error,
      currentVersion: manual.currentVersion || market.currentVersion || null,
      latestVersion: manual.latestVersion || market.latestVersion || null,
      updateAvailable: market.updateAvailable === true,
      error: manual.error || null
    };
  }
  if (market.updateAvailable === true || marketAt) {
    return {
      ok: true,
      currentVersion: market.currentVersion || null,
      latestVersion: market.latestVersion || null,
      updateAvailable: market.updateAvailable === true,
      error: null
    };
  }
  return null;
}
function selfUpdateHtml() {
  var check = mergedCheck();
  var html = '';
  if (ui.settingsErrors.selfUpdateCheck) html += errorHtml('selfUpdateCheck');
  if (check) {
    var current = check.currentVersion || '';
    if (check.error) {
      html += '<p class="settings-status settings-status-error" role="status">' + esc(t('settings.sync.checkError', { error: errorText(check.error) })) + '</p>';
      if (current) html += '<p class="settings-meta">' + esc(t('settings.sync.currentVersion', { version: current })) + '</p>';
      if (check.updateAvailable && check.latestVersion) {
        html += '<p class="settings-status settings-status-warning" role="status">' + esc(t('settings.sync.updateAvailable', { latest: check.latestVersion, current: current })) + '</p>';
      }
    } else {
      html += '<div class="settings-meta-group">';
      if (current) html += '<span class="settings-meta">' + esc(t('settings.sync.currentVersion', { version: current })) + '</span>';
      if (check.latestVersion) html += '<span class="settings-meta">' + esc(t('settings.sync.latestVersion', { version: check.latestVersion })) + '</span>';
      html += '</div>';
      if (check.updateAvailable) {
        html += '<p class="settings-status settings-status-warning" role="status">' + esc(t('settings.sync.updateAvailable', { latest: check.latestVersion || '', current: current })) + '</p>';
      } else {
        html += '<p class="settings-status settings-status-success" role="status">' + esc(t('settings.sync.upToDate', { version: current || check.latestVersion || '' })) + '</p>';
      }
    }
  }
  var res = ui.selfUpdateResult;
  if (res) {
    if (res.ok && res.updated) {
      html += '<p class="settings-status settings-status-success" role="status">' + esc(t('settings.sync.updated', { version: res.toVersion || '' })) + '</p>';
    } else if (res.ok && res.upToDate) {
      html += '<p class="settings-status settings-status-success" role="status">' + esc(t('settings.sync.applyUpToDate', { version: res.currentVersion || res.latestVersion || '' })) + '</p>';
    } else if (!res.ok) {
      html += '<p class="settings-status settings-status-error" role="status">' + esc(t('settings.sync.applyFailed', { error: errorText(res.error) })) + '</p>';
    }
  }
  if (ui.settingsErrors.selfUpdateApply) html += errorHtml('selfUpdateApply');
  return html;
}

function syncSectionHtml() {
  var s = ui.settingsData;
  var loading = ui.settingsLoading && !s;
  var body = '';
  if (loading) {
    body = '<div class="settings-placeholder" role="status"><span class="spinner" aria-hidden="true"></span><span>' + esc(t('settings.loading')) + '</span></div>';
  } else if (!s) {
    var err = ui.settingsError ? errorText(ui.settingsError) : t('settings.loadFailed');
    body = '<div class="settings-placeholder settings-placeholder-error" role="alert"><span>' + esc(err) + '</span>' +
      '<button type="button" class="btn btn-secondary btn-sm" data-action="retry-settings" data-focus-key="retry-settings-sync">' + esc(t('common.retry')) + '</button></div>';
  } else {
    var interval = Number.isInteger(s.autoSyncIntervalMinutes) ? s.autoSyncIntervalMinutes : 0;
    var intervalValues = AUTO_SYNC_INTERVALS.slice();
    if (intervalValues.indexOf(interval) === -1) intervalValues.push(interval);
    var intervalOptions = intervalValues.map(function (value) {
      var label = INTERVAL_KEYS[value] ? t(INTERVAL_KEYS[value]) : t('settings.sync.intervalCustom', { minutes: value });
      return '<option value="' + esc(value) + '"' + (value === interval ? ' selected' : '') + '>' + esc(label) + '</option>';
    }).join('');
    var selfUrl = typeof s.selfUpdateUrl === 'string' && s.selfUpdateUrl
      ? s.selfUpdateUrl
      : (ui.settingsAbout && typeof ui.settingsAbout.repoUrl === 'string' ? ui.settingsAbout.repoUrl : '');
    var linkBusy = !!ui.selfUpdateLinkBusy;
    var linkReport = ui.selfUpdateLinkReport;
    var linkReportHtml = '';
    if (linkReport && linkReport.kind === 'opened') linkReportHtml = '<p class="settings-status settings-status-success" role="status">' + esc(t('settings.sync.selfUpdateUrlOpened')) + '</p>';
    else if (linkReport) linkReportHtml = '<p class="settings-status settings-status-error" role="status">' + esc(t('settings.sync.selfUpdateUrlOpenFailed', { reason: linkReport.reason || '' })) + '</p>';
    var check = mergedCheck();
    // The apply action follows the red-dot availability, even when the last manual check failed.
    var canApply = !!(ui.marketUpdate.updateAvailable && !(ui.selfUpdateResult && ui.selfUpdateResult.ok && ui.selfUpdateResult.updated));
    var busySync = !!ui.syncBusy;
    var busyCheck = !!ui.selfUpdateChecking;
    var busyApply = !!ui.selfUpdateApplying;
    body =
      '<div class="settings-row settings-row-stack">' +
        '<label class="settings-label" for="settings-sync-interval">' + esc(t('settings.sync.intervalLabel')) + '</label>' +
        '<select id="settings-sync-interval" class="settings-select" data-setting-select="syncInterval" data-focus-key="settings-interval">' + intervalOptions + '</select>' +
        errorHtml('syncInterval') +
      '</div>' +
      '<div class="settings-divider" aria-hidden="true"></div>' +
      '<div class="settings-row settings-row-inline">' +
        '<div class="settings-row-main">' +
          '<span class="settings-label" id="settings-sync-last-label">' + esc(t('settings.sync.lastLabel')) + '</span>' +
          '<span class="settings-meta" id="settings-sync-last-value">' + esc(syncStatusText()) + '</span>' +
        '</div>' +
        '<button type="button" class="btn btn-secondary btn-sm" data-action="sync-now" data-focus-key="settings-sync-now"' + (busySync ? ' disabled' : '') + '>' + esc(busySync ? t('settings.sync.syncing') : t('settings.sync.syncNow')) + '</button>' +
      '</div>' +
      (ui.syncError ? '<p class="settings-error" role="alert">' + esc(errorText(ui.syncError)) + '</p>' : '') +
      syncReportHtml() +
      '<div class="settings-divider" aria-hidden="true"></div>' +
      '<div class="settings-row settings-row-inline">' +
        '<span class="settings-label" id="settings-auto-update-label">' + esc(t('settings.sync.autoUpdateLabel')) + '</span>' +
        switchHtml('autoUpdateInstalled', s.autoUpdateInstalled === true, 'settings-auto-update-label', !!ui.settingsBusy.autoUpdateInstalled) +
      '</div>' +
      errorHtml('autoUpdateInstalled') +
      '<div class="settings-divider" aria-hidden="true"></div>' +
      '<div class="settings-row settings-row-inline">' +
        '<span class="settings-label" id="settings-self-update-label">' + esc(t('settings.sync.selfUpdateEnabledLabel')) + '</span>' +
        switchHtml('selfUpdateEnabled', s.selfUpdateEnabled === true, 'settings-self-update-label', !!ui.settingsBusy.selfUpdateEnabled) +
      '</div>' +
      errorHtml('selfUpdateEnabled') +
      '<div class="settings-row settings-row-stack">' +
        '<span class="settings-label" id="settings-self-update-url-label">' + esc(t('settings.sync.selfUpdateUrlLabel')) + '</span>' +
        '<button type="button" class="text-link settings-fixed-url" data-action="open-self-update-url" data-focus-key="settings-self-url-link" aria-labelledby="settings-self-update-url-label settings-self-update-url-value" title="' + esc(t('settings.sync.selfUpdateUrlOpen')) + '"' + (linkBusy ? ' disabled aria-busy="true"' : '') + '>' +
          '<span class="settings-fixed-url-value" id="settings-self-update-url-value">' + esc(selfUrl) + '</span>' +
        '</button>' +
        (linkBusy ? '<span class="settings-busy" role="status">' + esc(t('settings.sync.selfUpdateUrlOpening')) + '</span>' : '') +
        linkReportHtml +
      '</div>' +
      '<div class="settings-row settings-row-inline">' +
        '<div class="settings-row-main"><span class="settings-label">' + esc(t('settings.sync.checkUpdate')) + '</span></div>' +
        '<div class="settings-button-row">' +
          '<button type="button" class="btn btn-secondary btn-sm" data-action="self-update-check" data-focus-key="settings-self-check"' + (busyCheck ? ' disabled' : '') + '>' + esc(busyCheck ? t('settings.sync.checking') : t('settings.sync.checkUpdate')) + '</button>' +
          (canApply ? '<button type="button" class="btn btn-primary btn-sm" data-action="self-update-apply" data-focus-key="settings-self-apply"' + (busyApply ? ' disabled' : '') + '>' + esc(busyApply ? t('settings.sync.applying') : t('settings.sync.applyUpdate')) + '</button>' : '') +
        '</div>' +
      '</div>' +
      selfUpdateHtml() +
      noticeHtml('sync');
  }
  return '<section class="settings-group" data-settings-section="sync">' +
    '<h3 class="settings-group-title" id="settings-sync-title">' + esc(t('settings.syncTitle')) + '</h3>' +
    '<div class="settings-card settings-card-padded">' + body + '</div>' +
  '</section>';
}

export { syncSectionHtml };
