import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isPlainObject, stripBom } from './paths.mjs';

export const MARKER_FILENAME = '.minimax-plugin-marketplace.json';
export const MARKER_INSTALLED_BY = 'minimax-plugin-marketplace';
export const MARKER_SCHEMA_VERSION = 1;

const COMMIT_RE = /^[0-9a-f]{40}$/u;

function normalizeCommit(value) {
  if (typeof value !== 'string') return null;
  const lowered = value.trim().toLowerCase();
  return COMMIT_RE.test(lowered) ? lowered : null;
}

function asString(value) {
  return typeof value === 'string' ? value : '';
}

export function buildMarker({ name, version, installMode, installedAt, sha256, source, sourceCommit = null }) {
  return {
    schemaVersion: MARKER_SCHEMA_VERSION,
    installedBy: MARKER_INSTALLED_BY,
    name,
    version,
    installMode,
    installedAt,
    sha256,
    sourceCommit: normalizeCommit(sourceCommit),
    source: {
      type: 'source',
      sourceId: source.sourceId,
      sourceName: source.sourceName,
      sourceUrl: source.sourceUrl,
      entryName: source.entryName,
      version: source.version,
    },
  };
}

export async function writeMarker(dir, marker) {
  const targetPath = join(dir, MARKER_FILENAME);
  await writeFile(targetPath, JSON.stringify(marker, null, 2) + '\n', 'utf8');
  return targetPath;
}

export function normalizeMarker(raw, expectedName) {
  if (!isPlainObject(raw)) return null;
  if (raw.schemaVersion !== MARKER_SCHEMA_VERSION) return null;
  if (raw.installedBy !== MARKER_INSTALLED_BY) return null;
  if (typeof raw.name !== 'string' || raw.name !== expectedName) return null;
  const sourceRaw = isPlainObject(raw.source) ? raw.source : null;
  return {
    schemaVersion: MARKER_SCHEMA_VERSION,
    installedBy: MARKER_INSTALLED_BY,
    name: raw.name,
    version: asString(raw.version),
    installMode: raw.installMode === 'inbox' || raw.installMode === 'direct' ? raw.installMode : null,
    installedAt: asString(raw.installedAt),
    sha256: asString(raw.sha256),
    sourceCommit: normalizeCommit(raw.sourceCommit),
    source: sourceRaw
      ? {
          type: 'source',
          sourceId: asString(sourceRaw.sourceId),
          sourceName: asString(sourceRaw.sourceName),
          sourceUrl: asString(sourceRaw.sourceUrl),
          entryName: asString(sourceRaw.entryName),
          version: asString(sourceRaw.version),
        }
      : null,
  };
}

export async function readMarker(dir, expectedName) {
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
  return normalizeMarker(parsed, expectedName);
}
