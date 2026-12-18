import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PLUGIN_NAME_RE, isPlainObject, stripBom } from './paths.mjs';

const APP_PROVIDER_RE = /^[a-z0-9_-]{1,64}$/;

export async function readJsonFile(rootDir, relPath) {
  const text = await readFile(join(rootDir, ...relPath.split('/')), 'utf8');
  return JSON.parse(stripBom(text));
}

/**
 * Best-effort extraction of plugin permissions from referenced capability files.
 * Problems are appended to warnings instead of failing validation.
 */
export async function collectPluginPermissions({
  rootDir,
  fileSet,
  appRefs,
  mcpRefs,
  hookRefs,
  skills,
  agents,
  mcodeMiniApp,
  warnings,
}) {
  const mcp = [];
  for (const rel of mcpRefs) {
    if (!fileSet.has(rel)) {
      warnings.push('mcp-file-missing: ' + rel);
      continue;
    }
    let doc;
    try {
      doc = await readJsonFile(rootDir, rel);
    } catch {
      warnings.push('mcp-file-invalid: ' + rel);
      continue;
    }
    const servers = doc?.mcpServers;
    if (!isPlainObject(servers) || Object.keys(servers).length === 0) {
      warnings.push('mcp-file-invalid: ' + rel);
      continue;
    }
    for (const [serverName, def] of Object.entries(servers)) {
      if (!PLUGIN_NAME_RE.test(serverName)) warnings.push('mcp-server-name-invalid: ' + serverName);
      if (!isPlainObject(def)) continue;
      const type = typeof def.type === 'string' ? def.type : '';
      if (type === 'stdio') {
        const args = Array.isArray(def.args) ? def.args.filter((a) => typeof a === 'string') : [];
        const command = typeof def.command === 'string' ? [def.command, ...args].join(' ') : '';
        mcp.push({ name: serverName, type, command });
      } else if (type === 'streamable-http' || type === 'sse') {
        mcp.push({ name: serverName, type, url: typeof def.url === 'string' ? def.url : '' });
      } else {
        warnings.push('mcp-server-type-unknown: ' + serverName);
      }
    }
  }

  const hookCommands = [];
  for (const rel of hookRefs) {
    if (!fileSet.has(rel)) {
      warnings.push('hook-file-missing: ' + rel);
      continue;
    }
    let doc;
    try {
      doc = await readJsonFile(rootDir, rel);
    } catch {
      warnings.push('hook-file-invalid: ' + rel);
      continue;
    }
    const groups = doc?.hooks;
    if (!isPlainObject(groups)) {
      warnings.push('hook-file-invalid: ' + rel);
      continue;
    }
    for (const eventGroups of Object.values(groups)) {
      if (!Array.isArray(eventGroups)) continue;
      for (const group of eventGroups) {
        const handlers = isPlainObject(group) ? group.hooks : null;
        if (!Array.isArray(handlers)) continue;
        for (const handler of handlers) {
          if (isPlainObject(handler) && handler.type === 'command' && typeof handler.command === 'string' && handler.command.trim()) {
            hookCommands.push(handler.command);
          } else {
            warnings.push('hook-handler-unsupported: ' + rel);
          }
        }
      }
    }
  }

  const providers = [];
  for (const rel of appRefs) {
    if (!fileSet.has(rel)) {
      warnings.push('app-file-missing: ' + rel);
      continue;
    }
    let doc;
    try {
      doc = await readJsonFile(rootDir, rel);
    } catch {
      warnings.push('app-file-invalid: ' + rel);
      continue;
    }
    if (!isPlainObject(doc) || doc.schemaVersion !== 1 || typeof doc.provider !== 'string' || !APP_PROVIDER_RE.test(doc.provider)) {
      warnings.push('app-file-invalid: ' + rel);
      continue;
    }
    providers.push(doc.provider);
  }

  return {
    mcp,
    hooks: hookCommands,
    apps: providers,
    skills: skills.length,
    agents: agents.length,
    miniApp: mcodeMiniApp,
  };
}
