import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { state } from '../fixtures/marketplace-server.mjs';

async function copyJsTree(srcDir, destDir) {
  await mkdir(destDir, { recursive: true });
  const entries = await readdir(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    const src = join(srcDir, entry.name);
    if (entry.isDirectory()) await copyJsTree(src, join(destDir, entry.name));
    else if (entry.name.endsWith('.js')) {
      const text = (await readFile(src, 'utf8')).replace(/(from\s+['"])(\.\.?\/[^'"]+)\.js(['"])/g, '$1$2.mjs$3');
      await writeFile(join(destDir, entry.name.slice(0, -3) + '.mjs'), text, 'utf8');
    }
  }
}
function tick() { return new Promise((resolve) => setTimeout(resolve, 5)); }
function jsonResponse(status, payload) {
  return Promise.resolve({ ok: status >= 200 && status < 300, status, async text() { return JSON.stringify(payload); } });
}
function makeElement(id) {
  return {
    id: id || '', hidden: false, disabled: false, tabIndex: 0, value: '', textContent: '', className: '', innerHTML: '',
    style: {}, dataset: {}, attrs: Object.create(null),
    setAttribute(key, value) { this.attrs[key] = String(value); },
    getAttribute(key) { return Object.prototype.hasOwnProperty.call(this.attrs, key) ? this.attrs[key] : null; },
    removeAttribute(key) { delete this.attrs[key]; },
    hasAttribute(key) { return Object.prototype.hasOwnProperty.call(this.attrs, key); },
    addEventListener() {},
    querySelector() { return null; },
    querySelectorAll() { return []; },
    closest() { return null; },
    focus() { if (globalThis.document) globalThis.document.activeElement = this; },
    contains() { return false; },
    getClientRects() { return [{ width: 10, height: 10 }]; },
    getBoundingClientRect() { return { left: 0, top: 0, width: 100, height: 40 }; }
  };
}

