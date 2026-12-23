import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { createCoordination } from '../../minimax-plugin-marketplace/miniapp/node/lib/coordination.mjs';
import {
  cleanupAbandonedPreviews,
  createPreviewStore,
} from '../../minimax-plugin-marketplace/miniapp/node/lib/install-previews.mjs';
import {
  appendPendingAction,
  clearPendingActions,
  readPendingActions,
} from '../../minimax-plugin-marketplace/miniapp/node/lib/pending-actions.mjs';
import { start } from '../../minimax-plugin-marketplace/miniapp/node/server.mjs';
import { state } from '../fixtures/marketplace-server.mjs';

async function freshRoot(label) {
  return mkdtemp(join(state.tempRoot, label + '-'));
}

async function withIsolatedMarket(run) {
  const root = await freshRoot('phase2-market');
  const dataDir = join(root, 'data');
  const pluginsDir = join(root, 'plugins');
  await mkdir(dataDir, { recursive: true });
  await mkdir(pluginsDir, { recursive: true });
  const previousPluginsDir = process.env.MARKETPLACE_PLUGINS_DIR;
  process.env.MARKETPLACE_PLUGINS_DIR = pluginsDir;
  const abort = new AbortController();
  let started = null;
  try {
    started = await start({
      pluginRoot: state.pluginRoot,
      dataDir,
      listen: { host: '127.0.0.1', port: 0 },
      signal: abort.signal,
      allowPrivateNetwork: true,
      logger: { info() {}, warn() {} },
      openExternal: async () => ({ ok: true }),
      openDirectory: async () => ({ ok: true }),
    });
    const call = async (method, path, body) => {
      const headers = method === 'GET' ? {} : { 'x-requested-with': 'minimax-plugin-marketplace' };
      const init = { method, headers };
      if (body !== undefined) {
        init.headers = { ...headers, 'content-type': 'application/json' };
        init.body = JSON.stringify(body);
      }
      const response = await fetch('http://127.0.0.1:' + started.port + path, init);
      const text = await response.text();
      let parsed = null;
      try {
        parsed = text ? JSON.parse(text) : null;
      } catch {
        parsed = { raw: text };
      }
      return { status: response.status, body: parsed };
    };
    return await run({ call, dataDir, pluginsDir, root, httpBase: state.httpBase });
  } finally {
    if (started) await started.dispose().catch(() => {});
    abort.abort();
    if (previousPluginsDir === undefined) delete process.env.MARKETPLACE_PLUGINS_DIR;
    else process.env.MARKETPLACE_PLUGINS_DIR = previousPluginsDir;
    await rm(root, { recursive: true, force: true }).catch(() => {});
  }
}

test('coordination: prepare is exclusive, readers share, writer excludes and errors release lanes', async () => {
  const c = createCoordination();
  const gate = Promise.withResolvers();
  const preparation = c.prepare(() => gate.promise);
  try {
    await assert.rejects(c.prepare(async () => 2), { code: 'mutation-busy', status: 409 });
    assert.equal(await c.read(() => 3), 3, 'prepare does not block reads');
    assert.equal(await c.write(() => 4), 4, 'prepare does not block writes');
  } finally {
    gate.resolve();
    await preparation;
  }

  const scanned = Promise.withResolvers();
  const swapping = Promise.withResolvers();
  const release = Promise.withResolvers();
  const seen = [];
  const reading = c.read(async () => {
    await scanned.promise;
    seen.push('old');
  });
  await c.read(() => seen.push('parallel'));
  const writing = c.write(async () => {
    seen.push('begin');
    swapping.resolve();
    await release.promise;
    seen.push('end');
  });
  const second = c.read(() => seen.push('new'));
  await assert.rejects(c.write(() => {}), { code: 'mutation-busy' });
  scanned.resolve();
  await swapping.promise;
  assert.deepEqual(seen, ['parallel', 'old', 'begin'], 'new readers wait for the writer');
  release.resolve();
  await Promise.all([reading, writing, second]);
  assert.deepEqual(seen, ['parallel', 'old', 'begin', 'end', 'new']);

  for (const lane of ['prepare', 'read', 'write']) {
    await assert.rejects(c[lane](() => { throw new Error('boom'); }), /boom/);
    assert.equal(await c[lane](() => 'ok'), 'ok', lane + ' lane is released after an error');
  }
  c.dispose();
});

