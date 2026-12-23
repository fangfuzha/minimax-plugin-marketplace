import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { buildFetchPlans, isGithubNetworkHost } from '../../minimax-plugin-marketplace/miniapp/node/lib/net.mjs';
import { defaultSettings } from '../../minimax-plugin-marketplace/miniapp/node/lib/settings-store.mjs';
import { downloadArchive } from '../../minimax-plugin-marketplace/miniapp/node/lib/download.mjs';
import { fetchText } from '../../minimax-plugin-marketplace/miniapp/node/lib/source-url.mjs';
import { buildPluginZip } from '../helpers.mjs';
import { api, state } from '../fixtures/marketplace-server.mjs';
import { routeBuffer } from '../fixtures/http.mjs';

const PROXY_SETTINGS_DEFAULT = { githubProxyUrls: [], githubTokenClear: true };

async function resetSettings() {
  const res = await api('POST', '/api/settings', {
    ...PROXY_SETTINGS_DEFAULT,
    autoCleanDownloads: false,
    autoSyncIntervalMinutes: 0,
    autoUpdateInstalled: true,
    selfUpdateEnabled: false,
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body;
}

function hasAuthorizationHeader(headers) {
  return Object.keys(headers ?? {}).some((key) => key.toLowerCase() === 'authorization');
}

function authorizationHeader(headers) {
  return headerValue(headers, 'authorization');
}

function headerValue(headers, name) {
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(headers ?? {})) {
    if (key.toLowerCase() === target) return value;
  }
  return undefined;
}

function proxyTarget(requestUrl, prefix = '/proxy/') {
  const raw = String(requestUrl).startsWith(prefix) ? String(requestUrl).slice(prefix.length) : String(requestUrl);
  const parsed = new URL(raw);
  return { href: parsed.origin + parsed.pathname, search: parsed.search, params: parsed.searchParams };
}

async function startProxyServer(handler) {
  const requests = [];
  const server = createServer((req, res) => {
    requests.push({ url: req.url, headers: req.headers });
    handler(req, res, requests.length);
  });
  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', rejectListen);
      resolveListen();
    });
  });
  const port = server.address().port;
  return {
    requests,
    base: 'http://127.0.0.1:' + port + '/proxy/',
    close: () =>
      new Promise((resolveClose) => {
        server.closeAllConnections?.();
        server.close(() => resolveClose());
      }),
  };
}

