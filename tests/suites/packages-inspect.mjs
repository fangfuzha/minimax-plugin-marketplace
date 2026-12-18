import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';

import { MarketplaceError } from '../../minimax-plugin-marketplace/miniapp/node/lib/errors.mjs';
import { parseZip } from '../../minimax-plugin-marketplace/miniapp/node/lib/zip.mjs';
import { buildPluginZip, buildZip } from '../helpers.mjs';
import { api, negSpecs, state } from '../fixtures/marketplace-server.mjs';

test('inspect: valid packages, permissions extraction and caching', async () => {
  const { sourceMainId, sourceFileId, dataDir, marketplaceBase } = state;
  const rich = await api('POST', '/api/package/inspect', { sourceId: sourceMainId, name: 'demo-plugin', version: '1.0.0' });
  assert.equal(rich.status, 200, JSON.stringify(rich.body));
  assert.equal(rich.body.ok, true);
  assert.equal(rich.body.name, 'demo-plugin');
  assert.equal(rich.body.version, '1.0.0');
  assert.equal(rich.body.size, buildPluginZip({ name: 'demo-plugin', version: '1.0.0' }).length);
  assert.equal(rich.body.fileCount, 7);
  assert.equal(rich.body.manifest.name, 'demo-plugin');
  assert.equal(rich.body.manifest.displayName, 'Demo Plugin');
  assert.equal(rich.body.manifest.version, '1.0.0');
  assert.equal(rich.body.manifest.category, 'Code');
  assert.deepEqual(rich.body.warnings, []);
  const perms = rich.body.permissions;
  assert.equal(perms.mcp.length, 2);
  const stdio = perms.mcp.find((entry) => entry.name === 'demo-stdio');
  assert.deepEqual(stdio, { name: 'demo-stdio', type: 'stdio', command: 'node ./server.js' });
  const http = perms.mcp.find((entry) => entry.name === 'demo-http');
  assert.deepEqual(http, { name: 'demo-http', type: 'streamable-http', url: 'https://mcp.example.test/mcp' });
  assert.deepEqual(perms.hooks, ['node "${PLUGIN_ROOT}/hooks/pre-tool.mjs"']);
  assert.deepEqual(perms.apps, ['demo']);
  assert.equal(perms.skills, 1);
  assert.equal(perms.agents, 0);
  assert.equal(perms.miniApp, true);
  assert.ok(existsSync(join(dataDir, 'downloads', rich.body.archiveSha256 + '.zip')));
  assert.deepEqual(await readdir(join(dataDir, 'tmp')), [], 'inspect temp dir cleaned');

  const deflated = await api('POST', '/api/package/inspect', { sourceId: sourceMainId, name: 'demo-plugin', version: '1.1.0' });
  assert.equal(deflated.status, 200, JSON.stringify(deflated.body));
  assert.equal(deflated.body.version, '1.1.0');
  assert.equal(deflated.body.manifest.version, '1.1.0');
  assert.notEqual(deflated.body.archiveSha256, rich.body.archiveSha256);

  const latest = await api('POST', '/api/package/inspect', { sourceId: sourceMainId, name: 'demo-plugin' });
  assert.equal(latest.status, 200);
  assert.equal(latest.body.version, '1.1.0');

  const miniOnly = await api('POST', '/api/package/inspect', { sourceId: sourceMainId, name: 'mini-only-plugin', version: '1.0.0' });
  assert.equal(miniOnly.status, 200, JSON.stringify(miniOnly.body));
  assert.equal(miniOnly.body.permissions.miniApp, true);
  assert.deepEqual(miniOnly.body.permissions.mcp, []);
  assert.deepEqual(miniOnly.body.permissions.hooks, []);
  assert.deepEqual(miniOnly.body.permissions.apps, []);
  assert.equal(miniOnly.body.permissions.skills, 0);
  assert.equal(miniOnly.body.fileCount, 7);

  const plain = await api('POST', '/api/package/inspect', { sourceId: sourceMainId, name: 'plain-plugin', version: '1.0.0' });
  assert.equal(plain.status, 200, JSON.stringify(plain.body));
  assert.equal(plain.body.permissions.miniApp, false);
  assert.equal(plain.body.permissions.skills, 1);
  assert.equal(plain.body.fileCount, 6);

  const warning = await api('POST', '/api/package/inspect', { sourceId: sourceMainId, name: 'warning-plugin', version: '1.0.0' });
  assert.equal(warning.status, 200, JSON.stringify(warning.body));
  assert.equal(warning.body.warnings.length, 1);
  assert.ok(warning.body.warnings[0].startsWith('size-mismatch'));

  const fileInspect = await api('POST', '/api/package/inspect', { sourceId: sourceFileId, name: 'file-plugin', version: '1.0.0' });
  assert.equal(fileInspect.status, 200, JSON.stringify(fileInspect.body));
  assert.equal(fileInspect.body.manifest.name, 'file-plugin');

  const missingVersion = await api('POST', '/api/package/inspect', { sourceId: sourceMainId, name: 'demo-plugin', version: '9.9.9' });
  assert.equal(missingVersion.status, 404);
  assert.equal(missingVersion.body.error.code, 'version-not-found');

  const missingPlugin = await api('POST', '/api/package/inspect', { sourceId: sourceMainId, name: 'nope-plugin', version: '1.0.0' });
  assert.equal(missingPlugin.status, 404);
  assert.equal(missingPlugin.body.error.code, 'plugin-not-found');

  const missingSource = await api('POST', '/api/package/inspect', { sourceId: 'deadbeef0000', name: 'demo-plugin', version: '1.0.0' });
  assert.equal(missingSource.status, 404);
  assert.equal(missingSource.body.error.code, 'source-not-found');

  const badRequest = await api('POST', '/api/package/inspect', { name: 'demo-plugin' });
  assert.equal(badRequest.status, 400);
  assert.equal(badRequest.body.error.code, 'invalid-request');

  const badJson = await fetch(marketplaceBase + '/api/package/inspect', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-requested-with': 'minimax-plugin-marketplace' },
    body: '{oops',
  });
  assert.equal(badJson.status, 400);
  assert.equal((await badJson.json()).error.code, 'invalid-json');
});

