import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { MarketplaceError } from './errors.mjs';

export const GITHUB_NETWORK_HOSTS = Object.freeze([
  'github.com',
  'www.github.com',
  'raw.githubusercontent.com',
  'codeload.github.com',
  'api.github.com',
]);

const GITHUB_HOST_SET = new Set(GITHUB_NETWORK_HOSTS);

// 默认禁止抓取私网/环回/链路本地等地址。仅测试或显式宿主配置可放开（进程级选项，不可由请求触发）。
let allowPrivateNetwork = false;

export function setAllowPrivateNetwork(value) {
  allowPrivateNetwork = value === true;
}

export function isPrivateNetworkAllowed() {
  return allowPrivateNetwork;
}

function ipv4Octets(value) {
  const parts = value.split('.');
  if (parts.length !== 4) return null;
  const octets = parts.map((part) => Number(part));
  if (octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) return null;
  return octets;
}

function isPrivateIpv4(octets) {
  const [a, b] = octets;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true;
  if (a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64/10
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 0) return true; // 192.0.0/24、192.0.2/24
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && b === 51) return true;
  if (a === 203 && b === 0) return true;
  if (a >= 224) return true; // 多播与保留
  return false;
}

/**
 * 判断一个已解析的 IP 地址是否属于不允许抓取的私网/环回/链路本地/保留范围。
 */
export function isPrivateAddress(address) {
  let value = String(address ?? '').trim();
  if (!value) return true;
  const zone = value.indexOf('%');
  if (zone >= 0) value = value.slice(0, zone);
  value = value.toLowerCase();
  if (isIP(value) === 4) {
    const octets = ipv4Octets(value);
    return octets ? isPrivateIpv4(octets) : true;
  }
  if (isIP(value) === 6) {
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(value);
    if (mapped) {
      const octets = ipv4Octets(mapped[1]);
      return octets ? isPrivateIpv4(octets) : true;
    }
    if (value === '::1' || value === '::') return true;
    const first = parseInt(value.split(':')[0] || '0', 16);
    if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7
    if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10
    if ((first & 0xff00) === 0xff00) return true; // ff00::/8 多播
    if (first === 0x2001) {
      const second = parseInt(value.split(':')[1] || '0', 16);
      if (second === 0x0db8) return true; // 2001:db8::/32 文档地址
    }
    return false;
  }
  return true;
}

/**
 * 请求前校验目标：仅 http/https、无内嵌凭据，且解析后的所有地址都不是私网。
 * lookup 可注入用于测试；allowPrivateNetwork 为进程级测试/宿主选项。
 */
export async function assertPublicHttpTarget(rawUrl, { lookup = dnsLookup, code = 'fetch-failed', label = '' } = {}) {
  if (allowPrivateNetwork) return;
  let parsed;
  try {
    parsed = rawUrl instanceof URL ? rawUrl : new URL(rawUrl);
  } catch {
    throw new MarketplaceError(code, '地址不是合法 URL: ' + String(rawUrl), 502);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new MarketplaceError(code, '不支持的地址协议: ' + parsed.protocol, 502);
  }
  if (parsed.username || parsed.password) {
    throw new MarketplaceError(code, '地址不允许包含凭据', 502);
  }
  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (isIP(hostname)) {
    if (isPrivateAddress(hostname)) throw new MarketplaceError(code, '拒绝访问私网地址: ' + hostname, 502);
    return;
  }
  let records;
  try {
    records = await lookup(hostname, { all: true, verbatim: true });
  } catch (err) {
    // 解析失败时实际连接也不会成功，按抓取失败处理（失败关闭）。
    throw new MarketplaceError(code, '域名解析失败: ' + hostname + ' (' + (err?.code ?? err?.message ?? err) + ')', 502);
  }
  if (!Array.isArray(records) || records.length === 0) {
    throw new MarketplaceError(code, '域名解析无结果: ' + hostname, 502);
  }
  for (const record of records) {
    if (isPrivateAddress(record?.address)) {
      throw new MarketplaceError(code, '拒绝访问私网地址: ' + hostname + ' -> ' + record.address, 502);
    }
  }
}

/**
 * 带 SSRF 校验的 fetch：手动跟随重定向，最多 5 跳，每跳都重新校验目标。
 * 返回值与 fetch 相同（最终响应）。
 */
