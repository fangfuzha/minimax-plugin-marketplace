import { MarketplaceError } from './errors.mjs';
import { classifyDownloadUrl } from './github.mjs';
import { validatePermissionsDeclaration } from './index-permissions.mjs';
import { PLUGIN_NAME_RE, isPlainObject } from './paths.mjs';
import { isSemver } from './semver.mjs';

const SHA256_RE = /^[0-9a-fA-F]{64}$/;

function resolveIndexUrl(value, baseUrl, what, fail) {
  let resolved;
  try {
    resolved = new URL(value, baseUrl);
  } catch {
    throw fail(what + ' 不是合法 URL: ' + JSON.stringify(value));
  }
  if (resolved.username || resolved.password) throw fail(what + ' 不允许包含凭据');
  if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:' && resolved.protocol !== 'file:') {
    throw fail(what + ' 协议不支持: ' + resolved.protocol);
  }
  // file: 下载地址由下载层（downloadArchive 仅支持 http/https）拒绝，解析层保持兼容以给出精确错误码。
  return resolved.href;
}

function parseOptionalStringField(obj, key, what, fail) {
  const value = obj[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw fail(what + ' 必须是字符串');
  return value;
}

function parseOptionalUrlField(obj, key, baseUrl, what, fail) {
  const value = obj[key];
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || !value.trim()) throw fail(what + ' 必须是非空字符串');
  return resolveIndexUrl(value, baseUrl, what, fail);
}

/** Optional permissions declaration shared by plugin and release entries (strictly validated). */
function parsePermissionsField(raw, path, fail) {
  if (raw.permissions === undefined) return null;
  const result = validatePermissionsDeclaration(raw.permissions);
  if (!result.ok) throw fail(path + ' 的 permissions 非法: ' + result.message);
  return result.value;
}

function parseNewRelease(rawRelease, name, version, baseUrl, fail) {
  if (!isPlainObject(rawRelease)) throw fail('插件 ' + name + ' ' + version + ' 的 release 必须是对象');
  const permissions = parsePermissionsField(rawRelease, '插件 ' + name + ' ' + version, fail);
  const changelogRaw = parseOptionalStringField(rawRelease, 'changelog', '插件 ' + name + ' ' + version + ' 的 changelog', fail);
  const updatedAtRaw = parseOptionalStringField(rawRelease, 'updated_at', '插件 ' + name + ' ' + version + ' 的 updated_at', fail);
  if (typeof rawRelease.download_url !== 'string' || !rawRelease.download_url.trim()) {
    throw fail('插件 ' + name + ' ' + version + ' 缺少 download_url');
  }
  const resolvedDownload = resolveIndexUrl(
    rawRelease.download_url,
    baseUrl,
    '插件 ' + name + ' ' + version + ' 的 download_url',
    fail,
  );
  let repo = null;
  try {
    const classified = classifyDownloadUrl(resolvedDownload);
    if (classified.kind === 'github-repo') repo = classified.repo;
  } catch (err) {
    throw fail('插件 ' + name + ' ' + version + ' 的 download_url 非法: ' + (err?.message ?? err));
  }
  let sha256 = null;
  if (rawRelease.sha256 !== undefined && rawRelease.sha256 !== null) {
    if (typeof rawRelease.sha256 !== 'string' || !SHA256_RE.test(rawRelease.sha256)) {
      throw fail('插件 ' + name + ' ' + version + ' 的 sha256 必须是 64 位 hex');
    }
    sha256 = rawRelease.sha256.toLowerCase();
  } else if (!repo) {
    throw fail('插件 ' + name + ' ' + version + ' 缺少 sha256（直链 ZIP 必填）');
  }
  let size = null;
  if (rawRelease.size !== undefined && rawRelease.size !== null) {
    if (!Number.isInteger(rawRelease.size) || rawRelease.size < 0) {
      throw fail('插件 ' + name + ' ' + version + ' 的 size 必须是非负整数');
    }
    size = rawRelease.size;
  }
  return {
    changelog: changelogRaw ?? '',
    updatedAt: updatedAtRaw ?? null,
    minAppVersion: null,
    permissions,
    package: {
      downloadUrl: repo ? repo.url : resolvedDownload,
      sha256,
      size,
      fileCount: null,
      kind: repo ? 'github-repo' : 'zip',
      repo: repo
        ? { owner: repo.owner, repo: repo.repo, ref: repo.ref, subdir: repo.subdir, archiveUrl: repo.archiveUrl }
        : null,
      archiveUrl: repo ? repo.archiveUrl : null,
    },
  };
}

