import { test } from 'node:test';
import assert from 'node:assert/strict';
import { realpathSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { scanInstalledPlugins } from '../../minimax-plugin-marketplace/miniapp/node/lib/installed.mjs';
import { state } from '../fixtures/marketplace-server.mjs';

test('installed scan: sqlite disabled state is read-only and failure-tolerant', async () => {
  const { tempRoot } = state;
  const sqRoot = join(tempRoot, 'sq');
  const sqPlugins = join(sqRoot, 'plugins');
  await mkdir(join(sqPlugins, 'plugin-a', '.minimax-plugin'), { recursive: true });
  await mkdir(join(sqPlugins, 'plugin-b', '.minimax-plugin'), { recursive: true });
  await mkdir(join(sqPlugins, '.marketplace-staging-abc'), { recursive: true });
  await mkdir(join(sqRoot, 'v2', 'sqlite'), { recursive: true });
  for (const pluginName of ['plugin-a', 'plugin-b']) {
    await writeFile(
      join(sqPlugins, pluginName, '.minimax-plugin', 'plugin.json'),
      JSON.stringify({ schemaVersion: 1, name: pluginName, displayName: pluginName.toUpperCase(), version: '1.2.3', description: 'x', author: 't', icon: 'icon.png', category: 'Tools', exampleQueries: ['q'], apps: [], mcpServers: [], skills: [] }),
    );
  }
  const sqlite = await import('node:sqlite');
  const db = new sqlite.DatabaseSync(join(sqRoot, 'v2', 'sqlite', 'runtime-state.sqlite'));
  db.exec('CREATE TABLE local_runtime_plugin_local_disabled (canonical_root TEXT PRIMARY KEY, updated_at_ms INTEGER NOT NULL)');
  const canonicalA = realpathSync.native(join(sqPlugins, 'plugin-a'));
  db.prepare('INSERT INTO local_runtime_plugin_local_disabled (canonical_root, updated_at_ms) VALUES (?, ?)').run(canonicalA, Date.now());
  db.close();

  const scanned = await scanInstalledPlugins(sqPlugins);
  assert.deepEqual(scanned.map((entry) => entry.name), ['plugin-a', 'plugin-b'], 'hidden staging dir skipped');
  assert.equal(scanned.find((entry) => entry.name === 'plugin-a').disabled, true);
  assert.equal(scanned.find((entry) => entry.name === 'plugin-b').disabled, false);
  assert.equal(scanned.find((entry) => entry.name === 'plugin-a').version, '1.2.3');

  // 数据库存在但缺表 -> disabled 全部为 null
  const sqRoot2 = join(tempRoot, 'sq2');
  const sqPlugins2 = join(sqRoot2, 'plugins');
  await mkdir(join(sqPlugins2, 'plugin-c', '.minimax-plugin'), { recursive: true });
  await mkdir(join(sqRoot2, 'v2', 'sqlite'), { recursive: true });
  await writeFile(
    join(sqPlugins2, 'plugin-c', '.minimax-plugin', 'plugin.json'),
    JSON.stringify({ schemaVersion: 1, name: 'plugin-c', version: '1.0.0' }),
  );
  const db2 = new sqlite.DatabaseSync(join(sqRoot2, 'v2', 'sqlite', 'runtime-state.sqlite'));
  db2.exec('CREATE TABLE unrelated (id INTEGER)');
  db2.close();
  const scanned2 = await scanInstalledPlugins(sqPlugins2);
  assert.equal(scanned2.length, 1);
  assert.equal(scanned2[0].disabled, null);
});