export async function safeFetch(url, init = {}, { lookup = dnsLookup, maxRedirects = 5, code = 'fetch-failed' } = {}) {
  let current;
  try {
    current = new URL(String(url));
  } catch {
    throw new MarketplaceError(code, '地址不是合法 URL', 502);
  }
  // 带凭据的请求绝不跟随重定向，避免把 Authorization 带到别的 origin。
  const hasAuthorization = Object.keys(init.headers ?? {}).some((key) => key.toLowerCase() === 'authorization');
  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    await assertPublicHttpTarget(current, { lookup, code });
    const response = await fetch(current.href, { ...init, redirect: 'manual' });
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    const location = response.headers.get('location');
    await response.body?.cancel?.().catch(() => {});
    if (hasAuthorization) {
      throw new MarketplaceError(code, '带凭据的请求不允许重定向: ' + current.href, 502);
    }
    if (!location) throw new MarketplaceError(code, '重定向缺少 Location: ' + current.href, 502);
    let next;
    try {
      next = new URL(location, current);
    } catch {
      throw new MarketplaceError(code, '重定向地址非法: ' + location, 502);
    }
    if (next.protocol !== 'http:' && next.protocol !== 'https:') {
      throw new MarketplaceError(code, '重定向到不支持的协议: ' + next.protocol, 502);
    }
    current = next;
  }
  throw new MarketplaceError(code, '重定向次数超过上限 ' + maxRedirects + ': ' + current.href, 502);
}

export function isGithubNetworkHost(host) {
  const value = String(host ?? '').toLowerCase();
  if (!value) return false;
  return GITHUB_HOST_SET.has(value) || value.endsWith('.githubusercontent.com');
}

/**
 * Accept either a SettingsStore-like object or a plain settings snapshot.
 */
export function readSettings(source) {
  if (!source) return null;
  if (typeof source.get === 'function') {
    try {
      const value = source.get();
      return value && typeof value === 'object' ? value : null;
    } catch {
      return null;
    }
  }
  return typeof source === 'object' ? source : null;
}

export function shouldFallbackFromProxy(status) {
  const code = Number(status);
  return code === 403 || code === 429 || code >= 500;
}

function configuredProxyBases(config) {
  const out = [];
  const seen = new Set();
  const add = (value) => {
    if (typeof value !== 'string') return;
    const trimmed = value.trim();
    if (!trimmed) return;
    const normalized = trimmed.endsWith('/') ? trimmed : trimmed + '/';
    if (seen.has(normalized)) return;
    seen.add(normalized);
    out.push(trimmed);
  };
  if (Array.isArray(config.githubProxyUrls)) {
    for (const item of config.githubProxyUrls) add(item);
  }
  if (out.length === 0) add(config.githubProxyUrl);
  return out;
}

function buildProxyUrl(proxyBase, originalHref) {
  const base = typeof proxyBase === 'string' ? proxyBase.trim() : '';
  if (!base) return null;
  const normalized = base.endsWith('/') ? base : base + '/';
  let candidate;
  try {
    candidate = new URL(normalized + originalHref);
  } catch {
    return null;
  }
  if (candidate.protocol !== 'http:' && candidate.protocol !== 'https:') return null;
  return normalized + originalHref;
}

/**
 * Build ordered request plans for an HTTP(S) URL:
 * - GitHub hosts with configured proxies: one plan per proxy in configured order (never with token),
 *   then direct fallback (with token).
 * - GitHub hosts without proxy: direct with Authorization only when a token is configured.
 * - Non-GitHub hosts: never proxied and never sent the GitHub token.
 */
export function buildFetchPlans(url, { headers = {}, settings = null } = {}) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return [];
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return [];
  const host = parsed.hostname.toLowerCase();
  const isGithub = isGithubNetworkHost(host);
  // Token 只允许发往 GitHub API；raw/codeload/github.com 直连一律不带。
  const isGithubApi = parsed.origin === 'https://api.github.com';
  const config = readSettings(settings) ?? {};
  const proxyBases = isGithub ? configuredProxyBases(config) : [];
  const token = typeof config.githubToken === 'string' ? config.githubToken : '';
  const baseHeaders = { ...headers };
  if (!Object.keys(baseHeaders).some((key) => key.toLowerCase() === 'user-agent')) {
    baseHeaders['user-agent'] = 'minimax-plugin-marketplace';
  }
  const plans = [];
  for (const proxyBase of proxyBases) {
    const proxyUrl = buildProxyUrl(proxyBase, parsed.href);
    if (!proxyUrl) continue;
    const proxyHeaders = {};
    for (const [key, value] of Object.entries(baseHeaders)) {
      if (key.toLowerCase() === 'authorization') continue;
      proxyHeaders[key] = value;
    }
    plans.push({ url: proxyUrl, headers: proxyHeaders, viaProxy: true });
  }
  const directHeaders = { ...baseHeaders };
  if (isGithubApi && token) {
    for (const key of Object.keys(directHeaders)) {
      if (key.toLowerCase() === 'authorization') delete directHeaders[key];
    }
    directHeaders.authorization = 'Bearer ' + token;
  }
  plans.push({ url: parsed.href, headers: directHeaders, viaProxy: false });
  return plans;
}