test('inspect: hostile packages are rejected with specific error codes', async () => {
  const { sourceNegId, dataDir } = state;
  const failures = [];
  for (const spec of negSpecs) {
    const res = await api('POST', '/api/package/inspect', { sourceId: sourceNegId, name: spec.name, version: '1.0.0' });
    const ok = res.status === spec.status && res.body?.ok === false && res.body?.error?.code === spec.code;
    if (!ok) failures.push(spec.name + ': expected ' + spec.status + '/' + spec.code + ', got ' + res.status + '/' + (res.body?.error?.code ?? JSON.stringify(res.body)));
  }
  assert.deepEqual(failures, []);
  assert.equal(existsSync(join(dataDir, 'downloads', '0'.repeat(64) + '.zip')), false, 'failed sha256 download not cached');
  const downloadEntries = await readdir(join(dataDir, 'downloads'));
  assert.deepEqual(downloadEntries.filter((name) => name.includes('.part-') || name.endsWith('.tmp')), []);
  assert.deepEqual(await readdir(join(dataDir, 'tmp')), [], 'all failed inspect temp dirs cleaned');
});

test('zip: out-of-bounds local extra field maps to 400 invalid-zip instead of RangeError', () => {
  const archive = buildZip([{ name: 'a.txt', data: Buffer.from('hello') }]);
  // 本地文件头偏移 28 为 extra field 长度；声明长度超过缓冲区即为畸形归档。
  archive.writeUInt16LE(0xffff, 28);
  assert.throws(
    () => parseZip(archive),
    (err) => err instanceof MarketplaceError && err.code === 'invalid-zip' && err.status === 400,
  );
});

test('zip: explicit directory entries are accepted while file/directory conflicts stay rejected', () => {
  const nestedFirst = buildZip([
    { name: 'wrapper/skills/demo/', data: Buffer.alloc(0) },
    { name: 'wrapper/skills/demo/SKILL.md', data: Buffer.from('skill') },
    { name: 'wrapper/.minimax-plugin/', data: Buffer.alloc(0) },
    { name: 'wrapper/.minimax-plugin/plugin.json', data: Buffer.from('{}') },
    { name: 'wrapper/', data: Buffer.alloc(0) },
  ]);
  const nestedEntries = parseZip(nestedFirst);
  assert.deepEqual(
    nestedEntries.map((entry) => [entry.path, entry.isDirectory]),
    [
      ['wrapper/skills/demo', true],
      ['wrapper/skills/demo/SKILL.md', false],
      ['wrapper/.minimax-plugin', true],
      ['wrapper/.minimax-plugin/plugin.json', false],
      ['wrapper', true],
    ],
  );

  const parentFirst = buildZip([
    { name: 'pkg/', data: Buffer.alloc(0) },
    { name: 'pkg/sub/', data: Buffer.alloc(0) },
    { name: 'pkg/sub/file.txt', data: Buffer.from('x') },
    { name: 'pkg/after/', data: Buffer.alloc(0) },
  ]);
  const parentEntries = parseZip(parentFirst);
  assert.deepEqual(
    parentEntries.map((entry) => entry.path),
    ['pkg', 'pkg/sub', 'pkg/sub/file.txt', 'pkg/after'],
  );
  assert.equal(parentEntries.find((entry) => entry.path === 'pkg/sub').isDirectory, true);

  const conflicts = [
    ['file then same-name dir', [{ name: 'foo', data: Buffer.from('x') }, { name: 'foo/', data: Buffer.alloc(0) }]],
    ['file as ancestor of file', [{ name: 'foo', data: Buffer.from('x') }, { name: 'foo/bar.txt', data: Buffer.from('y') }]],
    ['file as ancestor of dir', [{ name: 'Foo', data: Buffer.from('x') }, { name: 'foo/bar/', data: Buffer.alloc(0) }]],
    ['dir then same-name file (case-insensitive)', [{ name: 'foo/', data: Buffer.alloc(0) }, { name: 'Foo', data: Buffer.from('x') }]],
    ['duplicate file (case-insensitive)', [{ name: 'Foo', data: Buffer.from('x') }, { name: 'foo', data: Buffer.from('y') }]],
    ['duplicate dir (case-insensitive)', [{ name: 'Foo/', data: Buffer.alloc(0) }, { name: 'foo/', data: Buffer.alloc(0) }]],
  ];
  for (const [label, entries] of conflicts) {
    let thrown = null;
    try {
      parseZip(buildZip(entries));
    } catch (error) {
      thrown = error;
    }
    assert.ok(thrown, label + ' should be rejected');
    assert.equal(thrown.code, 'duplicate-path', label);
    assert.equal(thrown.status, 400, label);
  }
});
