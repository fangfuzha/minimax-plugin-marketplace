import { MarketplaceError } from './errors.mjs';
import {
  declarationAudit,
  declarationMinHostVersion,
  matchesPermissionFilter,
  resolveVersionPermissions,
} from './index-permissions.mjs';
import { PLUGIN_NAME_RE } from './paths.mjs';
import { sortVersionsDesc } from './semver.mjs';

export async function buildCatalog(
  store,
  installedByName,
  {
    q,
    category,
    source,
    permission = 'all',
    withPermissions = false,
    installedRecords = null,
    // Kept for callers that pass the plugin signal; index declarations need no network.
    signal = null,
  } = {},
) {
  const query = typeof q === 'string' ? q.trim().toLowerCase() : '';
  const categoryFilter = typeof category === 'string' ? category.trim().toLowerCase() : '';
  const sourceFilter = typeof source === 'string' ? source.trim() : '';
  const items = [];

  const pushSourceEntries = async (sourceId, parentSourceId, parentSourceName) => {
    const index = await store.readIndex(sourceId);
    if (!index) return;
    for (const [name, plugin] of Object.entries(index.plugins)) {
      const versions = sortVersionsDesc(Object.keys(plugin.releases));
      if (versions.length === 0) continue;
      if (query) {
        const haystack = (name + '\n' + plugin.displayName + '\n' + plugin.description).toLowerCase();
        if (!haystack.includes(query)) continue;
      }
      if (categoryFilter && !plugin.categories.some((c) => c.toLowerCase() === categoryFilter)) continue;
      items.push({
        sourceId,
        sourceName: index.sourceInfo.name,
        parentSourceId,
        parentSourceName,
        name,
        displayName: plugin.displayName,
        description: plugin.description,
        categories: [...plugin.categories],
        iconUrl: plugin.iconUrl,
        darkIconUrl: plugin.darkIconUrl ?? null,
        homepage: plugin.homepage,
        repoUrl: plugin.repoUrl,
        maintainer: plugin.maintainer,
        distributor: plugin.distributor,
        latestVersion: versions[0],
        versions,
        installedVersion: installedByName.get(name) ?? null,
        // Internal only: the newest release and its plugin drive permission resolution.
        _latestRelease: plugin.releases[versions[0]],
        _plugin: plugin,
      });
    }
  };

  for (const src of store.rawList()) {
    if (!src.enabled) continue;
    if (src.kind === 'list') {
      // 订阅源只是插件仓库源的清单，不作为插件内容来源：
      // source 过滤指向订阅源自身时不展开任何子项（与未知 source id 一致，返回空结果）。
      if (sourceFilter && sourceFilter === src.id) continue;
      const children = Array.isArray(src.children) ? src.children : [];
      if (sourceFilter && !children.some((child) => child.id === sourceFilter)) continue;
      for (const child of children) {
        if (child.enabled === false) continue;
        if (sourceFilter && sourceFilter !== child.id) continue;
        await pushSourceEntries(child.id, src.id, src.name ?? null);
      }
    } else {
      if (sourceFilter && src.id !== sourceFilter) continue;
      await pushSourceEntries(src.id, null, null);
    }
  }
  items.sort(
    (a, b) => a.name.localeCompare(b.name) || a.sourceName.localeCompare(b.sourceName) || a.sourceId.localeCompare(b.sourceId),
  );
  if (!withPermissions) {
    for (const item of items) {
      delete item._latestRelease;
      delete item._plugin;
    }
    return items;
  }
  for (const item of items) {
    let audit = null;
    let minHostVersion = null;
    let permissionsFrom = null;
    const declaration = resolveVersionPermissions(item._plugin, item._latestRelease);
    if (declaration !== null) {
      audit = declarationAudit(declaration);
      minHostVersion = declarationMinHostVersion(declaration);
      permissionsFrom = 'index';
    } else if (installedRecords && typeof installedRecords.get === 'function') {
      // Undeclared by the index: fall back to what is actually installed locally.
      const record = installedRecords.get(item.name);
      if (record && record.permissionsAudit) {
        audit = record.permissionsAudit;
        minHostVersion = typeof record.minHostVersion === 'string' ? record.minHostVersion : null;
        permissionsFrom = 'installed';
      }
    }
    item.permissionsAudit = audit;
    item.minHostVersion = minHostVersion;
    item.permissionsFrom = permissionsFrom;
  }
  for (const item of items) {
    delete item._latestRelease;
    delete item._plugin;
  }
  if (permission !== 'all') {
    return items.filter((item) => matchesPermissionFilter(item.permissionsAudit, permission));
  }
  return items;
}

export async function resolvePluginEntry(store, sourceId, name) {
  const src = store.get(sourceId);
  // 订阅源（list）只管理插件仓库源，不是插件内容来源：按仓库源不存在处理。
  if (!src || src.kind === 'list') throw new MarketplaceError('source-not-found', '源不存在', 404);
  if (typeof name !== 'string' || !PLUGIN_NAME_RE.test(name)) throw new MarketplaceError('plugin-not-found', '插件不存在', 404);
  const index = await store.readIndex(sourceId);
  if (!index) throw new MarketplaceError('source-unavailable', '该源尚未成功拉取，暂无可用索引', 400);
  const plugin = index.plugins[name];
  if (!plugin) throw new MarketplaceError('plugin-not-found', '源中不存在插件 ' + name, 404);
  return { source: src, index, plugin };
}

export async function getPluginDetail(store, installedByName, sourceId, name) {
  const { source: src, index, plugin } = await resolvePluginEntry(store, sourceId, name);
  const versions = sortVersionsDesc(Object.keys(plugin.releases));
  return {
    sourceId: src.id,
    sourceName: index.sourceInfo.name,
    parentSourceId: src.parentSourceId ?? null,
    parentSourceName: src.parentSourceName ?? null,
    name,
    displayName: plugin.displayName,
    description: plugin.description,
    categories: [...plugin.categories],
    iconUrl: plugin.iconUrl,
    darkIconUrl: plugin.darkIconUrl ?? null,
    homepage: plugin.homepage,
    repoUrl: plugin.repoUrl,
    maintainer: plugin.maintainer,
    distributor: plugin.distributor,
    previewUrls: plugin.previewUrls ?? [],
    readmeUrl: plugin.readmeUrl ?? null,
    bugReportUrl: plugin.bugReportUrl ?? null,
    maintainerUrl: plugin.maintainerUrl ?? null,
    distributorUrl: plugin.distributorUrl ?? null,
    latestVersion: versions[0] ?? null,
    versions,
    installedVersion: installedByName.get(name) ?? null,
    releases: plugin.releases,
    source: {
      id: src.id,
      url: src.url,
      name: index.sourceInfo.name,
      author: index.sourceInfo.author,
      homepage: index.sourceInfo.homepage ?? null,
      description: index.sourceInfo.description ?? null,
      enabled: src.enabled,
      kind: src.kind ?? 'index',
      parentSourceId: src.parentSourceId ?? null,
      parentSourceName: src.parentSourceName ?? null,
    },
  };
}
