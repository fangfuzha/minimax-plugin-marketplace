import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { state } from '../fixtures/marketplace-server.mjs';

function tick() { return new Promise((resolve) => setTimeout(resolve, 0)); }

test('client request queue: bounded concurrency, priority order, timeout and queued cancellation', async () => {
  const { packageRoot } = state;
  const tempRoot = await mkdtemp(join(tmpdir(), 'mcode-queue-'));
  try {
    const source = await readFile(join(packageRoot, 'miniapp', 'client', 'js', 'request-queue.js'), 'utf8');
    await writeFile(join(tempRoot, 'request-queue.mjs'), source, 'utf8');
    const { createRequestQueue, DEFAULT_CONCURRENCY } = await import(pathToFileURL(join(tempRoot, 'request-queue.mjs')).href);
    assert.equal(DEFAULT_CONCURRENCY, 3, 'default concurrency is three');

    // Bounded concurrency: only two tasks run at once, the rest start as slots free up.
    const queue = createRequestQueue({ concurrency: 2 });
    let active = 0;
    let max = 0;
    const releases = [];
    const started = [];
    function task(label) {
      return function () {
        active += 1;
        max = Math.max(max, active);
        started.push(label);
        return new Promise(function (resolve) {
          releases.push(function () { active -= 1; resolve(label); });
        });
      };
    }
    const all = [queue.run(task('a')), queue.run(task('b')), queue.run(task('c')), queue.run(task('d'))];
    await tick();
    assert.equal(active, 2, 'only two tasks run concurrently');
    assert.deepEqual(started, ['a', 'b'], 'same-priority tasks start in submission order');
    releases.shift()();
    await tick();
    assert.equal(active, 2, 'a freed slot is reused immediately');
    assert.deepEqual(started, ['a', 'b', 'c']);
    while (releases.length) {
      releases.shift()();
      await tick();
    }
    await Promise.all(all);
    assert.equal(max, 2, 'concurrency never exceeded the limit');

    // Priority: lower numbers run first among queued tasks.
    const priorityQueue = createRequestQueue({ concurrency: 1 });
    const order = [];
    let releaseFirst;
    const first = priorityQueue.run(function () {
      order.push('first');
      return new Promise(function (resolve) { releaseFirst = resolve; });
    }, { priority: 5 });
    const low = priorityQueue.run(function () { order.push('low'); }, { priority: 5 });
    const high = priorityQueue.run(function () { order.push('high'); }, { priority: 1 });
    const mid = priorityQueue.run(function () { order.push('mid'); }, { priority: 2 });
    await tick();
    assert.deepEqual(order, ['first'], 'only the running task started');
    releaseFirst();
    await Promise.all([first, low, high, mid]);
    assert.deepEqual(order, ['first', 'high', 'mid', 'low'], 'queued tasks run by priority then submission order');

    // Timeout: the caller is rejected even if the task never honours its signal.
    const timeoutQueue = createRequestQueue({ concurrency: 1 });
    const timeoutError = Object.assign(new Error('timeout'), { code: 'TIMEOUT' });
    await assert.rejects(
      timeoutQueue.run(function () { return new Promise(function () {}); }, {
        timeoutMs: 5,
        timeoutError: function () { return timeoutError; }
      }),
      function (err) { return err && err.code === 'TIMEOUT'; },
      'timed out task rejects with TIMEOUT'
    );
    assert.equal(timeoutQueue.activeCount(), 0, 'timed out task releases its slot');

    // Cancellation while queued: the task never starts and rejects with ABORTED.
    const cancelQueue = createRequestQueue({ concurrency: 1 });
    let releaseBlocker;
    const blocker = cancelQueue.run(function () { return new Promise(function (resolve) { releaseBlocker = resolve; }); });
    const controller = new AbortController();
    let startedCancelled = false;
    const cancelled = cancelQueue.run(function () { startedCancelled = true; return Promise.resolve(); }, { signal: controller.signal });
    controller.abort();
    await assert.rejects(cancelled, function (err) { return err && err.code === 'ABORTED'; }, 'queued task rejects when aborted');
    assert.equal(startedCancelled, false, 'aborted queued task never runs');
    releaseBlocker();
    await blocker;
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});
