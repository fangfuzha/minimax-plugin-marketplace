// Logs page: view, filter, refresh and clear backend event logs.
import { ui, formatDateTime, lockRefreshWidth, refreshWidthAttr, clearRefreshWidth } from '../state.js';
import { $, esc, captureFocusKey } from '../dom.js';
import { t, errorText } from '../i18n/index.js';
import { apiFetch } from '../api.js';
import { renderConfirmDialog } from '../dialogs.js';
import { ICONS } from '../icons.js';

var LEVELS = ['', 'info', 'warn', 'error'];
var LEVEL_LABEL_KEYS = { '': 'logs.filter.all', info: 'logs.filter.info', warn: 'logs.filter.warn', error: 'logs.filter.error' };
var LOG_LIMIT = 200;
var seq = 0;

function toErrorInfo(err) {
  if (!err) return { code: '', message: '' };
  if (typeof err === 'string') return { code: '', message: err };
  return {
    code: typeof err.code === 'string' ? err.code : '',
    message: typeof err.message === 'string' ? err.message : String(err)
  };
}
function normalizeEntry(raw) {
  if (!raw || typeof raw !== 'object') return null;
  var level = raw.level === 'error' || raw.level === 'warn' ? raw.level : 'info';
  var ts = typeof raw.ts === 'string' ? raw.ts : '';
  var category = typeof raw.category === 'string' && raw.category ? raw.category : 'app';
  var message = typeof raw.message === 'string' ? raw.message : '';
  var meta = null;
  if (raw.meta && typeof raw.meta === 'object' && !Array.isArray(raw.meta)) {
    var keys = Object.keys(raw.meta).slice(0, 12);
    var items = [];
    for (var i = 0; i < keys.length; i++) {
      var value = raw.meta[keys[i]];
      if (value === null || value === undefined) continue;
      if (Array.isArray(value)) {
        var flat = [];
        for (var j = 0; j < value.length && j < 8; j++) {
          var item = value[j];
          if (item === null || typeof item === 'object') continue;
          flat.push(String(item));
        }
        items.push({ key: keys[i], value: flat.join(', ') });
      } else if (typeof value !== 'object') {
        items.push({ key: keys[i], value: String(value) });
      }
    }
    if (items.length) meta = items;
  }
  return { ts: ts, level: level, category: category, message: message, meta: meta };
}

