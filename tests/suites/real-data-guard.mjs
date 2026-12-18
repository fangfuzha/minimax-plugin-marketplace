import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';

import { api, state } from '../fixtures/marketplace-server.mjs';
import { snapshotRealMinimax } from '../real-state.mjs';

test('tests never write to the real MiniMax data dir', async () => {
  const { dataDir, pluginsDir } = state;
  const realAfter = await snapshotRealMinimax();
  assert.deepEqual(realAfter, state.realBefore, 'real MiniMax data dir and its plugins dir must be unchanged');
  if (realAfter.exists) assert.equal(realAfter.sourcesJson, false, 'no sources.json in real data dir');
  const health = await api('GET', '/api/health');
  assert.equal(health.body.dataDir, dataDir);
  assert.equal(health.body.pluginsDir, pluginsDir);
  assert.ok(resolve(dataDir).startsWith(resolve(tmpdir())), 'dataDir lives under OS temp dir');
  assert.ok(resolve(pluginsDir).startsWith(resolve(tmpdir())), 'pluginsDir lives under OS temp dir');
  if (realAfter.exists) assert.equal(realAfter.inbox, state.realBefore?.inbox ?? false, 'no inbox dir created in real data dir');
});
