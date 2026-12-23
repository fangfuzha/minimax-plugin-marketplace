import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { lstat, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { readMarker } from './markers.mjs';
import { PLUGIN_NAME_RE, isPlainObject, stripBom } from './paths.mjs';

// 数据目录内的归属密钥与插件目录内的见证文件。见证文件签名绑定真实目标路径与插件名，
// 因此复制到别处的插件目录（或伪造的明文标记）无法通过校验。
export const OWNERSHIP_KEY_FILENAME = 'marketplace-ownership.key';
export const OWNERSHIP_ATTESTATION_FILENAME = '.minimax-plugin-marketplace.attestation';
export const OWNERSHIP_SIGNATURE_DOMAIN = 'minimax-plugin-marketplace-ownership-v1';
export const OWNERSHIP_MAX_ENTRIES = 15_000;
export const OWNERSHIP_MAX_BYTES = 256 * 1024 * 1024;
export const OWNERSHIP_ATTESTATION_LENGTH = 129;

const FINDER_METADATA = '.DS_Store';
const SKIPPED_DIRECTORY_NAMES = new Set(['node_modules']);
const ATTESTATION_RE = /^[a-f0-9]{64}\.[a-f0-9]{64}$/u;

function compareText(left, right) {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

function isPluginId(value) {
  return typeof value === 'string' && PLUGIN_NAME_RE.test(value);
}

/**
 * Canonical digest of a plugin directory. Entries are visited depth-first with each
 * directory's children sorted by name, so the same tree always yields the same digest.
 * Skips node_modules directories, Finder metadata files and the attestation at the root.
 */
export function computeOwnershipDigest(sourceDir) {
  const hash = createHash('sha256');
  let entriesSeen = 0;
  let bytesSeen = 0;

  function visit(dir, prefix) {
    const entries = readdirSync(dir, { withFileTypes: true }).sort((left, right) =>
      compareText(left.name, right.name),
    );
    for (const entry of entries) {
      if (prefix === '' && entry.name === OWNERSHIP_ATTESTATION_FILENAME) continue;
      if (entry.isDirectory() && SKIPPED_DIRECTORY_NAMES.has(entry.name)) continue;
      if (entry.isFile() && entry.name === FINDER_METADATA) continue;
      const relative = prefix + entry.name;
      const absolute = join(dir, entry.name);
      entriesSeen += 1;
      if (entriesSeen > OWNERSHIP_MAX_ENTRIES) throw new Error('归属摘要条目数超过上限');
      if (entry.isDirectory()) {
        hash.update(JSON.stringify(['directory', relative]));
        visit(absolute, relative + '/');
      } else if (entry.isFile()) {
        const size = lstatSync(absolute).size;
        bytesSeen += size;
        if (bytesSeen > OWNERSHIP_MAX_BYTES) throw new Error('归属摘要总字节数超过上限');
        const fileHash = createHash('sha256').update(readFileSync(absolute)).digest('hex');
        hash.update(JSON.stringify(['file', relative, fileHash]));
      } else {
        throw new Error('插件目录包含符号链接或特殊文件，拒绝计算归属摘要');
      }
    }
  }

  visit(sourceDir, '');
  return hash.digest('hex');
}

export function signOwnershipDigest(key, targetDir, pluginId, digest) {
  return createHmac('sha256', key)
    .update(JSON.stringify([OWNERSHIP_SIGNATURE_DOMAIN, resolve(targetDir), pluginId, digest]))
    .digest('hex');
}

function signaturesEqual(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string' || left.length !== right.length) return false;
  const a = Buffer.from(left, 'utf8');
  const b = Buffer.from(right, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

async function ensureOwnershipKey(dataDir) {
  await mkdir(dataDir, { recursive: true });
  const keyPath = join(dataDir, OWNERSHIP_KEY_FILENAME);
  try {
    await writeFile(keyPath, randomBytes(32), { flag: 'wx', mode: 0o600 });
  } catch (err) {
    if (err?.code !== 'EEXIST') throw err;
  }
  const key = await readFile(keyPath);
  if (key.length !== 32) throw new Error('插件市场归属密钥无效（必须为 32 字节）');
  return key;
}

export async function hasOwnershipAttestation(sourceDir) {
  try {
    const info = await lstat(join(sourceDir, OWNERSHIP_ATTESTATION_FILENAME));
    return info.isFile();
  } catch {
    return false;
  }
}

/**
 * Authenticate the attestation in sourceDir for pluginId installed at targetDir.
 * verifyFiles additionally re-hashes the whole directory (required before any mutation).
 */
export function readOwnership(dataDir, sourceDir, targetDir, pluginId, { verifyFiles = false } = {}) {
  if (!dataDir || !isPluginId(pluginId)) return false;
  try {
    if (!lstatSync(sourceDir).isDirectory()) return false;
    const attestationPath = join(sourceDir, OWNERSHIP_ATTESTATION_FILENAME);
    const attestationStats = lstatSync(attestationPath);
    if (!attestationStats.isFile() || attestationStats.size !== OWNERSHIP_ATTESTATION_LENGTH) return false;
    const key = readFileSync(join(dataDir, OWNERSHIP_KEY_FILENAME));
    if (key.length !== 32) return false;
    const serialized = readFileSync(attestationPath, 'utf8');
    if (!ATTESTATION_RE.test(serialized)) return false;
    const [digest, signature] = serialized.split('.');
    if (!signaturesEqual(signature, signOwnershipDigest(key, targetDir, pluginId, digest))) return false;
    return !verifyFiles || digest === computeOwnershipDigest(sourceDir);
  } catch {
    return false;
  }
}

// 仅用于展示/列表：证明来源，不证明文件未被改动。
export function isMarketAttested(dataDir, sourceDir, targetDir, pluginId) {
  return readOwnership(dataDir, sourceDir, targetDir, pluginId, { verifyFiles: false });
}

// 任何变更前必须通过：校验签名并重算整份目录摘要。
export function isMarketOwned(dataDir, sourceDir, targetDir, pluginId) {
  return readOwnership(dataDir, sourceDir, targetDir, pluginId, { verifyFiles: true });
}

export async function stampOwnership(dataDir, sourceDir, targetDir, pluginId) {
  if (!isPluginId(pluginId)) throw new Error('插件名非法，无法写入归属见证');
  const key = await ensureOwnershipKey(dataDir);
  const digest = computeOwnershipDigest(sourceDir);
  const signature = signOwnershipDigest(key, targetDir, pluginId, digest);
  await writeFile(join(sourceDir, OWNERSHIP_ATTESTATION_FILENAME), digest + '.' + signature, {
    encoding: 'utf8',
    mode: 0o600,
  });
  return { digest, signature };
}

async function readManifestName(dir) {
  try {
    const text = await readFile(join(dir, '.minimax-plugin', 'plugin.json'), 'utf8');
    const manifest = JSON.parse(stripBom(text));
    return isPlainObject(manifest) && isPluginId(manifest.name) ? manifest.name : null;
  } catch {
    return null;
  }
}

/**
 * One-time TOFU migration for plugins installed before signed attestations existed:
 * a valid legacy marker without an attestation gets stamped for its current location.
 * Invalid markers, non-plugins and hidden directories are skipped; one failure never stops the rest.
 */
export async function migrateLegacyAttestations({ dataDir, pluginsDir } = {}) {
  if (!dataDir || !pluginsDir) return 0;
  let dirents;
  try {
    dirents = await readdir(pluginsDir, { withFileTypes: true });
  } catch {
    return 0;
  }
  let migrated = 0;
  for (const dirent of dirents) {
    if (!dirent.isDirectory() || dirent.name.startsWith('.')) continue;
    const dir = join(pluginsDir, dirent.name);
    try {
      if (await hasOwnershipAttestation(dir)) continue;
      const manifestName = await readManifestName(dir);
      if (!manifestName) continue;
      const marker = await readMarker(dir, manifestName);
      if (!marker) continue;
      await stampOwnership(dataDir, dir, dir, manifestName);
      migrated += 1;
    } catch {
      /* 单个目录失败不影响其他目录 */
    }
  }
  return migrated;
}
