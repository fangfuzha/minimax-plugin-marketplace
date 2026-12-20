import { firstText } from './state.js';
import { t } from './i18n/index.js';

var REQUEST_HEADER_VALUE = 'minimax-plugin-marketplace';
var DEFAULT_TIMEOUT_MS = 15000;

function makeError(code, message, status, details) {
  var err = new Error(message || t('errors.FAILED'));
  err.code = code || 'UNKNOWN';
  err.status = status || 0;
  err.details = details;
  return err;
}
function unwrap(payload) {
  if (payload && typeof payload === 'object' && !Array.isArray(payload) && 'data' in payload) {
    var keys = Object.keys(payload);
    var plain = keys.every(function (k) { return k === 'ok' || k === 'data'; });
    if (plain) return payload.data;
  }
  return payload;
}
function pickList(payload, keys) {
  var value = unwrap(payload);
  if (Array.isArray(value)) return value;
  if (value && typeof value === 'object') {
    for (var i = 0; i < keys.length; i++) {
      if (Array.isArray(value[keys[i]])) return value[keys[i]];
    }
  }
  return [];
}

function toErrorInfo(err) {
  if (!err) return { code: '', message: '' };
  if (typeof err === 'string') return { code: '', message: err };
  return {
    code: typeof err.code === 'string' ? err.code : '',
    message: typeof err.message === 'string' ? err.message : String(err)
  };
}

async function apiFetch(path, options) {
  var opts = options || {};
  var init = {
    method: opts.method || 'GET',
    headers: { 'Accept': 'application/json', 'X-Requested-With': REQUEST_HEADER_VALUE },
    cache: 'no-store'
  };
  if (opts.body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(opts.body);
  }
  var controller = null;
  var timer = null;
  var timedOut = false;
  var externalSignal = opts.signal || null;
  if (externalSignal) {
    init.signal = externalSignal;
  } else if (typeof AbortController === 'function') {
    controller = new AbortController();
    init.signal = controller.signal;
    var timeoutMs = typeof opts.timeoutMs === 'number' && opts.timeoutMs >= 0 ? opts.timeoutMs : DEFAULT_TIMEOUT_MS;
    if (timeoutMs > 0) {
      timer = setTimeout(function () {
        timedOut = true;
        try { controller.abort(); } catch (e) {}
      }, timeoutMs);
    }
  }
  var res;
  try {
    res = await fetch(path, init);
  } catch (cause) {
    if (timer) { clearTimeout(timer); timer = null; }
    if (timedOut) throw makeError('TIMEOUT', t('errors.TIMEOUT'), 0, null);
    if (externalSignal && externalSignal.aborted) {
      var abortErr = makeError('ABORTED', t('errors.ABORTED'), 0, null);
      abortErr.aborted = true;
      throw abortErr;
    }
    var netErr = makeError('NETWORK', t('errors.NETWORK'), 0, null);
    netErr.network = true;
    throw netErr;
  }
  var text = '';
  try {
    text = await res.text();
  } catch (e) {
    if (timedOut) throw makeError('TIMEOUT', t('errors.TIMEOUT'), 0, null);
    if (externalSignal && externalSignal.aborted) throw makeError('ABORTED', t('errors.ABORTED'), 0, null);
    throw makeError('INVALID_RESPONSE', t('errors.INVALID_RESPONSE'), res.status, null);
  } finally {
    if (timer) { clearTimeout(timer); timer = null; }
  }
  var payload = null;
  if (text && text.trim()) {
    try {
      payload = JSON.parse(text);
    } catch (e) {
      throw makeError('INVALID_RESPONSE', t('errors.INVALID_RESPONSE'), res.status, { body: text.slice(0, 200) });
    }
  }
  if (payload && typeof payload === 'object' && payload.ok === false) {
    var info = payload.error && typeof payload.error === 'object' ? payload.error : {};
    var reason = typeof payload.reason === 'string' && payload.reason ? payload.reason : '';
    var code = firstText(info.code, payload.code, '', 'HTTP_' + res.status);
    var msg = firstText(info.message, reason, payload.message, t('errors.HTTP_STATUS', { status: res.status }));
    var err = makeError(code, msg, res.status, payload);
    if (reason) err.reason = reason;
    throw err;
  }
  if (!res.ok) {
    throw makeError('HTTP_' + res.status, t('errors.HTTP_STATUS', { status: res.status }), res.status, payload);
  }
  return payload;
}

export { REQUEST_HEADER_VALUE, DEFAULT_TIMEOUT_MS, makeError, unwrap, pickList, toErrorInfo, apiFetch };
