// Four rooms serviced in one event-loop burst. Dense positions advance through
// real accepted actions; this is not repeated inference on one unchanged state.
const assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os');
const { gunzipSync } = require('node:zlib');
const { monitorEventLoopDelay, performance } = require('node:perf_hooks');
const { createHash } = require('node:crypto');
const AI = require('../../shared/ai'), E = require('../../shared/engine');
const D = require('../../shared/data'), M = require('../../shared/maps');
const { archiveRules, loadReplayRules } = require('./replay-rules');
const { incomeLimitForMap } = require('./benchmark');
const { randomStream } = require('../ai-baseline/runtime');
const flags = Object.fromEntries(process.argv.slice(2).map(a => a.replace(/^--/, '').split('=')));
const cycles = Number(flags.cycles || 24);
const incomePolicy = flags.income || '400';
assert.ok(['none', '300', '400', 'map'].includes(incomePolicy));
assert.ok(Number.isInteger(cycles) && cycles >= 4 && cycles <= 80);
const hostSource = archiveRules();
const frozen = flags.control ? JSON.parse(fs.readFileSync(flags.control)).source : null;
if (frozen && Object.hasOwn(flags, 'simulation-board-sharing')) assert.deepEqual(
  Object.keys(hostSource.rules).filter(file => frozen.rules[file] !== hostSource.rules[file]), ['shared/engine.js'],
  'Only the simulation-copy engine change may accompany Hard cache profiling');