test('coordination: source and target revisions detect invalidation, changes and tampering', async () => {
  const root = await freshRoot('coord-revision');
  try {
    const c = createCoordination({ dataDir: root });
    const target = join(root, 'sample');
    assert.equal(c.targetRevision(root, 'sample'), 'absent');
    await mkdir(target);
    const initial = c.targetRevision(root, 'sample');
    assert.notEqual(initial, 'absent');
    assert.notEqual(
      createCoordination({ dataDir: root }).targetRevision(root, 'sample'),
      initial,
      'revisions are bound to one instance',
    );

    const source = c.sourceRevision();
    const oldSignal = c.sourceSignal();
    c.invalidateSource();
    assert.equal(oldSignal.aborted, true);
    assert.equal(oldSignal.reason.code, 'source-changed');
    assert.equal(c.sourceSignal().aborted, false);
    assert.throws(() => c.assertSource(source), { code: 'source-changed', status: 409 });

    c.changed(root, 'other');
    assert.equal(c.targetRevision(root, 'sample'), initial, 'other plugins do not affect this target');
    assert.equal(c.targetEpoch(root, 'sample'), 0);
    c.changed(root, 'sample');
    assert.equal(c.targetEpoch(root, 'sample'), 1);
    const changed = c.targetRevision(root, 'sample');
    assert.notEqual(changed, initial);

    await writeFile(join(target, '.minimax-plugin-marketplace.attestation'), 'a'.repeat(129));
    const stamped = c.targetRevision(root, 'sample');
    assert.notEqual(stamped, changed, 'attestation bytes are part of the revision');
    await writeFile(join(target, '.minimax-plugin-marketplace.json'), '{"schemaVersion":1}');
    assert.notEqual(c.targetRevision(root, 'sample'), stamped, 'legacy marker bytes are part of the revision');

    await rename(target, join(root, 'backup'));
    await mkdir(target);
    assert.notEqual(c.targetRevision(root, 'sample'), stamped, 'a replaced directory has a new identity');
    await assert.rejects(async () => c.targetRevision(root, '../evil'), { status: 400 });
    c.dispose();
  } finally {
    await rm(root, { recursive: true, force: true }).catch(() => {});
  }
});

test('preview store: single pending preview, TTL expiry, token mismatch and abandoned cleanup', async () => {
  const root = await freshRoot('preview-store');
  try {
    let clock = 0;
    const store = createPreviewStore({
      dataDir: root,
      now: () => clock,
      timers: { setTimeout: () => 0, clearTimeout() {} },
    });
    const firstStage = join(root, 'install-preview-111-aaaaaa');
    await mkdir(firstStage);
    await store.set({ previewToken: 'first', pluginId: 'p', stageDir: firstStage, expires: 100 });
    const secondStage = join(root, 'install-preview-111-bbbbbb');
    await mkdir(secondStage);
    await store.set({ previewToken: 'second', pluginId: 'p', stageDir: secondStage, expires: 1000 });
    assert.equal(existsSync(firstStage), false, 'a new preview removes the previous stage');
    assert.equal(await store.take('wrong'), null, 'a wrong token never consumes the preview');
    assert.equal(store.peek().previewToken, 'second');
    assert.equal(await store.take('second', 'other-plugin'), null, 'a plugin mismatch never consumes the preview');
    assert.equal(store.peek().previewToken, 'second');
    clock = 2000;
    assert.equal(await store.take('second'), null, 'expired previews are rejected');
    assert.equal(existsSync(secondStage), false, 'expired stage is removed');
    await store.dispose();

    const dead = join(root, 'install-preview-999999-abcdef');
    const live = join(root, 'install-preview-' + process.pid + '-abcdef');
    await mkdir(dead);
    await mkdir(live);
    const result = await cleanupAbandonedPreviews({ dataDir: root });
    assert.equal(result.removed, 1);
    assert.equal(existsSync(dead), false, 'dead pid preview is removed');
    assert.equal(existsSync(live), true, 'live pid preview is kept');
  } finally {
    await rm(root, { recursive: true, force: true }).catch(() => {});
  }
});

