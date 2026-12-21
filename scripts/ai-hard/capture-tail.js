// Reproduce a read timeout with its trusted old policy and capture public decisions.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { gzipSync } = require('node:zlib');
const { withRuntime, hashState } = require('../ai-baseline/runtime');
const { runMatch } = require('../ai-baseline/matches');
const { job } = require('./benchmark');
const { archiveRules, loadReplayRules } = require('./replay-rules');
const flags = Object.fromEntries(process.argv.slice(2).map(arg => arg.replace(/^--/, '').split('=')));
const frozen = require('../../docs/ai/hard/strategy-map-freeze.json');
const baseline = loadReplayRules({ schema: 1, rules: frozen.source.rules, hard: frozen.source.hard }, { preferArchive: true });
const current = archiveRules();
assert.deepEqual(current.rules, frozen.source.rules, 'Replay needs identical game rules and Medium');
const index = Number(flags.index || 568), suite = flags.suite || 'holdout';
const map = flags.map || 'large', swapped = flags.order === 'BA';
const inputs = {}, samples = [];
let outcome;
withRuntime(true, runtime => {
  const setup = job(runtime.D, { suite, index, map, mode: 'race', size: 4, budget: 'per-seat' }, swapped);
  let lastSample = -100;
  const result = runMatch({ ...runtime, toRuntimeLevel: level => level, baselineHash: hashState,
    ai: {
      decide(state, random) {
        const action = baseline.AI.decide(state, { random, experimentalHard: true });
        const actor = state.players[state.current];
        if (actor.aiLevel === 'hard' && state.turn >= 700 && ['roll', 'action'].includes(state.phase) &&
            (state.turn - lastSample >= 80 || state.turn >= 1590)) {
          const key = state.turn + ':' + state.phase + ':' + actor.id;
          inputs[key] = structuredClone(state);
          samples.push({ key, turn: state.turn, phase: state.phase, actor: actor.id, action,
            players: state.players.map(player => ({ id: player.id, level: player.aiLevel, tile: player.tile,
              laps: player.laps, checkpoint: player.lastCheckpoint, visited: player.cpVisited, hp: player.hp,
              maxHp: player.maxHp, gold: player.gold, effects: player.effects, items: player.items,
              shop: player.shopOwned, wardStock: runtime.E.shopStockOf(player, 'aegis'),
              cureStock: runtime.E.shopStockOf(player, 'antidote') })),
            plants: state.fortresses.length });
          lastSample = state.turn;
        }
        return action;
      }, apply: baseline.AI.apply
    }
  }, setup);
  outcome = { id: result.id, seed: result.engineSeed, ...result.outcome };
});
const report = { source: frozen.source, outcome, samples };
if (flags.out) fs.writeFileSync(flags.out, JSON.stringify(report, null, 2) + '\n');
if (flags.inputs) fs.writeFileSync(flags.inputs, gzipSync(JSON.stringify({ source: frozen.source, outcome, inputs })));
console.log(JSON.stringify({ outcome, captured: samples.length }, null, 2));
