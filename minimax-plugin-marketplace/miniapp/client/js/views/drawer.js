import { state, data, ui, hooks, firstText, formatBytes, formatDateTime, saveViewNow, rememberDetail } from '../state.js';
import { $, esc, iconHtml, loadingHtml, stateBoxHtml, captureFocusKey, focusKey, syncAppInert, tabButtonHtml } from '../dom.js';
import { ICONS } from '../icons.js';
import { t, errorText, errVar, mappedError } from '../i18n/index.js';
import { apiFetch, queuedFetch, unwrap, makeError, validateDetailResponse, validatePreviewResponse, validateApplyResponse } from '../api.js';
import { normalizeDetail, normalizeInstallResult, installedByName } from '../models.js';
import { clearFailure, reportFailure, setStatus } from '../feedback.js';
import { loadInstalled } from './installed.js';
import { loadCatalog } from './market.js';
import { renderMarkdown } from '../markdown.js';
import { pickerHtml, closePicker } from '../picker.js';
import { permissionAuditHtml } from '../audit.js';
import { renderConfirmDialog } from '../dialogs.js';

function makeDrawer(sourceId, name, version) {
  return {
    sourceId: sourceId, name: name, version: version || null,
    loading: true, error: null, detail: null, cachedNotice: false,
    inspect: null, inspectError: null, installResult: null, installError: null,
    busy: null, confirm: '', tab: 'install', inboxOpenBusy: false, sourceRevision: null, snapshotRevision: null,
    readme: { status: 'idle', url: '', content: '', error: null }
  };
}
var drawerRequestSeq = 0;
var drawerRequestController = null;
var readmeController = null;
var installPreviewController = null;
function abortDrawerRequest() {
  if (drawerRequestController) { try { drawerRequestController.abort(); } catch (e) {} drawerRequestController = null; }
}
function abortReadme() {
  if (readmeController) { try { readmeController.abort(); } catch (e) {} readmeController = null; }
}
function clearPendingInstallPreview() {
  if (!ui.pendingInstallPreview) return false;
  ui.pendingInstallPreview = null;
  ui.installPreviewBusy = false;
  renderConfirmDialog();
  return true;
}
async function openDrawer(sourceId, name, requestedVersion) {
  if (!sourceId || !name) return;
  clearPendingInstallPreview();
  abortDrawerRequest();
  abortReadme();
  closeVersionPicker();
  if (!state.drawer) ui.lastFocus = document.activeElement;
  var requestToken = ++drawerRequestSeq;
  var controller = typeof AbortController === 'function' ? new AbortController() : null;
  drawerRequestController = controller;
  state.drawer = makeDrawer(sourceId, name, requestedVersion);
  state.drawer.requestToken = requestToken;
  ui.focusDrawer = 'drawer-close';
  renderDrawer();
  saveViewNow();
  var key = sourceId + '/' + name;
  function isCurrent() {
    return !!(state.drawer && state.drawer.requestToken === requestToken);
  }
  try {
    var payload = await queuedFetch('/api/plugin/' + encodeURIComponent(sourceId) + '/' + encodeURIComponent(name), { queue: 'detail', signal: controller ? controller.signal : null });
    if (!isCurrent()) return;
    var validated = validateDetailResponse(payload);
    if (state.drawer) {
      state.drawer.sourceRevision = validated.sourceRevision;
      state.drawer.snapshotRevision = validated.snapshotRevision;
    }
    var detail = normalizeDetail(validated.value);
    if (!detail) throw makeError('BAD_RESPONSE', t('errors.BAD_RESPONSE'), 0, payload);
    if (!isCurrent()) return;
    applyDetail(detail);
    clearFailure('detail');
    rememberDetail(key, detail);
  } catch (err) {
    if (!isCurrent()) return;
    if (err && err.aborted) return;
    var cached = data.detailCache[key] && data.detailCache[key].detail;
    if (cached && cached.entry && cached.versions) {
      applyDetail(cached);
      if (state.drawer) state.drawer.cachedNotice = true;
      if (err && err.network) reportFailure('detail', err);
      if (state.drawer) renderDrawer();
    } else {
      state.drawer.loading = false;
      state.drawer.detail = null;
      state.drawer.error = err;
      ui.focusDrawer = 'drawer-close';
      renderDrawer();
      if (err && err.network) reportFailure('detail', err);
    }
  }
}
function applyDetail(detail) {
  var d = state.drawer;
  if (!d) return;
  var previous = d.version;
  d.detail = detail;
  d.loading = false;
  d.error = null;
  d.tab = normalizeDrawerTab(d.tab, !!detail.readmeUrl);
  var versions = detail.versions || [];
  var next = previous;
  if (!next || versions.indexOf(next) === -1) {
    var latest = detail.entry && detail.entry.latestVersion;
    next = latest && versions.indexOf(latest) !== -1 ? latest : (versions[0] || null);
  }
  d.version = next;
  renderDrawer();
  saveViewNow();
  if (detail.readmeUrl) loadReadme(d);
}
function closeDrawer() {
  if (!state.drawer) return;
  clearPendingInstallPreview();
  abortDrawerRequest();
  abortReadme();
  if (installPreviewController) { try { installPreviewController.abort(); } catch (e) {} installPreviewController = null; }
  closeVersionPicker();
  state.drawer = null;
  clearFailure('detail');
  renderDrawer();
  saveViewNow();
  var last = ui.lastFocus;
  ui.lastFocus = null;
  if (last && document.contains(last) && typeof last.focus === 'function') last.focus();
}

