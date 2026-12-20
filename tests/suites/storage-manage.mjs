import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readdir, symlink, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { measureDirectory } from '../../minimax-plugin-marketplace/miniapp/node/lib/storage.mjs';
import { api, state } from '../fixtures/marketplace-server.mjs';

test('storage manage: directory listing, stats and open targets', async () => {
  const { dataDir, pluginsDir, tempRoot } = state;
  const missing = await measureDirectory(join(tempRoot, 'definitely-missing-dir'));
  assert.deepEqual(missing, { exists: false, fileCount: 0, sizeBytes: 0 });

  const baseline = await api('GET', '/api/storage');
  assert.equal(baseline.status, 200, JSON.stringify(baseline.body));
  assert.equal(baseline.body.ok, true);
  assert.deepEqual(
    baseline.body.dirs.map((dir) => dir.key),
    ['data', 'downloads', 'cache', 'logs', 'inbox', 'tmp', 'trash', 'plugins'],
  );
  const pathByKey = Object.fromEntries(baseline.body.dirs.map((dir) => [dir.key, dir.path]));
  assert.equal(pathByKey.data, dataDir);
  assert.equal(pathByKey.downloads, join(dataDir, 'downloads'));
  assert.equal(pathByKey.cache, join(dataDir, 'cache'));
  assert.equal(pathByKey.logs, join(dataDir, 'logs'));
  assert.equal(pathByKey.inbox, join(dataDir, 'inbox'));
  assert.equal(pathByKey.tmp, join(dataDir, 'tmp'));
  assert.equal(pathByKey.trash, join(dataDir, 'trash'));
  assert.equal(pathByKey.plugins, pluginsDir);
  const beforeByKey = Object.fromEntries(baseline.body.dirs.map((dir) => [dir.key, dir]));
  for (const key of ['data', 'downloads', 'cache', 'logs', 'inbox', 'tmp', 'trash']) {
    assert.equal(beforeByKey[key].exists, true, key + ' exists');
  }
  assert.equal(
    baseline.body.totalSizeBytes,
    baseline.body.dirs.reduce((sum, dir) => sum + dir.sizeBytes, 0),
    'totalSizeBytes equals sum of dir sizes',
  );

  await mkdir(join(dataDir, 'cache', 'storage-nested'), { recursive: true });
  await writeFile(join(dataDir, 'cache', 'storage-nested', 'a.bin'), Buffer.alloc(10, 1));
  await writeFile(join(dataDir, 'cache', 'storage-test.bin'), Buffer.alloc(5, 2));

  const after = await api('GET', '/api/storage');
  assert.equal(after.status, 200);
  const afterByKey = Object.fromEntries(after.body.dirs.map((dir) => [dir.key, dir]));
  assert.equal(afterByKey.cache.fileCount, beforeByKey.cache.fileCount + 2);
  assert.equal(afterByKey.cache.sizeBytes, beforeByKey.cache.sizeBytes + 15);
  assert.equal(afterByKey.data.fileCount, beforeByKey.data.fileCount + 2);
  assert.equal(afterByKey.data.sizeBytes, beforeByKey.data.sizeBytes + 15);
  assert.equal(
    after.body.totalSizeBytes,
    after.body.dirs.reduce((sum, dir) => sum + dir.sizeBytes, 0),
  );

  const prevOpenedUrls = state.openedUrls;
  const prevOpenedDirs = state.openedDirs;
  const prevResult = state.openerResult;
  try {
    state.openedUrls = [];
    state.openedDirs = [];
    state.openerResult = { ok: true };
    const opened = await api('POST', '/api/storage/open', { target: 'cache' });
    assert.equal(opened.status, 200, JSON.stringify(opened.body));
    assert.equal(opened.body.ok, true);
    assert.equal(opened.body.target, 'cache');
    assert.equal(state.openedDirs[state.openedDirs.length - 1], join(dataDir, 'cache'), 'storage open uses the directory opener');
    assert.equal(state.openedUrls.length, 0, 'storage open never calls the URL external opener');
    const openedLogs = await api('POST', '/api/storage/open', { target: 'logs' });
    assert.equal(openedLogs.status, 200, JSON.stringify(openedLogs.body));
    assert.equal(openedLogs.body.ok, true);
    assert.equal(openedLogs.body.target, 'logs');
    assert.equal(state.openedDirs[state.openedDirs.length - 1], join(dataDir, 'logs'), 'storage open supports the logs directory');
    state.openerResult = { ok: false, reason: 'boom' };
    const failed = await api('POST', '/api/storage/open', { target: 'tmp' });
    assert.equal(failed.status, 200);
    assert.equal(failed.body.ok, false);
    assert.equal(failed.body.reason, 'boom');
    assert.equal(state.openedDirs[state.openedDirs.length - 1], join(dataDir, 'tmp'));
    assert.equal(state.openedUrls.length, 0, 'failed storage open also stays on the directory opener');
    for (const badTarget of ['bogus', '', '../data', null, 5]) {
      const bad = await api('POST', '/api/storage/open', { target: badTarget });
      assert.equal(bad.status, 400, JSON.stringify(badTarget));
      assert.equal(bad.body.error.code, 'invalid-storage-target');
    }
    const missingBody = await api('POST', '/api/storage/open', {});
    assert.equal(missingBody.status, 400);
    assert.equal(missingBody.body.error.code, 'invalid-storage-target');

    // inbox: 缺省 entry 打开根目录，entry 打开具体子目录（不创建、不越界）
    const inboxEntryDir = join(dataDir, 'inbox', 'storage-open-entry');
    await mkdir(inboxEntryDir, { recursive: true });
    state.openerResult = { ok: true };
    state.openedDirs = [];
    const openEntry = await api('POST', '/api/storage/open', { target: 'inbox', entry: 'storage-open-entry' });
    assert.equal(openEntry.status, 200, JSON.stringify(openEntry.body));
    assert.equal(openEntry.body.ok, true);
    assert.equal(openEntry.body.target, 'inbox');
    assert.equal(openEntry.body.entry, 'storage-open-entry');
    assert.deepEqual(state.openedDirs, [inboxEntryDir], 'entry opens the concrete inbox directory');

    state.openedDirs = [];
    const openRoot = await api('POST', '/api/storage/open', { target: 'inbox' });
    assert.equal(openRoot.status, 200, JSON.stringify(openRoot.body));
    assert.equal(openRoot.body.ok, true);
    assert.equal(openRoot.body.entry, undefined);
    assert.deepEqual(state.openedDirs, [join(dataDir, 'inbox')], 'missing entry keeps opening the inbox root');

    const openedBeforeInvalid = state.openedDirs.length;
    for (const badEntry of ['../x', 'a/b', 'a\\b', '.', '..', 'C:\\Windows', '/abs', 'nul\0byte', 'does-not-exist', '', 5, {}, []]) {
      const bad = await api('POST', '/api/storage/open', { target: 'inbox', entry: badEntry });
      assert.equal(bad.status, 400, JSON.stringify(badEntry));
      assert.equal(bad.body.error.code, 'invalid-storage-target', JSON.stringify(badEntry));
    }
    const wrongTarget = await api('POST', '/api/storage/open', { target: 'cache', entry: 'storage-open-entry' });
    assert.equal(wrongTarget.status, 400, JSON.stringify(wrongTarget.body));
    assert.equal(wrongTarget.body.error.code, 'invalid-storage-target');
    assert.equal(state.openedDirs.length, openedBeforeInvalid, 'invalid entries never call the opener');

    const linkPath = join(dataDir, 'inbox', 'storage-open-link');
    let linked = false;
    try {
      await symlink(join(dataDir, 'cache'), linkPath, 'dir');
      linked = true;
    } catch {
      linked = false;
    }
    if (linked) {
      const viaLink = await api('POST', '/api/storage/open', { target: 'inbox', entry: 'storage-open-link' });
      assert.equal(viaLink.status, 400, JSON.stringify(viaLink.body));
      assert.equal(viaLink.body.error.code, 'invalid-storage-target');
      assert.equal(state.openedDirs.length, openedBeforeInvalid, 'symlink entries are rejected');
      await unlink(linkPath);
    }
  } finally {
    state.openedUrls = prevOpenedUrls;
    state.openedDirs = prevOpenedDirs;
    state.openerResult = prevResult;
  }
});

