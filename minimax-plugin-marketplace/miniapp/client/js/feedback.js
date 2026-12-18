import { data, ui, formatDateTime } from './state.js';
import { $ } from './dom.js';
import { t, errorText, resolveStatusVar } from './i18n/index.js';

function failureText(failure) {
  if (!failure) return '';
  if (failure.messageKey) return t(failure.messageKey);
  return errorText(failure.error);
}
function reportFailure(scope, err) {
  data.failures[scope] = { error: err || null, network: !!(err && (err.network || err.code === 'NETWORK')) };
  renderOfflineBanner();
}
function clearFailure(scope) {
  if (data.failures[scope]) {
    delete data.failures[scope];
    renderOfflineBanner();
  }
}
function renderOfflineBanner() {
  var el = $('offline-banner');
  if (!el) return;
  var list = Object.keys(data.failures).map(function (k) { return data.failures[k]; });
  var show = false;
  var text = '';
  if (!navigator.onLine) {
    show = true;
    var extra = '';
    for (var i = 0; i < list.length; i++) {
      if (list[i].network) { extra = failureText(list[i]); break; }
    }
    text = extra ? t('offline.offlineWith', { error: extra }) : t('offline.offline');
  } else if (list.length) {
    show = true;
    var first = list[0];
    var firstMsg = failureText(first);
    text = first.network ? t('offline.connectFailed', { error: firstMsg }) : t('offline.requestFailed', { error: firstMsg });
  }
  if (show) {
    var stamp = data.cacheSavedAt ? formatDateTime(data.cacheSavedAt) : '';
    text += stamp ? t('offline.cacheShown', { time: stamp }) : t('offline.noCache');
  }
  el.textContent = text;
  el.hidden = !show;
}

var TOAST_HOLD_MS = 3600;
var TOAST_EXIT_MS = 200;
var holdTimer = null;
var exitTimer = null;

function toastNode(id) {
  if (typeof document === 'undefined' || !document) return null;
  return $(id);
}
function toastClass(kind) {
  return 'toast toast-' + (kind || 'info');
}
function unrefTimer(id) {
  if (id && typeof id.unref === 'function') id.unref();
  return id;
}
function clearToastTimers() {
  if (holdTimer) { clearTimeout(holdTimer); holdTimer = null; }
  if (exitTimer) { clearTimeout(exitTimer); exitTimer = null; }
}

function renderStatus() {
  var toast = toastNode('toast');
  var textEl = toastNode('toast-text');
  if (!toast || !textEl) return;
  var current = ui.status;
  if (!current) {
    toast.hidden = true;
    toast.className = 'toast';
    textEl.textContent = '';
    return;
  }
  var vars = {};
  Object.keys(current.vars || {}).forEach(function (k) { vars[k] = resolveStatusVar(current.vars[k]); });
  textEl.textContent = t(current.key, vars);
  var leaving = typeof toast.className === 'string' && toast.className.indexOf('toast-leaving') !== -1;
  toast.className = leaving ? toastClass(current.kind) + ' toast-leaving' : toastClass(current.kind);
  toast.hidden = false;
}
function setStatus(key, vars, kind) {
  ui.status = { key: key, vars: vars || {}, kind: kind || 'info' };
  clearToastTimers();
  var toast = toastNode('toast');
  if (toast) toast.className = toastClass(ui.status.kind);
  renderStatus();
  holdTimer = unrefTimer(setTimeout(function () {
    holdTimer = null;
    var el = toastNode('toast');
    if (el) {
      el.className = toastClass(ui.status && ui.status.kind) + ' toast-leaving';
      el.hidden = false;
    }
    exitTimer = unrefTimer(setTimeout(function () {
      exitTimer = null;
      ui.status = null;
      renderStatus();
    }, TOAST_EXIT_MS));
  }, TOAST_HOLD_MS));
}
function clearStatus() {
  clearToastTimers();
  ui.status = null;
  renderStatus();
}

export { reportFailure, clearFailure, renderOfflineBanner, renderStatus, setStatus, clearStatus, TOAST_HOLD_MS, TOAST_EXIT_MS };
