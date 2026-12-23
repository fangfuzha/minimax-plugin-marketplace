import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';

import {
  OWNERSHIP_ATTESTATION_FILENAME,
  hasOwnershipAttestation,
  isMarketAttested,
  isMarketOwned,
  migrateLegacyAttestations,
  stampOwnership,
} from '../../minimax-plugin-marketplace/miniapp/node/lib/ownership.mjs';
import {
  BACKUP_ID_RE,
  createBackup,
  readBackupMeta,
} from '../../minimax-plugin-marketplace/miniapp/node/lib/backups.mjs';
import {
  OLD_DIR_PREFIX,
  STAGE_DIR_PREFIX,
  directoryIdentity,
  publishSwapRecord,
  randomSwapSuffix,
  recoverInterruptedSwaps,
  swapRecordPath,
} from '../../minimax-plugin-marketplace/miniapp/node/lib/swap-journal.mjs';
import { unpackAndValidate } from '../../minimax-plugin-marketplace/miniapp/node/lib/packages-inspect.mjs';
import { MARKER_FILENAME } from '../../minimax-plugin-marketplace/miniapp/node/lib/markers.mjs';
import { start } from '../../minimax-plugin-marketplace/miniapp/node/server.mjs';
import { buildPluginZip } from '../helpers.mjs';
import { state } from '../fixtures/marketplace-server.mjs';
import { writeFixturePlugin } from '../fixtures/package-builders.mjs';

async function freshRoot(label) {
  return mkdtemp(join(state.tempRoot, label + '-'));
}

function validMarker(name, extra = {}) {
  return {
    schemaVersion: 1,
    installedBy: 'minimax-plugin-marketplace',
    name,
    version: '1.0.0',
    installMode: 'direct',
    installedAt: new Date().toISOString(),
    sha256: 'd'.repeat(64),
    source: {
      type: 'source',
      sourceId: 'legacy-source',
      sourceName: '旧源',
      sourceUrl: 'https://example.test/legacy.json',
      entryName: name,
      version: '1.0.0',
    },
    ...extra,
  };
}

