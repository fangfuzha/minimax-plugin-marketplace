#!/usr/bin/env node
// 发布打包脚本（纯 Node 内置模块，无第三方依赖）：
//   node scripts/release.mjs pack [--check-tag v1.30.0] [--out-dir dist]
//
// 产物（默认 dist/）：
//   minimax-plugin-marketplace-<version>.zip          确定性 ZIP，扁平根目录
//   minimax-plugin-marketplace-<version>.zip.sha256   sha256sum 格式校验文件
//
// 约定：
//   - 版本号来自 minimax-plugin-marketplace/.minimax-plugin/plugin.json（SemVer）；
//   - tag 形如 v<version>，传 --check-tag 时必须与版本一致；
//   - 仓库根 minimax-plugin-repo-list.txt 作为扁平 ZIP 根条目打包（插件包内不得有同名文件）；
//   - ZIP 条目为 POSIX 相对路径、排序、固定时间戳，可直接被插件的 parseZip 与标准解压工具读取；
//   - 不依赖 git（可在非 git 目录运行），按目录递归收集文件。

import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PACKAGE_NAME = 'minimax-plugin-marketplace';
const PACKAGE_DIR = join(ROOT, PACKAGE_NAME);
const MANIFEST_PATH = join(PACKAGE_DIR, '.minimax-plugin', 'plugin.json');
const REPO_LIST_ENTRY = 'minimax-plugin-repo-list.txt';
const REPO_LIST_ROOT = join(ROOT, REPO_LIST_ENTRY);

// 与 minimax-plugin-marketplace/miniapp/node/lib/semver.mjs 的 SemVer 习惯一致。
const SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

// 与插件 ZIP 校验（paths.mjs / zip.mjs）保持一致的路径限制，保证产物可被自身安装。
const PATH_LIMITS = { maxPathBytes: 512, maxSegmentBytes: 128, maxDepth: 16 };
const SEGMENT_RE = /^[A-Za-z0-9._-]+$/;
const MAX_FILES = 1024;

const EXCLUDED_DIR_NAMES = new Set(['.git', 'node_modules', 'dist']);

function isExcludedFile(name) {
  if (name === '.DS_Store' || name === 'Thumbs.db' || name === 'desktop.ini') return true;
  if (name.startsWith('.tmp') || name.endsWith('.tmp')) return true;
  if (name.endsWith('.swp') || name.endsWith('~')) return true;
  return false;
}

function fail(message) {
  throw new Error(message);
}

function byteSort(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function displayPath(fullPath) {
  const rel = relative(ROOT, fullPath);
  if (!rel || rel.startsWith('..') || /^[A-Za-z]:/.test(rel)) return fullPath;
  return rel.split(sep).join('/');
}

function checkEntryPath(relPath) {
  if (relPath.includes('\\')) return '路径不能包含反斜杠';
  if (relPath.includes('\0')) return '路径包含空字节';
  if (relPath.startsWith('/')) return '路径不能是绝对路径';
  if (/^[A-Za-z]:/.test(relPath)) return '路径不能包含盘符';
  const segments = relPath.split('/');
  if (segments.length > PATH_LIMITS.maxDepth) return '路径层级超过 ' + PATH_LIMITS.maxDepth;
  if (Buffer.byteLength(relPath, 'utf8') > PATH_LIMITS.maxPathBytes) {
    return '路径超过 ' + PATH_LIMITS.maxPathBytes + ' 字节';
  }
  for (const segment of segments) {
    if (!segment) return '路径包含空路径段';
    if (segment === '.' || segment === '..') return '路径不能包含 . 或 ..';
    if (Buffer.byteLength(segment, 'utf8') > PATH_LIMITS.maxSegmentBytes) {
      return '路径段超过 ' + PATH_LIMITS.maxSegmentBytes + ' 字节';
    }
    if (!SEGMENT_RE.test(segment)) return '路径段包含非法字符: ' + JSON.stringify(segment);
  }
  return null;
}

async function readManifest() {
  let raw;
  try {
    raw = await readFile(MANIFEST_PATH, 'utf8');
  } catch {
    fail('找不到插件清单: ' + MANIFEST_PATH);
  }
  let manifest;
  try {
    manifest = JSON.parse(raw.replace(/^\uFEFF/, ''));
  } catch (error) {
    fail('插件清单不是合法 JSON: ' + error.message);
  }
  if (manifest?.name !== PACKAGE_NAME) {
    fail('清单 name (' + JSON.stringify(manifest?.name) + ') 必须为 ' + PACKAGE_NAME);
  }
  if (typeof manifest.version !== 'string' || !SEMVER_RE.test(manifest.version)) {
    fail('清单 version 必须为合法 SemVer，实际: ' + JSON.stringify(manifest.version));
  }
  return manifest;
}

async function collectFiles(dir, prefix = '') {
  const dirents = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const dirent of dirents) {
    const relPath = prefix ? prefix + '/' + dirent.name : dirent.name;
    if (dirent.isDirectory()) {
      if (EXCLUDED_DIR_NAMES.has(dirent.name)) continue;
      files.push(...(await collectFiles(join(dir, dirent.name), relPath)));
    } else if (dirent.isFile()) {
      if (isExcludedFile(dirent.name)) continue;
      const problem = checkEntryPath(relPath);
      if (problem) fail('非法条目 ' + relPath + ': ' + problem);
      files.push(relPath);
    } else {
      fail('不支持的文件类型（符号链接/设备等）: ' + relPath);
    }
  }
  return files;
}

