import { randomUUID } from 'node:crypto';
import { access, appendFile, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { MarketplaceError } from './errors.mjs';

export const LOG_LEVELS = Object.freeze(['info', 'warn', 'error']);
export const LOG_DIR_NAME = 'logs';
export const LOG_FILE_NAME = 'logs.jsonl';
export const DEFAULT_LOG_LIMIT = 200;
export const MAX_LOG_LIMIT = 500;
/** Rotate the active file once it would grow past this size. */
export const MAX_LOG_FILE_BYTES = 1 * 1024 * 1024;
/** Hard cap for the whole log directory; the oldest archives are dropped first. */
export const MAX_LOG_TOTAL_BYTES = 5 * 1024 * 1024;

const ARCHIVE_SEQ_WIDTH = 6;
const JSONL_SUFFIX = '.jsonl';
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

function positiveInt(value, fallback) {
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function fileExists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

function lineOf(entry) {
  return JSON.stringify(entry) + '\n';
}

function byteLength(text) {
  return Buffer.byteLength(text, 'utf8');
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

/** Flatten meta keys and primitive values (depth <= MAX_META_DEPTH) for substring search. */
function metaSearchText(value, depth = 0) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (depth >= MAX_META_DEPTH) return '';
  if (Array.isArray(value)) return value.map((item) => metaSearchText(item, depth + 1)).join(' ');
  if (typeof value === 'object') {
    return Object.keys(value)
      .map((key) => key + ' ' + metaSearchText(value[key], depth + 1))
      .join(' ');
  }
  return '';
}

function cloneEntry(entry) {
  const copy = { ts: entry.ts, level: entry.level, category: entry.category, message: entry.message };
  if (entry.meta) copy.meta = JSON.parse(JSON.stringify(entry.meta));
  return copy;
}

/**
 * Bounded, sanitized event log persisted as JSON Lines under a dedicated directory.
 * The active file is <logDir>/<prefix>.jsonl; once it would pass maxFileBytes it is
 * renamed to <prefix>-000001.jsonl (and so on), and the oldest archives are removed
 * when the directory passes maxTotalBytes. Normal appends only ever append or rename;
 * the active file is rewritten only when load() has to trim an oversized legacy file.
 */
export class LogService {
  constructor({
    dataDir = null,
    logDir = null,
    filePath = null,
    maxTotalBytes = MAX_LOG_TOTAL_BYTES,
    maxFileBytes = MAX_LOG_FILE_BYTES,
  } = {}) {
    if (!filePath && !logDir && !dataDir) throw new Error('LogService requires dataDir, logDir or filePath');
    let legacyPath = null;
    if (filePath) {
      this.filePath = filePath;
      this.logDir = dirname(filePath);
      this.activeName = basename(filePath);
      this.filePrefix = this.activeName.endsWith(JSONL_SUFFIX)
        ? this.activeName.slice(0, -JSONL_SUFFIX.length)
        : this.activeName;
    } else if (logDir) {
      this.logDir = logDir;
      this.activeName = LOG_FILE_NAME;
      this.filePrefix = 'logs';
      this.filePath = join(logDir, LOG_FILE_NAME);
    } else {
      this.logDir = join(dataDir, LOG_DIR_NAME);
      this.activeName = LOG_FILE_NAME;
      this.filePrefix = 'logs';
      this.filePath = join(this.logDir, LOG_FILE_NAME);
      legacyPath = join(dataDir, LOG_FILE_NAME);
    }
    this.legacyPath = legacyPath;
    this.archiveRe = new RegExp('^' + escapeRegExp(this.filePrefix) + '-(\\d{' + ARCHIVE_SEQ_WIDTH + '})\\' + JSONL_SUFFIX + '$');
    this.maxTotalBytes = positiveInt(maxTotalBytes, MAX_LOG_TOTAL_BYTES);
    this.maxFileBytes = Math.min(positiveInt(maxFileBytes, MAX_LOG_FILE_BYTES), this.maxTotalBytes);
    /** Oldest-to-newest managed files: { name, bytes, count, active }. */
    this.segments = [];
    /** Every retained entry, oldest first, aligned with segments. */
    this.entries = [];
    this._loaded = false;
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

  _archiveSeq(name) {
    const match = this.archiveRe.exec(name);
    return match ? Number(match[1]) : null;
  }

  _activeSegment() {
    return this.segments.find((segment) => segment.active) ?? null;
  }

  _nextArchiveName() {
    let max = 0;
    for (const segment of this.segments) {
      const seq = this._archiveSeq(segment.name);
      if (seq !== null && seq > max) max = seq;
    }
    return this.filePrefix + '-' + String(max + 1).padStart(ARCHIVE_SEQ_WIDTH, '0') + JSONL_SUFFIX;
  }

  async _hasManagedFiles() {
    let dirents;
    try {
      dirents = await readdir(this.logDir, { withFileTypes: true });
    } catch (err) {
      if (err?.code === 'ENOENT') return false;
      throw err;
    }
    return dirents.some(
      (dirent) => dirent.isFile() && !dirent.isSymbolicLink() && (dirent.name === this.activeName || this.archiveRe.test(dirent.name)),
    );
  }

  /** Move a legacy <dataDir>/logs.jsonl into the new logs directory exactly once. */
  async _migrateLegacy() {
    if (!this.legacyPath) return;
    if (!(await fileExists(this.legacyPath))) return;
    if (await this._hasManagedFiles()) return;
    try {
      await mkdir(this.logDir, { recursive: true });
      try {
        await rename(this.legacyPath, this.filePath);
      } catch {
        const text = await readFile(this.legacyPath, 'utf8');
        await writeFile(this.filePath, text, 'utf8');
        await rm(this.legacyPath, { force: true });
      }
    } catch {
      /* migration is best effort; keep loading whatever the new directory holds */
    }
  }

  async _readSegments() {
    this.segments = [];
    this.entries = [];
    let dirents;
    try {
      dirents = await readdir(this.logDir, { withFileTypes: true });
    } catch (err) {
      if (err?.code === 'ENOENT') return;
      throw err;
    }
    const archives = [];
    let hasActive = false;
    for (const dirent of dirents) {
      if (!dirent.isFile() || dirent.isSymbolicLink()) continue;
      if (dirent.name === this.activeName) {
        hasActive = true;
        continue;
      }
      const seq = this._archiveSeq(dirent.name);
      if (seq !== null) archives.push({ name: dirent.name, seq });
    }
    archives.sort((a, b) => a.seq - b.seq);
    const names = archives.map((archive) => archive.name);
    if (hasActive) names.push(this.activeName);
    for (const name of names) {
      let text;
      try {
        text = await readFile(join(this.logDir, name), 'utf8');
      } catch (err) {
        if (err?.code === 'ENOENT') continue;
        throw err;
      }
      let count = 0;
      for (const line of text.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const entry = this._normalizeStoredEntry(JSON.parse(trimmed));
          if (entry) {
            this.entries.push(entry);
            count += 1;
          }
        } catch {
          /* skip corrupt line */
        }
      }
      this.segments.push({ name, bytes: byteLength(text), count, active: name === this.activeName });
    }
  }

  /** Only load() trims: drop the oldest archives first, then rewrite the active file if needed. */
  async _trimLoaded() {
    let total = this.segments.reduce((sum, segment) => sum + segment.bytes, 0);
    if (total <= this.maxTotalBytes) return;
    while (total > this.maxTotalBytes) {
      const index = this.segments.findIndex((segment) => !segment.active);
      if (index === -1) break;
      const [segment] = this.segments.splice(index, 1);
      await rm(join(this.logDir, segment.name), { force: true }).catch(() => {});
      this.entries.splice(0, segment.count);
      total -= segment.bytes;
    }
    if (total <= this.maxTotalBytes) return;
    const active = this._activeSegment();
    if (!active) return;
    const lines = [];
    let bytes = 0;
    let keepFrom = this.entries.length;
    for (let i = this.entries.length - 1; i >= 0; i -= 1) {
      const line = lineOf(this.entries[i]);
      const size = byteLength(line);
      if (lines.length > 0 && bytes + size > this.maxTotalBytes) break;
      lines.unshift(line);
      bytes += size;
      keepFrom = i;
    }
    this.entries = this.entries.slice(keepFrom);
    await this._rewriteActive(lines.join(''));
    active.bytes = bytes;
    active.count = this.entries.length;
  }

  async _rewriteActive(body) {
    await mkdir(this.logDir, { recursive: true });
    const tmpPath = join(this.logDir, '.' + randomUUID() + '.logs.tmp');
    try {
      await writeFile(tmpPath, body, 'utf8');
      await rename(tmpPath, this.filePath);
    } catch (err) {
      await rm(tmpPath, { force: true }).catch(() => {});
      throw err;
    }
  }

  async _loadFromDisk() {
    await this._migrateLegacy();
    await this._readSegments();
    await this._trimLoaded();
    this._loaded = true;
  }

  async load() {
    await this._loadFromDisk();
    return this.count();
  }

  append(level, category, message, meta) {
    const entry = this._createEntry(level, category, message, meta);
    return this._enqueue(async () => {
      if (!this._loaded) await this._loadFromDisk();
      await mkdir(this.logDir, { recursive: true });
      let active = this._activeSegment();
      if (!active) {
        active = { name: this.activeName, bytes: 0, count: 0, active: true };
        this.segments.push(active);
      }
      const line = lineOf(entry);
      const size = byteLength(line);

      // Rotate a non-empty active file instead of rewriting it.
      if (active.bytes > 0 && active.bytes + size > this.maxFileBytes) {
        const archiveName = this._nextArchiveName();
        await rename(this.filePath, join(this.logDir, archiveName));
        active.active = false;
        active.name = archiveName;
        active = { name: this.activeName, bytes: 0, count: 0, active: true };
        this.segments.push(active);
      }

      // Enforce the directory-wide cap by deleting the oldest archive.
      let total = this.segments.reduce((sum, segment) => sum + segment.bytes, 0);
      while (total + size > this.maxTotalBytes) {
        const index = this.segments.findIndex((segment) => !segment.active);
        if (index === -1) break;
        const [segment] = this.segments.splice(index, 1);
        await rm(join(this.logDir, segment.name), { force: true }).catch(() => {});
        this.entries.splice(0, segment.count);
        total -= segment.bytes;
      }

      await appendFile(this.filePath, line, 'utf8');
      active.bytes += size;
      active.count += 1;
      this.entries.push(entry);
      return cloneEntry(entry);
    });
  }

  /**
   * Newest-first entries. total = matched entry count after filters (before offset/limit).
   * entries = the [offset, offset + limit) slice of the filtered newest-first result.
   */
  list(options = {}) {
    const opts = isPlainObject(options) ? options : {};
    let limit = Number.isInteger(opts.limit) ? opts.limit : DEFAULT_LOG_LIMIT;
    if (limit < 1) limit = DEFAULT_LOG_LIMIT;
    if (limit > MAX_LOG_LIMIT) limit = MAX_LOG_LIMIT;
    const offset = Number.isInteger(opts.offset) && opts.offset >= 0 ? opts.offset : 0;
    const level = typeof opts.level === 'string' && LOG_LEVELS.includes(opts.level) ? opts.level : null;
    const category = typeof opts.category === 'string' && opts.category.trim() ? opts.category.trim() : null;
    const q = typeof opts.q === 'string' && opts.q.trim() ? opts.q.trim().toLowerCase() : null;
    const entries = [];
    let total = 0;
    for (let i = this.entries.length - 1; i >= 0; i -= 1) {
      const entry = this.entries[i];
      if (level && entry.level !== level) continue;
      if (category && entry.category !== category) continue;
      if (q) {
        const metaText = entry.meta ? metaSearchText(entry.meta).toLowerCase() : '';
        if (!entry.message.toLowerCase().includes(q) && !entry.category.toLowerCase().includes(q) && !metaText.includes(q)) continue;
      }
      total += 1;
      if (total > offset && entries.length < limit) entries.push(cloneEntry(entry));
    }
    return { entries, total };
  }

  count() {
    return this.entries.length;
  }

  /** Read-only overview of the whole store (unaffected by list filters). */
  summary() {
    const counts = new Map();
    for (const entry of this.entries) counts.set(entry.category, (counts.get(entry.category) ?? 0) + 1);
    const categories = [...counts.entries()]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    return { storeTotal: this.entries.length, categories };
  }

  /**
   * Drop every in-memory entry and managed file. An optional sweep callback runs inside the
   * same queued task, so appends queued during the clear always run after it completes.
   */
  clear(options = {}) {
    const sweep = options && typeof options.sweep === 'function' ? options.sweep : null;
    return this._enqueue(async () => {
      if (!this._loaded) await this._loadFromDisk();
      const cleared = this.entries.length;
      this.entries = [];
      this.segments = [];
      let dirents = [];
      try {
        dirents = await readdir(this.logDir, { withFileTypes: true });
      } catch (err) {
        if (err?.code !== 'ENOENT') throw err;
      }
      for (const dirent of dirents) {
        if (!dirent.isFile() || dirent.isSymbolicLink()) continue;
        if (dirent.name === this.activeName || this.archiveRe.test(dirent.name)) {
          await rm(join(this.logDir, dirent.name), { force: true }).catch(() => {});
        }
      }
      if (sweep) await sweep();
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

const URL_IN_TEXT_RE = /https?:\/\/[^\s"'<>]+/g;
const URL_TRAILING_PUNCT_RE = /[)\]}>.,;:!?'"。，；：！？、）】》]+$/u;

/**
 * Short, sanitized reason for a failure: URLs lose credentials/query/hash, then
 * tokens and bearer values are redacted and the text is capped at 300 chars.
 * Never receives request bodies or headers.
 */
export function logErrorReason(err) {
  let text;
  if (err instanceof MarketplaceError) text = err.message;
  else if (err && typeof err.message === 'string') text = err.message;
  else text = String(err ?? '');
  if (!text) return '';
  text = text.replace(URL_IN_TEXT_RE, (match) => {
    const trailing = match.match(URL_TRAILING_PUNCT_RE)?.[0] ?? '';
    const core = trailing ? match.slice(0, match.length - trailing.length) : match;
    return sanitizeUrlForLog(core) + trailing;
  });
  const cleaned = sanitizeText(text, 300);
  return cleaned.length > 300 ? cleaned.slice(0, 299) + '…' : cleaned;
}
