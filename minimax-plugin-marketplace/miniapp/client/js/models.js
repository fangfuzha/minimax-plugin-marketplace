import { data, firstText, compareSemver } from './state.js';
import { unwrap } from './api.js';

function normalizeChildSource(raw) {
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !raw.id) return null;
  return {
    id: raw.id,
    repoUrl: typeof raw.repoUrl === 'string' ? raw.repoUrl : '',
    name: firstText(raw.name, raw.repoUrl, ''),
    author: firstText(raw.author, ''),
    homepage: firstText(raw.homepage, ''),
    description: typeof raw.description === 'string' ? raw.description : '',
    error: raw.error !== undefined ? raw.error : null,
    errorCode: typeof raw.errorCode === 'string' ? raw.errorCode : '',
    entryCount: typeof raw.entryCount === 'number' ? raw.entryCount : null,
    lastFetchedAt: raw.lastFetchedAt !== undefined ? raw.lastFetchedAt : null,
    enabled: raw.enabled !== false,
    conflictDisabled: raw.conflictDisabled === true
  };
}
function normalizeSource(raw) {
  if (!raw || typeof raw !== 'object') return null;
  var info = raw.sourceInfo && typeof raw.sourceInfo === 'object' ? raw.sourceInfo : {};
  var id = raw.id !== undefined && raw.id !== null ? raw.id : (raw.sourceId !== undefined && raw.sourceId !== null ? raw.sourceId : '');
  if (id === '') return null;
  var entryCount = null;
  if (typeof raw.entryCount === 'number') entryCount = raw.entryCount;
  else if (typeof raw.count === 'number') entryCount = raw.count;
  var kind = raw.kind === 'list' ? 'list' : 'index';
  var children = [];
  if (kind === 'list' && Array.isArray(raw.children)) {
    children = raw.children.map(normalizeChildSource).filter(Boolean);
  }
  return {
    id: String(id),
    url: typeof raw.url === 'string' ? raw.url : '',
    kind: kind,
    builtin: raw.builtin === true,
    name: firstText(info.name, raw.name, ''),
    author: firstText(info.author, raw.author, ''),
    enabled: raw.enabled !== false,
    conflictDisabled: raw.conflictDisabled === true,
    lastFetchedAt: raw.lastFetchedAt !== undefined ? raw.lastFetchedAt : null,
    error: raw.error !== undefined ? raw.error : null,
    errorCode: typeof raw.errorCode === 'string' ? raw.errorCode : '',
    entryCount: entryCount,
    childCount: typeof raw.childCount === 'number' ? raw.childCount : (kind === 'list' ? children.length : null),
    children: children
  };
}
function normalizeConflictSource(raw) {
  if (!raw || typeof raw !== 'object') return null;
  var id = typeof raw.id === 'string' && raw.id ? raw.id : '';
  if (!id) return null;
  return {
    id: id,
    name: firstText(raw.name, ''),
    url: typeof raw.url === 'string' ? raw.url : '',
    kind: raw.kind === 'list' ? 'list' : raw.kind === 'child' ? 'child' : 'source',
    enabled: raw.enabled !== false,
    conflictDisabled: raw.conflictDisabled === true,
    parentSourceId: raw.parentSourceId !== undefined && raw.parentSourceId !== null ? String(raw.parentSourceId) : null,
    parentSourceName: typeof raw.parentSourceName === 'string' && raw.parentSourceName ? raw.parentSourceName : null,
    parentBuiltin: raw.parentBuiltin === true,
    author: typeof raw.author === 'string' && raw.author ? raw.author : null,
    homepage: typeof raw.homepage === 'string' && raw.homepage ? raw.homepage : null
  };
}
function overlapPercent(raw) {
  var n = typeof raw === 'number' ? raw : Number(raw);
  if (!isFinite(n) || n < 0) return 0;
  return n > 100 ? 100 : Math.floor(n);
}
function countValue(raw) {
  var n = typeof raw === 'number' ? raw : Number(raw);
  if (!isFinite(n) || n < 0) return 0;
  return Math.floor(n);
}
function normalizeConflict(raw) {
  if (!raw || typeof raw !== 'object') return null;
  var a = normalizeConflictSource(raw.sourceA);
  var b = normalizeConflictSource(raw.sourceB);
  if (!a || !b) return null;
  var autoDisabled = typeof raw.autoDisabledSourceId === 'string' && raw.autoDisabledSourceId ? raw.autoDisabledSourceId : null;
  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : (a.id + '::' + b.id),
    sourceA: a,
    sourceB: b,
    nameOverlap: overlapPercent(raw.nameOverlap),
    versionOverlap: overlapPercent(raw.versionOverlap),
    sharedNameCount: countValue(raw.sharedNameCount),
    sharedVersionCount: countValue(raw.sharedVersionCount),
    fullDuplicate: raw.fullDuplicate === true,
    active: raw.active !== false,
    autoDisabledSourceId: autoDisabled
  };
}
function normalizeEntry(raw) {
  if (!raw || typeof raw !== 'object' || typeof raw.name !== 'string' || !raw.name) return null;
  var rawVersions = Array.isArray(raw.versions) ? raw.versions.filter(function (v) { return typeof v === 'string' && v; }) : [];
  var latest = typeof raw.latestVersion === 'string' && raw.latestVersion ? raw.latestVersion : (rawVersions[0] || '');
  var versions = rawVersions.slice();
  if (latest && versions.indexOf(latest) === -1) versions.unshift(latest);
  var sourceId = raw.sourceId !== undefined && raw.sourceId !== null ? raw.sourceId : '';
  var installedVersion = typeof raw.installedVersion === 'string' && raw.installedVersion ? raw.installedVersion : null;
  return {
    sourceId: String(sourceId),
    // Own-property presence distinguishes "hydrated as unknown" (null) from "not requested" (undefined).
    permissionsAudit: Object.prototype.hasOwnProperty.call(raw, 'permissionsAudit') && raw.permissionsAudit && typeof raw.permissionsAudit === 'object' ? raw.permissionsAudit : (Object.prototype.hasOwnProperty.call(raw, 'permissionsAudit') ? null : undefined),
    minHostVersion: typeof raw.minHostVersion === 'string' ? raw.minHostVersion : (Object.prototype.hasOwnProperty.call(raw, 'minHostVersion') ? null : undefined),
    permissionsFrom: raw.permissionsFrom === 'index' || raw.permissionsFrom === 'installed' ? raw.permissionsFrom : (Object.prototype.hasOwnProperty.call(raw, 'permissionsFrom') ? null : undefined),
    sourceName: firstText(raw.sourceName, raw.source && typeof raw.source === 'object' ? raw.source.name : '', ''),
    parentSourceId: raw.parentSourceId !== undefined && raw.parentSourceId !== null ? String(raw.parentSourceId) : null,
    parentSourceName: typeof raw.parentSourceName === 'string' && raw.parentSourceName ? raw.parentSourceName : null,
    name: raw.name,
    displayName: firstText(raw.displayName, raw.name),
    description: typeof raw.description === 'string' ? raw.description : '',
    categories: Array.isArray(raw.categories) ? raw.categories.filter(function (c) { return typeof c === 'string' && c; }) : [],
    iconUrl: typeof raw.iconUrl === 'string' ? raw.iconUrl : '',
    darkIconUrl: typeof raw.darkIconUrl === 'string' ? raw.darkIconUrl : '',
    latestVersion: latest,
    versions: versions,
    installedVersion: installedVersion
  };
}
function normalizeMarker(raw) {
  if (!raw || typeof raw !== 'object') return null;
  var sourceRaw = raw.source && typeof raw.source === 'object' ? raw.source : null;
  return {
    schemaVersion: raw.schemaVersion === 1 ? 1 : null,
    installedBy: typeof raw.installedBy === 'string' ? raw.installedBy : '',
    name: typeof raw.name === 'string' ? raw.name : '',
    version: typeof raw.version === 'string' ? raw.version : '',
    installMode: typeof raw.installMode === 'string' ? raw.installMode : '',
    installedAt: typeof raw.installedAt === 'string' ? raw.installedAt : '',
    sha256: typeof raw.sha256 === 'string' ? raw.sha256 : '',
    source: sourceRaw ? {
      type: typeof sourceRaw.type === 'string' ? sourceRaw.type : 'source',
      sourceId: typeof sourceRaw.sourceId === 'string' ? sourceRaw.sourceId : '',
      sourceName: typeof sourceRaw.sourceName === 'string' ? sourceRaw.sourceName : '',
      sourceUrl: typeof sourceRaw.sourceUrl === 'string' ? sourceRaw.sourceUrl : '',
      entryName: typeof sourceRaw.entryName === 'string' ? sourceRaw.entryName : '',
      version: typeof sourceRaw.version === 'string' ? sourceRaw.version : ''
    } : null
  };
}
function normalizeInstalled(raw) {
  if (!raw || typeof raw !== 'object' || typeof raw.name !== 'string' || !raw.name) return null;
  var disabled = null;
  if (raw.disabled === true || raw.disabled === 1) disabled = true;
  else if (raw.disabled === false || raw.disabled === 0) disabled = false;
  var managed = raw.managed === true;
  var marker = managed ? normalizeMarker(raw.marker) : null;
  var latestVersion = typeof raw.latestVersion === 'string' && raw.latestVersion ? raw.latestVersion : null;
  var updateAvailable = raw.updateAvailable === true ? true : (raw.updateAvailable === false ? false : null);
  return {
    name: raw.name,
    version: typeof raw.version === 'string' ? raw.version : (typeof raw.version === 'number' ? String(raw.version) : ''),
    displayName: firstText(raw.displayName, raw.name),
    path: typeof raw.path === 'string' ? raw.path : '',
    disabled: disabled,
    managed: managed,
    marker: marker,
    latestVersion: latestVersion,
    updateAvailable: updateAvailable,
    targetRevision: typeof raw.targetRevision === 'string' ? raw.targetRevision : null,
    attested: raw.attested === true,
    permissionsAudit: raw.permissionsAudit && typeof raw.permissionsAudit === 'object' ? raw.permissionsAudit : null,
    minHostVersion: typeof raw.minHostVersion === 'string' ? raw.minHostVersion : null,
    sourceCommit: typeof raw.sourceCommit === 'string' ? raw.sourceCommit : null,
    iconUrl: typeof raw.iconUrl === 'string' ? raw.iconUrl : '',
    darkIconUrl: typeof raw.darkIconUrl === 'string' ? raw.darkIconUrl : ''
  };
}
function normalizeInbox(raw) {
  var obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  var versions = Array.isArray(obj.versions) ? obj.versions.filter(function (v) { return typeof v === 'string' && v; }) : [];
  var entries = [];
  if (Array.isArray(obj.entries)) {
    obj.entries.forEach(function (e) {
      if (!e || typeof e !== 'object') return;
      var version = typeof e.version === 'string' ? e.version : '';
      var entry = typeof e.entry === 'string' ? e.entry.trim() : '';
      if (version && entry) entries.push({ version: version, entry: entry });
    });
  }
  entries.forEach(function (e) {
    if (versions.indexOf(e.version) === -1) versions.push(e.version);
  });
  return { versions: versions, entries: entries };
}
function normalizeDetail(payload) {
  var value = unwrap(payload);
  if (!value || typeof value !== 'object') return null;
  var rawPlugin = value.plugin && typeof value.plugin === 'object' ? value.plugin : (value.entry && typeof value.entry === 'object' ? value.entry : (value.item && typeof value.item === 'object' ? value.item : value));
  var entry = normalizeEntry(rawPlugin);
  if (!entry) return null;
  var releasesRaw = rawPlugin.releases && typeof rawPlugin.releases === 'object' && !Array.isArray(rawPlugin.releases)
    ? rawPlugin.releases
    : (value.releases && typeof value.releases === 'object' && !Array.isArray(value.releases) ? value.releases : {});
  var releases = {};
  Object.keys(releasesRaw).forEach(function (ver) {
    if (releasesRaw[ver] && typeof releasesRaw[ver] === 'object') releases[ver] = releasesRaw[ver];
  });
  var versions = [];
  var seen = {};
  entry.versions.concat(Object.keys(releases)).forEach(function (v) {
    if (typeof v === 'string' && v && !seen[v]) { seen[v] = true; versions.push(v); }
  });
  versions.sort(function (a, b) { return compareSemver(b, a); });
  if (entry.versions.length) entry.versions = versions.slice();
  if (!entry.latestVersion && versions.length) entry.latestVersion = versions[0];
  var srcRaw = value.source && typeof value.source === 'object' ? value.source : (value.sourceInfo && typeof value.sourceInfo === 'object' ? value.sourceInfo : (rawPlugin.source && typeof rawPlugin.source === 'object' ? rawPlugin.source : (rawPlugin.sourceInfo && typeof rawPlugin.sourceInfo === 'object' ? rawPlugin.sourceInfo : {})));
  var srcInfo = srcRaw.sourceInfo && typeof srcRaw.sourceInfo === 'object' ? srcRaw.sourceInfo : srcRaw;
  var sourceName = firstText(srcInfo.name, entry.sourceName, '');
  var inboxRaw = rawPlugin.inbox !== undefined ? rawPlugin.inbox : value.inbox;
  var previewUrls = Array.isArray(rawPlugin.previewUrls)
    ? rawPlugin.previewUrls.filter(function (u) { return typeof u === 'string' && u.trim() !== ''; })
    : [];
  return {
    entry: entry,
    releases: releases,
    versions: versions,
    inbox: normalizeInbox(inboxRaw),
    name: entry.name,
    displayName: entry.displayName || entry.name,
    description: entry.description,
    categories: entry.categories,
    iconUrl: entry.iconUrl,
    darkIconUrl: entry.darkIconUrl,
    previewUrls: previewUrls,
    readmeUrl: typeof rawPlugin.readmeUrl === 'string' ? rawPlugin.readmeUrl : '',
    bugReportUrl: typeof rawPlugin.bugReportUrl === 'string' ? rawPlugin.bugReportUrl : '',
    maintainerUrl: typeof rawPlugin.maintainerUrl === 'string' ? rawPlugin.maintainerUrl : '',
    distributor: firstText(rawPlugin.distributor, ''),
    distributorUrl: typeof rawPlugin.distributorUrl === 'string' ? rawPlugin.distributorUrl : '',
    homepage: typeof rawPlugin.homepage === 'string' ? rawPlugin.homepage : '',
    repoUrl: typeof rawPlugin.repoUrl === 'string' ? rawPlugin.repoUrl : '',
    maintainer: firstText(rawPlugin.maintainer, ''),
    source: {
      id: entry.sourceId || (srcRaw.id !== undefined && srcRaw.id !== null ? String(srcRaw.id) : ''),
      name: sourceName,
      author: firstText(srcInfo.author, ''),
      url: firstText(srcRaw.url, ''),
      homepage: firstText(srcInfo.homepage, ''),
      description: firstText(srcInfo.description, ''),
      parentSourceName: firstText(srcRaw.parentSourceName, rawPlugin.parentSourceName, '')
    }
  };
}
function normalizeInstallResult(raw, mode) {
  var value = unwrap(raw);
  var obj = value && typeof value === 'object' ? value : {};
  var path = firstText(obj.path, obj.inboxPath, obj.installPath, obj.targetPath, '');
  var guidanceRaw = obj.guidance !== undefined ? obj.guidance
    : (obj.nextSteps !== undefined ? obj.nextSteps : (obj.instructions !== undefined ? obj.instructions : obj.hint));
  var guidance = [];
  if (Array.isArray(guidanceRaw)) {
    guidanceRaw.forEach(function (item) {
      var t = typeof item === 'string' ? item.trim() : (item && typeof item === 'object' ? firstText(item.message, item.text, '') : '');
      if (t) guidance.push(t);
    });
  } else if (typeof guidanceRaw === 'string' && guidanceRaw.trim()) {
    guidance.push(guidanceRaw.trim());
  }
  var msg = typeof obj.message === 'string' ? obj.message.trim() : '';
  if (msg && guidance.indexOf(msg) === -1) guidance.unshift(msg);
  return {
    mode: firstText(obj.mode, mode || ''),
    name: firstText(obj.name, ''),
    version: firstText(obj.version, ''),
    path: path,
    guidance: guidance,
    inboxEntry: firstText(obj.inboxEntry, '')
  };
}

