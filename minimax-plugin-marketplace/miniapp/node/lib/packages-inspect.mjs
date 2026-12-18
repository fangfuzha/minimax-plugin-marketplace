import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { MarketplaceError } from './errors.mjs';
import { downloadArchive, sha256Hex, SHA256_RE } from './download.mjs';
import { repoLayoutFor, unpackRepoArchive } from './github.mjs';
import { validateExtractedPackage } from './manifest.mjs';
import { PLUGIN_NAME_RE } from './paths.mjs';
import { sortVersionsDesc } from './semver.mjs';
import { extractZip, parseZip } from './zip.mjs';

export async function resolveRelease(store, { sourceId, name, version }) {
  if (typeof sourceId !== 'string' || !sourceId) throw new MarketplaceError('invalid-request', '缺少 sourceId', 400);
  if (typeof name !== 'string' || !PLUGIN_NAME_RE.test(name)) throw new MarketplaceError('plugin-not-found', '插件不存在', 404);
  const source = store.get(sourceId);
  // 订阅源（list）只管理插件仓库源：inspect/install 一律按仓库源不存在处理，不读其索引缓存。
  if (!source || source.kind === 'list') throw new MarketplaceError('source-not-found', '源不存在', 404);
  if (!source.enabled) throw new MarketplaceError('source-disabled', '该源已停用，无法检查或安装', 400);
  const index = await store.readIndex(sourceId);
  if (!index) throw new MarketplaceError('source-unavailable', '该源尚未成功拉取，暂无可用索引', 400);
  const plugin = index.plugins[name];
  if (!plugin) throw new MarketplaceError('plugin-not-found', '源中不存在插件 ' + name, 404);
  const versions = sortVersionsDesc(Object.keys(plugin.releases));
  let selected = version;
  if (selected === undefined || selected === null || selected === '') selected = versions[0];
  if (typeof selected !== 'string') throw new MarketplaceError('invalid-request', 'version 必须是字符串', 400);
  const release = plugin.releases[selected];
  if (!release) throw new MarketplaceError('version-not-found', '插件 ' + name + ' 不存在版本 ' + selected, 404);
  return { source, sourceName: index.sourceInfo.name, plugin, version: selected, release, versions };
}

export async function ensureArchive({ dataDir, release, signal, version = null, settings = null }) {
  const downloadsDir = join(dataDir, 'downloads');
  await mkdir(downloadsDir, { recursive: true });
  const pkg = release.package;
  const layout = repoLayoutFor(pkg);
  if (layout) {
    const expectedSha = typeof pkg.sha256 === 'string' && SHA256_RE.test(pkg.sha256) ? pkg.sha256.toLowerCase() : null;
    if (pkg.sha256 !== undefined && pkg.sha256 !== null && expectedSha === null) {
      throw new MarketplaceError('sha256-mismatch', '期望的 SHA-256 格式非法', 400);
    }
    let archivePath;
    if (expectedSha) {
      archivePath = join(downloadsDir, expectedSha + '.zip');
      if (existsSync(archivePath)) {
        const cached = await readFile(archivePath);
        if (sha256Hex(cached) === expectedSha) {
          return { archivePath, buffer: cached, sha256: expectedSha, size: cached.length, layout };
        }
        await rm(archivePath, { force: true });
      }
    } else {
      const key = createHash('sha256')
        .update(layout.archiveUrl + '@' + (version ?? ''), 'utf8')
        .digest('hex')
        .slice(0, 32);
      archivePath = join(downloadsDir, 'repo-' + key + '.zip');
    }
    const downloaded = await downloadArchive(layout.archiveUrl, archivePath, { expectedSha256: expectedSha, signal, settings });
    const buffer = await readFile(archivePath);
    return { archivePath, buffer, sha256: downloaded.sha256, size: downloaded.size, layout };
  }
  const expectedSha = pkg.sha256;
  if (typeof expectedSha !== 'string' || !SHA256_RE.test(expectedSha)) {
    throw new MarketplaceError('sha256-mismatch', '源索引缺少合法的 SHA-256', 400);
  }
  const archivePath = join(downloadsDir, expectedSha + '.zip');
  if (existsSync(archivePath)) {
    const cached = await readFile(archivePath);
    if (sha256Hex(cached) === expectedSha) {
      return { archivePath, buffer: cached, sha256: expectedSha, size: cached.length, layout: null };
    }
    await rm(archivePath, { force: true });
  }
  const downloaded = await downloadArchive(pkg.downloadUrl, archivePath, { expectedSha256: expectedSha, signal, settings });
  const buffer = await readFile(archivePath);
  return { archivePath, buffer, sha256: downloaded.sha256, size: downloaded.size, layout: null };
}

export async function unpackAndValidate({ archive, dir, expectedName, layout = null }) {
  const entries = parseZip(archive);
  if (!layout || layout.type !== 'github-repo') {
    await extractZip(archive, entries, dir);
    const report = await validateExtractedPackage({ rootDir: dir, entries, expectedName });
    const fileCount = entries.filter((entry) => !entry.isDirectory).length;
    return { entries, report, fileCount };
  }
  return unpackRepoArchive({ archive, entries, dir, expectedName, layout });
}

export function sizeWarnings(release, actualSize) {
  const warnings = [];
  const expectedSize = release.package.size;
  if (typeof expectedSize === 'number' && expectedSize !== actualSize) {
    warnings.push('size-mismatch: 索引记录 ' + expectedSize + ' 字节，实际下载 ' + actualSize + ' 字节');
  }
  return warnings;
}

export async function inspectPackage({ store, dataDir, sourceId, name, version, signal = null, settings = null }) {
  const resolved = await resolveRelease(store, { sourceId, name, version });
  const archive = await ensureArchive({ dataDir, release: resolved.release, signal, version: resolved.version, settings });
  const warnings = sizeWarnings(resolved.release, archive.size);
  const tmpRoot = join(dataDir, 'tmp');
  await mkdir(tmpRoot, { recursive: true });
  const tempDir = await mkdtemp(join(tmpRoot, 'inspect-'));
  try {
    const { report, fileCount } = await unpackAndValidate({
      archive: archive.buffer,
      dir: tempDir,
      expectedName: name,
      layout: archive.layout,
    });
    return {
      ok: true,
      name,
      version: resolved.version,
      archiveSha256: archive.sha256,
      size: archive.size,
      fileCount,
      manifest: report.manifest,
      permissions: report.permissions,
      warnings: [...warnings, ...report.warnings],
    };
  } finally {
    await rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}
