import { dirname, join, parse, resolve, sep } from 'node:path';

const DATA_ROOT_SEGMENT = 'v2';
const PLUGIN_DATA_SEGMENT = 'plugin-data';

function derivePluginsDirFromDataDir(dataDir) {
  if (typeof dataDir !== 'string' || dataDir.trim() === '') return null;
  const resolved = resolve(dataDir);
  const { root } = parse(resolved);
  const segments = resolved.slice(root.length).split(sep).filter(Boolean);
  for (let i = 0; i < segments.length - 1; i += 1) {
    if (
      segments[i].toLowerCase() === DATA_ROOT_SEGMENT &&
      segments[i + 1].toLowerCase() === PLUGIN_DATA_SEGMENT
    ) {
      return join(root, ...segments.slice(0, i), 'plugins');
    }
  }
  return null;
}

/**
 * 解析宿主插件目录：
 * 1. 环境变量 MARKETPLACE_PLUGINS_DIR 非空时优先；
 * 2. 从 context.dataDir 的 <数据根>/v2/plugin-data/... 结构推导 <数据根>/plugins
 *    （context.pluginRoot 是宿主临时运行副本目录，不能作为安装位置）；
 * 3. 无法推导时回退 dirname(context.pluginRoot)，兼容本地测试与临时目录运行。
 */
export function resolvePluginsDir({ pluginRoot, dataDir, env = process.env } = {}) {
  const override = env?.MARKETPLACE_PLUGINS_DIR;
  if (typeof override === 'string' && override.trim() !== '') return resolve(override);
  const derived = derivePluginsDirFromDataDir(dataDir);
  if (derived !== null) return derived;
  return dirname(resolve(pluginRoot));
}
