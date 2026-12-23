import { extname } from 'node:path';
import { MarketplaceError } from './errors.mjs';
import { collectPluginPermissions, readJsonFile } from './manifest-permissions.mjs';
import { OWNERSHIP_ATTESTATION_FILENAME } from './ownership.mjs';
import { PLUGIN_NAME_RE, checkPackagePath, isPlainObject } from './paths.mjs';
import { isSemver } from './semver.mjs';

export const PLUGIN_CATEGORIES = Object.freeze([
  'Office',
  'Studio',
  'Design & Sites',
  'Code',
  'Business',
  'Sales',
  'Productivity',
  'Tools',
  'Science & Healthcare',
  'Education',
  'Other',
]);
const CATEGORY_SET = new Set(PLUGIN_CATEGORIES);
export const ICON_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp']);
export const MANIFEST_PATH = '.minimax-plugin/plugin.json';

function normalizeRef(ref) {
  if (typeof ref !== 'string') return null;
  let value = ref.trim();
  while (value.startsWith('./')) value = value.slice(2);
  return value;
}

function requireRef(ref, label) {
  const normalized = normalizeRef(ref);
  if (!normalized) throw new MarketplaceError('invalid-manifest', label + ' 路径无效', 400);
  const checked = checkPackagePath(normalized, { allowDirectory: false });
  if (!checked.ok) throw new MarketplaceError('invalid-manifest', label + ' 路径非法（' + checked.message + '）', 400);
  return checked.path;
}

function validateStringArray(value, label, { allowEmpty = true } = {}) {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new MarketplaceError('invalid-manifest', label + ' 必须是字符串数组', 400);
  }
  if (!allowEmpty && value.length === 0) {
    throw new MarketplaceError('invalid-manifest', label + ' 不能为空数组', 400);
  }
  return [...value];
}

