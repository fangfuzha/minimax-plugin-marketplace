import { randomUUID } from 'node:crypto';
import { appendFile, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { MarketplaceError } from './errors.mjs';

export const LOG_LEVELS = Object.freeze(['info', 'warn', 'error']);
export const LOG_FILE_NAME = 'logs.jsonl';
export const DEFAULT_LOG_LIMIT = 200;
export const MAX_LOG_LIMIT = 500;
export const MAX_LOG_ENTRIES = 1000;

const MAX_MESSAGE_LENGTH = 500;
const MAX_CATEGORY_LENGTH = 64;
const MAX_META_DEPTH = 3;
const MAX_META_KEYS = 40;
const MAX_META_ITEMS = 40;
const MAX_META_STRING = 300;
const REDACTED = '[redacted]';
const SENSITIVE_KEY_RE = /(token|password|passwd|secret|authorization|cookie|credential|api[-_]?key)/i;

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeLevel(level) {
  return LOG_LEVELS.includes(level) ? level : 'info';
}

/**
 * Strip accidental secrets from log text (tokens, bearer headers, key=value pairs).
 * Route code never passes request bodies or headers here; this is defense in depth.
 */
function sanitizeText(value, maxLength) {
  let text = typeof value === 'string' ? value : String(value === undefined || value === null ? '' : value);
  text = text
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9_]{8,}|github_pat_[A-Za-z0-9_]{8,})\b/g, REDACTED)
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer ' + REDACTED)
    .replace(/\b(authorization)\s*[:=]\s*[^\s,;]+/gi, '$1: ' + REDACTED)
    .replace(/\b([A-Za-z0-9_-]*token)\s*[:=]\s*[^\s&,;]+/gi, '$1=' + REDACTED);
  if (text.length > maxLength) text = text.slice(0, maxLength) + '…';
  return text;
}

/** Keep only origin + path for logged URLs (drop credentials, query and hash). */
export function sanitizeUrlForLog(value) {
  if (typeof value !== 'string' || !value.trim()) return '';
  try {
    const url = new URL(value.trim());
    url.username = '';
    url.password = '';
    url.search = '';
    url.hash = '';
    const href = url.href;
    return href.length > 240 ? href.slice(0, 240) : href;
  } catch {
    return '';
  }
}

function sanitizeMetaValue(value, depth, seen) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return sanitizeText(value, MAX_META_STRING);
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean') return value;
  if (Array.isArray(value)) {
    if (depth >= MAX_META_DEPTH) return [];
    return value.slice(0, MAX_META_ITEMS).map((item) => sanitizeMetaValue(item, depth + 1, seen));
  }
  if (typeof value === 'object') {
    if (depth >= MAX_META_DEPTH) return null;
    if (seen.has(value)) return '[circular]';
    seen.add(value);
    const out = {};
    for (const key of Object.keys(value).slice(0, MAX_META_KEYS)) {
      const raw = value[key];
      if (raw === undefined || typeof raw === 'function' || typeof raw === 'symbol') continue;
      if (SENSITIVE_KEY_RE.test(key)) {
        if (raw === null || raw === '' || typeof raw === 'boolean') out[key] = typeof raw === 'boolean' ? raw : null;
        else out[key] = REDACTED;
        continue;
      }
      out[key] = sanitizeMetaValue(raw, depth + 1, seen);
    }
    seen.delete(value);
    return out;
  }
  return null;
}

function sanitizeMeta(meta) {
  if (!isPlainObject(meta)) return undefined;
  const clean = sanitizeMetaValue(meta, 0, new WeakSet());
  if (!isPlainObject(clean) || Object.keys(clean).length === 0) return undefined;
  return clean;
}

function cloneEntry(entry) {
  const copy = { ts: entry.ts, level: entry.level, category: entry.category, message: entry.message };
  if (entry.meta) copy.meta = JSON.parse(JSON.stringify(entry.meta));
  return copy;
}

/**
 * Bounded, sanitized event log persisted as JSON Lines at <dataDir>/logs.jsonl.
 * All writes are serialized; appends are durable (awaited) and the file is rewritten
 * atomically when the in-memory retention cap is exceeded.
 */
export class LogService {
  constructor({ dataDir = null, filePath = null, maxEntries = MAX_LOG_ENTRIES } = {}) {
    if (!filePath && !dataDir) throw new Error('LogService requires dataDir or filePath');
    this.filePath = filePath ?? join(dataDir, LOG_FILE_NAME);
    this.maxEntries = Number.isInteger(maxEntries) && maxEntries > 0 ? maxEntries : MAX_LOG_ENTRIES;
    this.entries = [];
    this._chain = Promise.resolve();
  }

  _enqueue(task) {
    const run = () => task();
    const next = this._chain.then(run, run);
    this._chain = next.then(() => undefined, () => undefined);
    return next;
  }

