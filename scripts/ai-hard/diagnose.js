// Replay one benchmark pairing and identify what erased progress on the board.
const assert = require('node:assert/strict');
const AI = require('../../shared/ai');
const { hashState, withRuntime } = require('../ai-baseline/runtime');
const { runMatch } = require('../ai-baseline/matches');
const { job, makeJobs } = require('./benchmark');

const args = process.argv.slice(2);
const includeOpening = args.includes('--opening');
const includeLauncherWindows = args.includes('--launcher-windows');
const mapFlag = args.find(arg => arg.startsWith('--maps='));
const lapsFlag = args.find(arg => arg.startsWith('--laps='));
const budgetFlag = args.find(arg => arg.startsWith('--budget='));
const budget = budgetFlag?.slice(9);
const selectedMaps = mapFlag?.slice(7).split(',');
const targetLaps = lapsFlag === undefined ? undefined : Number(lapsFlag.slice(7));
const [suite, mode, indexText, sizeText = '4'] = args.filter(arg =>
  !['--opening', '--launcher-windows', mapFlag, lapsFlag, budgetFlag].includes(arg));
assert.ok(budget === undefined || ['legacy', 'per-seat'].includes(budget));
const index = Number(indexText);
const size = Number(sizeText);
assert(['work', 'holdout'].includes(suite) && ['race', '2v2'].includes(mode) &&
  Number.isInteger(index) && index >= 0 && [2, 4].includes(size) &&
  (mode !== '2v2' || size === 4),
'Usage: node scripts/ai-hard/diagnose.js work|holdout race|2v2 <zero-based index> [2|4] [--opening] [--launcher-windows]');

function count(counts, key) {
  counts[key] = (counts[key] || 0) + 1;
}

function tally() {
  return { moves: 0, roots: 0, slows: 0, zeroNetMoves: 0, netTiles: 0, wipes: {},
    knockbacks: 0, thymeRewinds: 0, warpWindows: 0, usableWarpWindows: 0, items: {}, purchases: {} };
}

function progress(state, player, lapLength) {
  return player.laps * lapLength + (state.distToStart[player.tile] ?? 0);
}

function openingSnapshot(E, state, round) {
  return { round, turn: state.turn, players: state.players.map(player => {
    const plants = state.fortresses.filter(fort => fort.owner === player.id);
    const income = plants.reduce((sun, fort) => sun + (fort.disabledTurns ? 0 : E.fortDef(fort.type).income || 0),
      state.config.passiveIncome || 0);
    return { laps: player.laps, tile: player.tile, checkpoint: player.lastCheckpoint, hp: player.hp,
      maxHp: player.maxHp, gold: player.gold, income, shop: player.shopOwned, rerolls: player.rerolls,
      plants: plants.length, items: player.items };
  }) };
}

