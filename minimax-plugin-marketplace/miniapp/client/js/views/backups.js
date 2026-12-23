// Backups page: list plugin backups and restore or delete them through confirmation dialogs.
import { data, ui, formatDateTime, updateCache } from '../state.js';
import { $, esc, loadingHtml, stateBoxHtml, captureFocusKey, restoreFocusKey, hasFocusKey } from '../dom.js';
import { t, errorText } from '../i18n/index.js';
import { apiFetch, unwrap, validateBackupsResponse, validateOkResponse } from '../api.js';
import { setStatus } from '../feedback.js';
import { renderConfirmDialog } from '../dialogs.js';
import { loadInstalled } from './installed.js';
import { loadCatalog } from './market.js';

var backupsSeq = 0;
var REASONS = { update: 'backups.reason.update', uninstall: 'backups.reason.uninstall', rollback: 'backups.reason.rollback', reinstall: 'backups.reason.reinstall' };

function normalizeBackup(raw) {
  if (!raw || typeof raw !== 'object') return null;
  var pluginId = typeof raw.pluginId === 'string' && raw.pluginId ? raw.pluginId : (typeof raw.name === 'string' ? raw.name : '');
  if (!pluginId) return null;
  var backupId = typeof raw.backupId === 'string' ? raw.backupId : '';
  if (!backupId) return null;
  var version = typeof raw.version === 'string' && raw.version ? raw.version : null;
  return {
    pluginId: pluginId,
    name: typeof raw.name === 'string' && raw.name ? raw.name : pluginId,
    displayName: typeof raw.displayName === 'string' && raw.displayName ? raw.displayName : pluginId,
    backupId: backupId,
    version: version,
    versionKnown: raw.versionKnown === true || version !== null,
    reason: typeof raw.reason === 'string' ? raw.reason : '',
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : '',
    fileCount: typeof raw.fileCount === 'number' ? raw.fileCount : 0,
    path: typeof raw.path === 'string' ? raw.path : '',
    managed: raw.managed === true,
    protected: raw.protected === true
  };
}
function backupKey(item) {
  return item ? item.pluginId + '/' + item.backupId : '';
}
function backupLabel(item) {
  return item ? (item.displayName || item.name || item.pluginId) : '';
}
function reasonText(reason) {
  return t(REASONS[reason] || 'backups.reason.unknown');
}
function canManage(item) {
  return !!(item && item.managed && !item.protected);
}
function disabledReason(item) {
  if (!item) return '';
  if (item.protected) return t('backups.protectedTitle');
  if (!item.managed) return t('backups.unmanagedTitle');
  return '';
}

async function loadBackups() {
  var mySeq = ++backupsSeq;
  if (!data.backupsLoaded) renderBackups();
  try {
    var payload = await apiFetch('/api/backups');
    if (mySeq !== backupsSeq) return false;
    data.backups = validateBackupsResponse(payload).map(normalizeBackup).filter(Boolean);
    data.backupsLoaded = true;
    data.backupsError = null;
    updateCache({ backups: data.backups });
    renderBackups();
    return true;
  } catch (err) {
    if (mySeq !== backupsSeq) return false;
    var fallback = data.cache && Array.isArray(data.cache.backups) ? data.cache.backups : null;
    if (!data.backupsLoaded && fallback) {
      data.backups = fallback.map(normalizeBackup).filter(Boolean);
      setStatus('backups.cachedNotice', {}, 'warning');
    }
    data.backupsLoaded = true;
    data.backupsError = data.backups.length ? null : err;
    renderBackups();
    return false;
  }
}

function backupRowHtml(item) {
  var badges = '';
  if (item.protected) badges += '<span class="pill pill-warning" title="' + esc(t('backups.protectedTitle')) + '">' + esc(t('backups.protectedBadge')) + '</span>';
  if (!item.managed) badges += '<span class="pill pill-muted" title="' + esc(t('backups.unmanagedTitle')) + '">' + esc(t('backups.unmanagedBadge')) + '</span>';
  var version = item.version ? 'v' + item.version : t('backups.versionUnknown');
  var metaBits = [
    '<span class="mono">' + esc(item.pluginId) + '</span>',
    '<span class="dot" aria-hidden="true">·</span>',
    '<span>' + esc(version) + '</span>',
    '<span class="dot" aria-hidden="true">·</span>',
    '<span>' + esc(reasonText(item.reason)) + '</span>',
    '<span class="dot" aria-hidden="true">·</span>',
    '<span>' + esc(formatDateTime(item.createdAt)) + '</span>',
    '<span class="dot" aria-hidden="true">·</span>',
    '<span>' + esc(t('backups.fileCount', { count: item.fileCount })) + '</span>'
  ];
  var disabled = !canManage(item);
  var reason = disabledReason(item);
  var key = esc(backupKey(item));
  return '<article class="backup-row" data-plugin-id="' + esc(item.pluginId) + '" data-backup-id="' + esc(item.backupId) + '">' +
    '<div class="backup-main">' +
      '<div class="backup-title"><h3>' + esc(backupLabel(item)) + '</h3>' + badges + '</div>' +
      '<p class="backup-meta">' + metaBits.join('') + '</p>' +
      (item.path ? '<p class="backup-path mono" title="' + esc(item.path) + '">' + esc(item.path) + '</p>' : '') +
    '</div>' +
    '<div class="backup-actions">' +
      '<button type="button" class="btn btn-primary btn-sm" data-action="backup-restore-request" data-plugin-id="' + esc(item.pluginId) + '" data-backup-id="' + esc(item.backupId) + '" data-focus-key="backup-restore-' + key + '"' + (disabled ? ' disabled title="' + esc(reason) + '"' : '') + '>' + esc(t('backups.restore')) + '</button>' +
      '<button type="button" class="btn btn-danger-outline btn-sm" data-action="backup-delete-request" data-plugin-id="' + esc(item.pluginId) + '" data-backup-id="' + esc(item.backupId) + '" data-focus-key="backup-delete-' + key + '"' + (disabled ? ' disabled title="' + esc(reason) + '"' : '') + '>' + esc(t('backups.delete')) + '</button>' +
    '</div>' +
  '</article>';
}

