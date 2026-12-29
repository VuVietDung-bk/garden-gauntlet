// Opt-in timings for the Campaign path. Keep only durations and technical
// counters. AsyncLocalStorage keeps overlapping requests out of each other's traces.
const { AsyncLocalStorage } = require('node:async_hooks');
const { performance } = require('node:perf_hooks');
const { randomUUID } = require('node:crypto');

const storage = new AsyncLocalStorage();
const requestIds = new WeakMap();
const enabled = process.env.GG_CAMPAIGN_TIMING === 'true';
const operations = new Set([
  'auth', 'lobby_set', 'create_room', 'create_campaign', 'join_room', 'resume_campaign',
  'campaign_ready', 'campaign_config', 'campaign_reorder', 'campaign_start',
  'start', 'intent', 'snapshot_flush', 'move_step', 'ai_action', 'campaign_result',
  'campaign_restart', 'campaign_retry_result', 'campaign_catalog', 'campaign_progress'
]);
const round = value => Math.round(value * 100) / 100;

function run(operation, id, fn) {
  if (!enabled || !operations.has(operation)) return fn();
  const trace = { operation, traceId: id || randomUUID().replaceAll('-', ''), spans: [], frames: {} };
  const started = performance.now();
  function finish(failed) {
    console.log(JSON.stringify({
      event: 'gg.campaign.timing', ...trace, durationMs: round(performance.now() - started), failed
    }));
  }
  return storage.run(trace, () => {
    try {
      const result = fn();
      if (result?.then) return result.then(value => { finish(false); return value; },
        error => { finish(true); throw error; });
      finish(false);
      return result;
    } catch (error) {
      finish(true);
      throw error;
    }
  });
}

function span(name, fn) {
  const trace = storage.getStore();
  if (!trace) return fn();
  const started = performance.now();
  function finish() {
    trace.spans.push({ name, ms: round(performance.now() - started) });
  }
  try {
    const result = fn();
    if (result?.then) return result.finally(finish);
    finish();
    return result;
  } catch (error) {
    finish();
    throw error;
  }
}

function counter(name, value) {
  const trace = storage.getStore();
  if (trace) trace[name] = value;
}

function frame(type, bytes) {
  const trace = storage.getStore();
  if (!trace || !['room', 'state', 'step', 'authed', 'error', 'ended'].includes(type)) return;
  const total = trace.frames[type] ??= { count: 0, bytes: 0 };
  total.count++;
  total.bytes += bytes;
  if (type === 'error') trace.rejected = true;
}

// The ID is diagnostic metadata, never part of a room action or replay.
function extract(message) {
  const id = message.traceId;
  delete message.traceId;
  if (typeof id === 'string' && /^[0-9a-f]{32}$/.test(id)) requestIds.set(message, id);
  return requestIds.get(message);
}

module.exports = { run, span, counter, frame, extract, id: message => requestIds.get(message), active: () => storage.getStore()?.traceId };