test('github network plans: proxy rewriting, token scoping and host detection', () => {
  for (const host of [
    'github.com',
    'www.github.com',
    'raw.githubusercontent.com',
    'codeload.github.com',
    'api.github.com',
    'objects.githubusercontent.com',
    'release-assets.githubusercontent.com',
  ]) {
    assert.equal(isGithubNetworkHost(host), true, host);
  }
  assert.equal(isGithubNetworkHost('example.test'), false);
  assert.equal(isGithubNetworkHost('notgithub.com'), false);

  // Default settings enable the built-in GitHub proxy first, then the direct fallback.
  const defaultSnapshot = { ...defaultSettings(), githubToken: 'secret-token' };
  for (const url of [
    'https://raw.githubusercontent.com/o/r/HEAD/minimax-plugin-bazaar.json',
    'https://github.com/o/r',
    'https://codeload.github.com/o/r/zip/HEAD',
  ]) {
    const defaultPlans = buildFetchPlans(url, { settings: defaultSnapshot });
    assert.equal(defaultPlans.length, 2, url);
    assert.equal(defaultPlans[0].viaProxy, true, url);
    assert.equal(defaultPlans[0].url, 'https://gh-proxy.com/' + url);
    assert.equal(hasAuthorizationHeader(defaultPlans[0].headers), false, 'default proxy never carries token');
    assert.equal(defaultPlans[1].viaProxy, false, url);
    assert.equal(defaultPlans[1].url, url);
    assert.equal(hasAuthorizationHeader(defaultPlans[1].headers), false, 'token is only sent to api.github.com: ' + url);
  }
  const defaultNonGithub = buildFetchPlans('https://example.test/index.json', { settings: defaultSnapshot });
  assert.equal(defaultNonGithub.length, 1);
  assert.equal(defaultNonGithub[0].viaProxy, false);
  assert.equal(hasAuthorizationHeader(defaultNonGithub[0].headers), false, 'default proxy never applies to non-GitHub hosts');

  const settings = { githubProxyUrls: ['https://proxy.example.test/'], githubToken: 'secret-token' };
  for (const host of ['github.com', 'www.github.com', 'raw.githubusercontent.com', 'codeload.github.com', 'api.github.com']) {
    const url = 'https://' + host + '/owner/repo/file.json';
    const plans = buildFetchPlans(url, { settings });
    assert.equal(plans.length, 2, host);
    assert.equal(plans[0].viaProxy, true);
    assert.equal(plans[0].url, 'https://proxy.example.test/' + url);
    assert.equal(hasAuthorizationHeader(plans[0].headers), false, 'proxy request never carries token');
    assert.equal(plans[1].viaProxy, false);
    assert.equal(plans[1].url, url);
    assert.equal(
      authorizationHeader(plans[1].headers),
      host === 'api.github.com' ? 'Bearer secret-token' : undefined,
      'token is scoped to api.github.com: ' + host,
    );
    assert.ok(String(plans[1].headers['user-agent']).startsWith('minimax-plugin-marketplace'));
  }

  const nonGithub = buildFetchPlans('https://example.test/index.json', { settings });
  assert.equal(nonGithub.length, 1);
  assert.equal(nonGithub[0].viaProxy, false);
  assert.equal(nonGithub[0].url, 'https://example.test/index.json');
  assert.equal(hasAuthorizationHeader(nonGithub[0].headers), false, 'non-github host never gets token or proxy');

  const noToken = buildFetchPlans('https://github.com/o/r', { settings: { githubProxyUrls: [], githubToken: '' } });
  assert.equal(noToken.length, 1);
  assert.equal(hasAuthorizationHeader(noToken[0].headers), false, 'no token -> no Authorization header');

  const directWithToken = buildFetchPlans('https://github.com/o/r', { settings: { githubToken: 'tok' } });
  assert.equal(directWithToken.length, 1);
  assert.equal(hasAuthorizationHeader(directWithToken[0].headers), false, 'github.com never receives the token');
  const apiWithToken = buildFetchPlans('https://api.github.com/repos/o/r/commits/HEAD', { settings: { githubToken: 'tok' } });
  assert.equal(apiWithToken.length, 1);
  assert.equal(authorizationHeader(apiWithToken[0].headers), 'Bearer tok', 'api.github.com receives the token');

  // Multiple proxies are tried in configured order (deduped) before the direct plan.
  const multiSettings = {
    githubProxyUrls: ['https://p1.example.test', 'https://p2.example.test/', 'https://p1.example.test/', 'ftp://bad.example.test/'],
    githubToken: 'secret-token',
  };
  const multiUrl = 'https://raw.githubusercontent.com/o/r/HEAD/minimax-plugin-bazaar.json';
  const multi = buildFetchPlans(multiUrl, { settings: multiSettings });
  assert.equal(multi.length, 3, 'two proxies plus direct');
  assert.deepEqual(multi.map((plan) => plan.url), [
    'https://p1.example.test/' + multiUrl,
    'https://p2.example.test/' + multiUrl,
    multiUrl,
  ]);
  assert.equal(multi[0].viaProxy, true);
  assert.equal(multi[1].viaProxy, true);
  assert.equal(hasAuthorizationHeader(multi[0].headers), false, 'first proxy never carries token');
  assert.equal(hasAuthorizationHeader(multi[1].headers), false, 'second proxy never carries token');
  assert.equal(multi[2].viaProxy, false);
  assert.equal(hasAuthorizationHeader(multi[2].headers), false, 'raw direct fallback never carries the token');
  const multiNonGithub = buildFetchPlans('https://example.test/index.json', { settings: multiSettings });
  assert.equal(multiNonGithub.length, 1);
  assert.equal(multiNonGithub[0].viaProxy, false);
  assert.equal(hasAuthorizationHeader(multiNonGithub[0].headers), false);

  // Legacy single proxy value stays readable for buildFetchPlans callers and stored snapshots.
  const legacy = buildFetchPlans('https://github.com/o/r', { settings: { githubProxyUrl: 'https://legacy.example.test', githubToken: 'tok' } });
  assert.equal(legacy.length, 2);
  assert.equal(legacy[0].url, 'https://legacy.example.test/https://github.com/o/r');
  assert.equal(hasAuthorizationHeader(legacy[0].headers), false);
  assert.equal(hasAuthorizationHeader(legacy[1].headers), false, 'github.com direct plan has no token');
  const emptyArrayLegacy = buildFetchPlans('https://github.com/o/r', { settings: { githubProxyUrls: [], githubProxyUrl: 'https://legacy.example.test/' } });
  assert.equal(emptyArrayLegacy.length, 2, 'empty array falls back to legacy proxy field');
  assert.equal(emptyArrayLegacy[0].viaProxy, true);
});

