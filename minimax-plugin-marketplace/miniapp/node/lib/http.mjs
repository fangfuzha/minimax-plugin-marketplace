import { readFile, stat } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { MarketplaceError, errorPayload } from './errors.mjs';
import { logErrorReason } from './log-service.mjs';
import { isPlainObject, stripBom } from './paths.mjs';

export const MAX_BODY_BYTES = 256 * 1024;
export const REQUESTED_WITH_HEADER = 'x-requested-with';
export const REQUESTED_WITH_VALUE = 'minimax-plugin-marketplace';
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);
const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2',
};

export function sendJson(response, status, payload) {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  response.end(body);
}

function isJsonContentType(value) {
  if (typeof value !== 'string') return false;
  return value.split(';')[0].trim().toLowerCase() === 'application/json';
}

/**
 * 解析 Host 头为 { hostname, port }（IPv6 形式 [::1]:port 去掉方括号；hostname 小写）。
 * 无法解析时返回 null。
 */
export function parseHostHeader(value) {
  if (typeof value !== 'string') return null;
  const raw = value.trim();
  if (!raw) return null;
  let hostname;
  let port = '';
  if (raw.startsWith('[')) {
    const close = raw.indexOf(']');
    if (close < 0) return null;
    hostname = raw.slice(1, close);
    const rest = raw.slice(close + 1);
    if (rest) {
      if (!rest.startsWith(':')) return null;
      port = rest.slice(1);
    }
  } else {
    const colon = raw.lastIndexOf(':');
    // 裸 IPv6（无方括号）不是合法 Host 头形式，按单冒号拆分处理即可。
    if (colon >= 0 && raw.indexOf(':') === colon) {
      hostname = raw.slice(0, colon);
      port = raw.slice(colon + 1);
    } else {
      hostname = raw;
    }
  }
  hostname = hostname.toLowerCase();
  if (!hostname) return null;
  if (port && !/^[0-9]+$/.test(port)) return null;
  return { hostname, port };
}

function isLoopbackHostname(hostname) {
  return LOOPBACK_HOSTS.has(String(hostname ?? '').toLowerCase());
}

function originPort(originUrl) {
  if (originUrl.port) return originUrl.port;
  return originUrl.protocol === 'https:' ? '443' : '80';
}

/**
 * 本地 API 的跨站请求防护（所有请求，含静态资源）：
 * 1. Host 必须是环回地址；
 * 2. 带 Origin 时其 hostname+port 必须与 Host 一致（且为 http/https）；
 * 3. 变更方法必须携带 x-requested-with: minimax-plugin-marketplace。
 * 失败统一 403 forbidden-request。
 */
export function assertTrustedRequest(request) {
  const forbidden = (message) => new MarketplaceError('forbidden-request', message, 403);
  const hostHeader = parseHostHeader(request.headers?.host);
  if (!hostHeader || !isLoopbackHostname(hostHeader.hostname)) {
    throw forbidden('仅允许来自本机环回地址的请求');
  }
  const rawOrigin = request.headers?.origin;
  if (rawOrigin !== undefined) {
    if (typeof rawOrigin !== 'string' || rawOrigin.trim().toLowerCase() === 'null') {
      throw forbidden('请求来源非法');
    }
    let originUrl;
    try {
      originUrl = new URL(rawOrigin);
    } catch {
      throw forbidden('请求来源非法');
    }
    if (originUrl.protocol !== 'http:' && originUrl.protocol !== 'https:') {
      throw forbidden('请求来源协议不受支持');
    }
    // URL.hostname 对 IPv6 保留方括号（[::1]），Host 头解析结果不带方括号。
    const originHostname = originUrl.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    const sameHost = originHostname === hostHeader.hostname;
    const expectedPort = hostHeader.port || (originUrl.protocol === 'https:' ? '443' : '80');
    const samePort = originPort(originUrl) === expectedPort;
    if (!sameHost || !samePort) throw forbidden('请求来源与 Host 不一致');
  }
  const method = String(request.method ?? 'GET').toUpperCase();
  if (MUTATING_METHODS.has(method)) {
    const requestedWith = request.headers?.[REQUESTED_WITH_HEADER];
    if (requestedWith !== REQUESTED_WITH_VALUE) {
      throw forbidden('缺少 ' + REQUESTED_WITH_HEADER + ' 请求头');
    }
  }
}

