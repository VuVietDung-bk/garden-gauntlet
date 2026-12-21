// Counterfactuals from reproduced losses. Does not edit or tune AI policy.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { gunzipSync } = require('node:zlib');
const { withRuntime, hashState } = require('../ai-baseline/runtime');
const flags = Object.fromEntries(process.argv.slice(2).map(arg => arg.replace(/^--/, '').split('=')));
const saved = JSON.parse(gunzipSync(fs.readFileSync('docs/ai/hard/plant-budget-decision-inputs.json.gz')));
const early = JSON.parse(gunzipSync(fs.readFileSync('docs/ai/hard/plant-budget-early-loss-inputs.json.gz')));
Object.assign(saved.inputs, early.inputs);
const report = { source: saved.source, assumptions: [
  'Use recorded public state, unchanged engine, and an independent simulation RNG, never the future live RNG.',
  'Other seats pass without moving or spending in isolated next-turn probes. Results are conditional, not a prediction of the full match.',
  'All six dice faces and every freely selectable fork are enumerated; tile events use the declared public simulation seed.',
  'No AI policy changes. Legal alternatives establish available choices, not guaranteed match wins.'
] };

withRuntime(true, ({ E }) => {
  const currentHard = hashState(fs.readFileSync('shared/ai-hard.js', 'utf8'));
  // These are engine counterfactuals for the recorded policy, not new decisions.
  assert.equal(hashState(fs.readFileSync('shared/engine.js', 'utf8')), saved.source.rules['shared/engine.js']);
  report.currentHard = currentHard;
  const snapshots = new Map();
  function take(key) {
    const original = saved.inputs[key].state;
    snapshots.set(key, hashState(original));
    return { ...structuredClone(original), rng: 17032026, config: { ...original.config, seed: undefined },
      log: [], simulatedKnockouts: {} };
  }
  const brief = (s, id) => {
    const p = s.players[id];
    return { id, tile: p.tile, hp: p.hp, maxHp: p.maxHp, gold: p.gold, checkpoint: p.lastCheckpoint,
      laps: p.laps, effects: p.effects, items: p.items, knockouts: s.simulatedKnockouts[id] || 0 };
  };
  function perform(s, type, ...args) {
    const next = E[type](s, ...args);
    assert.notEqual(next, s, 'Illegal counterfactual: ' + type + ' ' + JSON.stringify(args));
    return next;
  }
  function nextSeat(s, id) {
    for (let steps = 0; steps < s.players.length; steps++) {
      s = perform(s, 'endTurn');
      if (s.current === id) return s;
    }
    throw new Error('Seat never reached');
  }
  function walk(s, face) {
    const queue = [{ s: E.commitMove(E.rollDice(s, face)), path: [] }], results = [];
    for (let i = 0; i < queue.length; i++) {
      assert.ok(i < 10000, 'Unexpected movement branch explosion');
      const branch = queue[i];
      if (!['move', 'fork'].includes(branch.s.phase)) { results.push(branch); continue; }
      const choices = branch.s.phase === 'fork' ? branch.s.pending.forkOptions : [null];
      for (const choice of choices) queue.push({ s: E.advanceMove(branch.s, choice),
        path: choice ? [...branch.path, choice] : branch.path });
    }
    return results;
  }

  const launcherKey = 'work-2v2-4-625-AB:2651';
  const start = take(launcherKey), attacker = start.current, target = 2;
  const free = start.map.plots.filter(p => !start.fortresses.some(f => f.plotId === p.id));
  assert.equal(E.plantBuildBlock(start, 'cactus'), null);
  const built = perform(start, 'buildFortress', free[0].id, 'cactus', 'N');
  const launcher = built.fortresses.at(-1);
  const fired = perform(built, 'fireSniper', launcher.id, target);
  assert.equal(fired.simulatedKnockouts[target], 1);
  assert.equal(fired.players[attacker].gold, 501);
  assert.equal(fired.players[target].tile, 't106');
  report.launcher = { key: launcherKey, turn: start.turn, actualAction: saved.inputs[launcherKey].row.action,
    freePlots: free.length, before: brief(start, target), after: brief(fired, target),
    actorAfter: brief(fired, attacker), sequence: [
      { type: 'build', typeId: 'cactus', plotId: free[0].id, facing: 'N' },
      { type: 'fireSniper', fortressId: launcher.id, targetPlayerId: target }
    ], nextTargetTurn: [start, fired].map((s, index) => {
      const upcoming = nextSeat(s, target);
      return { variant: index ? 'build-and-fire' : 'pass', outcomes: [1, 2, 3, 4, 5, 6].flatMap(face =>
        walk(upcoming, face).map(branch => ({ face, path: branch.path, winner: branch.s.winner,
          target: brief(branch.s, target) }))) };
    }) };

  const cureKey = 'work-race-2-622-AB:714', cureStart = take(cureKey), actor = cureStart.current;
  const cureVariants = {
    'clear-root': s => perform(s, 'useItem', 'antidote', { effect: 'root' }),
    'clear-poison': s => perform(s, 'useItem', 'antidote', { effect: 'poison' }),
    'clear-root-buy-berry': s => {
      s = perform(s, 'useItem', 'antidote', { effect: 'root' });
      s = perform(s, 'buyItem', 'heal');
      return perform(s, 'useItem', 'heal', null);
    },
    'actual-root-snow-puff': s => {
      s = perform(s, 'useItem', 'antidote', { effect: 'root' });
      s = perform(s, 'buildFortress', 'p451', 'snow', 'S');
      return perform(s, 'buildFortress', 'p439', 'puff', 'N');
    },
    'root-berry-same-snow-puff': s => {
      s = perform(s, 'useItem', 'antidote', { effect: 'root' });
      s = perform(s, 'buyItem', 'heal');
      s = perform(s, 'useItem', 'heal', null);
      s = perform(s, 'buildFortress', 'p451', 'snow', 'S');
      return perform(s, 'buildFortress', 'p439', 'puff', 'N');
    },
    'clear-root-clear-poison-buy-berry': s => {
      s = perform(s, 'useItem', 'antidote', { effect: 'root' });
      s = perform(s, 'buyItem', 'antidote');
      s = perform(s, 'useItem', 'antidote', { effect: 'poison' });
      s = perform(s, 'buyItem', 'heal');
      return perform(s, 'useItem', 'heal', null);
    }
  };
  report.cures = { key: cureKey, turn: cureStart.turn, before: brief(cureStart, actor),
    shopOwned: cureStart.players[actor].shopOwned, variants: Object.entries(cureVariants).map(([name, apply]) => {
      const after = apply(cureStart), upcoming = nextSeat(after, actor);
      return { name, immediately: brief(after, actor), nextUpkeep: brief(upcoming, actor),
        outcomes: [1, 2, 3, 4, 5, 6].flatMap(face => walk(upcoming, face).map(branch => ({ face,
          path: branch.path, winner: branch.s.winner, actor: brief(branch.s, actor) }))) };
    }) };

  const earlyKey = 'work-2v2-4-631-BA:1038', earlyStart = take(earlyKey), runner = earlyStart.current;
  report.beforeStall = { key: earlyKey, turn: earlyStart.turn, before: brief(earlyStart, runner),
    shopOwned: earlyStart.players[runner].shopOwned,
    variants: ['slow', 'poison'].map(effect => {
      let after = perform(earlyStart, 'useItem', 'antidote', { effect });
      after = perform(after, 'buildFortress', 'p385', 'twinsun', 'N');
      const upcoming = nextSeat(after, runner);
      return { cured: effect, immediately: brief(after, runner), nextUpkeep: brief(upcoming, runner),
        outcomes: [1, 2, 3, 4, 5, 6].flatMap(face => walk(upcoming, face).map(branch => ({ face,
          path: branch.path, actor: brief(branch.s, runner) }))) };
    }) };

  const bankKey = 'work-2v2-4-631-BA:4800', bank = take(bankKey);
  const bought = perform(bank, 'buyItem', 'swap');
  const swapped = perform(bought, 'useItem', 'swap', { playerId: 0 });
  report.bank = { key: bankKey, turn: bank.turn, actualAction: saved.inputs[bankKey].row.action,
    freePlots: bank.map.plots.filter(p => !bank.fortresses.some(f => f.plotId === p.id)).length,
    buildable: require('../../shared/data').FORTRESSES.filter(d => !E.plantBuildBlock(bank, d.id)).map(d => d.id),
    ownFarms: bank.fortresses.filter(f => f.owner === bank.current && ['sunbud', 'twinsun'].includes(f.type)).length,
    warp: { actorBefore: brief(bank, bank.current), actorAfter: brief(swapped, bank.current),
      targetBefore: brief(bank, 0), targetAfter: brief(swapped, 0) },
    caveat: 'Enemy already holds Warp and may counter on a later turn; no guarantee of winning.' };
  for (const [key, before] of snapshots) assert.equal(hashState(saved.inputs[key].state), before);
  assert.equal(hashState(fs.readFileSync('shared/ai-hard.js', 'utf8')), currentHard);
});
const out = flags.out || 'docs/ai/hard/plant-budget-decision-probes.json';
fs.writeFileSync(out, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ out, launcher: report.launcher.nextTargetTurn.map(v => ({ variant: v.variant,
  outcomes: v.outcomes.length, targetWins: v.outcomes.filter(o => o.winner === 2).length })),
  cures: report.cures.variants.map(v => ({ name: v.name, gold: v.immediately.gold, nextHp: v.nextUpkeep.hp,
    outcomes: v.outcomes.length, knockouts: v.outcomes.filter(o => o.actor.knockouts).length })),
  beforeStall: report.beforeStall.variants.map(v => ({ cured: v.cured, nextHp: v.nextUpkeep.hp,
    outcomes: v.outcomes.length, knockouts: v.outcomes.filter(o => o.actor.knockouts).length })),
  bank: { freePlots: report.bank.freePlots, buildable: report.bank.buildable.length, ownFarms: report.bank.ownFarms } }, null, 2));
