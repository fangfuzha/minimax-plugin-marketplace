export const PLUGIN_NAME_RE = /^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/;
const SEGMENT_RE = /^[A-Za-z0-9._-]+$/;
const WINDOWS_RESERVED_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/;

export const PATH_LIMITS = Object.freeze({
  maxPathBytes: 512,
  maxSegmentBytes: 128,
  maxDepth: 16,
});

export function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function stripBom(text) {
  return typeof text === 'string' && text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

export function isReservedWindowsName(segment) {
  return WINDOWS_RESERVED_RE.test(segment.split('.')[0].toUpperCase());
}

/**
 * Validate a package-relative path (ZIP entry, manifest reference, icon).
 * Returns { ok: true, path, isDirectory } or { ok: false, code, message }.
 */
export function checkPackagePath(rawPath, { allowDirectory = false, maxDepth = PATH_LIMITS.maxDepth } = {}) {
  const bad = (code, message) => ({
    ok: false,
    code,
    message: `${message}: ${JSON.stringify(typeof rawPath === 'string' ? rawPath.slice(0, 160) : rawPath)}`,
  });
  if (typeof rawPath !== 'string' || rawPath.length === 0) return bad('invalid-entry-path', '路径为空或类型错误');
  const isDirectory = allowDirectory && rawPath.endsWith('/');
  const work = isDirectory ? rawPath.slice(0, -1) : rawPath;
  if (work.length === 0) return bad('invalid-entry-path', '路径为空');
  if (work.includes('\0')) return bad('invalid-entry-path', '路径包含空字节');
  if (work.includes('\\')) return bad('invalid-entry-path', '路径不能包含反斜杠');
  if (work.startsWith('/')) return bad('invalid-entry-path', '路径不能是绝对路径');
  if (/^[A-Za-z]:/.test(work)) return bad('invalid-entry-path', '路径不能包含盘符');
  const segments = work.split('/');
  if (segments.length > maxDepth) return bad('too-deep', `路径层级超过 ${maxDepth}`);
  if (Buffer.byteLength(work, 'utf8') > PATH_LIMITS.maxPathBytes) {
    return bad('path-too-long', `路径超过 ${PATH_LIMITS.maxPathBytes} 字节`);
  }
  for (const segment of segments) {
    if (segment.length === 0) return bad('invalid-entry-path', '路径包含空路径段');
    if (Buffer.byteLength(segment, 'utf8') > PATH_LIMITS.maxSegmentBytes) {
      return bad('segment-too-long', `路径段超过 ${PATH_LIMITS.maxSegmentBytes} 字节`);
    }
    if (segment === '.' || segment === '..') return bad('invalid-entry-path', '路径不能包含 . 或 ..');
    if (!SEGMENT_RE.test(segment)) return bad('invalid-entry-path', '路径段包含非法字符');
    if (segment.endsWith('.')) return bad('invalid-entry-path', '路径段不能以 . 结尾');
    if (isReservedWindowsName(segment)) return bad('reserved-name', '路径段使用了 Windows 保留名');
  }
  return { ok: true, path: work, isDirectory };
}
