import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { MarketplaceError } from './errors.mjs';
import { MARKER_FILENAME } from './markers.mjs';
import { OWNERSHIP_ATTESTATION_FILENAME } from './ownership.mjs';

function mutationBusy() {
  return new MarketplaceError('mutation-busy', '已有冲突的操作正在进行，请稍后重试', 409);
}

function sourceChanged() {
  return new MarketplaceError('source-changed', '来源已变化，请刷新后重试', 409);
}

/**
 * Per-process coordination for the marketplace.
 *
 * - prepare: remote download/preview preparation; only one at a time, never blocks read/write.
 * - read: shared, waits for an active writer.
 * - write: exclusive, waits for active readers; new readers wait for it to finish.
 *
 * Revisions bind an operation to this process, the target path, its filesystem identity and
 * the market metadata bytes, so a preview can detect that its target changed underneath it.
 */
export function createCoordination({ dataDir = null } = {}) {
  const instance = randomUUID();
  let source = randomUUID();
  let controller = new AbortController();
  let preparing = false;
  let writer = null;
  const readers = new Set();
  const changes = new Map();
  let disposed = false;

  async function prepare(task) {
    if (preparing) throw mutationBusy();
    preparing = true;
    try {
      return await task();
    } finally {
      preparing = false;
    }
  }

  async function read(task) {
    while (writer) await writer.promise;
    if (disposed) throw new MarketplaceError('internal-error', '服务已停止', 503);
    const done = Promise.withResolvers();
    readers.add(done.promise);
    try {
      return await task();
    } finally {
      readers.delete(done.promise);
      done.resolve();
    }
  }

  async function write(task) {
    if (writer) throw mutationBusy();
    const gate = Promise.withResolvers();
    writer = gate;
    try {
      if (readers.size > 0) await Promise.all(readers);
      return await task();
    } finally {
      gate.resolve();
      writer = null;
    }
  }

  function changeKey(pluginsDir, pluginId) {
    return resolve(pluginsDir, String(pluginId));
  }

  function changed(pluginsDir, pluginId) {
    const key = changeKey(pluginsDir, pluginId);
    const next = (changes.get(key) ?? 0) + 1;
    changes.set(key, next);
    return next;
  }

  function targetEpoch(pluginsDir, pluginId) {
    return changes.get(changeKey(pluginsDir, pluginId)) ?? 0;
  }

  function targetRevision(pluginsDir, pluginId) {
    if (typeof pluginsDir !== 'string' || !pluginsDir || typeof pluginId !== 'string' || !pluginId) {
      throw new MarketplaceError('invalid-name', '插件名非法', 400);
    }
    const target = resolve(pluginsDir, pluginId);
    if (dirname(target) !== resolve(pluginsDir) || basename(target) !== pluginId) {
      throw new MarketplaceError('invalid-name', '插件名非法', 400);
    }
    let stats;
    try {
      stats = lstatSync(target, { bigint: true, throwIfNoEntry: false });
    } catch {
      stats = undefined;
    }
    if (!stats) return 'absent';
    const hash = createHash('sha256').update(
      JSON.stringify([
        instance,
        target,
        changes.get(target) ?? 0,
        String(stats.dev),
        String(stats.ino),
        String(stats.birthtimeNs),
        String(stats.mtimeNs),
      ]),
    );
    // 标识/见证字节也纳入修订号；缺失或不可读使用固定占位，绝不抛异常。
    for (const filename of [OWNERSHIP_ATTESTATION_FILENAME, MARKER_FILENAME]) {
      try {
        hash.update(filename + ':');
        hash.update(readFileSync(join(target, filename)));
      } catch {
        hash.update(filename + ':missing');
      }
    }
    return hash.digest('hex');
  }

  function sourceRevision() {
    return source;
  }

  function sourceSignal() {
    return controller.signal;
  }

  function assertSource(expected) {
    if (expected !== source) throw sourceChanged();
  }

  function invalidateSource() {
    const previous = controller;
    source = randomUUID();
    controller = new AbortController();
    try {
      previous.abort(sourceChanged());
    } catch {
      /* ignore abort handler failures */
    }
    return source;
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    try {
      controller.abort();
    } catch {
      /* ignore */
    }
    changes.clear();
  }

  return {
    prepare,
    read,
    write,
    changed,
    targetEpoch,
    targetRevision,
    sourceRevision,
    sourceSignal,
    assertSource,
    invalidateSource,
    dispose,
  };
}
