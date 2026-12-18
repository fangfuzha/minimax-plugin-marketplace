import { test, mock } from 'node:test';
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
      let text = await readFile(src, 'utf8');
      text = text.replace(/(from\s+['"])(\.\.?\/[^'"]+)\.js(['"])/g, '$1$2.mjs$3');
      await writeFile(join(destDir, entry.name.slice(0, -3) + '.mjs'), text, 'utf8');
    }
  }
}

function makeElement(id) {
  return {
    id: id || '',
    hidden: false,
    disabled: false,
    tabIndex: 0,
    value: '',
    textContent: '',
    className: '',
    innerHTML: '',
    style: {},
    dataset: {},
    attrs: Object.create(null),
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
    getBoundingClientRect() { return { left: 0, top: 0, width: 100, height: 40 }; },
  };
}

test('client toast: auto-dismiss timing, override resets timer and language rerender keeps timer', async () => {
  const { packageRoot } = state;
  const tempRoot = await mkdtemp(join(tmpdir(), 'mcode-toast-view-'));
  const prevDocument = globalThis.document;
  const prevLocalStorageDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  let feedback = null;
  try {
    await copyJsTree(join(packageRoot, 'miniapp', 'client', 'js'), join(tempRoot, 'js'));
    const stateModule = await import(pathToFileURL(join(tempRoot, 'js', 'state.mjs')).href);
    const i18n = await import(pathToFileURL(join(tempRoot, 'js', 'i18n', 'index.mjs')).href);
    const shell = await import(pathToFileURL(join(tempRoot, 'js', 'shell.mjs')).href);
    feedback = await import(pathToFileURL(join(tempRoot, 'js', 'feedback.mjs')).href);
    const { ui, env, hooks } = stateModule;
    env.currentLang = 'zh';
    env.langMode = 'zh';
    hooks.rerenderAll = shell.rerenderAll;

    const elements = new Map();
    const storage = new Map();
    globalThis.document = {
      activeElement: null,
      getElementById(id) {
        if (!elements.has(id)) elements.set(id, makeElement(id));
        return elements.get(id);
      },
      querySelector() { return null; },
      querySelectorAll() { return []; },
      documentElement: { lang: '', dataset: {}, style: { setProperty() {}, removeProperty() {}, getPropertyValue() { return ''; } } },
      title: '',
      body: { classList: { add() {}, remove() {} } },
    };
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      writable: true,
      value: {
        getItem(key) { return storage.has(key) ? storage.get(key) : null; },
        setItem(key, value) { storage.set(key, String(value)); },
        removeItem(key) { storage.delete(key); },
      },
    });

    const toast = globalThis.document.getElementById('toast');
    const toastText = globalThis.document.getElementById('toast-text');
    const HOLD = feedback.TOAST_HOLD_MS;
    const EXIT = feedback.TOAST_EXIT_MS;
    assert.equal(HOLD, 3600, 'toast hold duration is fixed');
    assert.equal(EXIT, 200, 'toast exit duration is fixed');

    mock.timers.enable({ apis: ['setTimeout'] });

    // (a) setStatus shows the toast immediately without a leaving state.
    feedback.setStatus('status.reloadedSources', { count: 2 }, 'success');
    assert.deepEqual(ui.status, { key: 'status.reloadedSources', vars: { count: 2 }, kind: 'success' });
    assert.equal(toast.hidden, false, 'toast visible after setStatus');
    assert.equal(toast.className, 'toast toast-success');
    assert.equal(toastText.textContent, '已重新加载 2 个源。');

    // (b) after the fixed hold enters the leaving state, then hides and clears ui.status.
    mock.timers.tick(HOLD);
    assert.ok(toast.className.includes('toast-leaving'), 'toast enters leaving state after hold duration');
    assert.equal(toast.hidden, false, 'toast stays visible during exit animation');
    assert.ok(ui.status, 'status kept until exit finishes');
    mock.timers.tick(EXIT);
    assert.equal(toast.hidden, true, 'toast hidden after exit animation');
    assert.equal(ui.status, null, 'status cleared after exit animation');
    feedback.renderStatus();
    assert.equal(toast.hidden, true, 'renderStatus does not revive a dismissed toast');
    assert.equal(toastText.textContent, '');

    // (c) a new message overrides the current toast and restarts the hold timer.
    feedback.setStatus('status.reloadedSources', { count: 1 }, 'info');
    mock.timers.tick(1000);
    feedback.setStatus('status.updatedInstalled', {}, 'success');
    assert.equal(toastText.textContent, '已重新扫描已安装插件。');
    assert.equal(toast.className, 'toast toast-success', 'override clears any leaving class and updates kind');
    assert.equal(toast.hidden, false);
    mock.timers.tick(HOLD - 1000 + 50);
    assert.equal(toast.className, 'toast toast-success', 'old timer does not dismiss the newer toast');
    assert.equal(toast.hidden, false);
    mock.timers.tick(949);
    assert.equal(toast.className, 'toast toast-success', 'override timer has not fired yet');
    mock.timers.tick(1);
    assert.ok(toast.className.includes('toast-leaving'), 'override toast leaves at its own hold deadline');
    assert.ok(toast.className.includes('toast-success'));
    mock.timers.tick(EXIT);
    assert.equal(toast.hidden, true, 'override toast hidden after exit');
    assert.equal(ui.status, null, 'override toast clears status after exit');

    // (d) language rerender updates the visible text without resetting the timer.
    feedback.setStatus('status.reloadedSources', { count: 2 }, 'success');
    mock.timers.tick(1000);
    i18n.setLangMode('en');
    assert.equal(env.currentLang, 'en');
    assert.equal(toastText.textContent, 'Reloaded 2 sources.', 'language switch rerenders toast text');
    assert.equal(toast.hidden, false, 'language switch keeps toast visible');
    assert.equal(toast.className, 'toast toast-success', 'language switch does not restart animation');
    mock.timers.tick(HOLD - 1000 - 1);
    assert.equal(toast.className, 'toast toast-success', 'language switch did not reset hold timer');
    assert.equal(toast.hidden, false);
    mock.timers.tick(1);
    assert.ok(toast.className.includes('toast-leaving'), 'toast leaves at the original hold deadline');
    mock.timers.tick(EXIT);
    assert.equal(toast.hidden, true, 'toast hidden after original deadline exit');
    assert.equal(ui.status, null);
  } finally {
    if (feedback) feedback.clearStatus();
    mock.timers.reset();
    if (prevDocument === undefined) delete globalThis.document; else globalThis.document = prevDocument;
    if (prevLocalStorageDescriptor) Object.defineProperty(globalThis, 'localStorage', prevLocalStorageDescriptor);
    else delete globalThis.localStorage;
    await rm(tempRoot, { recursive: true, force: true });
  }
});