function parseNewIndex(raw, baseUrl) {
  const fail = (message) => new MarketplaceError('source-parse-failed', message, 400);
  if (raw.schema_version !== '1') {
    throw fail('schema_version 必须为字符串 "1"（实际 ' + JSON.stringify(raw.schema_version) + '）');
  }
  if (!isPlainObject(raw.source_info)) throw fail('缺少 source_info 对象');
  const info = raw.source_info;
  if (typeof info.name !== 'string' || !info.name.trim()) throw fail('source_info.name 必填且必须是非空字符串');
  if (typeof info.author !== 'string' || !info.author.trim()) throw fail('source_info.author 必填且必须是非空字符串');
  for (const key of ['homepage', 'description']) {
    if (info[key] !== undefined && typeof info[key] !== 'string') throw fail('source_info.' + key + ' 必须是字符串');
  }
  if (info.i18n !== undefined && !isPlainObject(info.i18n)) throw fail('source_info.i18n 必须是对象');
  if (!isPlainObject(raw.plugins) || Object.keys(raw.plugins).length === 0) {
    throw fail('plugins 必填且必须是非空对象');
  }

  const plugins = {};
  for (const [name, rawPlugin] of Object.entries(raw.plugins)) {
    if (!PLUGIN_NAME_RE.test(name)) throw fail('非法插件名: ' + JSON.stringify(name));
    if (!isPlainObject(rawPlugin)) throw fail('插件 ' + name + ' 的值必须是对象');
    if (typeof rawPlugin.display_name !== 'string' || !rawPlugin.display_name.trim()) {
      throw fail('插件 ' + name + ' 的 display_name 必填且必须是非空字符串');
    }
    if (typeof rawPlugin.desc !== 'string' || !rawPlugin.desc.trim()) {
      throw fail('插件 ' + name + ' 的 desc 必填且必须是非空字符串');
    }
    let categories = [];
    if (rawPlugin.categories !== undefined) {
      if (
        !Array.isArray(rawPlugin.categories) ||
        rawPlugin.categories.some((c) => typeof c !== 'string' || !c.trim())
      ) {
        throw fail('插件 ' + name + ' 的 categories 必须是字符串数组');
      }
      categories = [...rawPlugin.categories];
    }
    let previewUrls = [];
    if (rawPlugin.preview_urls !== undefined) {
      if (!Array.isArray(rawPlugin.preview_urls)) throw fail('插件 ' + name + ' 的 preview_urls 必须是数组');
      previewUrls = rawPlugin.preview_urls.map((item, index) => {
        if (typeof item !== 'string' || !item.trim()) {
          throw fail('插件 ' + name + ' 的 preview_urls[' + index + '] 必须是非空字符串');
        }
        return resolveIndexUrl(item, baseUrl, '插件 ' + name + ' 的 preview_urls[' + index + ']', fail);
      });
    }
    const iconUrl = parseOptionalUrlField(rawPlugin, 'icon_url', baseUrl, '插件 ' + name + ' 的 icon_url', fail);
    const darkIconUrl = parseOptionalUrlField(rawPlugin, 'dark_icon_url', baseUrl, '插件 ' + name + ' 的 dark_icon_url', fail);
    const readmeUrl = parseOptionalUrlField(rawPlugin, 'readme_url', baseUrl, '插件 ' + name + ' 的 readme_url', fail);
    const bugReportUrl = parseOptionalUrlField(rawPlugin, 'bug_report_url', baseUrl, '插件 ' + name + ' 的 bug_report_url', fail);
    const maintainer = parseOptionalStringField(rawPlugin, 'maintainer', '插件 ' + name + ' 的 maintainer', fail);
    const maintainerUrl = parseOptionalUrlField(rawPlugin, 'maintainer_url', baseUrl, '插件 ' + name + ' 的 maintainer_url', fail);
    const distributor = parseOptionalStringField(rawPlugin, 'distributor', '插件 ' + name + ' 的 distributor', fail);
    const distributorUrl = parseOptionalUrlField(rawPlugin, 'distributor_url', baseUrl, '插件 ' + name + ' 的 distributor_url', fail);
    const permissions = parsePermissionsField(rawPlugin, '插件 ' + name, fail);
    if (!isPlainObject(rawPlugin.releases) || Object.keys(rawPlugin.releases).length === 0) {
      throw fail('插件 ' + name + ' 的 releases 必填且不能为空');
    }
    const releases = {};
    for (const [version, rawRelease] of Object.entries(rawPlugin.releases)) {
      if (!isSemver(version)) throw fail('插件 ' + name + ' 的版本号非法: ' + JSON.stringify(version));
      releases[version] = parseNewRelease(rawRelease, name, version, baseUrl, fail);
    }
    plugins[name] = {
      displayName: rawPlugin.display_name,
      description: rawPlugin.desc,
      categories,
      iconUrl,
      darkIconUrl,
      previewUrls,
      readmeUrl,
      bugReportUrl,
      homepage: null,
      repoUrl: null,
      maintainer: maintainer ?? null,
      maintainerUrl,
      distributor: distributor ?? null,
      distributorUrl,
      permissions,
      releases,
    };
  }
  return {
    schemaVersion: 1,
    format: 'v2',
    sourceInfo: {
      name: info.name,
      author: info.author,
      homepage: info.homepage ?? null,
      description: info.description ?? null,
      i18n: isPlainObject(info.i18n) ? info.i18n : {},
    },
    plugins,
  };
}