else if (frozen) assert.deepEqual(frozen.rules, hostSource.rules, 'Only Hard may differ during cache profiling');
const policy = frozen ? loadReplayRules({ schema: 1, ...frozen }, { preferArchive: true }).AI : AI;
const source = frozen || hostSource;
const profiler = createHash('sha256').update(fs.readFileSync(__filename)).digest('hex');
require('../../server/maps-loader').loadMaps(D, M);
function quantiles(values) {
  if (!values.length) return { samples: 0 };
  const sorted = [...values].sort((a, b) => a - b);
  const at = p => Number(sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)].toFixed(3));
  return { samples: values.length, p50Ms: at(0.5), p95Ms: at(0.95), p99Ms: at(0.99), maxMs: at(1) };
}
function inputDense() {
  if (flags.inputs) {
    const data = JSON.parse(gunzipSync(fs.readFileSync(flags.inputs)));
    assert.equal(data.rooms.length, 4);
    return data.rooms.map((room, index) => {
      assert.ok(['medium', 'large'].includes(room.state.map.id), 'Only roomy built-in profile inputs');
      assert.ok(room.state.players[room.state.current].aiLevel === 'hard');
      const state = structuredClone(room.state);
      state.config.aiHardIncomeLimit = incomeLimitForMap(D, incomePolicy, state.map.id);
      return { ...room, state, random: randomStream(191200 + index) };
    });
  }
  const wanted = ['medium:2v2:4', 'large:race:2', 'medium:race:4', 'large:race:4'], picked = new Map();
  for (const name of fs.readdirSync('docs/ai/hard/observations-before').filter(n => n.endsWith('.json.gz'))) {
    const d = JSON.parse(gunzipSync(fs.readFileSync('docs/ai/hard/observations-before/' + name)));
    for (const sample of d.samples) {
      const s = sample.state, key = [s.map.id, s.gameMode, s.players.length].join(':');
      if (!wanted.includes(key) || s.fortresses.length < 480 || E.hasEffect(s.players[s.current], 'buildlock')) continue;
      if (!picked.has(key) || picked.get(key).state.fortresses.length < s.fortresses.length)
        picked.set(key, { state: s, origin: name + ':' + sample.turn, name: key });
    }
  }
  return wanted.map((key, index) => {
    assert.ok(picked.has(key), 'Missing real dense input ' + key);
    const state = structuredClone(picked.get(key).state);
    state.config.aiHardIncomeLimit = incomeLimitForMap(D, incomePolicy, state.map.id);
    return { ...picked.get(key), state, random: randomStream(191200 + index) };
  });
}
function inputEarly() {
  return [['large', 'race', 2], ['large', '2v2', 4], ['medium', 'race', 4], ['medium', '2v2', 4]].map(([map, mode, size], i) => {
    const seats = D.PLAYERS.slice(0, size).map(p => ({ ...p, kind: 'ai', aiLevel: 'hard' }));
    let state = E.createGame(map, seats, 2, { seed: 191200 + i, gameMode: mode,
      aiHardIncomeLimit: incomeLimitForMap(D, incomePolicy, map) });
    state = E.commitMove(E.rollDice(state, 1));
    for (let step = 0; ['move', 'fork'].includes(state.phase); step++) {
      assert.ok(step < 20); state = E.advanceMove(state, state.phase === 'fork' ? state.pending.forkOptions[0] : null);
    }
    assert.equal(state.phase, 'action');
    return { name: [map, mode, size].join(':'), state, random: randomStream(191300 + i) };
  });
}
function decision(room, phase) {
  const before = room.state, actor = before.players[before.current];
  const stats = {}, start = performance.now();
  const action = policy.decide(before, { experimentalHard: true, random: room.random, stats });
  const ms = performance.now() - start;
  assert.ok(!stats.engineCalls || stats.engineCalls <= 192);
  const next = AI.apply(before, action); assert.notEqual(next, before, room.name + ' rejected action');
  room.state = next;
  return { phase, room: room.name, turn: before.turn, seat: before.current, level: actor.aiLevel,
    gamePhase: before.phase, plants: before.fortresses.length, ms: Number(ms.toFixed(3)),
    calls: stats.engineCalls || 0, capped: !!stats.capped, graphCache: stats.graphCache, action };
}
function delayReport(histogram) {
  return { resolutionMs: 5, p95Ms: Number((histogram.percentile(95) / 1e6).toFixed(3)),
    p99Ms: Number((histogram.percentile(99) / 1e6).toFixed(3)), maxMs: Number((histogram.max / 1e6).toFixed(3)) };
}
async function main() {
  const early = inputEarly(), dense = inputDense();
  const origins = dense.map(r => ({ room: r.name, origin: r.origin, turn: r.state.turn,
    plants: r.state.fortresses.length, freePlots: r.state.map.plots.length - r.state.fortresses.length }));
  const monitor = monitorEventLoopDelay({ resolution: 5 });
  monitor.enable(); await new Promise(resolve => setTimeout(resolve, 10));
  const coldStart = performance.now(), cold = early.map(r => decision(r, 'cold-first-action'));
  const coldBurstMs = performance.now() - coldStart;
  await new Promise(resolve => setTimeout(resolve, 10));
  const coldDelay = delayReport(monitor); monitor.reset();
  const samples = [], bursts = [], walks = [];
  for (let cycle = 0; cycle < cycles; cycle++) {
    const start = performance.now(); let active = 0;
    for (const room of dense) {
      if (room.state.winner !== null) continue;
      active++;
      if (room.state.phase === 'move') {
        const from = room.state, moved = E.advanceMove(from, null);
        assert.notEqual(moved, from); room.state = moved;
        walks.push({ cycle, room: room.name, turn: from.turn });
      } else samples.push(decision(room, 'dense-progressing'));
    }
    bursts.push({ cycle, activeRooms: active, ms: Number((performance.now() - start).toFixed(3)) });
    await new Promise(resolve => setImmediate(resolve));
  }
  await new Promise(resolve => setTimeout(resolve, 10));
  const denseDelay = delayReport(monitor); monitor.disable();
  assert.deepEqual(archiveRules(), hostSource, 'Source changed during profiling');
  const hard = samples.filter(s => s.level === 'hard'), byPhase = {};
  for (const phase of [...new Set(hard.map(s => s.gamePhase))]) byPhase[phase] = quantiles(hard.filter(s => s.gamePhase === phase).map(s => s.ms));
  const report = { source, ...(frozen ? { hostSource, control: flags.control } : {}),
    profiler, incomePolicy, ...(flags.inputs ? { inputs: flags.inputs } : {}),
    nodeVersion: process.version, cpu: os.cpus()[0]?.model, cycles, origins,
    scope: 'Synchronous local Node; four due rooms per loop burst with pacing disabled. Only roomy built-in Medium/Large maps. Rooms start from recorded states (pre-cap dense corpus by default, or the explicit inputs archive) and advance through accepted engine actions/walks; no per-cycle snapshot reset. Diagnostic sample counts are reported, not treated as mobile or a strength acceptance.',
    cold: { burstMs: Number(coldBurstMs.toFixed(3)), decisions: cold, eventLoop: coldDelay },
    dense: { hard: quantiles(hard.map(s => s.ms)), byPhase, bursts: quantiles(bursts.map(s => s.ms)),
      eventLoop: denseDelay, samples, ticks: bursts, walks,
      final: dense.map(r => ({ room: r.name, turn: r.state.turn, phase: r.state.phase,
        plants: r.state.fortresses.length, winner: r.state.winner })) } };
  const out = flags.out || 'docs/ai/hard/profile-rooms.json';
  fs.writeFileSync(out, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({ out, cold: { burstMs: report.cold.burstMs, eventLoop: coldDelay,
    decisions: cold.map(s => ({ room: s.room, ms: s.ms, calls: s.calls })) },
  dense: { hard: report.dense.hard, byPhase, eventLoop: denseDelay, bursts: report.dense.bursts } }, null, 2));
}
main().catch(error => { console.error(error); process.exitCode = 1; });