function commandText(command, args) {
  if (Array.isArray(command)) return command.join(' ');
  if (typeof command !== 'string') return '';
  var extra = Array.isArray(args) ? ' ' + args.map(String).join(' ') : '';
  return command + extra;
}
function countOf(value) {
  if (typeof value === 'number' && isFinite(value)) return value;
  if (Array.isArray(value)) return value.length;
  return 0;
}
function permBlock(title, inner) {
  return '<div class="perm-block"><h4 class="block-label">' + esc(title) + '</h4>' + inner + '</div>';
}
function permissionsHtml(perms) {
  var p = perms && typeof perms === 'object' ? perms : {};
  var mcp = Array.isArray(p.mcp) ? p.mcp : [];
  var hooks = Array.isArray(p.hooks) ? p.hooks : [];
  var apps = Array.isArray(p.apps) ? p.apps : [];
  var miniApp = p.miniApp === true;
  var skillCount = countOf(p.skills);
  var agentCount = countOf(p.agents);
  var html = '<div class="perm-grid">';
  var mcpHtml;
  if (!mcp.length) {
    mcpHtml = '<p class="perm-empty muted">' + esc(t('common.none')) + '</p>';
  } else {
    mcpHtml = '<ul class="perm-list">' + mcp.map(function (m) {
      var item = m && typeof m === 'object' ? m : { name: String(m) };
      var name = firstText(item.name, t('common.unnamedEndpoint'));
      var type = firstText(item.type, item.command ? 'stdio' : (item.url ? 'http' : ''));
      var target = item.command ? commandText(item.command, item.args) : (item.url ? String(item.url) : '');
      return '<li class="perm-item"><div class="perm-item-head"><span class="perm-name">' + esc(name) + '</span>' + (type ? '<span class="pill pill-muted">' + esc(type) + '</span>' : '') + '</div>' +
        (target ? '<code class="perm-code">' + esc(target) + '</code>' : '<span class="muted small">' + esc(t('perms.noTarget')) + '</span>') + '</li>';
    }).join('') + '</ul>';
  }
  html += permBlock(t('perms.blockMcp'), mcpHtml);
  var stdioItems = [];
  mcp.forEach(function (m) {
    if (m && typeof m === 'object' && (m.command || m.type === 'stdio')) {
      var cmd = commandText(m.command, m.args);
      if (cmd) stdioItems.push({ name: firstText(m.name, ''), cmd: cmd });
    }
  });
  if (Array.isArray(p.stdio)) {
    p.stdio.forEach(function (s) {
      if (!s) return;
      var cmdText = typeof s === 'object' ? commandText(s.command || s.cmd, s.args) : commandText(s, null);
      if (cmdText) stdioItems.push({ name: typeof s === 'object' ? firstText(s.name, '') : '', cmd: cmdText });
    });
  }
  var stdioHtml;
  if (!stdioItems.length) {
    stdioHtml = '<p class="perm-empty muted">' + esc(t('common.none')) + '</p>';
  } else {
    stdioHtml = '<ul class="perm-list">' + stdioItems.map(function (it) {
      return '<li class="perm-item">' + (it.name ? '<span class="perm-name">' + esc(it.name) + '</span>' : '') + '<code class="perm-code">' + esc(it.cmd) + '</code></li>';
    }).join('') + '</ul>';
  }
  html += permBlock(t('perms.blockStdio'), stdioHtml);
  var hookItems = hooks.map(function (h) {
    if (h && typeof h === 'object') return commandText(h.command || h, h.args);
    return commandText(h, null);
  }).filter(Boolean);
  html += permBlock(t('perms.blockHooks'), hookItems.length ? '<ul class="perm-list">' + hookItems.map(function (c) {
    return '<li class="perm-item"><code class="perm-code">' + esc(c) + '</code></li>';
  }).join('') + '</ul>' : '<p class="perm-empty muted">' + esc(t('common.none')) + '</p>');
  var appItems = apps.map(function (a) {
    if (typeof a === 'string') return a;
    if (a && typeof a === 'object') return firstText(a.provider, a.name, a.id, '');
    return '';
  }).filter(Boolean);
  html += permBlock(t('perms.blockApps'), appItems.length ? '<ul class="perm-list">' + appItems.map(function (a) {
    return '<li class="perm-item"><span class="perm-name">' + esc(a) + '</span></li>';
  }).join('') + '</ul>' : '<p class="perm-empty muted">' + esc(t('common.none')) + '</p>');
  html += '<div class="perm-summary">' +
    '<div class="perm-stat"><span class="stat-label">' + esc(t('perms.skills')) + '</span><span class="stat-value">' + esc(t('common.countUnit', { count: skillCount })) + '</span></div>' +
    '<div class="perm-stat"><span class="stat-label">' + esc(t('perms.agents')) + '</span><span class="stat-value">' + esc(t('common.countUnit', { count: agentCount })) + '</span></div>' +
    '<div class="perm-stat"><span class="stat-label">' + esc(t('perms.miniApp')) + '</span><span class="pill ' + (miniApp ? 'pill-success' : 'pill-muted') + '">' + esc(miniApp ? t('common.yes') : t('common.no')) + '</span></div>' +
    '</div>';
  html += '</div>';
  return html;
}
function inspectHtml(inspect) {
  var sha = firstText(inspect.archiveSha256, inspect.sha256, '—');
  var size = typeof inspect.size === 'number' ? formatBytes(inspect.size) : '—';
  var files = typeof inspect.fileCount === 'number' ? String(inspect.fileCount) : '—';
  var html = '<div class="inspect-summary" tabindex="-1" data-focus-key="inspect-summary">' +
    '<div class="stat"><span class="stat-label">' + esc(t('inspect.archiveSize')) + '</span><span class="stat-value">' + esc(size) + '</span></div>' +
    '<div class="stat"><span class="stat-label">' + esc(t('inspect.fileCount')) + '</span><span class="stat-value">' + esc(files) + '</span></div>' +
    '<div class="stat stat-wide"><span class="stat-label">' + esc(t('inspect.sha256')) + '</span><code class="hash">' + esc(sha) + '</code></div>' +
    '</div>';
  var manifest = inspect.manifest && typeof inspect.manifest === 'object' ? inspect.manifest : null;
  if (manifest) {
    var mName = firstText(manifest.name, '');
    var mVersion = manifest.version ? 'v' + esc(String(manifest.version)) : '';
    html += '<p class="manifest-line muted small">' + esc(t('inspect.manifestPrefix')) + esc(firstText(manifest.displayName, manifest.name, mName, t('common.unknown'))) +
      (mName ? ' <span class="mono">' + esc(mName) + '</span>' : '') + (mVersion ? ' · ' + mVersion : '') + '</p>';
  }
  html += permissionsHtml(inspect.permissions);
  html += permissionAuditHtml(inspect.permissionsAudit, inspect.minHostVersion, inspect.sourceCommit);
  var warnings = Array.isArray(inspect.warnings) ? inspect.warnings.filter(function (w) {
    if (w === null || w === undefined) return false;
    return typeof w === 'string' ? w.trim() !== '' : true;
  }) : [];
  if (warnings.length) {
    html += '<div class="warn-block"><p class="block-label">' + esc(t('inspect.warnings')) + '</p><ul class="warn-list">' + warnings.map(function (w) {
      var text = typeof w === 'string' ? w : errorText(w);
      if (typeof w === 'string') {
        // Known warning codes get localised; anything else (e.g. size details) stays verbatim.
        var key = 'inspect.warn.' + w;
        var localized = t(key);
        if (localized !== key) text = localized;
      }
      return '<li>' + esc(text) + '</li>';
    }).join('') + '</ul></div>';
  }
  return html;
}
function directDisabled(d) {
  return !!(d.busy || !d.version || d.confirm !== d.name);
}
function confirmHint(d) {
  if (!d.confirm) return t('detail.directConfirmHintEmpty');
  if (d.confirm !== d.name) return t('detail.directConfirmHintMismatch');
  return t('detail.directConfirmHintOk');
}
function inboxVersionInfo(detail, version) {
  var inbox = detail && detail.inbox && typeof detail.inbox === 'object' ? detail.inbox : {};
  var versions = Array.isArray(inbox.versions) ? inbox.versions : [];
  var entries = Array.isArray(inbox.entries) ? inbox.entries : [];
  var entry = '';
  for (var i = 0; i < entries.length; i++) {
    if (entries[i] && entries[i].version === version && entries[i].entry) { entry = entries[i].entry; break; }
  }
  return { downloaded: !!version && (versions.indexOf(version) !== -1 || !!entry), entry: entry };
}
function openInboxButtonHtml(d, entry, focusKey) {
  var busy = !!(d && d.inboxOpenBusy);
  return '<button type="button" class="btn btn-secondary" data-action="open-inbox"' +
    (entry ? ' data-entry="' + esc(entry) + '"' : '') +
    ' data-focus-key="' + esc(focusKey) + '"' + (busy ? ' disabled aria-busy="true"' : '') + '>' +
    esc(t('detail.openInbox')) + '</button>';
}
function installResultHtml(d, res) {
  var inbox = res.mode !== 'direct';
  var html = '<div class="result-box" tabindex="-1" data-focus-key="install-result"><p class="result-title">' + esc(inbox ? t('detail.resultInbox') : t('detail.resultDirect')) + '</p>';
  var label = [res.name, res.version ? 'v' + res.version : ''].filter(Boolean).join(' ');
  if (label) html += '<p class="muted small">' + esc(label) + '</p>';
  if (res.path) html += '<p class="block-label">' + esc(t('detail.resultLocation')) + '</p><code class="path-code">' + esc(res.path) + '</code>';
  if (inbox) html += '<ul class="guidance-list"><li>' + esc(t('detail.resultInboxGuidance')) + '</li></ul>';
  if (inbox) html += '<div class="result-actions">' + openInboxButtonHtml(d, res.inboxEntry, 'open-inbox-result') + '</div>';
  html += '</div>';
  return html;
}
var DRAWER_TABS = ['install', 'readme', 'package'];
var DRAWER_TAB_LABELS = {
  install: 'detail.tabInstall',
  readme: 'detail.tabReadme',
  package: 'detail.tabPackage'
};
var CHECK_MARK = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6L9 17l-5-5"/></svg>';

