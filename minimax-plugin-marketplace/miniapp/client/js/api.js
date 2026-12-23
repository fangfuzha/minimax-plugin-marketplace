import { firstText } from './state.js';
import { t } from './i18n/index.js';
import { requestQueue } from './request-queue.js';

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

var QUEUE_PRIORITIES = { preview: 0, detail: 1, catalog: 2, icon: 3 };
var QUEUE_TIMEOUTS = { preview: 180000, detail: 60000, catalog: 60000, icon: 60000 };

// Remote work goes through the shared queue: bounded concurrency, priority and per-task timeout.
// Callers can cancel either while queued or in flight through their own AbortSignal.
function queuedFetch(path, options) {
  var opts = options || {};
  var kind = typeof opts.queue === 'string' && Object.prototype.hasOwnProperty.call(QUEUE_PRIORITIES, opts.queue) ? opts.queue : '';
  var priority = typeof opts.priority === 'number' ? opts.priority : (kind ? QUEUE_PRIORITIES[kind] : 5);
  var timeoutMs = typeof opts.timeoutMs === 'number' ? opts.timeoutMs : (kind ? QUEUE_TIMEOUTS[kind] : 60000);
  return requestQueue.run(function (task) {
    return apiFetch(path, {
      method: opts.method,
      body: opts.body,
      signal: task.signal
    });
  }, {
    priority: priority,
    timeoutMs: timeoutMs,
    signal: opts.signal || null,
    timeoutError: function () { return makeError('TIMEOUT', t('errors.TIMEOUT'), 0, null); }
  }).catch(function (err) {
    if (err && (err.code === 'ABORTED' || err.code === 'TIMEOUT')) {
      var mapped = makeError(err.code, t(err.code === 'TIMEOUT' ? 'errors.TIMEOUT' : 'errors.ABORTED'), 0, null);
      mapped.aborted = true;
      throw mapped;
    }
    throw err;
  });
}

function invalidResponse(details) {
  return makeError('INVALID_RESPONSE', t('errors.INVALID_RESPONSE'), 0, details || null);
}
function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function stringOrNull(value) {
  return typeof value === 'string' && value ? value : null;
}
function catalogMeta(value) {
  var meta = isPlainObject(value) ? value : {};
  var stale = meta.staleWarning === 'remote_fetch_failed' || meta.staleWarning === 'cache_expired' ? meta.staleWarning : null;
  return {
    sourceRevision: stringOrNull(meta.sourceRevision),
    snapshotRevision: stringOrNull(meta.snapshotRevision),
    fromCache: meta.fromCache === true,
    staleWarning: stale
  };
}
function validateCatalogResponse(payload) {
  var value = unwrap(payload);
  var items = null;
  if (Array.isArray(value)) items = value;
  else if (isPlainObject(value)) {
    var keys = ['items', 'catalog', 'plugins', 'entries', 'results'];
    for (var i = 0; i < keys.length; i++) {
      if (Array.isArray(value[keys[i]])) { items = value[keys[i]]; break; }
    }
  }
  if (!items) throw invalidResponse(payload);
  var meta = catalogMeta(value);
  meta.items = items;
  return meta;
}
function validateInstalledResponse(payload) {
  var value = unwrap(payload);
  if (!isPlainObject(value)) throw invalidResponse(payload);
  var items = Array.isArray(value.items) ? value.items : (Array.isArray(value.installed) ? value.installed : (Array.isArray(value.plugins) ? value.plugins : null));
  if (!items) throw invalidResponse(payload);
  var pending = Array.isArray(value.pendingActions) ? value.pendingActions : [];
  return { items: items, pendingActions: pending, sourceRevision: stringOrNull(value.sourceRevision) };
}
function validateDetailResponse(payload) {
  var value = unwrap(payload);
  if (!isPlainObject(value)) throw invalidResponse(payload);
  var plugin = isPlainObject(value.plugin) ? value.plugin : (isPlainObject(value.entry) ? value.entry : (isPlainObject(value.item) ? value.item : null));
  var named = plugin && typeof plugin.name === 'string' && plugin.name;
  if (!named && !(typeof value.name === 'string' && value.name)) throw invalidResponse(payload);
  return {
    value: value,
    sourceRevision: stringOrNull(value.sourceRevision),
    snapshotRevision: stringOrNull(value.snapshotRevision)
  };
}
function validateBackupsResponse(payload) {
  var value = unwrap(payload);
  if (!isPlainObject(value) || !Array.isArray(value.backups)) throw invalidResponse(payload);
  return value.backups;
}
function validateSettingsResponse(payload) {
  var value = unwrap(payload);
  if (!isPlainObject(value) || !isPlainObject(value.settings)) throw invalidResponse(payload);
  return {
    settings: value.settings,
    sync: isPlainObject(value.sync) ? value.sync : null,
    sourceRevision: stringOrNull(value.sourceRevision)
  };
}
// Install/update previews: either an up-to-date result or a complete, confirmable preview.
function validatePreviewResponse(payload) {
  var value = unwrap(payload);
  if (!isPlainObject(value)) throw invalidResponse(payload);
  if (value.upToDate === true) {
    return { upToDate: true, name: stringOrNull(value.name), version: stringOrNull(value.version) };
  }
  var intentOk = value.intent === 'install' || value.intent === 'update' || value.intent === 'reinstall';
  if (typeof value.previewToken !== 'string' || !value.previewToken) throw invalidResponse(payload);
  if (!intentOk) throw invalidResponse(payload);
  if (typeof value.name !== 'string' || !value.name) throw invalidResponse(payload);
  if (typeof value.version !== 'string' || !value.version) throw invalidResponse(payload);
  return value;
}
function validateApplyResponse(payload) {
  var value = unwrap(payload);
  if (!isPlainObject(value) || value.ok !== true) throw invalidResponse(payload);
  return value;
}
function validateOkResponse(payload) {
  var value = unwrap(payload);
  if (!isPlainObject(value) || value.ok !== true) throw invalidResponse(payload);
  return value;
}

export { REQUEST_HEADER_VALUE, DEFAULT_TIMEOUT_MS, makeError, unwrap, pickList, toErrorInfo, apiFetch, queuedFetch, invalidResponse, validateCatalogResponse, validateInstalledResponse, validateDetailResponse, validateBackupsResponse, validateSettingsResponse, validatePreviewResponse, validateApplyResponse, validateOkResponse };
