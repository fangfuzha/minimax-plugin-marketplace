import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { MarketplaceError } from './errors.mjs';
import { isGithubHost, isValidGithubPart } from './github.mjs';
import { parseMarketplaceIndex } from './index-format.mjs';
import { buildFetchPlans, safeFetch, shouldFallbackFromProxy } from './net.mjs';
import { stripBom } from './paths.mjs';

export const FETCH_TIMEOUT_MS = 30_000;
const MAX_INDEX_BYTES = 8 * 1024 * 1024;
const GITHUB_BRANCHES = ['HEAD', 'main', 'master'];

const GITHUB_RAW_HOST = 'raw.githubusercontent.com';

export function isGithubRawHost(host) {
  return String(host ?? '').toLowerCase() === GITHUB_RAW_HOST;
}

/**
 * GitHub raw 主机默认允许 CDN 缓存；追加一次性 `_` 查询参数绕过缓存，
 * 非 raw.githubusercontent.com 的 URL 原样返回。
 */
export function withGithubRawCacheBuster(fetchUrl) {
  let parsed;
  try {
    parsed = new URL(fetchUrl);
  } catch {
    return fetchUrl;
  }
  if (!isGithubRawHost(parsed.hostname)) return fetchUrl;
  parsed.searchParams.set('_', Date.now().toString(36) + '-' + randomUUID().slice(0, 8));
  return parsed.href;
}

export function normalizeSourceUrlInput(input) {
  if (typeof input !== 'string') throw new MarketplaceError('invalid-source-url', '源地址必须是字符串', 400);
  const trimmed = input.trim();
  if (!trimmed) throw new MarketplaceError('invalid-source-url', '源地址不能为空', 400);
  return trimmed;
}

/** 合并超时与外部取消信号（旧运行时没有 AbortSignal.any 时手动桥接）。 */
export function combineAbortSignals(signal, timeoutMs) {
  const timeout = AbortSignal.timeout(timeoutMs);
  if (!signal) return timeout;
  if (typeof AbortSignal.any === 'function') return AbortSignal.any([timeout, signal]);
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal.aborted || timeout.aborted) controller.abort();
  else {
    signal.addEventListener('abort', abort, { once: true });
    timeout.addEventListener('abort', abort, { once: true });
  }
  return controller.signal;
}

export function resolveSourceTarget(rawUrl) {
  const value = normalizeSourceUrlInput(rawUrl);
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new MarketplaceError('invalid-source-url', '源地址不是合法 URL', 400);
  }
  if (url.username || url.password) {
    throw new MarketplaceError('invalid-source-url', '源地址不允许包含用户名或密码', 400);
  }
  if (url.protocol === 'file:') {
    if (process.env.MARKETPLACE_ALLOW_FILE !== '1') {
      throw new MarketplaceError('invalid-source-url', '仅测试环境（MARKETPLACE_ALLOW_FILE=1）允许 file:// 源地址', 400);
    }
    const lowerPath = url.pathname.toLowerCase();
    if (lowerPath.endsWith('.json')) {
      return {
        kind: 'file',
        url: url.href,
        candidates: [{ fetchUrl: url.href, baseUrl: new URL('.', url.href).href }],
      };
    }
    if (lowerPath.endsWith('.txt')) {
      return { kind: 'list', url: url.href, fetchUrl: url.href };
    }
    const dirHref = url.href.endsWith('/') ? url.href : url.href + '/';
    const fetchUrl = new URL('minimax-plugin-bazaar.json', dirHref).href;
    return { kind: 'file', url: dirHref, candidates: [{ fetchUrl, baseUrl: new URL('.', fetchUrl).href }] };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new MarketplaceError('invalid-source-url', '不支持的源地址协议: ' + url.protocol, 400);
  }
  const host = url.hostname.toLowerCase();
  const lowerPath = url.pathname.toLowerCase();
  if (lowerPath.endsWith('.txt')) {
    return { kind: 'list', url: url.href, fetchUrl: url.href };
  }
  if (isGithubHost(host)) {
    const segments = url.pathname.split('/').filter((segment) => segment.length > 0);
    if (segments.length !== 2) {
      throw new MarketplaceError('invalid-source-url', 'GitHub 源地址格式应为 https://github.com/<owner>/<repo>', 400);
    }
    const owner = segments[0];
    const repo = segments[1].replace(/\.git$/i, '');
    if (!isValidGithubPart(owner) || !isValidGithubPart(repo)) {
      throw new MarketplaceError('invalid-source-url', 'GitHub 仓库地址非法', 400);
    }
    return {
      kind: 'github',
      url: 'https://github.com/' + owner + '/' + repo,
      candidates: GITHUB_BRANCHES.map((branch) => ({
        fetchUrl: 'https://raw.githubusercontent.com/' + owner + '/' + repo + '/' + branch + '/minimax-plugin-bazaar.json',
        baseUrl: 'https://raw.githubusercontent.com/' + owner + '/' + repo + '/' + branch + '/',
      })),
    };
  }
  if (lowerPath.endsWith('.json')) {
    return { kind: 'json', url: url.href, candidates: [{ fetchUrl: url.href, baseUrl: new URL('.', url.href).href }] };
  }
  return { kind: 'sniff', url: url.href, fetchUrl: url.href };
}