function filterButtonsHtml() {
  return LEVELS.map(function (level) {
    var active = ui.logsLevel === level;
    return '<button type="button" class="segmented-option" aria-pressed="' + (active ? 'true' : 'false') + '" data-action="logs-filter" data-logs-level="' + esc(level) + '" data-focus-key="logs-filter-' + esc(level || 'all') + '">' +
      esc(t(LEVEL_LABEL_KEYS[level])) + '</button>';
  }).join('');
}
function reportHtml() {
  var report = ui.logsReport;
  if (!report) return '';
  var text = '';
  var cls = 'settings-status-success';
  if (report.kind === 'cleared') {
    text = t('logs.cleared', { count: report.count || 0 });
  } else if (report.kind === 'refreshed') {
    text = t('logs.refreshed', { count: report.count || 0 });
  } else if (report.kind === 'clear-error') {
    text = t('logs.clearFailed', { error: errorText(report.error) });
    cls = 'settings-status-error';
  } else {
    return '';
  }
  return '<p class="settings-status ' + cls + '" role="status">' + esc(text) + '</p>';
}
function entryHtml(entry) {
  var time = entry.ts ? formatDateTime(entry.ts) : '—';
  var metaHtml = '';
  if (entry.meta && entry.meta.length) {
    metaHtml = '<div class="log-meta">' + entry.meta.map(function (item) {
      return '<span class="log-meta-item"><span class="log-meta-key">' + esc(item.key) + '</span><span class="log-meta-value">' + esc(item.value) + '</span></span>';
    }).join('') + '</div>';
  }
  return '<li class="log-entry log-level-' + esc(entry.level) + '">' +
    '<div class="log-entry-head">' +
      '<span class="pill log-pill log-pill-' + esc(entry.level) + '">' + esc(t(LEVEL_LABEL_KEYS[entry.level] || LEVEL_LABEL_KEYS.info)) + '</span>' +
      '<span class="chip">' + esc(entry.category) + '</span>' +
      '<time class="log-time" datetime="' + esc(entry.ts) + '">' + esc(time) + '</time>' +
    '</div>' +
    '<p class="log-message">' + esc(entry.message) + '</p>' +
    metaHtml +
  '</li>';
}
function logsHtml() {
  var busy = ui.logsLoading || ui.logsClearing;
  var entries = ui.logsEntries || [];
  var toolbar =
    '<div class="logs-toolbar">' +
      '<div class="logs-filters" role="group" aria-label="' + esc(t('logs.filterLabel')) + '">' + filterButtonsHtml() + '</div>' +
      '<div class="logs-actions">' +
        '<span class="logs-count">' + esc(t('logs.count', { count: ui.logsTotal || 0 })) + '</span>' +
        '<button type="button" class="btn btn-secondary btn-sm" data-action="logs-refresh" data-focus-key="logs-refresh"' + (busy ? ' disabled' : '') + (ui.logsLoading ? ' aria-busy="true" aria-label="' + esc(t('common.refreshing')) + '"' + refreshWidthAttr('logs') : '') + '>' + (ui.logsLoading ? ICONS.refresh : esc(t('logs.refresh'))) + '</button>' +
        '<button type="button" class="btn btn-danger-outline btn-sm" data-action="logs-clear" data-focus-key="logs-clear"' + (busy || !entries.length ? ' disabled' : '') + '>' + esc(t(ui.logsClearing ? 'logs.clearing' : 'logs.clear')) + '</button>' +
      '</div>' +
    '</div>';
  var body = '';
  if (ui.logsLoading && !ui.logsLoaded) {
    body = '<div class="settings-placeholder" role="status"><span class="spinner" aria-hidden="true"></span><span>' + esc(t('logs.loading')) + '</span></div>';
  } else if (ui.logsError && !entries.length) {
    body = '<div class="settings-placeholder settings-placeholder-error" role="alert"><span>' + esc(errorText(ui.logsError) || t('logs.loadFailed')) + '</span>' +
      '<button type="button" class="btn btn-secondary btn-sm" data-action="logs-retry" data-focus-key="logs-retry">' + esc(t('common.retry')) + '</button></div>';
  } else {
    var errorLine = ui.logsError ? '<p class="settings-error" role="alert">' + esc(errorText(ui.logsError)) + '</p>' : '';
    if (!entries.length) {
      body = errorLine + '<div class="settings-placeholder" role="status"><span>' + esc(t(ui.logsLevel ? 'logs.emptyFiltered' : 'logs.empty')) + '</span></div>';
    } else {
      body = errorLine + '<ul class="logs-list" role="list">' + entries.map(entryHtml).join('') + '</ul>';
    }
  }
  return '<div class="logs-body">' + toolbar + reportHtml() + body + '</div>';
}

function renderLogs() {
  var panel = $('panel-logs');
  if (!panel) return;
  var key = ui.focusLogs || captureFocusKey();
  ui.focusLogs = null;
  panel.innerHTML = logsHtml();
  if (!key) return;
  var nodes = typeof panel.querySelectorAll === 'function' ? panel.querySelectorAll('[data-focus-key]') : [];
  for (var i = 0; i < nodes.length; i++) {
    if (nodes[i].getAttribute('data-focus-key') === key) {
      if (!nodes[i].disabled && typeof nodes[i].focus === 'function') nodes[i].focus();
      // Keep the pending key while the control is busy so focus returns when it re-enables.
      else ui.focusLogs = key;
      break;
    }
  }
}

