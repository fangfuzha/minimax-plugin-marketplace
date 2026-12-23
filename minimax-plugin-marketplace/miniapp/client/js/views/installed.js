import { data, ui, hooks, firstText, formatDateTime, updateCache } from '../state.js';
import { $, esc, iconHtml, loadingHtml, stateBoxHtml, captureFocusKey, restoreFocusKey, hasFocusKey } from '../dom.js';
import { t, errorText, errVar } from '../i18n/index.js';
import { apiFetch, queuedFetch, unwrap, validateInstalledResponse, validatePreviewResponse, validateApplyResponse, validateOkResponse } from '../api.js';
import { normalizeInstalled, installedByName } from '../models.js';
import { reportFailure, clearFailure, setStatus } from '../feedback.js';
import { renderConfirmDialog } from '../dialogs.js';
import { loadCatalog, renderMarket } from './market.js';

var installedSeq = 0;
var PENDING_TYPES = { installed: 'pending.type.installed', updated: 'pending.type.updated', reinstalled: 'pending.type.reinstalled', uninstalled: 'pending.type.uninstalled', 'rolled-back': 'pending.type.rolled-back' };
function normalizePendingAction(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (typeof raw.type !== 'string' || !PENDING_TYPES[raw.type]) return null;
  if (typeof raw.name !== 'string' || !raw.name) return null;
  return {
    type: raw.type,
    name: raw.name,
    version: typeof raw.version === 'string' && raw.version ? raw.version : null,
    at: typeof raw.at === 'string' ? raw.at : ''
  };
}
function pendingActionsHtml() {
  var list = Array.isArray(data.pendingActions) ? data.pendingActions : [];
  if (!list.length) return '';
  var shown = list.slice(0, 3);
  var items = shown.map(function (action) {
    var version = action.version ? ' v' + action.version : '';
    return '<li class="pending-item"><span class="pending-type">' + esc(t(PENDING_TYPES[action.type])) + '</span>' +
      '<span class="pending-name mono">' + esc(action.name) + esc(version) + '</span>' +
      '<span class="pending-time">' + esc(formatDateTime(action.at)) + '</span></li>';
  }).join('');
  if (list.length > shown.length) items += '<li class="pending-more">' + esc(t('pending.more', { count: list.length - shown.length })) + '</li>';
  return '<div class="pending-main"><p class="pending-title">' + esc(t('pending.title')) + '</p>' +
    '<ul class="pending-list">' + items + '</ul>' +
    '<p class="pending-hint">' + esc(t('pending.hint')) + '</p></div>' +
    '<button type="button" class="btn btn-secondary btn-sm" data-action="dismiss-pending-actions" data-focus-key="pending-dismiss"' + (ui.pendingDismissBusy ? ' disabled' : '') + '>' + esc(t('pending.dismiss')) + '</button>';
}
async function dismissPendingActions() {
  if (ui.pendingDismissBusy) return false;
  ui.pendingDismissBusy = true;
  ui.focusInstalled = 'pending-dismiss';
  renderInstalled();
  try {
    var payload = await apiFetch('/api/pending-actions/dismiss', { method: 'POST' });
    validateOkResponse(payload);
    data.pendingActions = [];
    return true;
  } catch (err) {
    setStatus('pending.dismissFailed', { error: errVar(err) }, 'error');
    return false;
  } finally {
    ui.pendingDismissBusy = false;
    renderInstalled();
  }
}
async function loadInstalled() {
  var mySeq = ++installedSeq;
  if (!data.installedLoaded) renderInstalled();
  try {
    var payload = await apiFetch('/api/installed');
    if (mySeq !== installedSeq) return false;
    var validated = validateInstalledResponse(payload);
    data.installed = validated.items.map(normalizeInstalled).filter(Boolean);
    data.pendingActions = validated.pendingActions.map(normalizePendingAction).filter(Boolean);
    data.installedLoaded = true;
    data.installedError = null;
    clearFailure('installed');
    updateCache({ installed: data.installed });
    renderInstalled();
    renderMarket();
    return true;
  } catch (err) {
    if (mySeq !== installedSeq) return false;
    reportFailure('installed', err);
    var fallback = data.cache && Array.isArray(data.cache.installed) ? data.cache.installed : null;
    if (!data.installedLoaded && fallback) {
      data.installed = fallback.map(normalizeInstalled).filter(Boolean);
    }
    data.installedLoaded = true;
    data.installedError = data.installed.length ? null : err;
    renderInstalled();
    renderMarket();
    return false;
  }
}

