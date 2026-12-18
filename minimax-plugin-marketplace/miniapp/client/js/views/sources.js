import { state, data, ui, env, formatDateTime, SCHEME_PREFIX, updateCache, lockRefreshWidth, refreshWidthAttr, clearRefreshWidth } from '../state.js';
import { $, esc, loadingHtml, stateIcon, captureFocusKey, restoreFocusKey } from '../dom.js';
import { t, errorText, sourceErrorText, sourceErrorDescriptor, sourceDisplayName, errVar } from '../i18n/index.js';
import { apiFetch, unwrap, pickList } from '../api.js';
import { normalizeSource, normalizeConflict, normalizeEntry, flattenRepositorySources, sourceById } from '../models.js';
import { reportFailure, clearFailure, setStatus } from '../feedback.js';
import { loadCatalog, renderMarket, renderSourceOptions } from './market.js';
import { loadInstalled } from './installed.js';
import { confirmKind, renderConfirmDialog } from '../dialogs.js';
import { isColorPickerOpen } from '../color-picker.js';
import { ICONS } from '../icons.js';

var SOURCE_SECTIONS = ['subscriptions', 'repositories'];
function normalizeSourcesSection(section) {
  return section === 'repositories' ? 'repositories' : 'subscriptions';
}
function setSourcesSection(section) {
  var next = normalizeSourcesSection(section);
  ui.sourcesSection = next;
  ui.focusSources = 'sources-section-' + next;
  renderSources();
}

var sourcesSeq = 0;
async function loadSources() {
  var mySeq = ++sourcesSeq;
  if (!data.sourcesLoaded) renderSources();
  try {
    var payload = await apiFetch('/api/sources');
    if (mySeq !== sourcesSeq) return false;
    var root = unwrap(payload);
    var list = pickList(payload, ['sources', 'items', 'list']).map(normalizeSource).filter(Boolean);
    data.sources = list;
    data.sourceConflicts = root && Array.isArray(root.conflicts) ? root.conflicts.map(normalizeConflict).filter(Boolean) : [];
    data.sourcesLoaded = true;
    data.sourcesError = null;
    clearFailure('sources');
    updateCache({ sources: list });
    var prunedAfterLoad = renderSourceOptions();
    renderMarket();
    renderSources();
    if (prunedAfterLoad) await loadCatalog();
    return true;
  } catch (err) {
    if (mySeq !== sourcesSeq) return false;
    reportFailure('sources', err);
    data.sourceConflicts = [];
    var fallback = data.cache && Array.isArray(data.cache.sources) ? data.cache.sources : null;
    if (!data.sourcesLoaded && fallback) {
      data.sources = fallback.map(normalizeSource).filter(Boolean);
    }
    data.sourcesLoaded = true;
    data.sourcesError = data.sources.length ? null : err;
    var prunedAfterFailure = renderSourceOptions();
    renderMarket();
    renderSources();
    if (prunedAfterFailure) await loadCatalog();
    return false;
  }
}

