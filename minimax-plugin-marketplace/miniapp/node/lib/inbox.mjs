import { lstat, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { MARKER_FILENAME, normalizeMarker } from './markers.mjs';
import { stripBom } from './paths.mjs';
import { compareSemver, isSemver } from './semver.mjs';

/**
 * Read the marketplace marker of an inbox entry without knowing its name in advance.
 * Returns the normalized marker or null for missing/corrupt/foreign markers.
 */
async function readInboxMarker(dir) {
  let text;
  try {
    text = await readFile(join(dir, MARKER_FILENAME), 'utf8');
  } catch {
    return null;
  }
  let parsed;
  try {
    parsed = JSON.parse(stripBom(text));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || typeof parsed.name !== 'string' || parsed.name.length === 0) return null;
  return normalizeMarker(parsed, parsed.name);
}

/**
 * Scan direct children of <dataDir>/inbox for marketplace inbox installs.
 * Only real directories with a valid marker (installMode "inbox") count; symlinks are never followed.
 * Missing dataDir/inbox resolves to an empty list (never throws).
 */
export async function scanInbox(dataDir) {
  if (typeof dataDir !== 'string' || dataDir.length === 0) return [];
  const inboxDir = join(dataDir, 'inbox');
  let children;
  try {
    children = await readdir(inboxDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const found = [];
  for (const child of children) {
    if (!child.isDirectory() || child.isSymbolicLink()) continue;
    const dir = join(inboxDir, child.name);
    let info;
    try {
      info = await lstat(dir);
    } catch {
      continue;
    }
    if (!info.isDirectory() || info.isSymbolicLink()) continue;
    const marker = await readInboxMarker(dir);
    if (!marker || marker.installMode !== 'inbox') continue;
    if (typeof marker.version !== 'string' || marker.version.length === 0) continue;
    found.push({ entry: child.name, name: marker.name, version: marker.version });
  }
  return found;
}

function compareInboxEntries(a, b) {
  if (isSemver(a.version) && isSemver(b.version)) {
    const byVersion = compareSemver(b.version, a.version);
    if (byVersion !== 0) return byVersion;
  } else {
    const byVersion = b.version.localeCompare(a.version);
    if (byVersion !== 0) return byVersion;
  }
  return a.entry.localeCompare(b.entry);
}

/**
 * Inbox downloads for one plugin: { versions: string[] (desc), entries: [{ version, entry }] }.
 * Versions are unique and ordered like the entries; entries keep every matching directory.
 */
export async function inboxForPlugin(dataDir, name) {
  const result = { versions: [], entries: [] };
  if (typeof name !== 'string' || name.length === 0) return result;
  const matched = (await scanInbox(dataDir)).filter((item) => item.name === name);
  if (matched.length === 0) return result;
  matched.sort(compareInboxEntries);
  const seen = new Set();
  for (const item of matched) {
    result.entries.push({ version: item.version, entry: item.entry });
    if (!seen.has(item.version)) {
      seen.add(item.version);
      result.versions.push(item.version);
    }
  }
  return result;
}
