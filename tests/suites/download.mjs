import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';

import { downloadArchive } from '../../minimax-plugin-marketplace/miniapp/node/lib/packages.mjs';
import { state } from '../fixtures/marketplace-server.mjs';

test('downloadArchive: timeout and scheme enforcement leave no temp files', async () => {
  const { tempRoot, httpBase } = state;
  const dlDir = join(tempRoot, 'dl-unit');
  await assert.rejects(
    downloadArchive(httpBase + '/slow/pkg.zip', join(dlDir, 'slow.zip'), { timeoutMs: 120 }),
    (err) => err.code === 'download-timeout',
  );
  await assert.rejects(
    downloadArchive('file:///C:/nonexistent/x.zip', join(dlDir, 'x.zip')),
    (err) => err.code === 'unsupported-url-scheme',
  );
  await assert.rejects(
    downloadArchive(httpBase + '/missing/pkg.zip', join(dlDir, 'missing.zip')),
    (err) => err.code === 'download-failed',
  );
  assert.deepEqual(await readdir(dlDir), [], 'no partial files left after failed downloads');
});
