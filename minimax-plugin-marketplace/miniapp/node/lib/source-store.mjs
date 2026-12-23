import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { REPO_URL } from './about.mjs';
import { MarketplaceError } from './errors.mjs';
import { isPlainObject, stripBom } from './paths.mjs';
import { parseMarketplaceIndex } from './index-format.mjs';
import { mergeRepoListEntries, parseRepoListLines } from './repo-list.mjs';
import { compareFingerprints, pluginFingerprint } from './source-conflicts.mjs';
import { FETCH_TIMEOUT_MS, fetchAndValidateSource, fetchText, resolveSourceTarget } from './source-url.mjs';

const MAX_LIST_BYTES = 64 * 1024;
export const BUILTIN_LIST_ID = 'builtin-repo-list';
export const BUILTIN_LIST_FILENAME = 'minimax-plugin-repo-list.txt';
export const BUILTIN_REMOTE_LIST_BRANCHES = Object.freeze(['main', 'HEAD', 'master']);
export const BUILTIN_REMOTE_LIST_CACHE = 'builtin-repo-list.remote.txt';

/**
 * 内置订阅源的远程清单候选地址（官方仓库的 minimax-plugin-repo-list.txt）。
 * 分支按 main → HEAD → master 依次尝试（优先 main 分支顶层最新版），404 时继续下一个。
 */
export function builtinRemoteListUrls(repoUrl = REPO_URL) {
  let owner = '';
  let repo = '';
  try {
    const segments = new URL(repoUrl).pathname.split('/').filter((segment) => segment.length > 0);
    owner = segments[0] ?? '';
    repo = (segments[1] ?? '').replace(/\.git$/i, '');
  } catch {
    return [];
  }
  if (!owner || !repo) return [];
  return BUILTIN_REMOTE_LIST_BRANCHES.map(
    (branch) => 'https://raw.githubusercontent.com/' + owner + '/' + repo + '/' + branch + '/' + BUILTIN_LIST_FILENAME,
  );
}
const SOURCE_ID_RE = /^[A-Za-z0-9_-]+$/;
const ANY_SOURCE_ID_RE = /^[A-Za-z0-9_:-]{1,128}$/;
const CHILD_ID_RE = /^[A-Za-z0-9_-]{1,64}:[0-9a-f]{8}$/;

export function childSourceIdFor(parentId, key) {
  const hash = createHash('sha256').update(parentId + '\n' + key, 'utf8').digest('hex').slice(0, 8);
  return parentId + ':' + hash;
}

function sourceLabelFromUrl(urlValue) {
  try {
    const url = new URL(urlValue);
    const segments = url.pathname.split('/').filter((segment) => segment.length > 0);
    if (segments.length > 0) {
      const last = segments[segments.length - 1];
      try {
        return decodeURIComponent(last);
      } catch {
        return last;
      }
    }
    return url.hostname;
  } catch {
    return String(urlValue || '');
  }
}

function repoLabelFromUrl(repoUrl) {
  try {
    const url = new URL(repoUrl);
    const segments = url.pathname.split('/').filter((segment) => segment.length > 0);
    if (segments.length >= 2) return segments[0] + '/' + segments[1].replace(/\.git$/i, '');
    return segments.join('/') || url.href;
  } catch {
    return String(repoUrl || '');
  }
}

function cacheFileName(id) {
  if (SOURCE_ID_RE.test(id)) return id + '.json';
  return 'c_' + createHash('sha256').update(id, 'utf8').digest('hex').slice(0, 24) + '.json';
}

export function sourceIdFor(url) {
  return createHash('sha256').update(url, 'utf8').digest('hex').slice(0, 12);
}

/**
 * 把 GitHub 仓库根地址规范化为可比较的身份键（忽略大小写、www、.git 后缀与首尾斜杠）。
 * 非 GitHub 仓库根地址（索引 JSON、子目录、非 https）返回 null。
 */
export function repoIdentityKey(value) {
  if (typeof value !== 'string' || !value) return null;
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  const host = url.hostname.toLowerCase();
  if (host !== 'github.com' && host !== 'www.github.com') return null;
  if (url.username || url.password) return null;
  let path = url.pathname;
  while (path.startsWith('/')) path = path.slice(1);
  while (path.endsWith('/')) path = path.slice(0, -1);
  const segments = path ? path.split('/') : [];
  if (segments.length !== 2 || segments.some((segment) => segment.length === 0)) return null;
  const owner = segments[0];
  const repo = segments[1].replace(/\.git$/i, '');
  if (!owner || !repo) return null;
  return 'github:' + owner.toLowerCase() + '/' + repo.toLowerCase();
}

/**
 * 来源身份键：GitHub 仓库根地址复用 repoIdentityKey（忽略大小写、www、.git 与首尾斜杠）；
 * 其他地址按规范化 URL（协议/主机规范化、去掉首尾斜杠与空白）比较，路径大小写保持敏感。
 */
export function sourceIdentityKey(value) {
  const repoKey = repoIdentityKey(value);
  if (repoKey) return repoKey;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  let normalized = trimmed;
  try {
    normalized = new URL(trimmed).href;
  } catch {
    /* 非 URL 文本按原文比较 */
  }
  while (normalized.endsWith('/')) normalized = normalized.slice(0, -1);
  return normalized ? 'url:' + normalized : null;
}

/**
 * 已启用订阅源（list）的子仓库覆盖了同 URL 的独立索引源时，返回被覆盖源的 id 集合。
 * 覆盖关系每次动态计算，不持久化；订阅源停用/移除后独立源自动恢复。
 */
function coveringChildMap(sources) {
  const subscribed = new Map();
  for (const source of sources) {
    if (source.kind !== 'list' || source.enabled === false) continue;
    for (const child of source.children ?? []) {
      if (child.enabled === false) continue;
      const key = repoIdentityKey(child.repoUrl);
      if (key && !subscribed.has(key)) subscribed.set(key, child.id);
    }
  }
  const covered = new Map();
  if (subscribed.size === 0) return covered;
  for (const source of sources) {
    if (source.kind === 'list') continue;
    const key = repoIdentityKey(source.url);
    const childId = key ? subscribed.get(key) : null;
    if (childId) covered.set(source.id, childId);
  }
  return covered;
}