// Overview is always shown above the tabs, so legacy overview/versions values fall back to install.
function normalizeDrawerTab(tab, hasReadme) {
  if (tab === 'readme' && !hasReadme) return 'install';
  if (DRAWER_TABS.indexOf(tab) === -1) return 'install';
  return tab;
}
function drawerNavHtml(d) {
  var hasReadme = !!(d.detail && d.detail.readmeUrl);
  var active = normalizeDrawerTab(d.tab, hasReadme);
  return '<nav class="drawer-nav" role="tablist" aria-label="' + esc(t('detail.navLabel')) + '">' +
    DRAWER_TABS.filter(function (id) { return id !== 'readme' || hasReadme; }).map(function (id) {
      return tabButtonHtml({
        className: 'drawer-nav-item',
        id: 'drawer-tab-' + id,
        ariaControls: 'drawer-pane-' + id,
        selected: id === active,
        attrs: 'data-action="set-drawer-tab" data-drawer-tab="' + id + '"',
        focusKey: 'drawer-tab-' + id,
        innerHtml: esc(t(DRAWER_TAB_LABELS[id]))
      });
    }).join('') + '</nav>';
}
function paneHtml(id, active, inner) {
  return '<div class="drawer-pane" id="drawer-pane-' + id + '" role="tabpanel" aria-labelledby="drawer-tab-' + id + '"' + (active ? '' : ' hidden') + '>' + inner + '</div>';
}
function linkButton(url, labelKey) {
  if (typeof url !== 'string' || !url.trim()) return '';
  var value = url.trim();
  return '<button type="button" class="text-link" data-action="open-detail-url" data-url="' + esc(value) + '" title="' + esc(value) + '">' + esc(t(labelKey)) + '</button>';
}
function infoRowHtml(labelKey, valueHtml) {
  if (!valueHtml) return '';
  return '<div class="info-row"><dt>' + esc(t(labelKey)) + '</dt><dd>' + valueHtml + '</dd></div>';
}
function previewHtml(urls) {
  var list = Array.isArray(urls) ? urls.filter(function (u) { return typeof u === 'string' && u.trim(); }) : [];
  if (!list.length) return '';
  return '<div class="preview-block"><p class="block-label">' + esc(t('detail.infoPreview')) + '</p><div class="preview-grid">' +
    list.slice(0, 6).map(function (u) {
      return '<button type="button" class="preview-item" data-action="open-detail-url" data-url="' + esc(u) + '" aria-label="' + esc(t('detail.previewOpen')) + '"><img class="preview-img" src="' + esc(u) + '" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer"></button>';
    }).join('') + '</div></div>';
}
function versionPills(version, latest, installedVersion) {
  var out = '';
  if (latest && version === latest) out += '<span class="pill pill-muted">' + esc(t('detail.markLatest')) + '</span>';
  if (installedVersion && version === installedVersion) out += '<span class="pill pill-success">' + esc(t('detail.markInstalled')) + '</span>';
  return out;
}
function versionPickerHtml(d, detail, versions, entry, installedVersion) {
  var latest = entry.latestVersion || versions[0];
  var triggerInnerHtml = '<span class="version-trigger-main"><span class="version-trigger-value mono">' +
    (d.version ? 'v' + esc(d.version) : esc(t('detail.noVersions'))) + '</span>' + versionPills(d.version, latest, installedVersion) + '</span>' +
    '<span class="picker-chevron" aria-hidden="true">' + ICONS.chevron + '</span>';
  var menuInnerHtml = versions.map(function (v) {
    var rel = detail.releases && detail.releases[v] && typeof detail.releases[v] === 'object' ? detail.releases[v] : {};
    var pkg = rel.package && typeof rel.package === 'object' ? rel.package : {};
    var metaBits = [];
    if (rel.updatedAt) metaBits.push(formatDateTime(rel.updatedAt));
    if (typeof pkg.size === 'number') metaBits.push(formatBytes(pkg.size));
    var selected = v === d.version;
    return '<button type="button" class="picker-option version-option' + (selected ? ' is-selected' : '') + '" role="option" aria-selected="' + (selected ? 'true' : 'false') + '" tabindex="-1" data-action="pick-option" data-picker-id="version-select" data-value="' + esc(v) + '" data-focus-key="version-option-' + esc(v) + '">' +
      '<span class="version-option-main"><span class="version-option-version mono">v' + esc(v) + '</span>' + versionPills(v, latest, installedVersion) + '</span>' +
      (metaBits.length ? '<span class="version-option-meta muted small">' + esc(metaBits.join(' · ')) + '</span>' : '') +
      '<span class="picker-option-check version-option-check" aria-hidden="true">' + (selected ? CHECK_MARK : '') + '</span></button>';
  }).join('');
  return pickerHtml({
    id: 'version-select',
    menuId: 'version-menu',
    options: versions.map(function (v) { return { value: v, label: 'v' + v }; }),
    value: d.version,
    open: ui.openPicker === 'version-select',
    ariaLabel: t('detail.selectVersion'),
    focusKey: 'version-select',
    disabled: !!d.busy,
    rootClass: 'version-picker',
    triggerInnerHtml: triggerInnerHtml,
    menuInnerHtml: menuInnerHtml
  });
}
function overviewHtml(d, detail) {
  var src = detail.source || {};
  var html = '';
  if (d.cachedNotice) html += '<div class="inline-note inline-warning">' + esc(t('detail.cachedNotice')) + '</div>';
  html += '<p class="drawer-desc">' + esc(detail.description || t('common.noDescription')) + '</p>';
  if (detail.categories && detail.categories.length) {
    html += '<div class="chip-row">' + detail.categories.map(function (c) { return '<span class="chip">' + esc(c) + '</span>'; }).join('') + '</div>';
  }
  var rows = '';
  var sourceValue = '';
  if (src.name) sourceValue += '<span class="info-value">' + esc(src.name) + '</span>';
  if (src.author) sourceValue += '<span class="info-sub">' + esc(t('detail.sourceAuthor', { author: src.author })) + '</span>';
  if (src.parentSourceName) sourceValue += '<span class="info-sub">' + esc(t('detail.parentSourceLabel', { name: src.parentSourceName })) + '</span>';
  sourceValue += linkButton(src.url, 'detail.linkSource');
  rows += infoRowHtml('detail.infoSource', sourceValue);
  if (detail.maintainer || detail.maintainerUrl) {
    rows += infoRowHtml('detail.infoMaintainer',
      (detail.maintainer ? '<span class="info-value">' + esc(detail.maintainer) + '</span>' : '') + linkButton(detail.maintainerUrl, 'detail.linkMaintainer'));
  }
  if (detail.distributor || detail.distributorUrl) {
    rows += infoRowHtml('detail.infoDistributor',
      (detail.distributor ? '<span class="info-value">' + esc(detail.distributor) + '</span>' : '') + linkButton(detail.distributorUrl, 'detail.linkDistributor'));
  }
  var homepage = detail.homepage || src.homepage || '';
  rows += infoRowHtml('detail.infoHomepage', linkButton(homepage, 'detail.linkHomepage'));
  rows += infoRowHtml('detail.infoRepo', linkButton(detail.repoUrl, 'detail.linkRepo'));
  if (detail.readmeUrl) rows += infoRowHtml('detail.infoReadme', '<button type="button" class="text-link" data-action="set-drawer-tab" data-drawer-tab="readme">' + esc(t('detail.viewReadme')) + '</button>');
  rows += infoRowHtml('detail.infoBugReport', linkButton(detail.bugReportUrl, 'detail.linkBugReport'));
  if (rows) html += '<dl class="detail-info">' + rows + '</dl>';
  html += previewHtml(detail.previewUrls);
  return html;
}
function renderMarkdownSafe(source, baseUrl) {
  try {
    return renderMarkdown(source, baseUrl);
  } catch (err) {
    return '<p class="md-p">' + esc(source) + '</p>';
  }
}
function readmePaneHtml(d, detail) {
  if (!detail.readmeUrl) return '<p class="muted small">' + esc(t('detail.readmeMissing')) + '</p>';
  var r = d.readme || {};
  var html = '<div class="pane-toolbar">' + linkButton(detail.readmeUrl, 'detail.linkReadme') + '</div>';
  if (r.status === 'loading' || r.status === 'idle') {
    html += loadingHtml(t('detail.readmeLoading'));
  } else if (r.status === 'error') {
    html += '<div class="inline-error" role="alert">' + esc(t('detail.readmeFailed', { error: errorText(r.error) })) + '</div>' +
      '<div class="pane-toolbar"><button type="button" class="btn btn-secondary btn-sm" data-action="retry-readme" data-focus-key="readme-retry">' + esc(t('common.retry')) + '</button></div>';
  } else if (r.status === 'loaded') {
    var content = typeof r.content === 'string' ? r.content : '';
    if (!content.trim()) html += '<p class="muted small">' + esc(t('detail.readmeEmpty')) + '</p>';
    else html += '<div class="markdown-body">' + renderMarkdownSafe(content, r.url || detail.readmeUrl) + '</div>';
  }
  return html;
}
async function loadReadme(d, options) {
  var force = !!(options && options.force);
  if (!d || state.drawer !== d || !d.detail || !d.detail.readmeUrl) return;
  if (!force && (d.readme.status === 'loading' || d.readme.status === 'loaded')) return;
  abortReadme();
  var controller = typeof AbortController === 'function' ? new AbortController() : null;
  readmeController = controller;
  d.readme.status = 'loading';
  d.readme.error = null;
  renderDrawer();
  try {
    var payload = await queuedFetch('/api/plugin/' + encodeURIComponent(d.sourceId) + '/' + encodeURIComponent(d.name) + '/readme', { queue: 'detail', signal: controller ? controller.signal : null });
    if (state.drawer !== d || readmeController !== controller) return;
    var value = unwrap(payload) || {};
    d.readme = {
      status: 'loaded',
      url: typeof value.url === 'string' && value.url ? value.url : d.detail.readmeUrl,
      content: typeof value.content === 'string' ? value.content : '',
      error: null
    };
    clearFailure('detail');
  } catch (err) {
    if (state.drawer !== d || readmeController !== controller) return;
    if (err && err.aborted) return;
    d.readme.status = 'error';
    d.readme.error = err;
    if (err && err.network) reportFailure('detail', err);
  }
  renderDrawer();
}
function retryReadme() {
  var d = state.drawer;
  if (d) loadReadme(d, { force: true });
}
function versionSectionHtml(d, detail, versions, entry, installedVersion) {
  if (!versions.length) return '<p class="muted small">' + esc(t('detail.noVersions')) + '</p>';
  var release = d.version && detail.releases && detail.releases[d.version] && typeof detail.releases[d.version] === 'object' ? detail.releases[d.version] : {};
  var pkg = release.package && typeof release.package === 'object' ? release.package : {};
  var html = versionPickerHtml(d, detail, versions, entry, installedVersion);
  var metaItems = '';
  if (release.updatedAt) metaItems += '<div><dt>' + esc(t('detail.updatedAt')) + '</dt><dd>' + esc(formatDateTime(release.updatedAt)) + '</dd></div>';
  if (release.minAppVersion) metaItems += '<div><dt>' + esc(t('detail.minAppVersion')) + '</dt><dd>v' + esc(String(release.minAppVersion)) + '</dd></div>';
  if (typeof pkg.size === 'number') metaItems += '<div><dt>' + esc(t('detail.packageSize')) + '</dt><dd>' + esc(formatBytes(pkg.size)) + '</dd></div>';
  if (typeof pkg.fileCount === 'number') metaItems += '<div><dt>' + esc(t('detail.fileCount')) + '</dt><dd>' + esc(String(pkg.fileCount)) + '</dd></div>';
  if (metaItems) html += '<dl class="meta-grid">' + metaItems + '</dl>';
  if (release.changelog) html += '<div class="changelog"><p class="block-label">' + esc(t('detail.changelog')) + '</p><p class="changelog-text">' + esc(String(release.changelog)) + '</p></div>';
  return html;
}
function packagePaneHtml(d) {
  var html = '<div class="pane-toolbar"><button type="button" class="btn btn-secondary btn-sm" data-action="inspect" data-focus-key="inspect-btn"' + (d.busy || !d.version ? ' disabled' : '') + '>' +
    esc(d.busy === 'inspect' ? t('detail.inspectBusy') : (d.inspect ? t('detail.reinspect') : t('detail.inspect'))) + '</button></div>';
  if (d.inspectError) html += '<div class="inline-error" role="alert">' + esc(t('detail.inspectFailed', { error: errorText(d.inspectError) })) + '</div>';
  if (!d.inspect) {
    if (!d.inspectError) html += '<p class="muted small">' + esc(t('detail.inspectHint')) + '</p>';
  } else {
    html += inspectHtml(d.inspect);
  }
  return html;
}
function installPaneHtml(d, detail, versions, entry, installedVersion) {
  if (!versions.length) return '<p class="muted small">' + esc(t('detail.noInstallVersions')) + '</p>';
  var html = versionSectionHtml(d, detail, versions, entry, installedVersion);
  var inboxInfo = inboxVersionInfo(d.detail, d.version);
  var inboxActions = '';
  if (inboxInfo.downloaded) inboxActions += openInboxButtonHtml(d, inboxInfo.entry, 'open-inbox-pane');
  inboxActions += '<button type="button" class="btn btn-primary" data-action="install-inbox" data-focus-key="install-inbox"' + (d.busy ? ' disabled' : '') + '>' + esc(d.busy === 'inbox' ? t('detail.downloading') : (inboxInfo.downloaded ? t('detail.inboxRedownload') : t('detail.installInbox'))) + '</button>';
  html += '<div class="install-option"><div><p class="install-title">' + esc(t('detail.inboxTitle')) + '</p><p class="muted small">' + esc(t('detail.inboxDesc')) + '</p>' +
    (inboxInfo.downloaded ? '<p class="install-inbox-note"><span class="pill pill-success">' + esc(t('detail.inboxAlready', { version: d.version })) + '</span></p>' : '') +
    '</div><div class="install-actions">' + inboxActions + '</div></div>';
  html += '<div class="install-option install-direct"><div class="install-direct-head"><p class="install-title">' + esc(t('detail.directTitle')) + '</p><p class="muted small">' + esc(t('detail.directDesc')) + '</p></div>' +
    '<label class="field-label" for="direct-confirm">' + t('detail.directConfirmLabel', { name: esc(d.name) }) + '</label>' +
    '<div class="direct-row"><input id="direct-confirm" type="text" autocomplete="off" spellcheck="false" value="' + esc(d.confirm) + '" placeholder="' + esc(d.name) + '" aria-describedby="direct-confirm-hint" data-focus-key="direct-confirm">' +
    '<button type="button" class="btn btn-success-outline" data-action="install-direct" data-focus-key="install-direct"' + (directDisabled(d) ? ' disabled' : '') + '>' + esc(d.busy === 'direct' ? t('detail.installing') : t('detail.installDirect')) + '</button></div>' +
    '<p id="direct-confirm-hint" class="hint">' + esc(confirmHint(d)) + '</p></div>';
  if (d.installError) html += '<div class="inline-error" role="alert">' + esc(t('detail.installFailed', { error: errorText(d.installError) })) + '</div>';
  if (d.installResult) html += installResultHtml(d, d.installResult);
  return html;
}
function drawerContentHtml(d, detail) {
  var entry = detail.entry || {};
  var versions = detail.versions || [];
  var installedVersion = entry.installedVersion;
  if (!installedVersion) {
    var inst = installedByName(detail.name);
    if (inst && inst.version) installedVersion = inst.version;
  }
  var active = normalizeDrawerTab(d.tab, !!detail.readmeUrl);
  return paneHtml('install', active === 'install', installPaneHtml(d, detail, versions, entry, installedVersion)) +
    paneHtml('readme', active === 'readme', readmePaneHtml(d, detail)) +
    paneHtml('package', active === 'package', packagePaneHtml(d));
}
function drawerHtml(d) {
  var detail = d.detail;
  var title = detail ? (detail.displayName || detail.name) : d.name;
  var sourceLabel = detail ? (detail.source && detail.source.name ? t('detail.sourceKicker', { name: detail.source.name }) : t('detail.fallbackKicker')) : t('detail.fallbackKicker');
  var head = '<div class="drawer-head"><div class="drawer-head-main">' +
    iconHtml(detail ? detail.iconUrl : '', title, detail ? detail.darkIconUrl : '') +
    '<div class="drawer-head-text"><p class="drawer-kicker">' + esc(sourceLabel) + '</p>' +
    '<h2 id="drawer-title">' + esc(title) + '</h2>' +
    '<p class="drawer-sub mono">' + esc(d.name) + (detail && d.version ? ' · v' + esc(d.version) : '') + '</p></div></div>' +
    '<button type="button" class="icon-btn" data-action="close-drawer" aria-label="' + esc(t('detail.close')) + '" data-focus-key="drawer-close">' + ICONS.close + '</button></div>';
  var body;
  if (d.loading && !detail) {
    body = '<div class="drawer-body">' + loadingHtml(t('detail.loading')) + '</div>';
  } else if (!detail) {
    body = '<div class="drawer-body">' + stateBoxHtml({
      error: true,
      icon: 'error',
      title: t('detail.loadFailedTitle'),
      body: errorText(d.error) || t('common.unknownError'),
      actionsHtml: '<div class="state-actions">' +
        '<button type="button" class="btn btn-secondary" data-action="retry-detail" data-source-id="' + esc(d.sourceId) + '" data-name="' + esc(d.name) + '" data-focus-key="retry-detail">' + esc(t('common.retry')) + '</button>' +
        '<button type="button" class="btn btn-secondary" data-action="close-drawer">' + esc(t('common.close')) + '</button></div>'
    }) + '</div>';
  } else {
    body = '<div class="drawer-content">' +
      '<section class="drawer-overview" aria-label="' + esc(t('detail.tabOverview')) + '">' + overviewHtml(d, detail) + '</section>' +
      drawerNavHtml(d) +
      '<div class="drawer-body">' + drawerContentHtml(d, detail) + '</div>' +
    '</div>';
  }
  return head + body;
}
function renderDrawer() {
  var layer = $('drawer-layer');
  var drawer = $('drawer');
  var d = state.drawer;
  if (!d) {
    layer.hidden = true;
    drawer.innerHTML = '';
    syncAppInert();
    document.body.classList.remove('drawer-open');
    ui.focusDrawer = null;
    return;
  }
  layer.hidden = false;
  syncAppInert();
  document.body.classList.add('drawer-open');
  var key = ui.focusDrawer || captureFocusKey();
  ui.focusDrawer = null;
  drawer.innerHTML = drawerHtml(d);
  if (key) {
    var status = focusKey(drawer, key);
    if (status === 'focused') return;
    if (status === 'disabled') { drawer.focus(); return; }
  }
  var closeBtn = drawer.querySelector('[data-action="close-drawer"]');
  if (closeBtn) closeBtn.focus();
}
function setDrawerTab(tab) {
  var d = state.drawer;
  if (!d) return;
  d.tab = normalizeDrawerTab(tab, !!(d.detail && d.detail.readmeUrl));
  closeVersionPicker();
  ui.focusDrawer = 'drawer-tab-' + d.tab;
  renderDrawer();
  if (d.tab === 'readme') loadReadme(d);
}
// The version dropdown is a shared picker: closing it only touches ui.openPicker.
function closeVersionPicker() {
  if (ui.openPicker === 'version-select') closePicker(false);
}
function selectVersion(version) {
  var d = state.drawer;
  if (!d || d.busy || !d.detail) return;
  closeVersionPicker();
  if (!version || version === d.version) { ui.focusDrawer = 'version-select'; renderDrawer(); return; }
  changeVersion(version);
}
function openLinkErrorText(reason, err) {
  var code = typeof reason === 'string' ? reason : '';
  var mapped = code ? mappedError(code) : '';
  if (mapped) return mapped;
  if (code) return code;
  return errVar(err);
}
async function openDetailUrl(url) {
  var target = typeof url === 'string' ? url.trim() : '';
  if (!target) return false;
  try {
    var payload = await apiFetch('/api/open-url', { method: 'POST', body: { url: target } });
    var value = unwrap(payload);
    if (value && value.ok === false) {
      setStatus('status.openLinkFailed', { error: openLinkErrorText(value.reason, null) }, 'warning');
      return false;
    }
    return true;
  } catch (err) {
    setStatus('status.openLinkFailed', { error: openLinkErrorText(err && err.reason, err) }, 'error');
    return false;
  }
}
async function openInbox(entry, focusKey) {
  var d = state.drawer;
  if (!d || d.inboxOpenBusy) return false;
  d.inboxOpenBusy = true;
  if (focusKey) ui.focusDrawer = focusKey;
  renderDrawer();
  var target = typeof entry === 'string' ? entry.trim() : '';
  try {
    var payload = await apiFetch('/api/storage/open', { method: 'POST', body: target ? { target: 'inbox', entry: target } : { target: 'inbox' } });
    var value = unwrap(payload);
    if (value && value.ok === false) {
      setStatus('status.openInboxFailed', { error: openLinkErrorText(value.reason, null) }, 'warning');
      return false;
    }
    return true;
  } catch (err) {
    setStatus('status.openInboxFailed', { error: openLinkErrorText(err && err.reason, err) }, 'error');
    return false;
  } finally {
    d.inboxOpenBusy = false;
    if (state.drawer === d) renderDrawer();
  }
}
function updateDirectControls() {
  var d = state.drawer;
  if (!d) return;
  var hint = $('direct-confirm-hint');
  var btn = document.querySelector('#drawer [data-action="install-direct"]');
  if (hint) hint.textContent = confirmHint(d);
  if (btn) btn.disabled = directDisabled(d);
}
function changeVersion(version) {
  var d = state.drawer;
  if (!d || !d.detail || d.busy) return;
  if (!version || d.version === version) return;
  d.version = version;
  closeVersionPicker();
  d.inspect = null;
  d.inspectError = null;
  d.installResult = null;
  d.installError = null;
  d.confirm = '';
  clearPendingInstallPreview();
  ui.focusDrawer = 'version-select';
  renderDrawer();
  saveViewNow();
}
function setDirectConfirm(value) {
  var d = state.drawer;
  if (!d) return;
  d.confirm = typeof value === 'string' ? value : '';
  if (ui.pendingInstallPreview) clearPendingInstallPreview();
  updateDirectControls();
}
async function runInspect() {
  var d = state.drawer;
  if (!d || d.busy || !d.version || !d.detail) return;
  d.busy = 'inspect';
  d.tab = 'package';
  closeVersionPicker();
  d.inspectError = null;
  ui.focusDrawer = 'inspect-btn';
  renderDrawer();
  try {
    var payload = await queuedFetch('/api/package/inspect', { method: 'POST', body: { sourceId: d.sourceId, name: d.name, version: d.version }, queue: 'preview' });
    if (state.drawer !== d) return;
    var value = unwrap(payload);
    var inspect = value && typeof value === 'object' ? (value.result && typeof value.result === 'object' ? value.result : value) : {};
    d.inspect = inspect;
    d.inspectError = null;
    d.busy = null;
    ui.focusDrawer = 'inspect-summary';
    setStatus('status.inspectDone', { name: d.name, version: d.version }, 'success');
    renderDrawer();
  } catch (err) {
    if (state.drawer !== d) return;
    d.busy = null;
    d.inspectError = err;
    ui.focusDrawer = 'inspect-btn';
    setStatus('status.inspectFailed', { error: errVar(err) }, 'error');
    if (err && err.network) reportFailure('detail', err);
    renderDrawer();
  }
}
function markInboxDownloaded(d, result) {
  if (!d || !d.detail || !d.version || !result || !result.inboxEntry) return;
  var inbox = d.detail.inbox && typeof d.detail.inbox === 'object' ? d.detail.inbox : { versions: [], entries: [] };
  var versions = Array.isArray(inbox.versions) ? inbox.versions.slice() : [];
  var entries = Array.isArray(inbox.entries) ? inbox.entries.filter(function (e) { return !(e && e.version === d.version); }) : [];
  if (versions.indexOf(d.version) === -1) versions.push(d.version);
  entries.push({ version: d.version, entry: result.inboxEntry });
  d.detail.inbox = { versions: versions, entries: entries };
}
async function runInstall(mode) {
  var d = state.drawer;
  if (!d || d.busy || !d.version || !d.detail) return;
  if (mode === 'direct') return requestInstallPreview(d);
  d.busy = mode;
  d.tab = 'install';
  closeVersionPicker();
  d.installError = null;
  d.installResult = null;
  ui.focusDrawer = mode === 'inbox' ? 'install-inbox' : 'install-direct';
  renderDrawer();
  var body = { sourceId: d.sourceId, name: d.name, version: d.version, mode: mode };
  try {
    var payload = await apiFetch('/api/install', { method: 'POST', body: body });
    d.busy = null;
    if (state.drawer === d) {
      d.installResult = normalizeInstallResult(payload, mode);
      d.installError = null;
      if (mode === 'inbox') markInboxDownloaded(d, d.installResult);
      ui.focusDrawer = 'install-result';
      renderDrawer();
      saveViewNow();
    }
    setStatus('status.installInboxDone', { name: d.name, version: d.version }, 'success');
  } catch (err) {
    if (state.drawer === d) {
      d.busy = null;
      d.installError = err;
      ui.focusDrawer = 'install-inbox';
      renderDrawer();
      if (err && err.network) reportFailure('detail', err);
    }
    setStatus('status.installFailed', { error: errVar(err) }, 'error');
  }
}

