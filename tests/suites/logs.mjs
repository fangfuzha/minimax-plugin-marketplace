import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { LogService, sanitizeUrlForLog } from '../../minimax-plugin-marketplace/miniapp/node/lib/log-service.mjs';
import { api, state } from '../fixtures/marketplace-server.mjs';

test('log service: sanitization, filtering, newest-first order, persistence, retention cap and clear', async () => {
  const tempRoot = await mkdtemp(join(tmpdir(), 'marketplace-logs-unit-'));
  try {
    const filePath = join(tempRoot, 'logs.jsonl');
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
    await assert.rejects(() => readFile(filePath, 'utf8'), /ENOENT/);

    // Retention cap: oldest entries are dropped from memory and file.
    const cappedPath = join(tempRoot, 'capped.jsonl');
    const capped = new LogService({ filePath: cappedPath, maxEntries: 3 });
    for (let i = 1; i <= 5; i += 1) await capped.append('info', 'cap', 'entry-' + i, { index: i });
    assert.equal(capped.count(), 3);
    assert.deepEqual(capped.list().entries.map((entry) => entry.message), ['entry-5', 'entry-4', 'entry-3']);
    const cappedLines = (await readFile(cappedPath, 'utf8')).trim().split('\n');
    assert.equal(cappedLines.length, 3, 'log file is rewritten to the retention cap');
    const cappedReload = new LogService({ filePath: cappedPath, maxEntries: 3 });
    assert.equal(await cappedReload.load(), 3);

    // Oversized existing file is trimmed on load.
    const bigPath = join(tempRoot, 'big.jsonl');
    const lines = [];
    for (let i = 1; i <= 6; i += 1) {
      lines.push(JSON.stringify({ ts: new Date(2026, 0, 1, 0, 0, i).toISOString(), level: 'info', category: 'cap', message: 'old-' + i }));
    }
    await writeFile(bigPath, lines.join('\n') + '\n', 'utf8');
    const trimmed = new LogService({ filePath: bigPath, maxEntries: 2 });
    assert.equal(await trimmed.load(), 2);
    assert.deepEqual(trimmed.list().entries.map((entry) => entry.message), ['old-6', 'old-5']);
    assert.equal((await readFile(bigPath, 'utf8')).trim().split('\n').length, 2);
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

  const limited = await api('GET', '/api/logs?limit=2');
  assert.equal(limited.status, 200);
  assert.ok(limited.body.entries.length <= 2);
  assert.equal(limited.body.total, base.body.total, 'total ignores limit');

  for (const query of ['?limit=0', '?limit=501', '?limit=abc', '?level=debug', '?category=' + 'x'.repeat(65)]) {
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
  assert.equal(started.meta.version, '1.30.0');

  const cleared = await api('POST', '/api/logs/clear');
  assert.equal(cleared.status, 200, JSON.stringify(cleared.body));
  assert.equal(cleared.body.ok, true);
  assert.ok(Number.isInteger(cleared.body.cleared) && cleared.body.cleared >= 1, 'cleared counts entries removed before the audit entry');
  assert.deepEqual(Object.keys(cleared.body).sort(), ['cleared', 'ok']);

  const afterClear = await api('GET', '/api/logs?limit=10');
  assert.equal(afterClear.status, 200);
  assert.equal(afterClear.body.total, 1, 'clear leaves exactly one audit entry');
  assert.equal(afterClear.body.entries.length, 1);
  const audit = afterClear.body.entries[0];
  assert.equal(audit.level, 'info');
  assert.equal(audit.category, 'logs');
  assert.equal(audit.message, 'logs cleared');
  assert.equal(audit.meta.cleared, cleared.body.cleared);
  const fileText = await readFile(join(state.dataDir, 'logs.jsonl'), 'utf8');
  const lines = fileText.trim().split('\n');
  assert.equal(lines.length, 1);
  assert.equal(JSON.parse(lines[0]).message, 'logs cleared');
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
  const fileText = await readFile(join(state.dataDir, 'logs.jsonl'), 'utf8');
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
