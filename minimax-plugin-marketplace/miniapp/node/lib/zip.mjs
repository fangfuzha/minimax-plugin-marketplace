import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { MarketplaceError } from './errors.mjs';
import { checkPackagePath } from './paths.mjs';

export const ZIP_LIMITS = Object.freeze({
  maxArchiveBytes: 64 * 1024 * 1024,
  maxEntries: 2048,
  maxFiles: 1024,
  maxFileBytes: 16 * 1024 * 1024,
  maxTotalBytes: 64 * 1024 * 1024,
});

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function findEocd(buffer) {
  const min = Math.max(0, buffer.length - 22 - 0xffff);
  for (let i = buffer.length - 22; i >= min; i -= 1) {
    if (buffer.readUInt32LE(i) === SIG_EOCD) {
      const commentLength = buffer.readUInt16LE(i + 20);
      if (i + 22 + commentLength === buffer.length) return i;
    }
  }
  return -1;
}

function hasZip64Extra(buffer, start, length) {
  // 扩展字段声明长度可能超过实际缓冲区（畸形归档），越界时按非法 ZIP 报 400，而不是抛 RangeError 变 500。
  if (!Number.isInteger(start) || !Number.isInteger(length) || start < 0 || length < 0 || start + length > buffer.length) {
    throw new MarketplaceError('invalid-zip', 'ZIP 扩展字段越界', 400);
  }
  let pos = start;
  const end = start + length;
  while (pos + 4 <= end) {
    const id = buffer.readUInt16LE(pos);
    const size = buffer.readUInt16LE(pos + 2);
    if (id === 0x0001) return true;
    pos += 4 + size;
  }
  return false;
}

/**
 * Parse and structurally validate a ZIP archive (central directory + local headers).
 * Throws MarketplaceError with a specific code on any violation. Nothing is extracted here.
 */
