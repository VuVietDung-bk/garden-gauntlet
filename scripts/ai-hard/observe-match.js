// Reproduce one measured game, retaining a compact action timeline and bounded snapshots.
const assert = require('node:assert/strict'), fs = require('node:fs');
const { gzipSync, gunzipSync } = require('node:zlib');
const { createHash } = require('node:crypto');
const AI = require('../../shared/ai');
const { withRuntime, hashState } = require('../ai-baseline/runtime');
const { runMatch } = require('../ai-baseline/matches');
const { job, incomeLimitForMap } = require('./benchmark');
const P = require('./evaluation-protocol');
const { archiveRules, loadReplayRules } = require('./replay-rules');
const flags = Object.fromEntries(process.argv.slice(2).map(a => a.replace(/^--/, '').split('=')));
const beforePolicy = Object.hasOwn(flags, 'before');
const policyTrial = Object.hasOwn(flags, 'policy-trial');
const baselineIncomePolicy = flags['baseline-income'];
assert.ok(!beforePolicy || baselineIncomePolicy === undefined,
  'Exact archived replay uses the report incomePolicy; baseline-income is only for same-state counterfactuals');
const measured = JSON.parse(fs.readFileSync(flags.report || 'docs/ai/hard/evaluation-' + (beforePolicy ? 'before' : 'after') + '.json'));
const id = flags.id || 'work-race-2-705-BA';
const row = measured.rows.find(r => r.matches.some(m => m.id === id));
assert.ok(row, 'Unknown measured match');
const expected = row.matches.find(m => m.id === id);
assert.equal(measured.protocol, P.VERSION, 'This observer reproduces the human-window chance controller');
const frozen = JSON.parse(fs.readFileSync(flags.baseline || 'docs/ai/hard/plant-budget-final-freeze.json'));
const baseline = loadReplayRules({ schema: 1, rules: frozen.source.rules, hard: frozen.source.hard }, { preferArchive: true });
const source = archiveRules(), decisions = [], turns = [], captures = [], previous = new Map();
const publicEvents = [], pendingEvents = [];
const ordnanceEvents = [];
const plantEvents = [];
const policy = beforePolicy ? baseline.AI : AI;
function baselineInput(state) {
  if (baselineIncomePolicy === undefined) return state;
  const limit = incomeLimitForMap({ MAPS: { [state.map.id]: state.map } }, baselineIncomePolicy, state.map.id);
  return { ...state, config: { ...state.config, aiHardIncomeLimit: limit } };
}
const requestedTurns = new Set((flags['capture-turns'] || '').split(',').filter(Boolean).map(Number));
const requestedEndTurns = new Set((flags['capture-end-turns'] || '').split(',').filter(Boolean).map(Number));
const overrideParts = flags.override?.split(',');
const overrideItemParts = flags['override-item']?.split(',');
const intervention = flags.intervention && JSON.parse(fs.readFileSync(flags.intervention));
assert.ok([overrideParts, overrideItemParts, intervention].filter(Boolean).length <= 1, 'One intervention per replay');
const overrideReference = overrideParts || overrideItemParts || intervention ? JSON.parse(gunzipSync(fs.readFileSync(flags.reference ||
  'docs/ai/hard/race-705-review.json.gz'))) : null;
if (overrideReference) assert.equal(overrideReference.id, id);
let overrideUsed = false;
const firstWipe = new Set();
let differences = 0;
const compact = s => s.players.map(p => ({ id: p.id, level: p.aiLevel, tile: p.tile,
  laps: p.laps, checkpoint: p.lastCheckpoint, hp: p.hp, maxHp: p.maxHp, gold: p.gold,
  cpVisited: p.cpVisited, effects: p.effects, items: p.items }));
