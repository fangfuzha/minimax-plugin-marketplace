import { MarketplaceError } from './errors.mjs';
import { isGithubHost, isValidGithubPart, repoLabel } from './github.mjs';
import { stripBom } from './paths.mjs';

const MAX_LIST_BYTES = 64 * 1024;
const MAX_LIST_ENTRIES = 500;

function parseRepoListEntry(line) {
  const invalid = (message) => ({ raw: line, repoUrl: null, valid: false, error: message, errorCode: 'invalid-repo-url' });
  let url;
  try {
    url = new URL(line);
  } catch {
    return invalid('仓库清单行不是合法 URL: ' + line);
  }
  if (url.protocol !== 'https:') return invalid('仅支持 https 仓库链接: ' + line);
  if (url.username || url.password) return invalid('仓库链接不能包含凭据: ' + line);
  const host = url.hostname.toLowerCase();
  if (!isGithubHost(host)) return invalid('仅支持 github.com 仓库链接: ' + line);
  if (url.search || url.hash) return invalid('仓库链接不能包含查询参数或锚点: ' + line);
  let path = url.pathname;
  while (path.startsWith('/')) path = path.slice(1);
  while (path.endsWith('/')) path = path.slice(0, -1);
  const segments = path ? path.split('/') : [];
  if (segments.length !== 2 || segments.some((segment) => segment.length === 0)) {
    return invalid('仓库链接格式应为 https://github.com/<owner>/<repo>: ' + line);
  }
  const owner = segments[0];
  const repo = segments[1].replace(/\.git$/i, '');
  if (!isValidGithubPart(owner) || !isValidGithubPart(repo)) return invalid('GitHub 仓库地址非法: ' + line);
  return {
    raw: line,
    repoUrl: 'https://github.com/' + repoLabel(owner, repo),
    valid: true,
    error: null,
    errorCode: null,
  };
}

/**
 * Parse a repository list text file into entries (including invalid entries).
 * Throws repo-list-too-large / repo-list-too-many for file-level limit violations.
 */
export function parseRepoListLines(text) {
  const sourceText = stripBom(typeof text === 'string' ? text : '');
  if (Buffer.byteLength(sourceText, 'utf8') > MAX_LIST_BYTES) {
    throw new MarketplaceError('repo-list-too-large', '仓库清单超过大小上限 ' + MAX_LIST_BYTES + ' 字节', 400);
  }
  const rawLines = [];
  for (const line of sourceText.split(/\r?\n/)) {
    let work = line;
    const hashIndex = work.indexOf('#');
    if (hashIndex >= 0) work = work.slice(0, hashIndex);
    work = work.trim();
    if (work) rawLines.push(work);
  }
  if (rawLines.length > MAX_LIST_ENTRIES) {
    throw new MarketplaceError(
      'repo-list-too-many',
      '仓库清单条目数 ' + rawLines.length + ' 超过上限 ' + MAX_LIST_ENTRIES,
      400,
    );
  }
  const entries = [];
  const seen = new Set();
  for (const line of rawLines) {
    const entry = parseRepoListEntry(line);
    const key = entry.valid ? entry.repoUrl.toLowerCase() : 'invalid:' + line;
    if (seen.has(key)) continue;
    seen.add(key);
    entries.push(entry);
  }
  return { entries };
}

export const MAX_REPO_LIST_ENTRIES = MAX_LIST_ENTRIES;

/**
 * Merge local and remote repository list entries.
 * - Local entries (including invalid lines) always stay first and keep their order.
 * - Remote entries are appended only when valid and not already present
 *   (dedupe by lower-cased repoUrl).
 * - When the merged list would exceed the entry limit, fall back to local entries only,
 *   so remote content can never break an otherwise valid local list.
 */
export function mergeRepoListEntries(localEntries, remoteEntries, { maxEntries = MAX_LIST_ENTRIES } = {}) {
  const local = Array.isArray(localEntries) ? localEntries.slice() : [];
  const merged = local.slice();
  const seen = new Set();
  for (const entry of merged) {
    if (entry?.valid === true && typeof entry.repoUrl === 'string') seen.add(entry.repoUrl.toLowerCase());
  }
  for (const entry of Array.isArray(remoteEntries) ? remoteEntries : []) {
    if (entry?.valid !== true || typeof entry.repoUrl !== 'string') continue;
    const key = entry.repoUrl.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push({ raw: entry.raw, repoUrl: entry.repoUrl, valid: true, error: null, errorCode: null });
  }
  return merged.length > maxEntries ? local : merged;
}

export function parseRepoListText(text) {
  const { entries } = parseRepoListLines(text);
  if (entries.length > 0 && !entries.some((entry) => entry.valid)) {
    throw new MarketplaceError('repo-list-empty', '仓库清单中没有任何合法的 GitHub 仓库链接', 400);
  }
  return entries;
}