function githubRepoSlug(url) {
  var text = String(url || '').trim();
  if (!text) return '';
  text = text.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//, '');
  text = text.replace(/^www\./i, '');
  var m = /^github\.com\/([^/?#\s]+)\/([^/?#\s]+)/i.exec(text);
  if (!m) return '';
  var repo = m[2].replace(/\.git$/i, '').replace(/\/+$/, '');
  if (!m[1] || !repo) return '';
  return m[1] + '/' + repo;
}
function findRepositorySource(id) {
  var repositories = flattenRepositorySources(data.sources);
  for (var i = 0; i < repositories.length; i++) {
    if (repositories[i].id === id) return repositories[i];
  }
  return null;
}
function restoreAppInert() {
  var app = $('app');
  if (!app) return;
  app.inert = !!(state.drawer || confirmKind() || isColorPickerOpen() || ui.sourceDetail);
}
function sourceDetailCloseButton() {
  return '<button type="button" class="icon-btn" data-action="close-source-detail" data-focus-key="source-detail-close" aria-label="' + esc(t('sources.detailClose')) + '">' + ICONS.close + '</button>';
}
function sourceUpstreamHtml(url) {
  var slug = githubRepoSlug(url);
  if (!slug) return '';
  return '<p class="source-detail-upstream">' + esc(t('sources.detailUpstream', { repo: slug })) + '</p>';
}
function sourceDetailRefHtml(labelKey, source) {
  var name = source.name || source.url || source.id || '—';
  return '<div class="source-detail-ref">' +
    '<p class="source-detail-kicker">' + esc(t(labelKey)) + '</p>' +
    '<p class="source-detail-name">' + esc(name) + '</p>' +
    '<p class="source-detail-url mono">' + esc(source.url || '—') + '</p>' +
    sourceUpstreamHtml(source.url) +
  '</div>';
}
function sortedDetailEntries(entries) {
  var locale = env.currentLang === 'zh' ? 'zh-CN' : 'en-US';
  return (entries || []).slice().sort(function (a, b) {
    var an = a.displayName || a.name;
    var bn = b.displayName || b.name;
    var cmp = an.localeCompare(bn, locale);
    if (cmp !== 0) return cmp;
    return String(a.name).localeCompare(String(b.name), locale);
  });
}
function sourceDetailAppsHtml(detail) {
  var body;
  if (detail.loading && !detail.entries) {
    body = loadingHtml(t('sources.detailLoadingApps'));
  } else if (detail.error) {
    body = '<div class="state-box state-error">' + stateIcon('error') +
      '<h3>' + esc(t('sources.detailAppsFailed')) + '</h3>' +
      '<p>' + esc(errorText(detail.error)) + '</p>' +
      '<button type="button" class="btn btn-secondary" data-action="retry-source-detail" data-focus-key="source-detail-retry">' + esc(t('common.retry')) + '</button></div>';
  } else {
    var entries = sortedDetailEntries(detail.entries || []);
    if (!entries.length) {
      body = '<p class="source-detail-empty">' + esc(t('sources.detailEmptyApps')) + '</p>';
    } else {
      body = '<div class="source-detail-apps">' + entries.map(function (entry) {
        var label = entry.displayName || entry.name;
        var version = entry.latestVersion || '—';
        return '<div class="source-detail-app">' +
          '<span class="source-detail-app-name">' + esc(label) + '</span>' +
          '<span class="source-detail-app-version">' + esc(version) + '</span>' +
        '</div>';
      }).join('') + '</div>';
    }
  }
  var count = typeof detail.entriesCount === 'number' ? detail.entriesCount : (detail.entries ? detail.entries.length : 0);
  return '<div class="source-detail-section">' +
    '<p class="source-detail-section-label">' + esc(t('sources.detailApps', { count: count })) + '</p>' +
    body +
  '</div>';
}
function sourceSyncDetailHtml(source, detail) {
  var banner;
  var lastSynced = source.lastFetchedAt !== null && source.lastFetchedAt !== undefined
    ? '<span class="source-detail-banner-sub">' + esc(t('sources.detailLastSynced', { time: formatDateTime(source.lastFetchedAt) })) + '</span>'
    : '';
  if (source.error) {
    banner = '<div class="source-detail-banner source-detail-banner-danger">' +
      '<span>' + esc(t('sources.detailFailed', { error: sourceErrorText(source) })) + '</span>' + lastSynced +
    '</div>';
  } else if (!source.enabled) {
    banner = '<div class="source-detail-banner source-detail-banner-warning">' +
      '<span>' + esc(t('sources.detailDisabled')) + '</span>' + lastSynced +
    '</div>';
  } else {
    var count = typeof source.entryCount === 'number' ? source.entryCount : (detail.entries ? detail.entries.length : 0);
    banner = '<div class="source-detail-banner source-detail-banner-success">' +
      '<span>' + esc(t('sources.detailSynced', { count: count })) + '</span>' + lastSynced +
    '</div>';
  }
  return '<div class="source-detail-head">' +
      '<h2 id="source-detail-title">' + esc(t('sources.detailTitleSync')) + '</h2>' +
      sourceDetailCloseButton() +
    '</div>' +
    '<div class="source-detail-body">' +
      '<div class="source-detail-ref">' +
        '<p class="source-detail-name">' + esc(sourceDisplayName(source)) + '</p>' +
        '<p class="source-detail-url mono">' + esc(source.url || '—') + '</p>' +
        sourceUpstreamHtml(source.url) +
        (source.isChild ? '<p class="source-detail-upstream">' + esc(t('sources.fromSubscription', { name: source.parentSourceName || '—' })) + '</p>' : '') +
      '</div>' +
      banner +
      '<div class="source-detail-divider" aria-hidden="true"></div>' +
      sourceDetailAppsHtml(detail) +
    '</div>';
}
function sourceConflictDetailHtml(source, conflictInfo) {
  var conflict = conflictInfo.conflict;
  var other = conflictInfo.other || {};
  var hintKey = 'sources.detailConflictPartial';
  var hintClass = 'source-detail-hint-warning';
  if (conflictInfo.isAutoDisabled) {
    hintKey = 'sources.detailConflictAutoDisabled';
    hintClass = 'source-detail-hint-danger';
  } else if (conflict.fullDuplicate && conflict.autoDisabledSourceId && conflict.autoDisabledSourceId !== source.id) {
    hintKey = 'sources.detailConflictOtherDisabled';
  }
  return '<div class="source-detail-head">' +
      '<h2 id="source-detail-title">' + esc(t('sources.detailTitleConflict')) + '</h2>' +
      sourceDetailCloseButton() +
    '</div>' +
    '<div class="source-detail-body">' +
      sourceDetailRefHtml('sources.detailCurrentSource', source) +
      '<div class="source-detail-divider" aria-hidden="true"></div>' +
      sourceDetailRefHtml('sources.detailConflictSource', other) +
      '<div class="source-detail-divider" aria-hidden="true"></div>' +
      '<div class="source-detail-metrics">' +
        '<div class="source-detail-metric">' +
          '<span class="source-detail-metric-label">' + esc(t('sources.detailNameOverlap')) + '</span>' +
          '<span class="source-detail-metric-value">' + esc(String(conflict.nameOverlap)) + '%</span>' +
        '</div>' +
        '<div class="source-detail-metric">' +
          '<span class="source-detail-metric-label">' + esc(t('sources.detailVersionOverlap')) + '</span>' +
          '<span class="source-detail-metric-value">' + esc(String(conflict.versionOverlap)) + '%</span>' +
        '</div>' +
      '</div>' +
      '<div class="source-detail-divider" aria-hidden="true"></div>' +
      '<p class="source-detail-hint ' + hintClass + '">' + esc(t(hintKey)) + '</p>' +
    '</div>';
}
function renderSourceDetail() {
  var layer = $('source-detail-layer');
  var dialog = $('source-detail-dialog');
  if (!layer || !dialog) return;
  var detail = ui.sourceDetail;
  if (!detail) {
    layer.hidden = true;
    dialog.innerHTML = '';
    return;
  }
  var source = findRepositorySource(detail.sourceId);
  if (!source) {
    ui.sourceDetail = null;
    layer.hidden = true;
    dialog.innerHTML = '';
    restoreAppInert();
    return;
  }
  var previousFocus = captureFocusKey();
  var conflictInfo = buildConflictMap(data.sourceConflicts)[source.id] || null;
  layer.hidden = false;
  var app = $('app');
  if (app) app.inert = true;
  dialog.innerHTML = conflictInfo ? sourceConflictDetailHtml(source, conflictInfo) : sourceSyncDetailHtml(source, detail);
  var targetKey = detail.focusPending ? 'source-detail-close' : previousFocus;
  detail.focusPending = false;
  var target = targetKey ? dialog.querySelector('[data-focus-key="' + targetKey + '"]') : null;
  if (!target) target = dialog.querySelector('[data-focus-key="source-detail-close"]');
  if (target && typeof target.focus === 'function') target.focus();
  else if (typeof dialog.focus === 'function') dialog.focus();
}
async function loadSourceDetailEntries(id, seq) {
  try {
    var payload = await apiFetch('/api/catalog?source=' + encodeURIComponent(id));
    if (!ui.sourceDetail || ui.sourceDetail.seq !== seq || ui.sourceDetail.sourceId !== id) return false;
    ui.sourceDetail.entries = pickList(payload, ['items', 'catalog', 'list']).map(normalizeEntry).filter(Boolean);
    ui.sourceDetail.entriesCount = ui.sourceDetail.entries.length;
    ui.sourceDetail.loading = false;
    ui.sourceDetail.error = null;
    renderSourceDetail();
    return true;
  } catch (err) {
    if (!ui.sourceDetail || ui.sourceDetail.seq !== seq || ui.sourceDetail.sourceId !== id) return false;
    ui.sourceDetail.loading = false;
    ui.sourceDetail.error = err;
    renderSourceDetail();
    return false;
  }
}
function openSourceDetail(id) {
  if (!id || !findRepositorySource(id)) return null;
  var conflictInfo = buildConflictMap(data.sourceConflicts)[id] || null;
  var previous = ui.sourceDetail;
  var seq = (previous && previous.sourceId === id ? previous.seq : 0) + 1;
  ui.sourceDetail = {
    sourceId: id,
    seq: seq,
    entries: null,
    entriesCount: null,
    loading: !conflictInfo,
    error: null,
    focusPending: true
  };
  renderSources();
  return conflictInfo ? null : loadSourceDetailEntries(id, seq);
}
function reloadOpenSourceDetail(id) {
  var detail = ui.sourceDetail;
  if (!detail || detail.sourceId !== id) return;
  var conflictInfo = buildConflictMap(data.sourceConflicts)[id] || null;
  if (conflictInfo) {
    renderSourceDetail();
    return;
  }
  var seq = detail.seq + 1;
  detail.seq = seq;
  detail.loading = true;
  detail.error = null;
  renderSourceDetail();
  loadSourceDetailEntries(id, seq);
}
function retrySourceDetail() {
  var detail = ui.sourceDetail;
  if (!detail) return null;
  if (buildConflictMap(data.sourceConflicts)[detail.sourceId]) return null;
  var seq = detail.seq + 1;
  detail.seq = seq;
  detail.loading = true;
  detail.error = null;
  renderSourceDetail();
  return loadSourceDetailEntries(detail.sourceId, seq);
}
function closeSourceDetail(options) {
  var detail = ui.sourceDetail;
  if (!detail) return;
  var id = detail.sourceId;
  ui.sourceDetail = null;
  var layer = $('source-detail-layer');
  if (layer) layer.hidden = true;
  var dialog = $('source-detail-dialog');
  if (dialog) dialog.innerHTML = '';
  restoreAppInert();
  if (!options || options.restoreFocus !== false) {
    ui.focusSources = 'source-open-' + id;
    renderSources();
  }
}
function handleSourceDetailKey(event) {
  if (!ui.sourceDetail) return false;
  if (event.key === 'Escape') {
    event.preventDefault();
    closeSourceDetail();
    return true;
  }
  if (event.key !== 'Tab') return false;
  var dialog = $('source-detail-dialog');
  if (!dialog) return true;
  var candidates = dialog.querySelectorAll('button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])');
  var focusables = [];
  for (var i = 0; i < candidates.length; i++) {
    if (typeof candidates[i].getClientRects === 'function' ? candidates[i].getClientRects().length > 0 : true) focusables.push(candidates[i]);
  }
  if (!focusables.length) {
    event.preventDefault();
    if (typeof dialog.focus === 'function') dialog.focus();
    return true;
  }
  var first = focusables[0];
  var last = focusables[focusables.length - 1];
  var active = document.activeElement;
  if (event.shiftKey) {
    if (active === first || !dialog.contains(active)) { event.preventDefault(); last.focus(); }
  } else if (active === last || !dialog.contains(active)) {
    event.preventDefault();
    first.focus();
  }
  return true;
}

function sourceCardHtml(s, conflictInfo, interactive) {
  var busy = ui.sourceBusy[s.id] || '';
  var statusClass = 'pill-success';
  var statusText = t('sources.statusEnabled');
  if (s.error) { statusClass = 'pill-danger'; statusText = t('sources.statusFailed'); }
  else if (!s.enabled) { statusClass = 'pill-muted'; statusText = t('sources.statusDisabled'); }
  var refreshBusy = busy === 'refresh';
  var refreshBtn = '<button type="button" class="btn btn-secondary btn-sm" data-action="source-refresh" data-id="' + esc(s.id) + '" data-focus-key="source-refresh-' + esc(s.id) + '"' + (busy ? ' disabled' : '') + (refreshBusy ? ' aria-busy="true" aria-label="' + esc(t('sources.refreshing')) + '"' + refreshWidthAttr('source-' + s.id) : '') + '>' + (refreshBusy ? ICONS.refresh : esc(t('common.refresh'))) + '</button>';
  var showToggle = !(s.isChild && s.parentEnabled === false);
  var toggleBtn = showToggle ? '<button type="button" class="btn btn-secondary btn-sm" data-action="source-toggle" data-id="' + esc(s.id) + '" data-focus-key="source-toggle-' + esc(s.id) + '"' + (busy ? ' disabled' : '') + '>' + esc(s.enabled ? t('common.disable') : t('common.enable')) + '</button>' : '';
  var deleteBtn = (s.isChild || s.builtin) ? '' : '<button type="button" class="btn btn-danger-outline btn-sm" data-action="source-delete" data-id="' + esc(s.id) + '" data-focus-key="source-delete-' + esc(s.id) + '"' + (busy ? ' disabled' : '') + '>' + esc(t('common.delete')) + '</button>';
  var actions = '<div class="source-actions">' + refreshBtn + toggleBtn + deleteBtn + '</div>';
  var kindBadge = '<span class="pill pill-muted source-kind">' + esc(s.kind === 'list' ? t('sources.kindList') : t('sources.kindIndex')) + '</span>';
  if (s.builtin) kindBadge = '<span class="pill pill-muted source-kind source-builtin">' + esc(t('sources.builtinBadge')) + '</span>' + kindBadge;
  var conflictBadge = '';
  var conflictNote = '';
  if (conflictInfo && conflictInfo.conflict) {
    var conflict = conflictInfo.conflict;
    var other = conflictInfo.other || {};
    var otherName = other.name || other.url || other.id || '—';
    conflictBadge = '<span class="pill pill-warning source-conflict-pill">' + esc(t('sources.conflictBadge')) + '</span>';
    conflictNote = '<div class="source-conflict-note">' + esc(conflictInfo.isAutoDisabled
      ? t('sources.conflictCardAutoDisabled', { name: otherName })
      : t('sources.conflictCardNote', { name: otherName, nameOverlap: conflict.nameOverlap, versionOverlap: conflict.versionOverlap })) + '</div>';
  }
  var authorLine = s.kind === 'list'
    ? esc(t('sources.childCountValue', { count: s.children ? s.children.length : 0 }))
    : (s.author ? esc(t('sources.author', { author: s.author })) : esc(t('sources.authorUnknown')));
  var cardAttrs = interactive
    ? ' class="source-card source-card-interactive" data-action="open-source-detail" data-id="' + esc(s.id) + '"'
    : ' class="source-card"';
  var nameHtml = interactive
    ? '<h3 class="source-name"><button type="button" class="source-name-btn" data-action="open-source-detail" data-id="' + esc(s.id) + '" data-focus-key="source-open-' + esc(s.id) + '" aria-haspopup="dialog" title="' + esc(t('sources.detailOpen')) + '">' + esc(sourceDisplayName(s)) + '</button></h3>'
    : '<h3 class="source-name">' + esc(sourceDisplayName(s)) + '</h3>';
  return '<article' + cardAttrs + '>' +
    '<div class="source-head"><div>' + nameHtml + '<p class="source-author">' + authorLine + '</p></div>' +
    '<div class="source-pills">' + kindBadge + conflictBadge + '<span class="pill ' + statusClass + '">' + esc(statusText) + '</span></div></div>' +
    '<p class="source-url mono">' + esc(s.url || '—') + '</p>' +
    (s.isChild ? '<p class="source-parent">' + esc(t('sources.fromSubscription', { name: s.parentSourceName || '—' })) + '</p>' : '') +
    '<dl class="source-meta"><div><dt>' + esc(t('sources.entryCount')) + '</dt><dd>' + (s.entryCount !== null ? esc(String(s.entryCount)) : '—') + '</dd></div><div><dt>' + esc(t('sources.lastRefreshed')) + '</dt><dd>' + esc(formatDateTime(s.lastFetchedAt)) + '</dd></div></dl>' +
    conflictNote +
    (s.error ? '<div class="source-error"><strong>' + esc(t('sources.fetchFailedStrong')) + '</strong>' + esc(sourceErrorText(s)) + '</div>' : '') +
    actions +
  '</article>';
}
function sourceGroupHtml(group, list, emptyKey, active, conflictMap) {
  var body = list.length
    ? '<div class="source-group-list">' + list.map(function (s) { return sourceCardHtml(s, conflictMap && conflictMap[s.id], group === 'repositories'); }).join('') + '</div>'
    : '<p class="source-group-empty">' + esc(t(emptyKey)) + '</p>';
  return '<section class="source-group" id="sources-pane-' + group + '" role="tabpanel" aria-labelledby="sources-tab-' + group + '" data-source-group="' + group + '"' + (active === group ? '' : ' hidden') + '>' +
    body + '</section>';
}
function sourcesNavHtml(active, subscriptions, repositories) {
  function tabButton(section, labelKey, count) {
    var selected = active === section;
    return '<button type="button" class="settings-nav-item sources-nav-item" role="tab" id="sources-tab-' + section + '" aria-controls="sources-pane-' + section + '" aria-selected="' + (selected ? 'true' : 'false') + '" tabindex="' + (selected ? '0' : '-1') + '" data-action="set-sources-section" data-sources-tab="' + section + '" data-focus-key="sources-section-' + section + '">' +
      '<span>' + esc(t(labelKey)) + '</span>' +
      '<span class="sources-nav-count count-text">' + count + '</span>' +
    '</button>';
  }
  return '<nav class="settings-nav sources-nav" id="sources-nav" role="tablist" aria-label="' + esc(t('sources.navLabel')) + '">' +
    tabButton('subscriptions', 'sources.groupSubscriptions', subscriptions.length) +
    tabButton('repositories', 'sources.groupRepositories', repositories.length) +
  '</nav>';
}
function conflictScore(info) {
  if (!info || !info.conflict) return -1;
  return (info.isAutoDisabled ? 1000 : 0) + (info.conflict.fullDuplicate ? 500 : 0) + info.conflict.nameOverlap;
}
function buildConflictMap(conflicts) {
  var map = {};
  (conflicts || []).forEach(function (c) {
    [{ self: c.sourceA, other: c.sourceB }, { self: c.sourceB, other: c.sourceA }].forEach(function (pair) {
      if (!pair.self || !pair.self.id) return;
      var info = { conflict: c, other: pair.other || {}, isAutoDisabled: c.autoDisabledSourceId === pair.self.id };
      if (conflictScore(info) > conflictScore(map[pair.self.id])) map[pair.self.id] = info;
    });
  });
  return map;
}
function conflictSourceLabel(src) {
  return src.name || src.url || src.id;
}
function sourcesConflictsHtml(conflicts) {
  if (!conflicts || !conflicts.length) return '';
  var items = conflicts.map(function (c) {
    var a = conflictSourceLabel(c.sourceA);
    var b = conflictSourceLabel(c.sourceB);
    var text;
    if (c.fullDuplicate && c.autoDisabledSourceId) {
      var disabledSource = c.autoDisabledSourceId === c.sourceA.id ? c.sourceA : (c.autoDisabledSourceId === c.sourceB.id ? c.sourceB : null);
      var disabledName = disabledSource ? conflictSourceLabel(disabledSource) : c.autoDisabledSourceId;
      text = t('sources.conflictFullAutoDisabled', { a: a, b: b, disabled: disabledName });
    } else if (c.fullDuplicate) {
      text = t('sources.conflictFullWarning', { a: a, b: b });
    } else {
      text = t('sources.conflictWarning');
    }
    return '<li class="source-conflict-item" data-conflict-id="' + esc(c.id) + '">' +
      '<p class="source-conflict-pair">' + esc(t('sources.conflictPair', { a: a, b: b })) + '</p>' +
      '<p class="source-conflict-metrics">' + esc(t('sources.conflictMetrics', { name: c.nameOverlap, version: c.versionOverlap })) + '</p>' +
      '<p class="source-conflict-text">' + esc(text) + '</p>' +
    '</li>';
  }).join('');
  return '<div class="source-conflicts" id="sources-conflicts" role="alert">' +
    '<p class="source-conflicts-title">' + esc(t('sources.conflictsTitle')) + '</p>' +
    '<ul class="source-conflicts-list">' + items + '</ul>' +
  '</div>';
}
function renderSources() {
  var listEl = $('sources-list');
  var stateEl = $('sources-state');
  if (!listEl || !stateEl) return;
  if (!data.sourcesLoaded) {
    stateEl.hidden = false;
    stateEl.innerHTML = loadingHtml(t('sources.loading'));
    listEl.hidden = true;
    listEl.innerHTML = '';
    return;
  }
  var items = data.sources;
  if (!items.length) {
    if (data.sourcesError) {
      stateEl.innerHTML = '<div class="state-box state-error">' + stateIcon('error') + '<h3>' + esc(t('sources.loadFailedTitle')) + '</h3><p>' + esc(errorText(data.sourcesError)) + '</p><button type="button" class="btn btn-secondary" data-action="retry-sources">' + esc(t('common.retry')) + '</button></div>';
    } else {
      stateEl.innerHTML = '<div class="state-box">' + stateIcon('source') + '<h3>' + esc(t('sources.emptyTitle')) + '</h3><p>' + esc(t('sources.emptyBody')) + '</p></div>';
    }
    stateEl.hidden = false;
    listEl.hidden = true;
    listEl.innerHTML = '';
    renderSourceDetail();
    return;
  }
  stateEl.hidden = true;
  stateEl.innerHTML = '';
  listEl.hidden = false;
  var key = ui.sourceDetail ? null : (ui.focusSources || captureFocusKey());
  ui.focusSources = null;
  var active = normalizeSourcesSection(ui.sourcesSection);
  ui.sourcesSection = active;
  var subscriptions = items.filter(function (s) { return s.kind === 'list'; });
  var repositories = flattenRepositorySources(items);
  var conflictMap = buildConflictMap(data.sourceConflicts);
  listEl.innerHTML = sourcesNavHtml(active, subscriptions, repositories) +
    sourcesConflictsHtml(data.sourceConflicts) +
    sourceGroupHtml('subscriptions', subscriptions, 'sources.groupEmptySubscriptions', active, conflictMap) +
    sourceGroupHtml('repositories', repositories, 'sources.groupEmptyRepositories', active, conflictMap);
  if (key && !restoreFocusKey(listEl, key)) {
    listEl.tabIndex = -1;
    listEl.focus();
  }
  renderSourceDetail();
}
function findSourceForAction(id) {
  for (var i = 0; i < data.sources.length; i++) {
    var s = data.sources[i];
    if (s.id === id) return s;
    if (s.kind !== 'list' || !s.children) continue;
    for (var j = 0; j < s.children.length; j++) {
      var c = s.children[j];
      if (c.id !== id) continue;
      return {
        id: c.id,
        url: c.repoUrl,
        repoUrl: c.repoUrl,
        kind: 'index',
        name: c.name || c.repoUrl,
        enabled: s.enabled && c.enabled !== false,
        ownEnabled: c.enabled !== false,
        parentEnabled: s.enabled,
        conflictDisabled: c.conflictDisabled === true,
        error: c.error,
        errorCode: c.errorCode || '',
        entryCount: c.entryCount,
        lastFetchedAt: c.lastFetchedAt,
        isChild: true,
        parentSourceId: s.id,
        parentSourceName: s.name || s.url
      };
    }
  }
  return null;
}
async function refreshSource(id, button) {
  if (ui.sourceBusy[id]) return;
  var src = findSourceForAction(id);
  if (!src) return;
  lockRefreshWidth('source-' + id, button);
  ui.sourceBusy[id] = 'refresh';
  ui.focusSources = 'source-refresh-' + id;
  renderSources();
  try {
    var payload = await apiFetch('/api/sources/' + encodeURIComponent(id) + '/refresh', { method: 'POST' });
    var raw = unwrap(payload);
    var single = raw && raw.source && typeof raw.source === 'object' ? raw.source : raw;
    var norm = single && typeof single === 'object' ? normalizeSource(single) : null;
    delete ui.sourceBusy[id];
    if (norm && norm.error) {
      var normName = norm.name ? norm.name : sourceDisplayName(src);
      setStatus('status.sourceRefreshFailed', { name: normName, error: errVar(sourceErrorDescriptor(norm)) }, 'warning');
    } else {
      setStatus('status.sourceRefreshed', { name: sourceDisplayName(src) }, 'success');
    }
  } catch (err) {
    delete ui.sourceBusy[id];
    setStatus('status.sourceRefreshError', { name: sourceDisplayName(src), error: errVar(err) }, 'error');
  }
  clearRefreshWidth('source-' + id);
  ui.focusSources = 'source-refresh-' + id;
  await loadSources();
  reloadOpenSourceDetail(id);
  await loadCatalog();
  await loadInstalled();
}
async function toggleSource(id) {
  if (ui.sourceBusy[id]) return;
  var src = findSourceForAction(id);
  if (!src) return;
  var next = !src.enabled;
  ui.sourceBusy[id] = 'toggle';
  ui.focusSources = 'source-toggle-' + id;
  renderSources();
  try {
    await apiFetch('/api/sources/' + encodeURIComponent(id) + '/enable', { method: 'POST', body: { enabled: next } });
    delete ui.sourceBusy[id];
    setStatus(next ? 'status.sourceEnabled' : 'status.sourceDisabled', { name: sourceDisplayName(src) }, 'success');
    ui.focusSources = 'source-toggle-' + id;
    await loadSources();
    reloadOpenSourceDetail(id);
    await loadCatalog();
  } catch (err) {
    delete ui.sourceBusy[id];
    setStatus(next ? 'status.sourceEnableFailed' : 'status.sourceDisableFailed', { error: errVar(err) }, 'error');
    ui.focusSources = 'source-toggle-' + id;
    renderSources();
    if (err && err.network) reportFailure('sources', err);
  }
}
async function deleteSource(id) {
  if (ui.sourceBusy[id]) return;
  var src = sourceById(id);
  if (!src) return;
  ui.sourceBusy[id] = 'delete';
  renderSources();
  renderConfirmDialog();
  try {
    await apiFetch('/api/sources/' + encodeURIComponent(id), { method: 'DELETE' });
    delete ui.sourceBusy[id];
    ui.pendingDeleteId = null;
    renderConfirmDialog();
    ui.focusSources = 'source-cancel-' + id;
    setStatus('status.sourceDeleted', { name: sourceDisplayName(src) }, 'success');
    await loadSources();
    await loadCatalog();
  } catch (err) {
    delete ui.sourceBusy[id];
    ui.pendingDeleteId = null;
    renderConfirmDialog();
    setStatus('status.sourceDeleteFailed', { error: errVar(err) }, 'error');
    renderSources();
    if (err && err.network) reportFailure('sources', err);
  }
}
function setAddError(err) {
  var input = $('source-url');
  var errEl = $('source-url-error');
  ui.addError = err || null;
  errEl.textContent = err ? errorText(err) : '';
  errEl.hidden = !err;
  if (err) {
    input.setAttribute('aria-invalid', 'true');
    input.classList.add('invalid');
  } else {
    input.removeAttribute('aria-invalid');
    input.classList.remove('invalid');
  }
}
function updateAddButton() {
  var btn = $('add-source-btn');
  if (!btn) return;
  btn.disabled = ui.addBusy;
  btn.textContent = ui.addBusy ? t('sources.adding') : t('sources.addButton');
}
async function handleAddSource(event) {
  event.preventDefault();
  if (ui.addBusy) return;
  var input = $('source-url');
  var url = input.value.trim();
  setAddError('');
  if (!url) {
    setAddError({ code: 'EMPTY_SOURCE_URL' });
    input.focus();
    return;
  }
  var finalUrl = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(url) ? url : (SCHEME_PREFIX + url.replace(/^\/+/, ''));
  ui.addBusy = true;
  updateAddButton();
  try {
    var payload = await apiFetch('/api/sources', { method: 'POST', body: { url: finalUrl } });
    var raw = unwrap(payload);
    var singleRaw = raw && raw.source && typeof raw.source === 'object' ? raw.source : raw;
    var norm = singleRaw && typeof singleRaw === 'object' ? normalizeSource(singleRaw) : null;
    input.value = '';
    ui.addBusy = false;
    updateAddButton();
    if (norm) ui.sourcesSection = norm.kind === 'list' ? 'subscriptions' : 'repositories';
    if (norm && norm.conflictDisabled === true) {
      setStatus('status.sourceAddedConflictDisabled', { name: sourceDisplayName(norm) }, 'warning');
    } else if (norm && norm.error) {
      setStatus('status.sourceAddedFetchFailed', { name: sourceDisplayName(norm), error: errVar(sourceErrorDescriptor(norm)) }, 'warning');
    } else if (norm && norm.name) {
      setStatus('status.sourceAddedWithName', { name: norm.name }, 'success');
    } else {
      setStatus('status.sourceAdded', {}, 'success');
    }
    await loadSources();
    await loadCatalog();
  } catch (err) {
    ui.addBusy = false;
    updateAddButton();
    setAddError(err);
    setStatus('status.addSourceFailed', { error: errVar(err) }, 'error');
    if (err && err.network) reportFailure('sources', err);
    input.focus();
  }
}

export { loadSources, renderSources, setSourcesSection, refreshSource, toggleSource, deleteSource, setAddError, updateAddButton, handleAddSource, openSourceDetail, closeSourceDetail, retrySourceDetail, handleSourceDetailKey, githubRepoSlug };
