import { createServer } from 'node:http';

export const routes = new Map();
export const githubRawRoutes = new Map();
export const githubApiRoutes = new Map();
export const codeloadArchives = new Map();
export const fetchCounts = {};
export const listFetchCounts = {};
export const newIndexFetchCounts = {};
export const githubRawFetchCounts = {};
export const githubRawRequests = [];
export const githubApiRequests = [];
export const codeloadRequests = [];

export function routeJson(pathname, doc) {
  routes.set(pathname, (req, res) => {
    const body = JSON.stringify(doc);
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(body) });
    res.end(body);
  });
}

export function routeBuffer(pathname, buffer, type = 'application/octet-stream') {
  routes.set(pathname, (req, res) => {
    res.writeHead(200, { 'content-type': type, 'content-length': buffer.length });
    res.end(buffer);
  });
}

export function countRouteFetch(pathname, counter) {
  const original = routes.get(pathname);
  routes.set(
    pathname,
    ((orig) => (req, res, url) => {
      counter[pathname] = (counter[pathname] ?? 0) + 1;
      orig(req, res, url);
    })(original),
  );
}

export async function startFixtureHttpServer() {
  const httpServer = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://fixture.local');
    const handler = routes.get(url.pathname);
    if (!handler) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('not found');
      return;
    }
    handler(req, res, url);
  });
  await new Promise((resolveListen, rejectListen) => {
    httpServer.once('error', rejectListen);
    httpServer.listen(0, '127.0.0.1', () => {
      httpServer.off('error', rejectListen);
      resolveListen();
    });
  });
  const port = httpServer.address().port;
  return { server: httpServer, base: 'http://127.0.0.1:' + port };
}

export async function closeFixtureHttpServer(httpServer) {
  if (!httpServer) return;
  httpServer.closeAllConnections?.();
  await new Promise((resolveClose) => httpServer.close(() => resolveClose()));
}

export function installGithubFetchInterception() {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const rawUrl = typeof input === 'string' ? input : (input && typeof input.url === 'string' ? input.url : String(input));
    let parsed = null;
    try {
      parsed = new URL(rawUrl);
    } catch {
      parsed = null;
    }
    if (parsed && parsed.hostname === 'raw.githubusercontent.com') {
      githubRawFetchCounts[parsed.pathname] = (githubRawFetchCounts[parsed.pathname] ?? 0) + 1;
      githubRawRequests.push({ url: rawUrl, pathname: parsed.pathname, search: parsed.search, headers: init?.headers ?? {} });
      const entry = githubRawRoutes.get(parsed.pathname);
      if (!entry) return new Response('not found', { status: 404 });
      return new Response(entry.body, {
        status: entry.status,
        headers: { 'content-type': 'application/json; charset=utf-8' },
      });
    }
    if (parsed && parsed.hostname === 'api.github.com') {
      githubApiRequests.push({ url: rawUrl, pathname: parsed.pathname, headers: init?.headers ?? {} });
      const entry = githubApiRoutes.get(parsed.pathname);
      if (!entry) return new Response('not found', { status: 404 });
      return new Response(entry.body, {
        status: entry.status ?? 200,
        headers: { 'content-type': 'application/json; charset=utf-8' },
      });
    }
    if (parsed && parsed.hostname === 'codeload.github.com') {
      codeloadRequests.push({ url: rawUrl, pathname: parsed.pathname, headers: init?.headers ?? {} });
      const buf = codeloadArchives.get(parsed.pathname);
      if (!buf) return new Response('not found', { status: 404 });
      return new Response(buf, {
        status: 200,
        headers: { 'content-type': 'application/zip', 'content-length': String(buf.length) },
      });
    }
    return originalFetch(input, init);
  };
  return originalFetch;
}