  _normalizeStoredEntry(raw) {
    if (!isPlainObject(raw)) return null;
    if (!LOG_LEVELS.includes(raw.level)) return null;
    if (typeof raw.message !== 'string') return null;
    const entry = {
      ts: typeof raw.ts === 'string' && raw.ts ? raw.ts : new Date().toISOString(),
      level: normalizeLevel(raw.level),
      category: sanitizeText(raw.category || 'app', MAX_CATEGORY_LENGTH) || 'app',
      message: sanitizeText(raw.message, MAX_MESSAGE_LENGTH),
    };
    const meta = sanitizeMeta(raw.meta);
    if (meta) entry.meta = meta;
    return entry;
  }

  _createEntry(level, category, message, meta) {
    const entry = {
      ts: new Date().toISOString(),
      level: normalizeLevel(level),
      category: sanitizeText(category || 'app', MAX_CATEGORY_LENGTH) || 'app',
      message: sanitizeText(message ?? '', MAX_MESSAGE_LENGTH),
    };
    const cleanMeta = sanitizeMeta(meta);
    if (cleanMeta) entry.meta = cleanMeta;
    return entry;
  }

  async load() {
    let text;
    try {
      text = await readFile(this.filePath, 'utf8');
    } catch (err) {
      if (err?.code === 'ENOENT') {
        this.entries = [];
        return this.count();
      }
      throw err;
    }
    const parsed = [];
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const entry = this._normalizeStoredEntry(JSON.parse(trimmed));
        if (entry) parsed.push(entry);
      } catch {
        /* skip corrupt line */
      }
    }
    let trimmed = false;
    if (parsed.length > this.maxEntries) {
      parsed.splice(0, parsed.length - this.maxEntries);
      trimmed = true;
    }
    this.entries = parsed;
    if (trimmed) await this._enqueue(() => this._rewriteFile()).catch(() => {});
    return this.count();
  }

  async _rewriteFile() {
    const dir = dirname(this.filePath);
    await mkdir(dir, { recursive: true });
    const tmpPath = join(dir, '.' + randomUUID() + '.logs.tmp');
    const body = this.entries.map((entry) => JSON.stringify(entry)).join('\n') + (this.entries.length ? '\n' : '');
    try {
      await writeFile(tmpPath, body, 'utf8');
      await rename(tmpPath, this.filePath);
    } catch (err) {
      await rm(tmpPath, { force: true }).catch(() => {});
      throw err;
    }
  }

  append(level, category, message, meta) {
    const entry = this._createEntry(level, category, message, meta);
    return this._enqueue(async () => {
      this.entries.push(entry);
      let trimmed = false;
      if (this.entries.length > this.maxEntries) {
        this.entries.splice(0, this.entries.length - this.maxEntries);
        trimmed = true;
      }
      await mkdir(dirname(this.filePath), { recursive: true });
      if (trimmed) await this._rewriteFile();
      else await appendFile(this.filePath, JSON.stringify(entry) + '\n', 'utf8');
      return cloneEntry(entry);
    });
  }

  /** Newest-first entries. total = matched entry count after filters (before limit). */
  list(options = {}) {
    const opts = isPlainObject(options) ? options : {};
    let limit = Number.isInteger(opts.limit) ? opts.limit : DEFAULT_LOG_LIMIT;
    if (limit < 1) limit = DEFAULT_LOG_LIMIT;
    if (limit > MAX_LOG_LIMIT) limit = MAX_LOG_LIMIT;
    const level = typeof opts.level === 'string' && LOG_LEVELS.includes(opts.level) ? opts.level : null;
    const category = typeof opts.category === 'string' && opts.category.trim() ? opts.category.trim() : null;
    const q = typeof opts.q === 'string' && opts.q.trim() ? opts.q.trim().toLowerCase() : null;
    const entries = [];
    let total = 0;
    for (let i = this.entries.length - 1; i >= 0; i -= 1) {
      const entry = this.entries[i];
      if (level && entry.level !== level) continue;
      if (category && entry.category !== category) continue;
      if (q && !(entry.message.toLowerCase().includes(q) || entry.category.toLowerCase().includes(q))) continue;
      total += 1;
      if (entries.length < limit) entries.push(cloneEntry(entry));
    }
    return { entries, total };
  }

  count() {
    return this.entries.length;
  }

  clear() {
    return this._enqueue(async () => {
      const cleared = this.entries.length;
      this.entries = [];
      await rm(this.filePath, { force: true }).catch(() => {});
      return cleared;
    });
  }

  /** Resolve once every queued append/clear has been flushed to disk. */
  dispose() {
    return this._chain.then(() => undefined, () => undefined);
  }
}

/**
 * Never let logging failures break business logic: routes await this helper and ignore failures.
 */
export async function logEvent(logs, level, category, message, meta) {
  if (!logs || typeof logs.append !== 'function') return null;
  try {
    return await logs.append(level, category, message, meta);
  } catch {
    return null;
  }
}

export function logErrorCode(err) {
  return err instanceof MarketplaceError ? err.code : 'internal-error';
}