let outcome, sharedDice;
withRuntime(true, runtime => {
  for (const [file, digest] of Object.entries(measured.source.rules)) {
    if (beforePolicy && ['shared/ai-hard.js', 'shared/ai.js'].includes(file)) {
      const archive = JSON.parse(gunzipSync(fs.readFileSync('docs/ai/hard/rules/' + frozen.source.bundle + '.json.gz')));
      assert.equal(createHash('sha256').update(archive.files[file]).digest('hex'), digest, file);
    } else if (!(policyTrial && file === 'shared/ai-hard.js')) assert.equal(runtime.source.files[file], digest, file);
  }
  const setup = job(runtime.D, { suite: measured.suite, mode: row.mode, size: row.size,
    map: row.map, index: Number(id.split('-')[3]) - 1, budget: measured.budget,
    incomePolicy: measured.incomePolicy }, id.endsWith('-BA'));
  const chance = P.chanceController(runtime.E, setup);
  const watched = fn => (...args) => runtime.E.observeCombat(event => pendingEvents.push(event), () => fn(...args));
  const run = runMatch({ ...runtime, E: { ...runtime.E, advanceMove: watched(chance.advanceMove), endTurn: watched(runtime.E.endTurn) },
    toRuntimeLevel: level => level, baselineHash: hashState,
    ai: {
      decide(state, random) {
        const actor = state.players[state.current], stats = { trace: actor.aiLevel === 'hard' && state.phase === 'action' };
        let action = policy.decide(state, { random, experimentalHard: true, stats });
        if (intervention && !overrideUsed && actor.aiLevel === 'hard' && state.turn === intervention.turn &&
            JSON.stringify(action) === JSON.stringify(intervention.expectedAction)) {
          const origin = overrideReference.captures.find(c => ['requested-turn', 'requested-end-turn'].includes(c.reason) &&
            c.turn === state.turn && JSON.stringify(c.action) === JSON.stringify(action));
          assert.ok(origin, 'Intervention needs a captured original decision');
          assert.equal(hashState(state), hashState(origin.state), 'Intervention prefix differs from measured game');
          assert.notEqual(AI.apply(state, intervention.action), state, 'Intervention is not legal');
          captures.push({ reason: 'single-action-override', turn: state.turn, state,
            originalAction: action, action: intervention.action });
          action = intervention.action; overrideUsed = true;
        }
        if (overrideItemParts && !overrideUsed && actor.aiLevel === 'hard' && state.phase === 'roll' && state.turn === Number(overrideItemParts[0])) {
          const origin = overrideReference.captures.find(c => c.turn === state.turn && c.reason === 'requested-turn' && c.state.phase === 'roll');
          assert.ok(origin);
          assert.equal(hashState(state), hashState(origin.state), 'Purchase override prefix differs from measured game');
          const replacement = { type: 'buyItem', itemId: overrideItemParts[1] };
          assert.notEqual(AI.apply(state, replacement), state, 'Purchase override is not legal');
          captures.push({ reason: 'single-action-override', turn: state.turn, state, originalAction: action, action: replacement });
          action = replacement; overrideUsed = true;
        }
        if (overrideParts && !overrideUsed && actor.aiLevel === 'hard' && state.phase === 'action' && state.turn === Number(overrideParts[0])) {
          const origin = overrideReference.captures.find(c => c.turn === state.turn && c.reason === 'changed-action');
          if (JSON.stringify(action) === JSON.stringify(origin.action)) {
            assert.equal(hashState(state), hashState(origin.state), 'Override prefix differs from measured game');
            const replacement = { type: 'build', typeId: overrideParts[1], plotId: overrideParts[2], facing: overrideParts[3] };
            assert.notEqual(AI.apply(state, replacement), state, 'Override is not legal');
            captures.push({ reason: 'single-action-override', turn: state.turn, state, originalAction: action, action: replacement });
            action = replacement; overrideUsed = true;
          }
        }
        if (actor.aiLevel === 'hard') {
          const old = baseline.AI.decide(baselineInput(state), { experimentalHard: true });
          const differs = JSON.stringify(action) !== JSON.stringify(old);
          if (differs && (state.phase === 'action' || action.type === 'buyItem' && action.itemId === 'aegis') && differences++ < 6) captures.push({
            reason: 'changed-action', turn: state.turn, seat: state.current, state, action, old, trace: stats.trace });
          if ((state.phase === 'action' || flags['capture-phases'] === 'all') && requestedTurns.has(state.turn)) captures.push({
            reason: 'requested-turn', turn: state.turn, state, action, trace: stats.trace, economy: stats.economy });
          if (state.phase === 'action' && action.type === 'endTurn' && requestedEndTurns.has(state.turn) &&
              !requestedTurns.has(state.turn)) captures.push({ reason: 'requested-end-turn', turn: state.turn,
            state, action, trace: stats.trace, economy: stats.economy });
          if (Object.hasOwn(flags, 'capture-ordnance') && state.phase === 'action' &&
              (action.type === 'useItem' && ['rocket', 'mine'].includes(action.itemId) || stats.mineDenial)) captures.push({
            reason: stats.mineDenial ? 'mine-denial-blocker' : 'ordnance-use', turn: state.turn,
            state, action, trace: stats.trace, economy: stats.economy });
          if (state.phase === 'action') previous.set(actor.id, state);
          decisions.push({ turn: state.turn, phase: state.phase, seat: actor.id, action, baselineAction: old,
            player: compact(state)[actor.id], calls: stats.engineCalls, economy: stats.economy,
            scoredCandidates: stats.trace?.candidates?.map(c => ({ action: c.action, score: c.score, preference: c.preference })) });
        }
        return action;
      },
      apply: watched((state, action) => chance.apply(state, action, AI.apply))
    },
    onTransition(before, after, event) {
      publicEvents.push(...pendingEvents.splice(0));
      if (Object.hasOwn(flags, 'capture-plants') &&
          (event.action?.type === 'build' || before.fortresses.length !== after.fortresses.length)) {
        const old = new Map(before.fortresses.map(f => [f.id, f])), next = new Map(after.fortresses.map(f => [f.id, f]));
        for (const [id, fort] of next) if (!old.has(id)) plantEvents.push({ kind: 'build', turn: before.turn,
          seat: before.current, action: event.action, fortress: fort,
          cost: before.players[before.current].gold - after.players[before.current].gold });
        for (const [id, fort] of old) if (!next.has(id)) plantEvents.push({ kind: 'removed', turn: before.turn,
          seat: before.current, action: event.action, fortress: fort,
          context: before.boomCount !== after.boomCount ? 'blast-transition' : event.kind });
      }
      if (Object.hasOwn(flags, 'capture-ordnance')) {
        const blast = before.boomCount !== after.boomCount;
        const wall = event.action?.type === 'build' && runtime.E.fortDef(event.action.typeId)?.category === 'wall';
        if (blast || wall && before.mines.length) {
          const ids = new Set(after.fortresses.map(f => f.id));
          ordnanceEvents.push({ turn: before.turn, kind: blast ? 'blast-transition' : 'defensive-wall',
            action: event.action, currentAfter: after.current, minesBefore: before.mines, minesAfter: after.mines,
            lastBoom: after.lastBoom, removedDuringTransition: before.fortresses.filter(f => !ids.has(f.id)),
            added: after.fortresses.filter(f => !before.fortresses.some(b => b.id === f.id)) });
        }
      }
      if (before.turn !== after.turn || after.winner !== null) turns.push({ turn: before.turn,
        seat: before.current, action: event.action, players: compact(after), plants: after.fortresses.length });
      for (const p of before.players) if (p.aiLevel === 'hard' && after.players[p.id].maxHp > p.maxHp && !firstWipe.has(p.id)) {
        firstWipe.add(p.id);
        captures.push({ reason: 'action-before-first-wipe', turn: before.turn, seat: p.id,
          state: previous.get(p.id), transition: { action: event.action, before: compact(before), after: compact(after) } });
      }
    }
  }, setup);
  assert.notEqual(run.outcome.status, 'ai-error', JSON.stringify(run.events.at(-1)?.error));
  if (!overrideParts && !overrideItemParts && !intervention && !policyTrial) assert.deepEqual([run.outcome.winnerLevel, run.outcome.turns, run.outcome.steps],
    [expected.winner, expected.turns, expected.steps], 'Observed match did not reproduce');
  if (overrideParts || overrideItemParts || intervention) assert.ok(overrideUsed, 'Override never reached');
  const originalDice = new Map(expected.chance.dice.map(d => [d.seat + ':' + d.ownTurn, d.face]));
  sharedDice = { compared: 0, mismatches: 0 };
  for (const draw of chance.summary().dice) if (originalDice.has(draw.seat + ':' + draw.ownTurn)) {
    assert.equal(draw.face, originalDice.get(draw.seat + ':' + draw.ownTurn), 'Chance controller shifted a shared dice face');
    sharedDice.compared++;
  }
  outcome = run.outcome;
});
assert.ok(!intervention || flags.out, 'An intervention must have its own output file');
const out = flags.out || 'docs/ai/hard/race-705-' + (beforePolicy ? 'before' : overrideParts ? 'single-action' : 'review') + '.json.gz';
assert.ok(!policyTrial || flags.out, 'A policy trial must not overwrite the measured replay');
fs.writeFileSync(out, gzipSync(JSON.stringify({ source, baselineSource: frozen.source, baselineIncomePolicy, protocol: measured.protocol,
  observer: createHash('sha256').update(fs.readFileSync(__filename)).digest('hex'),
  executedHardSource: beforePolicy ? frozen.source : source, override: overrideParts, overrideItem: overrideItemParts,
  intervention, policyTrial, id, outcome,
  ...(!Object.hasOwn(flags, 'inputs-only') ? { decisions, turns, publicEvents } : {}),
  ...(Object.hasOwn(flags, 'capture-ordnance') ? { ordnanceEvents } : {}), captures,
  ...(Object.hasOwn(flags, 'capture-plants') ? { plantEvents } : {}), sharedDice,
  captureSelection: { requestedTurns: [...requestedTurns], requestedEndTurns: [...requestedEndTurns] },
  note: 'Baseline suggestions on the current position are diagnostic, not automatically better moves. A one-action override uses the same chance controller and checks the exact measured prefix.' })));
console.log(JSON.stringify({ out, id, outcome, decisions: decisions.length, captures: captures.length,
  firstDifference: decisions.find(d => JSON.stringify(d.action) !== JSON.stringify(d.baselineAction)) }, null, 2));
