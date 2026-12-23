import { ui, hooks, confirmKind, formatBytes } from './state.js';
import { $, esc, syncAppInert } from './dom.js';
import { ICONS } from './icons.js';
import { permissionAuditHtml } from './audit.js';
import { t, errorText, sourceDisplayName } from './i18n/index.js';
import { installedByName, sourceById } from './models.js';

function renderConfirmDialog() {
  var layer = $('confirm-layer');
  var dialog = $('confirm-dialog');
  var app = $('app');
  if (!layer || !dialog || !app) return;
  var kind = confirmKind();
  if (!kind) {
    layer.hidden = true;
    dialog.innerHTML = '';
    syncAppInert();
    ui.focusConfirm = null;
    return;
  }
  layer.hidden = false;
  syncAppInert();
  var html = '';
  if (kind === 'uninstall') {
    var name = ui.pendingUninstallName;
    var item = installedByName(name);
    var label = item ? (item.displayName || item.name) : name;
    var busyU = ui.uninstallBusy === name || ui.updateBusy === name;
    var deleteData = ui.uninstallDeleteData === true;
    html = '<span class="dialog-icon dialog-icon-danger" aria-hidden="true">' + ICONS.trash + '</span>' +
      '<h2 id="confirm-title">' + esc(t('installed.uninstallDialogTitle', { name: label })) + '</h2>' +
      '<p id="confirm-desc">' + esc(t('installed.uninstallDialogDesc', { version: (item && item.version) || '—' })) + '</p>' +
      '<div class="dialog-option">' +
      '<div class="dialog-option-text">' +
      '<p class="dialog-option-title" id="uninstall-delete-data-label">' + esc(t('installed.uninstallDeleteData')) + '</p>' +
      '<p class="dialog-option-desc" id="uninstall-delete-data-desc">' + esc(t('installed.uninstallDeleteDataDesc', { name: name })) + '</p>' +
      '</div>' +
      '<button type="button" class="switch' + (deleteData ? ' switch-on' : '') + '" role="switch" aria-checked="' + (deleteData ? 'true' : 'false') + '" aria-labelledby="uninstall-delete-data-label" aria-describedby="uninstall-delete-data-desc" data-action="toggle-uninstall-delete-data" data-focus-key="uninstall-delete-data"' + (busyU ? ' disabled' : '') + '>' +
      '<span class="switch-thumb" aria-hidden="true"></span>' +
      '</button>' +
      '</div>' +
      '<div class="dialog-actions">' +
      '<button type="button" class="btn btn-secondary" data-action="confirm-cancel" data-focus-key="confirm-cancel"' + (busyU ? ' disabled' : '') + '>' + esc(t('common.cancel')) + '</button>' +
      '<button type="button" class="btn btn-danger" data-action="confirm-accept" data-focus-key="confirm-ok"' + (busyU ? ' disabled' : '') + '>' + esc(busyU ? t('installed.uninstallBusy') : t(deleteData ? 'installed.confirmUninstallDeleteData' : 'installed.confirmUninstall')) + '</button>' +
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
  } else if (kind === 'install-preview' || kind === 'update-preview') {
    var isUpdate = kind === 'update-preview';
    var preview = (isUpdate ? ui.pendingUpdatePreview : ui.pendingInstallPreview) || {};
    var busyPreview = (isUpdate ? ui.updatePreviewBusy : ui.installPreviewBusy) === true;
    var intent = isUpdate ? 'update' : (preview.intent === 'update' ? 'update' : (preview.intent === 'reinstall' ? 'reinstall' : 'install'));
    var titleKey = intent === 'update' ? 'installPreview.titleUpdate' : (intent === 'reinstall' ? 'installPreview.titleReinstall' : 'installPreview.title');
    var confirmKey = intent === 'update' ? 'installPreview.confirmUpdate' : (intent === 'reinstall' ? 'installPreview.confirmReinstall' : 'installPreview.confirm');
    var intentKey = 'installPreview.intent.' + intent;
    var manifest = preview.manifest && typeof preview.manifest === 'object' ? preview.manifest : {};
    var previewLabel = preview.displayName || manifest.displayName || preview.name || '';
    var currentVersion = preview.installedVersion || (isUpdate ? preview.fromVersion : null) || null;
    var previewWarnings = Array.isArray(preview.warnings) ? preview.warnings.filter(function (w) {
      return w !== null && w !== undefined && (typeof w !== 'string' || w.trim() !== '');
    }) : [];
    var sizeText = typeof preview.size === 'number' ? formatBytes(preview.size) : '';
    var filesText = typeof preview.fileCount === 'number' ? t('installPreview.files', { count: preview.fileCount, size: sizeText || '—' }) : '';
    html = '<span class="dialog-icon dialog-icon-accent" aria-hidden="true">' + ICONS.alert + '</span>' +
      '<h2 id="confirm-title">' + esc(t(titleKey, { name: previewLabel })) + '</h2>' +
      '<p id="confirm-desc">' + esc(t('installPreview.summary', { version: preview.version || '—' })) + '</p>' +
      '<p class="dialog-meta">' + esc(t('installPreview.intentLabel', { intent: t(intentKey) })) +
        (currentVersion ? ' · ' + esc(t('installPreview.installedCurrent', { version: currentVersion })) : '') +
        (filesText ? ' · ' + esc(filesText) : '') + '</p>' +
      permissionAuditHtml(preview.permissionsAudit, preview.minHostVersion, preview.sourceCommit) +
      (previewWarnings.length ? '<div class="warn-block"><p class="block-label">' + esc(t('installPreview.warnings')) + '</p><ul class="warn-list">' + previewWarnings.map(function (w) {
        return '<li>' + esc(typeof w === 'string' ? w : errorText(w)) + '</li>';
      }).join('') + '</ul></div>' : '') +
      '<div class="dialog-actions">' +
      '<button type="button" class="btn btn-secondary" data-action="confirm-cancel" data-focus-key="confirm-cancel"' + (busyPreview ? ' disabled' : '') + '>' + esc(t('common.cancel')) + '</button>' +
      '<button type="button" class="btn btn-primary" data-action="confirm-accept" data-focus-key="confirm-ok"' + (busyPreview ? ' disabled' : '') + '>' + esc(busyPreview ? t('installPreview.busy') : t(confirmKey)) + '</button>' +
      '</div>';
  } else if (kind === 'backup-restore' || kind === 'backup-delete') {
    var backupItem = ui.pendingBackup || {};
    var busyBackup = ui.backupsBusy === true;
    var backupLabel = backupItem.displayName || backupItem.name || backupItem.pluginId || '';
    var isDelete = kind === 'backup-delete';
    var backupDesc = isDelete
      ? t('backups.deleteDialogDesc')
      : (backupItem.version ? t('backups.restoreDialogDesc', { version: backupItem.version }) : t('backups.restoreDialogDescNoVersion'));
    html = '<span class="dialog-icon dialog-icon-danger" aria-hidden="true">' + ICONS.alert + '</span>' +
      '<h2 id="confirm-title">' + esc(t(isDelete ? 'backups.deleteDialogTitle' : 'backups.restoreDialogTitle', { name: backupLabel })) + '</h2>' +
      '<p id="confirm-desc">' + esc(backupDesc) + '</p>' +
      '<div class="dialog-actions">' +
      '<button type="button" class="btn btn-secondary" data-action="confirm-cancel" data-focus-key="confirm-cancel"' + (busyBackup ? ' disabled' : '') + '>' + esc(t('common.cancel')) + '</button>' +
      '<button type="button" class="btn ' + (isDelete ? 'btn-danger' : 'btn-primary') + '" data-action="confirm-accept" data-focus-key="confirm-ok"' + (busyBackup ? ' disabled' : '') + '>' + esc(busyBackup ? t(isDelete ? 'backups.deleting' : 'backups.restoring') : t(isDelete ? 'backups.confirmDelete' : 'backups.confirmRestore')) + '</button>' +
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
  if (kind === 'install-preview') {
    ui.pendingInstallPreview = null;
    ui.installPreviewBusy = false;
    renderConfirmDialog();
    ui.focusDrawer = 'install-direct';
    if (typeof hooks.renderDrawer === 'function') hooks.renderDrawer();
    return;
  }
  if (kind === 'update-preview') {
    var updateName = ui.pendingUpdatePreview ? ui.pendingUpdatePreview.name : null;
    ui.pendingUpdatePreview = null;
    ui.updatePreviewBusy = false;
    renderConfirmDialog();
    if (updateName) ui.focusInstalled = 'update-' + updateName;
    if (typeof hooks.renderInstalled === 'function') hooks.renderInstalled();
    return;
  }
  if (kind === 'backup-restore' || kind === 'backup-delete') {
    var backupItem = ui.pendingBackup;
    var backupFocus = backupItem ? (kind === 'backup-delete' ? 'backup-delete-' : 'backup-restore-') + backupItem.pluginId + '/' + backupItem.backupId : '';
    ui.pendingBackup = null;
    ui.pendingBackupAction = null;
    renderConfirmDialog();
    if (backupFocus) ui.focusBackups = backupFocus;
    if (typeof hooks.renderBackups === 'function') hooks.renderBackups();
    return;
  }
  if (kind === 'uninstall') {
    var name = ui.pendingUninstallName;
    ui.pendingUninstallName = null;
    ui.uninstallDeleteData = false;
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
  if (kind === 'install-preview') { if (typeof hooks.applyInstallPreview === 'function') hooks.applyInstallPreview(); return; }
  if (kind === 'update-preview') { if (typeof hooks.applyUpdatePreview === 'function') hooks.applyUpdatePreview(); return; }
  if (kind === 'backup-restore') { if (typeof hooks.restoreBackup === 'function') hooks.restoreBackup(); return; }
  if (kind === 'backup-delete') { if (typeof hooks.deleteBackup === 'function') hooks.deleteBackup(); return; }
  if (kind === 'uninstall') (typeof hooks.uninstallPlugin === 'function' && hooks.uninstallPlugin(ui.pendingUninstallName, ui.uninstallDeleteData === true));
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