test('storage manage: clear only safe targets and report removed files', async () => {
  const { dataDir } = state;

  for (const target of ['data', 'plugins']) {
    const refused = await api('POST', '/api/storage/clear', { target });
    assert.equal(refused.status, 400, target);
    assert.equal(refused.body.error.code, 'storage-target-not-clearable');
  }
  for (const target of ['bogus', undefined, 12]) {
    const invalid = await api('POST', '/api/storage/clear', { target });
    assert.equal(invalid.status, 400);
    assert.equal(invalid.body.error.code, 'invalid-storage-target');
  }

  await mkdir(join(dataDir, 'tmp', 'nested'), { recursive: true });
  await writeFile(join(dataDir, 'tmp', 'storage-tmp.bin'), Buffer.alloc(7, 3));
  await writeFile(join(dataDir, 'tmp', 'nested', 'deep.bin'), Buffer.alloc(3, 4));
  await writeFile(join(dataDir, 'trash', 'storage-trash.bin'), Buffer.alloc(4, 5));
  await writeFile(join(dataDir, 'downloads', 'storage-download.bin'), Buffer.alloc(9, 6));
  await mkdir(join(dataDir, 'cache', 'storage-nested'), { recursive: true });
  await writeFile(join(dataDir, 'cache', 'storage-nested', 'a.bin'), Buffer.alloc(10, 1));
  await writeFile(join(dataDir, 'cache', 'storage-test.bin'), Buffer.alloc(5, 2));
  await mkdir(join(dataDir, 'inbox', 'storage-inbox-nested'), { recursive: true });
  await writeFile(join(dataDir, 'inbox', 'storage-inbox.bin'), Buffer.alloc(6, 7));
  await writeFile(join(dataDir, 'inbox', 'storage-inbox-nested', 'deep.bin'), Buffer.alloc(2, 8));

  const clearTmp = await api('POST', '/api/storage/clear', { target: 'tmp' });
  assert.equal(clearTmp.status, 200, JSON.stringify(clearTmp.body));
  assert.equal(clearTmp.body.ok, true);
  assert.equal(clearTmp.body.target, 'tmp');
  assert.ok(clearTmp.body.removedFiles >= 2);
  assert.ok(clearTmp.body.freedBytes >= 10);
  assert.deepEqual(await readdir(join(dataDir, 'tmp')), []);
  assert.equal(existsSync(join(dataDir, 'tmp')), true, 'cleared dir is recreated');

  const clearTrash = await api('POST', '/api/storage/clear', { target: 'trash' });
  assert.equal(clearTrash.status, 200);
  assert.ok(clearTrash.body.removedFiles >= 1);
  assert.ok(clearTrash.body.freedBytes >= 4);
  assert.deepEqual(await readdir(join(dataDir, 'trash')), []);

  const clearDownloads = await api('POST', '/api/storage/clear', { target: 'downloads' });
  assert.equal(clearDownloads.status, 200);
  assert.ok(clearDownloads.body.removedFiles >= 1);
  assert.ok(clearDownloads.body.freedBytes >= 9);
  assert.deepEqual(await readdir(join(dataDir, 'downloads')), []);

  const clearCache = await api('POST', '/api/storage/clear', { target: 'cache' });
  assert.equal(clearCache.status, 200);
  assert.ok(clearCache.body.removedFiles >= 2);
  assert.ok(clearCache.body.freedBytes >= 15);
  assert.deepEqual(await readdir(join(dataDir, 'cache')), []);

  const clearInbox = await api('POST', '/api/storage/clear', { target: 'inbox' });
  assert.equal(clearInbox.status, 200, JSON.stringify(clearInbox.body));
  assert.equal(clearInbox.body.ok, true);
  assert.equal(clearInbox.body.target, 'inbox');
  assert.ok(clearInbox.body.removedFiles >= 2);
  assert.ok(clearInbox.body.freedBytes >= 8);
  assert.deepEqual(await readdir(join(dataDir, 'inbox')), []);
  assert.equal(existsSync(join(dataDir, 'inbox')), true, 'cleared inbox is recreated empty');

  assert.equal(existsSync(join(dataDir, 'settings.json')), true, 'data root files untouched');
  assert.equal(existsSync(join(dataDir, 'sources.json')), true, 'sources untouched');

  const afterClear = await api('GET', '/api/storage');
  assert.equal(afterClear.status, 200);
  const byKey = Object.fromEntries(afterClear.body.dirs.map((dir) => [dir.key, dir]));
  assert.equal(byKey.logs.exists, true, 'logs directory is untouched by other target clears');
  for (const key of ['tmp', 'trash', 'downloads', 'cache', 'inbox']) {
    assert.equal(byKey[key].exists, true, key + ' still exists');
    assert.equal(byKey[key].fileCount, 0, key + ' empty');
    assert.equal(byKey[key].sizeBytes, 0, key + ' size zero');
  }
});