// ---------- 确定性 ZIP（deflate、固定时间戳、排序、扁平根目录、仅文件条目） ----------
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function buildZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  const DOS_TIME = 0;
  const DOS_DATE = 0x0021; // 1980-01-01
  const FLAGS = 0x0800; // UTF-8 文件名

  for (const { rel, data } of entries) {
    const name = Buffer.from(rel, 'utf8');
    const compressed = deflateRawSync(data, { level: 9 });
    const crc = crc32(data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(FLAGS, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(0x0314, 4); // Unix 生成
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(FLAGS, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(DOS_TIME, 12);
    central.writeUInt16LE(DOS_DATE, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0x81a40000, 38); // -rw-r--r--
    central.writeUInt32LE(offset, 42);

    localParts.push(local, name, compressed);
    centralParts.push(central, name);
    offset += local.length + name.length + compressed.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...localParts, centralBuf, eocd]);
}

function sha256Hex(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

function parseArgs(argv) {
  const opts = { command: null, checkTag: null, outDir: null };
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--check-tag') {
      opts.checkTag = argv[i + 1] ?? '';
      i += 1;
    } else if (arg.startsWith('--check-tag=')) {
      opts.checkTag = arg.slice('--check-tag='.length);
    } else if (arg === '--out-dir') {
      opts.outDir = argv[i + 1] ?? '';
      i += 1;
    } else if (arg.startsWith('--out-dir=')) {
      opts.outDir = arg.slice('--out-dir='.length);
    } else if (arg.startsWith('--')) {
      fail('未知选项: ' + arg);
    } else {
      positional.push(arg);
    }
  }
  if (opts.checkTag !== null && opts.checkTag === '') fail('--check-tag 需要一个值');
  if (opts.outDir !== null && opts.outDir === '') fail('--out-dir 需要一个值');
  opts.command = positional[0] ?? null;
  if (positional.length > 1) fail('多余参数: ' + positional.slice(1).join(' '));
  return opts;
}

async function packCommand(opts) {
  const manifest = await readManifest();
  const version = manifest.version;
  const tag = 'v' + version;
  if (opts.checkTag !== null && opts.checkTag !== tag) {
    fail('tag ' + JSON.stringify(opts.checkTag) + ' 与清单版本不一致，期望 ' + tag);
  }
  const files = (await collectFiles(PACKAGE_DIR)).sort(byteSort);
  if (!files.includes('.minimax-plugin/plugin.json')) fail('插件包缺少 .minimax-plugin/plugin.json');
  if (files.includes(REPO_LIST_ENTRY)) {
    fail('插件包内不应包含 ' + REPO_LIST_ENTRY + '；该文件只从仓库根打入 ZIP 根目录');
  }
  if (files.length + 1 > MAX_FILES) fail('文件数 ' + (files.length + 1) + ' 超过上限 ' + MAX_FILES);

  let repoList;
  try {
    repoList = await readFile(REPO_LIST_ROOT);
  } catch {
    fail('找不到仓库根订阅清单: ' + REPO_LIST_ROOT);
  }

  const entries = [];
  for (const rel of files) {
    entries.push({ rel, data: await readFile(join(PACKAGE_DIR, ...rel.split('/'))) });
  }
  entries.push({ rel: REPO_LIST_ENTRY, data: repoList });
  entries.sort((a, b) => byteSort(a.rel, b.rel));

  const zip = buildZip(entries);
  const sha256 = sha256Hex(zip);
  const asset = PACKAGE_NAME + '-' + version + '.zip';
  const outDir = opts.outDir ? resolve(ROOT, opts.outDir) : join(ROOT, 'dist');
  await mkdir(outDir, { recursive: true });
  const zipPath = join(outDir, asset);
  const shaPath = zipPath + '.sha256';
  await writeFile(zipPath, zip);
  await writeFile(shaPath, sha256 + '  ' + asset + '\n', 'utf8');

  console.log('version: ' + version);
  console.log('tag: ' + tag);
  console.log('zip: ' + displayPath(zipPath));
  console.log('sha256: ' + sha256);
  console.log('size: ' + zip.length);
  console.log('files: ' + entries.length);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts.command) {
    console.log('用法: node scripts/release.mjs pack [--check-tag <tag>] [--out-dir <dir>]');
    return;
  }
  if (opts.command !== 'pack') fail('未知命令: ' + opts.command);
  await packCommand(opts);
}

main().catch((error) => {
  console.error('error: ' + (error?.message ?? error));
  process.exitCode = 1;
});
