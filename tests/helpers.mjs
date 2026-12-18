import { createHash } from 'node:crypto';
import { deflateRawSync } from 'node:zlib';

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

export function sha256Hex(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

/**
 * Minimal ZIP writer for fixtures. Supports store/deflate, per-entry overrides for
 * building hostile archives (flags, external attrs, extra fields, declared sizes).
 */
export function buildZip(entries, options = {}) {
  const deflate = options.deflate === true;
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const entry of entries) {
    const name = entry.name;
    const isDir = entry.isDirectory ?? name.endsWith('/');
    const data = entry.data === undefined ? Buffer.alloc(0) : Buffer.from(entry.data);
    const nameBuf = Buffer.from(name, 'utf8');
    const method = entry.method ?? (isDir ? 0 : deflate ? 8 : 0);
    let payload;
    if (entry.rawPayload !== undefined) payload = Buffer.from(entry.rawPayload);
    else if (method === 8) payload = data.length === 0 ? Buffer.alloc(0) : deflateRawSync(data);
    else payload = data;
    const crc = entry.crcOverride ?? crc32(data);
    const flags = entry.flags ?? 0;
    const hostOs = entry.hostOs ?? 3;
    const defaultExternal = isDir ? (0o040755 << 16) >>> 0 : (0o100644 << 16) >>> 0;
    const externalAttrs = entry.externalAttrs ?? defaultExternal;
    const extra = entry.extra ? Buffer.from(entry.extra) : Buffer.alloc(0);
    const localExtra = entry.localExtra !== undefined ? Buffer.from(entry.localExtra) : extra;
    const compField = entry.compSizeOverride ?? payload.length;
    const uncompField = entry.uncompSizeOverride ?? data.length;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0x21, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compField, 18);
    local.writeUInt32LE(uncompField, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(localExtra.length, 28);
    localParts.push(local, nameBuf, localExtra, payload);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(((hostOs & 0xff) << 8) | 20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0x21, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compField, 20);
    central.writeUInt32LE(uncompField, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(extra.length, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(externalAttrs, 38);
    central.writeUInt32LE(entry.localOffsetOverride ?? offset, 42);
    centralParts.push(central, nameBuf, extra);

    offset += local.length + nameBuf.length + localExtra.length + payload.length;
  }
  const localBuf = Buffer.concat(localParts);
  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(options.entriesOnDisk ?? entries.length, 8);
  eocd.writeUInt16LE(options.entriesTotal ?? entries.length, 10);
  eocd.writeUInt32LE(options.cdSizeOverride ?? centralBuf.length, 12);
  eocd.writeUInt32LE(options.cdOffsetOverride ?? localBuf.length, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([localBuf, centralBuf, eocd]);
}

export const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);

export function baseManifest(overrides = {}) {
  return {
    schemaVersion: 1,
    name: 'demo-plugin',
    displayName: 'Demo Plugin',
    version: '1.0.0',
    description: 'Demo plugin for tests.',
    author: 'Tester',
    icon: 'icon.png',
    category: 'Code',
    exampleQueries: ['Use demo plugin'],
    apps: ['demo.app.json'],
    mcpServers: ['servers.mcp.json'],
    skills: ['skills/demo/SKILL.md'],
    hooks: ['hooks/hooks.json'],
    ...overrides,
  };
}

export const DEFAULT_PACKAGE_JSON = {
  name: 'demo-plugin',
  version: '1.0.0',
  mcode: { schemaVersion: 2, miniApp: './miniapp/miniapp.json' },
};

export function buildPluginZip({
  name = 'demo-plugin',
  version = '1.0.0',
  deflate = false,
  manifest = null,
  manifestOverrides = {},
  packageJson = DEFAULT_PACKAGE_JSON,
  includePackageJson = true,
  remove = [],
  replace = {},
  extraFiles = {},
  extraEntries = [],
} = {}) {
  const files = new Map();
  const manifestDoc = manifest === null ? baseManifest({ name, version, ...manifestOverrides }) : manifest;
  if (manifestDoc !== undefined) files.set('.minimax-plugin/plugin.json', JSON.stringify(manifestDoc, null, 2));
  files.set('icon.png', PNG_BYTES);
  files.set('skills/demo/SKILL.md', '---\nname: demo\ndescription: Demo skill.\n---\n\n# Demo\n');
  files.set(
    'servers.mcp.json',
    JSON.stringify({
      schemaVersion: 1,
      mcpServers: {
        'demo-stdio': { type: 'stdio', command: 'node', args: ['./server.js'] },
        'demo-http': { type: 'streamable-http', url: 'https://mcp.example.test/mcp' },
      },
    }),
  );
  files.set(
    'hooks/hooks.json',
    JSON.stringify({
      hooks: {
        PreToolUse: [
          { matcher: 'bash', hooks: [{ type: 'command', command: 'node "${PLUGIN_ROOT}/hooks/pre-tool.mjs"' }] },
        ],
      },
    }),
  );
  files.set('demo.app.json', JSON.stringify({ schemaVersion: 1, provider: 'demo' }));
  if (includePackageJson && packageJson !== null) {
    files.set('package.json', typeof packageJson === 'string' ? packageJson : JSON.stringify(packageJson, null, 2));
  }
  for (const [filePath, value] of Object.entries(extraFiles)) files.set(filePath, value);
  for (const [filePath, value] of Object.entries(replace)) files.set(filePath, value);
  for (const filePath of remove) files.delete(filePath);
  const entries = [];
  for (const filePath of [...files.keys()].sort()) {
    const value = files.get(filePath);
    entries.push({ name: filePath, data: Buffer.isBuffer(value) ? value : Buffer.from(String(value), 'utf8') });
  }
  entries.push(...extraEntries);
  return buildZip(entries, { deflate });
}