async function loadLogs(options) {
  var opts = options || {};
  var mySeq = ++seq;
  ui.logsLoading = true;
  ui.logsError = null;
  if (!opts.keepReport) ui.logsReport = null;
  renderLogs();
  try {
    var path = '/api/logs?limit=' + LOG_LIMIT;
    if (ui.logsLevel) path += '&level=' + encodeURIComponent(ui.logsLevel);
    var payload = await apiFetch(path);
    if (mySeq !== seq) return false;
    var rawEntries = payload && Array.isArray(payload.entries) ? payload.entries : [];
    var normalized = [];
    for (var i = 0; i < rawEntries.length; i++) {
      var entry = normalizeEntry(rawEntries[i]);
      if (entry) normalized.push(entry);
    }
    ui.logsEntries = normalized;
    ui.logsTotal = payload && typeof payload.total === 'number' ? payload.total : normalized.length;
    ui.logsLoaded = true;
    ui.logsError = null;
    if (opts.announce) ui.logsReport = { kind: 'refreshed', count: ui.logsTotal };
    return true;
  } catch (err) {
    if (mySeq !== seq) return false;
    ui.logsError = toErrorInfo(err);
    if (opts.announce) ui.logsReport = null;
    return false;
  } finally {
    if (mySeq === seq) {
      ui.logsLoading = false;
      clearRefreshWidth('logs');
      renderLogs();
    }
  }
}

function enterLogs() {
  ui.logsEntries = [];
  ui.logsTotal = 0;
  ui.logsLoaded = false;
  ui.logsLoading = true;
  ui.logsClearing = false;
  ui.logsLevel = '';
  ui.logsError = null;
  ui.logsReport = null;
  ui.pendingLogsClear = false;
  ui.focusLogs = null;
  renderLogs();
  loadLogs();
}
function refreshLogs(button) {
  if (ui.logsLoading || ui.logsClearing) return Promise.resolve(false);
  lockRefreshWidth('logs', button);
  ui.focusLogs = 'logs-refresh';
  return loadLogs({ announce: true });
}
function retryLogs() {
  if (ui.logsLoading || ui.logsClearing) return Promise.resolve(false);
  ui.focusLogs = 'logs-retry';
  return loadLogs();
}
function setLogsLevel(level) {
  if (ui.logsLoading || ui.logsClearing) return Promise.resolve(false);
  var next = LEVELS.indexOf(level) !== -1 ? level : '';
  if (next === ui.logsLevel) return Promise.resolve(true);
  ui.logsLevel = next;
  ui.logsEntries = [];
  ui.logsTotal = 0;
  ui.logsLoaded = false;
  ui.logsReport = null;
  ui.focusLogs = 'logs-filter-' + (next || 'all');
  return loadLogs();
}
function requestClearLogs() {
  if (ui.logsLoading || ui.logsClearing) return;
  if (!ui.logsEntries.length) return;
  ui.pendingLogsClear = true;
  ui.focusConfirm = 'confirm-cancel';
  renderLogs();
  renderConfirmDialog();
}
async function clearLogs() {
  if (ui.logsClearing) return false;
  ui.logsClearing = true;
  ui.logsReport = null;
  ui.pendingLogsClear = false;
  ui.focusLogs = 'logs-clear';
  renderLogs();
  try {
    var res = await apiFetch('/api/logs/clear', { method: 'POST' });
    var cleared = res && typeof res.cleared === 'number' ? res.cleared : 0;
    ui.logsReport = { kind: 'cleared', count: cleared };
    ui.logsClearing = false;
    await loadLogs({ keepReport: true });
    return true;
  } catch (err) {
    ui.logsReport = { kind: 'clear-error', error: toErrorInfo(err) };
    return false;
  } finally {
    ui.logsClearing = false;
    renderLogs();
  }
}

export { enterLogs, renderLogs, loadLogs, refreshLogs, retryLogs, setLogsLevel, requestClearLogs, clearLogs };
