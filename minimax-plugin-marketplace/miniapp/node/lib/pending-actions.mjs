import { join } from 'node:path';
import { readJsonFile, writeJsonAtomic } from './json-file.mjs';
import { isPlainObject } from './paths.mjs';

export const PENDING_ACTIONS_FILENAME = 'pending-actions.json';
export const PENDING_ACTIONS_SCHEMA_VERSION = 1;
export const MAX_PENDING_ACTIONS = 50;

const ACTION_TYPES = new Set(['installed', 'updated', 'reinstalled', 'uninstalled', 'rolled-back']);

function normalizeAction(raw) {
  if (!isPlainObject(raw)) return null;
  if (typeof raw.type !== 'string' || !ACTION_TYPES.has(raw.type)) return null;
  if (typeof raw.name !== 'string' || !raw.name) return null;
  return {
    type: raw.type,
    name: raw.name,
    version: typeof raw.version === 'string' && raw.version ? raw.version : null,
    at: typeof raw.at === 'string' && raw.at ? raw.at : new Date().toISOString(),
  };
}

function actionsPath(dataDir) {
  return join(dataDir, PENDING_ACTIONS_FILENAME);
}

/** Newest first; a missing or corrupt file is treated as empty. */
export async function readPendingActions(dataDir) {
  const parsed = await readJsonFile(actionsPath(dataDir));
  if (!isPlainObject(parsed) || !Array.isArray(parsed.actions)) return [];
  return parsed.actions.map(normalizeAction).filter(Boolean).slice(0, MAX_PENDING_ACTIONS);
}

/** Best effort: a failed write must never fail the plugin operation that produced it. */
export async function appendPendingAction(dataDir, action) {
  const normalized = normalizeAction({ at: new Date().toISOString(), ...action });
  if (normalized === null) return null;
  try {
    const current = await readPendingActions(dataDir);
    const actions = [normalized, ...current].slice(0, MAX_PENDING_ACTIONS);
    await writeJsonAtomic(actionsPath(dataDir), {
      schemaVersion: PENDING_ACTIONS_SCHEMA_VERSION,
      actions,
    });
    return actions;
  } catch {
    return null;
  }
}

export async function clearPendingActions(dataDir) {
  try {
    await writeJsonAtomic(actionsPath(dataDir), {
      schemaVersion: PENDING_ACTIONS_SCHEMA_VERSION,
      actions: [],
    });
    return true;
  } catch {
    return false;
  }
}
