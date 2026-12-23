import { mkdtemp, rename, rm, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { MarketplaceError } from './errors.mjs';
import { checkPackagePath } from './paths.mjs';
import { validateExtractedPackage } from './manifest.mjs';
import { extractZip } from './zip.mjs';

const GITHUB_PATH_PART_RE = /^[A-Za-z0-9_.-]+$/;
const GITHUB_REF_RE = /^[A-Za-z0-9._-]+$/;

export function isGithubHost(host) {
  return host === 'github.com' || host === 'www.github.com';
}

export function isValidGithubPart(part) {
  return typeof part === 'string' && GITHUB_PATH_PART_RE.test(part) && part !== '.' && part !== '..';
}

export function repoLabel(owner, repo) {
  return owner + '/' + repo;
}

/**
 * Parse a GitHub repository link into owner/repo/ref/subdir + codeload archive URL.
 * Accepted forms: https://github.com/<owner>/<repo>[.git] and
 * https://github.com/<owner>/<repo>/tree/<ref>[/<subdir...>].
 */
export function parseGithubRepoUrl(value) {
  const fail = (message) => new MarketplaceError('invalid-repo-url', message, 400);
  if (typeof value !== 'string' || !value.trim()) throw fail('仓库链接不能为空');
  let url;
  try {
    url = new URL(value.trim());
  } catch {
    throw fail('仓库链接不是合法 URL');
  }
  if (url.protocol !== 'https:') throw fail('仓库链接必须使用 https');
  if (url.username || url.password) throw fail('仓库链接不能包含凭据');
  const host = url.hostname.toLowerCase();
  if (!isGithubHost(host)) throw fail('仓库链接必须指向 github.com');
  if (url.search || url.hash) throw fail('仓库链接不能包含查询参数或锚点');
  const rawValue = value.trim();
  const authorityStart = rawValue.indexOf('://') + 3;
  const rawSlash = rawValue.indexOf('/', authorityStart);
  const rawPathPart = (rawSlash >= 0 ? rawValue.slice(rawSlash) : '').split(/[?#]/)[0];
  if (
    rawPathPart
      .split('/')
      .some((segment) => {
        const lower = segment.toLowerCase();
        return segment === '.' || segment === '..' || lower === '%2e' || lower === '%2e%2e';
      })
  ) {
    throw fail('仓库链接不能包含 . 或 .. 路径段');
  }
  let rawPath = url.pathname;
  while (rawPath.startsWith('/')) rawPath = rawPath.slice(1);
  while (rawPath.endsWith('/')) rawPath = rawPath.slice(0, -1);
  if (!rawPath) throw fail('仓库链接缺少 owner/repo');
  const segments = rawPath.split('/');
  if (segments.some((segment) => segment.length === 0)) throw fail('仓库链接路径非法');
  let decoded;
  try {
    decoded = segments.map((segment) => decodeURIComponent(segment));
  } catch {
    throw fail('仓库链接路径编码非法');
  }
  if (decoded.length < 2) throw fail('仓库链接格式应为 github.com/<owner>/<repo>');
  const owner = decoded[0];
  const repo = decoded[1].replace(/\.git$/i, '');
  if (!isValidGithubPart(owner) || !isValidGithubPart(repo)) throw fail('GitHub 仓库地址非法');
  let ref = 'HEAD';
  let subdir = null;
  let isTree = false;
  if (decoded.length === 2) {
    // repo root, default branch
  } else if (decoded[2] === 'tree') {
    isTree = true;
    if (decoded.length < 4) throw fail('tree 链接缺少 ref');
    ref = decoded[3];
    if (!GITHUB_REF_RE.test(ref) || ref === '.' || ref === '..') {
      throw fail('仓库 ref 非法: ' + JSON.stringify(ref));
    }
    if (decoded.length > 4) {
      const subRaw = decoded.slice(4).join('/');
      const checked = checkPackagePath(subRaw, { allowDirectory: false });
      if (!checked.ok) throw fail('仓库子目录路径非法（' + checked.message + '）');
      subdir = checked.path;
    }
  } else {
    throw fail('仓库链接格式应为 github.com/<owner>/<repo> 或 github.com/<owner>/<repo>/tree/<ref>[/<subdir>]');
  }
  const canonicalUrl =
    'https://github.com/' +
    repoLabel(owner, repo) +
    (isTree ? '/tree/' + ref + (subdir ? '/' + subdir : '') : '');
  return {
    owner,
    repo,
    ref,
    subdir,
    url: canonicalUrl,
    archiveUrl: 'https://codeload.github.com/' + owner + '/' + repo + '/zip/' + encodeURIComponent(ref),
  };
}

const GITHUB_CONTROL_RE = /[\u0000-\u001f\u007f]/;

/**
 * Parse a standard GitHub Release asset link:
 * https://github.com/<owner>/<repo>/releases/download/<tag...>/<asset>
 * Returns { owner, repo, tag, assetName, url } or null when the link is not a
 * plain, credential-free https GitHub release asset URL.
 */
export function parseGithubReleaseAssetUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  let url;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  if (url.username || url.password) return null;
  if (url.search || url.hash) return null;
  const host = url.hostname.toLowerCase();
  if (!isGithubHost(host)) return null;
  const rawPath = url.pathname;
  const rawParts = rawPath.replace(/^\/+/, '').split('/');
  if (rawParts.length < 6 || rawParts.some((part) => part === '')) return null;
  if (
    rawParts.some((part) => {
      const lower = part.toLowerCase();
      return part === '.' || part === '..' || lower === '%2e' || lower === '%2e%2e';
    })
  ) {
    return null;
  }
  let parts;
  try {
    parts = rawParts.map((part) => decodeURIComponent(part));
  } catch {
    return null;
  }
  if (parts[2] !== 'releases' || parts[3] !== 'download') return null;
  const owner = parts[0];
  const repo = parts[1];
  if (!isValidGithubPart(owner) || !isValidGithubPart(repo)) return null;
  const assetName = parts[parts.length - 1];
  const tagParts = parts.slice(4, parts.length - 1);
  if (tagParts.some((part) => part === '' || part === '.' || part === '..')) return null;
  const tag = tagParts.join('/').trim();
  if (!tag || tag === '.' || tag === '..' || tag.startsWith('-') || GITHUB_CONTROL_RE.test(tag)) return null;
  if (!assetName || assetName === '.' || assetName === '..') return null;
  if (assetName.includes('/') || assetName.includes('\\') || GITHUB_CONTROL_RE.test(assetName)) return null;
  const canonical =
    'https://github.com/' +
    owner +
    '/' +
    repo +
    '/releases/download/' +
    tagParts.map((part) => encodeURIComponent(part)).join('/') +
    '/' +
    encodeURIComponent(assetName);
  return { owner, repo, tag, assetName, url: canonical };
}

/**
 * Classify a resolved download URL: GitHub repo-shaped URLs become repository
 * archives, everything else stays a direct ZIP link.
 */
export function classifyDownloadUrl(resolvedUrl) {
  let url;
  try {
    url = new URL(resolvedUrl);
  } catch {
    return { kind: 'zip' };
  }
  const host = url.hostname.toLowerCase();
  if (!isGithubHost(host)) return { kind: 'zip' };
  let path = url.pathname;
  while (path.startsWith('/')) path = path.slice(1);
  while (path.endsWith('/')) path = path.slice(0, -1);
  const segments = path ? path.split('/') : [];
  if (segments.length === 2) return { kind: 'github-repo', repo: parseGithubRepoUrl(resolvedUrl) };
  if (segments.length >= 3 && (segments[2] === 'tree' || segments[2] === 'blob')) {
    return { kind: 'github-repo', repo: parseGithubRepoUrl(resolvedUrl) };
  }
  return { kind: 'zip' };
}

function repoLayoutFor(pkg) {
  if (!pkg || pkg.kind !== 'github-repo') return null;
  const repo = pkg.repo && typeof pkg.repo === 'object' ? pkg.repo : null;
  const archiveUrl = repo?.archiveUrl ?? pkg.archiveUrl ?? null;
  if (typeof archiveUrl !== 'string' || !archiveUrl) return null;
  return {
    type: 'github-repo',
    archiveUrl,
    subdir: typeof repo?.subdir === 'string' && repo.subdir ? repo.subdir : null,
    owner: typeof repo?.owner === 'string' ? repo.owner : null,
    repo: typeof repo?.repo === 'string' ? repo.repo : null,
    ref: typeof repo?.ref === 'string' ? repo.ref : null,
  };
}

export { repoLayoutFor };

/**
 * Unpack a GitHub repository archive into dir: strip the single top-level
 * directory, optionally descend into layout.subdir, then validate the plugin.
 */
export async function unpackRepoArchive({ archive, entries, dir, expectedName, layout }) {
  const tempExtract = await mkdtemp(join(dirname(dir), '.repo-extract-'));
  try {
    await extractZip(archive, entries, tempExtract);
    const topSegments = new Set();
    for (const entry of entries) {
      const first = entry.path.split('/')[0];
      if (first) topSegments.add(first);
    }
    if (topSegments.size !== 1) {
      throw new MarketplaceError('repo-archive-invalid', '仓库归档必须包含单一顶层目录', 400);
    }
    const top = [...topSegments][0];
    if (!entries.every((entry) => entry.path === top || entry.path.startsWith(top + '/'))) {
      throw new MarketplaceError('repo-archive-invalid', '仓库归档顶层目录结构异常', 400);
    }
    let rootDir = join(tempExtract, top);
    let subPrefix = top;
    if (layout.subdir) {
      const checked = checkPackagePath(layout.subdir, { allowDirectory: false });
      if (!checked.ok) {
        throw new MarketplaceError('repo-subdir-invalid', '仓库子目录路径非法: ' + checked.message, 400);
      }
      const subPath = checked.path;
      rootDir = join(rootDir, ...subPath.split('/'));
      subPrefix = top + '/' + subPath;
      let info;
      try {
        info = await stat(rootDir);
      } catch {
        throw new MarketplaceError('repo-subdir-invalid', '仓库中不存在子目录: ' + subPath, 400);
      }
      if (!info.isDirectory()) throw new MarketplaceError('repo-subdir-invalid', '仓库子目录不是目录: ' + subPath, 400);
    }
    const relEntries = [];
    for (const entry of entries) {
      if (entry.path === subPrefix) continue;
      if (!entry.path.startsWith(subPrefix + '/')) continue;
      const rel = entry.path.slice(subPrefix.length + 1);
      if (!rel) continue;
      relEntries.push({ ...entry, path: rel });
    }
    const report = await validateExtractedPackage({ rootDir, entries: relEntries, expectedName });
    const fileCount = relEntries.filter((entry) => !entry.isDirectory).length;
    await rm(dir, { recursive: true, force: true });
    await rename(rootDir, dir);
    return { entries: relEntries, report, fileCount };
  } finally {
    await rm(tempExtract, { recursive: true, force: true }).catch(() => {});
  }
}