function coveredIndexSourceIds(sources) {
  return new Set(coveringChildMap(sources).keys());
}

function nowIso() {
  return new Date().toISOString();
}

function emptyChildFields() {
  return {
    author: null,
    homepage: null,
    description: null,
    error: null,
    errorCode: null,
    entryCount: 0,
    lastFetchedAt: null,
    enabled: true,
    conflictDisabled: false,
  };
}

function normalizeStoredChild(raw, parentId) {
  if (!isPlainObject(raw) || typeof raw.id !== 'string' || typeof raw.repoUrl !== 'string') return null;
  if (!CHILD_ID_RE.test(raw.id) || !raw.id.startsWith(parentId + ':')) return null;
  return {
    id: raw.id,
    repoUrl: raw.repoUrl,
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name : repoLabelFromUrl(raw.repoUrl),
    author: typeof raw.author === 'string' ? raw.author : null,
    homepage: typeof raw.homepage === 'string' ? raw.homepage : null,
    description: typeof raw.description === 'string' ? raw.description : null,
    error: typeof raw.error === 'string' ? raw.error : null,
    errorCode: typeof raw.errorCode === 'string' ? raw.errorCode : null,
    entryCount: Number.isInteger(raw.entryCount) ? raw.entryCount : 0,
    lastFetchedAt: typeof raw.lastFetchedAt === 'string' ? raw.lastFetchedAt : null,
    enabled: raw.enabled !== false,
    conflictDisabled: raw.conflictDisabled === true,
  };
}

function childPublic(child) {
  return {
    id: child.id,
    repoUrl: child.repoUrl,
    name: child.name,
    author: child.author,
    homepage: child.homepage,
    description: child.description,
    error: child.error,
    errorCode: child.errorCode,
    entryCount: child.entryCount,
    lastFetchedAt: child.lastFetchedAt,
    enabled: child.enabled !== false,
    conflictDisabled: child.conflictDisabled === true,
  };
}

export class SourceStore {
  constructor({
    dataDir,
    fetcher = fetchAndValidateSource,
    timeoutMs = FETCH_TIMEOUT_MS,
    settings = null,
    builtinListPath = null,
    remoteListUrls = [],
    remoteListCacheFileName = BUILTIN_REMOTE_LIST_CACHE,
    childConcurrency = 4,
  }) {
    this.dataDir = dataDir;
    this.cacheDir = join(dataDir, 'cache');
    this.filePath = join(dataDir, 'sources.json');
    this.fetcher = fetcher;
    this.timeoutMs = timeoutMs;
    this.settings = settings;
    this.builtinListPath = builtinListPath;
    // 远程内置清单候选地址（生产由 server.mjs 注入；单元测试默认关闭，避免真实网络）。
    this.remoteListUrls = Array.isArray(remoteListUrls) ? remoteListUrls.filter((url) => typeof url === 'string' && url) : [];
    this.remoteListCacheFileName = remoteListCacheFileName;
    this.remoteListCachePath = join(dataDir, remoteListCacheFileName);
    this.sources = [];
    this.cache = new Map();
    // 指纹缓存：sourceId -> { index, fingerprint }。索引更新/移除时失效，冲突报告复用。
    this._fingerprints = new Map();
    // 子项抓取并发上限（避免订阅源 500 个子仓库串行抓取）。
    this.childConcurrency = Number.isInteger(childConcurrency) && childConcurrency > 0 ? childConcurrency : 4;
    this._chain = Promise.resolve();
    this._abort = new AbortController();
  }

  /** 取消正在进行的抓取（服务关闭时调用）；后续子项会跳过网络请求。 */
  dispose() {
    this._abort.abort();
  }

  get signal() {
    return this._abort.signal;
  }

  async load() {
    await mkdir(this.cacheDir, { recursive: true });
    await this._loadFromDisk();
    this._ensureBuiltinSource();
    try {
      await this._reconcileFullDuplicates();
    } catch {
      /* startup reconciliation is best effort: no cache index means no operation */
    }
  }

  async _loadFromDisk() {
    let text;
    try {
      text = await readFile(this.filePath, 'utf8');
    } catch (err) {
      if (err?.code === 'ENOENT') {
        this.sources = [];
        return;
      }
      throw err;
    }
    try {
      const parsed = JSON.parse(stripBom(text));
      const list = Array.isArray(parsed) ? parsed : parsed?.sources;
      if (!Array.isArray(list)) {
        this.sources = [];
        return;
      }
      this.sources = list
        .filter((item) => isPlainObject(item) && typeof item.id === 'string' && typeof item.url === 'string')
        .map((item) => {
          const kind = item.kind === 'list' ? 'list' : 'index';
          const base = {
            id: item.id,
            url: item.url,
            kind,
            builtin: item.builtin === true || item.id === BUILTIN_LIST_ID,
            enabled: item.enabled !== false,
            addedAt: typeof item.addedAt === 'string' ? item.addedAt : null,
            lastFetchedAt: typeof item.lastFetchedAt === 'string' ? item.lastFetchedAt : null,
            error: typeof item.error === 'string' ? item.error : null,
            errorCode: typeof item.errorCode === 'string' ? item.errorCode : null,
            entryCount: Number.isInteger(item.entryCount) ? item.entryCount : 0,
            conflictDisabled: item.conflictDisabled === true,
            sourceInfo: isPlainObject(item.sourceInfo) ? item.sourceInfo : null,
            name: typeof item.name === 'string' ? item.name : null,
            children: [],
          };
          if (kind === 'list') {
            base.sourceInfo = null;
            base.name = base.name ?? sourceLabelFromUrl(item.url);
            const rawChildren = Array.isArray(item.children) ? item.children : [];
            base.children = rawChildren
              .map((child) => normalizeStoredChild(child, item.id))
              .filter(Boolean);
            base.entryCount = base.children.reduce((sum, child) => sum + (child.entryCount || 0), 0);
          }
          return base;
        });
    } catch {
      this.sources = [];
    }
  }