export async function fetchText(
  fetchUrl,
  { timeoutMs = FETCH_TIMEOUT_MS, maxBytes = MAX_INDEX_BYTES, label = '索引文件', tooLargeCode = 'fetch-failed', settings = null, signal = null } = {},
) {
  let parsed;
  try {
    parsed = new URL(fetchUrl);
  } catch {
    throw new MarketplaceError('fetch-failed', label + '地址非法', 502);
  }
  if (parsed.protocol === 'file:') {
    let buffer;
    try {
      buffer = await readFile(parsed, { signal: AbortSignal.timeout(timeoutMs) });
    } catch (err) {
      const reason = err?.code === 'ENOENT' ? '文件不存在' : (err?.message ?? String(err));
      throw new MarketplaceError('fetch-failed', '读取' + label + '失败: ' + reason, 502);
    }
    if (buffer.length > maxBytes) throw new MarketplaceError(tooLargeCode, label + '超过大小上限', 502);
    return { text: buffer.toString('utf8'), url: parsed.href };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new MarketplaceError('fetch-failed', '不支持的索引协议: ' + parsed.protocol, 502);
  }
  const isGithubRaw = isGithubRawHost(parsed.hostname);
  const requestUrl = isGithubRaw ? withGithubRawCacheBuster(fetchUrl) : fetchUrl;
  const requestHeaders = {
    accept: 'application/json, text/plain, */*;q=0.1',
    'user-agent': 'minimax-plugin-marketplace/1.3',
  };
  if (isGithubRaw) {
    requestHeaders['cache-control'] = 'no-cache';
    requestHeaders.pragma = 'no-cache';
  }
  const plans = buildFetchPlans(requestUrl, {
    headers: requestHeaders,
    settings,
  });
  if (plans.length === 0) throw new MarketplaceError('fetch-failed', '不支持的索引协议: ' + parsed.protocol, 502);
  let response = null;
  let usedProxy = false;
  for (let index = 0; index < plans.length; index += 1) {
    const plan = plans[index];
    const hasFallback = index < plans.length - 1;
    let attempt;
    try {
      // 每跳重定向都重新校验目标地址（防 DNS 重绑定/重定向到私网）。
      attempt = await safeFetch(plan.url, {
        signal: combineAbortSignals(signal, timeoutMs),
        headers: plan.headers,
      });
    } catch (err) {
      if (plan.viaProxy && hasFallback) continue;
      const timedOut = err?.name === 'TimeoutError' || err?.name === 'AbortError';
      throw new MarketplaceError('fetch-failed', timedOut ? '请求超时: ' + fetchUrl : '请求失败: ' + (err?.message ?? err), 502);
    }
    if (!attempt.ok) {
      await attempt.body?.cancel?.().catch(() => {});
      if (plan.viaProxy && hasFallback && shouldFallbackFromProxy(attempt.status)) continue;
      throw new MarketplaceError('fetch-failed', 'HTTP ' + attempt.status + ': ' + fetchUrl, 502);
    }
    response = attempt;
    usedProxy = plan.viaProxy;
    break;
  }
  if (!response) throw new MarketplaceError('fetch-failed', '请求失败: ' + fetchUrl, 502);
  if (response.url) {
    let finalUrl = null;
    try {
      finalUrl = new URL(response.url);
    } catch {
      finalUrl = null;
    }
    if (finalUrl && finalUrl.protocol !== 'http:' && finalUrl.protocol !== 'https:') {
      throw new MarketplaceError('fetch-failed', '索引重定向到不支持的协议', 502);
    }
  }
  const chunks = [];
  let total = 0;
  if (response.body) {
    try {
      for await (const chunk of response.body) {
        const buf = chunk instanceof Uint8Array ? Buffer.from(chunk) : Buffer.from(chunk);
        total += buf.length;
        if (total > maxBytes) {
          await response.body.cancel?.().catch(() => {});
          throw new MarketplaceError(tooLargeCode, label + '超过大小上限', 502);
        }
        chunks.push(buf);
      }
    } catch (err) {
      if (err instanceof MarketplaceError) throw err;
      throw new MarketplaceError('fetch-failed', '读取响应失败: ' + (err?.message ?? err), 502);
    }
  }
  return { text: Buffer.concat(chunks).toString('utf8'), url: usedProxy || isGithubRaw ? fetchUrl : response.url || fetchUrl };
}