export function parseZip(buffer) {
  if (!Buffer.isBuffer(buffer)) throw new MarketplaceError('invalid-zip', 'ZIP 数据不是 Buffer', 400);
  if (buffer.length < 22) throw new MarketplaceError('invalid-zip', '文件过小，不是有效 ZIP', 400);
  const eocd = findEocd(buffer);
  if (eocd < 0) throw new MarketplaceError('invalid-zip', '找不到 ZIP 中央目录结束记录', 400);
  const diskNumber = buffer.readUInt16LE(eocd + 4);
  const cdDisk = buffer.readUInt16LE(eocd + 6);
  const entriesOnDisk = buffer.readUInt16LE(eocd + 8);
  const entriesTotal = buffer.readUInt16LE(eocd + 10);
  const cdSize = buffer.readUInt32LE(eocd + 12);
  const cdOffset = buffer.readUInt32LE(eocd + 16);
  if (entriesTotal === 0xffff || entriesOnDisk === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new MarketplaceError('zip64-unsupported', '不支持 ZIP64 归档', 400);
  }
  if (diskNumber !== 0 || cdDisk !== 0 || entriesOnDisk !== entriesTotal) {
    throw new MarketplaceError('invalid-zip', '不支持分卷 ZIP 归档', 400);
  }
  if (entriesTotal > ZIP_LIMITS.maxEntries) {
    throw new MarketplaceError('entry-limit', `条目数 ${entriesTotal} 超过上限 ${ZIP_LIMITS.maxEntries}`, 400);
  }
  if (cdOffset + cdSize > eocd) throw new MarketplaceError('invalid-zip', '中央目录范围非法', 400);
  const cdEnd = cdOffset + cdSize;
  let cursor = cdOffset;
  let fileCount = 0;
  let totalUncompressed = 0;
  const entries = [];
  const seen = new Map();

  for (let i = 0; i < entriesTotal; i += 1) {
    if (cursor + 46 > cdEnd) throw new MarketplaceError('invalid-zip', '中央目录条目被截断', 400);
    if (buffer.readUInt32LE(cursor) !== SIG_CENTRAL) throw new MarketplaceError('invalid-zip', '中央目录签名非法', 400);
    const versionMadeBy = buffer.readUInt16LE(cursor + 4);
    const flags = buffer.readUInt16LE(cursor + 8);
    const method = buffer.readUInt16LE(cursor + 10);
    const crc = buffer.readUInt32LE(cursor + 16);
    const compSize = buffer.readUInt32LE(cursor + 20);
    const uncompSize = buffer.readUInt32LE(cursor + 24);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const diskStart = buffer.readUInt16LE(cursor + 34);
    const externalAttrs = buffer.readUInt32LE(cursor + 38);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    const recordEnd = cursor + 46 + nameLength + extraLength + commentLength;
    if (recordEnd > cdEnd) throw new MarketplaceError('invalid-zip', '中央目录条目越界', 400);
    const nameBytes = buffer.subarray(cursor + 46, cursor + 46 + nameLength);
    const extraStart = cursor + 46 + nameLength;

    if ((flags & 0x0001) !== 0 || (flags & 0x0040) !== 0) {
      throw new MarketplaceError('encrypted-archive', '不支持加密 ZIP 归档', 400);
    }
    if ((flags & 0x0008) !== 0) {
      throw new MarketplaceError('data-descriptor-unsupported', '不支持带数据描述符的 ZIP 归档', 400);
    }
    if (compSize === 0xffffffff || uncompSize === 0xffffffff || localOffset === 0xffffffff) {
      throw new MarketplaceError('zip64-unsupported', '不支持 ZIP64 条目', 400);
    }
    if (hasZip64Extra(buffer, extraStart, extraLength)) {
      throw new MarketplaceError('zip64-unsupported', '不支持 ZIP64 扩展字段', 400);
    }
    if (diskStart !== 0) throw new MarketplaceError('invalid-zip', '不支持分卷条目', 400);
    if (method !== 0 && method !== 8) {
      throw new MarketplaceError('unsupported-compression', `不支持的压缩方法 ${method}`, 400);
    }

    const rawName = nameBytes.toString('utf8');
    const checked = checkPackagePath(rawName, { allowDirectory: true });
    if (!checked.ok) throw new MarketplaceError(checked.code, checked.message, 400);
    const entryPath = checked.path;
    const isDir = checked.isDirectory;

    const hostOs = versionMadeBy >> 8;
    if (hostOs === 3) {
      const mode = (externalAttrs >>> 16) & 0xffff;
      const fileType = mode & 0o170000;
      if (fileType === 0o120000) throw new MarketplaceError('symlink-entry', `不允许符号链接条目: ${entryPath}`, 400);
      if (fileType !== 0 && fileType !== 0o100000 && fileType !== 0o040000) {
        throw new MarketplaceError('invalid-entry-type', `不允许特殊类型条目: ${entryPath}`, 400);
      }
      if (fileType === 0o040000 && !isDir) throw new MarketplaceError('invalid-entry-path', `目录条目标记不一致: ${entryPath}`, 400);
      if (fileType === 0o100000 && isDir) throw new MarketplaceError('invalid-entry-path', `文件条目标记不一致: ${entryPath}`, 400);
    }

    const key = entryPath.toLowerCase();
    // 大小写不敏感的同名条目一律冲突（文件或目录均不允许重复）。
    if (seen.has(key)) throw new MarketplaceError('duplicate-path', `路径重复（大小写不敏感）: ${entryPath}`, 400);
    // 显式目录条目是合法的（codeload 等归档常见）：已有目录可作为新目录的祖先或后代，
    // 已有目录也可作为新文件的祖先；只有“文件充当目录祖先”或“文件与同名目录/后代共存”才冲突。
    if (isDir) {
      for (const [existing, existingIsDir] of seen) {
        if (!existingIsDir && key.startsWith(`${existing}/`)) {
          throw new MarketplaceError('duplicate-path', `目录路径与已有文件冲突: ${entryPath}`, 400);
        }
      }
    } else {
      const prefix = `${key}/`;
      for (const [existing, existingIsDir] of seen) {
        if (existing.startsWith(prefix)) throw new MarketplaceError('duplicate-path', `文件路径与已有目录冲突: ${entryPath}`, 400);
        if (!existingIsDir && key.startsWith(`${existing}/`)) {
          throw new MarketplaceError('duplicate-path', `路径与已有文件冲突: ${entryPath}`, 400);
        }
      }
    }
    seen.set(key, isDir);

    if (!isDir) {
      fileCount += 1;
      if (fileCount > ZIP_LIMITS.maxFiles) {
        throw new MarketplaceError('file-limit', `普通文件数超过上限 ${ZIP_LIMITS.maxFiles}`, 400);
      }
      if (uncompSize > ZIP_LIMITS.maxFileBytes) {
        throw new MarketplaceError('file-too-large', `单文件 ${entryPath} 解压后 ${uncompSize} 字节超过上限 ${ZIP_LIMITS.maxFileBytes}`, 400);
      }
      totalUncompressed += uncompSize;
      if (totalUncompressed > ZIP_LIMITS.maxTotalBytes) {
        throw new MarketplaceError('total-too-large', `解压总大小超过上限 ${ZIP_LIMITS.maxTotalBytes}`, 400);
      }
      if (method === 0 && compSize !== uncompSize) {
        throw new MarketplaceError('invalid-zip', `store 条目大小不一致: ${entryPath}`, 400);
      }
    }

    if (localOffset + 30 > buffer.length) throw new MarketplaceError('invalid-zip', `本地文件头越界: ${entryPath}`, 400);
    if (buffer.readUInt32LE(localOffset) !== SIG_LOCAL) throw new MarketplaceError('invalid-zip', `本地文件头签名非法: ${entryPath}`, 400);
    const localFlags = buffer.readUInt16LE(localOffset + 6);
    const localMethod = buffer.readUInt16LE(localOffset + 8);
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    if ((localFlags & 0x0001) !== 0 || (localFlags & 0x0040) !== 0) {
      throw new MarketplaceError('encrypted-archive', '不支持加密 ZIP 归档', 400);
    }
    if ((localFlags & 0x0008) !== 0) {
      throw new MarketplaceError('data-descriptor-unsupported', '不支持带数据描述符的 ZIP 归档', 400);
    }
    if (localMethod !== method) throw new MarketplaceError('invalid-zip', `本地文件头压缩方法与中央目录不一致: ${entryPath}`, 400);
    const localNameStart = localOffset + 30;
    const localExtraStart = localNameStart + localNameLength;
    const dataStart = localExtraStart + localExtraLength;
    if (localNameStart + localNameLength > buffer.length) throw new MarketplaceError('invalid-zip', `本地文件名越界: ${entryPath}`, 400);
    if (!buffer.subarray(localNameStart, localNameStart + localNameLength).equals(nameBytes)) {
      throw new MarketplaceError('invalid-zip', `本地文件名与中央目录不一致: ${entryPath}`, 400);
    }
    if (hasZip64Extra(buffer, localExtraStart, localExtraLength)) {
      throw new MarketplaceError('zip64-unsupported', '不支持 ZIP64 扩展字段', 400);
    }
    if (dataStart + compSize > buffer.length) throw new MarketplaceError('invalid-zip', `条目数据被截断: ${entryPath}`, 400);

    entries.push({ path: entryPath, isDirectory: isDir, method, crc32: crc, compSize, uncompSize, dataStart });
    cursor = recordEnd;
  }

  return entries;
}

