import { state, ui, hooks } from './state.js';
import { $, esc } from './dom.js';
import { ICONS } from './icons.js';
import { t, sourceDisplayName } from './i18n/index.js';
import { installedByName, sourceById } from './models.js';

function confirmKind() {
  if (ui.pendingUninstallName) return 'uninstall';
  if (ui.pendingDeleteId) return 'source-delete';
  if (ui.pendingClearTarget) return 'storage-clear';
  if (ui.pendingLogsClear) return 'logs-clear';
  return null;
}
function renderConfirmDialog() {
  var layer = $('confirm-layer');
  var dialog = $('confirm-dialog');
  var app = $('app');
  if (!layer || !dialog || !app) return;
  var kind = confirmKind();
  if (!kind) {
    layer.hidden = true;
    dialog.innerHTML = '';
    app.inert = !!(state.drawer || ui.sourceDetail);
    ui.focusConfirm = null;
    return;
  }
  layer.hidden = false;
  app.inert = true;
  var html = '';
  if (kind === 'uninstall') {
    var name = ui.pendingUninstallName;
    var item = installedByName(name);
    var label = item ? (item.displayName || item.name) : name;
    var busyU = ui.uninstallBusy === name || ui.updateBusy === name;
    html = '<span class="dialog-icon dialog-icon-danger" aria-hidden="true">' + ICONS.trash + '</span>' +
      '<h2 id="confirm-title">' + esc(t('installed.uninstallDialogTitle', { name: label })) + '</h2>' +
      '<p id="confirm-desc">' + esc(t('installed.uninstallDialogDesc', { version: (item && item.version) || '—' })) + '</p>' +
      '<div class="dialog-actions">' +
      '<button type="button" class="btn btn-secondary" data-action="confirm-cancel" data-focus-key="confirm-cancel"' + (busyU ? ' disabled' : '') + '>' + esc(t('common.cancel')) + '</button>' +
      '<button type="button" class="btn btn-danger" data-action="confirm-accept" data-focus-key="confirm-ok"' + (busyU ? ' disabled' : '') + '>' + esc(busyU ? t('installed.uninstallBusy') : t('installed.confirmUninstall')) + '</button>' +
      '</div>';
  } else if (kind === 'storage-clear') {
    var clearTarget = ui.pendingClearTarget;
    var clearLabelKey = 'settings.storage.target.' + clearTarget;
    var clearLabel = t(clearLabelKey);
    html = '<span class="dialog-icon dialog-icon-danger" aria-hidden="true">' + ICONS.alert + '</span>' +
      '<h2 id="confirm-title">' + esc(t('settings.storage.clearDialogTitle', { label: clearLabel })) + '</h2>' +
      '<p id="confirm-desc">' + esc(t('settings.storage.clearDialogDesc')) + '</p>' +
      '<div class="dialog-actions">' +
      '<button type="button" class="btn btn-secondary" data-action="confirm-cancel" data-focus-key="confirm-cancel">' + esc(t('common.cancel')) + '</button>' +
      '<button type="button" class="btn btn-danger" data-action="confirm-accept" data-focus-key="confirm-ok">' + esc(t('settings.storage.confirmClear')) + '</button>' +
      '</div>';
  } else if (kind === 'logs-clear') {
    var clearingLogs = ui.logsClearing === true;
    html = '<span class="dialog-icon dialog-icon-danger" aria-hidden="true">' + ICONS.trash + '</span>' +
      '<h2 id="confirm-title">' + esc(t('logs.clearConfirmTitle')) + '</h2>' +
      '<p id="confirm-desc">' + esc(t('logs.clearConfirmDesc')) + '</p>' +
      '<div class="dialog-actions">' +
      '<button type="button" class="btn btn-secondary" data-action="confirm-cancel" data-focus-key="confirm-cancel"' + (clearingLogs ? ' disabled' : '') + '>' + esc(t('common.cancel')) + '</button>' +
      '<button type="button" class="btn btn-danger" data-action="confirm-accept" data-focus-key="confirm-ok"' + (clearingLogs ? ' disabled' : '') + '>' + esc(clearingLogs ? t('logs.clearing') : t('logs.confirmClear')) + '</button>' +
      '</div>';
  } else {
    var src = sourceById(ui.pendingDeleteId);
    var busyD = ui.sourceBusy[ui.pendingDeleteId] === 'delete';
    html = '<span class="dialog-icon dialog-icon-danger" aria-hidden="true">' + ICONS.alert + '</span>' +
      '<h2 id="confirm-title">' + esc(t('sources.deleteDialogTitle', { name: sourceDisplayName(src) })) + '</h2>' +
      '<p id="confirm-desc">' + esc(t('sources.deleteConfirm')) + '</p>' +
      '<div class="dialog-actions">' +
      '<button type="button" class="btn btn-secondary" data-action="confirm-cancel" data-focus-key="confirm-cancel"' + (busyD ? ' disabled' : '') + '>' + esc(t('common.cancel')) + '</button>' +
      '<button type="button" class="btn btn-danger" data-action="confirm-accept" data-focus-key="confirm-ok"' + (busyD ? ' disabled' : '') + '>' + esc(busyD ? t('sources.deleting') : t('sources.confirmDelete')) + '</button>' +
      '</div>';
  }
  dialog.innerHTML = html;
  var key = ui.focusConfirm || 'confirm-cancel';
  ui.focusConfirm = null;
  var focusTarget = dialog.querySelector('[data-focus-key="' + key + '"]');
  if (!focusTarget || focusTarget.disabled) focusTarget = dialog.querySelector('[data-focus-key="confirm-cancel"]');
  if (!focusTarget || focusTarget.disabled) focusTarget = dialog;
  focusTarget.focus();
}
function cancelConfirm() {
  var kind = confirmKind();
  if (!kind) return;
  if (kind === 'uninstall') {
    var name = ui.pendingUninstallName;
    ui.pendingUninstallName = null;
    renderConfirmDialog();
    ui.focusInstalled = 'uninstall-' + name;
    if (typeof hooks.renderInstalled === 'function') hooks.renderInstalled();
  } else if (kind === 'storage-clear') {
    var clearTarget = ui.pendingClearTarget;
    ui.pendingClearTarget = null;
    renderConfirmDialog();
    var settingsPanel = $('panel-settings');
    var clearBtn = settingsPanel ? settingsPanel.querySelector('[data-focus-key="settings-storage-clear-' + clearTarget + '"]') : null;
    if (clearBtn && typeof clearBtn.focus === 'function' && !clearBtn.disabled) clearBtn.focus();
    else {
      var settingsTab = $('tab-settings');
      if (settingsTab && typeof settingsTab.focus === 'function') settingsTab.focus();
    }
  } else if (kind === 'logs-clear') {
    ui.pendingLogsClear = false;
    renderConfirmDialog();
    var logsPanel = $('panel-logs');
    var logClearBtn = logsPanel ? logsPanel.querySelector('[data-focus-key="logs-clear"]') : null;
    if (logClearBtn && typeof logClearBtn.focus === 'function' && !logClearBtn.disabled) logClearBtn.focus();
    else {
      var logsTab = $('tab-logs');
      if (logsTab && typeof logsTab.focus === 'function') logsTab.focus();
    }
  } else {
    var id = ui.pendingDeleteId;
    ui.pendingDeleteId = null;
    renderConfirmDialog();
    ui.focusSources = 'source-delete-' + id;
    if (typeof hooks.renderSources === 'function') hooks.renderSources();
  }
}
function acceptConfirm() {
  var kind = confirmKind();
  if (kind === 'uninstall') (typeof hooks.uninstallPlugin === 'function' && hooks.uninstallPlugin(ui.pendingUninstallName));
  else if (kind === 'source-delete') (typeof hooks.deleteSource === 'function' && hooks.deleteSource(ui.pendingDeleteId));
  else if (kind === 'logs-clear') {
    ui.pendingLogsClear = false;
    renderConfirmDialog();
    if (typeof hooks.clearLogs === 'function') hooks.clearLogs();
  }
  else if (kind === 'storage-clear') {
    var clearTarget = ui.pendingClearTarget;
    ui.pendingClearTarget = null;
    renderConfirmDialog();
    if (clearTarget) ui.focusSettings = 'settings-storage-clear-' + clearTarget;
    if (typeof hooks.clearStorageTarget === 'function' && clearTarget) hooks.clearStorageTarget(clearTarget);
  }
}

export { confirmKind, renderConfirmDialog, cancelConfirm, acceptConfirm };
