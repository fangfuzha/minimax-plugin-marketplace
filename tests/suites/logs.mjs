import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { LogService, logErrorReason, sanitizeUrlForLog } from '../../minimax-plugin-marketplace/miniapp/node/lib/log-service.mjs';
import { MarketplaceError } from '../../minimax-plugin-marketplace/miniapp/node/lib/errors.mjs';
import { api, state } from '../fixtures/marketplace-server.mjs';
import { VERSION } from '../../minimax-plugin-marketplace/miniapp/node/lib/routes/health.mjs';

test('log service: sanitization, filtering, newest-first order, persistence, rotation and clear', async () => {
  const tempRoot = await mkdtemp(join(tmpdir(), 'marketplace-logs-unit-'));
  try {
    const filePath = join(tempRoot, 'logs', 'logs.jsonl');
    const service = new LogService({ dataDir: tempRoot });
    await service.load();
    assert.equal(service.count(), 0);
    assert.deepEqual(service.list(), { entries: [], total: 0 });

    const first = await service.append('info', 'app', 'first event', { count: 1 });
    await service.append('warn', 'source', 'second event', { sourceId: 'abc' });
    await service.append('error', 'request', 'third event', { status: 500 });
    assert.equal(service.count(), 3);
    assert.equal(first.level, 'info');
    assert.equal(typeof first.ts, 'string');
    assert.ok(!Number.isNaN(Date.parse(first.ts)), 'timestamp is ISO parsable');

    // Newest first; total counts matched entries before limit.
    const listed = service.list();
    assert.deepEqual(listed.entries.map((entry) => entry.message), ['third event', 'second event', 'first event']);
    assert.equal(listed.total, 3);
    const limited = service.list({ limit: 2 });
    assert.equal(limited.entries.length, 2);
    assert.equal(limited.total, 3);
    assert.deepEqual(limited.entries.map((entry) => entry.message), ['third event', 'second event']);
    // Invalid limits fall back to defaults, oversized limits clamp to 500.
    assert.equal(service.list({ limit: 0 }).entries.length, 3);
    assert.equal(service.list({ limit: 9999 }).entries.length, 3);
    const filteredLevel = service.list({ level: 'warn' });
    assert.equal(filteredLevel.total, 1);
    assert.equal(filteredLevel.entries[0].message, 'second event');
    const filteredCategory = service.list({ category: 'request' });
    assert.equal(filteredCategory.total, 1);
    assert.equal(filteredCategory.entries[0].level, 'error');
    assert.equal(service.list({ q: 'FIRST' }).total, 1);
    assert.equal(service.list({ level: 'debug' }).total, 3, 'unknown level ignored by service');

    // q also searches meta keys and stringified values, case-insensitively.
    assert.equal(service.list({ q: 'sourceid' }).total, 1, 'meta keys are searchable');
    assert.equal(service.list({ q: 'sourceid' }).entries[0].message, 'second event');
    assert.equal(service.list({ q: 'ABC' }).total, 1, 'meta values match case-insensitively');
    assert.equal(service.list({ q: '500' }).total, 1, 'numeric meta values are searchable');
    assert.equal(service.list({ q: 'event', level: 'warn' }).total, 1, 'q combines with level');
    assert.equal(service.list({ q: 'event', category: 'request' }).total, 1, 'q combines with category');

    // offset slices the filtered newest-first list; total ignores limit/offset.
    assert.deepEqual(service.list({ offset: 1 }).entries.map((entry) => entry.message), ['second event', 'first event']);
    assert.deepEqual(service.list({ offset: 1, limit: 1 }).entries.map((entry) => entry.message), ['second event']);
    assert.equal(service.list({ offset: 1, limit: 1 }).total, 3);
    assert.deepEqual(service.list({ offset: 5 }).entries, []);
    assert.equal(service.list({ offset: 5 }).total, 3, 'offset does not change total');
    assert.equal(service.list({ offset: -1 }).entries.length, 3, 'negative offset falls back to 0');
    assert.equal(service.list({ offset: 1.5 }).entries.length, 3, 'non-integer offset falls back to 0');

    // summary covers the whole store and ignores list filters.
    assert.deepEqual(service.summary(), {
      storeTotal: 3,
      categories: [
        { name: 'app', count: 1 },
        { name: 'request', count: 1 },
        { name: 'source', count: 1 },
      ],
    });
    assert.equal(service.list({ level: 'warn' }).entries.length, 1);
    assert.equal(service.summary().storeTotal, 3, 'summary is unaffected by list filters');

    // Secrets never land in messages or meta.
    const secret = 'ghp_' + 'supersecretvalue1234567890';
    const sanitized = await service.append('warn', 'settings', 'token=' + secret + ' Authorization: Bearer abc.def.ghi', {
      githubToken: secret,
      Authorization: 'Bearer abc.def.ghi',
      nested: { githubToken: secret, safe: 'visible' },
      fields: ['githubToken'],
    });
    assert.equal(JSON.stringify(sanitized).includes(secret), false, 'secret redacted from entry');
    assert.equal(JSON.stringify(sanitized).includes('abc.def.ghi'), false, 'bearer value redacted');
    assert.equal(sanitized.meta.fields[0], 'githubToken', 'field names are allowed');
    assert.equal(sanitized.meta.nested.safe, 'visible');
    assert.equal(sanitizeUrlForLog('https://user:pass@example.test/repo/index.json?token=abc#frag'), 'https://example.test/repo/index.json');
    assert.equal(sanitizeUrlForLog('not a url'), '');

    // logErrorReason strips URL credentials/query/hash and redacts secrets, capped at 300 chars.
    const reasonSecret = 'ghp_' + 'reasonsecretvalue1234567890';
    const reason = logErrorReason(new Error('fetch https://user:pass@example.test/x?token=' + reasonSecret + '#frag failed token=' + reasonSecret + ' Bearer abc.def.ghi'));
    assert.ok(reason.length <= 300);
    assert.ok(reason.includes('https://example.test/x'), reason);
    for (const leaked of [reasonSecret, 'user:pass', 'abc.def.ghi', '?token=', '#frag']) {
      assert.equal(reason.includes(leaked), false, 'reason omits ' + leaked);
    }
    const pat = 'github_pat_' + 'abcdefghijklmnopqrstuvwxyz0123456789';
    assert.equal(logErrorReason('bad ' + pat).includes(pat), false, 'github_pat_ is redacted');
    assert.equal(logErrorReason(new MarketplaceError('demo-code', 'boom')), 'boom');
    assert.equal(logErrorReason(null), '');
    assert.equal(logErrorReason(undefined), '');
    assert.equal(logErrorReason('plain string'), 'plain string');
    assert.equal(logErrorReason(new Error('x'.repeat(400))).length, 300, 'reason is capped at 300 chars');

    // Persisted JSON Lines survive a restart.
    const raw = await readFile(filePath, 'utf8');
    assert.equal(raw.trim().split('\n').length, 4);
    assert.equal(raw.includes(secret), false, 'persisted file never contains raw secret');
    const reloaded = new LogService({ dataDir: tempRoot });
    assert.equal(await reloaded.load(), 4);
    assert.deepEqual(reloaded.list({ limit: 1 }).entries[0].message, sanitized.message);

    // Corrupt lines are skipped on load.
    await writeFile(filePath, raw + '{ broken json\n', 'utf8');
    const tolerant = new LogService({ dataDir: tempRoot });
    assert.equal(await tolerant.load(), 4);

    // Clear removes entries and the file; returns cleared count.
    const cleared = await service.clear();
    assert.equal(cleared, 4);
    assert.equal(service.count(), 0);
    assert.deepEqual(service.list().entries, []);
    assert.deepEqual(service.summary(), { storeTotal: 0, categories: [] });
    await assert.rejects(() => readFile(filePath, 'utf8'), /ENOENT/);

    // Byte-based rotation: the active file rolls into numbered archives and the
    // directory-wide cap drops the oldest archive instead of rewriting files.
    const rotatedDir = join(tempRoot, 'rotated');
    const cappedPath = join(rotatedDir, 'capped.jsonl');
    const maxFileBytes = 320;
    const maxTotalBytes = 900;
    const capped = new LogService({ filePath: cappedPath, maxFileBytes, maxTotalBytes });
    for (let i = 1; i <= 24; i += 1) await capped.append('info', 'cap', 'entry-' + i, { index: i });
    const managedNames = (await readdir(rotatedDir)).filter(
      (name) => name === 'capped.jsonl' || /^capped-\d{6}\.jsonl$/.test(name),
    );
    assert.ok(managedNames.includes('capped.jsonl'), 'active file exists');
    const archiveNames = managedNames.filter((name) => name !== 'capped.jsonl').sort();
    assert.ok(archiveNames.length >= 1, 'rotation produced at least one archive');
    const archiveSeqs = archiveNames.map((name) => Number(name.slice('capped-'.length, -'.jsonl'.length)));
    assert.ok(archiveSeqs.every((seq, i) => i === 0 || seq === archiveSeqs[i - 1] + 1), 'remaining archives are contiguous');
    let totalBytes = 0;
    for (const name of managedNames) totalBytes += Buffer.byteLength(await readFile(join(rotatedDir, name), 'utf8'), 'utf8');
    assert.ok(totalBytes <= maxTotalBytes, 'log directory stays within the total byte cap: ' + totalBytes);
    assert.equal(capped.list({ limit: 500 }).total, capped.count(), 'list total matches count');
    assert.equal(capped.list({ limit: 500 }).entries.length, capped.count());
    assert.equal(capped.list({ limit: 500 }).entries[0].message, 'entry-24', 'newest entry is kept');
    assert.notEqual(
      capped.list({ limit: 500 }).entries[capped.count() - 1].message,
      'entry-1',
      'oldest entries are trimmed by the total cap',
    );

    // Archives are never rewritten: appends only touch the active file.
    const rotateOnlyPath = join(tempRoot, 'rotate-only', 'r.jsonl');
    const rotateOnly = new LogService({ filePath: rotateOnlyPath, maxFileBytes: 200, maxTotalBytes: 10000 });
    for (let i = 1; i <= 8; i += 1) await rotateOnly.append('info', 'cap', 'keep-' + i);
    const rotateArchives = (await readdir(join(tempRoot, 'rotate-only')))
      .filter((name) => /^r-\d{6}\.jsonl$/.test(name))
      .sort();
    assert.ok(rotateArchives.length >= 1, 'small file cap rotates');
    const stableArchive = rotateArchives[0];
    const archiveBefore = await readFile(join(tempRoot, 'rotate-only', stableArchive), 'utf8');
    await rotateOnly.append('info', 'cap', 'keep-9');
    assert.equal(
      await readFile(join(tempRoot, 'rotate-only', stableArchive), 'utf8'),
      archiveBefore,
      'existing archive content is unchanged after append',
    );

    // Reload restores the same entries from active + archives, in order.
    const cappedReload = new LogService({ filePath: cappedPath, maxFileBytes, maxTotalBytes });
    assert.equal(await cappedReload.load(), capped.count());
    assert.deepEqual(cappedReload.list({ limit: 500 }).entries, capped.list({ limit: 500 }).entries);

    // Clear removes every managed file; appending recreates the active file.
    const countBeforeClear = capped.count();
    assert.equal(await capped.clear(), countBeforeClear);
    assert.equal(capped.count(), 0);
    assert.deepEqual(
      (await readdir(rotatedDir)).filter((name) => name === 'capped.jsonl' || /^capped-\d{6}\.jsonl$/.test(name)),
      [],
    );
    await capped.append('warn', 'cap', 'after-clear');
    assert.equal(capped.count(), 1);
    assert.equal(existsSync(cappedPath), true, 'append recreates the active file after clear');

    // clear({ sweep }) runs inside the queued task: a sweep runs before appends queued during clear.
    const sweepPath = join(tempRoot, 'sweep', 'sweep.jsonl');
    const sweepSvc = new LogService({ filePath: sweepPath });
    await sweepSvc.append('info', 'sweep', 'before-clear');
    let sweepRan = false;
    const clearing = sweepSvc.clear({
      sweep: async () => {
        sweepRan = true;
        await new Promise((resolveDelay) => setTimeout(resolveDelay, 10));
      },
    });
    const appending = sweepSvc.append('info', 'sweep', 'after-clear');
    assert.equal(await clearing, 1);
    await appending;
    assert.equal(sweepRan, true, 'sweep callback ran');
    assert.equal(sweepSvc.count(), 1);
    const sweepLines = (await readFile(sweepPath, 'utf8')).trim().split('\n');
    assert.equal(sweepLines.length, 1, 'the append queued during clear survives the sweep');
    assert.equal(JSON.parse(sweepLines[0]).message, 'after-clear');

    // A throwing sweep rejects clear, but the queue keeps working afterwards.
    await assert.rejects(
      () =>
        sweepSvc.clear({
          sweep: async () => {
            throw new Error('sweep-boom');
          },
        }),
      /sweep-boom/,
    );
    await sweepSvc.append('info', 'sweep', 'after-failed-sweep');
    assert.equal(sweepSvc.count(), 1);
    assert.equal(JSON.parse((await readFile(sweepPath, 'utf8')).trim()).message, 'after-failed-sweep');

    // Oversized existing active file is trimmed on load (the only rewrite path).
    const bigDir = join(tempRoot, 'big');
    await mkdir(bigDir, { recursive: true });
    const bigPath = join(bigDir, 'big.jsonl');
    const lines = [];
    for (let i = 1; i <= 6; i += 1) {
      lines.push(JSON.stringify({ ts: new Date(2026, 0, 1, 0, 0, i).toISOString(), level: 'info', category: 'cap', message: 'old-' + i }));
    }
    await writeFile(bigPath, lines.join('\n') + '\n', 'utf8');
    const trimmed = new LogService({ filePath: bigPath, maxTotalBytes: 200 });
    assert.equal(await trimmed.load(), 2);
    assert.deepEqual(trimmed.list().entries.map((entry) => entry.message), ['old-6', 'old-5']);
    assert.equal((await readFile(bigPath, 'utf8')).trim().split('\n').length, 2, 'oversized file is rewritten to the byte cap on load');

    // Legacy <dataDir>/logs.jsonl is migrated into <dataDir>/logs/ once.
    const migrateRoot = join(tempRoot, 'migrate');
    await mkdir(migrateRoot, { recursive: true });
    const legacyLines = [1, 2].map((i) =>
      JSON.stringify({ ts: new Date(2026, 0, 2, 0, 0, i).toISOString(), level: 'info', category: 'app', message: 'legacy-' + i }),
    );
    await writeFile(join(migrateRoot, 'logs.jsonl'), legacyLines.join('\n') + '\n', 'utf8');
    const migrated = new LogService({ dataDir: migrateRoot });
    assert.equal(await migrated.load(), 2);
    assert.deepEqual(migrated.list().entries.map((entry) => entry.message), ['legacy-2', 'legacy-1']);
    assert.equal(existsSync(join(migrateRoot, 'logs.jsonl')), false, 'legacy file is moved out of the data root');
    assert.equal(existsSync(join(migrateRoot, 'logs', 'logs.jsonl')), true, 'legacy entries live in the logs directory');
    assert.equal(await new LogService({ dataDir: migrateRoot }).load(), 2, 'migrated entries are read once from the new location');
    assert.equal(await new LogService({ dataDir: join(tempRoot, 'empty-data') }).load(), 0, 'missing log directory loads as empty');
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test('logs API: query validation, filtering and clear audit entry', async () => {
  const base = await api('GET', '/api/logs');
  assert.equal(base.status, 200, JSON.stringify(base.body));
  assert.equal(base.body.ok, true);
  assert.ok(Array.isArray(base.body.entries));
  assert.equal(typeof base.body.total, 'number');
  assert.ok(base.body.entries.length <= 200, 'default limit is 200');
  for (let i = 0; i + 1 < base.body.entries.length; i += 1) {
    assert.ok(base.body.entries[i].ts >= base.body.entries[i + 1].ts, 'entries are newest first');
  }
  for (const entry of base.body.entries) {
    assert.ok(['info', 'warn', 'error'].includes(entry.level));
    assert.equal(typeof entry.ts, 'string');
    assert.equal(typeof entry.category, 'string');
    assert.equal(typeof entry.message, 'string');
  }

  assert.equal(base.body.storeTotal, base.body.total, 'unfiltered storeTotal equals total');
  assert.ok(Array.isArray(base.body.categories));
  for (const item of base.body.categories) {
    assert.equal(typeof item.name, 'string');
    assert.ok(Number.isInteger(item.count) && item.count > 0);
  }
  for (let i = 0; i + 1 < base.body.categories.length; i += 1) {
    assert.ok(base.body.categories[i].name < base.body.categories[i + 1].name, 'categories are sorted by name');
  }
  assert.equal(base.body.categories.reduce((sum, item) => sum + item.count, 0), base.body.storeTotal);

  const limited = await api('GET', '/api/logs?limit=2');
  assert.equal(limited.status, 200);
  assert.ok(limited.body.entries.length <= 2);
  assert.equal(limited.body.total, base.body.total, 'total ignores limit');
  assert.equal(limited.body.storeTotal, base.body.storeTotal, 'storeTotal ignores limit');

  // q searches message/category/meta keys and values, case-insensitively.
  const searched = await api('GET', '/api/logs?q=STARTED');
  assert.equal(searched.status, 200);
  assert.ok(searched.body.entries.some((entry) => entry.message === 'started'), 'q is case-insensitive');
  assert.equal(searched.body.entries.length, Math.min(200, searched.body.total), 'default limit is 200');
  const metaSearched = await api('GET', `/api/logs?q=${VERSION}`);
  assert.ok(metaSearched.body.entries.some((entry) => entry.message === 'started'), 'q matches meta values');
  const metaKeySearched = await api('GET', '/api/logs?q=version');
  assert.ok(metaKeySearched.body.entries.some((entry) => entry.message === 'started'), 'q matches meta keys');
  const blankQuery = await api('GET', '/api/logs?q=%20');
  assert.equal(blankQuery.status, 200);
  assert.equal(blankQuery.body.total, base.body.total, 'blank q is ignored');

  // offset paginates the filtered newest-first list.
  const allLogs = await api('GET', '/api/logs?limit=500');
  const page = await api('GET', '/api/logs?limit=2&offset=1');
  assert.equal(page.status, 200);
  assert.equal(page.body.total, allLogs.body.total, 'total ignores offset');
  assert.equal(page.body.storeTotal, allLogs.body.storeTotal);
  assert.deepEqual(page.body.entries, allLogs.body.entries.slice(1, 3));
  const emptyOffset = await api('GET', '/api/logs?offset=');
  assert.equal(emptyOffset.status, 200);
  assert.equal(emptyOffset.body.entries.length, Math.min(200, emptyOffset.body.total), 'empty offset means 0');
  const beyond = await api('GET', '/api/logs?offset=100000');
  assert.equal(beyond.status, 200);
  assert.deepEqual(beyond.body.entries, []);
  assert.equal(beyond.body.total, allLogs.body.total, 'offset beyond total still reports total');

  for (const query of ['?limit=0', '?limit=501', '?limit=abc', '?level=debug', '?category=' + 'x'.repeat(65), '?offset=-1', '?offset=abc', '?offset=100001', '?q=' + 'x'.repeat(129)]) {
    const bad = await api('GET', '/api/logs' + query);
    assert.equal(bad.status, 400, 'invalid query rejected: ' + query);
    assert.equal(bad.body.ok, false);
    assert.equal(bad.body.error.code, 'invalid-log-query');
  }

  const infoOnly = await api('GET', '/api/logs?level=info&limit=500');
  assert.equal(infoOnly.status, 200);
  assert.ok(infoOnly.body.entries.length > 0);
  assert.ok(infoOnly.body.entries.every((entry) => entry.level === 'info'));

  const appLogs = await api('GET', '/api/logs?category=app&limit=50');
  assert.equal(appLogs.status, 200);
  const started = appLogs.body.entries.find((entry) => entry.message === 'started');
  assert.ok(started, 'server start is logged');
  assert.equal(started.level, 'info');
  const manifest = JSON.parse(await readFile(join(state.packageRoot, '.minimax-plugin', 'plugin.json'), 'utf8'));
  assert.equal(started.meta.version, manifest.version);

  const cleared = await api('POST', '/api/logs/clear');
  assert.equal(cleared.status, 200, JSON.stringify(cleared.body));
  assert.equal(cleared.body.ok, true);
  assert.ok(Number.isInteger(cleared.body.cleared) && cleared.body.cleared >= 1, 'cleared counts entries removed before the audit entry');
  assert.deepEqual(Object.keys(cleared.body).sort(), ['cleared', 'ok']);

  const afterClear = await api('GET', '/api/logs?limit=10');
  assert.equal(afterClear.status, 200);
  assert.equal(afterClear.body.total, 1, 'clear leaves exactly one audit entry');
  assert.equal(afterClear.body.entries.length, 1);
  assert.equal(afterClear.body.storeTotal, 1, 'storeTotal counts the audit entry');
  assert.deepEqual(afterClear.body.categories, [{ name: 'logs', count: 1 }]);
  const clearedSearch = await api('GET', '/api/logs?q=CLEARED');
  assert.equal(clearedSearch.body.total, 1, 'q finds the audit entry');
  const audit = afterClear.body.entries[0];
  assert.equal(audit.level, 'info');
  assert.equal(audit.category, 'logs');
  assert.equal(audit.message, 'logs cleared');
  assert.equal(audit.meta.cleared, cleared.body.cleared);
  const fileText = await readFile(join(state.dataDir, 'logs', 'logs.jsonl'), 'utf8');
  const lines = fileText.trim().split('\n');
  assert.equal(lines.length, 1);
  assert.equal(JSON.parse(lines[0]).message, 'logs cleared');

  // Storage clear for the logs target goes through LogService: memory and managed files are
  // cleared together and a single audit entry is written back afterwards.
  const storageClear = await api('POST', '/api/storage/clear', { target: 'logs' });
  assert.equal(storageClear.status, 200, JSON.stringify(storageClear.body));
  assert.equal(storageClear.body.ok, true);
  assert.equal(storageClear.body.target, 'logs');
  assert.ok(storageClear.body.removedFiles >= 1, 'the active log file is counted before clearing');
  assert.ok(storageClear.body.freedBytes > 0, 'the log bytes are reported as freed');
  const afterStorageClear = await api('GET', '/api/logs?limit=10');
  assert.equal(afterStorageClear.status, 200);
  assert.equal(afterStorageClear.body.total, 1, 'storage clear leaves exactly one audit entry');
  assert.equal(afterStorageClear.body.storeTotal, 1);
  const storageAudit = afterStorageClear.body.entries[0];
  assert.equal(storageAudit.level, 'info');
  assert.equal(storageAudit.category, 'storage');
  assert.equal(storageAudit.message, 'storage cleared');
  assert.equal(storageAudit.meta.target, 'logs');
  assert.equal(storageAudit.meta.removedFiles, storageClear.body.removedFiles);
  assert.equal(storageAudit.meta.freedBytes, storageClear.body.freedBytes);
  const storageFileLines = (await readFile(join(state.dataDir, 'logs', 'logs.jsonl'), 'utf8')).trim().split('\n');
  assert.equal(storageFileLines.length, 1, 'only the audit entry is persisted');
  assert.equal(JSON.parse(storageFileLines[0]).message, 'storage cleared');
  assert.deepEqual(await readdir(join(state.dataDir, 'logs')), ['logs.jsonl'], 'no stale archives remain');
});

test('logs API: sensitive settings values never reach log responses or logs.jsonl', async () => {
  const token = 'ghp_' + 'logs_secret_value_9876543210';
  const badProxy = 'https://user:pass-logs-secret@proxy.example.test/';
  const saved = await api('POST', '/api/settings', { githubToken: token });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(JSON.stringify(saved.body).includes(token), false, 'settings response never echoes token');

  const invalid = await api('POST', '/api/settings', { githubProxyUrls: [badProxy] });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.body.error.code, 'invalid-github-proxy');

  const settingsLogs = await api('GET', '/api/logs?category=settings&limit=20');
  assert.equal(settingsLogs.status, 200);
  const savedEntry = settingsLogs.body.entries.find((entry) => entry.message === 'settings saved');
  assert.ok(savedEntry, 'settings save is logged');
  assert.deepEqual(savedEntry.meta.fields, ['githubToken'], 'only changed field names are logged');
  const failedEntry = settingsLogs.body.entries.find((entry) => entry.message === 'settings save failed');
  assert.ok(failedEntry, 'settings save failure is logged');
  assert.equal(failedEntry.meta.code, 'invalid-github-proxy');
  const settingsJson = JSON.stringify(settingsLogs.body);
  assert.equal(settingsJson.includes(token), false, 'token value absent from log API');
  assert.equal(settingsJson.includes('pass-logs-secret'), false, 'invalid proxy credentials absent from log API');
  assert.equal(/Authorization/i.test(settingsJson), false, 'authorization header absent from log API');

  // A clear token change is recorded by field name only.
  const cleared = await api('POST', '/api/settings', { githubTokenClear: true });
  assert.equal(cleared.status, 200);
  const afterClearLogs = await api('GET', '/api/logs?category=settings&limit=20');
  const clearEntry = afterClearLogs.body.entries.find(
    (entry) => entry.message === 'settings saved' && Array.isArray(entry.meta.fields) && entry.meta.fields.includes('githubTokenClear'),
  );
  assert.ok(clearEntry, 'token clear logged as field name');

  const allLogs = await api('GET', '/api/logs?limit=500');
  assert.equal(JSON.stringify(allLogs.body).includes(token), false, 'token value absent from full log API');
  const fileText = await readFile(join(state.dataDir, 'logs', 'logs.jsonl'), 'utf8');
  assert.equal(fileText.includes(token), false, 'token value absent from logs.jsonl');
  assert.equal(fileText.includes('pass-logs-secret'), false, 'proxy credentials absent from logs.jsonl');
  assert.equal(/Authorization/i.test(fileText), false, 'authorization header absent from logs.jsonl');

  // Representative write operations are recorded with safe metadata.
  const missingInspect = await api('POST', '/api/package/inspect', { sourceId: 'missing-source', name: 'demo-plugin' });
  assert.equal(missingInspect.status, 404);
  assert.equal(missingInspect.body.error.code, 'source-not-found');
  const inspectLogs = await api('GET', '/api/logs?category=package&limit=20');
  const inspectFailed = inspectLogs.body.entries.find((entry) => entry.message === 'package inspect failed');
  assert.ok(inspectFailed, 'package inspect failure is logged');
  assert.equal(inspectFailed.meta.code, 'source-not-found');
  assert.equal(typeof inspectFailed.meta.reason, 'string', 'failure reason is logged');
  assert.ok(inspectFailed.meta.reason.length > 0);
  assert.equal(inspectFailed.meta.reason.includes(token), false, 'reason never leaks the token');
  assert.equal(/Authorization/i.test(JSON.stringify(inspectFailed.meta)), false, 'reason never leaks authorization');

  const clearTmp = await api('POST', '/api/storage/clear', { target: 'tmp' });
  assert.equal(clearTmp.status, 200, JSON.stringify(clearTmp.body));
  const clearData = await api('POST', '/api/storage/clear', { target: 'data' });
  assert.equal(clearData.status, 400);
  assert.equal(clearData.body.error.code, 'storage-target-not-clearable');
  const storageLogs = await api('GET', '/api/logs?category=storage&limit=20');
  const storageCleared = storageLogs.body.entries.find((entry) => entry.message === 'storage cleared');
  assert.ok(storageCleared, 'storage clear is logged');
  assert.equal(storageCleared.meta.target, 'tmp');
  assert.equal(typeof storageCleared.meta.removedFiles, 'number');
  const storageFailed = storageLogs.body.entries.find(
    (entry) => entry.message === 'storage clear failed' && entry.meta && entry.meta.code === 'storage-target-not-clearable',
  );
  assert.ok(storageFailed, 'storage clear failure is logged with code');

  const sync = await api('POST', '/api/sync');
  assert.equal(sync.status, 200, JSON.stringify(sync.body));
  const syncLogs = await api('GET', '/api/logs?category=sync&limit=50');
  assert.ok(syncLogs.body.entries.some((entry) => entry.message === 'sync started' && entry.meta.triggeredBy === 'manual'));
  const completed = syncLogs.body.entries.find((entry) => entry.message === 'sync completed' && entry.meta.triggeredBy === 'manual');
  assert.ok(completed, 'sync completion is logged');
  assert.equal(typeof completed.meta.sourcesRefreshed, 'number');
  assert.equal(typeof completed.meta.updatedPlugins, 'number');
  assert.equal(typeof completed.meta.errors, 'number');
});