  _ensureBuiltinSource() {
    if (!this.builtinListPath) return;
    const existing = this.sources.find((source) => source.id === BUILTIN_LIST_ID);
    if (existing) {
      existing.builtin = true;
      existing.kind = 'list';
      existing.name = BUILTIN_LIST_FILENAME;
      existing.url = BUILTIN_LIST_FILENAME;
      existing.sourceInfo = null;
      if (existing.conflictDisabled !== true) existing.conflictDisabled = false;
      if (!Array.isArray(existing.children)) existing.children = [];
      return;
    }
    this.sources.unshift({
      id: BUILTIN_LIST_ID,
      url: BUILTIN_LIST_FILENAME,
      kind: 'list',
      builtin: true,
      enabled: true,
      addedAt: null,
      lastFetchedAt: null,
      error: null,
      errorCode: null,
      entryCount: 0,
      conflictDisabled: false,
      sourceInfo: null,
      name: BUILTIN_LIST_FILENAME,
      children: [],
    });
  }

  _enqueue(task) {
    const run = this._chain.then(task, task);
    this._chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  _raw(id) {
    return this.sources.find((source) => source.id === id) ?? null;
  }

  _resolveChild(id) {
    if (typeof id !== 'string' || !CHILD_ID_RE.test(id)) return null;
    for (const source of this.sources) {
      if (source.kind !== 'list') continue;
      const child = source.children.find((item) => item.id === id);
      if (child) return { parent: source, child };
    }
    return null;
  }

  rawList() {
    const covered = coveredIndexSourceIds(this.sources);
    return this.sources.filter((source) => !covered.has(source.id)).map((source) => ({ ...source }));
  }

  _public(source) {
    const isList = source.kind === 'list';
    const out = {
      id: source.id,
      url: source.url,
      kind: isList ? 'list' : 'index',
      builtin: source.builtin === true,
      enabled: source.enabled,
      addedAt: source.addedAt,
      lastFetchedAt: source.lastFetchedAt,
      error: source.error,
      errorCode: source.errorCode,
      entryCount: source.entryCount,
      conflictDisabled: source.conflictDisabled === true,
      name: isList ? source.name ?? null : source.sourceInfo?.name ?? null,
      author: isList ? null : source.sourceInfo?.author ?? null,
      sourceInfo: isList ? null : source.sourceInfo,
    };
    if (isList) {
      out.childCount = source.children.length;
      out.children = source.children.map(childPublic);
    }
    return out;
  }

  list() {
    const covered = coveredIndexSourceIds(this.sources);
    return this.sources.filter((source) => !covered.has(source.id)).map((source) => this._public(source));
  }

  get(id) {
    if (typeof id !== 'string') return null;
    const source = this._raw(id);
    if (source) return this._public(source);
    const found = this._resolveChild(id);
    if (!found) return null;
    const { parent, child } = found;
    return {
      id: child.id,
      url: child.repoUrl,
      repoUrl: child.repoUrl,
      kind: 'index',
      builtin: parent.builtin === true,
      enabled: parent.enabled !== false && child.enabled !== false,
      conflictDisabled: child.conflictDisabled === true,
      addedAt: parent.addedAt,
      lastFetchedAt: child.lastFetchedAt,
      error: child.error,
      errorCode: child.errorCode,
      entryCount: child.entryCount,
      name: child.name,
      author: child.author,
      sourceInfo: {
        name: child.name,
        author: child.author ?? null,
        homepage: child.homepage ?? null,
        description: child.description ?? null,
        i18n: {},
      },
      parentSourceId: parent.id,
      parentSourceName: parent.name ?? null,
      isChild: true,
    };
  }

  /**
   * 解析 sourceId 当前生效的索引来源与启用状态：
   * - 订阅子仓库：返回自身 id，enabled = 父订阅启用 && 子项启用（冲突禁用时为 false）；
   * - 被已启用订阅源子仓库覆盖的独立源：映射到覆盖它的子源 id（不再读永不刷新的旧缓存）；
   * - 其他顶层源：返回自身 id。
   * sourceId 已不存在（例如 marker 记录的是已删除的旧独立源）且提供 options.sourceUrl 时，
   * 按 URL 身份键回退匹配当前可见来源/订阅子仓库。
   * 返回 { id, enabled, conflictDisabled, source, matchedBy, coveredSourceId? } 或 null。
   */
  async resolveEffectiveSource(sourceId, options = {}) {
    const describe = (source, id, extra = {}) => ({
      id,
      enabled: source.enabled === true,
      conflictDisabled: source.conflictDisabled === true,
      source,
      matchedBy: 'id',
      ...extra,
    });
    const direct = this.get(sourceId);
    // 订阅源（list）只管理插件仓库源，不是内容来源：直查视为无仓库源，
    // 仅在提供 sourceUrl 时按 URL 回退（回退只匹配 child / 非 list 源）。
    if (!direct || direct.kind === 'list') return this._resolveBySourceUrl(options?.sourceUrl);
    if (direct.isChild) return describe(direct, sourceId);
    const coveringChildId = coveringChildMap(this.sources).get(sourceId);
    if (coveringChildId) {
      const child = this.get(coveringChildId);
      if (child) return describe(child, coveringChildId, { coveredSourceId: sourceId });
    }
    return describe(direct, sourceId);
  }

  /**
   * sourceId 查不到时按 sourceUrl 回退：
   * 1. 启用中的订阅子仓库（父订阅启用 && 子项启用 && 未冲突禁用）；
   * 2. 顶层仓库源（被订阅子仓库覆盖时映射到子源）；
   * 3. 仍无启用者时返回匹配到的禁用/冲突禁用/父订阅停用的源或子仓库（供 update 报 source-disabled）。
   * 都匹配不到返回 null（与旧行为一致）。
   */
  _resolveBySourceUrl(sourceUrl) {
    const key = sourceIdentityKey(sourceUrl);
    if (!key) return null;
    const describe = (source, id, extra = {}) => ({
      id,
      enabled: source.enabled === true,
      conflictDisabled: source.conflictDisabled === true,
      source,
      matchedBy: 'url',
      ...extra,
    });
    const matchChildren = (predicate) => {
      for (const parent of this.sources) {
        if (parent.kind !== 'list') continue;
        for (const child of parent.children ?? []) {
          if (sourceIdentityKey(child.repoUrl) !== key) continue;
          const pub = this.get(child.id);
          if (pub && predicate(pub)) return describe(pub, child.id);
        }
      }
      return null;
    };
    const matchTopLevel = (predicate) => {
      const covered = coveringChildMap(this.sources);
      for (const source of this.sources) {
        if (source.kind === 'list') continue;
        if (sourceIdentityKey(source.url) !== key) continue;
        const pub = this.get(source.id);
        if (!pub) continue;
        const coveringChildId = covered.get(source.id);
        if (coveringChildId) {
          const child = this.get(coveringChildId);
          if (child && predicate(child)) {
            return describe(child, coveringChildId, { coveredSourceId: source.id });
          }
        }
        if (predicate(pub)) return describe(pub, source.id);
      }
      return null;
    };
    const enabled = (pub) => pub.enabled === true;
    return matchChildren(enabled) ?? matchTopLevel(enabled) ?? matchChildren(() => true) ?? matchTopLevel(() => true);
  }

  async persist() {
    await mkdir(this.dataDir, { recursive: true });
    const payload = { schemaVersion: 1, updatedAt: nowIso(), sources: this.sources };
    const tmpPath = join(this.dataDir, '.sources.json.' + process.pid + '.' + randomUUID() + '.tmp');
    try {
      await writeFile(tmpPath, JSON.stringify(payload, null, 2) + '\n', 'utf8');
      await rename(tmpPath, this.filePath);
    } catch (err) {
      await rm(tmpPath, { force: true }).catch(() => {});
      throw err;
    }
  }

  /** 抓取后统一收尾：仅在冲突协调没有落盘时补一次 persist，避免连续重复写盘。 */
  async _persistAfterReconcile(reconcileOptions = {}) {
    const result = await this._reconcileFullDuplicates(reconcileOptions);
    if (!result.changed) await this.persist();
    return result;
  }

  add(rawUrl) {
    const target = resolveSourceTarget(rawUrl);
    return this._enqueue(async () => {
      const targetKey = repoIdentityKey(target.url);
      if (targetKey) {
        let coveringParent = null;
        let coveringChildId = null;
        for (const source of this.sources) {
          if (source.kind !== 'list' || source.enabled === false) continue;
          for (const child of source.children ?? []) {
            if (child.enabled === false) continue;
            if (repoIdentityKey(child.repoUrl) !== targetKey) continue;
            coveringParent = source;
            coveringChildId = child.id;
            break;
          }
          if (coveringParent) break;
        }
        if (coveringParent) {
          await this._fetchInto(coveringParent);
          await this._persistAfterReconcile();
          const fresh = this.get(coveringChildId);
          if (fresh) return fresh;
        }
      }
      const existing = this.sources.find((source) => source.url === target.url);
      if (existing) {
        await this._fetchInto(existing);
        await this._persistAfterReconcile();
        return this._public(existing);
      }
      const kind = target.kind === 'list' ? 'list' : 'index';
      const source = {
        id: sourceIdFor(target.url),
        url: target.url,
        kind,
        enabled: true,
        conflictDisabled: false,
        addedAt: nowIso(),
        lastFetchedAt: null,
        error: null,
        errorCode: null,
        entryCount: 0,
        sourceInfo: null,
        name: kind === 'list' ? sourceLabelFromUrl(target.url) : null,
        children: [],
      };
      if (this._raw(source.id)) source.id = sourceIdFor(target.url + '#' + randomUUID());
      this.sources.push(source);
      await this._fetchInto(source);
      // 新源保留在列表末尾；与已启用源完全重合时由协调逻辑自动禁用（enabled=false、conflictDisabled=true）。
      await this._persistAfterReconcile();
      return this._public(source);
    });
  }

  _applySourceError(source, err) {
    source.error = err?.message ? String(err.message) : String(err);
    source.errorCode = err instanceof MarketplaceError ? err.code : 'fetch-failed';
    if (!source.lastFetchedAt) {
      if (source.kind === 'list') {
        source.entryCount = (source.children ?? []).reduce((sum, child) => sum + (child.entryCount || 0), 0);
      } else {
        source.sourceInfo = null;
        source.entryCount = 0;
      }
    }
  }

  async _writeIndexCache(sourceId, extra, index, baseUrl, fetchUrl, fetchedAt) {
    const cachePayload = {
      schemaVersion: 1,
      sourceId,
      ...extra,
      baseUrl,
      fetchUrl,
      fetchedAt,
      index,
    };
    await mkdir(this.cacheDir, { recursive: true });
    const fileName = cacheFileName(sourceId);
    const tmpPath = join(this.cacheDir, '.' + fileName + '.' + randomUUID() + '.tmp');
    try {
      await writeFile(tmpPath, JSON.stringify(cachePayload), 'utf8');
      await rename(tmpPath, join(this.cacheDir, fileName));
    } catch (err) {
      await rm(tmpPath, { force: true }).catch(() => {});
      throw err;
    }
    this.cache.set(sourceId, index);
    this._fingerprints.delete(sourceId);
  }

  /** 丢弃某个源 id 的索引缓存（内存、磁盘与指纹），用于类型切换后清理过期内容。 */
  async _dropIndexCache(id) {
    this.cache.delete(id);
    this._fingerprints.delete(id);
    await rm(join(this.cacheDir, cacheFileName(id)), { force: true }).catch(() => {});
  }

  /**
   * 插件指纹（插件名集合 + name@latestVersion 集合）按索引对象身份缓存，
   * 来源冲突报告与完全重合判定复用，避免每次请求重复排序/建 Set。
   */
  _fingerprintFor(id, index) {
    const cached = this._fingerprints.get(id);
    if (cached && cached.index === index) return cached.fingerprint;
    const fingerprint = pluginFingerprint(index);
    this._fingerprints.set(id, { index, fingerprint });
    return fingerprint;
  }

  /**
   * 有界并发执行；aborted 后不再启动新任务（已在跑的任务自行结束）。
   * 结果通过 worker 写回各自对象，顺序由调用方数组保持不变。
   */
  async _runPool(items, limit, worker) {
    let next = 0;
    const runner = async () => {
      while (next < items.length) {
        if (this.signal.aborted) return;
        const item = items[next];
        next += 1;
        await worker(item);
      }
    };
    const runners = [];
    const count = Math.min(Math.max(1, limit), items.length);
    for (let i = 0; i < count; i += 1) runners.push(runner());
    await Promise.all(runners);
  }

  async _fetchIndexInto(source, extra = {}) {
    const fetchedAt = nowIso();
    try {
      const result = await this.fetcher(source.url, {
        timeoutMs: this.timeoutMs,
        settings: this.settings,
        signal: this.signal,
      });
      await this._writeIndexCache(source.id, extra, result.index, result.baseUrl, result.fetchUrl, fetchedAt);
      // list -> index 类型切换：旧订阅子仓库的缓存与指纹一并清理。
      const staleChildren = source.kind === 'list' ? source.children ?? [] : [];
      source.kind = 'index';
      source.name = null;
      source.children = [];
      for (const child of staleChildren) await this._dropIndexCache(child.id);
      source.sourceInfo = result.index.sourceInfo;
      source.entryCount = Object.keys(result.index.plugins).length;
      source.lastFetchedAt = fetchedAt;
      source.error = null;
      source.errorCode = null;
    } catch (err) {
      this._applySourceError(source, err);
    }
    return source;
  }

  async _fetchListTextInto(source, listInput, prefetchedAt) {
    // index -> list 类型切换：旧索引缓存不再代表该源内容，清掉避免后续误读。
    if (source.kind !== 'list') await this._dropIndexCache(source.id);
    source.kind = 'list';
    if (!source.name) source.name = sourceLabelFromUrl(source.url);
    source.sourceInfo = null;
    let text;
    let fetchedAt = prefetchedAt ?? null;
    const preParsedEntries = Array.isArray(listInput.entries) ? listInput.entries : null;
    if (!preParsedEntries) {
      try {
        if (typeof listInput.fetchedText === 'string') {
          text = listInput.fetchedText;
        } else {
          const fetched = await fetchText(listInput.fetchUrl, {
            timeoutMs: this.timeoutMs,
            maxBytes: MAX_LIST_BYTES,
            label: '仓库清单',
            tooLargeCode: 'repo-list-too-large',
            settings: this.settings,
            signal: this.signal,
          });
          text = fetched.text;
          fetchedAt = nowIso();
        }
      } catch (err) {
        this._applySourceError(source, err);
        return source;
      }
    }
    let entries;
    if (preParsedEntries) {
      entries = preParsedEntries;
    } else {
      try {
        entries = parseRepoListLines(text).entries;
      } catch (err) {
        this._applySourceError(source, err);
        return source;
      }
    }
    const previous = new Map((source.children ?? []).map((child) => [child.id, child]));
    const children = [];
    const fetchTasks = [];
    let validCount = 0;
    for (const entry of entries) {
      const hashKey = entry.valid ? entry.repoUrl : 'invalid:' + entry.raw;
      const id = childSourceIdFor(source.id, hashKey);
      const prev = previous.get(id) ?? null;
      if (!entry.valid) {
        children.push({
          id,
          repoUrl: entry.raw,
          name: entry.raw,
          ...emptyChildFields(),
          error: entry.error || '仓库清单行非法',
          errorCode: entry.errorCode || 'invalid-repo-url',
        });
        continue;
      }
      validCount += 1;
      const child = {
        id,
        repoUrl: entry.repoUrl,
        name: prev?.name || repoLabelFromUrl(entry.repoUrl),
        author: prev?.author ?? null,
        homepage: prev?.homepage ?? null,
        description: prev?.description ?? null,
        enabled: prev?.enabled !== false,
        conflictDisabled: prev?.conflictDisabled === true,
        // 停用/冲突禁用的子仓库保留上次结果（含错误与计数），本次不抓取也不更新 lastFetchedAt。
        error: prev?.error ?? null,
        errorCode: prev?.errorCode ?? null,
        entryCount: prev?.entryCount ?? 0,
        lastFetchedAt: prev?.lastFetchedAt ?? null,
      };
      children.push(child);
      if (child.enabled && !child.conflictDisabled) fetchTasks.push(child);
    }
    await this._runPool(fetchTasks, this.childConcurrency, async (child) => {
      const childFetchedAt = nowIso();
      try {
        const result = await this.fetcher(child.repoUrl, {
          timeoutMs: this.timeoutMs,
          settings: this.settings,
          signal: this.signal,
        });
        const index = result.index;
        await this._writeIndexCache(
          child.id,
          { parentSourceId: source.id, url: child.repoUrl },
          index,
          result.baseUrl,
          result.fetchUrl,
          childFetchedAt,
        );
        child.name = index.sourceInfo.name;
        child.author = index.sourceInfo.author ?? null;
        child.homepage = index.sourceInfo.homepage ?? null;
        child.description = index.sourceInfo.description ?? null;
        child.entryCount = Object.keys(index.plugins).length;
        child.lastFetchedAt = childFetchedAt;
        child.error = null;
        child.errorCode = null;
      } catch (err) {
        // 主动取消不是抓取失败：保留上次结果，不写错误。
        if (this.signal.aborted && (err?.name === 'AbortError' || err?.name === 'TimeoutError')) return;
        child.error = err?.message ? String(err.message) : String(err);
        child.errorCode = err instanceof MarketplaceError ? err.code : 'fetch-failed';
      }
    });
    const keptIds = new Set(children.map((child) => child.id));
    for (const previousChild of source.children ?? []) {
      if (keptIds.has(previousChild.id)) continue;
      this.cache.delete(previousChild.id);
      this._fingerprints.delete(previousChild.id);
      await rm(join(this.cacheDir, cacheFileName(previousChild.id)), { force: true }).catch(() => {});
    }
    source.children = children;
    source.entryCount = children.reduce((sum, child) => sum + (child.entryCount || 0), 0);
    if (entries.length === 0) {
      source.error = null;
      source.errorCode = null;
      source.lastFetchedAt = fetchedAt ?? nowIso();
    } else if (validCount === 0) {
      source.error = '仓库清单中没有任何合法的 GitHub 仓库链接';
      source.errorCode = 'repo-list-empty';
      if (!source.lastFetchedAt) source.entryCount = 0;
    } else {
      source.error = null;
      source.errorCode = null;
      source.lastFetchedAt = fetchedAt ?? nowIso();
    }
    return source;
  }

  async _readRemoteListCache() {
    let text;
    try {
      text = await readFile(this.remoteListCachePath, 'utf8');
    } catch {
      return [];
    }
    try {
      return parseRepoListLines(text).entries.filter((entry) => entry.valid);
    } catch {
      return [];
    }
  }

  async _writeRemoteListCache(text) {
    const tmpPath = join(this.dataDir, '.' + this.remoteListCacheFileName + '.' + randomUUID() + '.tmp');
    try {
      await writeFile(tmpPath, text, 'utf8');
      await rename(tmpPath, this.remoteListCachePath);
    } catch {
      await rm(tmpPath, { force: true }).catch(() => {});
    }
  }

  /**
   * 拉取远程内置清单（官方仓库的 minimax-plugin-repo-list.txt）。
   * 失败完全静默：远程不可用时优先使用 last-known-good 缓存，无缓存则视为空远程清单；
   * 绝不把错误写到内置订阅源上，也不影响本地清单与子仓库刷新。
   */
  async _fetchRemoteListEntries() {
    for (let index = 0; index < this.remoteListUrls.length; index += 1) {
      if (this.signal.aborted) break;
      let fetched;
      try {
        fetched = await fetchText(this.remoteListUrls[index], {
          timeoutMs: this.timeoutMs,
          maxBytes: MAX_LIST_BYTES,
          label: '远程仓库清单',
          tooLargeCode: 'repo-list-too-large',
          settings: this.settings,
          signal: this.signal,
        });
      } catch (err) {
        const isNotFound = err instanceof MarketplaceError && /HTTP 404\b/.test(err.message);
        if (isNotFound && index < this.remoteListUrls.length - 1) continue;
        break;
      }
      try {
        const entries = parseRepoListLines(fetched.text).entries.filter((entry) => entry.valid);
        await this._writeRemoteListCache(fetched.text);
        return entries;
      } catch {
        break;
      }
    }
    return this._readRemoteListCache();
  }

  async _fetchBuiltinListInto(source) {
    if (!this.builtinListPath) {
      this._applySourceError(source, new Error('内置订阅源文件不可用'));
      return source;
    }
    let text = '';
    try {
      text = await readFile(this.builtinListPath, 'utf8');
    } catch (err) {
      if (err?.code !== 'ENOENT') {
        this._applySourceError(source, err);
        return source;
      }
    }
    let localEntries;
    try {
      localEntries = parseRepoListLines(text).entries;
    } catch (err) {
      this._applySourceError(source, err);
      return source;
    }
    const remoteEntries = this.remoteListUrls.length > 0 ? await this._fetchRemoteListEntries() : [];
    const entries = mergeRepoListEntries(localEntries, remoteEntries);
    return this._fetchListTextInto(source, { entries }, nowIso());
  }

  async _fetchInto(source) {
    if (source.builtin === true) return this._fetchBuiltinListInto(source);
    let target;
    try {
      target = resolveSourceTarget(source.url);
    } catch (err) {
      this._applySourceError(source, err);
      return source;
    }
    if (target.kind === 'list') return this._fetchListTextInto(source, target, null);
    if (target.kind === 'sniff') {
      const fetchedAt = nowIso();
      let fetched;
      try {
        fetched = await fetchText(target.fetchUrl, {
          timeoutMs: this.timeoutMs,
          settings: this.settings,
          signal: this.signal,
        });
      } catch (err) {
        this._applySourceError(source, err);
        return source;
      }
      const text = stripBom(fetched.text);
      if (text.trimStart().startsWith('{')) {
        let json;
        try {
          json = JSON.parse(text);
        } catch (err) {
          this._applySourceError(
            source,
            new MarketplaceError('source-parse-failed', 'minimax-plugin-bazaar.json 不是合法 JSON: ' + (err?.message ?? err), 400),
          );
          return source;
        }
        let index;
        try {
          index = parseMarketplaceIndex(json, new URL('.', fetched.url).href);
        } catch (err) {
          this._applySourceError(source, err);
          return source;
        }
        await this._writeIndexCache(source.id, {}, index, new URL('.', fetched.url).href, fetched.url, fetchedAt);
        const staleChildren = source.kind === 'list' ? source.children ?? [] : [];
        source.kind = 'index';
        source.name = null;
        source.children = [];
        for (const child of staleChildren) await this._dropIndexCache(child.id);
        source.sourceInfo = index.sourceInfo;
        source.entryCount = Object.keys(index.plugins).length;
        source.lastFetchedAt = fetchedAt;
        source.error = null;
        source.errorCode = null;
        return source;
      }
      return this._fetchListTextInto(source, { url: target.url, fetchedText: text }, fetchedAt);
    }
    return this._fetchIndexInto(source);
  }

  async readIndex(id) {
    if (typeof id !== 'string' || !ANY_SOURCE_ID_RE.test(id)) return null;
    // 订阅源没有插件索引：防御性隔离，不读取可能残留的旧缓存。
    const owner = this._raw(id);
    if (owner && owner.kind === 'list') return null;
    if (this.cache.has(id)) return this.cache.get(id);
    let text;
    try {
      text = await readFile(join(this.cacheDir, cacheFileName(id)), 'utf8');
    } catch {
      return null;
    }
    try {
      const payload = JSON.parse(stripBom(text));
      const index = payload?.index;
      if (!isPlainObject(index) || index.schemaVersion !== 1 || !isPlainObject(index.plugins) || !isPlainObject(index.sourceInfo)) {
        return null;
      }
      this.cache.set(id, index);
      return index;
    } catch {
      return null;
    }
  }

  refresh(id) {
    return this._enqueue(async () => {
      const source = this._raw(id);
      if (source) {
        await this._fetchInto(source);
        await this._persistAfterReconcile();
        return this._public(source);
      }
      const found = this._resolveChild(id);
      if (!found) throw new MarketplaceError('source-not-found', '源不存在', 404);
      await this._fetchInto(found.parent);
      await this._persistAfterReconcile();
      const fresh = this._resolveChild(id);
      if (fresh) return this.get(id);
      return this._public(found.parent);
    });
  }

  setEnabled(id, enabled) {
    if (typeof enabled !== 'boolean') throw new MarketplaceError('invalid-request', 'enabled 必须是布尔值', 400);
    return this._enqueue(async () => {
      const source = this._raw(id);
      if (source) {
        source.enabled = enabled;
        source.conflictDisabled = false;
        if (enabled === true) {
          // 手动启用优先保留该源，协调结果与启用状态一起落盘（必要时一次写盘）。
          await this._persistAfterReconcile({ preferKeepId: source.id });
        } else {
          await this.persist();
        }
        return this._public(source);
      }
      const found = this._resolveChild(id);
      if (!found) throw new MarketplaceError('source-not-found', '源不存在', 404);
      const { child } = found;
      child.enabled = enabled;
      child.conflictDisabled = false;
      if (enabled === true) {
        await this._persistAfterReconcile({ preferKeepId: child.id });
      } else {
        await this.persist();
      }
      return this.get(child.id);
    });
  }

  /**
   * 可见插件仓库源（跳过被订阅源覆盖的独立源）及有效启停状态，按 this.sources 顺序排列。
   */
  _collectSourceRefs() {
    const covered = coveredIndexSourceIds(this.sources);
    const refs = [];
    for (const source of this.sources) {
      if (covered.has(source.id)) continue;
      if (source.kind === 'list') {
        for (const child of source.children ?? []) {
          refs.push({
            kind: 'child',
            id: child.id,
            name: child.name || child.repoUrl,
            url: child.repoUrl,
            author: child.author ?? null,
            homepage: child.homepage ?? null,
            parent: source,
            ref: child,
            effectiveEnabled: source.enabled !== false && child.enabled !== false,
            conflictDisabled: child.conflictDisabled === true,
          });
        }
        continue;
      }
      refs.push({
        kind: 'source',
        id: source.id,
        name: source.sourceInfo?.name ?? source.name ?? source.url,
        url: source.url,
        author: source.sourceInfo?.author ?? null,
        homepage: source.sourceInfo?.homepage ?? null,
        parent: null,
        ref: source,
        effectiveEnabled: source.enabled !== false,
        conflictDisabled: source.conflictDisabled === true,
      });
    }
    return refs;
  }

  async _indexedRefs() {
    const refs = this._collectSourceRefs();
    const out = [];
    for (const ref of refs) {
      const index = await this.readIndex(ref.id);
      if (!index) continue;
      out.push({ ...ref, index });
    }
    return out;
  }

  /**
   * 订阅源下的子仓库缓存索引（缺失/拉取失败的子仓库忽略），按 children 顺序。
   * 与子项当前是否启用/冲突禁用无关：以订阅源声明的仓库内容为准。
   */
  async _listChildIndexes(source) {
    const indexes = [];
    for (const child of source.children ?? []) {
      const index = await this.readIndex(child.id);
      if (index) indexes.push(index);
    }
    return indexes;
  }

  /**
   * 订阅源的聚合索引：同插件名跨子仓库合并 releases（版本取并集），
   * 交给 pluginFingerprint 时自然取每个插件的最高版本。
   */
  _listAggregateIndex(source, indexes) {
    const plugins = {};
    for (const index of indexes) {
      const entries = index && index.plugins && typeof index.plugins === 'object' ? index.plugins : {};
      for (const [name, plugin] of Object.entries(entries)) {
        const releases = plugin && typeof plugin === 'object' && plugin.releases && typeof plugin.releases === 'object' ? Object.keys(plugin.releases) : [];
        if (releases.length === 0) continue;
        const merged = plugins[name] ?? (plugins[name] = { releases: {} });
        for (const version of releases) merged.releases[version] = {};
      }
    }
    return { schemaVersion: 1, sourceInfo: { name: source.name ?? '', author: '' }, plugins };
  }

  /** 订阅源指纹（按其子仓库索引对象身份缓存）：任一子仓库索引被刷新/移除后自动重算。 */
  _listFingerprintFor(source, indexes) {
    const key = 'list:' + source.id;
    const cached = this._fingerprints.get(key);
    if (cached && cached.indexes.length === indexes.length && cached.indexes.every((index, i) => index === indexes[i])) {
      return cached.fingerprint;
    }
    const fingerprint = pluginFingerprint(this._listAggregateIndex(source, indexes));
    this._fingerprints.set(key, { indexes, fingerprint });
    return fingerprint;
  }

  /**
   * 顶层订阅源引用（用于 list-vs-list 冲突检测与完全重合协调），按 this.sources 顺序。
   * fingerprint 为聚合其全部子仓库缓存索引后的插件指纹。
   */
  async _listRefs() {
    const refs = [];
    for (const source of this.sources) {
      if (source.kind !== 'list') continue;
      const indexes = await this._listChildIndexes(source);
      refs.push({
        kind: 'list',
        id: source.id,
        name: source.name || source.url,
        url: source.url,
        author: null,
        homepage: null,
        parent: null,
        ref: source,
        effectiveEnabled: source.enabled !== false,
        conflictDisabled: source.conflictDisabled === true,
        fingerprint: this._listFingerprintFor(source, indexes),
      });
    }
    return refs;
  }

  /** 比较两个引用的插件指纹：仓库源/子仓库读索引缓存，订阅源用聚合指纹。 */
  _compareRefs(a, b) {
    const fingerprintA = a.fingerprint ?? this._fingerprintFor(a.id, a.index);
    const fingerprintB = b.fingerprint ?? this._fingerprintFor(b.id, b.index);
    return compareFingerprints(fingerprintA, fingerprintB);
  }

  /**
   * 在已启用引用集合中按完全重合连通分量协调：保留 preferKeepId（命中分量时）
   * 或顺序最靠前者，其余置 enabled=false、conflictDisabled=true。
   * 返回被自动禁用的 id 列表。
   */
  _reconcileComponents(refs, preferKeepId) {
    const adjacency = refs.map(() => []);
    for (let i = 0; i < refs.length; i += 1) {
      for (let j = i + 1; j < refs.length; j += 1) {
        const result = this._compareRefs(refs[i], refs[j]);
        if (result?.fullDuplicate) {
          adjacency[i].push(j);
          adjacency[j].push(i);
        }
      }
    }
    const seen = new Set();
    const disabledIds = [];
    for (let start = 0; start < refs.length; start += 1) {
      if (seen.has(start) || adjacency[start].length === 0) continue;
      const component = [];
      const stack = [start];
      seen.add(start);
      while (stack.length > 0) {
        const current = stack.pop();
        component.push(current);
        for (const neighbor of adjacency[current]) {
          if (seen.has(neighbor)) continue;
          seen.add(neighbor);
          stack.push(neighbor);
        }
      }
      if (component.length < 2) continue;
      component.sort((a, b) => a - b);
      let keep = preferKeepId ? component.find((idx) => refs[idx].id === preferKeepId) : undefined;
      if (keep === undefined) keep = component[0];
      for (const idx of component) {
        if (idx === keep) continue;
        const ref = refs[idx];
        ref.ref.enabled = false;
        ref.ref.conflictDisabled = true;
        disabledIds.push(ref.id);
      }
    }
    return disabledIds;
  }

  /**
   * 完全重合（插件名集合与各插件最新版本完全一致）的来源只保留一个：
   * 第一阶段协调顶层订阅源（聚合指纹），第二阶段协调仓库源/子仓库。
   * - 手动启用（setEnabled）传 preferKeepId：保留被启用者，其余自动禁用并标记 conflictDisabled；
   * - 刷新/启动协调不传：保留 this.sources 顺序最靠前者（即先添加的）；
   * - 第一阶段禁用订阅源后，其子仓库有效启用状态为 false，不再进入第二阶段启用集。
   * add() 新增的源同样参与协调：与已启用源完全重合时被自动禁用并标记 conflictDisabled。
   */
  async _reconcileFullDuplicates({ preferKeepId = null } = {}) {
    const listRefs = (await this._listRefs()).filter((ref) => ref.effectiveEnabled);
    const disabledIds = this._reconcileComponents(listRefs, preferKeepId);
    const refs = (await this._indexedRefs()).filter((ref) => ref.effectiveEnabled);
    disabledIds.push(...this._reconcileComponents(refs, preferKeepId));
    if (disabledIds.length > 0) await this.persist();
    return { changed: disabledIds.length > 0, disabledIds };
  }

  _describeConflictRef(ref) {
    return {
      id: ref.id,
      name: ref.name,
      url: ref.url,
      kind: ref.kind,
      enabled: ref.effectiveEnabled,
      conflictDisabled: ref.conflictDisabled,
      parentSourceId: ref.parent?.id ?? null,
      parentSourceName: ref.parent ? ref.parent.name ?? ref.parent.url : null,
      parentBuiltin: ref.parent?.builtin === true,
      author: ref.author,
      homepage: ref.homepage,
    };
  }

  /** 单个冲突对（无冲突返回 null）：同时启用或已自动解决（一侧被禁用）的重合对。 */
  _conflictPair(a, b) {
    const result = this._compareRefs(a, b);
    if (!result) return null;
    const bothEnabled = a.effectiveEnabled && b.effectiveEnabled;
    const aDisabled = a.conflictDisabled && !a.effectiveEnabled && b.effectiveEnabled;
    const bDisabled = b.conflictDisabled && !b.effectiveEnabled && a.effectiveEnabled;
    const resolved = result.fullDuplicate && !bothEnabled && (aDisabled || bDisabled);
    if (!bothEnabled && !resolved) return null;
    return {
      id: a.id + '::' + b.id,
      sourceA: this._describeConflictRef(a),
      sourceB: this._describeConflictRef(b),
      nameOverlap: result.nameOverlap,
      versionOverlap: result.versionOverlap,
      sharedNameCount: result.sharedNameCount,
      sharedVersionCount: result.sharedVersionCount,
      fullDuplicate: result.fullDuplicate,
      active: bothEnabled && !resolved,
      autoDisabledSourceId: resolved ? (aDisabled ? a.id : b.id) : null,
    };
  }

  /**
   * 当前来源冲突报告（只读）：仓库源/子仓库两两冲突，加上顶层订阅源的 list-vs-list 冲突。
   */
  async conflictReport() {
    const conflicts = [];
    const collect = (refs) => {
      for (let i = 0; i < refs.length; i += 1) {
        for (let j = i + 1; j < refs.length; j += 1) {
          const pair = this._conflictPair(refs[i], refs[j]);
          if (pair) conflicts.push(pair);
        }
      }
    };
    collect(await this._indexedRefs());
    collect(await this._listRefs());
    return conflicts;
  }

  remove(id) {
    return this._enqueue(async () => {
      const target = this.sources.find((source) => source.id === id);
      if (target && (id === BUILTIN_LIST_ID || target.builtin === true)) {
        throw new MarketplaceError('builtin-source-readonly', '内置订阅源不能删除', 400);
      }
      const index = this.sources.findIndex((source) => source.id === id);
      if (index < 0) throw new MarketplaceError('source-not-found', '源不存在', 404);
      const [removed] = this.sources.splice(index, 1);
      this.cache.delete(removed.id);
      this._fingerprints.delete(removed.id);
      if (removed.kind === 'list') {
        for (const child of removed.children ?? []) {
          this.cache.delete(child.id);
          this._fingerprints.delete(child.id);
          await rm(join(this.cacheDir, cacheFileName(child.id)), { force: true }).catch(() => {});
        }
      }
      await this.persist();
      if (SOURCE_ID_RE.test(removed.id)) await rm(join(this.cacheDir, removed.id + '.json'), { force: true });
      return { ok: true, id: removed.id };
    });
  }
}