async function withIsolatedMarket(run, { prepare = null } = {}) {
  const root = await freshRoot('isolated-market');
  const dataDir = join(root, 'data');
  const pluginsDir = join(root, 'plugins');
  await mkdir(dataDir, { recursive: true });
  await mkdir(pluginsDir, { recursive: true });
  if (prepare) await prepare({ dataDir, pluginsDir, root });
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

test('ownership: signed attestation binds path and files, ignores skipped entries and migrates legacy markers', async () => {
  const root = await freshRoot('ownership');
  try {
    const dataDir = join(root, 'data');
    const pluginsDir = join(root, 'plugins');
    const pluginDir = join(pluginsDir, 'own-plugin');
    await mkdir(join(pluginDir, '.minimax-plugin'), { recursive: true });
    await writeFile(
      join(pluginDir, '.minimax-plugin', 'plugin.json'),
      JSON.stringify({ schemaVersion: 1, name: 'own-plugin', version: '1.0.0' }),
    );
    await writeFile(join(pluginDir, 'file.txt'), 'one');

    assert.equal(await hasOwnershipAttestation(pluginDir), false);
    assert.equal(isMarketAttested(dataDir, pluginDir, pluginDir, 'own-plugin'), false, 'no key or witness yet');

    await stampOwnership(dataDir, pluginDir, pluginDir, 'own-plugin');
    assert.equal(await hasOwnershipAttestation(pluginDir), true);
    assert.equal(isMarketAttested(dataDir, pluginDir, pluginDir, 'own-plugin'), true);
    assert.equal(isMarketOwned(dataDir, pluginDir, pluginDir, 'own-plugin'), true);

    await writeFile(join(pluginDir, 'file.txt'), 'two');
    assert.equal(isMarketAttested(dataDir, pluginDir, pluginDir, 'own-plugin'), true, 'attestation proves origin only');
    assert.equal(isMarketOwned(dataDir, pluginDir, pluginDir, 'own-plugin'), false, 'mutations require the full digest');
    await writeFile(join(pluginDir, 'file.txt'), 'one');
    assert.equal(isMarketOwned(dataDir, pluginDir, pluginDir, 'own-plugin'), true);

    const copiedDir = join(pluginsDir, 'copied-plugin');
    await cp(pluginDir, copiedDir, { recursive: true });
    assert.equal(
      isMarketAttested(dataDir, copiedDir, copiedDir, 'own-plugin'),
      false,
      'a copied witness is bound to the original path',
    );
    await writeFile(
      join(copiedDir, OWNERSHIP_ATTESTATION_FILENAME),
      'a'.repeat(64) + '.' + 'b'.repeat(64),
    );
    assert.equal(isMarketAttested(dataDir, copiedDir, copiedDir, 'own-plugin'), false, 'forged witness rejected');

    await mkdir(join(pluginDir, 'node_modules', 'dep'), { recursive: true });
    await writeFile(join(pluginDir, 'node_modules', 'dep', 'index.js'), 'ignored');
    await writeFile(join(pluginDir, '.DS_Store'), 'finder');
    assert.equal(isMarketOwned(dataDir, pluginDir, pluginDir, 'own-plugin'), true, 'skipped entries do not change the digest');

    await writeFixturePlugin(pluginsDir, 'legacy-plugin', '1.0.0', validMarker('legacy-plugin'));
    const migrated = await migrateLegacyAttestations({ dataDir, pluginsDir });
    assert.equal(migrated, 1);
    assert.equal(
      isMarketOwned(dataDir, join(pluginsDir, 'legacy-plugin'), join(pluginsDir, 'legacy-plugin'), 'legacy-plugin'),
      true,
    );
    assert.equal(await migrateLegacyAttestations({ dataDir, pluginsDir }), 0, 'migration is one-time');
  } finally {
    await rm(root, { recursive: true, force: true }).catch(() => {});
  }
});

test('package validation rejects the reserved ownership witness filename case-insensitively', async () => {
  const root = await freshRoot('reserved');
  try {
    const names = [OWNERSHIP_ATTESTATION_FILENAME, OWNERSHIP_ATTESTATION_FILENAME.toUpperCase()];
    for (let index = 0; index < names.length; index += 1) {
      const name = names[index];
      const stage = join(root, 'stage-' + index);
      await mkdir(stage);
      const archive = buildPluginZip({ extraFiles: { [name]: 'not-a-real-witness' } });
      await assert.rejects(
        unpackAndValidate({ archive, dir: stage, expectedName: 'demo-plugin' }),
        (err) => err.code === 'invalid-manifest' && String(err.message).includes('保留'),
        name,
      );
    }
  } finally {
    await rm(root, { recursive: true, force: true }).catch(() => {});
  }
});

test('startup migrates legacy markers to attested managed installs', async () => {
  await withIsolatedMarket(
    async ({ call, dataDir, pluginsDir }) => {
      const scan = await call('GET', '/api/installed');
      assert.equal(scan.status, 200, JSON.stringify(scan.body));
      const legacy = scan.body.items.find((item) => item.name === 'legacy-plugin');
      assert.equal(legacy.managed, true);
      assert.equal(legacy.attested, true);
      assert.equal(
        isMarketOwned(dataDir, join(pluginsDir, 'legacy-plugin'), join(pluginsDir, 'legacy-plugin'), 'legacy-plugin'),
        true,
      );
      const invalid = scan.body.items.find((item) => item.name === 'invalid-marker-plugin');
      assert.equal(invalid.managed, false);
      assert.equal(invalid.attested, false);
    },
    {
      prepare: async ({ pluginsDir }) => {
        await writeFixturePlugin(pluginsDir, 'legacy-plugin', '1.0.0', validMarker('legacy-plugin'));
        await writeFixturePlugin(
          pluginsDir,
          'invalid-marker-plugin',
          '1.0.0',
          validMarker('invalid-marker-plugin', { installedBy: 'someone-else' }),
        );
      },
    },
  );
});

test('backups API: update, tamper rejection, rollback, protection, uninstall, deletion and pruning', async () => {
  await withIsolatedMarket(async ({ call, dataDir, pluginsDir, httpBase }) => {
    const installDirectAt = async (sourceId, name, version) => {
      const preview = await call('POST', '/api/install/preview', { sourceId, name, version });
      if (preview.status !== 200) return preview;
      return call('POST', '/api/install', { previewToken: preview.body.previewToken, confirm: name, mode: 'direct' });
    };
    const updateDirectAt = async (name) => {
      const preview = await call('POST', '/api/update/preview', { name });
      if (preview.status !== 200 || preview.body.upToDate) return preview;
      return call('POST', '/api/update', { name, previewToken: preview.body.previewToken });
    };
    const added = await call('POST', '/api/sources', { url: httpBase + '/upd/minimax-plugin-bazaar.json' });
    assert.equal(added.status, 200, JSON.stringify(added.body));
    const sourceId = added.body.source.id;
    const installed = await installDirectAt(sourceId, 'upd-plugin', '1.0.0');
    assert.equal(installed.status, 200, JSON.stringify(installed.body));
    const targetDir = join(pluginsDir, 'upd-plugin');
    assert.equal(existsSync(join(targetDir, OWNERSHIP_ATTESTATION_FILENAME)), true);
    assert.equal(isMarketOwned(dataDir, targetDir, targetDir, 'upd-plugin'), true);

    const empty = await call('GET', '/api/backups');
    assert.equal(empty.status, 200);
    assert.deepEqual(empty.body.backups, [], 'no backups before the first mutation');

    // 篡改文件：仍可展示为 managed（来源可信），但任何变更都被拒绝。
    await writeFile(join(targetDir, 'tampered.txt'), 'x');
    const tamperedScan = await call('GET', '/api/installed');
    const tamperedItem = tamperedScan.body.items.find((item) => item.name === 'upd-plugin');
    assert.equal(tamperedItem.managed, true);
    assert.equal(tamperedItem.attested, true);
    const refused = await call('POST', '/api/update/preview', { name: 'upd-plugin' });
    assert.equal(refused.status, 409, JSON.stringify(refused.body));
    assert.equal(refused.body.error.code, 'not-managed');
    await rm(join(targetDir, 'tampered.txt'));

    const updated = await updateDirectAt('upd-plugin');
    assert.equal(updated.status, 200, JSON.stringify(updated.body));
    assert.equal(updated.body.toVersion, '2.0.0');
    assert.match(updated.body.backupId, BACKUP_ID_RE);
    let list = await call('GET', '/api/backups');
    const updateBackup = list.body.backups.find((backup) => backup.backupId === updated.body.backupId);
    assert.ok(updateBackup, 'update created a backup');
    assert.equal(updateBackup.reason, 'update');
    assert.equal(updateBackup.version, '1.0.0');
    assert.equal(updateBackup.versionKnown, true);
    assert.equal(updateBackup.managed, true);
    assert.equal(updateBackup.protected, false);
    assert.equal(updateBackup.name, 'upd-plugin');
    assert.equal(updateBackup.fileCount > 0, true);

    const rolledBack = await call('POST', '/api/rollback', {
      name: 'upd-plugin',
      backupId: updateBackup.backupId,
    });
    assert.equal(rolledBack.status, 200, JSON.stringify(rolledBack.body));
    assert.equal(rolledBack.body.restored, true);
    assert.equal(rolledBack.body.restoredVersion, '1.0.0');
    assert.match(rolledBack.body.safetyBackupId, BACKUP_ID_RE);
    const manifestAfterRollback = JSON.parse(await readFile(join(targetDir, '.minimax-plugin', 'plugin.json'), 'utf8'));
    assert.equal(manifestAfterRollback.version, '1.0.0');
    assert.equal(isMarketOwned(dataDir, targetDir, targetDir, 'upd-plugin'), true, 'restored install is re-attested');
    list = await call('GET', '/api/backups');
    const safety = list.body.backups.find((backup) => backup.backupId === rolledBack.body.safetyBackupId);
    assert.equal(safety.reason, 'rollback');
    assert.equal(safety.version, '2.0.0', 'the replaced version is kept as a safety backup');

    // 受保护的备份不可删除。
    const safetyMetaPath = join(safety.path, 'meta.json');
    const safetyMeta = JSON.parse(await readFile(safetyMetaPath, 'utf8'));
    await writeFile(safetyMetaPath, JSON.stringify({ ...safetyMeta, mutationId: 'deadbeef', mutationCommitted: false }));
    const protectedDelete = await call('DELETE', '/api/backups/upd-plugin/' + safety.backupId);
    assert.equal(protectedDelete.status, 409, JSON.stringify(protectedDelete.body));
    assert.equal(protectedDelete.body.error.code, 'backup-protected');
    await writeFile(safetyMetaPath, JSON.stringify(safetyMeta));

    const deleted = await call('DELETE', '/api/backups/upd-plugin/' + updateBackup.backupId);
    assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
    list = await call('GET', '/api/backups');
    assert.equal(list.body.backups.some((backup) => backup.backupId === updateBackup.backupId), false);

    const missingDelete = await call('DELETE', '/api/backups/upd-plugin/' + '20260101T000000Z-abcdef');
    assert.equal(missingDelete.status, 404);
    assert.equal(missingDelete.body.error.code, 'backup-not-found');

    const uninstalled = await call('POST', '/api/uninstall', { name: 'upd-plugin' });
    assert.equal(uninstalled.status, 200, JSON.stringify(uninstalled.body));
    assert.equal(uninstalled.body.removed, true);
    assert.equal(uninstalled.body.trashedTo, undefined);
    assert.equal(existsSync(targetDir), false);
    list = await call('GET', '/api/backups');
    const uninstallBackup = list.body.backups.find((backup) => backup.backupId === uninstalled.body.backupId);
    assert.equal(uninstallBackup.reason, 'uninstall');

    // 卸载后仍可从备份恢复（目标不存在时直接写回）。
    const restored = await call('POST', '/api/rollback', {
      name: 'upd-plugin',
      backupId: uninstalled.body.backupId,
    });
    assert.equal(restored.status, 200, JSON.stringify(restored.body));
    assert.equal(restored.body.safetyBackupId, null);
    assert.equal(existsSync(targetDir), true);

    // 失败的回滚不破坏当前版本。
    list = await call('GET', '/api/backups');
    const victim = list.body.backups.find((backup) => backup.backupId !== restored.body.backupId && backup.managed);
    const victimManifestPath = join(victim.path, 'payload', '.minimax-plugin', 'plugin.json');
    const victimManifest = await readFile(victimManifestPath, 'utf8');
    const edited = JSON.parse(victimManifest);
    edited.description = 'tampered payload';
    await writeFile(victimManifestPath, JSON.stringify(edited));
    const beforeFailure = await readFile(join(targetDir, '.minimax-plugin', 'plugin.json'), 'utf8');
    const failedRollback = await call('POST', '/api/rollback', { name: 'upd-plugin', backupId: victim.backupId });
    assert.ok(failedRollback.status >= 400, JSON.stringify(failedRollback.body));
    assert.equal(await readFile(join(targetDir, '.minimax-plugin', 'plugin.json'), 'utf8'), beforeFailure);
    await writeFile(victimManifestPath, victimManifest);

    // 外部备份（复制到别的插件名下）不可恢复。
    const foreignBackupId = list.body.backups.find((backup) => backup.managed).backupId;
    const foreignDir = join(dataDir, 'backups', 'foreign-plugin');
    await mkdir(foreignDir, { recursive: true });
    await cp(join(dataDir, 'backups', 'upd-plugin', foreignBackupId), join(foreignDir, foreignBackupId), { recursive: true });
    const foreignRollback = await call('POST', '/api/rollback', { name: 'foreign-plugin', backupId: foreignBackupId });
    assert.ok([404, 409].includes(foreignRollback.status), JSON.stringify(foreignRollback.body));
    await rm(foreignDir, { recursive: true, force: true });

    // 保留策略：maxBackupsPerPlugin = 1 后再次更新只保留最新备份。
    const limited = await call('POST', '/api/settings', { maxBackupsPerPlugin: 1 });
    assert.equal(limited.status, 200, JSON.stringify(limited.body));
    const updatedAgain = await updateDirectAt('upd-plugin');
    assert.equal(updatedAgain.status, 200, JSON.stringify(updatedAgain.body));
    list = await call('GET', '/api/backups');
    assert.equal(list.body.backups.length, 1, 'older non-protected backups are pruned');
    assert.equal(list.body.backups[0].backupId, updatedAgain.body.backupId);
  });
});

async function makeManagedPlugin({ root, dataDir, pluginsDir, name, version = '1.0.0' }) {
  const dir = join(pluginsDir, name);
  await mkdir(join(dir, '.minimax-plugin'), { recursive: true });
  await writeFile(
    join(dir, '.minimax-plugin', 'plugin.json'),
    JSON.stringify({
      schemaVersion: 1,
      name,
      version,
      icon: 'icon.png',
      category: 'Tools',
      description: 'swap fixture',
      author: 'tester',
      exampleQueries: ['q'],
      apps: [],
      mcpServers: [],
      skills: [],
    }),
  );
  await writeFile(join(dir, 'icon.png'), 'png');
  await writeFile(join(dir, 'data.txt'), 'original');
  await stampOwnership(dataDir, dir, dir, name);
  return dir;
}

async function prepareSwapScenario({ label, withStage = true, pid = 999999 }) {
  const root = await freshRoot(label);
  const dataDir = join(root, 'data');
  const pluginsDir = join(root, 'plugins');
  await mkdir(dataDir, { recursive: true });
  await mkdir(pluginsDir, { recursive: true });
  const name = 'swap-plugin';
  const targetDir = await makeManagedPlugin({ root, dataDir, pluginsDir, name });
  const previous = await directoryIdentity(targetDir);
  const suffix = randomSwapSuffix();
  const backup = await createBackup({
    dataDir,
    pluginsDir,
    pluginId: name,
    reason: 'update',
    version: '1.0.0',
    deferPruning: true,
    mutationId: suffix,
  });
  let stageDir = null;
  let stage = null;
  if (withStage) {
    stageDir = await mkdtemp(join(pluginsDir, STAGE_DIR_PREFIX));
    await writeFile(join(stageDir, 'staged.txt'), 'staged');
    await stampOwnership(dataDir, stageDir, targetDir, name);
    stage = { name: basename(stageDir), identity: await directoryIdentity(stageDir) };
  }
  await publishSwapRecord({
    dataDir,
    pluginId: name,
    record: { pid, pluginsDir, previous, stage, suffix, backupId: backup.backupId },
  });
  return {
    root,
    dataDir,
    pluginsDir,
    name,
    targetDir,
    stageDir,
    previous,
    suffix,
    backupId: backup.backupId,
    oldDir: join(pluginsDir, OLD_DIR_PREFIX + name + '-' + suffix),
  };
}

test('swap recovery: restores between renames, commits completed swaps and keeps unproven state', async () => {
  // 崩溃发生在两次 rename 之间：old 恢复为 target，未提交备份丢弃。
  {
    const scenario = await prepareSwapScenario({ label: 'swap-between' });
    try {
      await rename(scenario.targetDir, scenario.oldDir);
      const summary = await recoverInterruptedSwaps({ dataDir: scenario.dataDir, pluginsDir: scenario.pluginsDir });
      assert.equal(summary.restored, 1, JSON.stringify(summary));
      assert.equal(existsSync(scenario.targetDir), true);
      assert.equal(existsSync(scenario.oldDir), false);
      assert.equal(existsSync(scenario.stageDir), false);
      assert.equal(await readBackupMeta(scenario.dataDir, scenario.name, scenario.backupId), null);
      assert.equal(existsSync(swapRecordPath(scenario.dataDir, scenario.name)), false);
    } finally {
      await rm(scenario.root, { recursive: true, force: true }).catch(() => {});
    }
  }

  // 替换已完成：提交备份并清理 old。
  {
    const scenario = await prepareSwapScenario({ label: 'swap-finished' });
    try {
      await rename(scenario.targetDir, scenario.oldDir);
      await rename(scenario.stageDir, scenario.targetDir);
      const summary = await recoverInterruptedSwaps({ dataDir: scenario.dataDir, pluginsDir: scenario.pluginsDir });
      assert.equal(summary.committed, 1, JSON.stringify(summary));
      assert.equal(existsSync(scenario.oldDir), false);
      assert.equal(existsSync(swapRecordPath(scenario.dataDir, scenario.name)), false);
      const meta = await readBackupMeta(scenario.dataDir, scenario.name, scenario.backupId);
      assert.equal(meta.mutationCommitted, true);
    } finally {
      await rm(scenario.root, { recursive: true, force: true }).catch(() => {});
    }
  }

  // 尚未替换，仅残留 staging：丢弃未提交备份与 staging。
  {
    const scenario = await prepareSwapScenario({ label: 'swap-residue' });
    try {
      const summary = await recoverInterruptedSwaps({ dataDir: scenario.dataDir, pluginsDir: scenario.pluginsDir });
      assert.equal(summary.discarded, 1, JSON.stringify(summary));
      assert.equal(existsSync(scenario.stageDir), false);
      assert.equal(existsSync(scenario.targetDir), true);
      assert.equal(await readBackupMeta(scenario.dataDir, scenario.name, scenario.backupId), null);
    } finally {
      await rm(scenario.root, { recursive: true, force: true }).catch(() => {});
    }
  }

  // 卸载已完成：提交备份并清理 old。
  {
    const scenario = await prepareSwapScenario({ label: 'swap-uninstall', withStage: false });
    try {
      await rename(scenario.targetDir, scenario.oldDir);
      const summary = await recoverInterruptedSwaps({ dataDir: scenario.dataDir, pluginsDir: scenario.pluginsDir });
      assert.equal(summary.committed, 1, JSON.stringify(summary));
      assert.equal(existsSync(scenario.targetDir), false);
      assert.equal(existsSync(scenario.oldDir), false);
      const meta = await readBackupMeta(scenario.dataDir, scenario.name, scenario.backupId);
      assert.equal(meta.mutationCommitted, true);
    } finally {
      await rm(scenario.root, { recursive: true, force: true }).catch(() => {});
    }
  }

  // 记录的进程仍存活：完全跳过。
  {
    const scenario = await prepareSwapScenario({ label: 'swap-live', pid: process.pid });
    try {
      const summary = await recoverInterruptedSwaps({ dataDir: scenario.dataDir, pluginsDir: scenario.pluginsDir });
      assert.ok(summary.skipped >= 1, JSON.stringify(summary));
      assert.equal(existsSync(swapRecordPath(scenario.dataDir, scenario.name)), true);
    } finally {
      await rm(scenario.root, { recursive: true, force: true }).catch(() => {});
    }
  }

  // 无法确认结果：保留 old、staging、备份与记录。
  {
    const scenario = await prepareSwapScenario({ label: 'swap-unproven' });
    try {
      await rename(scenario.targetDir, scenario.oldDir);
      await rm(scenario.stageDir, { recursive: true, force: true });
      const summary = await recoverInterruptedSwaps({ dataDir: scenario.dataDir, pluginsDir: scenario.pluginsDir });
      assert.equal(summary.unverified, 1, JSON.stringify(summary));
      assert.equal(existsSync(scenario.oldDir), true);
      assert.equal(existsSync(swapRecordPath(scenario.dataDir, scenario.name)), true);
      const meta = await readBackupMeta(scenario.dataDir, scenario.name, scenario.backupId);
      assert.equal(meta.mutationCommitted, undefined, 'unproven backup stays protected');
    } finally {
      await rm(scenario.root, { recursive: true, force: true }).catch(() => {});
    }
  }
});
