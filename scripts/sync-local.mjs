#!/usr/bin/env node
// 本地开发同步脚本（纯 Node 内置模块，无第三方依赖）：
//   node scripts/sync-local.mjs [--dest <dir> | --plugins-dir <dir>]
//                               [--version <semver>] [--dry-run]
//
// 把仓库插件包（minimax-plugin-marketplace/）与根订阅清单
// （minimax-plugin-repo-list.txt → 目标根同名文件）镜像到本地 MiniMax Code
// 插件安装目录，仅在有差异时写入；目标中多余的文件会被删除。
//
// 目标解析优先级：
//   --dest <dir>                  直接作为安装目录
//   --plugins-dir <dir>           目标为 <dir>/minimax-plugin-marketplace
//   MARKETPLACE_PLUGINS_DIR       同上，<env>/minimax-plugin-marketplace
//   默认                          ~/.minimax/plugins/minimax-plugin-marketplace
//
// 选项：
//   --version <semver>  同步后把目标 .minimax-plugin/plugin.json 与 package.json
//                       的 version 改为指定值（用于自更新测试；默认保持仓库版本）
//   --dry-run           只报告计划，不写入/删除
//   --help, -h          打印用法
//
// 退出码：0 成功；1 参数/安全检查/IO 失败。

import { mkdir, readFile, readdir, realpath, rmdir, stat, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PACKAGE_NAME = 'minimax-plugin-marketplace';
const PACKAGE_DIR = join(ROOT, PACKAGE_NAME);
const REPO_LIST_ENTRY = 'minimax-plugin-repo-list.txt';
const REPO_LIST_ROOT = join(ROOT, REPO_LIST_ENTRY);

// 不参与同步/删除的目录（与 release.mjs 的排除保持一致）。
const SKIP_DIR_NAMES = new Set(['.git', 'node_modules', 'dist']);

const VERSION_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

const USAGE = [
  '用法: node scripts/sync-local.mjs [选项]',
  '',
  '把仓库插件包与根订阅清单同步到本地 MiniMax Code 插件安装目录（镜像）。',
  '',
  '目标目录（优先级从高到低）：',
  '  --dest <dir>            直接指定安装目录',
  '  --plugins-dir <dir>     插件目录，目标为 <dir>/' + PACKAGE_NAME,
  '  MARKETPLACE_PLUGINS_DIR 环境变量，同上',
  '  默认                    ~/.minimax/plugins/' + PACKAGE_NAME,
  '',
  '选项:',
  '  --version <semver>      同步后覆盖目标清单与 package.json 的版本（自更新测试用）',
  '  --dry-run               只报告，不写入或删除',
  '  --help, -h              显示本帮助',
].join('\n');

function fail(message) {
  throw new Error(message);
}

function byteSort(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function toPosix(p) {
  return p.split(sep).join('/');
}

async function pathExists(p) {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

// 解析真实路径；目标可能尚不存在，则解析最近的已存在祖先再拼回剩余段。
async function realpathLoose(p) {
  let current = resolve(p);
  const rest = [];
  for (;;) {
    try {
      const real = await realpath(current);
      return rest.length ? join(real, ...rest.reverse()) : real;
    } catch {
      const parent = dirname(current);
      if (parent === current) return resolve(p);
      rest.push(basename(current));
      current = parent;
    }
  }
}

function isInside(base, target) {
  const rel = relative(base, target);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function parseArgs(argv) {
  const opts = { dest: null, pluginsDir: null, version: null, dryRun: false, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const takeValue = (name) => {
      const value = argv[i + 1];
      if (value === undefined) fail(name + ' 需要一个值');
      i += 1;
      return value;
    };
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--dry-run') {
      opts.dryRun = true;
    } else if (arg === '--dest') {
      opts.dest = takeValue('--dest');
    } else if (arg.startsWith('--dest=')) {
      opts.dest = arg.slice('--dest='.length);
    } else if (arg === '--plugins-dir') {
      opts.pluginsDir = takeValue('--plugins-dir');
    } else if (arg.startsWith('--plugins-dir=')) {
      opts.pluginsDir = arg.slice('--plugins-dir='.length);
    } else if (arg === '--version') {
      opts.version = takeValue('--version');
    } else if (arg.startsWith('--version=')) {
      opts.version = arg.slice('--version='.length);
    } else {
      fail('未知参数: ' + arg);
    }
  }
  if (opts.dest !== null && opts.dest.trim() === '') fail('--dest 不能为空');
  if (opts.pluginsDir !== null && opts.pluginsDir.trim() === '') fail('--plugins-dir 不能为空');
  if (opts.version !== null && !VERSION_RE.test(opts.version)) {
    fail('--version 必须是 SemVer，实际: ' + JSON.stringify(opts.version));
  }
  return opts;
}

function resolveDest(opts) {
  if (opts.dest !== null) return resolve(opts.dest);
  if (opts.pluginsDir !== null) return join(resolve(opts.pluginsDir), PACKAGE_NAME);
  const envDir = process.env.MARKETPLACE_PLUGINS_DIR;
  if (envDir && envDir.trim()) return join(resolve(envDir.trim()), PACKAGE_NAME);
  return join(homedir(), '.minimax', 'plugins', PACKAGE_NAME);
}

// 期望文件集合：相对 POSIX 路径 → 源绝对路径。
async function collectExpected(files, dir, prefix = '') {
  const dirents = await readdir(dir, { withFileTypes: true });
  for (const dirent of dirents) {
    const rel = prefix ? prefix + '/' + dirent.name : dirent.name;
    if (dirent.isSymbolicLink()) {
      console.warn('warning: 跳过源符号链接 ' + rel);
      continue;
    }
    if (dirent.isDirectory()) {
      if (SKIP_DIR_NAMES.has(dirent.name)) continue;
      await collectExpected(files, join(dir, dirent.name), rel);
    } else if (dirent.isFile()) {
      files.set(rel, join(dir, dirent.name));
    } else {
      console.warn('warning: 跳过非普通文件 ' + rel);
    }
  }
}

async function pruneEmptyDirs(dir) {
  let dirents;
  try {
    dirents = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const dirent of dirents) {
    if (dirent.isDirectory() && !dirent.isSymbolicLink()) {
      await pruneEmptyDirs(join(dir, dirent.name));
    }
  }
  try {
    if ((await readdir(dir)).length === 0) await rmdir(dir);
  } catch {
    // 非空或不可删除，忽略。
  }
}

async function applyVersion(dest, version, dryRun) {
  const targets = ['.minimax-plugin/plugin.json', 'package.json'];
  const changed = [];
  for (const rel of targets) {
    const file = join(dest, ...rel.split('/'));
    if (!(await pathExists(file))) {
      console.warn('warning: 目标缺少 ' + rel + '，跳过版本覆盖');
      continue;
    }
    const raw = await readFile(file, 'utf8');
    let json;
    try {
      json = JSON.parse(raw.replace(/^\uFEFF/, ''));
    } catch (error) {
      fail('无法解析 ' + rel + ': ' + error.message);
    }
    if (json.version === version) continue;
    json.version = version;
    if (!dryRun) await writeFile(file, JSON.stringify(json, null, 2) + '\n');
    changed.push(rel);
  }
  return changed;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(USAGE);
    return;
  }

  if (!(await pathExists(PACKAGE_DIR))) fail('找不到插件包目录: ' + PACKAGE_DIR);
  if (!(await pathExists(REPO_LIST_ROOT))) fail('找不到仓库根订阅清单: ' + REPO_LIST_ROOT);

  const dest = resolveDest(opts);

  // 安全检查：目标不得是仓库插件包，也不得位于仓库内。
  const targetReal = await realpathLoose(dest);
  const repoReal = await realpath(ROOT);
  const packageReal = await realpath(PACKAGE_DIR);
  if (targetReal === packageReal || isInside(repoReal, targetReal)) {
    fail('目标目录位于仓库内，拒绝同步: ' + dest);
  }

  const expected = new Map();
  await collectExpected(expected, PACKAGE_DIR);
  expected.set(REPO_LIST_ENTRY, REPO_LIST_ROOT);

  const copied = [];
  const updated = [];
  const unchanged = [];

  for (const rel of [...expected.keys()].sort(byteSort)) {
    const src = expected.get(rel);
    const targetPath = join(dest, ...rel.split('/'));
    const srcData = await readFile(src);
    let existing = null;
    try {
      existing = await readFile(targetPath);
    } catch {
      existing = null;
    }
    if (existing !== null && existing.equals(srcData)) {
      unchanged.push(rel);
      continue;
    }
    if (existing !== null) updated.push(rel);
    else copied.push(rel);
    if (!opts.dryRun) {
      await mkdir(dirname(targetPath), { recursive: true });
      await writeFile(targetPath, srcData);
    }
  }

  // 扫描目标，删除期望集合之外的普通文件（不跟随符号链接）。
  const removed = [];
  const warnings = [];
  async function scanTarget(dir, prefix = '') {
    const dirents = await readdir(dir, { withFileTypes: true });
    for (const dirent of dirents) {
      const rel = prefix ? prefix + '/' + dirent.name : dirent.name;
      if (dirent.isSymbolicLink()) {
        warnings.push('跳过目标符号链接: ' + rel);
        continue;
      }
      if (dirent.isDirectory()) {
        if (SKIP_DIR_NAMES.has(dirent.name)) continue;
        await scanTarget(join(dir, dirent.name), rel);
      } else if (dirent.isFile()) {
        if (!expected.has(rel)) {
          removed.push(rel);
          if (!opts.dryRun) await unlink(join(dir, ...rel.split('/')));
        }
      } else {
        warnings.push('跳过非普通文件: ' + rel);
      }
    }
  }
  if (await pathExists(dest)) {
    await scanTarget(dest);
    if (!opts.dryRun) await pruneEmptyDirs(dest);
  }

  let versionChanged = [];
  if (opts.version !== null) {
    if (!(await pathExists(dest))) fail('目标目录不存在，无法覆盖版本: ' + dest);
    versionChanged = await applyVersion(dest, opts.version, opts.dryRun);
  }

  const prefix = opts.dryRun ? '[dry-run] ' : '';
  const report = (label, list) => {
    console.log(prefix + label + ' (' + list.length + ')' + (list.length ? ': ' + list.join(', ') : ''));
  };
  console.log(prefix + 'dest: ' + toPosix(dest));
  report('copied', copied);
  report('updated', updated);
  report('unchanged', unchanged);
  report('removed', removed);
  for (const warning of warnings) console.warn('warning: ' + warning);
  if (opts.version !== null) {
    console.log(
      prefix + 'version: ' + opts.version +
        (versionChanged.length ? ' (' + versionChanged.join(', ') + ')' : ' (无变化)'),
    );
  }
}

main().catch((error) => {
  console.error('error: ' + (error?.message ?? error));
  process.exitCode = 1;
});