export async function readJsonBody(request, limit = MAX_BODY_BYTES) {
  const chunks = [];
  let total = 0;
  for await (const chunk of request) {
    const buf = chunk instanceof Uint8Array ? Buffer.from(chunk) : Buffer.from(chunk);
    total += buf.length;
    if (total > limit) throw new MarketplaceError('payload-too-large', '请求体超过上限 ' + limit + ' 字节', 400);
    chunks.push(buf);
  }
  const text = stripBom(Buffer.concat(chunks).toString('utf8')).trim();
  if (!text) return {};
  if (!isJsonContentType(request.headers?.['content-type'])) {
    throw new MarketplaceError('invalid-request', '请求体非空时 Content-Type 必须为 application/json', 400);
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new MarketplaceError('invalid-json', '请求体不是合法 JSON', 400);
  }
  if (!isPlainObject(parsed)) throw new MarketplaceError('invalid-json', '请求体必须是 JSON 对象', 400);
  return parsed;
}

export function decodeSegment(segment) {
  try {
    return decodeURIComponent(segment);
  } catch {
    throw new MarketplaceError('invalid-path', '路径编码非法', 400);
  }
}

export async function serveStatic(response, clientDir, pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    throw new MarketplaceError('invalid-path', '路径编码非法', 400);
  }
  let relative;
  if (decoded === '/marketplace' || decoded === '/marketplace/') relative = 'index.html';
  else if (decoded.startsWith('/marketplace/')) relative = decoded.slice('/marketplace/'.length);
  else return false;
  if (relative.length === 0) relative = 'index.html';
  if (relative.includes('\0') || relative.includes('\\') || relative.includes(':')) {
    throw new MarketplaceError('invalid-path', '静态资源路径非法', 400);
  }
  const segments = relative.split('/');
  if (segments.some((segment) => segment.length === 0 || segment === '.' || segment === '..')) {
    throw new MarketplaceError('invalid-path', '静态资源路径非法', 400);
  }
  const target = resolve(clientDir, ...segments);
  if (target !== clientDir && !target.startsWith(clientDir + sep)) {
    throw new MarketplaceError('invalid-path', '静态资源路径非法', 400);
  }
  let data;
  try {
    const info = await stat(target);
    if (!info.isFile()) return false;
    data = await readFile(target);
  } catch (err) {
    if (err?.code === 'ENOENT' || err?.code === 'EISDIR' || err?.code === 'ENOTDIR') return false;
    throw err;
  }
  const contentType = CONTENT_TYPES[extname(target).toLowerCase()] ?? 'application/octet-stream';
  response.writeHead(200, {
    'content-type': contentType,
    'content-length': data.length,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  response.end(data);
  return true;
}

export function createRequestListener(router, options) {
  return (request, response) => {
    try {
      assertTrustedRequest(request);
    } catch (err) {
      const payload = errorPayload(err);
      sendJson(response, payload.status, payload.body);
      return;
    }
    let url;
    try {
      url = new URL(request.url ?? '/', 'http://miniapp.local');
    } catch {
      if (!response.headersSent) sendJson(response, 400, { ok: false, error: { code: 'invalid-path', message: '请求地址非法' } });
      return;
    }
    router.dispatch({ request, response, url, options }).catch((err) => {
      const payload = errorPayload(err);
      if (payload.status >= 500) {
        options.logger?.warn?.('marketplace.request.failed', {
          code: payload.body.error.code,
          message: String(err?.message ?? err).slice(0, 300),
        });
        const logged = options.logs && typeof options.logs.append === 'function'
          ? options.logs.append('error', 'request', 'request failed', {
            method: request.method,
            path: url.pathname,
            status: payload.status,
            code: payload.body?.error?.code ?? 'internal-error',
            reason: logErrorReason(err),
          })
          : null;
        if (logged && typeof logged.catch === 'function') logged.catch(() => {});
      }
      if (response.headersSent) {
        response.destroy();
        return;
      }
      if (response.writableEnded) return;
      sendJson(response, payload.status, payload.body);
    });
  };
}