export async function validatePluginManifest(manifest, { rootDir, fileSet, expectedName }) {
  if (!isPlainObject(manifest)) throw new MarketplaceError('invalid-manifest', 'plugin.json 必须是 JSON 对象', 400);
  const fail = (message) => {
    throw new MarketplaceError('invalid-manifest', message, 400);
  };
  if (manifest.schemaVersion !== 1) fail('schemaVersion 必须为 1');
  if (typeof manifest.name !== 'string' || !PLUGIN_NAME_RE.test(manifest.name)) fail('name 缺失或不符合插件命名规则');
  if (expectedName && manifest.name !== expectedName) {
    throw new MarketplaceError('manifest-name-mismatch', 'manifest.name (' + manifest.name + ') 与预期插件名 (' + expectedName + ') 不一致', 400);
  }
  if (!isSemver(manifest.version)) fail('version 必须是 SemVer 字符串');
  if (manifest.displayName !== undefined && (typeof manifest.displayName !== 'string' || !manifest.displayName.trim())) {
    fail('displayName 必须是非空字符串');
  }
  const displayName = manifest.displayName === undefined ? manifest.name : manifest.displayName;
  if (typeof manifest.description !== 'string' || !manifest.description.trim()) fail('description 必填且必须是非空字符串');
  if (typeof manifest.author !== 'string' || !manifest.author.trim()) fail('author 必填且必须是非空字符串');
  if (typeof manifest.category !== 'string' || !CATEGORY_SET.has(manifest.category)) {
    fail('category 非法: ' + JSON.stringify(manifest.category));
  }
  if (!Array.isArray(manifest.exampleQueries) || manifest.exampleQueries.some((q) => typeof q !== 'string' || !q.trim())) {
    fail('exampleQueries 必填且每项必须是非空字符串');
  }
  if (manifest.$schema !== undefined && typeof manifest.$schema !== 'string') fail('$schema 必须是字符串');
  const apps = validateStringArray(manifest.apps, 'apps');
  const mcpServers = validateStringArray(manifest.mcpServers, 'mcpServers');
  const skills = validateStringArray(manifest.skills, 'skills');
  const hooks = manifest.hooks === undefined ? [] : validateStringArray(manifest.hooks, 'hooks');
  const agents = manifest.agents === undefined ? [] : validateStringArray(manifest.agents, 'agents');

  // 图标校验（硬性）
  if (typeof manifest.icon !== 'string' || !manifest.icon.trim()) fail('icon 必填且必须是字符串');
  const iconNorm = normalizeRef(manifest.icon);
  const iconCheck = checkPackagePath(iconNorm, { allowDirectory: false });
  if (!iconCheck.ok) throw new MarketplaceError('invalid-icon', 'icon 路径非法: ' + iconCheck.message, 400);
  const iconExt = extname(iconCheck.path).toLowerCase();
  if (!ICON_EXTENSIONS.has(iconExt)) throw new MarketplaceError('invalid-icon', 'icon 必须是 PNG/JPEG/WebP: ' + iconCheck.path, 400);
  if (!fileSet.has(iconCheck.path)) throw new MarketplaceError('missing-icon', 'icon 引用的文件不存在: ' + iconCheck.path, 400);

  const warnings = [];
  if (manifest.darkIcon !== undefined) {
    const darkNorm = normalizeRef(manifest.darkIcon);
    const darkCheck = darkNorm ? checkPackagePath(darkNorm, { allowDirectory: false }) : { ok: false, message: '路径无效' };
    const darkExt = darkCheck.ok ? extname(darkCheck.path).toLowerCase() : '';
    if (!darkCheck.ok || !ICON_EXTENSIONS.has(darkExt) || !fileSet.has(darkCheck.path)) {
      warnings.push('dark-icon-invalid: darkIcon 被忽略');
    }
  }

  const appRefs = apps.map((ref) => requireRef(ref, 'apps'));
  const mcpRefs = mcpServers.map((ref) => requireRef(ref, 'mcpServers'));
  const skillRefs = skills.map((ref) => requireRef(ref, 'skills'));
  const hookRefs = hooks.map((ref) => requireRef(ref, 'hooks'));
  const agentRefs = agents.map((ref) => requireRef(ref, 'agents'));
  void skillRefs;
  void agentRefs;

  // package.json 的 Mini App 能力声明
  let mcodeMiniApp = false;
  if (fileSet.has('package.json')) {
    let pkg;
    try {
      pkg = await readJsonFile(rootDir, 'package.json');
    } catch (err) {
      throw new MarketplaceError('invalid-package-json', 'package.json 不是合法 JSON: ' + (err?.message ?? err), 400);
    }
    if (!isPlainObject(pkg)) throw new MarketplaceError('invalid-package-json', 'package.json 必须是 JSON 对象', 400);
    if (pkg.mcode !== undefined) {
      if (!isPlainObject(pkg.mcode)) throw new MarketplaceError('invalid-package-json', 'package.json 的 mcode 必须是对象', 400);
      if (pkg.mcode.miniApp !== undefined) {
        if (typeof pkg.mcode.miniApp !== 'string' || !pkg.mcode.miniApp.trim()) {
          throw new MarketplaceError('invalid-package-json', 'package.json 的 mcode.miniApp 必须是非空字符串', 400);
        }
        mcodeMiniApp = true;
      }
    }
  }

  // 能力校验
  const capabilityCount = apps.length + mcpServers.length + skills.length + hooks.length + agents.length;
  if (capabilityCount === 0 && !mcodeMiniApp) {
    throw new MarketplaceError('no-capabilities', '插件未声明任何能力（apps/mcpServers/skills/agents/hooks 均为空且 package.json 未声明 mcode.miniApp）', 400);
  }

  // 权限汇总（尽力提取，问题记入 warnings）
  const permissions = await collectPluginPermissions({
    rootDir,
    fileSet,
    appRefs,
    mcpRefs,
    hookRefs,
    skills,
    agents,
    mcodeMiniApp,
    warnings,
  });

  return {
    manifest: { ...manifest, displayName },
    permissions,
    warnings,
  };
}

export async function validateExtractedPackage({ rootDir, entries, expectedName }) {
  // 归属见证由插件市场在安装时生成；包内自带同名的明文见证一律拒绝（大小写不敏感）。
  const reservedName = OWNERSHIP_ATTESTATION_FILENAME.toLowerCase();
  for (const entry of entries) {
    const firstSegment = String(entry.path).split('/')[0];
    if (firstSegment.toLowerCase() === reservedName) {
      throw new MarketplaceError(
        'invalid-manifest',
        '包根包含保留的归属见证文件 ' + OWNERSHIP_ATTESTATION_FILENAME + '，拒绝安装',
        400,
      );
    }
  }
  const fileSet = new Set(entries.filter((entry) => !entry.isDirectory).map((entry) => entry.path));
  if (!fileSet.has(MANIFEST_PATH)) {
    throw new MarketplaceError('missing-manifest', '包根缺少 ' + MANIFEST_PATH, 400);
  }
  let manifest;
  try {
    manifest = await readJsonFile(rootDir, MANIFEST_PATH);
  } catch (err) {
    throw new MarketplaceError('invalid-manifest', 'plugin.json 不是合法 JSON: ' + (err?.message ?? err), 400);
  }
  return validatePluginManifest(manifest, { rootDir, fileSet, expectedName });
}