// Repository sources are what every consumer outside the sources page talks to:
// standalone index sources plus the repositories a subscription list expands to.
// Subscription list sources themselves are management entries, never repository sources.
function flattenRepositorySources(items) {
  var repositories = [];
  (items || []).forEach(function (s) {
    if (!s || !s.id) return;
    if (s.kind !== 'list') {
      repositories.push(s);
      return;
    }
    (s.children || []).forEach(function (child) {
      if (!child || !child.id) return;
      repositories.push({
        id: child.id,
        url: child.repoUrl,
        repoUrl: child.repoUrl,
        kind: 'index',
        builtin: false,
        name: child.name || child.repoUrl || child.id,
        author: child.author || '',
        homepage: child.homepage || '',
        description: child.description || '',
        enabled: s.enabled && child.enabled !== false,
        ownEnabled: child.enabled !== false,
        parentEnabled: s.enabled,
        conflictDisabled: child.conflictDisabled === true,
        lastFetchedAt: child.lastFetchedAt,
        error: child.error,
        errorCode: child.errorCode || '',
        entryCount: typeof child.entryCount === 'number' ? child.entryCount : null,
        childCount: null,
        children: [],
        isChild: true,
        parentSourceId: s.id,
        parentSourceName: s.name || s.url
      });
    });
  });
  return repositories;
}
function sourceById(id) {
  if (!id) return null;
  for (var i = 0; i < data.sources.length; i++) {
    if (data.sources[i].id === id) return data.sources[i];
  }
  var repositories = flattenRepositorySources(data.sources);
  for (var j = 0; j < repositories.length; j++) {
    if (repositories[j].id === id) return repositories[j];
  }
  return null;
}
function sourceNameFor(id) {
  var s = sourceById(id);
  return s ? s.name : '';
}
function installedByName(name) {
  for (var i = 0; i < data.installed.length; i++) {
    if (data.installed[i].name === name) return data.installed[i];
  }
  return null;
}
function enrichEntry(entry) {
  var out = Object.assign({}, entry);
  if (!out.sourceName && out.sourceId) out.sourceName = sourceNameFor(out.sourceId);
  if (!out.installedVersion) {
    var inst = installedByName(out.name);
    if (inst && inst.version) out.installedVersion = inst.version;
  }
  return out;
}
function filterCatalog(list, filter) {
  var q = filter.q.trim().toLowerCase();
  var category = filter.category.toLowerCase();
  return list.filter(function (e) {
    if (filter.source && e.sourceId !== filter.source) return false;
    if (category && !(e.categories || []).some(function (c) { return c.toLowerCase() === category; })) return false;
    if (q) {
      var hay = [e.name, e.displayName, e.description, e.sourceName].concat(e.categories || []).join(' ').toLowerCase();
      if (hay.indexOf(q) === -1) return false;
    }
    return true;
  });
}

export { normalizeChildSource, normalizeSource, normalizeConflict, normalizeEntry, normalizeMarker, normalizeInstalled, normalizeDetail, normalizeInstallResult, flattenRepositorySources, sourceById, sourceNameFor, installedByName, enrichEntry, filterCatalog };
