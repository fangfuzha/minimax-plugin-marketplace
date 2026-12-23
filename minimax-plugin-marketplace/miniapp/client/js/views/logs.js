// Logs page: view, filter, search, paginate, refresh and clear backend event logs.
import { state, ui, env, lockRefreshWidth, clearRefreshWidth } from '../state.js';
import { $, esc, captureFocusKey, focusKey } from '../dom.js';
import { t, errorText } from '../i18n/index.js';
import { ICONS } from '../icons.js';
import { setStatus } from '../feedback.js';
import { apiFetch, toErrorInfo } from '../api.js';
import { renderConfirmDialog } from '../dialogs.js';
import { refreshButtonHtml } from '../refresh-button.js';
import { pickerHtml } from '../picker.js';
import { statusHtml, placeholderHtml, placeholderErrorHtml } from './settings/bits.js';

var LEVELS = ['', 'info', 'warn', 'error'];
var LEVEL_LABEL_KEYS = { '': 'logs.filter.all', info: 'logs.filter.info', warn: 'logs.filter.warn', error: 'logs.filter.error' };
var LOG_LIMIT = 200;
var META_MAX_DEPTH = 3;
var META_MAX_ITEMS = 20;
var META_ARRAY_PREVIEW = 8;
var COPY_HOLD_MS = 1500;
var seq = 0;

// Fixed parameter order (limit, offset, level, category, q) keeps request URLs predictable.
function buildLogsPath(params) {
  var p = params || {};
  var limit = typeof p.limit === 'number' && isFinite(p.limit) && p.limit > 0 ? Math.floor(p.limit) : LOG_LIMIT;
  var path = '/api/logs?limit=' + encodeURIComponent(String(limit));
  if (typeof p.offset === 'number' && isFinite(p.offset) && p.offset > 0) path += '&offset=' + encodeURIComponent(String(Math.floor(p.offset)));
  if (p.level) path += '&level=' + encodeURIComponent(String(p.level));
  if (p.category) path += '&category=' + encodeURIComponent(String(p.category));
  var q = typeof p.q === 'string' ? p.q.trim() : '';
  if (q) path += '&q=' + encodeURIComponent(q);
  return path;
}

function isPrimitive(value) {
  return value !== null && value !== undefined && typeof value !== 'object';
}

// Nested meta keeps dotted paths; object arrays recurse with [i] suffixes; primitive arrays join.
function flattenMeta(value, prefix, depth, items) {
  if (value === null || value === undefined) return;
  if (isPrimitive(value)) {
    items.push({ key: prefix, value: String(value) });
    return;
  }
  if (depth >= META_MAX_DEPTH) return;
  if (Array.isArray(value)) {
    var primitiveOnly = true;
    for (var i = 0; i < value.length; i++) {
      if (value[i] !== null && value[i] !== undefined && typeof value[i] === 'object') { primitiveOnly = false; break; }
    }
    if (primitiveOnly) {
      var flat = [];
      var shown = 0;
      for (var j = 0; j < value.length && shown < META_ARRAY_PREVIEW; j++) {
        if (value[j] === null || value[j] === undefined) continue;
        flat.push(String(value[j]));
        shown++;
      }
      if (value.length > META_ARRAY_PREVIEW) flat.push('…');
      items.push({ key: prefix, value: flat.join(', ') });
      return;
    }
    for (var k = 0; k < value.length; k++) {
      if (value[k] === null || value[k] === undefined) continue;
      flattenMeta(value[k], prefix + '[' + k + ']', depth + 1, items);
    }
    return;
  }
  var keys = Object.keys(value);
  for (var m = 0; m < keys.length; m++) {
    var child = value[keys[m]];
    if (child === null || child === undefined) continue;
    flattenMeta(child, prefix ? prefix + '.' + keys[m] : keys[m], depth + 1, items);
  }
}