test('github network fetch: proxy rewrite, fallback, token headers and download', async () => {
  const proxyPayload = JSON.stringify({ ok: true, via: 'proxy' });
  let proxyMode = 'ok';
  const proxy = await startProxyServer((req, res, count) => {
    if (proxyMode === 'ok' || proxyMode === 'first-ok-then-503') {
      if (proxyMode === 'first-ok-then-503') proxyMode = '503';
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(proxyPayload);
      return;
    }
    if (proxyMode === '503') {
      res.writeHead(503, { 'content-type': 'text/plain' });
      res.end('upstream unavailable');
      return;
    }
    if (proxyMode === 'zip') {
      res.writeHead(200, { 'content-type': 'application/zip' });
      res.end(zipPayload);
      return;
    }
    res.writeHead(404);
    res.end('nope');
  });
  const zipPayload = buildPluginZip({ name: 'net-plugin', version: '1.0.0' });
  const directRequests = [];
  const otherRequests = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const rawUrl = typeof input === 'string' ? input : input && typeof input.url === 'string' ? input.url : String(input);
    if (rawUrl.startsWith('https://raw.githubusercontent.com/net-test/')) {
      directRequests.push({ url: rawUrl, headers: init?.headers ?? {} });
      if (rawUrl.includes('fail')) return new Response('broken', { status: 500 });
      return new Response(proxyPayload, { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (rawUrl.startsWith('https://codeload.github.com/net-test/')) {
      directRequests.push({ url: rawUrl, headers: init?.headers ?? {} });
      return new Response(zipPayload, { status: 200, headers: { 'content-type': 'application/zip' } });
    }
    if (rawUrl.includes('/net/non-gh')) {
      otherRequests.push({ url: rawUrl, headers: init?.headers ?? {} });
    }
    return originalFetch(input, init);
  };
  try {
    const target = 'https://raw.githubusercontent.com/net-test/index.json';
    const proxySettings = { githubProxyUrls: [proxy.base], githubToken: 'proxy-secret-token' };

    // 1) Proxy rewrite succeeds; token never sent to proxy.
    const viaProxy = await fetchText(target, { settings: proxySettings });
    assert.equal(viaProxy.text, proxyPayload);
    assert.equal(viaProxy.url, target, 'proxied fetch reports original URL');
    assert.equal(proxy.requests.length, 1);
    const firstProxy = proxyTarget(proxy.requests[0].url);
    assert.equal(firstProxy.href, target);
    assert.ok(firstProxy.params.get('_'), 'proxy request URL carries a cache-busting query');
    assert.equal(headerValue(proxy.requests[0].headers, 'cache-control'), 'no-cache');
    assert.equal(headerValue(proxy.requests[0].headers, 'pragma'), 'no-cache');
    assert.equal(hasAuthorizationHeader(proxy.requests[0].headers), false);
    assert.equal(directRequests.length, 0);

    // 2) Proxy 503 falls back to direct GitHub request with token.
    proxyMode = '503';
    const fallback = await fetchText(target, { settings: proxySettings });
    assert.equal(fallback.text, proxyPayload);
    assert.equal(proxy.requests.length, 2);
    assert.equal(hasAuthorizationHeader(proxy.requests[1].headers), false);
    assert.equal(directRequests.length, 1);
    const firstDirect = new URL(directRequests[0].url);
    assert.equal(firstDirect.origin + firstDirect.pathname, target);
    assert.ok(firstDirect.searchParams.get('_'), 'direct GitHub raw request carries a cache-busting query');
    assert.notEqual(firstDirect.searchParams.get('_'), firstProxy.params.get('_'));
    assert.equal(headerValue(directRequests[0].headers, 'cache-control'), 'no-cache');
    assert.equal(headerValue(directRequests[0].headers, 'pragma'), 'no-cache');
    assert.equal(hasAuthorizationHeader(directRequests[0].headers), false, 'raw direct request never carries the token');
    const secondProxy = proxyTarget(proxy.requests[1].url);
    assert.equal(secondProxy.href, target);
    assert.ok(secondProxy.params.get('_'));

    // 3) Proxy network error falls back to direct.
    const closed = await startProxyServer((req, res) => {
      res.writeHead(500);
      res.end();
    });
    const deadProxyBase = closed.base;
    await closed.close();
    const netFallback = await fetchText(target, { settings: { githubProxyUrls: [deadProxyBase], githubToken: 'net-secret' } });
    assert.equal(netFallback.text, proxyPayload);
    assert.equal(directRequests.length, 2);
    assert.equal(hasAuthorizationHeader(directRequests[1].headers), false);

    // 4) Direct GitHub request with token / without token.
    const directWithToken = await fetchText(target, { settings: { githubToken: 'direct-secret' } });
    assert.equal(directWithToken.text, proxyPayload);
    assert.equal(hasAuthorizationHeader(directRequests[2].headers), false, 'raw host never receives the token');
    assert.ok(String(directRequests[2].headers['user-agent']).startsWith('minimax-plugin-marketplace'));
    const directNoToken = await fetchText(target, { settings: {} });
    assert.equal(directNoToken.text, proxyPayload);
    assert.equal(hasAuthorizationHeader(directRequests[3].headers), false);

    // 5) Non-GitHub hosts: no proxy, no token.
    const nonGhPath = '/net/non-gh';
    routeBuffer(nonGhPath, Buffer.from('plain-text', 'utf8'), 'text/plain; charset=utf-8');
    const nonGh = await fetchText(state.httpBase + nonGhPath, { settings: { githubProxyUrls: [proxy.base], githubToken: 'never-sent' } });
    assert.equal(nonGh.text, 'plain-text');
    assert.equal(otherRequests.length, 1);
    assert.equal(otherRequests[0].url, state.httpBase + nonGhPath);
    assert.equal(new URL(otherRequests[0].url).search, '', 'non-raw hosts never get a cache-busting query');
    assert.equal(headerValue(otherRequests[0].headers, 'cache-control'), undefined);
    assert.equal(headerValue(otherRequests[0].headers, 'pragma'), undefined);
    assert.equal(hasAuthorizationHeader(otherRequests[0].headers), false);

    // 6) Errors map to fetch-failed and never leak the token.
    proxyMode = '503';
    await assert.rejects(
      () => fetchText('https://raw.githubusercontent.com/net-test/fail.json', { settings: { githubToken: 'leak-check-token' } }),
      (err) => {
        assert.equal(err.code, 'fetch-failed');
        assert.equal(String(err.message).includes('leak-check-token'), false);
        return true;
      },
    );
    proxyMode = '503';
    await assert.rejects(
      () => fetchText('https://raw.githubusercontent.com/net-test/fail.json', { settings: { githubProxyUrls: [proxy.base], githubToken: 'leak-check-token-2' } }),
      (err) => {
        assert.equal(err.code, 'fetch-failed');
        assert.equal(String(err.message).includes('leak-check-token-2'), false);
        assert.equal(String(err.message).includes('proxy-secret-token'), false);
        return true;
      },
    );

    // 7) downloadArchive: direct token header and proxy download without token.
    const dlDir = join(state.tempRoot, 'net-dl');
    const directDest = join(dlDir, 'direct.zip');
    const downloaded = await downloadArchive('https://codeload.github.com/net-test/pkg/zip/HEAD', directDest, {
      settings: { githubToken: 'download-secret-token' },
    });
    assert.equal(existsSync(directDest), true);
    assert.ok(downloaded.size > 0);
    const codeloadReq = directRequests.find((item) => item.url.includes('codeload.github.com/net-test/'));
    assert.ok(codeloadReq);
    assert.equal(hasAuthorizationHeader(codeloadReq.headers), false, 'codeload never receives the token');

    proxyMode = 'zip';
    const proxyReqCountBefore = proxy.requests.length;
    const proxyDest = join(dlDir, 'proxy.zip');
    const proxyDownload = await downloadArchive('https://codeload.github.com/net-test/pkg/zip/HEAD', proxyDest, {
      settings: { githubProxyUrls: [proxy.base], githubToken: 'download-secret-token' },
    });
    assert.equal(existsSync(proxyDest), true);
    assert.equal(proxyDownload.size, zipPayload.length);
    assert.equal(proxy.requests.length, proxyReqCountBefore + 1);
    assert.equal(proxy.requests[proxy.requests.length - 1].url, '/proxy/https://codeload.github.com/net-test/pkg/zip/HEAD');
    assert.equal(hasAuthorizationHeader(proxy.requests[proxy.requests.length - 1].headers), false);
  } finally {
    globalThis.fetch = originalFetch;
    await proxy.close();
  }
});

test('github network fetch: multiple proxies are tried in order before direct fallback', async () => {
  const payload = JSON.stringify({ ok: true, via: 'multi' });
  const zipPayload = buildPluginZip({ name: 'multi-proxy-plugin', version: '1.0.0' });
  const sendProxy = (res, mode) => {
    if (mode === 'ok') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(payload);
      return;
    }
    if (mode === 'zip') {
      res.writeHead(200, { 'content-type': 'application/zip' });
      res.end(zipPayload);
      return;
    }
    if (mode === '500' || mode === '503') {
      res.writeHead(Number(mode));
      res.end('upstream error');
      return;
    }
    res.writeHead(404);
    res.end('missing');
  };
  let p1Mode = '500';
  let p2Mode = 'ok';
  const p1 = await startProxyServer((req, res) => sendProxy(res, p1Mode));
  const p2 = await startProxyServer((req, res) => sendProxy(res, p2Mode));
  const directRequests = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const rawUrl = typeof input === 'string' ? input : input && typeof input.url === 'string' ? input.url : String(input);
    const parsed = new URL(rawUrl);
    if (parsed.hostname === 'raw.githubusercontent.com') {
      directRequests.push({ url: rawUrl, headers: init?.headers ?? {} });
      return new Response(payload, { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (parsed.hostname === 'codeload.github.com') {
      directRequests.push({ url: rawUrl, headers: init?.headers ?? {} });
      return new Response(zipPayload, { status: 200, headers: { 'content-type': 'application/zip' } });
    }
    return originalFetch(input, init);
  };
  const target = 'https://raw.githubusercontent.com/multi-test/index.json';
  const settings = { githubProxyUrls: [p1.base, p2.base], githubToken: 'multi-secret-token' };
  try {
    // 1) First proxy 500 -> second proxy succeeds; direct is not touched.
    p1Mode = '500';
    p2Mode = 'ok';
    const viaP2 = await fetchText(target, { settings });
    assert.equal(viaP2.text, payload);
    assert.equal(p1.requests.length, 1);
    assert.equal(p2.requests.length, 1);
    assert.equal(hasAuthorizationHeader(p1.requests[0].headers), false, 'first proxy never carries token');
    assert.equal(hasAuthorizationHeader(p2.requests[0].headers), false, 'second proxy never carries token');
    assert.equal(directRequests.length, 0, 'direct fallback skipped when a proxy succeeds');

    // 2) First proxy network error -> second proxy succeeds.
    const closed = await startProxyServer((req, res) => {
      res.writeHead(503);
      res.end();
    });
    const deadBase = closed.base;
    await closed.close();
    p2Mode = 'ok';
    const deadFirst = await fetchText(target, {
      settings: { githubProxyUrls: [deadBase, p2.base], githubToken: 'multi-secret-token' },
    });
    assert.equal(deadFirst.text, payload);
    assert.equal(p2.requests.length, 2);
    assert.equal(hasAuthorizationHeader(p2.requests[1].headers), false);
    assert.equal(directRequests.length, 0);

    // 3) Both proxies fail (503) -> direct fallback with token.
    p1Mode = '503';
    p2Mode = '503';
    const directAfterAll = await fetchText(target, { settings });
    assert.equal(directAfterAll.text, payload);
    assert.equal(p1.requests.length, 2);
    assert.equal(p2.requests.length, 3);
    assert.equal(hasAuthorizationHeader(p1.requests[1].headers), false);
    assert.equal(hasAuthorizationHeader(p2.requests[2].headers), false);
    assert.equal(directRequests.length, 1);
    assert.equal(hasAuthorizationHeader(directRequests[0].headers), false, 'raw fallback never carries the token');

    // 4) Non-fallback status (404) stops without trying later proxies or direct.
    p1Mode = '404';
    p2Mode = 'ok';
    await assert.rejects(
      () => fetchText(target, { settings }),
      (err) => {
        assert.equal(err.code, 'fetch-failed');
        assert.match(String(err.message), /HTTP 404/);
        return true;
      },
    );
    assert.equal(p1.requests.length, 3);
    assert.equal(p2.requests.length, 3, 'second proxy not attempted after non-fallback status');
    assert.equal(directRequests.length, 1, 'direct not attempted after non-fallback status');

    // 5) downloadArchive: first proxy 503 -> second proxy serves the archive; direct not requested.
    p1Mode = '503';
    p2Mode = 'zip';
    const beforeP1 = p1.requests.length;
    const beforeP2 = p2.requests.length;
    const dest = join(state.tempRoot, 'net-dl', 'multi-proxy.zip');
    const downloaded = await downloadArchive('https://codeload.github.com/multi-test/pkg/zip/HEAD', dest, { settings });
    assert.equal(existsSync(dest), true);
    assert.equal(downloaded.size, zipPayload.length);
    assert.equal(p1.requests.length, beforeP1 + 1);
    assert.equal(p2.requests.length, beforeP2 + 1);
    assert.equal(hasAuthorizationHeader(p1.requests[p1.requests.length - 1].headers), false);
    assert.equal(hasAuthorizationHeader(p2.requests[p2.requests.length - 1].headers), false);
    assert.equal(directRequests.length, 1, 'direct codeload request not needed when a proxy succeeds');
  } finally {
    globalThis.fetch = originalFetch;
    await p1.close();
    await p2.close();
  }
});

test('github raw fetch adds unique cache-busting query and no-cache headers only for raw hosts', async () => {
  const rawCalls = [];
  const otherCalls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const rawUrl = typeof input === 'string' ? input : input && typeof input.url === 'string' ? input.url : String(input);
    const parsed = new URL(rawUrl);
    if (parsed.hostname === 'raw.githubusercontent.com') {
      rawCalls.push({ url: rawUrl, headers: init?.headers ?? {} });
      return new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } });
    }
    otherCalls.push({ url: rawUrl, headers: init?.headers ?? {} });
    return new Response('plain', { status: 200, headers: { 'content-type': 'text/plain' } });
  };
  try {
    const plainTarget = 'https://raw.githubusercontent.com/cache-test/repo/HEAD/minimax-plugin-bazaar.json';
    const queryTarget = plainTarget + '?ref=main';
    const first = await fetchText(plainTarget);
    const second = await fetchText(queryTarget);
    const third = await fetchText(plainTarget);
    assert.equal(first.text, '{"ok":true}');
    assert.equal(first.url, plainTarget, 'returned URL is not polluted by the cache-buster');
    assert.equal(second.url, queryTarget, 'returned URL keeps the original query string');
    assert.equal(rawCalls.length, 3);
    const firstUrl = new URL(rawCalls[0].url);
    const secondUrl = new URL(rawCalls[1].url);
    const thirdUrl = new URL(rawCalls[2].url);
    assert.equal(firstUrl.origin + firstUrl.pathname, plainTarget);
    assert.equal(secondUrl.origin + secondUrl.pathname, plainTarget);
    const busters = [firstUrl.searchParams.get('_'), secondUrl.searchParams.get('_'), thirdUrl.searchParams.get('_')];
    for (const bust of busters) assert.ok(bust && bust.length > 0, 'cache-buster present');
    assert.equal(new Set(busters).size, 3, 'cache-buster differs on every call');
    assert.equal([...firstUrl.searchParams.keys()].join(','), '_', 'plain raw URL only gains the _ parameter');
    assert.equal(secondUrl.searchParams.get('ref'), 'main', 'existing query parameters are preserved');
    for (const call of rawCalls) {
      assert.equal(headerValue(call.headers, 'cache-control'), 'no-cache');
      assert.equal(headerValue(call.headers, 'pragma'), 'no-cache');
      assert.ok(String(headerValue(call.headers, 'accept') ?? '').includes('application/json'));
      assert.ok(String(headerValue(call.headers, 'user-agent') ?? '').startsWith('minimax-plugin-marketplace'));
      assert.equal(hasAuthorizationHeader(call.headers), false);
    }

    const otherTarget = 'https://example.test/index.json?x=1';
    const other = await fetchText(otherTarget);
    assert.equal(other.text, 'plain');
    assert.equal(otherCalls.length, 1);
    assert.equal(otherCalls[0].url, otherTarget, 'non-raw URL is untouched');
    assert.equal(new URL(otherCalls[0].url).searchParams.has('_'), false);
    assert.equal(headerValue(otherCalls[0].headers, 'cache-control'), undefined);
    assert.equal(headerValue(otherCalls[0].headers, 'pragma'), undefined);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('github network: server settings drive proxy and token dynamically', async () => {
  await resetSettings();
  const indexDoc = {
    schema_version: '1',
    source_info: { name: '代理测试源', author: 'tester' },
    plugins: {
      'net-plugin': {
        display_name: 'Net Plugin',
        desc: 'proxy fetched index',
        categories: ['Tools'],
        releases: {
          '1.0.0': { download_url: 'http://example.invalid/net.zip', sha256: 'a'.repeat(64) },
        },
      },
    },
  };
  let proxyMode = 'index';
  const deadProxy = await startProxyServer((req, res) => {
    res.writeHead(503, { 'content-type': 'text/plain' });
    res.end('proxy unavailable');
  });
  const proxy = await startProxyServer((req, res) => {
    if (proxyMode === 'index' && String(req.url).includes('raw.githubusercontent.com/net-owner/net-repo/HEAD/minimax-plugin-bazaar.json')) {
      const body = JSON.stringify(indexDoc);
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(body) });
      res.end(body);
      return;
    }
    res.writeHead(404);
    res.end('not found');
  });
  const directRequests = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const rawUrl = typeof input === 'string' ? input : input && typeof input.url === 'string' ? input.url : String(input);
    if (rawUrl.startsWith('https://raw.githubusercontent.com/net-owner/net-repo/HEAD/minimax-plugin-bazaar.json')) {
      directRequests.push({ url: rawUrl, headers: init?.headers ?? {} });
      return new Response(JSON.stringify(indexDoc), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return originalFetch(input, init);
  };
  let sourceId = null;
  try {
    const setProxy = await api('POST', '/api/settings', { githubProxyUrls: [deadProxy.base, proxy.base], githubTokenClear: true });
    assert.equal(setProxy.status, 200, JSON.stringify(setProxy.body));
    assert.deepEqual(setProxy.body.settings.githubProxyUrls, [deadProxy.base, proxy.base], 'settings API persists multiple proxies in order');
    const added = await api('POST', '/api/sources', { url: 'https://github.com/net-owner/net-repo' });
    assert.equal(added.status, 200, JSON.stringify(added.body));
    const source = added.body.source;
    sourceId = source.id;
    assert.equal(source.error, null);
    assert.equal(source.name, '代理测试源');
    assert.equal(source.entryCount, 1);
    assert.equal(deadProxy.requests.length, 1, 'first configured proxy is tried first');
    assert.equal(hasAuthorizationHeader(deadProxy.requests[0].headers), false, 'first proxy request never carries token');
    assert.equal(proxy.requests.length, 1, 'second configured proxy succeeds after first fails');
    const addedProxy = proxyTarget(proxy.requests[0].url);
    const expectedRaw = 'https://raw.githubusercontent.com/net-owner/net-repo/HEAD/minimax-plugin-bazaar.json';
    assert.equal(addedProxy.href, expectedRaw);
    const addedBust = addedProxy.params.get('_');
    assert.ok(addedBust, 'add source fetches GitHub raw with cache-busting query');
    assert.equal(headerValue(proxy.requests[0].headers, 'cache-control'), 'no-cache');
    assert.equal(headerValue(proxy.requests[0].headers, 'pragma'), 'no-cache');
    assert.equal(hasAuthorizationHeader(proxy.requests[0].headers), false);
    assert.equal(directRequests.length, 0);

    // Token configured with proxy still never sent to proxy.
    await api('POST', '/api/settings', { githubToken: 'stored-secret-token' });
    const refreshedViaProxy = await api('POST', '/api/sources/' + encodeURIComponent(sourceId) + '/refresh');
    assert.equal(refreshedViaProxy.status, 200, JSON.stringify(refreshedViaProxy.body));
    assert.equal(deadProxy.requests.length, 2, 'first proxy retried before second on refresh');
    assert.equal(hasAuthorizationHeader(deadProxy.requests[1].headers), false, 'first proxy refresh never carries token');
    assert.equal(proxy.requests.length, 2);
    assert.equal(hasAuthorizationHeader(proxy.requests[1].headers), false);
    assert.notEqual(proxyTarget(proxy.requests[1].url).params.get('_'), addedBust, 'single source refresh uses a fresh cache-buster');

    // Disable proxy: direct GitHub request now carries Authorization from stored settings.
    await api('POST', '/api/settings', { githubProxyUrls: [] });
    const refreshedDirect = await api('POST', '/api/sources/' + encodeURIComponent(sourceId) + '/refresh');
    assert.equal(refreshedDirect.status, 200, JSON.stringify(refreshedDirect.body));
    assert.equal(refreshedDirect.body.source.error, null);
    assert.equal(deadProxy.requests.length, 2, 'no first-proxy request after disabling proxies');
    assert.equal(proxy.requests.length, 2, 'no proxy request after disabling proxy');
    assert.equal(directRequests.length, 1);
    assert.equal(hasAuthorizationHeader(directRequests[0].headers), false, 'raw host never receives the stored token');
    const directRefreshUrl = new URL(directRequests[0].url);
    assert.equal(directRefreshUrl.origin + directRefreshUrl.pathname, expectedRaw);
    assert.ok(directRefreshUrl.searchParams.get('_'), 'single source refresh keeps cache-busting query');
    assert.equal(headerValue(directRequests[0].headers, 'cache-control'), 'no-cache');
    assert.equal(headerValue(directRequests[0].headers, 'pragma'), 'no-cache');
  } finally {
    if (sourceId) await api('DELETE', '/api/sources/' + encodeURIComponent(sourceId));
    globalThis.fetch = originalFetch;
    await deadProxy.close();
    await proxy.close();
    await resetSettings();
  }
});