function renderBackups() {
  var listEl = $('backups-list');
  var stateEl = $('backups-state');
  var summary = $('backups-summary');
  if (!listEl || !stateEl || !summary) return;
  if (!data.backupsLoaded) {
    listEl.hidden = true;
    listEl.innerHTML = '';
    stateEl.hidden = false;
    stateEl.innerHTML = loadingHtml(t('backups.loading'));
    summary.textContent = '';
    return;
  }
  var items = Array.isArray(data.backups) ? data.backups : [];
  summary.textContent = items.length ? t('backups.summary', { count: items.length }) : '';
  if (!items.length) {
    stateEl.innerHTML = data.backupsError
      ? stateBoxHtml({ error: true, icon: 'error', title: t('backups.loadFailedTitle'), body: errorText(data.backupsError), action: { action: 'retry-backups', label: t('common.retry') } })
      : stateBoxHtml({ icon: 'empty', title: t('backups.emptyTitle'), body: t('backups.emptyBody') });
    stateEl.hidden = false;
    listEl.hidden = true;
    listEl.innerHTML = '';
    return;
  }
  stateEl.hidden = true;
  stateEl.innerHTML = '';
  listEl.hidden = false;
  var focus = ui.focusBackups || captureFocusKey();
  ui.focusBackups = null;
  listEl.innerHTML = items.map(backupRowHtml).join('');
  if (focus && !restoreFocusKey(listEl, focus)) {
    if (hasFocusKey(listEl, focus)) ui.focusBackups = focus;
    else {
      listEl.tabIndex = -1;
      listEl.focus();
    }
  }
}

function findBackup(pluginId, backupId) {
  var items = Array.isArray(data.backups) ? data.backups : [];
  for (var i = 0; i < items.length; i++) {
    if (items[i].pluginId === pluginId && items[i].backupId === backupId) return items[i];
  }
  return null;
}
function requestRestoreBackup(pluginId, backupId) {
  var item = findBackup(pluginId, backupId);
  if (!item || !canManage(item)) return false;
  ui.pendingBackup = item;
  ui.pendingBackupAction = 'restore';
  ui.focusConfirm = 'confirm-cancel';
  renderBackups();
  renderConfirmDialog();
  return true;
}
function requestDeleteBackup(pluginId, backupId) {
  var item = findBackup(pluginId, backupId);
  if (!item || !canManage(item)) return false;
  ui.pendingBackup = item;
  ui.pendingBackupAction = 'delete';
  ui.focusConfirm = 'confirm-cancel';
  renderBackups();
  renderConfirmDialog();
  return true;
}
function clearPendingBackup(focusKey) {
  var item = ui.pendingBackup;
  ui.pendingBackup = null;
  ui.pendingBackupAction = null;
  if (item && focusKey) ui.focusBackups = focusKey;
  renderConfirmDialog();
  renderBackups();
}
async function restoreBackup() {
  var item = ui.pendingBackup;
  if (!item || ui.backupsBusy) return false;
  ui.backupsBusy = true;
  renderConfirmDialog();
  try {
    var payload = await apiFetch('/api/rollback', { method: 'POST', body: { name: item.pluginId, backupId: item.backupId } });
    var result = unwrap(payload) || {};
    ui.pendingBackup = null;
    ui.pendingBackupAction = null;
    renderConfirmDialog();
    setStatus('backups.restoreDone', { name: backupLabel(item), version: result.restoredVersion || (item.version || '—') }, 'success');
    await Promise.all([loadBackups(), loadInstalled(), loadCatalog()]);
    return true;
  } catch (err) {
    ui.pendingBackup = null;
    ui.pendingBackupAction = null;
    renderConfirmDialog();
    setStatus('backups.restoreFailed', { error: errorText(err) }, 'error');
    return false;
  } finally {
    ui.backupsBusy = false;
    renderBackups();
  }
}
async function deleteBackup() {
  var item = ui.pendingBackup;
  if (!item || ui.backupsBusy) return false;
  ui.backupsBusy = true;
  renderConfirmDialog();
  try {
    var payload = await apiFetch('/api/backups/' + encodeURIComponent(item.pluginId) + '/' + encodeURIComponent(item.backupId), { method: 'DELETE' });
    validateOkResponse(payload);
    ui.pendingBackup = null;
    ui.pendingBackupAction = null;
    renderConfirmDialog();
    setStatus('backups.deleteDone', {}, 'success');
    await loadBackups();
    return true;
  } catch (err) {
    ui.pendingBackup = null;
    ui.pendingBackupAction = null;
    renderConfirmDialog();
    setStatus('backups.deleteFailed', { error: errorText(err) }, 'error');
    return false;
  } finally {
    ui.backupsBusy = false;
    renderBackups();
  }
}
function refreshBackups() {
  if (ui.refreshing) return Promise.resolve(false);
  return loadBackups();
}

export { loadBackups, renderBackups, refreshBackups, backupRowHtml, requestRestoreBackup, requestDeleteBackup, clearPendingBackup, restoreBackup, deleteBackup, canManage };