function installedRowHtml(item) {
  var label = item.displayName || item.name;
  var statusPill;
  if (item.disabled === true) statusPill = '<span class="pill pill-danger">' + esc(t('installed.statusDisabled')) + '</span>';
  else if (item.disabled === false) statusPill = '<span class="pill pill-success">' + esc(t('installed.statusEnabled')) + '</span>';
  else statusPill = '<span class="pill pill-muted" title="' + esc(t('installed.statusUnknownTitle')) + '">—</span>';
  var managedPill = item.managed
    ? '<span class="pill pill-success" title="' + esc(t('installed.managedTitle')) + '">' + esc(t('installed.managedBadge')) + '</span>'
    : '<span class="pill pill-muted" title="' + esc(t('installed.externalTitle')) + '">' + esc(t('installed.externalBadge')) + '</span>';
  var busy = ui.revealBusy === item.name;
  var updating = ui.updateBusy === item.name;
  var uninstalling = ui.uninstallBusy === item.name;
  // Any in-flight row action locks every row so two operations cannot race on the same files.
  var locked = !!(ui.revealBusy || ui.updateBusy || ui.uninstallBusy);
  // The plugin id moved to the card heading, so the meta line starts with the version.
  var metaBits = ['<span>' + esc(t('common.version', { version: item.version || '—' })) + '</span>'];
  var notes = '';
  var actions = '';
  var revealBtn = '<button type="button" class="btn btn-secondary btn-sm" data-action="reveal-plugin" data-name="' + esc(item.name) + '" data-focus-key="reveal-' + esc(item.name) + '"' + (locked ? ' disabled' : '') + '>' + esc(busy ? t('installed.openBusy') : t('installed.openDetails')) + '</button>';
  if (item.managed) {
    var marker = item.marker || {};
    var src = marker.source || {};
    var sourceLabel = firstText(src.sourceName, src.sourceUrl, t('common.unknownSource'));
    metaBits.push('<span class="dot" aria-hidden="true">·</span>');
    metaBits.push('<span>' + esc(t('common.sourceLabel') + ' ' + sourceLabel) + '</span>');
    if (marker.installedAt) {
      metaBits.push('<span class="dot" aria-hidden="true">·</span>');
      metaBits.push('<span>' + esc(t('installed.installedAt', { time: formatDateTime(marker.installedAt) })) + '</span>');
    }
    var updateBtn;
    if (item.updateAvailable === true && item.latestVersion) {
      updateBtn = '<button type="button" class="btn btn-primary btn-sm" data-action="update-plugin" data-name="' + esc(item.name) + '" data-focus-key="update-' + esc(item.name) + '"' + (locked ? ' disabled' : '') + '>' + esc(updating ? t('installed.updateBusy') : t('installed.updateTo', { version: item.latestVersion })) + '</button>';
      notes = '<p class="installed-note note-update">' + esc(t('installed.updateAvailableNote', { latest: item.latestVersion, current: item.version || '—' })) + '</p>';
    } else if (item.updateAvailable === false) {
      updateBtn = '<button type="button" class="btn btn-secondary btn-sm" data-action="update-plugin" data-name="' + esc(item.name) + '" data-focus-key="update-' + esc(item.name) + '" disabled>' + esc(t('installed.upToDate')) + '</button>';
    } else {
      updateBtn = '<button type="button" class="btn btn-secondary btn-sm" data-action="update-plugin" data-name="' + esc(item.name) + '" data-focus-key="update-' + esc(item.name) + '" disabled title="' + esc(t('installed.sourceUnavailableTitle')) + '">' + esc(t('installed.update')) + '</button>';
      notes = '<p class="installed-note">' + esc(t('installed.sourceUnavailableNote')) + '</p>';
    }
    actions = '<div class="installed-actions">' + updateBtn + revealBtn +
      '<button type="button" class="btn btn-danger-outline btn-sm" data-action="uninstall-request" data-name="' + esc(item.name) + '" data-focus-key="uninstall-' + esc(item.name) + '"' + (locked ? ' disabled' : '') + '>' + esc(t('installed.uninstall')) + '</button></div>';
  } else {
    notes = '<p class="installed-note">' + esc(t('installed.externalNote')) + '</p>';
    actions = '<div class="installed-actions">' + revealBtn + '</div>';
  }
  return '<article class="installed-card">' +
    '<div class="installed-card-top">' + iconHtml(item.iconUrl || '', label, item.darkIconUrl || '') +
    '<div class="installed-heading"><h3 class="installed-name">' + esc(label) + '</h3>' +
    '<p class="installed-id mono">' + esc(item.name) + '</p>' +
    '<div class="installed-badges">' + managedPill + statusPill + '</div></div></div>' +
    '<p class="installed-meta">' + metaBits.join('') + '</p>' + notes + actions + '</article>';
}
function renderInstalled() {
  var listEl = $('installed-list');
  var stateEl = $('installed-state');
  var summary = $('installed-summary');
  var pendingEl = $('installed-pending');
  if (!listEl || !stateEl || !summary) return;
  if (pendingEl) {
    var pendingHtml = pendingActionsHtml();
    pendingEl.innerHTML = pendingHtml;
    pendingEl.hidden = !pendingHtml;
  }
  if (!data.installedLoaded) {
    listEl.hidden = true;
    listEl.innerHTML = '';
    stateEl.hidden = false;
    stateEl.innerHTML = loadingHtml(t('installed.loading'));
    summary.textContent = '';
    return;
  }
  var items = data.installed;
  summary.textContent = items.length ? t('installed.summary', { count: items.length }) : '';
  if (!items.length) {
    if (data.installedError) {
      stateEl.innerHTML = stateBoxHtml({
        error: true,
        icon: 'error',
        title: t('installed.loadFailedTitle'),
        body: errorText(data.installedError),
        action: { action: 'retry-installed', label: t('common.retry') }
      });
    } else {
      stateEl.innerHTML = stateBoxHtml({ icon: 'empty', title: t('installed.emptyTitle'), body: t('installed.emptyBody') });
    }
    stateEl.hidden = false;
    listEl.hidden = true;
    listEl.innerHTML = '';
    return;
  }
  stateEl.hidden = true;
  stateEl.innerHTML = '';
  listEl.hidden = false;
  var key = ui.focusInstalled || captureFocusKey();
  ui.focusInstalled = null;
  listEl.innerHTML = items.map(installedRowHtml).join('');
  if (key && !restoreFocusKey(listEl, key)) {
    if (hasFocusKey(listEl, key)) {
      // The control is temporarily disabled; keep the key so the next render restores focus.
      ui.focusInstalled = key;
    } else {
      listEl.tabIndex = -1;
      listEl.focus();
    }
  }
}
async function revealPlugin(name) {
  if (!name || ui.revealBusy) return;
  ui.revealBusy = name;
  ui.focusInstalled = 'reveal-' + name;
  renderInstalled();
  try {
    await apiFetch('/api/reveal', { method: 'POST', body: { name: name } });
    ui.revealBusy = null;
    ui.focusInstalled = 'reveal-' + name;
    setStatus('status.revealOk', { name: name }, 'success');
    renderInstalled();
  } catch (err) {
    ui.revealBusy = null;
    ui.focusInstalled = 'reveal-' + name;
    setStatus('status.revealFailed', { error: errVar(err) }, 'error');
    renderInstalled();
  }
}
async function updatePlugin(name) {
  if (!name || ui.updateBusy || ui.uninstallBusy) return;
  ui.updateBusy = name;
  ui.pendingUninstallName = null;
  ui.focusInstalled = 'update-' + name;
  renderInstalled();
  try {
    var payload = await queuedFetch('/api/update/preview', { method: 'POST', body: { name: name }, queue: 'preview' });
    var preview = validatePreviewResponse(payload);
    ui.updateBusy = null;
    if (preview.upToDate) {
      setStatus('status.updateUpToDate', { name: name, version: preview.version ? ' v' + preview.version : '' }, 'success');
      renderInstalled();
      return;
    }
    ui.pendingUpdatePreview = preview;
    ui.focusConfirm = 'confirm-cancel';
    renderConfirmDialog();
  } catch (err) {
    ui.updateBusy = null;
    ui.focusInstalled = 'update-' + name;
    setStatus('status.updateFailed', { error: errVar(err) }, 'error');
    renderInstalled();
  }
}
async function applyUpdatePreview() {
  var preview = ui.pendingUpdatePreview;
  if (!preview || ui.updatePreviewBusy) return false;
  ui.updatePreviewBusy = true;
  renderConfirmDialog();
  try {
    var payload = await queuedFetch('/api/update', { method: 'POST', body: { name: preview.name, previewToken: preview.previewToken }, queue: 'preview' });
    var result = validateApplyResponse(payload);
    ui.pendingUpdatePreview = null;
    ui.updatePreviewBusy = false;
    renderConfirmDialog();
    var fromVersion = firstText(preview.installedVersion, preview.fromVersion, '');
    var toVersion = firstText(result.toVersion, preview.version, '');
    var change = (fromVersion ? 'v' + fromVersion + ' → ' : '') + 'v' + toVersion;
    setStatus('status.updateDone', { name: preview.name, change: change }, 'success');
    await Promise.all([loadInstalled(), loadCatalog()]);
    if (typeof hooks.refreshBackups === 'function') hooks.refreshBackups();
    return true;
  } catch (err) {
    ui.pendingUpdatePreview = null;
    ui.updatePreviewBusy = false;
    renderConfirmDialog();
    setStatus('status.updateFailed', { error: errVar(err) }, 'error');
    renderInstalled();
    return false;
  }
}
async function uninstallPlugin(name, deleteData) {
  if (!name || ui.uninstallBusy || ui.updateBusy) return;
  var shouldDeleteData = deleteData === true;
  ui.uninstallBusy = name;
  ui.focusInstalled = 'uninstall-' + name;
  renderInstalled();
  renderConfirmDialog();
  try {
    var payload = await apiFetch('/api/uninstall', { method: 'POST', body: { name: name, deleteData: shouldDeleteData } });
    var result = unwrap(payload) || {};
    ui.uninstallBusy = null;
    ui.pendingUninstallName = null;
    ui.uninstallDeleteData = false;
    renderConfirmDialog();
    ui.focusInstalled = 'reveal-' + name;
    if (!shouldDeleteData) setStatus('status.uninstallDone', { name: name }, 'success');
    else if (result.data && result.data.deleted === true) setStatus('status.uninstallDoneData', { name: name }, 'success');
    else setStatus('status.uninstallDoneDataFailed', { name: name }, 'error');
    await Promise.all([loadInstalled(), loadCatalog()]);
    if (typeof hooks.refreshBackups === 'function') hooks.refreshBackups();
  } catch (err) {
    ui.uninstallBusy = null;
    ui.pendingUninstallName = null;
    ui.uninstallDeleteData = false;
    renderConfirmDialog();
    ui.focusInstalled = 'uninstall-' + name;
    setStatus('status.uninstallFailed', { error: errVar(err) }, 'error');
    renderInstalled();
  }
}

export { loadInstalled, renderInstalled, revealPlugin, updatePlugin, applyUpdatePreview, uninstallPlugin, dismissPendingActions, pendingActionsHtml };