function parseLegacyIndex(raw, baseUrl) {
  const fail = (message) => new MarketplaceError('source-parse-failed', message, 400);
  if (raw.schemaVersion !== 1) throw fail('schemaVersion 必须为 1（实际 ' + JSON.stringify(raw.schemaVersion) + '）');
  if (!isPlainObject(raw.sourceInfo)) throw fail('缺少 sourceInfo 对象');
  const info = raw.sourceInfo;
  if (typeof info.name !== 'string' || !info.name.trim()) throw fail('sourceInfo.name 必填且必须是非空字符串');
  if (typeof info.author !== 'string' || !info.author.trim()) throw fail('sourceInfo.author 必填且必须是非空字符串');
  for (const key of ['homepage', 'description']) {
    if (info[key] !== undefined && typeof info[key] !== 'string') throw fail('sourceInfo.' + key + ' 必须是字符串');
  }
  if (info.i18n !== undefined && !isPlainObject(info.i18n)) throw fail('sourceInfo.i18n 必须是对象');
  if (!isPlainObject(raw.plugins)) throw fail('plugins 必填且必须是对象');

  const plugins = {};
  for (const [name, rawPlugin] of Object.entries(raw.plugins)) {
    if (!PLUGIN_NAME_RE.test(name)) throw fail('非法插件名: ' + JSON.stringify(name));
    if (!isPlainObject(rawPlugin)) throw fail('插件 ' + name + ' 的值必须是对象');
    const displayName = rawPlugin.displayName === undefined ? name : rawPlugin.displayName;
    if (typeof displayName !== 'string' || !displayName.trim()) throw fail('插件 ' + name + ' 的 displayName 必须是非空字符串');
    const description = rawPlugin.description === undefined ? '' : rawPlugin.description;
    if (typeof description !== 'string') throw fail('插件 ' + name + ' 的 description 必须是字符串');
    const categories = rawPlugin.categories === undefined ? [] : rawPlugin.categories;
    if (!Array.isArray(categories) || categories.some((c) => typeof c !== 'string' || !c.trim())) {
      throw fail('插件 ' + name + ' 的 categories 必须是字符串数组');
    }
    let iconUrl = null;
    if (rawPlugin.iconUrl !== undefined) {
      if (typeof rawPlugin.iconUrl !== 'string' || !rawPlugin.iconUrl.trim()) {
        throw fail('插件 ' + name + ' 的 iconUrl 必须是非空字符串');
      }
      iconUrl = resolveIndexUrl(rawPlugin.iconUrl, baseUrl, '插件 ' + name + ' 的 iconUrl', fail);
    }
    let darkIconUrl = null;
    if (rawPlugin.darkIconUrl !== undefined) {
      if (typeof rawPlugin.darkIconUrl !== 'string' || !rawPlugin.darkIconUrl.trim()) {
        throw fail('插件 ' + name + ' 的 darkIconUrl 必须是非空字符串');
      }
      darkIconUrl = resolveIndexUrl(rawPlugin.darkIconUrl, baseUrl, '插件 ' + name + ' 的 darkIconUrl', fail);
    }
    const permissions = parsePermissionsField(rawPlugin, '插件 ' + name, fail);
    for (const key of ['homepage', 'repoUrl', 'maintainer', 'distributor']) {
      if (rawPlugin[key] !== undefined && typeof rawPlugin[key] !== 'string') {
        throw fail('插件 ' + name + ' 的 ' + key + ' 必须是字符串');
      }
    }
    if (!isPlainObject(rawPlugin.releases)) throw fail('插件 ' + name + ' 缺少 releases 对象');
    const releaseKeys = Object.keys(rawPlugin.releases);
    if (releaseKeys.length === 0) throw fail('插件 ' + name + ' 的 releases 不能为空');
    const releases = {};
    for (const [version, rawRelease] of Object.entries(rawPlugin.releases)) {
      if (!isSemver(version)) throw fail('插件 ' + name + ' 的版本号非法: ' + JSON.stringify(version));
      if (!isPlainObject(rawRelease)) throw fail('插件 ' + name + ' ' + version + ' 的 release 必须是对象');
      for (const key of ['changelog', 'updatedAt']) {
        if (rawRelease[key] !== undefined && typeof rawRelease[key] !== 'string') {
          throw fail('插件 ' + name + ' ' + version + ' 的 ' + key + ' 必须是字符串');
        }
      }
      if (rawRelease.minAppVersion !== undefined && (typeof rawRelease.minAppVersion !== 'string' || !isSemver(rawRelease.minAppVersion))) {
        throw fail('插件 ' + name + ' ' + version + ' 的 minAppVersion 必须是 SemVer 字符串');
      }
      const permissions = parsePermissionsField(rawRelease, '插件 ' + name + ' ' + version, fail);
      if (!isPlainObject(rawRelease.package)) throw fail('插件 ' + name + ' ' + version + ' 缺少 package 对象');
      const pkg = rawRelease.package;
      if (typeof pkg.downloadUrl !== 'string' || !pkg.downloadUrl.trim()) {
        throw fail('插件 ' + name + ' ' + version + ' 缺少 package.downloadUrl');
      }
      const downloadUrl = resolveIndexUrl(pkg.downloadUrl, baseUrl, '插件 ' + name + ' ' + version + ' 的 package.downloadUrl', fail);
      if (typeof pkg.sha256 !== 'string' || !SHA256_RE.test(pkg.sha256)) {
        throw fail('插件 ' + name + ' ' + version + ' 的 package.sha256 必须是 64 位小写 hex');
      }
      for (const key of ['size', 'fileCount']) {
        if (pkg[key] !== undefined && (!Number.isInteger(pkg[key]) || pkg[key] < 0)) {
          throw fail('插件 ' + name + ' ' + version + ' 的 package.' + key + ' 必须是非负整数');
        }
      }
      let repo = null;
      try {
        const classified = classifyDownloadUrl(downloadUrl);
        if (classified.kind === 'github-repo') repo = classified.repo;
      } catch (err) {
        throw fail('插件 ' + name + ' ' + version + ' 的 package.downloadUrl 非法: ' + (err?.message ?? err));
      }
      releases[version] = {
        changelog: rawRelease.changelog ?? '',
        updatedAt: rawRelease.updatedAt ?? null,
        minAppVersion: rawRelease.minAppVersion ?? null,
        permissions,
        package: {
          downloadUrl: repo ? repo.url : downloadUrl,
          sha256: pkg.sha256.toLowerCase(),
          size: pkg.size ?? null,
          fileCount: pkg.fileCount ?? null,
          kind: repo ? 'github-repo' : 'zip',
          repo: repo
            ? { owner: repo.owner, repo: repo.repo, ref: repo.ref, subdir: repo.subdir, archiveUrl: repo.archiveUrl }
            : null,
          archiveUrl: repo ? repo.archiveUrl : null,
        },
      };
    }
    plugins[name] = {
      displayName,
      description,
      categories: [...categories],
      iconUrl,
      darkIconUrl,
      previewUrls: [],
      readmeUrl: null,
      bugReportUrl: null,
      homepage: rawPlugin.homepage ?? null,
      repoUrl: rawPlugin.repoUrl ?? null,
      maintainer: rawPlugin.maintainer ?? null,
      maintainerUrl: null,
      distributor: rawPlugin.distributor ?? null,
      distributorUrl: null,
      permissions,
      releases,
    };
  }
  return {
    schemaVersion: 1,
    format: 'v1',
    sourceInfo: {
      name: info.name,
      author: info.author,
      homepage: info.homepage ?? null,
      description: info.description ?? null,
      i18n: isPlainObject(info.i18n) ? info.i18n : {},
    },
    plugins,
  };
}

export function parseMarketplaceIndex(raw, baseUrl) {
  if (!isPlainObject(raw)) throw new MarketplaceError('source-parse-failed', 'minimax-plugin-bazaar.json 根必须是对象', 400);
  const isNewFormat =
    Object.prototype.hasOwnProperty.call(raw, 'schema_version') || Object.prototype.hasOwnProperty.call(raw, 'source_info');
  if (isNewFormat) return parseNewIndex(raw, baseUrl);
  return parseLegacyIndex(raw, baseUrl);
}
