// Settings section: sync, auto-update and self-update.
import { ui, AUTO_SYNC_INTERVALS, formatDateTime } from '../../state.js';
import { esc } from '../../dom.js';
import { t, errorText } from '../../i18n/index.js';
import { pickerHtml } from '../../picker.js';
import { errorHtml, noticeHtml, switchHtml, statusHtml, placeholderHtml, placeholderErrorHtml } from './bits.js';

var INTERVAL_KEYS = {
  0: 'settings.sync.intervalOff',
  15: 'settings.sync.interval15',
  30: 'settings.sync.interval30',
  60: 'settings.sync.interval60',
  360: 'settings.sync.interval360',
  1440: 'settings.sync.interval1440'
};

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
  return statusHtml(text, report.errors > 0 ? 'warning' : 'success');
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
      html += statusHtml(t('settings.sync.checkError', { error: errorText(check.error) }), 'error');
      if (current) html += '<p class="settings-meta">' + esc(t('settings.sync.currentVersion', { version: current })) + '</p>';
      if (check.updateAvailable && check.latestVersion) {
        html += statusHtml(t('settings.sync.updateAvailable', { latest: check.latestVersion, current: current }), 'warning');
      }
    } else {
      html += '<div class="settings-meta-group">';
      if (current) html += '<span class="settings-meta">' + esc(t('settings.sync.currentVersion', { version: current })) + '</span>';
      if (check.latestVersion) html += '<span class="settings-meta">' + esc(t('settings.sync.latestVersion', { version: check.latestVersion })) + '</span>';
      html += '</div>';
      if (check.updateAvailable) {
        html += statusHtml(t('settings.sync.updateAvailable', { latest: check.latestVersion || '', current: current }), 'warning');
      } else {
        html += statusHtml(t('settings.sync.upToDate', { version: current || check.latestVersion || '' }), 'success');
      }
    }
  }
  var res = ui.selfUpdateResult;
  if (res) {
    if (res.ok && res.updated) {
      html += statusHtml(t('settings.sync.updated', { version: res.toVersion || '' }), 'success');
    } else if (res.ok && res.upToDate) {
      html += statusHtml(t('settings.sync.applyUpToDate', { version: res.currentVersion || res.latestVersion || '' }), 'success');
    } else if (!res.ok) {
      html += statusHtml(t('settings.sync.applyFailed', { error: errorText(res.error) }), 'error');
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
    body = placeholderHtml(t('settings.loading'));
  } else if (!s) {
    var err = ui.settingsError ? errorText(ui.settingsError) : t('settings.loadFailed');
    body = placeholderErrorHtml(err, 'retry-settings', 'retry-settings-sync');
  } else {
    var interval = Number.isInteger(s.autoSyncIntervalMinutes) ? s.autoSyncIntervalMinutes : 15;
    var intervalValues = AUTO_SYNC_INTERVALS.slice();
    if (intervalValues.indexOf(interval) === -1) intervalValues.push(interval);
    var intervalOptions = intervalValues.map(function (value) {
      var label = INTERVAL_KEYS[value] ? t(INTERVAL_KEYS[value]) : t('settings.sync.intervalCustom', { minutes: value });
      return { value: String(value), label: label };
    });
    var selfUrl = typeof s.selfUpdateUrl === 'string' && s.selfUpdateUrl
      ? s.selfUpdateUrl
      : (ui.settingsAbout && typeof ui.settingsAbout.repoUrl === 'string' ? ui.settingsAbout.repoUrl : '');
    var linkBusy = !!ui.selfUpdateLinkBusy;
    var linkReport = ui.selfUpdateLinkReport;
    var linkReportHtml = '';
    if (linkReport && linkReport.kind === 'opened') linkReportHtml = statusHtml(t('settings.sync.selfUpdateUrlOpened'), 'success');
    else if (linkReport) linkReportHtml = statusHtml(t('settings.sync.selfUpdateUrlOpenFailed', { reason: linkReport.reason || '' }), 'error');
    var check = mergedCheck();
    // The apply action follows the red-dot availability, even when the last manual check failed.
    var canApply = !!(ui.marketUpdate.updateAvailable && !(ui.selfUpdateResult && ui.selfUpdateResult.ok && ui.selfUpdateResult.updated));
    var busySync = !!ui.syncBusy;
    var busyCheck = !!ui.selfUpdateChecking;
    var busyApply = !!ui.selfUpdateApplying;
    body =
      '<div class="settings-row settings-row-stack">' +
        '<label class="settings-label" id="settings-sync-interval-label" for="settings-sync-interval">' + esc(t('settings.sync.intervalLabel')) + '</label>' +
        pickerHtml({ id: 'settings-sync-interval', options: intervalOptions, value: interval, open: ui.openPicker === 'settings-sync-interval', ariaLabelledBy: 'settings-sync-interval-label', focusKey: 'settings-interval', disabled: !!ui.settingsBusy.syncInterval, rootClass: 'settings-picker', rootAttrs: 'data-setting-picker="syncInterval"' }) +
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
    '<div class="settings-card settings-card-padded settings-card-picker">' + body + '</div>' +
  '</section>';
}

export { syncSectionHtml };
