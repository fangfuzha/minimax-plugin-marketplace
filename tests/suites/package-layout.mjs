import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';

import { packageRoot, repoRoot, state } from '../fixtures/marketplace-server.mjs';
import { parseZip, readEntryData } from '../../minimax-plugin-marketplace/miniapp/node/lib/zip.mjs';

const run = promisify(execFile);
const PACKAGE_DIR = 'minimax-plugin-marketplace';

test('plugin package lives under minimax-plugin-marketplace/', () => {
  assert.equal(state.repoRoot, repoRoot);
  assert.equal(state.packageRoot, packageRoot);
  assert.equal(packageRoot, join(repoRoot, PACKAGE_DIR));
  const required = [
    join('.minimax-plugin', 'plugin.json'),
    join('miniapp', 'miniapp.json'),
    join('miniapp', 'node', 'server.mjs'),
    join('miniapp', 'client', 'index.html'),
    'icon.png',
    'icon-dark.png',
    'package.json',
  ];
  for (const rel of required) {
    assert.equal(existsSync(join(packageRoot, rel)), true, PACKAGE_DIR + '/' + rel + ' exists');
  }
  for (const rel of ['README.md', 'minimax-plugin-repo-list.txt']) {
    assert.equal(existsSync(join(packageRoot, rel)), false, PACKAGE_DIR + '/' + rel + ' stays at the repository root');
  }
});

test('repository root keeps shared project files', () => {
  for (const rel of ['README.md', 'AGENTS.md', 'docs', 'examples', 'tests', 'minimax-plugin-repo-list.txt']) {
    assert.equal(existsSync(join(repoRoot, rel)), true, rel + ' stays at the repository root');
  }
});

test('release pack bundles the root repo list and excludes README', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'marketplace-pack-'));
  try {
    const manifest = JSON.parse(await readFile(join(packageRoot, '.minimax-plugin', 'plugin.json'), 'utf8'));
    await run(process.execPath, [join(repoRoot, 'scripts', 'release.mjs'), 'pack', '--out-dir', outDir], { cwd: repoRoot });
    const asset = 'minimax-plugin-marketplace-' + manifest.version + '.zip';
    const zipBuffer = await readFile(join(outDir, asset));
    const entries = parseZip(zipBuffer);
    const byPath = new Map(entries.map((entry) => [entry.path, entry]));
    for (const rel of [
      '.minimax-plugin/plugin.json',
      'miniapp/miniapp.json',
      'miniapp/node/server.mjs',
      'miniapp/client/index.html',
      'package.json',
      'icon.png',
      'icon-dark.png',
      'minimax-plugin-repo-list.txt',
    ]) {
      assert.equal(byPath.has(rel), true, 'ZIP root contains ' + rel);
    }
    assert.equal(byPath.has('README.md'), false, 'ZIP root excludes README.md');
    const rootList = await readFile(join(repoRoot, 'minimax-plugin-repo-list.txt'));
    assert.equal(readEntryData(zipBuffer, byPath.get('minimax-plugin-repo-list.txt')).equals(rootList), true, 'ZIP repo list matches the repository root file');
    const shaText = await readFile(join(outDir, asset + '.sha256'), 'utf8');
    const expected = createHash('sha256').update(zipBuffer).digest('hex');
    assert.equal(shaText.trim(), expected + '  ' + asset, '.sha256 matches the ZIP');
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

test('plugin manifest and nested package.json agree', async () => {
  const manifest = JSON.parse(await readFile(join(packageRoot, '.minimax-plugin', 'plugin.json'), 'utf8'));
  const pkg = JSON.parse(await readFile(join(packageRoot, 'package.json'), 'utf8'));
  assert.equal(manifest.name, 'minimax-plugin-marketplace');
  assert.equal(pkg.name, manifest.name);
  assert.equal(pkg.version, manifest.version);
  assert.equal(pkg.private, true);
});

test('old package locations are gone from the repository root', () => {
  assert.equal(existsSync(join(repoRoot, '.minimax-plugin')), false, 'no duplicate .minimax-plugin at root');
  assert.equal(existsSync(join(repoRoot, 'miniapp')), false, 'no duplicate miniapp at root');
});
