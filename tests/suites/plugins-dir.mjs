import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, parse, resolve } from 'node:path';

import { resolvePluginsDir } from '../../minimax-plugin-marketplace/miniapp/node/lib/plugins-dir.mjs';

test('plugins dir: derives dataRoot/plugins from dataDir v2/plugin-data structure, not temp pluginRoot', async () => {
  const tempRoot = await mkdtemp(join(tmpdir(), 'marketplace-plugins-dir-'));
  try {
    const dataRoot = join(tempRoot, 'host-data-root');
    const dataDir = join(dataRoot, 'v2', 'plugin-data', 'liveboards', 'minimax-plugin-marketplace');
    const pluginRoot = join(tempRoot, 'temp-copy', 'mavis-miniapp-abc123', 'package');
    await mkdir(dataDir, { recursive: true });
    await mkdir(pluginRoot, { recursive: true });
    const resolved = resolvePluginsDir({ pluginRoot, dataDir, env: {} });
    assert.equal(resolved, join(dataRoot, 'plugins'));
    assert.notEqual(resolved, dirname(pluginRoot));
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test('plugins dir: non-empty MARKETPLACE_PLUGINS_DIR overrides derivation, empty or blank falls through', () => {
  const tempBase = resolve(tmpdir());
  const override = join(tempBase, 'override-plugins');
  const dataRoot = join(tempBase, 'host-root-env');
  const dataDir = join(dataRoot, 'v2', 'plugin-data', 'liveboards', 'minimax-plugin-marketplace');
  const pluginRoot = join(tempBase, 'temp-copy-env', 'package');
  assert.equal(
    resolvePluginsDir({ pluginRoot, dataDir, env: { MARKETPLACE_PLUGINS_DIR: override } }),
    override,
  );
  assert.equal(
    resolvePluginsDir({ pluginRoot, dataDir, env: { MARKETPLACE_PLUGINS_DIR: '' } }),
    join(dataRoot, 'plugins'),
  );
  assert.equal(
    resolvePluginsDir({ pluginRoot, dataDir, env: { MARKETPLACE_PLUGINS_DIR: '   ' } }),
    join(dataRoot, 'plugins'),
  );
});

test('plugins dir: falls back to dirname(pluginRoot) when dataDir lacks v2/plugin-data or is missing', () => {
  const tempBase = resolve(tmpdir());
  const pluginRoot = join(tempBase, 'plain-temp', 'mavis-miniapp-xyz', 'package');
  const expected = dirname(pluginRoot);
  const plainDataDir = join(tempBase, 'plain-data', 'liveboards', 'minimax-plugin-marketplace');
  assert.equal(resolvePluginsDir({ pluginRoot, dataDir: plainDataDir, env: {} }), expected);
  assert.equal(resolvePluginsDir({ pluginRoot, dataDir: join(tempBase, 'only-v2', 'v2', 'liveboards'), env: {} }), expected);
  assert.equal(
    resolvePluginsDir({ pluginRoot, dataDir: join(tempBase, 'only-plugin-data', 'plugin-data', 'latest'), env: {} }),
    expected,
  );
  assert.equal(resolvePluginsDir({ pluginRoot, dataDir: undefined, env: {} }), expected);
  assert.equal(resolvePluginsDir({ pluginRoot, dataDir: '', env: {} }), expected);
});

test('plugins dir: handles segment case variants and platform path styles', () => {
  const tempBase = resolve(tmpdir());
  const upperDataDir = join(tempBase, 'host-upper', 'V2', 'Plugin-Data', 'liveboards', 'minimax-plugin-marketplace');
  assert.equal(
    resolvePluginsDir({ pluginRoot: join(tempBase, 'temp-copy-upper', 'package'), dataDir: upperDataDir, env: {} }),
    join(tempBase, 'host-upper', 'plugins'),
  );
  const posixDataDir = resolve('/srv/host-linux/v2/plugin-data/liveboards/minimax-plugin-marketplace');
  assert.equal(
    resolvePluginsDir({ pluginRoot: resolve('/srv/temp-copy-linux/package'), dataDir: posixDataDir, env: {} }),
    join(parse(posixDataDir).root, 'srv', 'host-linux', 'plugins'),
  );
  if (process.platform === 'win32') {
    const winDataDir = 'C:\\Users\\Tester\\app-root\\V2\\Plugin-Data\\liveboards\\minimax-plugin-marketplace';
    const expectedWin = resolve('C:\\Users\\Tester\\app-root\\plugins');
    assert.equal(
      resolvePluginsDir({
        pluginRoot: 'C:\\Users\\Tester\\Temp\\mavis-miniapp-win\\package',
        dataDir: winDataDir,
        env: {},
      }),
      expectedWin,
    );
  }
});
