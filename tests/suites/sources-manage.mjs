import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { api, negSpecs, state } from '../fixtures/marketplace-server.mjs';
import { fetchCounts } from '../fixtures/http.mjs';

const fetchCountOf = (pathname) => fetchCounts[pathname];

test('source enable/disable, refresh, delete', async () => {
  const { sourceMainId, sourceBadId, sourceNegId, sourceFileId, dataDir } = state;
  const disabled = await api('POST', '/api/sources/' + sourceMainId + '/enable', { enabled: false });
  assert.equal(disabled.status, 200);
  assert.equal(disabled.body.source.enabled, false);

  const catalogDisabled = await api('GET', '/api/catalog');
  const namesWhileDisabled = catalogDisabled.body.items.map((entry) => entry.name);
  assert.ok(namesWhileDisabled.includes('file-plugin'));
  assert.equal(namesWhileDisabled.includes('demo-plugin'), false, 'disabled source hidden from catalog');
  assert.equal(catalogDisabled.body.items.some((entry) => entry.sourceId === sourceMainId), false);

  const inspectDisabled = await api('POST', '/api/package/inspect', { sourceId: sourceMainId, name: 'demo-plugin', version: '1.0.0' });
  assert.equal(inspectDisabled.status, 400);
  assert.equal(inspectDisabled.body.error.code, 'source-disabled');
  const installDisabled = await api('POST', '/api/install', { sourceId: sourceMainId, name: 'demo-plugin', version: '1.0.0' });
  assert.equal(installDisabled.status, 400);
  assert.equal(installDisabled.body.error.code, 'source-disabled');

  const badEnable = await api('POST', '/api/sources/' + sourceMainId + '/enable', { enabled: 'no' });
  assert.equal(badEnable.status, 400);
  assert.equal(badEnable.body.error.code, 'invalid-request');

  const enabled = await api('POST', '/api/sources/' + sourceMainId + '/enable', { enabled: true });
  assert.equal(enabled.status, 200);
  assert.equal(enabled.body.source.enabled, true);
  const catalogEnabled = await api('GET', '/api/catalog');
  assert.equal(catalogEnabled.body.items.length, 6 + negSpecs.length);

  const refresh = await api('POST', '/api/sources/' + sourceMainId + '/refresh');
  assert.equal(refresh.status, 200);
  assert.equal(refresh.body.source.error, null);
  assert.equal(refresh.body.source.entryCount, 5);
  assert.equal(fetchCountOf('/source/minimax-plugin-bazaar.json'), 3);

  const refreshBad = await api('POST', '/api/sources/' + sourceBadId + '/refresh');
  assert.equal(refreshBad.status, 200);
  assert.equal(refreshBad.body.source.errorCode, 'source-parse-failed');
  assert.ok(refreshBad.body.source.error.length > 0);

  const refreshMissing = await api('POST', '/api/sources/deadbeef0000/refresh');
  assert.equal(refreshMissing.status, 404);
  assert.equal(refreshMissing.body.error.code, 'source-not-found');

  const delNeg = await api('DELETE', '/api/sources/' + sourceNegId);
  assert.equal(delNeg.status, 200);
  assert.equal(delNeg.body.ok, true);
  assert.equal(existsSync(join(dataDir, 'cache', sourceNegId + '.json')), false, 'cache removed with source');
  const delAgain = await api('DELETE', '/api/sources/' + sourceNegId);
  assert.equal(delAgain.status, 404);
  assert.equal(delAgain.body.error.code, 'source-not-found');

  const inspectDeleted = await api('POST', '/api/package/inspect', { sourceId: sourceNegId, name: 'traversal-plugin', version: '1.0.0' });
  assert.equal(inspectDeleted.status, 404);
  assert.equal(inspectDeleted.body.error.code, 'source-not-found');

  await api('DELETE', '/api/sources/' + sourceFileId);
  await api('DELETE', '/api/sources/' + sourceBadId);
  const catalogAfter = await api('GET', '/api/catalog');
  assert.equal(catalogAfter.body.items.length, 5);
  const remaining = await api('GET', '/api/sources');
  assert.deepEqual(remaining.body.sources.map((entry) => entry.id), ['builtin-repo-list', sourceMainId]);
});
