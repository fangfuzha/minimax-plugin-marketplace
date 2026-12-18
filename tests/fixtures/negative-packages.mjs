import { ZIP_LIMITS } from '../../minimax-plugin-marketplace/miniapp/node/lib/zip.mjs';
import { buildPluginZip, PNG_BYTES } from '../helpers.mjs';

/**
 * Register the tampered upsert fixture and every hostile package fixture used by
 * inspect/install negative tests. Each pushNeg entry is recorded in negSpecs.
 */
export function registerNegativePackages({ registerNegPackage, negSpecs }) {
  registerNegPackage('tampered-plugin', buildPluginZip({ name: 'tampered-plugin' }), {
    shaOverride: '0'.repeat(64),
    expectStatus: 502,
    expectCode: 'sha256-mismatch',
  });
  const pushNeg = (name, zip, expectStatus, expectCode, options = {}) => {
    negSpecs.push(registerNegPackage(name, zip, { expectStatus, expectCode, ...options }));
  };
  pushNeg(
    'traversal-plugin',
    buildPluginZip({ name: 'traversal-plugin', extraEntries: [{ name: '../evil.txt', data: Buffer.from('evil') }] }),
    400,
    'invalid-entry-path',
  );
  pushNeg(
    'abs-plugin',
    buildPluginZip({ name: 'abs-plugin', extraEntries: [{ name: '/etc/passwd', data: Buffer.from('x') }] }),
    400,
    'invalid-entry-path',
  );
  pushNeg(
    'backslash-plugin',
    buildPluginZip({ name: 'backslash-plugin', extraEntries: [{ name: 'a\\b.txt', data: Buffer.from('x') }] }),
    400,
    'invalid-entry-path',
  );
  pushNeg(
    'symlink-plugin',
    buildPluginZip({
      name: 'symlink-plugin',
      extraEntries: [{ name: 'link.txt', data: Buffer.from('target'), externalAttrs: (0o120777 << 16) >>> 0 }],
    }),
    400,
    'symlink-entry',
  );
  pushNeg(
    'case-dup-plugin',
    buildPluginZip({ name: 'case-dup-plugin', extraEntries: [{ name: 'Icon.png', data: PNG_BYTES }] }),
    400,
    'duplicate-path',
  );
  pushNeg(
    'file-then-dir-plugin',
    buildPluginZip({
      name: 'file-then-dir-plugin',
      extraEntries: [
        { name: 'foo', data: Buffer.from('x') },
        { name: 'foo/', data: Buffer.alloc(0) },
      ],
    }),
    400,
    'duplicate-path',
  );
  pushNeg(
    'file-ancestor-plugin',
    buildPluginZip({
      name: 'file-ancestor-plugin',
      extraEntries: [
        { name: 'foo', data: Buffer.from('x') },
        { name: 'foo/bar.txt', data: Buffer.from('y') },
      ],
    }),
    400,
    'duplicate-path',
  );
  pushNeg(
    'file-ancestor-dir-plugin',
    buildPluginZip({
      name: 'file-ancestor-dir-plugin',
      extraEntries: [
        { name: 'Foo', data: Buffer.from('x') },
        { name: 'foo/bar/', data: Buffer.alloc(0) },
      ],
    }),
    400,
    'duplicate-path',
  );
  pushNeg(
    'dir-then-file-case-plugin',
    buildPluginZip({
      name: 'dir-then-file-case-plugin',
      extraEntries: [
        { name: 'foo/', data: Buffer.alloc(0) },
        { name: 'Foo', data: Buffer.from('x') },
      ],
    }),
    400,
    'duplicate-path',
  );
  pushNeg(
    'oversize-plugin',
    buildPluginZip({
      name: 'oversize-plugin',
      extraEntries: [
        {
          name: 'big.bin',
          data: Buffer.from('x'),
          method: 8,
          rawPayload: Buffer.from([0x03, 0x00]),
          uncompSizeOverride: ZIP_LIMITS.maxFileBytes + 1,
        },
      ],
    }),
    400,
    'file-too-large',
  );
  pushNeg(
    'total-plugin',
    buildPluginZip({
      name: 'total-plugin',
      extraEntries: Array.from({ length: 5 }, (_, i) => ({
        name: 'chunk' + i + '.bin',
        data: Buffer.from('y'),
        method: 8,
        rawPayload: Buffer.from([0x03, 0x00]),
        uncompSizeOverride: 15 * 1024 * 1024,
      })),
    }),
    400,
    'total-too-large',
  );
  pushNeg(
    'entries-plugin',
    buildPluginZip({
      name: 'entries-plugin',
      extraEntries: Array.from({ length: 2049 }, (_, i) => ({ name: 'e/' + i + '.txt', data: Buffer.alloc(0) })),
    }),
    400,
    'entry-limit',
  );
  pushNeg(
    'files-plugin',
    buildPluginZip({
      name: 'files-plugin',
      extraEntries: Array.from({ length: 1025 }, (_, i) => ({ name: 'f/' + i + '.txt', data: Buffer.alloc(0) })),
    }),
    400,
    'file-limit',
  );
  pushNeg(
    'deep-plugin',
    buildPluginZip({
      name: 'deep-plugin',
      extraEntries: [{ name: [...Array(16).fill('d'), 'x.txt'].join('/'), data: Buffer.from('x') }],
    }),
    400,
    'too-deep',
  );
  pushNeg(
    'longseg-plugin',
    buildPluginZip({
      name: 'longseg-plugin',
      extraEntries: [{ name: 'a'.repeat(129) + '.txt', data: Buffer.from('x') }],
    }),
    400,
    'segment-too-long',
  );
  pushNeg(
    'longpath-plugin',
    buildPluginZip({
      name: 'longpath-plugin',
      extraEntries: [{ name: Array(5).fill('p'.repeat(110)).join('/') + '/f.txt', data: Buffer.from('x') }],
    }),
    400,
    'path-too-long',
  );
  pushNeg(
    'reserved-plugin',
    buildPluginZip({ name: 'reserved-plugin', extraEntries: [{ name: 'con.txt', data: Buffer.from('x') }] }),
    400,
    'reserved-name',
  );
  pushNeg(
    'encrypted-plugin',
    buildPluginZip({ name: 'encrypted-plugin', extraEntries: [{ name: 'secret.txt', data: Buffer.from('x'), flags: 0x0001 }] }),
    400,
    'encrypted-archive',
  );
  pushNeg(
    'descriptor-plugin',
    buildPluginZip({ name: 'descriptor-plugin', extraEntries: [{ name: 'dd.txt', data: Buffer.from('x'), flags: 0x0008 }] }),
    400,
    'data-descriptor-unsupported',
  );
  pushNeg(
    'method-plugin',
    buildPluginZip({ name: 'method-plugin', extraEntries: [{ name: 'm.txt', data: Buffer.from('x'), method: 99 }] }),
    400,
    'unsupported-compression',
  );
  pushNeg(
    'zip64-plugin',
    buildPluginZip({
      name: 'zip64-plugin',
      extraEntries: [{ name: 'z.txt', data: Buffer.from('x'), extra: Buffer.from([0x01, 0x00, 0x00, 0x00]) }],
    }),
    400,
    'zip64-unsupported',
  );
  pushNeg(
    'crc-plugin',
    buildPluginZip({
      name: 'crc-plugin',
      extraEntries: [{ name: 'crc.txt', data: Buffer.from('abc'), crcOverride: 0x12345678 }],
    }),
    400,
    'crc-mismatch',
  );
  pushNeg(
    'no-manifest-plugin',
    buildPluginZip({ name: 'no-manifest-plugin', remove: ['.minimax-plugin/plugin.json'] }),
    400,
    'missing-manifest',
  );
  pushNeg(
    'bad-manifest-plugin',
    buildPluginZip({ name: 'bad-manifest-plugin', manifestOverrides: { category: 'Nope' } }),
    400,
    'invalid-manifest',
  );
  pushNeg(
    'bad-json-plugin',
    buildPluginZip({ name: 'bad-json-plugin', replace: { '.minimax-plugin/plugin.json': '{ not json' } }),
    400,
    'invalid-manifest',
  );
  pushNeg(
    'bad-pkg-plugin',
    buildPluginZip({ name: 'bad-pkg-plugin', replace: { 'package.json': '{ not json' } }),
    400,
    'invalid-package-json',
  );
  pushNeg(
    'name-mismatch-plugin',
    buildPluginZip({ name: 'other-name' }),
    400,
    'manifest-name-mismatch',
  );
  pushNeg(
    'icon-missing-plugin',
    buildPluginZip({ name: 'icon-missing-plugin', manifestOverrides: { icon: 'missing.png' } }),
    400,
    'missing-icon',
  );
  pushNeg(
    'icon-type-plugin',
    buildPluginZip({
      name: 'icon-type-plugin',
      manifestOverrides: { icon: 'icon.svg' },
      extraFiles: { 'icon.svg': '<svg/>' },
    }),
    400,
    'invalid-icon',
  );
  pushNeg(
    'no-cap-plugin',
    buildPluginZip({
      name: 'no-cap-plugin',
      includePackageJson: false,
      manifestOverrides: { apps: [], mcpServers: [], skills: [], hooks: [] },
    }),
    400,
    'no-capabilities',
  );
  pushNeg(
    'file-scheme-plugin',
    buildPluginZip({ name: 'file-scheme-plugin' }),
    400,
    'unsupported-url-scheme',
    { downloadUrl: 'file:///C:/nonexistent/x.zip' },
  );
  pushNeg(
    'missing-package-plugin',
    buildPluginZip({ name: 'missing-package-plugin' }),
    502,
    'download-failed',
    { downloadUrl: '../packages/does-not-exist.zip' },
  );
  pushNeg(
    'big-download-plugin',
    buildPluginZip({ name: 'big-download-plugin' }),
    400,
    'download-too-large',
    { downloadUrl: '../toobig/pkg.zip' },
  );
}