function metaItems(meta) {
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return null;
  var items = [];
  flattenMeta(meta, '', 0, items);
  if (!items.length) return null;
  if (items.length > META_MAX_ITEMS) {
    var kept = items.slice(0, META_MAX_ITEMS - 1);
    kept.push({ key: '…', value: '+' + (items.length - (META_MAX_ITEMS - 1)) });
    return kept;
  }
  return items;
}

function normalizeEntry(raw) {
  if (!raw || typeof raw !== 'object') return null;
  var level = raw.level === 'error' || raw.level === 'warn' ? raw.level : 'info';
  var ts = typeof raw.ts === 'string' ? raw.ts : '';
  var category = typeof raw.category === 'string' && raw.category ? raw.category : 'app';
  var message = typeof raw.message === 'string' ? raw.message : '';
  return { ts: ts, level: level, category: category, message: message, meta: metaItems(raw.meta) };
}

// Log timestamps need seconds; other pages keep the shared minute-precision formatter.
function formatLogTime(value) {
  if (!value) return '—';
  var d = new Date(value);
  if (isNaN(d.getTime())) return String(value);
  try {
    return d.toLocaleString(env.currentLang === 'zh' ? 'zh-CN' : 'en-US', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch (e) {
    return d.toISOString();
  }
}

// Compact single-line timestamp for dense rows; the full localized time stays in the title.
function formatCompactLogTime(value) {
  if (!value) return '—';
  var d = new Date(value);
  if (isNaN(d.getTime())) return String(value);
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  return pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
}

function entrySignature(entry) {
  return [entry.ts, entry.level, entry.category, entry.message, JSON.stringify(entry.meta || null)].join('|');
}

function filterButtonsHtml() {
  return LEVELS.map(function (level) {
    var active = ui.logsLevel === level;
    return '<button type="button" class="segmented-option" aria-pressed="' + (active ? 'true' : 'false') + '" data-action="logs-filter" data-logs-level="' + esc(level) + '" data-focus-key="logs-filter-' + esc(level || 'all') + '">' +
      esc(t(LEVEL_LABEL_KEYS[level])) + '</button>';
  }).join('');
}
function categoryOptions() {
  var options = [{ value: '', label: t('logs.allCategories') }];
  var list = Array.isArray(ui.logsCategories) ? ui.logsCategories : [];
  var found = false;
  for (var i = 0; i < list.length; i++) {
    var c = list[i];
    if (!c || typeof c.name !== 'string' || !c.name) continue;
    if (c.name === ui.logsCategory) found = true;
    options.push({ value: c.name, label: c.name + ' (' + (typeof c.count === 'number' ? c.count : 0) + ')' });
  }
  // Keep a stale selection visible instead of silently showing the first option.
  if (ui.logsCategory && !found) options.push({ value: ui.logsCategory, label: ui.logsCategory });
  return options;
}
function reportHtml() {
  var report = ui.logsReport;
  if (!report) return '';
  var text = '';
  var kind = 'success';
  if (report.kind === 'cleared') {
    text = t('logs.cleared', { count: report.count || 0 });
  } else if (report.kind === 'refreshed') {
    text = t('logs.refreshed', { count: report.count || 0 });
  } else if (report.kind === 'clear-error') {
    text = t('logs.clearFailed', { error: errorText(report.error) });
    kind = 'error';
  } else {
    return '';
  }
  return statusHtml(text, kind);
}
function metaText(entry) {
  if (!entry || !entry.meta || !entry.meta.length) return '';
  return entry.meta.map(function (item) { return item.key + '=' + item.value; }).join(' ');
}
// Dense row: a fixed lead (level, category, time), a wrapping message/meta flow and the copy button.
// The meta block is rendered as one key=value string so the flow can move it to a second line
// as a whole instead of squeezing every pair into a narrow column.
function entryHtml(entry, index) {
  var fullTime = entry.ts ? formatLogTime(entry.ts) : '—';
  var shortTime = entry.ts ? formatCompactLogTime(entry.ts) : '—';
  var meta = metaText(entry);
  var metaHtml = meta ? '<span class="log-meta" title="' + esc(meta) + '">' + esc(meta) + '</span>' : '';
  var copyLabel = t('logs.copyEntry');
  return '<li class="log-entry log-level-' + esc(entry.level) + '">' +
    '<span class="log-lead">' +
      '<span class="pill log-pill log-pill-' + esc(entry.level) + '">' + esc(t(LEVEL_LABEL_KEYS[entry.level] || LEVEL_LABEL_KEYS.info)) + '</span>' +
      '<span class="chip log-category" title="' + esc(entry.category) + '">' + esc(entry.category) + '</span>' +
      '<time class="log-time" datetime="' + esc(entry.ts) + '" title="' + esc(fullTime) + '">' + esc(shortTime) + '</time>' +
    '</span>' +
    '<div class="log-flow">' +
      '<p class="log-message" title="' + esc(entry.message) + '">' + esc(entry.message) + '</p>' +
      metaHtml +
    '</div>' +
    '<button type="button" class="icon-btn log-copy-btn" data-action="logs-copy" data-log-index="' + index + '" data-focus-key="logs-copy-' + index + '" aria-label="' + esc(copyLabel) + '" title="' + esc(copyLabel) + '">' + ICONS.copy + '</button>' +
  '</li>';
}
function logsHtml() {
  var busy = ui.logsLoading || ui.logsClearing;
  var entries = ui.logsEntries || [];
  var total = typeof ui.logsTotal === 'number' ? ui.logsTotal : 0;
  var hasAnyLogs = ui.logsStoreTotal > 0 || entries.length > 0;
  var hasFilters = !!(ui.logsLevel || ui.logsCategory || String(ui.logsQuery || '').trim());
  var toolbar =
    '<div class="logs-toolbar">' +
      '<div class="logs-filters" role="group" aria-label="' + esc(t('logs.filterLabel')) + '">' + filterButtonsHtml() + '</div>' +
      pickerHtml({
        id: 'logs-category',
        menuId: 'logs-category-menu',
        options: categoryOptions(),
        value: ui.logsCategory,
        open: ui.openPicker === 'logs-category',
        ariaLabel: t('logs.categoryFilterLabel'),
        focusKey: 'logs-category',
        rootClass: 'logs-category-picker'
      }) +
      '<input id="logs-search" class="settings-input logs-search-input" type="search" value="' + esc(ui.logsQuery || '') + '" placeholder="' + esc(t('logs.searchPlaceholder')) + '" aria-label="' + esc(t('logs.searchLabel')) + '" data-focus-key="logs-search" autocomplete="off" spellcheck="false">' +
      '<div class="logs-actions">' +
        '<span class="logs-count">' + esc(t('logs.count', { count: total })) + '</span>' +
        refreshButtonHtml({ action: 'logs-refresh', focusKey: 'logs-refresh', disabled: busy || ui.logsLoadingMore, busy: ui.logsLoading, busyLabel: t('common.refreshing'), widthKey: 'logs', label: t('logs.refresh') }) +
        '<button type="button" class="btn btn-danger-outline btn-sm" data-action="logs-clear" data-focus-key="logs-clear"' + (busy || ui.logsLoadingMore || !hasAnyLogs ? ' disabled' : '') + '>' + esc(t(ui.logsClearing ? 'logs.clearing' : 'logs.clear')) + '</button>' +
      '</div>' +
    '</div>';
  var body = '';
  if (ui.logsLoading && !ui.logsLoaded) {
    body = placeholderHtml(t('logs.loading'));
  } else if (ui.logsError && !entries.length) {
    body = placeholderErrorHtml(errorText(ui.logsError) || t('logs.loadFailed'), 'logs-retry', 'logs-retry');
  } else {
    var errorLine = ui.logsError ? '<p class="settings-error" role="alert">' + esc(errorText(ui.logsError)) + '</p>' : '';
    if (!entries.length) {
      body = errorLine + '<div class="settings-placeholder" role="status"><span>' + esc(t(hasFilters ? 'logs.emptyFiltered' : 'logs.empty')) + '</span></div>';
    } else {
      body = errorLine + '<ul class="logs-list" role="list">' + entries.map(entryHtml).join('') + '</ul>';
    }
  }
  var more = '';
  var nextOffset = typeof ui.logsNextOffset === 'number' ? ui.logsNextOffset : entries.length;
  if (nextOffset < total) {
    more = '<div class="logs-more">' +
      '<span class="logs-showing">' + esc(t('logs.showing', { shown: entries.length, total: total })) + '</span>' +
      '<button type="button" class="btn btn-secondary btn-sm" data-action="logs-load-more" data-focus-key="logs-load-more"' + (ui.logsLoadingMore ? ' disabled aria-busy="true"' : '') + '>' + esc(t(ui.logsLoadingMore ? 'logs.loadingMore' : 'logs.loadMore')) + '</button>' +
    '</div>';
  }
  return '<div class="logs-body">' + toolbar + '<span id="logs-copy-status" class="visually-hidden" role="status" aria-live="polite"></span>' + reportHtml() + body + more + '</div>';
}

function renderLogs() {
  var panel = $('panel-logs');
  if (!panel) return;
  clearLogsCopyTimers();
  var key = ui.focusLogs || captureFocusKey();
  ui.focusLogs = null;
  // Keep the caret of the search field across rerenders (the input element is replaced).
  var placement = null;
  var active = typeof document !== 'undefined' ? document.activeElement : null;
  if (active && active.id === 'logs-search' && typeof active.selectionStart === 'number') {
    placement = { start: active.selectionStart, end: typeof active.selectionEnd === 'number' ? active.selectionEnd : active.selectionStart };
  }
  panel.innerHTML = logsHtml();
  if (!key) return;
  // Keep the pending key while the control is busy so focus returns when it re-enables.
  var outcome = focusKey(panel, key);
  if (outcome === 'disabled') ui.focusLogs = key;
  if (placement && outcome === 'focused' && key === 'logs-search' && typeof panel.querySelector === 'function') {
    var input = panel.querySelector('[data-focus-key="logs-search"]');
    if (input && typeof input.setSelectionRange === 'function') {
      try { input.setSelectionRange(placement.start, placement.end); } catch (e) {}
    }
  }
}

async function loadLogs(options) {
  var opts = options || {};
  var append = !!opts.append;
  var mySeq = ++seq;
  if (append) {
    ui.logsLoadingMore = true;
  } else {
    ui.logsLoading = true;
    ui.logsLoadingMore = false;
  }
  ui.logsError = null;
  if (!opts.keepReport) ui.logsReport = null;
  renderLogs();
  try {
    var offset = append ? (ui.logsNextOffset || 0) : 0;
    var path = buildLogsPath({ limit: LOG_LIMIT, offset: offset, level: ui.logsLevel, category: ui.logsCategory, q: ui.logsQuery });
    var payload = await apiFetch(path);
    if (mySeq !== seq) return false;
    var rawEntries = payload && Array.isArray(payload.entries) ? payload.entries : [];
    var normalized = [];
    for (var i = 0; i < rawEntries.length; i++) {
      var entry = normalizeEntry(rawEntries[i]);
      if (entry) normalized.push(entry);
    }
    if (append) {
      var seen = {};
      (ui.logsEntries || []).forEach(function (existing) { seen[entrySignature(existing)] = true; });
      normalized.forEach(function (next) {
        var sig = entrySignature(next);
        if (seen[sig]) return;
        seen[sig] = true;
        ui.logsEntries.push(next);
      });
    } else {
      ui.logsEntries = normalized;
      ui.logsLoaded = true;
    }
    if (payload && typeof payload.total === 'number') ui.logsTotal = payload.total;
    else if (!append) ui.logsTotal = ui.logsEntries.length;
    ui.logsStoreTotal = payload && typeof payload.storeTotal === 'number' ? payload.storeTotal : ui.logsTotal;
    ui.logsCategories = payload && Array.isArray(payload.categories) ? payload.categories : [];
    ui.logsError = null;
    if (append) {
      // Advance by the raw page size the server consumed, not the de-duplicated list length.
      ui.logsNextOffset = (typeof ui.logsNextOffset === 'number' ? ui.logsNextOffset : 0) + rawEntries.length;
      // An empty page means the server has nothing past this offset; stop offering load more.
      if (rawEntries.length === 0) ui.logsNextOffset = ui.logsTotal;
    } else {
      ui.logsNextOffset = rawEntries.length;
    }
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
      ui.logsLoadingMore = false;
      clearRefreshWidth('logs');
      renderLogs();
    }
  }
}

function cancelLogsSearch() {
  if (ui.logsSearchTimer) {
    clearTimeout(ui.logsSearchTimer);
    ui.logsSearchTimer = null;
  }
}

function handleLogsSearchInput(value) {
  ui.logsQuery = String(value === null || value === undefined ? '' : value);
  cancelLogsSearch();
  ui.logsSearchTimer = setTimeout(function () {
    ui.logsSearchTimer = null;
    if (state.tab === 'logs') loadLogs();
  }, 250);
}

function enterLogs() {
  cancelLogsSearch();
  ui.logsEntries = [];
  ui.logsTotal = 0;
  ui.logsStoreTotal = 0;
  ui.logsCategories = [];
  ui.logsNextOffset = 0;
  ui.logsLoaded = false;
  ui.logsLoading = true;
  ui.logsLoadingMore = false;
  ui.logsClearing = false;
  ui.logsError = null;
  ui.logsReport = null;
  ui.pendingLogsClear = false;
  ui.focusLogs = null;
  renderLogs();
  loadLogs();
}
function refreshLogs(button) {
  if (ui.logsLoading || ui.logsLoadingMore || ui.logsClearing) return Promise.resolve(false);
  lockRefreshWidth('logs', button);
  ui.focusLogs = 'logs-refresh';
  return loadLogs({ announce: true });
}
function retryLogs() {
  if (ui.logsLoading || ui.logsLoadingMore || ui.logsClearing) return Promise.resolve(false);
  ui.focusLogs = 'logs-retry';
  return loadLogs();
}
function setLogsLevel(level) {
  if (ui.logsLoading || ui.logsLoadingMore || ui.logsClearing) return Promise.resolve(false);
  var next = LEVELS.indexOf(level) !== -1 ? level : '';
  if (next === ui.logsLevel) return Promise.resolve(true);
  ui.logsLevel = next;
  ui.logsEntries = [];
  ui.logsTotal = 0;
  ui.logsNextOffset = 0;
  ui.logsLoaded = false;
  ui.logsReport = null;
  ui.focusLogs = 'logs-filter-' + (next || 'all');
  return loadLogs();
}
function applyLogsCategory(value) {
  ui.logsCategory = value || '';
  ui.logsNextOffset = 0;
  ui.focusLogs = 'logs-category';
  ui.logsReport = null;
  ui.logsError = null;
  return loadLogs();
}
function loadMoreLogs(button) {
  if (ui.logsLoading || ui.logsLoadingMore || ui.logsClearing) return Promise.resolve(false);
  if ((ui.logsNextOffset || 0) >= (ui.logsTotal || 0)) return Promise.resolve(false);
  ui.focusLogs = 'logs-load-more';
  if (button) lockRefreshWidth('logs-more', button);
  return loadLogs({ append: true });
}
function requestClearLogs() {
  if (ui.logsLoading || ui.logsLoadingMore || ui.logsClearing) return;
  if (!(ui.logsStoreTotal > 0) && !ui.logsEntries.length) return;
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

// Plain single-line text for pasting into an issue or terminal: no HTML escaping.
function formatLogCopyText(entry) {
  if (!entry) return '';
  var text = (entry.ts ? entry.ts + ' ' : '') + '[' + (entry.level || 'info') + '] [' + (entry.category || 'app') + ']';
  if (entry.message) text += ' ' + entry.message;
  var meta = metaText(entry);
  if (meta) text += ' ' + meta;
  return text;
}

// Off-screen textarea + execCommand fallback for browsers without the async clipboard API.
function fallbackCopy(text) {
  if (typeof document === 'undefined' || !document) return false;
  if (typeof document.execCommand !== 'function' || typeof document.createElement !== 'function') return false;
  var area = document.createElement('textarea');
  var body = document.body;
  if (!area || !body || typeof body.appendChild !== 'function') return false;
  area.value = text;
  if (typeof area.setAttribute === 'function') area.setAttribute('readonly', '');
  if (area.style) {
    area.style.position = 'fixed';
    area.style.top = '-1000px';
    area.style.opacity = '0';
  }
  body.appendChild(area);
  var copied = false;
  try {
    if (typeof area.select === 'function') area.select();
    copied = document.execCommand('copy') === true;
  } catch (e) {
    copied = false;
  }
  try {
    if (typeof body.removeChild === 'function') body.removeChild(area);
  } catch (e) {}
  return copied;
}

function copyText(text) {
  return new Promise(function (resolve) {
    var nav = typeof navigator !== 'undefined' ? navigator : null;
    var clipboard = nav && nav.clipboard;
    if (clipboard && typeof clipboard.writeText === 'function') {
      var pending = null;
      try {
        pending = clipboard.writeText(text);
      } catch (e) {
        pending = null;
      }
      if (pending && typeof pending.then === 'function') {
        pending.then(function () { resolve(true); }, function () { resolve(fallbackCopy(text)); });
        return;
      }
      if (pending !== null) {
        resolve(true);
        return;
      }
    }
    resolve(fallbackCopy(text));
  });
}

function announceCopy(key) {
  var live = $('logs-copy-status');
  if (live) live.textContent = t(key);
}

function restoreCopyButton(button) {
  if (!button) return;
  if (button.classList && typeof button.classList.remove === 'function') button.classList.remove('is-copied');
  button.innerHTML = ICONS.copy;
  button.setAttribute('aria-label', t('logs.copyEntry'));
  button.setAttribute('title', t('logs.copyEntry'));
}

function markCopied(button, index) {
  if (!button) return;
  if (button.classList && typeof button.classList.add === 'function') button.classList.add('is-copied');
  button.innerHTML = ICONS.check;
  button.setAttribute('aria-label', t('logs.copied'));
  button.setAttribute('title', t('logs.copied'));
  if (ui.logsCopyTimers[index]) clearTimeout(ui.logsCopyTimers[index]);
  ui.logsCopyTimers[index] = setTimeout(function () {
    delete ui.logsCopyTimers[index];
    restoreCopyButton(button);
  }, COPY_HOLD_MS);
}

function clearLogsCopyTimers() {
  var timers = ui.logsCopyTimers || {};
  Object.keys(timers).forEach(function (key) { clearTimeout(timers[key]); });
  ui.logsCopyTimers = {};
}

// Copies one rendered entry; never re-renders the list, so focus and scroll stay put.
function copyLogEntry(index, button) {
  var entries = ui.logsEntries || [];
  var idx = Number(index);
  if (!isFinite(idx) || idx < 0 || idx >= entries.length) return Promise.resolve(false);
  return copyText(formatLogCopyText(entries[idx])).then(function (copied) {
    if (copied) {
      announceCopy('logs.copied');
      markCopied(button, idx);
    } else {
      announceCopy('logs.copyFailed');
      setStatus('logs.copyFailed', {}, 'warning');
      restoreCopyButton(button);
    }
    return copied;
  });
}

export { enterLogs, renderLogs, loadLogs, refreshLogs, retryLogs, setLogsLevel, requestClearLogs, clearLogs, buildLogsPath, applyLogsCategory, loadMoreLogs, handleLogsSearchInput, cancelLogsSearch, formatLogCopyText, copyLogEntry, clearLogsCopyTimers };
