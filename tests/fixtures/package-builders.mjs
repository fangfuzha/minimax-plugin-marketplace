import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { MARKER_FILENAME } from '../../minimax-plugin-marketplace/miniapp/node/lib/markers.mjs';
import { baseManifest, buildZip, PNG_BYTES, sha256Hex } from '../helpers.mjs';

export function releaseFor(zip, fileName, extraPackage = {}) {
  return {
    changelog: 'Test release ' + fileName,
    updatedAt: '2026-12-17T00:00:00Z',
    minAppVersion: '3.1.0',
    package: {
      downloadUrl: '../packages/' + fileName,
      sha256: sha256Hex(zip),
      size: zip.length,
      fileCount: 7,
      ...extraPackage,
    },
  };
}

export async function writeFixturePlugin(pluginsDirPath, pluginName, manifestVersion, marker) {
  const dir = join(pluginsDirPath, pluginName);
  await mkdir(join(dir, '.minimax-plugin'), { recursive: true });
  await writeFile(
    join(dir, '.minimax-plugin', 'plugin.json'),
    JSON.stringify({ schemaVersion: 1, name: pluginName, displayName: pluginName, version: manifestVersion }),
  );
  if (marker !== undefined) {
    await writeFile(join(dir, MARKER_FILENAME), typeof marker === 'string' ? marker : JSON.stringify(marker, null, 2));
  }
  return dir;
}

export function buildRepoArchive({ wrapper, subdir = '', pluginName, version, includeManifest = true, includeDirectories = false }) {
  const pluginRoot = wrapper + '/' + (subdir ? subdir.replace(/^\/+|\/+$/g, '') + '/' : '');
  const files = new Map();
  if (includeManifest) {
    files.set(
      '.minimax-plugin/plugin.json',
      JSON.stringify(
        baseManifest({
          name: pluginName,
          version,
          displayName: 'Repo ' + pluginName,
          apps: [],
          mcpServers: [],
          skills: ['skills/demo/SKILL.md'],
          hooks: [],
        }),
        null,
        2,
      ),
    );
    files.set('skills/demo/SKILL.md', '---\nname: demo\ndescription: Demo skill.\n---\n\n# Demo\n');
    files.set('package.json', JSON.stringify({ name: pluginName, version }, null, 2));
  }
  files.set('icon.png', PNG_BYTES);
  const entries = [];
  if (includeDirectories) {
    // Explicit directory entries (parent before child), like codeload archives.
    const dirs = new Set();
    const addParentDirs = (filePath) => {
      const segments = filePath.split('/');
      for (let i = 1; i < segments.length; i += 1) dirs.add(segments.slice(0, i).join('/'));
    };
    for (const rel of files.keys()) addParentDirs(pluginRoot + rel);
    addParentDirs(wrapper + '/README.md');
    for (const dir of dirs) entries.push({ name: dir + '/', data: Buffer.alloc(0), isDirectory: true });
  }
  for (const [rel, value] of files.entries()) {
    entries.push({ name: pluginRoot + rel, data: Buffer.isBuffer(value) ? value : Buffer.from(String(value), 'utf8') });
  }
  entries.push({ name: wrapper + '/README.md', data: Buffer.from('repo archive readme', 'utf8') });
  return buildZip(entries);
}