test('pending actions: newest first, capped at 50, dismiss clears and corrupt file is tolerated', async () => {
  const root = await freshRoot('pending-actions');
  try {
    for (let i = 0; i < 55; i += 1) {
      await appendPendingAction(root, { type: 'updated', name: 'demo-plugin', version: '1.' + i + '.0' });
    }
    const actions = await readPendingActions(root);
    assert.equal(actions.length, 50);
    assert.equal(actions[0].version, '1.54.0', 'newest first');
    assert.equal(actions[49].version, '1.5.0', 'oldest entries are dropped');
    assert.equal(actions[0].type, 'updated');
    assert.equal(actions[0].name, 'demo-plugin');
    assert.equal(typeof actions[0].at, 'string');

    assert.equal(await clearPendingActions(root), true);
    assert.deepEqual(await readPendingActions(root), []);
    await writeFile(join(root, 'pending-actions.json'), '{ broken json');
    assert.deepEqual(await readPendingActions(root), [], 'corrupt file is treated as empty');
  } finally {
    await rm(root, { recursive: true, force: true }).catch(() => {});
  }
});

test('preview tokens: single use, superseded, target/source changes, tampering, downgrade and pending actions', async () => {
  await withIsolatedMarket(async ({ call, dataDir, pluginsDir, httpBase }) => {
    const added = await call('POST', '/api/sources', { url: httpBase + '/upd/minimax-plugin-bazaar.json' });
    assert.equal(added.status, 200, JSON.stringify(added.body));
    const sourceId = added.body.source.id;
    const name = 'upd-plugin';
    const previewInstall = (version) => call('POST', '/api/install/preview', { sourceId, name, version });
    const applyInstall = (previewToken, confirm = name) =>
      call('POST', '/api/install', { previewToken, confirm, mode: 'direct' });

    let preview = await previewInstall('1.0.0');
    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    assert.equal(preview.body.intent, 'install');
    assert.equal(preview.body.name, name);
    assert.equal(preview.body.installedVersion, null);
    assert.ok(preview.body.targetRevision);
    assert.ok(preview.body.sourceRevision);
    assert.equal(typeof preview.body.expiresAt, 'string');
    const badConfirm = await applyInstall(preview.body.previewToken, 'other-plugin');
    assert.equal(badConfirm.status, 400);
    assert.equal(badConfirm.body.error.code, 'confirm-required');

    preview = await previewInstall('1.0.0');
    const supersededToken = preview.body.previewToken;
    const newer = await previewInstall('1.0.0');
    assert.notEqual(newer.body.previewToken, supersededToken);
    const superseded = await applyInstall(supersededToken);
    assert.equal(superseded.status, 409);
    assert.equal(superseded.body.error.code, 'confirmation-required');
    const applied = await applyInstall(newer.body.previewToken);
    assert.equal(applied.status, 200, JSON.stringify(applied.body));
    assert.equal(applied.body.action, 'installed');
    assert.equal(applied.body.backupId, null);
    assert.ok(applied.body.targetRevision);
    assert.ok(applied.body.sourceRevision);
    assert.equal(
      existsSync(join(pluginsDir, name, '.minimax-plugin-marketplace.attestation')),
      true,
      'applied install is attested',
    );
    const reused = await applyInstall(newer.body.previewToken);
    assert.equal(reused.status, 409);
    assert.equal(reused.body.error.code, 'confirmation-required');

    const updatePreview = await call('POST', '/api/update/preview', { name });
    assert.equal(updatePreview.status, 200, JSON.stringify(updatePreview.body));
    assert.equal(updatePreview.body.intent, 'update');
    assert.equal(updatePreview.body.installedVersion, '1.0.0');
    const appliedUpdate = await call('POST', '/api/update', {
      name,
      previewToken: updatePreview.body.previewToken,
    });
    assert.equal(appliedUpdate.status, 200, JSON.stringify(appliedUpdate.body));
    assert.equal(appliedUpdate.body.fromVersion, '1.0.0');
    assert.equal(appliedUpdate.body.toVersion, '2.0.0');
    assert.ok(appliedUpdate.body.backupId);

    const upToDate = await call('POST', '/api/update/preview', { name });
    assert.equal(upToDate.status, 200);
    assert.equal(upToDate.body.upToDate, true);

    const downgrade = await previewInstall('1.0.0');
    assert.equal(downgrade.status, 409, JSON.stringify(downgrade.body));
    assert.equal(downgrade.body.error.code, 'version-downgrade');

    preview = await previewInstall('2.0.0');
    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    assert.equal(preview.body.intent, 'reinstall');
    await rename(join(pluginsDir, name), join(pluginsDir, name + '-moved'));
    const targetChanged = await applyInstall(preview.body.previewToken);
    assert.equal(targetChanged.status, 409, JSON.stringify(targetChanged.body));
    assert.equal(targetChanged.body.error.code, 'target-changed');
    await rename(join(pluginsDir, name + '-moved'), join(pluginsDir, name));

    preview = await previewInstall('2.0.0');
    const refreshed = await call('POST', '/api/sources/' + encodeURIComponent(sourceId) + '/refresh');
    assert.equal(refreshed.status, 200, JSON.stringify(refreshed.body));
    const sourceChanged = await applyInstall(preview.body.previewToken);
    assert.equal(sourceChanged.status, 409, JSON.stringify(sourceChanged.body));
    assert.equal(sourceChanged.body.error.code, 'source-changed');

    preview = await previewInstall('2.0.0');
    const previewDirs = (await readdir(dataDir)).filter((entry) => entry.startsWith('install-preview-'));
    assert.equal(previewDirs.length, 1);
    await writeFile(join(dataDir, previewDirs[0], 'icon.png'), 'tampered');
    const tampered = await applyInstall(preview.body.previewToken);
    assert.equal(tampered.status, 409, JSON.stringify(tampered.body));
    assert.equal(tampered.body.error.code, 'confirmation-required');
    assert.deepEqual(
      (await readdir(dataDir)).filter((entry) => entry.startsWith('install-preview-')),
      [],
      'preview directory is cleaned after a failed apply',
    );

    const settingsBefore = await call('GET', '/api/settings');
    assert.ok(settingsBefore.body.sourceRevision);
    const unrelated = await call('POST', '/api/settings', { autoCleanDownloads: false });
    assert.equal(unrelated.body.sourceRevision, settingsBefore.body.sourceRevision, 'unrelated settings keep the revision');
    await call('POST', '/api/settings', { githubTokenClear: true });
    assert.notEqual(
      (await call('GET', '/api/settings')).body.sourceRevision,
      settingsBefore.body.sourceRevision,
      'source-related settings invalidate the revision',
    );

    const installed = await call('GET', '/api/installed');
    assert.ok(installed.body.pendingActions.length >= 2);
    assert.ok(installed.body.pendingActions.every((action) => ['installed', 'updated'].includes(action.type)));
    assert.ok(installed.body.items.find((item) => item.name === name).targetRevision);
    const dismissed = await call('POST', '/api/pending-actions/dismiss', {});
    assert.equal(dismissed.status, 200);
    assert.deepEqual((await call('GET', '/api/installed')).body.pendingActions, []);

    assert.deepEqual(
      (await readdir(pluginsDir)).filter((entry) => entry.startsWith('.marketplace-staging-')),
      [],
      'no staging residue',
    );
  });
});