async function requestInstallPreview(d) {
  if (!d || d.busy || !d.version || !d.detail) return false;
  if (d.confirm !== d.name) return false;
  d.busy = 'direct';
  d.tab = 'install';
  closeVersionPicker();
  d.installError = null;
  d.installResult = null;
  ui.focusDrawer = 'install-direct';
  renderDrawer();
  if (installPreviewController) { try { installPreviewController.abort(); } catch (e) {} }
  var controller = typeof AbortController === 'function' ? new AbortController() : null;
  installPreviewController = controller;
  try {
    var payload = await queuedFetch('/api/install/preview', {
      method: 'POST',
      body: { sourceId: d.sourceId, name: d.name, version: d.version },
      queue: 'preview',
      signal: controller ? controller.signal : null
    });
    if (installPreviewController !== controller) return false;
    var preview = validatePreviewResponse(payload);
    d.busy = null;
    if (state.drawer === d) { ui.focusDrawer = 'install-direct'; renderDrawer(); }
    ui.pendingInstallPreview = preview;
    ui.focusConfirm = 'confirm-cancel';
    renderConfirmDialog();
    return true;
  } catch (err) {
    if (installPreviewController !== controller) return false;
    if (err && err.aborted) return false;
    d.busy = null;
    if (state.drawer === d) {
      d.installError = err;
      ui.focusDrawer = 'install-direct';
      renderDrawer();
    }
    if (err && err.network) reportFailure('detail', err);
    setStatus('status.installFailed', { error: errVar(err) }, 'error');
    return false;
  } finally {
    if (installPreviewController === controller) installPreviewController = null;
  }
}
async function applyInstallPreview() {
  var preview = ui.pendingInstallPreview;
  var d = state.drawer;
  if (!preview || ui.installPreviewBusy) return false;
  ui.installPreviewBusy = true;
  renderConfirmDialog();
  try {
    var payload = await queuedFetch('/api/install', {
      method: 'POST',
      body: { previewToken: preview.previewToken, confirm: preview.name, mode: 'direct' },
      queue: 'preview'
    });
    var result = validateApplyResponse(payload);
    ui.pendingInstallPreview = null;
    ui.installPreviewBusy = false;
    renderConfirmDialog();
    var action = result.action === 'updated' ? 'updated' : (result.action === 'reinstalled' ? 'reinstalled' : 'installed');
    var doneKey = 'installPreview.done.' + action;
    setStatus(doneKey, { name: result.name || preview.name, version: result.version || preview.version }, 'success');
    if (d && state.drawer === d) {
      d.busy = null;
      d.confirm = '';
      d.installResult = normalizeInstallResult(payload, 'direct');
      d.installError = null;
      ui.focusDrawer = 'install-result';
      renderDrawer();
    }
    await Promise.all([loadInstalled(), loadCatalog()]);
    if (typeof hooks.refreshBackups === 'function') hooks.refreshBackups();
    return true;
  } catch (err) {
    ui.pendingInstallPreview = null;
    ui.installPreviewBusy = false;
    renderConfirmDialog();
    if (d && state.drawer === d) {
      d.busy = null;
      d.installError = err;
      ui.focusDrawer = 'install-direct';
      renderDrawer();
    }
    setStatus('installPreview.failed', { error: errVar(err) }, 'error');
    return false;
  }
}

export { openDrawer, closeDrawer, renderDrawer, changeVersion, updateDirectControls, setDirectConfirm, runInspect, runInstall, requestInstallPreview, applyInstallPreview, clearPendingInstallPreview, setDrawerTab, selectVersion, openDetailUrl, openInbox, loadReadme, retryReadme };
