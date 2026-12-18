import { state, data, env, runtime, saveViewNow, saveViewSoon, updateCache } from '../state.js';
import { $, esc, iconHtml, loadingHtml, skeletonHtml, stateIcon, captureFocusKey, restoreFocusKey } from '../dom.js';
import { t, errorText, sourceDisplayName, sourceErrorText } from '../i18n/index.js';
import { apiFetch, pickList, unwrap, makeError } from '../api.js';
import { normalizeEntry, enrichEntry, filterCatalog, flattenRepositorySources } from '../models.js';
import { reportFailure, clearFailure } from '../feedback.js';

async function fetchCatalogRaw(params) {
  var qs = params.toString();
  var payload = await apiFetch('/api/catalog' + (qs ? '?' + qs : ''));
  var value = unwrap(payload);
  var listKeys = ['items', 'catalog', 'plugins', 'entries', 'results'];
  var looksValid = Array.isArray(value) || (value && typeof value === 'object' && listKeys.some(function (k) { return Array.isArray(value[k]); }));
  if (!looksValid) throw makeError('INVALID_RESPONSE', t('errors.INVALID_RESPONSE'), 0, payload);
  var rawList = pickList(payload, listKeys);
  return rawList.map(normalizeEntry).filter(Boolean);
}

async function loadCatalog() {
  var seq = ++runtime.catalogSeq;
  var filter = { q: state.q, category: state.category, source: state.source };
  var params = new URLSearchParams();
  if (filter.q.trim()) params.set('q', filter.q.trim());
  if (filter.category) params.set('category', filter.category);
  if (filter.source) params.set('source', filter.source);
  var hasFilter = !!params.toString();
  data.catalogFetching = true;
  if (!data.catalogLoaded) renderMarket();
  else renderMarketCount();
  var metaPromise = null;
  try {
    if (hasFilter) {
      metaPromise = fetchCatalogRaw(new URLSearchParams()).then(function (list) {
        data.catalogAll = list;
        updateCache({ catalogAll: list });
        if (seq === runtime.catalogSeq) renderCategoryOptions();
      }).catch(function () { return null; });
    }
    var list = await fetchCatalogRaw(params);
    if (seq !== runtime.catalogSeq) return false;
    data.catalog = list;
    if (!hasFilter) {
      data.catalogAll = list;
      updateCache({ catalogAll: list });
    }
    data.catalogLoaded = true;
    data.catalogError = null;
    data.catalogOffline = false;
    clearFailure('catalog');
    return true;
  } catch (err) {
    if (seq !== runtime.catalogSeq) return false;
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

function renderCategoryOptions() {
  var select = $('market-category');
  if (!select) return;
  var base = Array.isArray(data.catalogAll) ? data.catalogAll : data.catalog;
  var set = {};
  base.forEach(function (e) {
    (e.categories || []).forEach(function (c) { if (typeof c === 'string' && c) set[c] = true; });
  });
  if (state.category) set[state.category] = true;
  var list = Object.keys(set).sort(function (a, b) { return a.localeCompare(b, env.currentLang === 'zh' ? 'zh-CN' : 'en-US'); });
  var sig = env.currentLang + '|' + list.join('|');
  if (select.getAttribute('data-sig') !== sig) {
    select.innerHTML = '<option value="">' + esc(t('market.allCategories')) + '</option>' + list.map(function (c) {
      return '<option value="' + esc(c) + '">' + esc(c) + '</option>';
    }).join('');
    select.setAttribute('data-sig', sig);
  }
  select.value = state.category;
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
  var select = $('market-source');
  if (!select) return false;
  var repositories = flattenRepositorySources(data.sources);
  var pruned = pruneSourceFilter(repositories);
  var seen = {};
  var options = '<option value="">' + esc(t('market.allSources')) + '</option>';
  repositories.forEach(function (s) {
    if (s.id && !seen[s.id]) {
      seen[s.id] = true;
      options += '<option value="' + esc(s.id) + '">' + esc(sourceDisplayName(s)) + '</option>';
    }
  });
  var sig = env.currentLang + '|' + options;
  if (select.getAttribute('data-sig') !== sig) {
    select.innerHTML = options;
    select.setAttribute('data-sig', sig);
  }
  select.value = state.source;
  return pruned;
}
function renderMarketCount() {
  var countEl = $('market-count');
  if (!countEl) return;
  var hasFilter = !!(state.q.trim() || state.category || state.source);
  countEl.textContent = (hasFilter ? t('market.countFiltered', { count: data.catalog.length }) : t('market.countAll', { count: data.catalog.length })) + (data.catalogFetching ? t('market.updating') : '') + (data.catalogOffline ? t('market.offlineCache') : '');
}
function pluginCardHtml(entry) {
  var label = entry.displayName || entry.name;
  var sourceName = entry.sourceName || t('common.unknownSource');
  var ver = entry.latestVersion || (entry.versions && entry.versions[0]) || '';
  var badges = '';
  if (entry.installedVersion) {
    badges += '<span class="pill pill-success">' + esc(t('market.installedBadge', { version: entry.installedVersion })) + '</span>';
    if (ver && entry.installedVersion !== ver) badges += '<span class="pill pill-warning">' + esc(t('market.updateBadge', { version: ver })) + '</span>';
  }
  var cats = (entry.categories || []).slice(0, 3).map(function (c) { return '<span class="chip">' + esc(c) + '</span>'; }).join('');
  var more = (entry.categories || []).length > 3 ? '<span class="chip">+' + ((entry.categories || []).length - 3) + '</span>' : '';
  return '<article class="plugin-card">' +
    '<button type="button" class="card-hit" data-action="open-detail" data-source-id="' + esc(entry.sourceId) + '" data-name="' + esc(entry.name) + '" data-focus-key="card-' + esc(entry.sourceId) + '/' + esc(entry.name) + '" aria-label="' + esc(t('market.viewDetails', { name: label })) + '"></button>' +
    '<div class="card-top">' + iconHtml(entry.iconUrl, label, entry.darkIconUrl) +
      '<div class="card-heading"><h3 class="card-title">' + esc(label) + '</h3><p class="card-id mono">' + esc(entry.name) + '</p></div>' +
      (ver ? '<span class="pill pill-muted card-version">v' + esc(ver) + '</span>' : '') +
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
  warnEl.innerHTML = warn;
  warnEl.hidden = !warn;
  renderMarketCount();
  var hasFilter = !!(state.q.trim() || state.category || state.source);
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
    stateEl.innerHTML = '<div class="state-box state-error">' + stateIcon('error') + '<h3>' + esc(t('market.loadFailedTitle')) + '</h3><p>' + esc(errorText(data.catalogError)) + '</p><button type="button" class="btn btn-secondary" data-action="retry-market">' + esc(t('common.retry')) + '</button></div>';
  } else if (hasFilter) {
    stateEl.innerHTML = '<div class="state-box">' + stateIcon('search') + '<h3>' + esc(t('market.emptyFilteredTitle')) + '</h3><p>' + esc(t('market.emptyFilteredBody')) + '</p><button type="button" class="btn btn-secondary" data-action="clear-filters">' + esc(t('market.clearFilters')) + '</button></div>';
  } else if (!repositories.length && data.sourcesLoaded) {
    stateEl.innerHTML = '<div class="state-box">' + stateIcon('source') + '<h3>' + esc(t('market.noSourcesTitle')) + '</h3><p>' + esc(t('market.noSourcesBody')) + '</p><button type="button" class="btn btn-primary" data-action="go-sources">' + esc(t('market.goAddSource')) + '</button></div>';
  } else {
    stateEl.innerHTML = '<div class="state-box">' + stateIcon('empty') + '<h3>' + esc(t('market.emptyTitle')) + '</h3><p>' + esc(t('market.emptyBody')) + '</p><button type="button" class="btn btn-secondary" data-action="go-sources">' + esc(t('market.manageSources')) + '</button></div>';
  }
  stateEl.hidden = false;
}

function clearFilters() {
  state.q = '';
  state.category = '';
  state.source = '';
  $('market-search').value = '';
  $('market-category').value = '';
  $('market-source').value = '';
  saveViewNow();
  loadCatalog();
}

export { loadCatalog, renderMarket, renderMarketCount, renderCategoryOptions, renderSourceOptions, clearFilters };