export async function fetchAndValidateSource(rawUrl, { timeoutMs = FETCH_TIMEOUT_MS, settings = null, signal = null } = {}) {
  const target = resolveSourceTarget(rawUrl);
  if (target.kind === 'list') {
    throw new MarketplaceError('invalid-source-url', '该地址是仓库清单订阅源，不能按索引解析', 400);
  }
  if (target.kind === 'sniff') {
    throw new MarketplaceError('invalid-source-url', '该地址需要嗅探', 400);
  }
  if (target.kind === 'file') {
    const candidate = target.candidates[0];
    const fetched = await fetchText(candidate.fetchUrl, { timeoutMs, settings, signal });
    let json;
    try {
      json = JSON.parse(stripBom(fetched.text));
    } catch (err) {
      throw new MarketplaceError('source-parse-failed', 'minimax-plugin-bazaar.json 不是合法 JSON: ' + (err?.message ?? err), 400);
    }
    const index = parseMarketplaceIndex(json, candidate.baseUrl);
    return { index, baseUrl: candidate.baseUrl, fetchUrl: fetched.url };
  }
  let lastError = null;
  for (const candidate of target.candidates) {
    let fetched;
    try {
      fetched = await fetchText(candidate.fetchUrl, { timeoutMs, settings, signal });
    } catch (err) {
      const isNotFound = err instanceof MarketplaceError && /HTTP 404\b/.test(err.message);
      if (target.kind === 'github' && isNotFound) {
        lastError = err;
        continue;
      }
      throw err;
    }
    let json;
    try {
      json = JSON.parse(stripBom(fetched.text));
    } catch (err) {
      throw new MarketplaceError('source-parse-failed', 'minimax-plugin-bazaar.json 不是合法 JSON: ' + (err?.message ?? err), 400);
    }
    const baseUrl = target.kind === 'github' ? candidate.baseUrl : new URL('.', fetched.url).href;
    const index = parseMarketplaceIndex(json, baseUrl);
    return { index, baseUrl, fetchUrl: fetched.url };
  }
  throw lastError ?? new MarketplaceError('fetch-failed', '无法获取 minimax-plugin-bazaar.json: ' + target.url, 502);
}
