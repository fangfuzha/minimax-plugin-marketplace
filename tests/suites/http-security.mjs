import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';

import { assertPublicHttpTarget, isPrivateAddress, isPrivateNetworkAllowed, safeFetch, setAllowPrivateNetwork } from '../../minimax-plugin-marketplace/miniapp/node/lib/net.mjs';
import { resolveSourceTarget } from '../../minimax-plugin-marketplace/miniapp/node/lib/source-url.mjs';
import { state } from '../fixtures/marketplace-server.mjs';

/**
 * 用 node:http 直接发请求，便于伪造 Host/Origin/Content-Type 等头（fetch 不允许改 Host）。
 */
function rawRequest(method, path, { headers = {}, body = null } = {}) {
  const base = new URL(state.marketplaceBase);
  return new Promise((resolve, reject) => {
    const req = request({ host: base.hostname, port: base.port, path, method, headers }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try {
          json = text ? JSON.parse(text) : null;
        } catch {
          json = null;
        }
        resolve({ status: res.statusCode, body: json, text });
      });
    });
    req.on('error', reject);
    if (body !== null) req.write(body);
    req.end();
  });
}

test('local API validates loopback Host, same-origin Origin, custom header and JSON content type', async () => {
  const ok = await rawRequest('GET', '/api/health');
  assert.equal(ok.status, 200, ok.text);

  const ipv6Host = await rawRequest('GET', '/api/health', { headers: { host: '[::1]:1234' } });
  assert.equal(ipv6Host.status, 200, 'IPv6 loopback Host form is accepted');

  const localhostHost = await rawRequest('GET', '/api/health', { headers: { host: 'localhost:1234' } });
  assert.equal(localhostHost.status, 200);

  const badHost = await rawRequest('GET', '/api/health', { headers: { host: 'evil.example:80' } });
  assert.equal(badHost.status, 403);
  assert.equal(badHost.body.error.code, 'forbidden-request');

  const staticBadHost = await rawRequest('GET', '/marketplace', { headers: { host: 'evil.example' } });
  assert.equal(staticBadHost.status, 403, 'static resources are guarded too');

  const sameOrigin = await rawRequest('GET', '/api/health', { headers: { origin: state.marketplaceBase } });
  assert.equal(sameOrigin.status, 200);

  const crossOrigin = await rawRequest('GET', '/api/health', { headers: { origin: 'https://evil.example' } });
  assert.equal(crossOrigin.status, 403);
  assert.equal(crossOrigin.body.error.code, 'forbidden-request');

  const portMismatch = await rawRequest('GET', '/api/health', { headers: { origin: 'http://127.0.0.1:1' } });
  assert.equal(portMismatch.status, 403);

  const nullOrigin = await rawRequest('GET', '/api/health', { headers: { origin: 'null' } });
  assert.equal(nullOrigin.status, 403);

  const noHeader = await rawRequest('POST', '/api/open-repo');
  assert.equal(noHeader.status, 403);
  assert.equal(noHeader.body.error.code, 'forbidden-request');

  const wrongHeader = await rawRequest('POST', '/api/open-repo', { headers: { 'x-requested-with': 'nope' } });
  assert.equal(wrongHeader.status, 403);

  const withHeader = await rawRequest('POST', '/api/open-repo', {
    headers: { 'x-requested-with': 'minimax-plugin-marketplace' },
  });
  assert.equal(withHeader.status, 200, withHeader.text);

  const wrongType = await rawRequest('POST', '/api/package/inspect', {
    headers: { 'content-type': 'text/plain', 'x-requested-with': 'minimax-plugin-marketplace' },
    body: JSON.stringify({ sourceId: 'x', name: 'y' }),
  });
  assert.equal(wrongType.status, 400);
  assert.equal(wrongType.body.error.code, 'invalid-request');

  const jsonWithCharset = await rawRequest('POST', '/api/package/inspect', {
    headers: { 'content-type': 'application/json; charset=utf-8', 'x-requested-with': 'minimax-plugin-marketplace' },
    body: JSON.stringify({}),
  });
  assert.equal(jsonWithCharset.status, 400);
  assert.equal(jsonWithCharset.body.error.code, 'invalid-request', 'empty sourceId is not a content-type error');

  const emptyBodyNoType = await rawRequest('POST', '/api/open-repo', {
    headers: { 'x-requested-with': 'minimax-plugin-marketplace' },
  });
  assert.equal(emptyBodyNoType.status, 200, 'empty body keeps working without Content-Type');
});

test('SSRF guard rejects private targets, embedded credentials and redirects into private networks', async () => {
  for (const address of ['127.0.0.1', '10.1.2.3', '172.20.1.1', '192.168.1.1', '169.254.1.1', '0.0.0.0', '224.0.0.1']) {
    assert.equal(isPrivateAddress(address), true, address);
  }
  for (const address of ['::1', 'fe80::1', 'fd00::1', 'ff02::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1']) {
    assert.equal(isPrivateAddress(address), true, address);
  }
  for (const address of ['93.184.216.34', '2606:2800:220:1:248:1893:25c8:1946']) {
    assert.equal(isPrivateAddress(address), false, address);
  }

  const previous = isPrivateNetworkAllowed();
  setAllowPrivateNetwork(false);
  try {
    const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }];
    const privateLookup = async () => [{ address: '127.0.0.1', family: 4 }];
    await assertPublicHttpTarget('https://public.example/index.json', { lookup: publicLookup });
    await assert.rejects(
      () => assertPublicHttpTarget('http://127.0.0.1:8080/x.json', { lookup: publicLookup }),
      /私网/,
    );
    await assert.rejects(
      () => assertPublicHttpTarget('https://private.example/x.json', { lookup: privateLookup }),
      /私网/,
    );
    await assert.rejects(
      () => assertPublicHttpTarget('https://user:pass@public.example/x.json', { lookup: publicLookup }),
      /凭据/,
    );

    const originalFetch = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = async () => {
      calls += 1;
      return new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/secret' } });
    };
    try {
      await assert.rejects(() => safeFetch('https://public.example/start', {}, { lookup: publicLookup }), /私网/);
      assert.equal(calls, 1, 'redirect target is validated before the second request');
    } finally {
      globalThis.fetch = originalFetch;
    }
  } finally {
    setAllowPrivateNetwork(previous);
  }

  assert.throws(
    () => resolveSourceTarget('https://user:pass@example.com/minimax-plugin-bazaar.json'),
    (err) => err.code === 'invalid-source-url' && err.status === 400,
  );
});
