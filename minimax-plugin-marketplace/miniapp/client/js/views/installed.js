import { data, ui, firstText, formatDateTime, updateCache } from '../state.js';
import { $, esc, iconHtml, loadingHtml, stateIcon, captureFocusKey, restoreFocusKey, hasFocusKey } from '../dom.js';
import { t, errorText, errVar } from '../i18n/index.js';
import { apiFetch, unwrap, pickList } from '../api.js';
import { normalizeInstalled, installedByName } from '../models.js';
import { reportFailure, clearFailure, setStatus } from '../feedback.js';
import { renderConfirmDialog } from '../dialogs.js';
import { loadCatalog, renderMarket } from './market.js';

var installedSeq = 0;
async function loadInstalled() {
  var mySeq = ++installedSeq;
  if (!data.installedLoaded) renderInstalled();
  try {
    var payload = await apiFetch('/api/installed');
    if (mySeq !== installedSeq) return false;
    var rawList = pickList(payload, ['installed', 'plugins', 'items']);
    data.installed = rawList.map(normalizeInstalled).filter(Boolean);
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
  var metaBits = [
    '<span class="mono">' + esc(item.name) + '</span>',
    '<span class="dot" aria-hidden="true">·</span>',
    '<span>' + esc(t('common.version', { version: item.version || '—' })) + '</span>'
  ];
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
  return '<article class="installed-row">' + iconHtml('', label) +
    '<div class="installed-main"><div class="installed-title"><h3>' + esc(label) + '</h3>' + managedPill + statusPill + '</div>' +
    '<p class="installed-meta">' + metaBits.join('') + '</p>' + notes + '</div>' + actions + '</article>';
}
function renderInstalled() {
  var listEl = $('installed-list');
  var stateEl = $('installed-state');
  var summary = $('installed-summary');
  if (!listEl || !stateEl || !summary) return;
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
      stateEl.innerHTML = '<div class="state-box state-error">' + stateIcon('error') + '<h3>' + esc(t('installed.loadFailedTitle')) + '</h3><p>' + esc(errorText(data.installedError)) + '</p><button type="button" class="btn btn-secondary" data-action="retry-installed">' + esc(t('common.retry')) + '</button></div>';
    } else {
      stateEl.innerHTML = '<div class="state-box">' + stateIcon('empty') + '<h3>' + esc(t('installed.emptyTitle')) + '</h3><p>' + esc(t('installed.emptyBody')) + '</p></div>';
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
    var payload = await apiFetch('/api/update', { method: 'POST', body: { name: name } });
    var result = unwrap(payload) || {};
    ui.updateBusy = null;
    ui.focusInstalled = 'update-' + name;
    if (result.upToDate) {
      setStatus('status.updateUpToDate', { name: name, version: result.version ? ' v' + result.version : '' }, 'success');
    } else {
      var fromVersion = firstText(result.fromVersion, '');
      var toVersion = firstText(result.toVersion, result.version, '');
      var change = (fromVersion ? 'v' + fromVersion + ' → ' : '') + 'v' + toVersion;
      setStatus('status.updateDone', { name: name, change: change }, 'success');
    }
    await Promise.all([loadInstalled(), loadCatalog()]);
  } catch (err) {
    ui.updateBusy = null;
    ui.focusInstalled = 'update-' + name;
    setStatus('status.updateFailed', { error: errVar(err) }, 'error');
    renderInstalled();
  }
}
async function uninstallPlugin(name) {
  if (!name || ui.uninstallBusy || ui.updateBusy) return;
  ui.uninstallBusy = name;
  ui.focusInstalled = 'uninstall-' + name;
  renderInstalled();
  renderConfirmDialog();
  try {
    var payload = await apiFetch('/api/uninstall', { method: 'POST', body: { name: name } });
    var result = unwrap(payload) || {};
    ui.uninstallBusy = null;
    ui.pendingUninstallName = null;
    renderConfirmDialog();
    ui.focusInstalled = 'reveal-' + name;
    if (result.trashedTo) setStatus('status.uninstallDoneTrash', { name: name, path: result.trashedTo }, 'success');
    else setStatus('status.uninstallDone', { name: name }, 'success');
    await Promise.all([loadInstalled(), loadCatalog()]);
  } catch (err) {
    ui.uninstallBusy = null;
    ui.pendingUninstallName = null;
    renderConfirmDialog();
    ui.focusInstalled = 'uninstall-' + name;
    setStatus('status.uninstallFailed', { error: errVar(err) }, 'error');
    renderInstalled();
  }
}

export { loadInstalled, renderInstalled, revealPlugin, updatePlugin, uninstallPlugin };