function diagnose(runtime, pair, swap) {
  const setup = job(runtime.D, pair, swap);
  const { E } = runtime;
  const total = setup.seats.map(tally);
  const afterTurn400 = setup.seats.map(tally);
  const combat = setup.seats.map(() => ({}));
  const damageSinceWipe = setup.seats.map(() => ({}));
  const lastDamage = [];
  const combatEvents = [];
  const samples = [];
  const launcherWindows = [];
  const actionWindows = [];
  const globalForts = [];
  const opening = includeOpening ? {
    timeline: [], seats: setup.seats.map(() => ({
      milestones: {}, moves: 0, netTiles: 0, naturalFaces: {}, namedFaces: {}, heal: 0, reRolls: 0,
      damage: {}, wipes: {}, gifts: {}
    }))
  } : undefined;
  const rounds = setup.seats.map(() => 0);
  const firstMoves = new Set([2, 5, 10, 20, 30, 50, 80]);
  let lapLength;
  let moveStart;
  let movePlayer;
  let lastWarpWindow = 0;
  let lastUsableWarp = 0;

  const track = (turn, id, change) => {
    change(total[id]);
    if (turn > 400) change(afterTurn400[id]);
  };
  const watch = apply => (...args) => E.observeCombat(event => combatEvents.push(event), () => apply(...args));
  const trackCombat = (event, movement) => {
    const { victim, lap, checkpoint, kind, amount, source, fortressId, plotId } = event;
    let segment;
    if (event.turn > 400) {
      segment = combat[victim][lap + ':' + checkpoint] ??= {
        damage: {}, knockbacks: {}, wipes: {}, damageBeforeWipes: {},
        movementWipes: 0, potentialBerrySaves: 0
      };
    }
    if (kind === 'knockback' && segment) {
      const key = fortressId ? source + ':' + fortressId + ':' + plotId : source;
      const loss = segment.knockbacks[key] ??= { hits: 0, steps: 0 };
      loss.hits++;
      loss.steps += amount;
    }
    if (kind === 'damage') {
      const hpLost = Math.max(0, Math.min(amount, event.hp + amount));
      if (opening) opening.seats[victim].damage[source] = (opening.seats[victim].damage[source] || 0) + hpLost;
      if (segment) segment.damage[source] = (segment.damage[source] || 0) + hpLost;
      damageSinceWipe[victim][source] = (damageSinceWipe[victim][source] || 0) + hpLost;
      lastDamage[victim] = source;
    }
    if (kind === 'wipe') {
      if (opening) count(opening.seats[victim].wipes, lastDamage[victim] || 'unknown');
      if (segment) {
        count(segment.wipes, lastDamage[victim] || 'unknown');
        for (const [key, hp] of Object.entries(damageSinceWipe[victim])) {
          segment.damageBeforeWipes[key] = (segment.damageBeforeWipes[key] || 0) + hp;
        }
        if (movement?.id === victim) {
          segment.movementWipes++;
          const heal = Math.min(E.itemDef('heal').heal, movement.maxHp - movement.hp);
          if (movement.items.heal > 0 && lastDamage[victim] !== 'chomper' && event.hp + heal > 0) {
            segment.potentialBerrySaves++;
          }
        }
      }
      damageSinceWipe[victim] = {};
      lastDamage[victim] = undefined;
    }
  };
  const run = runMatch({
    ...runtime,
    E: { ...E, advanceMove: watch(E.advanceMove), endTurn: watch(E.endTurn) },
    baselineHash: hashState,
    toRuntimeLevel: level => level,
    ai: { apply: watch(AI.apply), decide: (state, random) => AI.decide(state, { random, experimentalHard: true }) },
    onTransition(before, after, event) {
      const { turn, seat, action } = event;
      const actor = before.players[seat];
      const lines = after.log.filter(line => line.seq > before.logSeq);
      lapLength ??= Math.max(...Object.values(before.distToStart)) + 1;
      if (action?.type === 'move') {
        moveStart = progress(before, actor, lapLength);
        movePlayer = actor;
        track(turn, seat, row => {
          row.moves++;
          if (lines.some(line => line.text.includes('is rooted and cannot move'))) row.roots++;
          if (lines.some(line => line.text.includes('is slowed to'))) row.slows++;
        });
        if (opening) {
          const seatOpening = opening.seats[seat];
          seatOpening.moves++;
          count(before.chosenRoll ? seatOpening.namedFaces : seatOpening.naturalFaces, before.dice);
        }
      }
      if (includeLauncherWindows && turn > 400) {
        for (const shot of combatEvents) {
          const window = actionWindows[shot.victim];
          if (shot.kind !== 'damage' || !window || !shot.fortressId) continue;
          const fort = before.fortresses.find(plant => plant.id === shot.fortressId);
          if (!fort || !E.fortDef(fort.type).global) continue;
          window.shots++;
          if (shot.hp > 0) continue;
          const missingHp = 1 - shot.hp;
          launcherWindows.push({
            turn, victim: shot.victim, shooter: fort.owner, launcher: fort.id, checkpoint: shot.checkpoint,
            damage: shot.amount, shotsSinceAction: window.shots, hpAtEndOfAction: window.hp, missingHp,
            berryAvailable: window.berry, berryForSale: window.berryForSale,
            fitsOneBerry: missingHp <= Math.min(E.itemDef('heal').heal, window.healHeadroom),
            launcherExposedToOwnedRocket: window.exposed.includes(fort.id),
            launcherExposedToRocketForSale: window.exposedForSale.includes(fort.id)
          });
        }
        // Upkeep follows the last opportunity to use a Berry or remove a Launcher.
        if (after.turn !== turn && actor.aiLevel === 'hard') {
          globalForts.length = 0;
          for (const fort of before.fortresses) {
            if (fort.owner !== seat && E.fortDef(fort.type).global &&
                (before.gameMode !== '2v2' || before.players[fort.owner].team !== actor.team)) globalForts.push(fort);
          }
          const exposed = globalForts.filter(fort => E.rocketImpact(before, fort) === fort).map(fort => fort.id);
          const rocketForSale = !E.hasEffect(actor, 'nosniper') &&
            (!actor.usedItemThisTurn || E.isSpammable(E.itemDef('rocket'), before.config)) &&
            !E.itemBuyBlock(before, 'rocket');
          actionWindows[seat] = {
            hp: actor.hp, healHeadroom: actor.maxHp - actor.hp, shots: 0,
            berry: E.canUseItem(before, 'heal'), berryForSale: !E.itemBuyBlock(before, 'heal') &&
              (!actor.usedItemThisTurn || E.isSpammable(E.itemDef('heal'), before.config)),
            exposed: E.canUseItem(before, 'rocket') ? exposed : [],
            exposedForSale: rocketForSale ? exposed : []
          };
        }
      }
      combatEvents.forEach(change => trackCombat(change, movePlayer));
      combatEvents.length = 0;
      if (moveStart !== undefined && before.phase !== 'action' && ['action', 'gameover'].includes(after.phase)) {
        const delta = progress(after, after.players[seat], lapLength) - moveStart;
        track(turn, seat, row => {
          row.netTiles += delta;
          if (delta <= 0) row.zeroNetMoves++;
        });
        if (opening) opening.seats[seat].netTiles += delta;
        moveStart = undefined;
        movePlayer = undefined;
      }
      if (opening && !event.rejected) {
        const seatOpening = opening.seats[seat];
        if (action?.type === 'reroll') seatOpening.reRolls++;
        if (action?.type === 'useItem' && action.itemId === 'heal') {
          seatOpening.heal += after.players[seat].hp - actor.hp;
        }
        if (action?.type === 'buyShop') seatOpening.milestones.shop ??= turn;
        if (action?.type === 'build') seatOpening.milestones[action.typeId] ??= turn;
        if (after.eventSeq !== before.eventSeq && after.lastEvent?.playerId === seat) {
          count(seatOpening.gifts, after.lastEvent.kind);
        }
        if (after.turn !== turn) {
          rounds[seat]++;
          if (seat === setup.seats.length - 1 && firstMoves.has(rounds[seat])) {
            opening.timeline.push(openingSnapshot(E, after, rounds[seat]));
          }
        }
      }
      if (!event.rejected && action?.type === 'buyItem') track(turn, seat, row => count(row.purchases, action.itemId));
      if (!event.rejected && action?.type === 'useItem') track(turn, seat, row => count(row.items, action.itemId));
      for (const player of before.players) {
        const next = after.players[player.id];
        let previousReset = 0;
        lines.forEach((line, index) => {
          if (!line.text.startsWith(player.name + ' was wiped out')) return;
          const source = lines.slice(previousReset, index).findLast(entry =>
            entry.kind === 'hit' && (entry.text.includes(' hits ' + player.name + ' for ') ||
              entry.text.startsWith(player.name + ' ') || entry.text.endsWith(' lunges at ' + player.name + '!')) ||
            entry.text.startsWith(player.name + ' suffers '));
          const cause = source?.text.includes('Banana Launcher') ? 'launcher'
            : source?.text.includes('Chomper') ? 'chomper'
            : source?.text.includes('caught in the blast') ? 'mine'
            : source?.text.startsWith(player.name + ' suffers ') ? 'poison' : source ? 'other hit' : 'unattributed';
          track(turn, player.id, row => count(row.wipes, cause));
          previousReset = index + 1;
        });
        if (lines.some(line => line.text.startsWith(player.name + ' is knocked back '))) {
          track(turn, player.id, row => row.knockbacks++);
        }
        if (action?.typeId === 'thyme' && next.tile !== player.tile) track(turn, player.id, row => row.thymeRewinds++);
      }
      if (before.phase === 'rolled' || before.phase === 'action') {
        const rivalAtStart = before.players.some(player => player.id !== seat && player.alive &&
          (pair.mode !== '2v2' || player.team !== actor.team) &&
          player.tile === before.map.start && !E.pastLastCheckpoint(before, player));
        if (rivalAtStart && actor.tile !== before.map.start && E.mapHasCheckpoints(before)) {
          if (lastWarpWindow !== turn) {
            track(turn, seat, row => row.warpWindows++);
            lastWarpWindow = turn;
          }
          if (lastUsableWarp !== turn && E.canUseItem(before, 'swap')) {
            track(turn, seat, row => row.usableWarpWindows++);
            lastUsableWarp = turn;
          }
        }
      }
      if (after.turn !== turn && turn % 100 === 0) {
        samples.push({ turn, forts: after.fortresses.length, players: after.players.map(player => ({
          laps: player.laps, tile: player.tile, checkpoint: player.lastCheckpoint,
          hp: player.hp, gold: player.gold, warps: player.items.swap || 0
        })) });
      }
    },
    onComplete(state) {
      if (opening) opening.final = openingSnapshot(E, state, Math.floor((state.turn - 1) / setup.seats.length));
    }
  }, setup);
  return { id: run.id, seed: run.engineSeed, levels: setup.seats.map(seat => seat.level), outcome: run.outcome,
    total, afterTurn400, combatAfterTurn400: combat, samples, opening,
    ...(includeLauncherWindows ? { launcherWindows } : {}) };
}

withRuntime(true, runtime => {
  const pair = makeJobs(suite, 'full', [mode], 1, 1, index, selectedMaps, targetLaps, budget).find(entry => entry.size === size);
  if (pair.map === 'hard-negative') {
    runtime.D.MAPS[pair.map] = require('../../shared/maps')
      .buildMap({ ...require('../ui-fixtures/custom-negative.json'), id: pair.map });
  }
  const matches = [false, true].map(swap => diagnose(runtime, pair, swap));
  assert(matches.every(match => !['ai-error', 'stalled'].includes(match.outcome.status)), 'Replay stopped unexpectedly');
  console.log(JSON.stringify({ source: runtime.source.files, pair, matches }, null, 2));
});
