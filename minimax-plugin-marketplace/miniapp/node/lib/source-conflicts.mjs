import { sortVersionsDesc } from './semver.mjs';

/**
 * 插件指纹：来源索引中每个插件的最新版本。
 * names 为有可用发布版本的插件名集合；versions 为 name@latestVersion 集合。
 */
export function pluginFingerprint(index) {
  const names = new Set();
  const versions = new Set();
  const plugins = index && typeof index === 'object' && index.plugins && typeof index.plugins === 'object' ? index.plugins : {};
  for (const [name, plugin] of Object.entries(plugins)) {
    const releases = plugin && typeof plugin === 'object' && plugin.releases ? Object.keys(plugin.releases) : [];
    const sorted = sortVersionsDesc(releases);
    if (sorted.length === 0) continue;
    names.add(name);
    versions.add(name + '@' + sorted[0]);
  }
  return { names, versions };
}

function intersectSize(a, b) {
  let count = 0;
  for (const value of a) {
    if (b.has(value)) count += 1;
  }
  return count;
}

/**
 * 双向覆盖率较小值的整数百分比（向下取整），避免 99.x 被四舍五入显示为 100。
 */
function overlapPercent(shared, sizeA, sizeB) {
  if (sizeA === 0 || sizeB === 0) return 0;
  return Math.floor(100 * Math.min(shared / sizeA, shared / sizeB));
}

/**
 * 比较两个已计算的插件指纹（SourceStore 可缓存指纹，避免每次请求重复建集合）。
 * 无插件、无共同插件名时返回 null；fullDuplicate 表示插件名集合与各插件最新版本完全一致。
 */
export function compareFingerprints(a, b) {
  if (!a || !b) return null;
  if (a.names.size === 0 || b.names.size === 0) return null;
  const sharedNameCount = intersectSize(a.names, b.names);
  if (sharedNameCount === 0) return null;
  const sharedVersionCount = intersectSize(a.versions, b.versions);
  const nameOverlap = overlapPercent(sharedNameCount, a.names.size, b.names.size);
  const versionOverlap = overlapPercent(sharedVersionCount, a.versions.size, b.versions.size);
  const fullDuplicate =
    sharedNameCount === a.names.size &&
    sharedNameCount === b.names.size &&
    sharedVersionCount === a.versions.size &&
    sharedVersionCount === b.versions.size;
  return { nameOverlap, versionOverlap, sharedNameCount, sharedVersionCount, fullDuplicate };
}

/**
 * 比较两个来源索引的插件重合度（纯函数，行为不变）。
 */
export function compareSourceIndexes(indexA, indexB) {
  return compareFingerprints(pluginFingerprint(indexA), pluginFingerprint(indexB));
}
