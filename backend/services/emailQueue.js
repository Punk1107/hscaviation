/**
 * HSC Aviation — Bounded Async Email Delivery Queue
 * - Prevents external Resend latency spikes from blocking customer HTTP responses
 * - Concurrency-capped worker pool (max 4 parallel sends, max 200 pending jobs)
 * - Fast-path await (returns real status if Resend finishes within fastWaitMs; else 'queued')
 * - Graceful drain() on SIGTERM/SIGINT so zero in-flight emails are lost on restart
 */

const MAX_CONCURRENCY = 4;
const MAX_QUEUE_SIZE = 200;

const queue = [];
let activeCount = 0;
let completedCount = 0;
let failedCount = 0;
const drainWaiters = [];

function notifyDrainIfIdle() {
  if (activeCount === 0 && queue.length === 0) {
    while (drainWaiters.length) {
      const resolve = drainWaiters.shift();
      resolve();
    }
  }
}

function pump() {
  while (activeCount < MAX_CONCURRENCY && queue.length > 0) {
    const job = queue.shift();
    activeCount += 1;

    Promise.resolve()
      .then(() => job.task())
      .then((result) => {
        completedCount += 1;
        job.resolve(result);
      })
      .catch((err) => {
        failedCount += 1;
        console.error('[EmailQueue] Job error:', err.message);
        job.resolve({ status: 'failed', id: null, error: err.message });
      })
      .finally(() => {
        activeCount -= 1;
        pump();
        notifyDrainIfIdle();
      });
  }
}

/**
 * Enqueue a delivery task.
 * Resolves with actual task result if completed within `fastWaitMs`;
 * otherwise resolves immediately with `{ status: 'queued' }` while job completes in background.
 */
function enqueue(task, { fastWaitMs = 1200 } = {}) {
  if (queue.length >= MAX_QUEUE_SIZE) {
    return Promise.resolve({
      status: 'failed',
      id: null,
      error: 'Email queue is temporarily full',
    });
  }

  let settledResolve;
  const jobPromise = new Promise((resolve) => {
    settledResolve = resolve;
  });

  queue.push({ task, resolve: settledResolve });
  pump();

  if (fastWaitMs <= 0) {
    return Promise.resolve({ status: 'queued', id: null, error: null });
  }

  let timer;
  const fastTimeout = new Promise((resolve) => {
    timer = setTimeout(() => {
      resolve({ status: 'queued', id: null, error: null });
    }, fastWaitMs);
    if (timer.unref) timer.unref();
  });

  return Promise.race([jobPromise, fastTimeout]).finally(() => clearTimeout(timer));
}

function drain(timeoutMs = 6000) {
  if (activeCount === 0 && queue.length === 0) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, timeoutMs);
    if (timer.unref) timer.unref();
    drainWaiters.push(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}

function getStats() {
  return {
    queued: queue.length,
    active: activeCount,
    completed: completedCount,
    failed: failedCount,
  };
}

module.exports = {
  enqueue,
  drain,
  getStats,
};
