import { state, data, env, runtime, saveViewNow, saveViewSoon, updateCache, ui } from '../state.js';
import { $, esc, iconHtml, loadingHtml, skeletonHtml, stateBoxHtml, captureFocusKey, restoreFocusKey } from '../dom.js';
import { t, errorText, sourceDisplayName, sourceErrorText } from '../i18n/index.js';
import { apiFetch, queuedFetch, validateCatalogResponse } from '../api.js';
import { normalizeEntry, enrichEntry, filterCatalog, flattenRepositorySources } from '../models.js';
import { reportFailure, clearFailure } from '../feedback.js';
import { syncPicker, focusPickerTrigger } from '../picker.js';

async function fetchCatalogRaw(params, options) {
  var opts = options || {};
  var qs = params.toString();
  var payload = await queuedFetch('/api/catalog' + (qs ? '?' + qs : ''), { queue: 'catalog', signal: opts.signal || null });
  var validated = validateCatalogResponse(payload);
  return {
    list: validated.items.map(normalizeEntry).filter(Boolean),
    meta: {
      sourceRevision: validated.sourceRevision,
      snapshotRevision: validated.snapshotRevision,
      fromCache: validated.fromCache,
      staleWarning: validated.staleWarning
    }
  };
}
var catalogController = null;
function abortCatalogRequest() {
  if (!catalogController) return;
  try { catalogController.abort(); } catch (e) {}
  catalogController = null;
}

async function loadCatalog() {
  var seq = ++runtime.catalogSeq;
  abortCatalogRequest();
  var controller = typeof AbortController === 'function' ? new AbortController() : null;
  catalogController = controller;
  var signal = controller ? controller.signal : null;
  var filter = { q: state.q, category: state.category, source: state.source, permission: state.permission };
  var params = new URLSearchParams();
  if (filter.q.trim()) params.set('q', filter.q.trim());
  if (filter.category) params.set('category', filter.category);
  if (filter.source) params.set('source', filter.source);
  // The default permission view adds no parameters, so the catalog stays free of permission fields.
  if (filter.permission && filter.permission !== 'all') {
    params.set('permission', filter.permission);
    params.set('withPermissions', '1');
  }
  var hasFilter = !!params.toString();
  // First-screen loads refresh stale sources; filtered/offline reads only use the cache snapshot.
  params.set('mode', hasFilter ? 'cacheOnly' : 'sync');
  data.catalogFetching = true;
  if (!data.catalogLoaded) renderMarket();
  else renderMarketCount();
  var metaPromise = null;
  try {
    if (hasFilter) {
      metaPromise = fetchCatalogRaw(new URLSearchParams('mode=cacheOnly'), { signal: signal }).then(function (res) {
        data.catalogAll = res.list;
        updateCache({ catalogAll: res.list });
        if (seq === runtime.catalogSeq) renderCategoryOptions();
      }).catch(function () { return null; });
    }
    var fetched = await fetchCatalogRaw(params, { signal: signal });
    if (seq !== runtime.catalogSeq) return false;
    data.catalog = fetched.list;
    data.catalogMeta = fetched.meta;
    if (!hasFilter) {
      data.catalogAll = fetched.list;
      updateCache({ catalogAll: fetched.list });
    }
    data.catalogLoaded = true;
    data.catalogError = null;
    data.catalogOffline = false;
    clearFailure('catalog');
    return true;
  } catch (err) {
    if (seq !== runtime.catalogSeq) return false;
    if (err && err.aborted) return false;
    reportFailure('catalog', err);
    var base = Array.isArray(data.catalogAll) ? data.catalogAll : (data.cache && Array.isArray(data.cache.catalogAll) ? data.cache.catalogAll : null);
    if (base) {
      var normalizedBase = base.map(normalizeEntry).filter(Boolean);
      data.catalogAll = normalizedBase;
      data.catalog = hasFilter ? filterCatalog(normalizedBase, filter) : normalizedBase.slice();
      data.catalogOffline = true;
      data.catalogError = null;
      data.catalogLoaded = true;
    } else if (!data.catalogLoaded) {
      data.catalogLoaded = true;
      data.catalogOffline = false;
      data.catalogError = err;
      data.catalog = [];
    } else {
      data.catalogOffline = true;
    }
    return false;
  } finally {
    if (seq === runtime.catalogSeq) {
      data.catalogFetching = false;
      renderCategoryOptions();
      renderMarket();
    }
    if (metaPromise) {
      try { await metaPromise; } catch (e) {}
      if (seq === runtime.catalogSeq) renderCategoryOptions();
    }
  }
}

