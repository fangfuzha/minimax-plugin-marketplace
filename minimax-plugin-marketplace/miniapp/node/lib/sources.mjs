/**
 * Public source-layer facade. Implementations live in focused modules:
 * source-url.mjs (target resolution + fetching), index-format.mjs (index parsing),
 * repo-list.mjs (repo list parsing), github.mjs (GitHub repo links),
 * source-store.mjs (SourceStore) and catalog.mjs (catalog/detail aggregation).
 */
export { normalizeSourceUrlInput, resolveSourceTarget, fetchAndValidateSource } from './source-url.mjs';
export { parseMarketplaceIndex } from './index-format.mjs';
export { parseRepoListLines, parseRepoListText } from './repo-list.mjs';
export { parseGithubRepoUrl } from './github.mjs';
export {
  BUILTIN_LIST_FILENAME,
  BUILTIN_LIST_ID,
  childSourceIdFor,
  sourceIdFor,
  SourceStore,
} from './source-store.mjs';
export { buildCatalog, getPluginDetail } from './catalog.mjs';