test('client backups and pending actions: render, protected rows, restore/delete confirms and dismiss banner', async () => {
  const { packageRoot } = state;
  const tempRoot = await mkdtemp(join(tmpdir(), 'mcode-backups-'));
  const prevFetch = globalThis.fetch;
  const prevDocument = globalThis.document;
  const prevLocalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  try {
    await copyJsTree(join(packageRoot, 'miniapp', 'client', 'js'), join(tempRoot, 'js'));
    const stateModule = await import(pathToFileURL(join(tempRoot, 'js', 'state.mjs')).href);
    const backups = await import(pathToFileURL(join(tempRoot, 'js', 'views', 'backups.mjs')).href);
    const installed = await import(pathToFileURL(join(tempRoot, 'js', 'views', 'installed.mjs')).href);
    const dialogs = await import(pathToFileURL(join(tempRoot, 'js', 'dialogs.mjs')).href);
    const { data, ui, env, hooks } = stateModule;
    env.currentLang = 'zh';
    env.langMode = 'zh';

    const elements = new Map();
    globalThis.document = {
      activeElement: null,
      getElementById(id) {
        if (!elements.has(id)) elements.set(id, makeElement(id));
        return elements.get(id);
      },
      querySelector() { return null; },
      querySelectorAll() { return []; },
      contains(node) { return node !== null && node !== undefined; },
      documentElement: { lang: '', dataset: {}, style: { setProperty() {}, removeProperty() {}, getPropertyValue() { return ''; } } },
      title: '',
      body: { classList: { add() {}, remove() {} } }
    };
    const storage = new Map();
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      writable: true,
      value: {
        getItem(key) { return storage.has(key) ? storage.get(key) : null; },
        setItem(key, value) { storage.set(key, String(value)); },
        removeItem(key) { storage.delete(key); }
      }
    });

    const requests = [];
    const backupItems = [
      { pluginId: 'one', name: 'one', displayName: 'One Plugin', backupId: 'b1', version: '1.0.0', versionKnown: true, reason: 'update', createdAt: '2026-01-01T00:00:00Z', fileCount: 3, path: 'C:/data/backups/one/b1', managed: true, protected: false },
      { pluginId: 'one', name: 'one', displayName: 'One Plugin', backupId: 'b2', version: null, versionKnown: false, reason: 'uninstall', createdAt: '2026-01-02T00:00:00Z', fileCount: 4, path: 'C:/data/backups/one/b2', managed: true, protected: true },
      { pluginId: 'two', name: 'two', displayName: 'Two Plugin', backupId: 'b3', version: '2.0.0', versionKnown: true, reason: 'mystery', createdAt: '2026-01-03T00:00:00Z', fileCount: 1, path: 'C:/data/backups/two/b3', managed: false, protected: false }
    ];
    globalThis.fetch = function (url, init) {
      const method = init && init.method ? init.method : 'GET';
      requests.push({ url, method, body: init && init.body ? JSON.parse(init.body) : undefined });
      if (url === '/api/backups' && method === 'GET') return jsonResponse(200, { ok: true, backups: backupItems });
      if (url === '/api/rollback' && method === 'POST') return jsonResponse(200, { ok: true, name: 'one', restored: true, backupId: 'b1', restoredVersion: '1.0.0', safetyBackupId: 'b9' });
      if (url === '/api/backups/one/b1' && method === 'DELETE') return jsonResponse(200, { ok: true });
      if (url === '/api/installed') return jsonResponse(200, { ok: true, items: [], pendingActions: [] });
      if (url.indexOf('/api/catalog') === 0) return jsonResponse(200, { ok: true, items: [] });
      if (url === '/api/pending-actions/dismiss') return jsonResponse(200, { ok: true });
      if (url === '/api/settings') return jsonResponse(200, { ok: true, settings: { maxBackupsPerPlugin: 5 }, sync: null });
      return jsonResponse(404, { ok: false, error: { code: 'not-found', message: 'not found' } });
    };

    const listEl = globalThis.document.getElementById('backups-list');
    const stateEl = globalThis.document.getElementById('backups-state');
    const summaryEl = globalThis.document.getElementById('backups-summary');
    const dialogEl = globalThis.document.getElementById('confirm-dialog');
    const pendingEl = globalThis.document.getElementById('installed-pending');

    await backups.loadBackups();
    assert.equal(summaryEl.textContent, '共 3 个备份');
    assert.equal(listEl.hidden, false);
    assert.ok(listEl.innerHTML.includes('One Plugin') && listEl.innerHTML.includes('更新前备份'), 'row shows name and localised reason');
    assert.ok(listEl.innerHTML.includes('版本未知') && listEl.innerHTML.includes('自动备份'), 'unknown version and reason fall back');
    assert.ok(listEl.innerHTML.includes('受保护') && listEl.innerHTML.includes('归属未核实'), 'badges render for protected and unmanaged rows');
    const restoreB1 = /data-action="backup-restore-request"[^>]*data-backup-id="b1"[^>]*>/.exec(listEl.innerHTML);
    assert.ok(restoreB1 && !restoreB1[0].includes('disabled'), 'managed unprotected backup can be restored');
    const restoreB2 = /data-action="backup-restore-request"[^>]*data-backup-id="b2"[^>]*>/.exec(listEl.innerHTML);
    assert.ok(restoreB2 && restoreB2[0].includes('disabled') && restoreB2[0].includes('title='), 'protected backup is disabled with a reason');
    const deleteB2 = /data-action="backup-delete-request"[^>]*data-backup-id="b2"[^>]*>/.exec(listEl.innerHTML);
    assert.ok(deleteB2 && deleteB2[0].includes('disabled'), 'protected backup cannot be deleted');
    assert.equal(backups.requestRestoreBackup('one', 'b2'), false, 'requesting a protected restore is refused');

    // Restore goes through the shared alert dialog and posts name + backupId.
    assert.equal(backups.requestRestoreBackup('one', 'b1'), true);
    assert.equal(ui.pendingBackup.backupId, 'b1');
    assert.ok(dialogEl.innerHTML.includes('要恢复「One Plugin」的备份吗？'));
    assert.ok(dialogEl.innerHTML.includes('v1.0.0') && dialogEl.innerHTML.includes('先备份当前版本'));
    hooks.restoreBackup = backups.restoreBackup;
    dialogs.acceptConfirm();
    await tick();
    const rollback = requests.find((item) => item.url === '/api/rollback');
    assert.deepEqual(rollback.body, { name: 'one', backupId: 'b1' });
    assert.equal(ui.pendingBackup, null, 'pending backup cleared after restore');
    assert.equal(ui.status.key, 'backups.restoreDone');

    // Delete confirms, calls the REST route and refreshes the list.
    assert.equal(backups.requestDeleteBackup('one', 'b1'), true);
    assert.ok(dialogEl.innerHTML.includes('删除后无法恢复'));
    hooks.deleteBackup = backups.deleteBackup;
    requests.length = 0;
    dialogs.acceptConfirm();
    await tick();
    assert.ok(requests.some((item) => item.method === 'DELETE' && item.url === '/api/backups/one/b1'), 'delete targets the backup REST route');
    assert.equal(ui.status.key, 'backups.deleteDone');

    // Pending restart banner summarises actions and dismisses through the API.
    data.installedLoaded = true;
    data.installed = [];
    data.pendingActions = [
      { type: 'updated', name: 'one', version: '2.0.0', at: '2026-01-01T00:00:00Z' },
      { type: 'uninstalled', name: 'two', version: null, at: '2026-01-02T00:00:00Z' }
    ];
    installed.renderInstalled();
    assert.equal(pendingEl.hidden, false, 'pending banner is visible');
    assert.ok(pendingEl.innerHTML.includes('已更新') && pendingEl.innerHTML.includes('one') && pendingEl.innerHTML.includes('已卸载'), 'banner lists action types and names');
    assert.ok(pendingEl.innerHTML.includes('data-action="dismiss-pending-actions"'));
    requests.length = 0;
    const dismissed = await installed.dismissPendingActions();
    assert.equal(dismissed, true);
    assert.equal(data.pendingActions.length, 0, 'pending actions cleared after dismiss');
    assert.equal(pendingEl.hidden, true, 'banner hides when nothing is pending');
    assert.ok(requests.some((item) => item.method === 'POST' && item.url === '/api/pending-actions/dismiss'));
  } finally {
    globalThis.fetch = prevFetch;
    if (prevDocument === undefined) delete globalThis.document; else globalThis.document = prevDocument;
    if (prevLocalStorage) Object.defineProperty(globalThis, 'localStorage', prevLocalStorage);
    else delete globalThis.localStorage;
    await rm(tempRoot, { recursive: true, force: true });
  }
});