function renderPermissionOptions() {
  var options = [
    { value: 'all', label: t('market.allPermissions') },
    { value: 'has', label: t('market.permissionHas') },
    { value: 'zero', label: t('market.permissionZero') },
    { value: 'unknown', label: t('market.permissionUnknown') }
  ];
  syncPicker({ pickerId: 'market-permission', options: options, value: state.permission, open: ui.openPicker === 'market-permission', ariaLabel: t('market.filterPermission') });
}
function renderCategoryOptions() {
  var base = Array.isArray(data.catalogAll) ? data.catalogAll : data.catalog;
  var set = {};
  base.forEach(function (e) {
    (e.categories || []).forEach(function (c) { if (typeof c === 'string' && c) set[c] = true; });
  });
  if (state.category) set[state.category] = true;
  var list = Object.keys(set).sort(function (a, b) { return a.localeCompare(b, env.currentLang === 'zh' ? 'zh-CN' : 'en-US'); });
  var options = [{ value: '', label: t('market.allCategories') }].concat(list.map(function (c) { return { value: c, label: c }; }));
  syncPicker({ pickerId: 'market-category', options: options, value: state.category, open: ui.openPicker === 'market-category', ariaLabel: t('market.filterCategory') });
}
function pruneSourceFilter(repositories) {
  if (!state.source || !data.sourcesLoaded) return false;
  var valid = repositories.some(function (s) { return s.id === state.source; });
  if (valid) return false;
  state.source = '';
  saveViewNow();
  return true;
}
function renderSourceOptions() {
  var repositories = flattenRepositorySources(data.sources);
  var pruned = pruneSourceFilter(repositories);
  var seen = {};
  var options = [{ value: '', label: t('market.allSources') }];
  repositories.forEach(function (s) {
    if (s.id && !seen[s.id]) {
      seen[s.id] = true;
      options.push({ value: s.id, label: sourceDisplayName(s) });
    }
  });
  syncPicker({ pickerId: 'market-source', options: options, value: state.source, open: ui.openPicker === 'market-source', ariaLabel: t('market.filterSource') });
  return pruned;
}
function applyCategoryFilter(value) {
  state.category = typeof value === 'string' ? value : '';
  saveViewNow();
  renderCategoryOptions();
  loadCatalog();
  focusPickerTrigger('market-category');
}
function applyPermissionFilter(value) {
  state.permission = ['all', 'has', 'zero', 'unknown'].indexOf(value) !== -1 ? value : 'all';
  saveViewNow();
  renderPermissionOptions();
  loadCatalog();
  focusPickerTrigger('market-permission');
}
function applySourceFilter(value) {
  state.source = typeof value === 'string' ? value : '';
  saveViewNow();
  renderSourceOptions();
  loadCatalog();
  focusPickerTrigger('market-source');
}
function renderMarketCount() {
  var countEl = $('market-count');
  if (!countEl) return;
  var hasFilter = !!(state.q.trim() || state.category || state.source || (state.permission && state.permission !== 'all'));
  countEl.textContent = (hasFilter ? t('market.countFiltered', { count: data.catalog.length }) : t('market.countAll', { count: data.catalog.length })) + (data.catalogFetching ? t('market.updating') : '') + (data.catalogOffline ? t('market.offlineCache') : '');
}
// Three-state permission pill: unknown, none, or a count coloured by the highest risk.
function permissionBadgeHtml(entry) {
  if (entry.permissionsAudit === undefined && !entry.permissionsFrom) return '';
  var audit = entry.permissionsAudit;
  if (!audit || audit.permissionsKnown !== true) {
    return '<span class="pill pill-muted perm-pill">' + esc(t('market.permissionUnknownBadge')) + '</span>';
  }
  var perms = Array.isArray(audit.permissions) ? audit.permissions : [];
  if (perms.length === 0) {
    return '<span class="pill pill-success perm-pill">' + esc(t('market.permissionNoneBadge')) + '</span>';
  }
  var rank = { high: 3, medium: 2, low: 1 };
  var highest = 'low';
  perms.forEach(function (p) {
    var risk = p && typeof p.risk === 'string' ? p.risk : 'medium';
    if ((rank[risk] || 0) > (rank[highest] || 0)) highest = risk;
  });
  var cls = highest === 'high' ? 'pill-danger' : (highest === 'medium' ? 'pill-warning' : 'pill-muted');
  var count = perms.length;
  var key = count === 1 ? 'market.permissionCountBadge' : 'market.permissionCountBadgePlural';
  var ids = perms.map(function (p) { return p && typeof p.id === 'string' ? p.id : ''; }).filter(Boolean).join(', ');
  return '<span class="pill ' + cls + ' perm-pill"' + (ids ? ' title="' + esc(ids) + '"' : '') + '>' + esc(t(key, { count: count })) + '</span>';
}
function pluginCardHtml(entry) {
  var label = entry.displayName || entry.name;
  var sourceName = entry.sourceName || t('common.unknownSource');
  var ver = entry.latestVersion || (entry.versions && entry.versions[0]) || '';
  var badges = '';
  if (ver) badges += '<span class="pill pill-muted card-version">v' + esc(ver) + '</span>';
  if (entry.installedVersion) {
    // The version pill already shows the latest version, so status pills never repeat it.
    if (ver && entry.installedVersion === ver) {
      badges += '<span class="pill pill-success">' + esc(t('market.installedBadge')) + '</span>';
    } else {
      badges += '<span class="pill pill-success">' + esc(t('market.installedVersionBadge', { version: entry.installedVersion })) + '</span>';
      if (ver) badges += '<span class="pill pill-warning">' + esc(t('market.updateBadge')) + '</span>';
    }
  }
  badges += permissionBadgeHtml(entry);
  var cats = (entry.categories || []).slice(0, 3).map(function (c) { return '<span class="chip">' + esc(c) + '</span>'; }).join('');
  var more = (entry.categories || []).length > 3 ? '<span class="chip">+' + ((entry.categories || []).length - 3) + '</span>' : '';
  return '<article class="plugin-card">' +
    '<button type="button" class="card-hit" data-action="open-detail" data-source-id="' + esc(entry.sourceId) + '" data-name="' + esc(entry.name) + '" data-focus-key="card-' + esc(entry.sourceId) + '/' + esc(entry.name) + '" aria-label="' + esc(t('market.viewDetails', { name: label })) + '"></button>' +
    '<div class="card-top">' + iconHtml(entry.iconUrl, label, entry.darkIconUrl) +
      '<div class="card-heading"><h3 class="card-title">' + esc(label) + '</h3><p class="card-id mono">' + esc(entry.name) + '</p></div>' +
    '</div>' +
    '<p class="card-desc">' + esc(entry.description || t('common.noDescription')) + '</p>' +
    '<div class="card-tags">' + (cats || more ? cats + more : '') + '</div>' +
    '<div class="card-foot"><span class="card-source" title="' + esc(t('common.sourceLabel')) + '">' + esc(sourceName) + '</span><span class="card-badges">' + badges + '</span></div>' +
  '</article>';
}
function renderMarket() {
  var stateEl = $('market-state');
  var gridEl = $('market-grid');
  var warnEl = $('market-sources-warning');
  if (!stateEl || !gridEl || !warnEl) return;
  if (!data.catalogLoaded && data.catalogFetching) {
    stateEl.innerHTML = loadingHtml(t('market.loading')) + skeletonHtml();
    stateEl.hidden = false;
    gridEl.innerHTML = '';
    gridEl.hidden = true;
    $('market-count').textContent = '';
    warnEl.hidden = true;
    return;
  }
  var entries = data.catalog.map(enrichEntry);
  var repositories = flattenRepositorySources(data.sources);
  var failed = repositories.filter(function (s) { return !!s.error; });
  var warn = '';
  if (failed.length) {
    warn = '<p class="warn-title">' + esc(t('market.warnTitle')) + '</p><ul class="warn-list">' + failed.map(function (s) {
      return '<li>' + t('market.sourceFailedItem', { name: esc(sourceDisplayName(s)), error: esc(sourceErrorText(s)) }) + '</li>';
    }).join('') + '</ul>';
  }
  if (data.catalogOffline) warn += '<p class="warn-line">' + esc(t('market.offlineWarn')) + '</p>';
  var meta = data.catalogMeta && typeof data.catalogMeta === 'object' ? data.catalogMeta : {};
  if (!data.catalogOffline && meta.staleWarning === 'remote_fetch_failed') warn += '<p class="warn-line">' + esc(t('market.staleRemote')) + '</p>';
  else if (!data.catalogOffline && meta.staleWarning === 'cache_expired') warn += '<p class="warn-line">' + esc(t('market.staleExpired')) + '</p>';
  warnEl.innerHTML = warn;
  warnEl.hidden = !warn;
  renderMarketCount();
  var hasFilter = !!(state.q.trim() || state.category || state.source || (state.permission && state.permission !== 'all'));
  if (entries.length) {
    stateEl.hidden = true;
    stateEl.innerHTML = '';
    gridEl.hidden = false;
    var focusKey = captureFocusKey();
    gridEl.innerHTML = entries.map(pluginCardHtml).join('');
    gridEl.setAttribute('aria-busy', data.catalogFetching ? 'true' : 'false');
    if (focusKey) restoreFocusKey(gridEl, focusKey);
    return;
  }
  gridEl.innerHTML = '';
  gridEl.hidden = true;
  gridEl.setAttribute('aria-busy', 'false');
  if (data.catalogError) {
    stateEl.innerHTML = stateBoxHtml({
      error: true,
      icon: 'error',
      title: t('market.loadFailedTitle'),
      body: errorText(data.catalogError),
      action: { action: 'retry-market', label: t('common.retry') }
    });
  } else if (hasFilter) {
    stateEl.innerHTML = stateBoxHtml({
      icon: 'search',
      title: t('market.emptyFilteredTitle'),
      body: t('market.emptyFilteredBody'),
      action: { action: 'clear-filters', label: t('market.clearFilters') }
    });
  } else if (!repositories.length && data.sourcesLoaded) {
    stateEl.innerHTML = stateBoxHtml({
      icon: 'source',
      title: t('market.noSourcesTitle'),
      body: t('market.noSourcesBody'),
      action: { action: 'go-sources', label: t('market.goAddSource'), variant: 'btn-primary' }
    });
  } else {
    stateEl.innerHTML = stateBoxHtml({
      icon: 'empty',
      title: t('market.emptyTitle'),
      body: t('market.emptyBody'),
      action: { action: 'go-sources', label: t('market.manageSources') }
    });
  }
  stateEl.hidden = false;
}

function clearFilters() {
  state.q = '';
  state.category = '';
  state.source = '';
  state.permission = 'all';
  var search = $('market-search');
  if (search) search.value = '';
  renderCategoryOptions();
  renderSourceOptions();
  renderPermissionOptions();
  saveViewNow();
  loadCatalog();
}

export { loadCatalog, renderMarket, renderMarketCount, renderCategoryOptions, renderSourceOptions, renderPermissionOptions, applyCategoryFilter, applySourceFilter, applyPermissionFilter, clearFilters };
