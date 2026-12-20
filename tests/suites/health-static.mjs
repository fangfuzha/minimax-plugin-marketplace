import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { api, apiRaw, state } from '../fixtures/marketplace-server.mjs';

test('health, static client routes and path traversal protection', async () => {
  const { marketplaceBase, pluginsDir, dataDir, packageRoot } = state;
  assert.equal(marketplaceBase.startsWith('http://127.0.0.1:'), true);
  const manifest = JSON.parse(await readFile(join(packageRoot, '.minimax-plugin', 'plugin.json'), 'utf8'));
  const health = await api('GET', '/api/health');
  assert.equal(health.status, 200);
  assert.equal(health.body.ok, true);
  assert.equal(health.body.version, manifest.version);
  assert.equal(health.body.pluginsDir, pluginsDir);
  assert.equal(health.body.dataDir, dataDir);

  const page = await apiRaw('GET', '/marketplace');
  assert.equal(page.status, 200);
  assert.ok(page.text.includes('marketplace-client'));
  assert.ok(String(page.headers.get('content-type')).includes('text/html'));

  const pageSlash = await apiRaw('GET', '/marketplace/');
  assert.equal(pageSlash.status, 200);
  assert.ok(pageSlash.text.includes('marketplace-client'));

  const script = await apiRaw('GET', '/marketplace/app.js');
  assert.equal(script.status, 200);
  assert.ok(String(script.headers.get('content-type')).includes('javascript'));
  assert.ok(script.text.includes('marketplace-app'));

  const nested = await apiRaw('GET', '/marketplace/nested/data.json');
  assert.equal(nested.status, 200);
  assert.equal(JSON.parse(nested.text).ok, true);

  const traversal = await apiRaw('GET', '/marketplace/%2e%2e/%2e%2e/secret.txt');
  assert.ok(traversal.status === 400 || traversal.status === 404, 'encoded traversal rejected, got ' + traversal.status);

  const missing = await apiRaw('GET', '/marketplace/nope.js');
  assert.equal(missing.status, 404);
  assert.equal(JSON.parse(missing.text).error.code, 'not-found');

  const unknownApi = await api('GET', '/api/unknown');
  assert.equal(unknownApi.status, 404);
  assert.equal(unknownApi.body.ok, false);
  assert.equal(unknownApi.body.error.code, 'not-found');

  const sources = await api('GET', '/api/sources');
  assert.equal(sources.status, 200);
  assert.equal(sources.body.ok, true);
  assert.equal(sources.body.sources.length, 1);
  const builtin = sources.body.sources[0];
  assert.equal(builtin.id, 'builtin-repo-list');
  assert.equal(builtin.builtin, true);
  assert.equal(builtin.kind, 'list');
  assert.equal(builtin.name, 'minimax-plugin-repo-list.txt');
  assert.equal(builtin.url, 'minimax-plugin-repo-list.txt');
  assert.equal(builtin.enabled, true);
  assert.equal(builtin.error, null);
  assert.equal(builtin.childCount, 0);
  assert.equal(builtin.entryCount, 0);
});

test('split client static assets are served with correct content types', async () => {
  const page = await apiRaw('GET', '/marketplace');
  assert.equal(page.status, 200);
  assert.ok(String(page.headers.get('content-type')).includes('text/html'));
  assert.ok(page.text.includes('marketplace-client'));

  const css = await apiRaw('GET', '/marketplace/css/tokens.css');
  assert.equal(css.status, 200);
  assert.equal(css.headers.get('content-type'), 'text/css; charset=utf-8');
  assert.ok(css.text.includes('--mcp-test-token'));

  const js = await apiRaw('GET', '/marketplace/js/main.js');
  assert.equal(js.status, 200);
  assert.ok(String(js.headers.get('content-type')).includes('javascript'));
  assert.ok(js.text.includes('marketplace-main'));
});