export function readEntryData(buffer, entry) {
  if (entry.isDirectory) return Buffer.alloc(0);
  const raw = buffer.subarray(entry.dataStart, entry.dataStart + entry.compSize);
  let data;
  if (entry.method === 0) {
    if (entry.compSize !== entry.uncompSize) throw new MarketplaceError('invalid-zip', `store 条目大小不一致: ${entry.path}`, 400);
    data = Buffer.from(raw);
  } else if (entry.method === 8) {
    if (entry.compSize === 0 && entry.uncompSize === 0) {
      data = Buffer.alloc(0);
    } else {
      try {
        data = inflateRawSync(raw, { maxOutputLength: ZIP_LIMITS.maxFileBytes + 1 });
      } catch (err) {
        if (err && (err.code === 'ERR_BUFFER_TOO_LARGE' || /larger than/i.test(String(err.message)))) {
          throw new MarketplaceError('file-too-large', `条目解压后超出单文件上限: ${entry.path}`, 400);
        }
        throw new MarketplaceError('invalid-zip', `条目解压失败: ${entry.path}`, 400);
      }
    }
    if (data.length !== entry.uncompSize) {
      throw new MarketplaceError('invalid-zip', `条目解压大小与声明不一致: ${entry.path}`, 400);
    }
  } else {
    throw new MarketplaceError('unsupported-compression', `不支持的压缩方法 ${entry.method}`, 400);
  }
  if (crc32(data) !== entry.crc32) throw new MarketplaceError('crc-mismatch', `条目 CRC 校验失败: ${entry.path}`, 400);
  return data;
}

export async function extractZip(buffer, entries, destDir) {
  const root = resolve(destDir);
  for (const entry of entries) {
    const target = resolve(root, ...entry.path.split('/'));
    if (target !== root && !target.startsWith(root + sep)) {
      throw new MarketplaceError('invalid-entry-path', `条目路径逃逸目标目录: ${entry.path}`, 400);
    }
    if (entry.isDirectory) {
      await mkdir(target, { recursive: true });
      continue;
    }
    await mkdir(dirname(target), { recursive: true });
    const data = readEntryData(buffer, entry);
    await writeFile(target, data, { flag: 'wx' });
  }
}
