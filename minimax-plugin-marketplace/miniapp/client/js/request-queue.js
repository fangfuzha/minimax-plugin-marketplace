// Concurrency-limited request queue shared by remote fetches.
// Lower priority numbers run first; every task gets its own AbortSignal and timeout.

var DEFAULT_CONCURRENCY = 3;

function createQueueError(code) {
  var err = new Error(code);
  err.code = code;
  return err;
}

function createRequestQueue(options) {
  var opts = options || {};
  var concurrency = typeof opts.concurrency === 'number' && opts.concurrency > 0 ? Math.floor(opts.concurrency) : DEFAULT_CONCURRENCY;
  var pending = [];
  var active = 0;
  var seq = 0;

  function remove(task) {
    var idx = pending.indexOf(task);
    if (idx !== -1) pending.splice(idx, 1);
  }
  function nextTask() {
    var best = null;
    for (var i = 0; i < pending.length; i++) {
      var task = pending[i];
      if (task.cancelled) continue;
      if (!best || task.priority < best.priority || (task.priority === best.priority && task.seq < best.seq)) best = task;
    }
    return best;
  }
  function settle(task, ok, value) {
    if (task.done) return;
    task.done = true;
    if (task.timer) { clearTimeout(task.timer); task.timer = null; }
    task.cleanup();
    active--;
    if (ok) task.resolve(value);
    else task.reject(value);
    pump();
  }
  function start(task) {
    remove(task);
    if (task.cancelled) {
      task.done = true;
      task.reject(task.error || createQueueError('ABORTED'));
      return;
    }
    active++;
    var controller = null;
    if (typeof AbortController === 'function') {
      controller = new AbortController();
      task.controller = controller;
    }
    var timedOut = false;
    if (task.timeoutMs > 0) {
      task.timer = setTimeout(function () {
        timedOut = true;
        if (controller) { try { controller.abort(); } catch (e) {} }
        // Settle even when the task ignores its signal, so a timeout never hangs the caller.
        settle(task, false, task.timeoutError ? task.timeoutError() : createQueueError('TIMEOUT'));
      }, task.timeoutMs);
    }
    var promise;
    try {
      promise = Promise.resolve(task.run({ signal: controller ? controller.signal : undefined, task: task }));
    } catch (err) {
      promise = Promise.reject(err);
    }
    promise.then(function (value) {
      if (timedOut) return;
      settle(task, true, value);
    }, function (err) {
      if (timedOut) return;
      settle(task, false, err);
    });
  }
  function pump() {
    while (active < concurrency) {
      var task = nextTask();
      if (!task) return;
      start(task);
    }
  }

  function run(runFn, runOptions) {
    var ro = runOptions || {};
    var task = {
      run: runFn,
      priority: typeof ro.priority === 'number' ? ro.priority : 5,
      timeoutMs: typeof ro.timeoutMs === 'number' ? ro.timeoutMs : 0,
      timeoutError: ro.timeoutError || null,
      seq: seq++,
      done: false,
      cancelled: false,
      controller: null,
      timer: null,
      error: null,
      resolve: null,
      reject: null,
      cleanup: function () {}
    };
    var promise = new Promise(function (resolve, reject) {
      task.resolve = resolve;
      task.reject = reject;
    });
    function cancel() {
      task.cancelled = true;
      task.error = createQueueError('ABORTED');
      if (task.controller) { try { task.controller.abort(); } catch (e) {} }
      if (pending.indexOf(task) !== -1) {
        remove(task);
        if (!task.done) {
          task.done = true;
          task.cleanup();
          task.reject(task.error);
        }
      }
    }
    if (ro.signal) {
      if (ro.signal.aborted) {
        task.cancelled = true;
        task.error = createQueueError('ABORTED');
        task.done = true;
        Promise.resolve().then(function () { task.reject(task.error); });
        promise.cancel = cancel;
        return promise;
      }
      var onAbort = function () { cancel(); };
      ro.signal.addEventListener('abort', onAbort);
      task.cleanup = function () {
        if (ro.signal.removeEventListener) ro.signal.removeEventListener('abort', onAbort);
      };
    }
    promise.cancel = cancel;
    pending.push(task);
    pump();
    return promise;
  }

  return {
    run: run,
    concurrency: concurrency,
    pendingCount: function () { return pending.length; },
    activeCount: function () { return active; }
  };
}

var requestQueue = createRequestQueue();

export { createRequestQueue, requestQueue, DEFAULT_CONCURRENCY };
