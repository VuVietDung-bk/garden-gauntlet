/*
 * Garden Gauntlet — experimental Hard policy.
 * Only engine actions change a simulated state. Every simulation starts with
 * its own RNG derived from the public turn and tile.
 */
(function (root) {
  'use strict';
  const D = typeof require !== 'undefined' ? require('./data.js') : root.GGData;
  const E = typeof require !== 'undefined' ? require('./engine.js') : root.GGEngine;
  const definitions = new Map(D.FORTRESSES.map(def => [def.id, def]));
  const fortDef = id => definitions.get(id) || E.fortDef(id);
  const BEAM_WIDTH = 3;
  const MAX_MOVEMENT_STEPS = 16;
  const MAX_SIMULATIONS = 192;
  const MAX_DISTANCE_STATES = 20000;
  const SAMPLES = 2;
  const SHORTLIST = 12;
  const MAX_PLOTS = 24;
  const MINE_CENTERS = 12;
  const RACE_PLAN_VALUE = 24;
  const TEAM_PLAN_VALUE = 48;
  const DEFAULT_INCOME_LIMIT = 400;
  const HEAVY_PLANTS = new Set(D.FORTRESSES.filter(d => d.cost >= 175 &&
    !d.income && !d.global && !d.resetAll && d.category !== 'wall').map(d => d.id));
  const UNGUARDED_HEAVY_CHANCE = 0.2;
  const STATUS_ROAD_GAPS = Object.freeze({ snow: 6, goopea: 6, witch: 6, bramble: 4 });
  const RACE_DELAY_PLANTS = new Set(['snow', 'bramble']);
  const MIN_PRODUCER_INCOME = Math.min(...D.FORTRESSES.filter(d => d.income > 0).map(d => d.income));
  const FACES = [1, 2, 3, 4, 5, 6];
  const EFFECT_WEIGHTS = { root: -4, detour: -2, slow: -2, poison: -2, buildlock: -1, nosniper: -1, shield: 2, haste: 2 };
  const graphs = new WeakMap();
  const recentLayouts = new Map();
  const MAX_RECENT_LAYOUTS = 8;

  function reverseDistances(reverse, bits, count, start, masks) {
    const distances = new Int32Array(count * masks).fill(-1);
    const queue = new Int32Array(distances.length);
    const goal = (masks - 1) * count + start;
    distances[goal] = 0;
    queue[0] = goal;
    let end = 1;
    for (let scan = 0; scan < end; scan++) {
      const current = queue[scan];
      const tile = current % count;
      const mask = Math.floor(current / count);
      const bit = bits[tile];
      if (bit && !(mask & bit)) continue;
      const prevWithout = (mask ^ bit) * count;
      const prevWith = mask * count;
      for (const prev of reverse[tile]) {
        const same = prevWith + prev;
        if (distances[same] < 0) {
          distances[same] = distances[current] + 1;
          queue[end++] = same;
        }
        const added = prevWithout + prev;
        if (bit && distances[added] < 0) {
          distances[added] = distances[current] + 1;
          queue[end++] = added;
        }
      }
    }
    return distances;
  }

  function graphFor(map, stats) {
    const previous = graphs.get(map);
    if (previous) {
      if (stats) stats.graphCache = 'sameMap';
      return previous;
    }
    // Games own distinct map objects. Use the full route and plot data so
    // rooms with the same map can share indexes without mixing custom layouts.
    const layout = JSON.stringify([map.start, map.requireCheckpoints, map.checkpoints,
      map.tiles.map(tile => [tile.id, tile.x, tile.y, tile.out]),
      map.plots.map(plot => [plot.id, plot.x, plot.y])]);
    const shared = recentLayouts.get(layout);
    if (shared) {
      recentLayouts.delete(layout);
      recentLayouts.set(layout, shared);
      graphs.set(map, shared);
      if (stats) stats.graphCache = 'sameLayout';
      return shared;
    }
    const count = map.tiles.length;
    const index = new Map(map.tiles.map((tile, i) => [tile.id, i]));
    const coordinates = new Map(map.tiles.map((tile, i) => [tile.x + ',' + tile.y, i]));
    const plotCells = new Set(map.plots.map(plot => plot.x + ',' + plot.y));
    const start = index.get(map.start);
    const forward = map.tiles.map(tile => tile.out.map(id => index.get(id)).filter(i => i !== undefined));
    const reverse = forward.map(() => []);
    forward.forEach((out, i) => out.forEach(next => reverse[next].push(i)));
    const checkpoints = map.requireCheckpoints ? [...new Set(map.checkpoints)] : [];
    const bits = new Uint16Array(count);
    const exact = checkpoints.length <= 8 && count * (2 ** checkpoints.length) <= MAX_DISTANCE_STATES;
    const toStart = reverseDistances(reverse, bits, count, start, 1);
    const cycle = forward[start].reduce((best, next) =>
      toStart[next] < 0 ? best : Math.min(best, 1 + toStart[next]), Infinity);
    let combined;
    let toCheckpoints;
    if (exact) {
      checkpoints.forEach((id, bit) => { bits[index.get(id)] = 1 << bit; });
      combined = reverseDistances(reverse, bits, count, start, 2 ** checkpoints.length);
    } else {
      // A custom map with many checkpoints uses a lower bound and a missing-checkpoint penalty.
      toCheckpoints = checkpoints.slice(0, 12).map(id => reverseDistances(reverse, bits, count, index.get(id), 1));
    }
    const origin = combined ? combined[start] : -1;
    const lap = origin > 0 ? origin : Number.isFinite(cycle) ? cycle : Math.max(1, count);
    const graph = { index, coordinates, plotCells, tiles: map.tiles, forward, checkpoints, bits, count, exact,
      combined, toStart, toCheckpoints, lap, reverse, coverage: new Map() };
    graphs.set(map, graph);
    recentLayouts.set(layout, graph);
    if (recentLayouts.size > MAX_RECENT_LAYOUTS) recentLayouts.delete(recentLayouts.keys().next().value);
    if (stats) stats.graphCache = 'built';
    return graph;
  }

  function finishDistance(graph, player) {
    const tile = graph.index.get(player.tile);
    const penalty = graph.lap + graph.count;
    if (tile === undefined) return penalty;
    if (graph.exact) {
      let mask = 0;
      for (const id of graph.checkpoints) if (player.cpVisited[id]) mask |= graph.bits[graph.index.get(id)];
      const remaining = graph.combined[mask * graph.count + tile];
      return remaining < 0 ? penalty : remaining || graph.lap;
    }
    let lowerBound = graph.toStart[tile];
    if (lowerBound < 0) return penalty;
    let missing = 0;
    graph.checkpoints.forEach((id, i) => {
      if (player.cpVisited[id]) return;
      missing++;
      if (i < graph.toCheckpoints.length) {
        const approach = graph.toCheckpoints[i][tile];
        const exit = graph.toStart[graph.index.get(id)];
        lowerBound = approach < 0 || exit < 0 ? penalty : Math.max(lowerBound, approach + exit);
      }
    });
    return lowerBound + Math.max(0, missing - 1) || graph.lap;
  }

  function sameSide(state, actor, player) {
    return E.areAllies(state,actor,player);
  }

  function limited(value) {
    return Math.max(-1, Math.min(1, value));
  }

  function effectValue(player, survival) {
    return player.effects.reduce((score, effect) => {
      if (survival && effect.effect === 'poison') return score - Math.min(18, (effect.power || 0) * Math.min(3, effect.turns) * 0.28);
      if (survival && effect.effect === 'vulnerable') return score - Math.min(9, (effect.power || 0) * 0.55);
      return score + (EFFECT_WEIGHTS[effect.effect] || (D.EFFECTS[effect.effect]?.good ? 0.5 : -0.5));
    }, 0);
  }

  function resources(player) {
    return player.gold / 4 + player.rerolls * 4 + Object.values(player.items).reduce((sum, amount) => sum + amount * 7, 0);
  }

  function progressChange(context, next) {
    context.progressChanges ??= new WeakMap();
    if (context.progressChanges.has(next)) return context.progressChanges.get(next);
    const { state, actor, graph } = context;
    const distances = context.distances ||= state.players.map(player => finishDistance(graph, player));
    const delta = (before, player) => (player.laps - before.laps) * graph.lap +
      distances[before.id] - finishDistance(graph, player);
    const after = next.players[actor.id];
    let progress = (after.laps - actor.laps) * graph.lap + context.remaining - finishDistance(graph, after);
    for (const ally of context.allies) progress += 0.55 * delta(ally, next.players[ally.id]);
    for (const rival of context.opponents) progress -= 0.22 * delta(rival, next.players[rival.id]);
    context.progressChanges.set(next, progress);
    return progress;
  }

  function raceLeadChange(context, next) {
    context.raceLeadChanges ??= new WeakMap();
    if (context.raceLeadChanges.has(next)) return context.raceLeadChanges.get(next);
    context.raceLeadOrigin ??= {
      own: Math.min(...[context.actor, ...context.allies].map(p => stepsToWin(context, p))),
      rival: context.opponents.length ? Math.min(...context.opponents.map(p => stepsToWin(context, p))) : 0
    };
    const own = context.raceLeadOrigin.own - Math.min(...[context.actor, ...context.allies].map(p =>
      stepsToWin(context, next.players[p.id])));
    const rival = context.opponents.length ?
      Math.min(...context.opponents.map(p => stepsToWin(context, next.players[p.id]))) - context.raceLeadOrigin.rival : 0;
    const change = own + rival;
    context.raceLeadChanges.set(next, change);
    return change;
  }

  function evaluate(context, next) {
    const { state, actor, graph } = context;
    if (next.winner !== null) return sameSide(next, actor, next.players[next.winner]) ? 130 : -130;
    const after = next.players[actor.id];
    const resets = next.simulatedKnockouts || {};
    const survival = state.gameMode === 'survival';
    if (survival && !after.alive) return -115;
    const start = context.actorScore ||= { material: resources(actor), effects: effectValue(actor, survival) };
    const hp = limited((after.hp - actor.hp) / Math.max(1, actor.maxHp));
    const material = limited((resources(after) - start.material) / 26);
    const effects = effectValue(after, survival) - start.effects;
    if (survival) {
      const losses = context.opponents.reduce((total, player) => total + (next.players[player.id].alive ? 0 : 1), 0);
      const healthRisk = (1 - after.hp / Math.max(after.maxHp, 1)) ** 2 - (1 - actor.hp / Math.max(actor.maxHp, 1)) ** 2;
      return 25 * losses + 15 * hp + 5 * material + 2 * effects - 25 * healthRisk;
    }
    const reset = Math.min(1, resets[actor.id] || 0);
    return 60 * limited(progressChange(context, next) / 12) - 25 * reset + 10 * hp + 5 * material + effects;
  }

  function publicSeed(state, actor, sample) {
    const source = state.turn + ':' + actor.id + ':' + actor.tile + ':' + sample;
    let seed = 2166136261;
    for (const ch of source) seed = Math.imul(seed ^ ch.charCodeAt(0), 16777619);
    return seed >>> 0 || 1;
  }

  function scenario(context, sample) {
    const { state, actor } = context;
    return {
      ...state, rng: publicSeed(state, actor, sample), config: { ...state.config, seed: undefined },
      log: [], lastEvent: null, simulatedKnockouts: {}
    };
  }

  function engineCall(context, action, state, ...args) {
    const build = action === E.buildFortress
      ? { type: 'build', plotId: args[0], typeId: args[1], facing: args[2] }
      : args[0]?.type === 'build' ? args[0] : null;
    if (build && state.current === context.actor.id && !allowsConstruction(context, state, build)) return null;
    if (context.calls >= Math.min(MAX_SIMULATIONS, context.simulationLimit ?? MAX_SIMULATIONS)) {
      context.capped = true;
      return null;
    }
    context.calls++;
    const result = action(state, ...args);
    if (result.rng !== state.rng) context.usedChance = true;
    return result;
  }

  function constructionRoll(context) {
    // One public, reproducible draw per seat/turn/map. Trying another plot,
    // buying an item, or searching deeper cannot reroll the 20% exception.
    return context.constructionRoll ??= E.rand({ rng: publicSeed(context.state,
      { id: context.actor.id, tile: context.state.map.id }, 'unguarded-heavy-v1') });
  }

  function statusSpacingBlocked(context, state, action) {
    const minimumGap = STATUS_ROAD_GAPS[action.typeId];
    if (!minimumGap) return false;
    context.statusSpacing ??= new WeakMap();
    if (!context.statusSpacing.has(state)) context.statusSpacing.set(state, new Map());
    const cache = context.statusSpacing.get(state);
    if (!cache.has(action.typeId)) {
      const starts = new Set();
      for (const fort of state.fortresses) if (fort.type === action.typeId &&
          sameSide(state, state.players[state.current], state.players[fort.owner]))
        for (const i of coverage(context.graph, fort, E.effRange(state, fort))) starts.add(i);
      const forbidden = new Set(starts);
      // Separate directed searches: do not invent a traversable route by
      // switching direction at a fork. The boundary itself is legal.
      for (const edges of [context.graph.forward, context.graph.reverse]) {
        let layer = [...starts];const seen = new Set(starts);
        for (let step = 1; step < minimumGap && layer.length; step++) {
          const next = [];
          for (const i of layer) for (const j of edges[i]) if (!seen.has(j)) {
            seen.add(j);forbidden.add(j);next.push(j);
          }
          layer = next;
        }
      }
      cache.set(action.typeId, forbidden);
    }
    const plot = state.map.plots.find(p => p.id === action.plotId);
    if (!plot) return true;
    const fort = { ...plot, plotId: plot.id, owner: state.current, type: action.typeId, facing: action.facing };
    return coverage(context.graph, fort, E.effRange(state, fort)).some(i => cache.get(action.typeId).has(i));
  }

  function batteryMembers(state, fort) {
    if (!['repeater', 'torch'].includes(fort.type)) return [];
    const friendly = f => sameSide(state, state.players[fort.owner], state.players[f.owner]);
    const torches = fort.type === 'torch' ? [fort] : state.fortresses.filter(f =>
      f.type === 'torch' && friendly(f) && plotDistance(f, fort) <= 1);
    const guns = state.fortresses.filter(f => f.type === 'repeater' && friendly(f) &&
      torches.some(t => plotDistance(t, f) <= 1));
    if (fort.type === 'repeater' && torches.length && !guns.some(f => f.plotId === fort.plotId)) guns.push(fort);
    return guns.length ? [...torches, ...guns] : [];
  }

  function tallCovers(state, fort) {
    return state.fortresses.some(w => fortDef(w.type).shieldAll && E.shieldLeftOf(w) > 0 &&
      sameSide(state, state.players[fort.owner], state.players[w.owner]) && E.shieldCovers(w, fort));
  }

  function raceDelayStage(context, state) {
    if (state.gameMode === 'survival') return { applicable: false, enabled: true };
    context.delayStages ??= new WeakMap();
    if (!context.delayStages.has(state)) {
      const opponents = context.opponents.map(p => state.players[p.id]).filter(E.targetable).map(p => {
        const remainingLap = finishDistance(context.graph, p);
        return { playerId: p.id, completedLaps: p.laps, remainingLap,
          eligible: state.targetLaps > 1 ? p.laps >= 1 : remainingLap * 5 <= context.graph.lap * 2 };
      });
      context.delayStages.set(state, { applicable: true, enabled: opponents.some(p => p.eligible),
        targetLaps: state.targetLaps, lapSteps: context.graph.lap,
        rule: state.targetLaps > 1 ? 'Opponent completed the first lap' : 'Opponent completed at least three fifths of the checkpoint route',
        opponents });
    }
    return context.delayStages.get(state);
  }

  function constructionBlock(context, state, action) {
    if (action.type !== 'build') return null;
    if (action.typeId === 'pea') {
      const mine = context.mineBlockBuilds?.get(actionKey(action));
      return mine && state.mines.some(m => m.owner === mine.owner && m.x === mine.x && m.y === mine.y && m.fuse === mine.fuse &&
        sameSide(state, state.players[state.current], state.players[m.owner])) ? null : 'pea-without-mine';
    }
    if (state.gameMode !== 'survival' && RACE_DELAY_PLANTS.has(action.typeId) &&
        !raceDelayStage(context, state).enabled) return 'early-race-delay';
    if (statusSpacingBlocked(context, state, action)) return 'status-spacing';
    const plot = state.map.plots.find(p => p.id === action.plotId);
    if (!plot) return 'missing-plot';
    const target = { ...plot, plotId: plot.id, type: action.typeId, owner: state.current, facing: action.facing };
    if (batteryMembers(state, target).some(f => !tallCovers(state, f))) return 'battery-without-tallnut';
    if (HEAVY_PLANTS.has(action.typeId) && constructionRoll(context) >= UNGUARDED_HEAVY_CHANCE &&
        E.rocketImpact(state, target) === target) return 'heavy-without-guard';
    return null;
  }

  function allowsConstruction(context, state, action) {
    return !constructionBlock(context, state, action);
  }

  function checkpointContinuation(context, state, score) {
    const actor = state.players[context.actor.id];
    if (state.gameMode !== 'race' || state.winner !== null ||
        actor.tile !== actor.lastCheckpoint || !E.mapHasCheckpoints(state) || E.plantBuildBlock(state, 'thyme')) return score;
    const occupied = new Set(state.fortresses.map(f => f.plotId));
    const plot = state.map.plots.find(p => !occupied.has(p.id));
    if (!plot) return score;
    const rewound = engineCall(context, E.buildFortress, state, plot.id, 'thyme', 'N');
    if (!rewound || rewound === state) return score;
    // Only add the continuation's gain. A large move or event already present
    // in `state` must not be counted a second time when considering Thyme.
    let gain = evaluate(context, rewound) - score;
    gain += 5 * (raceLeadChange(context, rewound) - raceLeadChange(context, state));
    gain -= 60 * (limited(progressChange(context, rewound) / 12) - limited(progressChange(context, state) / 12));
    gain += (rewound.players[actor.id].gold - actor.gold) * 0.036;
    for (const foe of context.opponents) gain +=
      (state.players[foe.id].hp - rewound.players[foe.id].hp) * 0.12 * rivalThreat(context, foe);
    if (gain > 0) context.checkpointPlans = (context.checkpointPlans || 0) + 1;
    return score + Math.max(0, gain);
  }

  function movementScore(context, initial, risk) {
    let frontier = [initial];
    let best = -Infinity;
    for (let step = 0; frontier.length && step <= MAX_MOVEMENT_STEPS; step++) {
      const next = [];
      for (const state of frontier) {
        if (state.phase !== 'move' && state.phase !== 'fork') {
          const score = checkpointContinuation(context, state, evaluate(context, state));
          if (score >= best && risk) {
            const safe = !state.simulatedKnockouts?.[context.actor.id];
            risk.safe = score === best ? risk.safe || safe : safe;
          }
          best = Math.max(best, score);
          continue;
        }
        if (step === MAX_MOVEMENT_STEPS) {
          const score = evaluate(context, state) - 2;
          if (risk && score > best) risk.safe = false;
          best = Math.max(best, score);
          continue;
        }
        // Forced detours run through advanceMove with no explicit choice. The
        // simulated RNG therefore decides which legal outgoing edge is taken.
        const branches = state.phase === 'fork' ? state.pending.forkOptions : [null];
        for (const tile of branches) {
          const outcome = engineCall(context, E.advanceMove, state, tile);
          if (!outcome) return null;
          next.push(outcome);
        }
      }
      if (next.length <= 1) {
        frontier = next;
      } else {
        const ranked = next.map(state => ({ state, score: evaluate(context, state) }));
        ranked.sort((a, b) => b.score - a.score);
        frontier = ranked.slice(0, BEAM_WIDTH).map(entry => entry.state);
      }
    }
    return Number.isFinite(best) ? best : null;
  }

  function preparedState(context, prep, sample) {
    const key = sample + ':' + JSON.stringify(prep);
    if (context.prepared.has(key)) return context.prepared.get(key);
    let sim = scenario(context, sample);
    if (prep.length) {
      const previous = preparedState(context, prep.slice(0, -1), sample);
      if (!previous) return null;
      const { id, target, buy } = prep[prep.length - 1];
      const equipped = buy ? engineCall(context, E.buyItem, previous, id) : previous;
      if (!equipped || buy && equipped === previous) return null;
      sim = engineCall(context, E.useItem, equipped, id, target);
      if (!sim || sim === equipped) return null;
    }
    context.prepared.set(key, sim);
    return sim;
  }

  function meanOutcome(context, prep, face, tile, risk) {
    let total = 0;
    for (let sample = 0; sample < SAMPLES; sample++) {
      context.usedChance = false;
      let sim = preparedState(context, prep, sample);
      if (!sim) return null;
      if (face !== null) {
        // An enumerated die face stands in for the public roll distribution.
        // Keep the event stream aligned across each face and candidate.
        sim = { ...sim, phase: 'rolled', dice: face, chosenRoll: false };
      }
      const first = tile !== null ? engineCall(context, E.advanceMove, sim, tile)
        : engineCall(context, E.commitMove, sim);
      if (!first) return null;
      const result = risk ? { safe: false } : undefined;
      const score = movementScore(context, first, result);
      if (score === null) return null;
      if (risk) {
        risk.samples++;
        risk.safe += Number(result.safe);
      }
      if (sample === 0 && !context.usedChance) return score;
      total += score;
    }
    return total / SAMPLES;
  }

  function distribution(context, prep) {
    const scores = [];
    for (const face of FACES) {
      const score = meanOutcome(context, prep, face, null);
      if (score === null) return null;
      scores.push(score);
    }
    return { scores, mean: scores.reduce((sum, value) => sum + value, 0) / FACES.length };
  }

  function winningWarp(context, state) {
    const { actor, opponents } = context;
    if (state.gameMode === 'survival' || actor.laps + 1 !== state.targetLaps ||
        actor.tile === state.map.start || !E.canUseItem(state, 'swap')) return null;
    const target = opponents.find(player => player.tile === state.map.start && !E.pastLastCheckpoint(state, player));
    return target ? { type: 'useItem', itemId: 'swap', target: { playerId: target.id } } : null;
  }

  function nearMissingCheckpoint(context, state, player) {
    let layer = [context.graph.index.get(player.tile)];
    const missing = new Set(E.missingCheckpoints(state, player));
    for (let step = 1; step <= 6 && layer.length; step++) {
      layer = [...new Set(layer.flatMap(index => context.graph.forward[index]))];
      if (layer.some(index => missing.has(context.graph.tiles[index].id))) return true;
    }
    return false;
  }

  function importantCure(context, state, player, effect) {
    if (state.gameMode === 'survival') return true;
    const status = E.hasEffect(player, effect);
    if (!status || D.EFFECTS[effect]?.good) return false;
    if (state.phase === 'action' && !remainingEffectAfterAction(state, player, effect)) return false;
    if (effect === 'root') return !(player.aegisStacks > 0);
    const remaining = stepsToWin(context, player);
    const finishPush = player.laps + 1 === state.targetLaps && remaining <= 18;
    if (effect === 'slow') {
      if (player.aegisStacks > 0) return false;
      if (finishPush || status.turns >= 3) return true;
      if (player.laps + 1 !== state.targetLaps) return false;
      return nearMissingCheckpoint(context, state, player);
    }
    const danger = context.threat || 0;
    if (effect === 'poison') {
      const tick = status.power || 0;
      return tick >= player.hp || danger + tick >= player.hp ||
        tick * Math.min(3, status.turns) >= Math.max(40, player.hp * 0.35);
    }
    if (effect === 'vulnerable') return danger + (status.power || 0) >= player.hp;
    if (effect === 'buildlock') return status.turns > 1 && player.gold >= 275;
    if (effect === 'unlucky') {
      const traffic = forecast(context.graph, [player]);
      const hazard = traffic.reduce((sum, chance, index) => sum +
        (['debuff', 'mixed'].includes(state.tileType[context.graph.tiles[index].id]) ? chance : 0), 0);
      return hazard >= 1.5 && (finishPush || player.hp <= 100);
    }
    return false;
  }

  function preroll(context) {
    const { state, actor } = context;
    const survival = state.gameMode === 'survival';
    // A real roll opens the Warp slot without changing anyone's position.
    if (actor.items.swap > 0 && winningWarp(context, { ...state, phase: 'rolled' })) return { type: 'roll' };
    if (survival && E.canUseItem(state, 'antidote')) {
      const effect = ['poison', 'vulnerable'].find(id => E.hasEffect(actor, id));
      if (effect && importantCure(context, state, actor, effect)) return { type: 'useItem', itemId: 'antidote', target: { effect } };
    }
    if (survival && actor.hp <= actor.maxHp - E.itemDef('heal').heal && actor.hp <= actor.maxHp * 0.7 && E.canUseItem(state, 'heal')) {
      return { type: 'useItem', itemId: 'heal', target: null };
    }
    const canWard = E.canUseItem(state, 'aegis');
    // Protection can break a control corridor anywhere on the route. Charge its
    // full price and compare actual movement rather than gating by finish distance.
    const acquireWard = !survival && (actor.items.aegis || 0) < 2 && !E.itemBuyBlock(state, 'aegis');
    const cureBuy = !actor.items.antidote && !E.itemBuyBlock(state, 'antidote');
    const cures = !survival && (E.canUseItem(state, 'antidote') || cureBuy)
      ? ['root', 'slow'].filter(effect => importantCure(context, state, actor, effect)) : [];
    const canGamble = E.canUseItem(state, 'gamble');
    const acquireGamble = state.gameMode === 'race' && !actor.items.gamble && !E.itemBuyBlock(state, 'gamble');
    if (!canWard && !acquireWard && !canGamble && !acquireGamble && !cures.length) return openingMine(context) || { type: 'roll' };
    const normal = distribution(context, []);
    if (!normal) return { type: 'roll' };
    let best = { action: { type: 'roll' }, score: normal.mean };
    for (const effect of cures) {
      const prep = { id: 'antidote', target: { effect }, ...(cureBuy ? { buy: true } : {}) };
      const cured = distribution(context, [prep]);
      if (!cured) continue;
      const score = cured.mean - (cureBuy ? E.itemDef('antidote').cost * 0.036 : 0);
      if (score > best.score) best = { action: cureBuy ? { type: 'buyItem', itemId: 'antidote' }
        : { type: 'useItem', itemId: 'antidote', target: { effect } }, score };
    }
    if (canGamble) {
      const max = Math.max(...normal.scores);
      const score = max - 4;
      if (score > best.score) {
        best = { action: { type: 'useItem', itemId: 'gamble', target: { steps: normal.scores.indexOf(max) + 1 } }, score };
      }
    }
    if (acquireGamble) {
      const cost = E.itemDef('gamble').cost;
      const face = normal.scores.indexOf(Math.max(...normal.scores)) + 1;
      // Recheck the chosen face after actually paying and consuming Gamble.
      // Otherwise a purchase could claim a Thyme continuation it can no longer fund.
      const checkpointPlans = context.checkpointPlans || 0;
      const paid = meanOutcome(context, [{ id: 'gamble', buy: true, target: { steps: face } }], null, null);
      const score = paid === null ? -Infinity : paid - cost * 0.036;
      const strategic = (context.checkpointPlans || 0) > checkpointPlans || paid === 130 ||
        actor.laps + 1 === state.targetLaps && context.remaining <= 12;
      if (strategic && score > best.score && score > normal.mean + 5) best = { action: { type: 'buyItem', itemId: 'gamble' }, score };
    }
    if (canWard || acquireWard) {
      const held = actor.items.aegis || 0;
      const price = E.itemDef('aegis').cost;
      const purchases = acquireWard ? Math.min(E.shopStockOf(actor, 'aegis'), Math.floor(actor.gold / price)) : 0;
      const maximum = Math.min(held + purchases, 2 - (actor.aegisStacks || 0));
      const stack = Array.from({ length: maximum }, (_, i) => ({ id: 'aegis', target: null, ...(i >= held ? { buy: true } : {}) }));
      const endangered = state.gameMode === 'race' && state.players.length > 2 &&
        actor.laps + 1 === state.targetLaps && normal.scores.filter(score => score < -12).length >= 2;
      const choices = maximum === 2 && (survival && actor.hp <= actor.maxHp * 0.7 || endangered) ? [2, 1]
        : Array.from({ length: maximum }, (_, i) => i + 1);
      for (const wards of choices) {
        const prep = stack.slice(0, wards);
        const warded = distribution(context, prep);
        if (!warded) break;
        const bought = prep.filter(item => item.buy).length;
        const score = warded.mean - 3 * wards - bought * price * 0.036;
        if (score > best.score) best = { action: prep[0].buy ? { type: 'buyItem', itemId: 'aegis' }
          : { type: 'useItem', itemId: 'aegis', target: null }, score };
      }
    }
    return ['aegis', 'antidote'].includes(best.action.itemId) ? best.action :
      openingMine(context, Math.max(0, best.score - normal.mean)) || best.action;
  }

  function rolled(context) {
    const { state, actor } = context;
    const warp = winningWarp(context, state);
    if (warp) return warp;
    const move = { type: 'move' };
    const canReroll = !state.chosenRoll && actor.rerolls > 0;
    const buyHeal = !actor.items.heal && !E.itemBuyBlock(state, 'heal');
    const canHeal = state.gameMode !== 'survival' && actor.maxHp - actor.hp >= 30 &&
      (actor.hp <= 160 || actor.laps + 1 === state.targetLaps) && (E.canUseItem(state, 'heal') || buyHeal);
    if (!canReroll && !canHeal) return move;
    const risk = canHeal ? { samples: 0, safe: 0 } : undefined;
    const current = meanOutcome(context, [], null, null, risk);
    if (current === null || current === 130) return move;
    let heal;
    if (risk && risk.safe < risk.samples) {
      const restored = { samples: 0, safe: 0 };
      const recovery = meanOutcome(context, [{ id: 'heal', target: null, ...(buyHeal ? { buy: true } : {}) }], null, null, restored);
      const paid = recovery === null ? -Infinity : recovery - (buyHeal ? E.itemDef('heal').cost * 0.036 : 0);
      if (restored.samples && restored.safe / restored.samples > risk.safe / risk.samples && paid > current + 3) heal = paid;
    }
    const reroll = canReroll && distribution(context, []);
    const rerollValue = reroll ? reroll.mean - 3 : -Infinity;
    if (heal !== undefined && heal >= rerollValue) return buyHeal ? { type: 'buyItem', itemId: 'heal' }
      : { type: 'useItem', itemId: 'heal', target: null };
    return rerollValue > current ? { type: 'reroll' } : move;
  }

  function fork(context) {
    const options = context.state.pending?.forkOptions || [];
    let tile = options[0];
    let high = -Infinity;
    for (const option of options) {
      const score = meanOutcome(context, [], null, option);
      if (score === null) break;
      if (score > high) {
        high = score;
        tile = option;
      }
    }
    return tile === undefined ? { type: 'endTurn' } : { type: 'fork', tileId: tile };
  }

  function forecast(graph, players, weight = () => 1) {
    const traffic = new Float64Array(graph.count);
    for (const player of players) {
      if (!E.targetable(player)) continue;
      let layer = new Map([[graph.index.get(player.tile), weight(player)]]);
      for (let step = 1; step <= 7 && layer.size; step++) {
        const next = new Map();
        for (const [index, chance] of layer) {
          const edges = graph.forward[index] || [];
          for (const dest of edges) next.set(dest, (next.get(dest) || 0) + chance / edges.length);
        }
        for (const [index, chance] of next) traffic[index] += chance * (8 - step) / 7;
        layer = next;
      }
    }
    return traffic;
  }

  function coverage(graph, fort, range) {
    const def = fortDef(fort.type), shape = def.directional ? fort.facing : def.area === 'plus' ? '+' : 'box';
    graph.coverageRecords ??= new WeakMap();
    const realRecord = typeof fort.id === 'string' && fort.id[0] === 'f';
    const record = realRecord && graph.coverageRecords.get(fort);
    if (record && record.shape === shape && record.x === fort.x && record.y === fort.y && record.range === range) return record.tiles;
    // Plant names do not change ray/plus/square geometry. The old 3,000-entry
    // cap was filled almost entirely by map-zone preparation on Large, leaving
    // real guns uncached for every subsequent decision.
    const key = shape + ':' + fort.x + ',' + fort.y + ':' + range;
    let tiles = graph.coverage.get(key);
    if (tiles) {
      if (realRecord) graph.coverageRecords.set(fort, { shape, x: fort.x, y: fort.y, range, tiles });
      return tiles;
    }
    const candidates = [];
    // In pathological configs, scanning the actual tiles bounds work by map size.
    if ((range * 2 + 1) ** 2 > graph.count) {
      graph.tiles.forEach((tile, index) => {
        if (E.coversTile(fort, tile.x, tile.y, range)) candidates.push(index);
      });
    } else {
      for (let x = fort.x - range; x <= fort.x + range; x++) {
        for (let y = fort.y - range; y <= fort.y + range; y++) {
          const index = graph.coordinates.get(x + ',' + y);
          if (index !== undefined && E.coversTile(fort, x, y, range)) candidates.push(index);
        }
      }
    }
    if (graph.coverage.size < Math.max(3000, graph.plotCells.size * 24)) graph.coverage.set(key, candidates);
    if (realRecord) graph.coverageRecords.set(fort, { shape, x: fort.x, y: fort.y, range, tiles: candidates });
    return candidates;
  }

  function coverageSet(graph, fort, range) {
    const tiles = coverage(graph, fort, range);
    graph.coverageSets ??= new WeakMap();
    if (!graph.coverageSets.has(tiles)) graph.coverageSets.set(tiles, new Set(tiles));
    return graph.coverageSets.get(tiles);
  }

  function attackBoard(context, state) {
    context.attackBoards ??= new WeakMap();
    if (!context.attackBoards.has(state)) {
      // Only Torchwood can modify another fortress's range or damage.
      const torches = state.fortresses.filter(fort => fort.type === 'torch');
      const key = JSON.stringify([state.gameMode, state.players.map(p => [p.id, p.team,
        E.hasEffect(p, 'rangeboost')?.power ?? null, !!E.hasEffect(p, 'rangeboost'),
        E.hasEffect(p, 'strong')?.power ?? null, !!E.hasEffect(p, 'strong')]),
      torches.map(f => [f.owner, f.x, f.y, f.disabledTurns])]);
      context.attackBoardLayouts ??= new Map();
      if (!context.attackBoardLayouts.has(key)) context.attackBoardLayouts.set(key,
        { players: state.players, gameMode: state.gameMode, fortresses: torches });
      context.attackBoards.set(state, context.attackBoardLayouts.get(key));
    }
    return context.attackBoards.get(state);
  }

  function attackStats(context, source, fort) {
    source = attackBoard(context, source);
    context.effectiveStats ??= new WeakMap();
    if (!context.effectiveStats.has(source)) context.effectiveStats.set(source, new Map());
    const cache = context.effectiveStats.get(source);
    context.realEffectiveStats ??= new WeakMap();
    if (!context.realEffectiveStats.has(source)) context.realEffectiveStats.set(source, new WeakMap());
    const records = context.realEffectiveStats.get(source), real = typeof fort.id === 'string' && fort.id[0] === 'f';
    if (real && records.has(fort)) return records.get(fort);
    const key = [fort.type, fort.owner, fort.x, fort.y].join(':');
    if (!cache.has(key)) cache.set(key, { range: E.effRange(source, fort), damage: E.effDamage(source, fort) });
    const stats = cache.get(key);
    if (real) records.set(fort, stats);
    return stats;
  }

  const rangeOf = (context, source, fort) => attackStats(context, source, fort).range;
  const damageOf = (context, source, fort) => attackStats(context, source, fort).damage;

  function ownThreat(context, state, player, localOnly = false) {
    const traffic = context.follow[player.id];
    if (!traffic) return 0;
    const source = attackBoard(context, state);
    return state.fortresses.reduce((total, fort) => {
      const def = fortDef(fort.type);
      // An opposing owner has an upkeep before our next move. A gun with
      // one round left can therefore fire even though it is unavailable now.
      if (sameSide(state, player, state.players[fort.owner]) || fort.cooldownLeft > 1 || fort.disabledTurns > 1 || !def.damage && !def.instakill) return total;
      if (def.global) {
        if (localOnly) return total;
        const owner = state.players[fort.owner];
        if (E.hasEffect(owner, 'nosniper')) return total;
        const targets = state.players.filter(target => E.targetable(target) && !sameSide(state, owner, target));
        return total + E.effDamage(state, fort) / Math.max(1, targets.length);
      }
      const crossing = coverage(context.graph, fort, rangeOf(context, source, fort)).reduce((sum, i) => sum + traffic[i], 0);
      const damage = def.instakill ? player.hp : damageOf(context, source, fort);
      return total + damage * Math.min(1, crossing) * (def.landOnly ? 0.28 : 1);
    }, 0);
  }

  function remainingEffectAfterAction(state, player, id) {
    const effect = E.hasEffect(player, id);
    if (!effect) return null;
    const def = D.EFFECTS[id];
    const expires = !def.persist && effect.turns <= 1 && (def.sameTurn || effect.appliedTurn < state.turn);
    return expires ? null : effect;
  }

  function forecastLaunchers(state, actor) {
    const damageByFort = new Map();
    if ((actor.aegisStacks || 0) >= 2) return { damage: 0, damageByFort };
    const launchers = state.fortresses.filter(fort => fort.owner !== actor.id && fort.cooldownLeft <= 3 &&
      fort.disabledTurns <= 2 && fortDef(fort.type).global);
    if (!launchers.length) return { damage: 0, damageByFort };
    const ranks = E.rankPlayers(state).filter(E.targetable);
    const vulnerable = remainingEffectAfterAction(state, actor, 'vulnerable')?.power || 0;
    let shield = remainingEffectAfterAction(state, actor, 'shield');
    let damage = 0;
    for (let offset = 1; offset < state.players.length; offset++) {
      const shooter = state.players[(actor.id + offset) % state.players.length];
      if (!E.targetable(shooter) || sameSide(state, actor, shooter)) continue;
      // Use the leading eligible rival as a forecast. Opponents can advance
      // or pick another target before their shot.
      if (ranks.find(rival => E.targetable(rival) && !sameSide(state, shooter, rival))?.id !== actor.id) continue;
      const fog = E.hasEffect(shooter, 'nosniper');
      for (const fort of launchers) {
        if (fort.owner !== shooter.id) continue;
        const hit = E.effDamage(state, fort) + vulnerable;
        if (!fog && fort.cooldownLeft <= 1 && fort.disabledTurns <= 1) {
          if (shield) shield = null;
          else damage += hit;
        }
        if (!fog || fog.turns === 1) damageByFort.set(fort.id, hit);
      }
    }
    return { damage, damageByFort };
  }

  function rocketWindowBonus(context, state, fortId) {
    const window = context.launcherWindow;
    const damage = window?.damageByFort.get(fortId);
    if (!damage) return 0;
    return window.damage >= state.players[state.current].hp ? Math.min(18, damage / 7) : Math.min(11, damage / 12);
  }

  function defensiveRocketPurchase(context, state) {
    const actor = state.players[state.current];
    if (!context.launcherWindow?.damageByFort.size || actor.items.rocket || E.hasEffect(actor, 'nosniper') ||
        (actor.usedItemThisTurn && !E.isSpammable(E.itemDef('rocket'), state.config))) return 0;
    const shields = { ...state, fortresses: enemyWalls(context, state) };
    for (const fort of state.fortresses) {
      if (context.launcherWindow.damageByFort.has(fort.id) && E.rocketImpact(shields, fort) === fort) {
        return 12 + rocketWindowBonus(context, state, fort.id);
      }
    }
    return 0;
  }

  function horizon(context) {
    const { state, graph } = context;
    if (state.gameMode === 'survival') return 9;
    return Math.min(14, ...state.players.filter(E.targetable).map(player =>
      Math.max(1, ((state.targetLaps - player.laps - 1) * graph.lap + finishDistance(graph, player)) / 3.5)
    ));
  }

  function rivalThreat(context, player) {
    if (context.state.gameMode === 'survival' || player.laps + 1 < context.state.targetLaps) return 1;
    return 1 + Math.max(0, 1 - finishDistance(context.graph, player) / 12);
  }

  function stepsToWin(context, player) {
    if (player.laps >= context.state.targetLaps) return 0;
    return (context.state.targetLaps - player.laps - 1) * context.graph.lap + finishDistance(context.graph, player);
  }

  function tacticalContext(context) {
    const { state, actor, graph, opponents } = context;
    context.attackBoards = new WeakMap();
    context.horizon = horizon(context);
    if (state.gameMode !== 'survival' && actor.laps + 1 === state.targetLaps) {
      const checkpoint = { ...actor, tile: actor.lastCheckpoint || state.map.start };
      const setback = finishDistance(graph, checkpoint) - context.remaining;
      if (setback >= 5) context.launcherWindow = { ...forecastLaunchers(state, actor), setback };
    }
    if (state.gameMode !== 'survival') {
      context.economyHorizon = Math.min(32, ...state.players.filter(E.targetable).map(player => stepsToWin(context, player) / 3.5));
    }
    if (state.gameMode === '2v2' || state.campaign?.runType === 'coop') {
      const side = [actor, ...context.allies];
      context.rivalLead = Math.min(...opponents.map(player => stepsToWin(context, player)));
      const ownLead = Math.min(...side.map(player => stepsToWin(context, player)));
      context.supportLag = stepsToWin(context, actor) - ownLead;
      // An ally near the finish benefits most from our clearing their next stretch.
      context.teamRoute = forecast(graph, side, player => 1 / (1 + (stepsToWin(context, player) - ownLead) / 12));
    }
    context.traffic = forecast(graph, opponents, player => context.rivalLead === undefined ? 1
      : 0.45 + 0.85 / (1 + (stepsToWin(context, player) - context.rivalLead) / 12));
    context.follow = { [actor.id]: forecast(graph, [actor]) };
    context.threat = ownThreat(context, state, actor);
    context.reserveFullWard = state.gameMode === 'race' && state.players.length > 2 &&
      actor.laps + 1 === state.targetLaps &&
      ownThreat(context, state, actor, true) >= Math.max(90, actor.hp * 0.45);
    context.forts = new Map(state.fortresses.map(fort => [fort.id, fort]));
    context.launchers = state.fortresses.filter(fort => fort.owner === actor.id && fortDef(fort.type).global).length;
    context.income = E.passiveIncome(state, actor);
    if (state.gameMode === 'race' && state.players.length === 2) {
      const [opponent] = opponents;
      const canCure = opponent.items.antidote > 0 || opponent.shopOwned &&
        E.shopStockOf(opponent, 'antidote') > 0 && opponent.gold >= E.itemDef('antidote').cost;
      if (canCure) context.disruptions = new Float64Array(graph.count);
    }
    context.density = new Float64Array(graph.count);
    const source = attackBoard(context, state);
    for (const fort of state.fortresses) {
      const def = fortDef(fort.type);
      if (fort.owner === actor.id && !fort.disabledTurns) context.income += def.income || 0;
      if (!sameSide(state, actor, state.players[fort.owner]) || !def.range || def.global) continue;
      const control = context.disruptions && def.fx?.kind === 'knockback' && !fort.disabledTurns;
      if (!def.damage && !control) continue;
      const damage = damageOf(context, source, fort);
      for (const i of coverage(graph, fort, rangeOf(context, source, fort))) {
        context.density[i] += damage;
        if (control) context.disruptions[i] += def.fx.amount / (1 + (fort.cooldownLeft || 0));
      }
    }
    context.income = E.adjustedIncome(actor, context.income);
    context.lanes = strategicLanes(context);
    context.mapTraffic = state.gameMode === 'survival' ? context.traffic : mapStrategy(context).traffic;
    return context;
  }

  // One complete public lap, independent of every runner's current position.
  // Branch mass splits and merges on the directed graph; START is credited by
  // the engine before attacks, so it is never an interception square.
  function mapStrategy(context) {
    if (context.mapStrategy) return context.mapStrategy;
    const { graph, state } = context;
    const signature = graph.tiles.map(t => state.tileType[t.id] || '').join(',');
    graph.mapStrategies ??= new Map();
    if (graph.mapStrategies.has(signature)) return context.mapStrategy = graph.mapStrategies.get(signature);
    const hazards = graph.tiles.map(t => ['debuff', 'mixed'].includes(state.tileType[t.id]) ? 1 : 0);
    let ahead = hazards.slice();
    const hazardRun = hazards.slice();
    for (let step = 1; step < 5; step++) {
      ahead = graph.forward.map(out => out.reduce((n, i) => n +
        (graph.tiles[i].id === state.map.start ? 0 : ahead[i]), 0) / Math.max(1, out.length));
      ahead.forEach((n, i) => { hazardRun[i] += n; });
    }
    const traffic = new Float64Array(graph.count), entries = new Map(), routes = [];
    let discardedMass = 0;
    let layer = [{ player: { tile: state.map.start, cpVisited: {}, laps: 0, effects: [] }, chance: 1, path: [] }];
    for (let step = 1; step <= graph.count * 2 && layer.length; step++) {
      const next = [];
      for (const node of layer) {
        const before = finishDistance(graph, node.player);
        const choices = [];
        for (const i of graph.forward[graph.index.get(node.player.tile)] || []) {
          const tile = graph.tiles[i];
          const cpVisited = graph.checkpoints.includes(tile.id) ? { ...node.player.cpVisited, [tile.id]: true } : node.player.cpVisited;
          const player = { ...node.player, tile: tile.id, cpVisited };
          const complete = tile.id === state.map.start && graph.checkpoints.every(id => cpVisited[id]);
          const remaining = complete ? 0 : finishDistance(graph, player);
          if (remaining <= before + 1) choices.push({ i, player, complete });
        }
        for (const { i, player, complete } of choices) {
          const chance = node.chance / choices.length;
          if (complete) { routes.push({ access: new Set(node.path), path: node.path, chance }); continue; }
          traffic[i] = Math.min(1, traffic[i] + chance);
          let checkpoint = 0, edge = [i];
          if (!graph.checkpoints.includes(player.tile)) for (let distance = 1; distance <= 2; distance++) {
            edge = [...new Set(edge.flatMap(j => graph.forward[j]))];
            if (edge.some(j => graph.checkpoints.includes(graph.tiles[j].id))) {
              checkpoint = 1.2 - distance * 0.2; break;
            }
          }
          const finish = graph.toStart[i] > 0 && graph.toStart[i] <= 6 ? 1 : 0;
          const hazardous = hazardRun[i] >= 2.5 ? hazardRun[i] / 5 : 0;
          if (finish || checkpoint || hazardous) {
            const prior = entries.get(i);
            if (prior) prior.chance = Math.min(1, prior.chance + chance);
            else entries.set(i, { index: i, player, chance, readinessWindow: 2,
              finish, checkpoint, hazards: hazardous });
          }
          next.push({ player, chance, path: [...node.path, i] });
        }
      }
      discardedMass += next.slice(512).reduce((n, node) => n + node.chance, 0);
      layer = next.slice(0, 512);
    }
    const profile = { traffic, routes, entries: [...entries.values()], hazardRun,
      cacheId: graph.nextStrategyId = (graph.nextStrategyId || 0) + 1,
      unresolvedMass: discardedMass + layer.reduce((n, node) => n + node.chance, 0) };
    if (graph.mapStrategies.size >= 8) graph.mapStrategies.delete(graph.mapStrategies.keys().next().value);
    graph.mapStrategies.set(signature, profile);
    return context.mapStrategy = profile;
  }

  function strategicLanes(context) {
    if (context.state.gameMode === 'survival') return [];
    const entries = mapStrategy(context).entries;
    return context.opponents.map(player => ({ rival: player.id, permanent: true,
      cures: player.items.antidote > 0 || player.shopOwned && E.shopStockOf(player, 'antidote') > 0 &&
        player.gold >= E.itemDef('antidote').cost,
      wards: Math.min(2, (player.items.aegis || 0) + (player.shopOwned ? Math.min(E.shopStockOf(player, 'aegis'),
        Math.floor(player.gold / E.itemDef('aegis').cost)) : 0)), entries }));
  }

  // Immediate opportunities are separate from the permanent map layout. These
  // public next-move paths are an eligibility forecast, not an engine replay:
  // other guns, land events and opponents' purchases may change the encounter.
  function immediateRoutes(context) {
    if (context.immediateRoutes) return context.immediateRoutes;
    const { state, graph } = context;
    const rivals = [];
    for (const rival of context.opponents) {
      const routes = [];
      for (const face of FACES) {
        const preview = engineCall(context, E.commitMove,
          { ...scenario(context, 0), current: rival.id, phase: 'rolled', dice: face });
        if (!preview) break;
        const steps = Math.min(MAX_MOVEMENT_STEPS, preview.phase === 'move' ? preview.pending.stepsLeft : 0);
        let layer = [{ player: rival, path: [], chance: 1 / 6 }];
        for (let step = 0; step < steps && layer.length; step++) {
          const next = [];
          for (const node of layer) {
            const before = stepsToWin(context, node.player), choices = [];
            for (const index of graph.forward[graph.index.get(node.player.tile)] || []) {
              const tile = graph.tiles[index];
              const cpVisited = graph.checkpoints.includes(tile.id) ? { ...node.player.cpVisited, [tile.id]: true } : node.player.cpVisited;
              let player = { ...node.player, tile: tile.id, cpVisited };
              if (tile.id === state.map.start && graph.checkpoints.every(id => cpVisited[id]))
                player = { ...player, laps: player.laps + 1, cpVisited: {} };
              if (stepsToWin(context, player) <= before + 1) choices.push({ index, player });
            }
            if (!choices.length) { routes.push(node); continue; }
            for (const entry of choices) {
              const branch = { player: entry.player, chance: node.chance / choices.length,
                path: [...node.path, entry] };
              if (entry.player.laps >= state.targetLaps) {
                // Winning START cannot be intercepted by an attack there.
                branch.path.pop(); branch.finished = true; routes.push(branch);
              } else next.push(branch);
            }
          }
          layer = next.slice(0, 512);
        }
        routes.push(...layer);
      }
      rivals.push({ rival, routes });
    }
    return context.immediateRoutes = rivals;
  }

  function immediateAttackValue(context, state, fort) {
    const empty = { value: 0, targets: [] }, def = fortDef(fort.type);
    if (state.gameMode === 'survival' || def.global || !def.range || def.arm || fort.disabledTurns ||
        fort.cooldownLeft || def.uses && (fort.usesLeft ?? def.uses) <= 0 || !def.fx && !def.damage) return empty;
    context.immediateValues ??= new WeakMap();
    if (!context.immediateValues.has(state)) context.immediateValues.set(state, new Map());
    const cache = context.immediateValues.get(state), source = attackBoard(context, state);
    const range = rangeOf(context, source, fort), damage = damageOf(context, source, fort);
    const key = [fort.type, fort.plotId, fort.x, fort.y, fort.facing, range, damage].join(':');
    if (cache.has(key)) return cache.get(key);
    if (!def.fx && context.opponents.every(rival => damage < rival.hp)) { cache.set(key, empty); return empty; }
    const tiles = coverage(context.graph, fort, range), access = coverageSet(context.graph, fort, range), targets = [];
    context.immediateGeometry ??= new WeakMap();
    if (!context.immediateGeometry.has(tiles)) context.immediateGeometry.set(tiles, new Map());
    const geometry = context.immediateGeometry.get(tiles), landOnly = !!def.landOnly;
    if (!geometry.has(landOnly)) geometry.set(landOnly, immediateRoutes(context).map(({ rival, routes }) => ({ rival,
      hits: routes.flatMap(route => {
        const hit = landOnly ? route.finished ? null : route.path.at(-1) : route.path.find(entry => access.has(entry.index));
        return hit && access.has(hit.index) ? [{ hit, chance: route.chance, finished: !!route.finished }] : [];
      })
    })));
    let value = 0;
    let readyChance = 1;
    const ordered = geometry.get(landOnly).slice().sort((a, b) =>
      (a.rival.id - state.current + state.players.length) % state.players.length -
      (b.rival.id - state.current + state.players.length) % state.players.length);
    for (const { rival, hits } of ordered) {
      let hitChance = 0, lostSteps = 0, consequence = 0, knockoutChance = 0;
      const cure = rival.items.antidote > 0 || rival.shopOwned && !E.hasEffect(rival, 'curse') &&
        E.shopStockOf(rival, 'antidote') > 0 && rival.gold >= E.itemDef('antidote').cost;
      const ward = rival.items.aegis > 0 || rival.shopOwned && E.shopStockOf(rival, 'aegis') > 0 &&
        rival.gold >= E.itemDef('aegis').cost;
      for (const { hit, chance, finished } of hits) {
        hitChance += chance;
        let control = 0;
        if (def.fx?.kind === 'knockback') {
          const backward = pushbackRoute(context, state, hit.index, def.fx.amount);
          const destination = backward.at(-1);
          const delay = destination === undefined ? 0 : Math.max(0, finishDistance(context.graph,
            { ...hit.player, tile: context.graph.tiles[destination].id }) - finishDistance(context.graph, hit.player));
          lostSteps += chance * delay;
          control += delay * 5;
          const revisited = new Set(backward.flatMap(index => strategicNetwork(context, state).byTile[index]));
          for (const other of revisited) if (other.fort.plotId !== fort.plotId &&
              Math.max(other.fort.cooldownLeft || 0, other.def.cooldown || 1) <= 3) {
            control += Math.min(8, other.damage * 0.12);
            if (['root', 'slow', 'poison'].includes(other.def.fx?.effect)) control += cure ? 2 : 5;
          }
        } else if (def.fx && !finished && !E.hasEffect(rival, def.fx.effect)) {
          if (def.fx.effect === 'root') control += cure ? 4 : 14;
          if (def.fx.effect === 'slow') control += cure ? 2 : 8;
          if (def.fx.effect === 'poison') control += (def.fx.power || 0) * Math.min(3, def.fx.turns) * (cure ? 0.10 : 0.35);
          if (def.fx.effect === 'unlucky') control += mapStrategy(context).hazardRun[hit.index] * (cure ? 2 : 7);
        }
        const lethal = damage >= rival.hp && !E.hasEffect(rival, 'shield');
        knockoutChance += chance * Number(lethal);
        consequence += chance * (control * (ward ? 0.5 : 1) + (lethal ? 25 : Math.min(12, damage * 0.12)));
      }
      // A concrete immediate window needs meaningful control or a possible KO;
      // a runner merely standing near a harmless firing line is insufficient.
      if (hitChance * readyChance >= 0.75 && consequence >= 12 &&
          (lostSteps >= 3 || knockoutChance >= 0.5 || !cure && def.fx?.kind !== 'knockback' && consequence >= 20)) {
        value += consequence * readyChance;
        targets.push({ playerId: rival.id, hitChance: hitChance * readyChance,
          meanLostSteps: lostSteps * readyChance, knockoutChance: knockoutChance * readyChance,
          consequence: consequence * readyChance,
          assumptions: 'Uniform six dice and plausible forks; earlier opponents can consume the charge; no intervening purchases, guns or land events.' });
      }
      // A plant recharging after an earlier runner cannot fire afresh at every
      // later opponent. The old FFA sum counted the same charge several times.
      if (def.cooldown > 0 || def.uses) readyChance *= Math.max(0, 1 - hitChance);
    }
    const result = { value: Math.min(65, value), targets };
    cache.set(key, result);
    return result;
  }

  function pushbackRoute(context, state, index, amount) {
    context.pushbackRoutes ??= new Map();
    const key = index + ':' + amount;
    if (context.pushbackRoutes.has(key)) return context.pushbackRoutes.get(key);
    const route = [];
    let id = context.graph.tiles[index].id;
    for (let step = 0; step < amount && id !== state.map.start; step++) {
      const predecessors = state.rev[id] || [];
      let best, distance = Infinity;
      for (const previous of predecessors) {
        const candidate = state.distToStart[previous];
        if (candidate !== undefined && candidate < distance) { best = previous; distance = candidate; }
      }
      id = best ?? predecessors[0];
      if (id === undefined) break;
      route.push(context.graph.index.get(id));
    }
    context.pushbackRoutes.set(key, route);
    return route;
  }

  function strategicNetwork(context, state) {
    context.strategicNetworks ??= new WeakMap();
    if (context.strategicNetworks.has(state)) return context.strategicNetworks.get(state);
    const members = [];
    const source = attackBoard(context, state);
    for (const fort of state.fortresses) {
      const def = fortDef(fort.type);
      if (!sameSide(state, context.actor, state.players[fort.owner]) || def.global || !def.range ||
          !def.damage && !def.fx || fort.disabledTurns > context.horizon) continue;
      members.push({ fort, def, range: rangeOf(context, source, fort), damage: damageOf(context, source, fort) });
    }
    const key = JSON.stringify(members.map(({ fort, range, damage }) => [fort.type, fort.owner, fort.plotId,
      fort.x, fort.y, fort.facing, fort.cooldownLeft || 0, fort.disabledTurns || 0, fort.usesLeft, range, damage]));
    context.strategicNetworkLayouts ??= new Map();
    let network = context.strategicNetworkLayouts.get(key);
    if (!network) {
      network = members;
      network.byTile = Array.from({ length: context.graph.count }, () => []);
      network.byFort = new WeakMap();
      context.graph.memberTokens ??= new Map();
      const tokens = context.graph.memberTokens;
      for (const member of network) {
        const f = member.fort;
        const tokenKey = JSON.stringify([f.type, f.owner, f.plotId, f.x, f.y, f.facing,
          f.cooldownLeft || 0, f.disabledTurns || 0, f.usesLeft, member.range, member.damage]);
        if (!tokens.has(tokenKey)) {
          tokens.set(tokenKey, context.graph.nextMemberToken = (context.graph.nextMemberToken || 0) + 1);
          if (tokens.size > 20000) tokens.delete(tokens.keys().next().value);
        }
        member.token = tokens.get(tokenKey);
        network.byFort.set(member.fort, member);
        member.access = coverageSet(context.graph, member.fort, member.range);
        for (const index of member.access) network.byTile[index].push(member);
      }
      network.tileKeys = network.byTile.map(members => members.map(m => m.token).join(','));
      context.strategicNetworkLayouts.set(key, network);
    }
    context.strategicNetworks.set(state, network);
    return network;
  }

  function strategicAttackValue(context, state, fort, source = attackBoard(context, state)) {
    const def = fortDef(fort.type);
    if (!context.lanes?.length || def.global || !def.range || !def.damage && !def.fx ||
        !sameSide(state, context.actor, state.players[fort.owner])) return 0;
    const effectiveRange = rangeOf(context, source, fort);
    const accessTiles = coverage(context.graph, fort, effectiveRange);
    const profile = mapStrategy(context);
    profile.coveredEntries ??= new WeakMap();
    if (!profile.coveredEntries.has(accessTiles)) {
      const access = coverageSet(context.graph, fort, effectiveRange);
      profile.coveredEntries.set(accessTiles, profile.entries.filter(entry => access.has(entry.index)));
    }
    const relevantEntries = profile.coveredEntries.get(accessTiles);
    if (!relevantEntries.length) return 0;
    const network = strategicNetwork(context, state);
    const canonical = source === attackBoard(context, state) && network.byFort.get(fort);
    if (canonical && network.gardenScores?.has(canonical.token)) return network.gardenScores.get(canonical.token);
    context.strategicAttacks ??= new WeakMap();
    if (!context.strategicAttacks.has(network)) context.strategicAttacks.set(network, new Map());
    const cache = context.strategicAttacks.get(network);
    const range = canonical ? canonical.range : effectiveRange;
    const damage = canonical ? canonical.damage : damageOf(context, source, fort);
    const key = [fort.type, fort.owner, fort.x, fort.y, fort.plotId, fort.facing, range, damage,
      fort.cooldownLeft || 0, fort.disabledTurns || 0, fort.usesLeft ?? def.uses].join(':');
    if (cache.has(key)) return cache.get(key);
    const dependency = attackDependencies(context, state, fort, range);
    const access = dependency.access;
    context.strategicCachePrefix ??= mapStrategy(context).cacheId + '|' + JSON.stringify([
      context.horizon, context.lanes.map(lane => [!!lane.cures, lane.wards])]);
    const poolName = canonical ? 'strategicRealValues' : 'strategicProposedValues';
    context.graph[poolName] ??= new Map();
    const localCache = context.graph[poolName];
    const localKey = context.strategicCachePrefix + '|' + key + '|' + dependency.indexes.map(i => network.tileKeys[i]).join('|');
    if (localCache.has(localKey)) {
      const value = localCache.get(localKey);
      cache.set(key, value);
      return value;
    }
    let total = 0;
    for (const lane of context.lanes) {
      let best = 0;
      for (const entry of relevantEntries) {
        if (!access.has(entry.index) || (fort.cooldownLeft || 0) > entry.readinessWindow || (fort.disabledTurns || 0) > entry.readinessWindow) continue;
        const victim = entry.player;
        const cures = lane.cures;
        // A fixed two-turn readiness window describes a prepared emplacement,
        // not a runner's ETA. Held/buyable charms reduce control's reliability;
        // expired stacks never grant a free ward on the next crossing.
        const wardChance = entry.readinessWindow <= 2 ? lane.wards >= 2 ? 0.65 : lane.wards ? 0.45 : 0 : 0;
        const damageChance = lane.wards >= 2 ? wardChance : 0;
        const urgency = entry.finish * 1.5 + entry.checkpoint + entry.hazards * 0.6;
        const time = 1 / (1 + Math.max(0, entry.readinessWindow - 1) * 0.32);
        let value = (1 - damageChance) * Math.min(16, damage * 0.20) * urgency;
        let control = 0;
        const effect = def.fx?.effect;
        if (def.fx?.kind === 'knockback') {
          const route = pushbackRoute(context, state, entry.index, def.fx.amount);
          const destination = route.at(-1);
          entry.delays ??= {};
          const delay = entry.delays[def.fx.amount] ??= destination === undefined ? 0 : Math.max(0, finishDistance(context.graph,
            { ...victim, tile: context.graph.tiles[destination].id }) - finishDistance(context.graph, victim));
          let refire = 0;
          const exposed = new Set(route.flatMap(index => network.byTile[index]));
          for (const other of exposed) {
            if (other.fort.plotId === fort.plotId) continue;
            // Backward movement never fires plants. Only a later forward
            // crossing can re-trigger them, and their cooldown still matters.
            const ready = Math.max(other.fort.cooldownLeft || 0, other.def.cooldown || 1);
            if (ready > entry.readinessWindow + 1) continue;
            refire += other.damage * 0.12;
            if (other.def.fx?.effect === 'root' || other.def.fx?.effect === 'slow') refire += cures ? 2 : 6;
            if (other.def.fx?.effect === 'poison') refire += 3;
          }
          control += delay * 5 * urgency + Math.min(20, refire);
        } else if (effect) {
          const crossing = network.byTile[entry.index];
          const duplicate = crossing.some(other => other.fort.plotId !== fort.plotId && other.def.fx?.effect === effect);
          const marginal = duplicate || E.hasEffect(victim, effect) ? 0.2 : 1;
          if (effect === 'unlucky') control += entry.hazards * 24 * (cures ? 0.45 : 1) * marginal;
          if (effect === 'root' || effect === 'slow') {
            control += (effect === 'root' ? 10 : 5) * urgency * (cures ? 0.35 : 1) * marginal;
            control += Math.min(10, crossing.reduce((sum, other) => sum + (
              other.fort.plotId !== fort.plotId ? other.damage * 0.08 : 0), 0)) * marginal;
          }
          if (effect === 'poison') control += Math.min(5, context.horizon - entry.readinessWindow) * marginal;
        }
        value += control * (1 - wardChance);
        if (def.landOnly) value *= 0.28;
        if (def.consumable) value *= 0.65;
        if (def.uses && (fort.usesLeft ?? def.uses) <= 0) value = 0;
        best = Math.max(best, value * entry.chance * time);
      }
      total += best;
    }
    const value = Math.min(65, total);
    cache.set(key, value);
    localCache.set(localKey, value);
    if (localCache.size > 4000) localCache.delete(localCache.keys().next().value);
    return value;
  }

  function attackDependencies(context, state, fort, range) {
    context.attackDependencies ??= new Map();
    const key = [fort.type, fort.x, fort.y, fort.facing, range].join(':');
    if (context.attackDependencies.has(key)) return context.attackDependencies.get(key);
    const access = coverageSet(context.graph, fort, range), indexes = new Set(access);
    const def = fortDef(fort.type);
    if (def.fx?.kind === 'knockback') for (const i of access)
      for (const previous of pushbackRoute(context, state, i, def.fx.amount)) indexes.add(previous);
    const dependency = { access, indexes: [...indexes] };
    context.attackDependencies.set(key, dependency);
    return dependency;
  }

  function strategicGardenValue(context, state) {
    if (!context.lanes?.length) return 0;
    context.strategicGardenValues ??= new WeakMap();
    const network = strategicNetwork(context, state);
    if (!context.strategicGardenValues.has(network)) {
      const baseline = strategicNetwork(context, context.state);
      if (network !== baseline) strategicGardenValue(context, context.state);
      const changed = network === baseline ? null : new Set(network.tileKeys
        .flatMap((key, i) => key === baseline.tileKeys[i] ? [] : [i]));
      network.gardenScores = new Map();
      let total = 0;
      for (const member of network) {
        // Most hypothetical actions alter one plot. Only guns whose coverage
        // or pushback return route touches changed members need reappraisal.
        const inherited = changed && baseline.gardenScores.has(member.token) &&
          !attackDependencies(context, state, member.fort, member.range).indexes.some(i => changed.has(i));
        const value = inherited ? baseline.gardenScores.get(member.token) : strategicAttackValue(context, state, member.fort);
        network.gardenScores.set(member.token, value);
        total += value;
      }
      context.strategicGardenValues.set(network, total);
    }
    return context.strategicGardenValues.get(network);
  }

  function strategicSupportValue(context, state, support) {
    if (!context.lanes?.length || support.disabledTurns > 0) return 0;
    const def = fortDef(support.type);
    if (def.category !== 'wall' && support.type !== 'torch') return 0;
    if (def.category === 'wall' && !E.shieldLeftOf(support)) return 0;
    context.supportValues ??= new WeakMap();
    if (!context.supportValues.has(state)) context.supportValues.set(state, new WeakMap());
    const cache = context.supportValues.get(state);
    if (cache.has(support)) return cache.get(support);
    let value = 0;
    for (const fort of nearbyPlants(context, state, support)) {
      if (!sameSide(state, context.actor, state.players[fort.owner]) ||
          !['attack', 'trap'].includes(fortDef(fort.type).category)) continue;
      if (support.type === 'torch') {
        if (fortDef(fort.type).category !== 'attack' || nearbyPlants(context, state, fort).some(other =>
            other.type === 'torch' && other.plotId !== support.plotId && !other.disabledTurns &&
            sameSide(state, context.actor, state.players[other.owner]))) continue;
        const bare = { ...attackBoard(context, state), fortresses: [] };
        value += Math.max(0, strategicAttackValue(context, state, fort, { ...bare, fortresses: [support] }) -
          strategicAttackValue(context, state, fort, bare));
      } else if (!nearbyPlants(context, state, fort).some(other => other.plotId !== support.plotId &&
          fortDef(other.type).category === 'wall' && E.shieldLeftOf(other) > 0 &&
          sameSide(state, context.actor, state.players[other.owner]))) {
        value += strategicAttackValue(context, state, fort) * 0.35;
      }
    }
    const result = Math.min(20, value);
    cache.set(support, result);
    return result;
  }

  function hostilePressure(def) {
    if (def.fx?.kind === 'knockback') return 18 * def.fx.amount;
    if (def.fx?.effect === 'root') return 74;
    if (def.fx?.effect === 'slow') return 38;
    if (def.fx?.effect === 'poison') return (def.fx.power || 0) * (def.fx.turns || 0);
    if (def.steal) return 28;
    return def.instakill ? 58 : 0;
  }

  function hazardPressure(context) {
    if (context.hazardPressure !== undefined) return context.hazardPressure;
    let total = 0, weight = 0;
    for (const family of D.DEBUFFS) {
      const sum = family.tiers.reduce((n, tier) => n + tier.w, 0);
      for (const tier of family.tiers) {
        const fx = tier.fx, w = family.family_w * tier.w / sum;
        // Expected direct/poison injury and lost buying power. Movement loss
        // is deliberately not a positive damage source in Survival.
        const injury = fx.kind === 'damage' ? fx.amount : fx.effect === 'poison' ? fx.power * Math.min(3, fx.turns) : 0;
        const money = fx.kind === 'goldtax' ? Math.min(60, fx.amount) * 0.35 : 0;
        total += w * (injury + money);weight += w;
      }
    }
    return context.hazardPressure = total / Math.max(1, weight);
  }

  function formationDensity(context, state, source) {
    context.formationDensities ??= new WeakMap();
    if (!context.formationDensities.has(state)) context.formationDensities.set(state, new WeakMap());
    const cache = context.formationDensities.get(state);
    if (!cache.has(source)) {
      const density = new Float64Array(context.graph.count);
      for (const fort of state.fortresses) {
        const def = fortDef(fort.type);
        if (!sameSide(state, context.actor, state.players[fort.owner]) || def.global || !def.damage ||
            fort.disabledTurns > 2 || fort.cooldownLeft > 2 || def.arm && fort.cooldownLeft) continue;
        const damage = E.effDamage(source, fort);
        for (const i of coverage(context.graph, fort, E.effRange(source, fort))) density[i] += damage;
      }
      cache.set(source, density);
    }
    return cache.get(source);
  }

  function attackValue(context, state, fort, source = attackBoard(context, state)) {
    const def = fortDef(fort.type);
    if (def.global) {
      if (state.gameMode !== 'survival') return E.effDamage(state, fort) * Math.min(1.8, context.horizon / (def.cooldown || 1)) * 0.16;
      const firstLauncher = state.gameMode === 'survival' && fort.owner === context.actor.id && context.launchers === 0;
      // A reliable burst pressures healing even on a long map with few plants
      // in range. Later Launchers still compete at their scaled cost.
      const shots = Math.min(2.4, 1 + context.horizon / (def.cooldown || 1));
      return E.effDamage(state, fort) * shots * (firstLauncher ? 0.30 : 0.13);
    }
    const side = sameSide(state, context.actor, state.players[fort.owner]);
    const traffic = side ? context.mapTraffic : context.teamRoute || context.follow[context.actor.id];
    const survival = state.gameMode === 'survival';
    let effect = hostilePressure(def) * (survival && def.fx?.effect !== 'poison' ? 0.36 : 1);
    const punishCures = side && context.disruptions;
    if (!survival && ['root', 'slow'].includes(def.fx?.effect)) {
      const targets = side ? context.opponents : [context.actor];
      const cures = targets.filter(p => p.items.antidote > 0 || p.shopOwned &&
        E.shopStockOf(p, 'antidote') > 0 && p.gold >= E.itemDef('antidote').cost).length;
      // FFA/2v2 opponents can cleanse too; the previous discount applied only
      // to duels and exaggerated cheap Slow/Root against three stocked rivals.
      effect *= 1 - 0.65 * cures / Math.max(1, targets.length);
    }
    if (!def.range || !def.damage && !effect && def.fx?.effect !== 'unlucky') return 0;
    const range = rangeOf(context, source, fort), damage = damageOf(context, source, fort);
    // This decision's traffic, density, horizon and cure model are fixed.
    // Purchases and distant construction need not rescore identical geometry.
    context.attackValues ??= new WeakMap();
    if (!context.attackValues.has(state)) context.attackValues.set(state, new WeakMap());
    const stateCache = context.attackValues.get(state);
    if (!stateCache.has(source)) stateCache.set(source, new Map());
    const valueCache = stateCache.get(source);
    const key = [fort.type, fort.owner, fort.x, fort.y, fort.facing, range, damage,
      fort.cooldownLeft, fort.usesLeft].join(':');
    if (valueCache.has(key)) return valueCache.get(key);
    const access = coverage(context.graph, fort, range);
    if (!access.length) return 0;
    const profile = mapStrategy(context);
    const status = def.fx?.effect;
    let overlap = 0;
    if (status) {
      const similar = state.fortresses.filter(other => other.plotId !== fort.plotId &&
        sameSide(state, state.players[fort.owner], state.players[other.owner]) &&
        fortDef(other.type).fx?.effect === status && !other.disabledTurns);
      overlap = access.filter(i => similar.some(other =>
        E.coversTile(other, context.graph.tiles[i].x, context.graph.tiles[i].y, E.effRange(source, other)))).length / access.length;
      effect *= 1 - 0.85 * overlap;
    }
    if (status === 'unlucky') {
      const hazard = Math.max(...access.map(i => profile.hazardRun[i] / 5));
      effect = hazardPressure(context) * Math.min(3, def.fx.turns) * hazard * (1 - 0.85 * overlap);
    }
    if (survival && (status === 'slow' || status === 'root')) {
      // A stationary/slower rival crosses fewer hostile guns and retains the
      // same upkeep/healing opportunities. Do not price this as Race delay.
      effect = -(status === 'root' ? 10 : 5) * (1 - 0.85 * overlap);
    }
    context.graph.attackValues ??= new Map();
    const persistent = context.graph.attackValues;
    const density = side ? formationDensity(context, state, source) : context.density;
    const targetHp = Math.max(90, ...context.opponents.map(p => state.players[p.id].hp));
    const existing = state.fortresses.some(f => f.plotId === fort.plotId && f.owner === fort.owner);
    const dependency = access.map(index => [traffic[index], side ? density[index] : 0,
      punishCures ? context.disruptions[index] : 0]);
    const publicKey = key + '|' + JSON.stringify([context.horizon, state.gameMode, side, !!punishCures,
      profile?.cacheId || 0, effect, targetHp, existing, dependency]);
    if (persistent.has(publicKey)) {
      const value = persistent.get(publicKey);
      valueCache.set(key, value);
      return value;
    }
    if (punishCures && def.fx?.kind === 'knockback') {
      const covered = access.reduce((sum, index) => sum + (traffic[index] || 0) * context.disruptions[index], 0);
      const demand = access.reduce((sum, index) => sum + (traffic[index] || 0), 0);
      if (demand > 0) effect *= 1 + 0.45 / (1 + covered / demand);
    }
    // A permanent gun covering three consecutive cells still fires once on
    // that pass. Count the union of lap routes it can intercept, not cell hits.
    let crossing;
    if (!survival && side) {
      const profile = mapStrategy(context);
      profile.routeCrossings ??= new WeakMap();
      if (!profile.routeCrossings.has(access)) {
        const covered = coverageSet(context.graph, fort, range);
        // Preserve zero contributions and route order for exact float parity.
        profile.routeCrossings.set(access, profile.routes.map(route =>
          ({ first: route.path.find(index => covered.has(index)), chance: route.chance })));
      }
      crossing = profile.routeCrossings.get(access).reduce((sum, route) => sum +
        (route.first === undefined ? 0 : route.chance / (1 + Math.max(0, density[route.first] - targetHp) / 90)), 0);
    } else crossing = access.reduce((total, index) =>
      total + (traffic[index] + 0.08) / (side ? 1 + Math.max(0, density[index] - targetHp) / 220 : 1), 0);
    const lifetime = def.consumable ? 1 : def.uses ? fort.usesLeft ?? def.uses : Infinity;
    const future = Math.min(lifetime, 4, context.horizon / Math.max(1, (def.cooldown || 1) / 2));
    const arm = def.arm ? fort.cooldownLeft ?? def.arm : 0;
    const arming = Math.min(1, (context.horizon - arm) / Math.max(context.horizon, 1));
    let burst = 0;
    if (side && damage > 0 && !def.landOnly && !def.consumable) {
      for (const i of access) {
        const other = Math.max(0, density[i] - (existing ? damage : 0));
        if (!other) continue;
        const risk = amount => Math.min(1, amount / targetHp) ** 2 + (amount >= targetHp ? 0.5 : 0);
        burst = Math.max(burst, (risk(other + damage) - risk(other)) * (profile?.traffic[i] || traffic[i] || 0));
      }
    }
    const value = Math.max(0, arming) * (Math.min(2.2, crossing) * future *
      Math.max(0, damage + effect) * (def.landOnly ? 0.08 : 0.19) + burst * 30);
    valueCache.set(key, value);
    persistent.set(publicKey, value);
    if (persistent.size > 5000) persistent.delete(persistent.keys().next().value);
    return value;
  }

  function plotDistance(a, b) {
    return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
  }

  function combatSpaceCost(context, state, fort) {
    const def = fortDef(fort.type);
    if (def.global || !['attack', 'trap', 'leech'].includes(def.category)) return 0;
    // Upgrading an existing permanent site does not consume a second plot.
    if (context.state.fortresses.some(f => f.plotId === fort.plotId &&
        !fortDef(f.type).lifespan && sameSide(state, context.actor, state.players[f.owner]))) return 0;
    // A sacrificial Mine blocker is temporary and deliberately cheap.
    if (state.mines.some(m => m.owner === fort.owner && m.fuse <= 2 && plotDistance(m, fort) <= (m.radius || 1))) return 0;
    const geometry = plotGeometry(context);
    if (!context.graph.combatPlotCosts) {
      const traffic = mapStrategy(context).traffic;
      context.graph.combatPlotCosts = geometry.plots.map(p => 2 + Math.min(10,
        4 * Math.max(...p.rays.map(ray => ray.reduce((n, r) => n + traffic[r.index] / r.distance, 0)))));
    }
    return (context.graph.combatPlotCosts[geometry.indexes.get(fort.plotId)] || 2) * (def.consumable ? 0.5 : 1);
  }

  function plotGeometry(context) {
    const { graph, state } = context;
    if (graph.plotGeometry) return graph.plotGeometry;
    const indexes = new Map(state.map.plots.map((plot, i) => [plot.id, i]));
    const plotsByCell = new Map(state.map.plots.map((plot, i) => [plot.x + ',' + plot.y, i]));
    const range = fortDef('cattail').range;
    const plots = state.map.plots.map((plot, i) => {
      const neighbors = [];
      for (let x = plot.x - 1; x <= plot.x + 1; x++) {
        for (let y = plot.y - 1; y <= plot.y + 1; y++) {
          const adjacent = plotsByCell.get(x + ',' + y);
          if (adjacent !== undefined && adjacent !== i) neighbors.push(adjacent);
        }
      }
      const rays = D.FACING_ORDER.map(facing => {
        const { dx, dy } = D.FACINGS[facing];
        const ray = [];
        for (let distance = 1; distance <= range; distance++) {
          const index = graph.coordinates.get((plot.x + dx * distance) + ',' + (plot.y + dy * distance));
          if (index !== undefined) ray.push({ index, distance });
        }
        return ray;
      });
      return { plot, neighbors, rays };
    });
    graph.plotGeometry = { indexes, plots, plotsByCell };
    return graph.plotGeometry;
  }

  function plotAssessment(context, state, onlyPlot) {
    context.plotAssessments ??= new WeakMap();
    context.localPlotAssessments ??= new WeakMap();
    if (onlyPlot && !context.localPlotAssessments.has(state)) context.localPlotAssessments.set(state, new Map());
    const local = onlyPlot && context.localPlotAssessments.get(state);
    const prior = local ? local.get(onlyPlot.id) : context.plotAssessments.get(state);
    if (prior) return prior;
    // Shop, healing and some item branches keep the same local build conditions.
    const layout = !onlyPlot && JSON.stringify([
      state.players.map(player => player.alive),
      state.fortresses.map(fort => [fort.plotId, fort.owner, fort.type, fort.shieldLeft, fort.disabledTurns]),
      state.mines.map(mine => [mine.x, mine.y, mine.radius])
    ]);
    context.plotLayouts ??= new Map();
    const matchingLayout = layout && context.plotLayouts.get(layout);
    if (matchingLayout) {
      context.plotAssessments.set(state, matchingLayout);
      return matchingLayout;
    }
    const actor = state.players[state.current];
    const { indexes, plots: geometry } = plotGeometry(context);
    const occupied = Array(geometry.length);
    for (const fort of state.fortresses) {
      const index = indexes.get(fort.plotId);
      if (index === undefined) continue;
      const owner = state.players[fort.owner];
      occupied[index] = {
        fort, def: fortDef(fort.type), shield: E.shieldLeftOf(fort) > 0, ally: sameSide(state, actor, owner),
        side: state.campaign ? owner.campaignSide : state.gameMode === '2v2' && owner.team != null ? 'team:' + owner.team : owner.id,
        alive: owner.alive !== false
      };
    }
    if (!context.plotTraffic) {
      const route = state.gameMode === 'survival' ? context.teamRoute || context.follow[actor.id] : context.mapTraffic;
      context.plotTraffic = geometry.map(({ rays }) => {
        const exposures = rays.map(ray => ray.reduce((sum, { index, distance }) =>
          sum + (route[index] || 0) * (distance === 1 ? 2 : 1), 0));
        const vertical = Math.max(exposures[0], exposures[2]);
        const horizontal = Math.max(exposures[1], exposures[3]);
        const corner = Math.min(vertical, horizontal);
        return {
          road: Math.min(12, 3.5 * Math.max(vertical, horizontal) + 3 * corner),
          corner
        };
      });
    }
    const sites = Array(geometry.length);
    const focus = onlyPlot && indexes.get(onlyPlot.id);
    const needed = onlyPlot && new Set([focus, ...geometry[focus].neighbors]);
    for (let i = 0; i < geometry.length; i++) {
      if (needed && !needed.has(i)) continue;
      const { plot, neighbors } = geometry[i];
      if (occupied[i]) continue;
      let hostiles;
      let allies = 0, farms = 0, vacancies = neighbors.length, protectedBy = false, nearbyDecoy = false;
      for (const index of neighbors) {
        const neighbor = occupied[index];
        if (!neighbor) continue;
        vacancies--;
        const { fort, def, shield, ally, side, alive } = neighbor;
        if (ally) {
          if (def.category === 'decoy') nearbyDecoy = true;
          else allies++;
          if (def.income) farms++;
          protectedBy ||= shield && E.shieldCovers(fort, plot);
        } else if (alive && def.category !== 'decoy') {
          hostiles ??= new Map();
          if (!hostiles.has(side)) {
            hostiles.set(side, { assets: 0, attacks: 0, shield: false, buff: false, minX: Infinity,
              maxX: -Infinity, minY: Infinity, maxY: -Infinity });
          }
          const group = hostiles.get(side);
          if (def.category !== 'wall') {
            group.assets++;
            group.minX = Math.min(group.minX, fort.x);
            group.maxX = Math.max(group.maxX, fort.x);
            group.minY = Math.min(group.minY, fort.y);
            group.maxY = Math.max(group.maxY, fort.y);
          }
          if (def.category === 'attack') group.attacks++;
          group.shield ||= shield;
          group.buff ||= def.category === 'buff' && !fort.disabledTurns;
        }
      }
      let cluster = 0, contested = false;
      for (const group of hostiles?.values() || []) {
        if (group.assets < 2) continue;
        const support = (group.shield ? 1 : 3) + (group.buff ? 0 : Math.min(5, 2 * group.attacks));
        cluster = Math.max(cluster, Math.min(13, support + 1.5 * group.assets));
        const flanked = group.minX < plot.x && group.maxX > plot.x || group.minY < plot.y && group.maxY > plot.y;
        const insideCorner = group.assets >= 3 && group.maxX > group.minX && group.maxY > group.minY;
        contested ||= group.assets > allies && (flanked || insideCorner);
      }
      const mining = state.mines.length > 0 && state.mines.some(mine => plotDistance(plot, mine) <= (mine.radius || 1));
      const edge = (8 - neighbors.length) * 0.35;
      const economy = protectedBy ? 6 + Math.min(2, farms) : edge + Math.min(3, farms);
      const { road, corner } = context.plotTraffic[i];
      let farmDistance = Infinity, sunDistance = Infinity, twins = 0;
      for (const neighbor of occupied) if (neighbor?.ally && neighbor.def.income) {
        const distance = plotDistance(plot, neighbor.fort);
        farmDistance = Math.min(farmDistance, distance);
        if (neighbor.def.id === 'sunbud') sunDistance = Math.min(sunDistance, distance);
        if (neighbor.def.id === 'twinsun' && distance <= 1) twins++;
      }
      const profile = state.gameMode === 'survival' ? null : mapStrategy(context);
      if (profile && !profile.farmOpportunity) {
        const anchors = new Map(profile.entries.map(e => [e.index,
          e.chance * (e.finish * 4 + e.checkpoint * 3 + e.hazards * 3)]));
        profile.farmOpportunity = geometry.map(({ rays }) => Math.max(...rays.map(ray =>
          ray.reduce((n, { index, distance }) => n + (anchors.get(index) || 0) / distance, 0))));
      }
      sites[i] = { plot, neighbors, road, corner, cluster, contested, mining, economy, farms, vacancies, nearbyDecoy,
        protectedBy, farmDistance, sunDistance, twins, opportunity: profile?.farmOpportunity[i] || 0 };
    }
    // Leave a neighboring position free for a Nut that can cover several farms.
    for (const site of sites) {
      if (!site || site.contested || site.mining) continue;
      for (const index of site.neighbors) {
        const other = sites[index];
        if (!other || other.contested || other.mining || other.farms + other.vacancies < 4) continue;
        site.economy += 1.5;
        break;
      }
    }
    const assessment = { sites, bestBuilds: new Map() };
    if (local) local.set(onlyPlot.id, assessment);
    else {
      context.plotLayouts.set(layout, assessment);
      context.plotAssessments.set(state, assessment);
    }
    return assessment;
  }

  function assessedPlot(context, state, plotId) {
    return plotAssessment(context, state).sites[plotGeometry(context).indexes.get(plotId)];
  }

  function placementValue(context, def, site, incomeValue, state = context.state) {
    if (!site || site.mining || (site.contested && def.id === 'twinsun')) return -Infinity;
    if (def.category === 'decoy') {
      // Claiming an enemy support gap remains useful. Replacing our expired
      // claim on a good firing site with another Puff is wasteful when a real
      // permanent attacker can already occupy it without starving production.
      if (!site.cluster && (site.opportunity > 0 || state.gameMode === 'survival' && site.road >= 4) &&
          ['witch', 'repeater', 'cattail', 'goopea'].some(type => !E.plantBuildBlock(state, type) &&
            allowsRaceFundingBuild(context, state, fortDef(type), E.fortressCost(state, state.current, type)))) return -Infinity;
      const denial = Math.max(site.corner >= 0.65 ? site.road : 0, site.cluster);
      const value = denial * Math.min(1, context.horizon / def.lifespan) - (site.nearbyDecoy ? 8 : 5);
      return value > 0 ? value : -Infinity;
    }
    if (site.contested) return 0.85 * site.cluster + site.road * 0.45 - incomeValue * 0.55;
    if (context.state.gameMode === 'survival')
      return def.id === 'sunbud' ? site.economy + site.road * 0.65 : site.economy * 1.25;
    // Farming and an emplacement compete for space. Never reward a producer
    // for occupying a good firing line; ordinary Suns spread outside a shared
    // 3×3 Mine blast, while Twins alone may form a protected edge cluster.
    const spacing = def.id === 'sunbud' ? site.farmDistance : site.sunDistance;
    const blast = spacing <= 2 ? (3 - spacing) * 18 : 0;
    const edge = (8 - site.neighbors.length) * 1.2;
    const protection = def.id === 'twinsun' ? Number(site.protectedBy) * 8 + Math.min(3, site.twins) * 2 : 0;
    return edge + protection - site.road * 0.8 - site.opportunity * 8 - blast;
  }

  function bestEconomicPlot(context, state, def, onlyPlot) {
    const { sites, bestBuilds } = plotAssessment(context, state, onlyPlot);
    const incomeValue = def.income ? plantValue(context, state, { type: def.id, owner: state.current }) : 0;
    const key = def.id + ':' + incomeValue;
    if (!onlyPlot && bestBuilds.has(key)) return bestBuilds.get(key);
    let best = null;
    const choices = onlyPlot ? [sites[plotGeometry(context).indexes.get(onlyPlot.id)]] : sites;
    const safeFarms = def.income && state.gameMode !== 'survival' ? choices.filter(site =>
      site && !site.contested && !site.mining && (def.id === 'sunbud' ? site.farmDistance : site.sunDistance) > 2) : [];
    for (const site of safeFarms.length ? safeFarms : choices) {
      const value = placementValue(context, def, site, incomeValue, state);
      if (Number.isFinite(value) && (!best || value > best.value)) best = { plot: site.plot, value };
    }
    if (!onlyPlot) bestBuilds.set(key, best);
    return best;
  }

  function nearbyPlants(context, state, plot) {
    context.plantsByCell ??= new WeakMap();
    const geometry = plotGeometry(context);
    if (!context.plantsByCell.has(state)) {
      const indexed = Array(geometry.plots.length);
      let canonical = true;
      for (const fort of state.fortresses) {
        const index = geometry.indexes.get(fort.plotId), original = geometry.plots[index]?.plot;
        if (!original || original.x !== fort.x || original.y !== fort.y) { canonical = false; break; }
        indexed[index] = fort;
      }
      context.plantsByCell.set(state, {
        indexed: canonical ? indexed : null,
        cells: canonical ? null : new Map(state.fortresses.map(fort => [fort.x + ',' + fort.y, fort])),
        neighbors: new Map()
      });
    }
    const { cells, indexed, neighbors } = context.plantsByCell.get(state);
    let index = geometry.indexes.get(plot.plotId || plot.id);
    if (geometry.plots[index]?.plot.x !== plot.x || geometry.plots[index]?.plot.y !== plot.y) index = undefined;
    const key = index === undefined ? plot.x + ',' + plot.y : index;
    if (neighbors.has(key)) return neighbors.get(key);
    if (indexed && index !== undefined) {
      const nearby = geometry.plots[index].neighbors.map(i => indexed[i]).filter(Boolean);
      neighbors.set(key, nearby);
      return nearby;
    }
    const cellKey = plot.x + ',' + plot.y;
    context.graph.neighborCells ??= new Map();
    let adjacent = context.graph.neighborCells.get(cellKey);
    if (!adjacent) {
      adjacent = [];
      for (let x = plot.x - 1; x <= plot.x + 1; x++) {
        for (let y = plot.y - 1; y <= plot.y + 1; y++) {
          if (x !== plot.x || y !== plot.y) adjacent.push(x + ',' + y);
        }
      }
      context.graph.neighborCells.set(cellKey, adjacent);
    }
    const nearby = [];
    for (const cell of adjacent) {
      const fort = indexed ? indexed[geometry.plotsByCell.get(cell)] : cells.get(cell);
      if (fort) nearby.push(fort);
    }
    neighbors.set(key, nearby);
    return nearby;
  }

  function torchValue(context, state, torch) {
    if (torch.disabledTurns > 0) return 0;
    const source = attackBoard(context, state);
    let added = 0;
    for (const fort of nearbyPlants(context, state, torch)) {
      const def = fortDef(fort.type);
      if (def.category !== 'attack' || !sameSide(state, state.players[torch.owner], state.players[fort.owner])) continue;
      const neighbors = nearbyPlants(context, state, fort);
      if (neighbors.some(other => other.type === 'torch' && (other.x !== torch.x || other.y !== torch.y) &&
          !other.disabledTurns && sameSide(state, state.players[other.owner], state.players[fort.owner]))) continue;
      const without = { ...source, fortresses: [] };
      const withTorch = { ...source, fortresses: [torch] };
      added += attackValue(context, state, fort, withTorch) - attackValue(context, state, fort, without);
    }
    return added * 0.65;
  }

  function wallValue(context, state, wall) {
    const def = fortDef(wall.type);
    const owner = state.players[wall.owner];
    const enemies = state.players.filter(player => E.targetable(player) && !sameSide(state, owner, player));
    const rockets = enemies.reduce((count, player) => count + (player.items.rocket || 0), 0);
    const mineThreat = enemies.some(player => player.items.mine > 0);
    const targets = nearbyPlants(context, state, wall).filter(fort =>
      fortDef(fort.type).category !== 'wall' && sameSide(state, owner, state.players[fort.owner]));
    const charges = E.shieldLeftOf(wall);
    if (!charges || !targets.length) return 0;
    const strategic = strategicSupportValue(context, state, wall);
    const explosives = rockets || mineThreat || state.mines.length;
    const protectFarms = context.horizon >= 6 && targets.filter(fort => fortDef(fort.type).income).length >= 2;
    if (!explosives && !protectFarms) return strategic;
    let farms = 0, beforeACharge = 0, beforeABlast = 0;
    for (const fort of targets) {
      const farm = protectFarms && fortDef(fort.type).income;
      if (!explosives && !farm) continue;
      const existing = nearbyPlants(context, state, fort).filter(other =>
        (other.x !== wall.x || other.y !== wall.y) && fortDef(other.type).category === 'wall' &&
        sameSide(state, owner, state.players[other.owner]));
      const covering = existing.reduce((count, other) => count + E.shieldLeftOf(other), 0);
      if (farm && !covering) farms++;
      if (!explosives) continue;
      const asset = (fort.paidCost ?? fortDef(fort.type).cost) * 0.065 + plantValue(context, state, fort) * 0.30;
      if (rockets > covering) {
        beforeACharge = Math.max(beforeACharge, asset * Math.min(charges, rockets - covering) * 0.75);
      }
      const mineHere = state.mines.some(mine => plotDistance(fort, mine) <= (mine.radius || 1));
      if ((mineThreat || mineHere) && !existing.some(other => fortDef(other.type).shieldAll && E.shieldLeftOf(other))) {
        const protectedAsset = asset * (mineHere ? 1 : 0.52) * (covering ? 0.5 : 1);
        beforeABlast = def.shieldAll ? beforeABlast + protectedAsset : Math.max(beforeABlast, protectedAsset);
      }
    }
    const farmValue = farms >= 2
      ? Math.min(13, (2.5 + farms * 2.4) * (enemies.some(player => player.shopOwned) ? 1 : 0.65)) : 0;
    return Math.max(beforeACharge, beforeABlast, farmValue, strategic);
  }

  function plantValue(context, state, fort) {
    if (typeof fort.id !== 'string' || fort.id[0] !== 'f') return uncachedPlantValue(context, state, fort);
    context.plantValues ??= new WeakMap();
    if (!context.plantValues.has(state)) context.plantValues.set(state, new WeakMap());
    const cache = context.plantValues.get(state);
    if (cache.has(fort)) return cache.get(fort);
    const value = uncachedPlantValue(context, state, fort);
    cache.set(fort, value);
    return value;
  }

  function uncachedPlantValue(context, state, fort) {
    const def = fortDef(fort.type);
    if (def.income) {
      let marginal = 1;
      if (fort.owner === context.actor.id) {
        const economy = economyPlan(context, state, fort.owner);
        const existing = fort.id != null && economy.producers.has(fort.id);
        const otherIncome = economy.capacity - (existing ? def.income : 0);
        marginal = Math.max(0, Math.min(def.income, economy.limit - otherIncome)) / def.income;
      }
      const buildingEconomy = fort.owner === context.actor.id && context.income < 60 &&
        (state.gameMode === 'survival' || state.gameMode === 'race' && context.horizon >= 9);
      const returnBeforeFinish = Math.max(0, def.income * (context.economyHorizon || 0) - def.cost);
      const fundingGap = Math.max(0, 1 - context.income / 200);
      const investment = sameSide(state, context.actor, state.players[fort.owner]) ? returnBeforeFinish * fundingGap * 0.37 : 0;
      return (def.income * context.horizon * (buildingEconomy ? 0.28 : 0.18) + investment) *
        cashValueScale(context, state, fort.owner) * marginal;
    }
    if (def.category === 'buff') return torchValue(context, state, fort);
    if (def.category === 'wall') return wallValue(context, state, fort);
    return attackValue(context, state, fort);
  }

  function valuablePlots(context, state) {
    const occupied = new Set(state.fortresses.map(fort => fort.plotId));
    const profile = state.gameMode === 'survival' ? null : mapStrategy(context);
    if (!context.plotOrder && profile?.plotOrders) Object.assign(context, profile.plotOrders);
    if (!context.plotOrder) {
      const tiles = state.map.tiles.map((tile, i) => ({ tile, traffic: context.mapTraffic[i] }))
        .sort((a, b) => b.traffic - a.traffic).slice(0, state.gameMode === 'survival' ? 12 : state.map.tiles.length);
      // Follow-up actions can occupy or free a plot, but this decision's traffic
      // forecast stays fixed. Rank once and apply the current occupancy per branch.
      const anchors = (state.gameMode === 'survival' ? [] : mapStrategy(context).entries).map(entry => ({
        tile: context.graph.tiles[entry.index], traffic: entry.chance *
          (entry.finish * 1.5 + entry.checkpoint + entry.hazards) / (1 + entry.readinessWindow * 0.32)
      })).sort((a, b) => b.traffic - a.traffic);
      context.plotOrder = state.map.plots.map(plot => ({
        plot,
        priority: tiles.reduce((score, entry) => {
          const distance = plotDistance(plot, entry.tile);
          return score + (distance <= 4 ? entry.traffic / distance ** 2 : 0);
        }, 0)
      })).sort((a, b) => b.priority - a.priority).map(entry => entry.plot);
      context.strategicPlotOrder = state.map.plots.map(plot => ({ plot,
        value: anchors.reduce((sum, entry) => {
          const distance = plotDistance(plot, entry.tile);
          return sum + (distance > 0 && distance <= 4 ? entry.traffic / distance ** 2 : 0);
        }, 0)
      })).filter(entry => entry.value > 0).sort((a, b) => b.value - a.value).map(entry => entry.plot);
      if (state.gameMode !== 'survival') {
        const { graph } = context, profile = mapStrategy(context);
        const zones = [graph.tiles.map((t, i) => i).filter(i => graph.toStart[i] > 0 && graph.toStart[i] <= 6)];
        const zoneNames = ['finish'];
        for (const id of graph.checkpoints) {
          const before = graph.reverse[graph.index.get(id)];
          zones.push([...new Set([...before, ...before.flatMap(i => graph.reverse[i])])]
            .filter(i => graph.tiles[i].id !== state.map.start && graph.tiles[i].id !== id));
          zoneNames.push('checkpoint:' + id);
        }
        const hazards = new Set(profile.entries.filter(e => e.hazards).map(e => e.index));
        while (hazards.size) {
          const component = [hazards.values().next().value]; hazards.delete(component[0]);
          for (let i = 0; i < component.length; i++) for (const next of [...graph.forward[component[i]], ...graph.reverse[component[i]]])
            if (hazards.delete(next)) component.push(next);
          zones.push(component);
          zoneNames.push('hazards:' + graph.tiles[component[0]].id);
        }
        context.strategicZones = zones.filter(zone => zone.length).map(zone => new Set(zone));
        context.strategicZoneNames = zoneNames.filter((name, i) => zones[i].length);
        const memberships = Array.from({ length: graph.count }, () => []);
        context.strategicZones.forEach((zone, z) => { for (const index of zone) memberships[index].push(z); });
        const scores = context.strategicZones.map(() => new Float64Array(state.map.plots.length));
        // A ray has identical geometry for every objective. Traverse it once
        // and distribute its weights, instead of rebuilding/scanning each ray
        // again for every checkpoint and Hazard component on a cold map.
        state.map.plots.forEach((plot, p) => {
          for (const facing of D.FACING_ORDER) {
            const values = new Float64Array(scores.length);
            for (const index of coverage(graph, { ...plot, type: 'cattail', facing }, 4)) {
              const distance = plotDistance(plot, graph.tiles[index]);
              const weight = profile.traffic[index] / (distance * distance);
              for (const z of memberships[index]) values[z] += weight;
            }
            for (let z = 0; z < scores.length; z++) if (values[z] > scores[z][p]) scores[z][p] = values[z];
          }
        });
        context.zonePlotOrders = scores.map(values => state.map.plots.map((plot, p) => ({ plot, value: values[p] }))
          .filter(p => p.value > 0).sort((a, b) => b.value - a.value).map(p => p.plot));
        profile.plotOrders = { plotOrder: context.plotOrder, strategicPlotOrder: context.strategicPlotOrder,
          zonePlotOrders: context.zonePlotOrders, strategicZones: context.strategicZones,
          strategicZoneNames: context.strategicZoneNames };
      }
    }
    const plots = [];
    // Reserve a representative of each map objective before filling the global
    // shortlist. Otherwise a dense finish region can hide an entire checkpoint.
    for (const order of context.zonePlotOrders || []) {
      const plot = order.find(p => !occupied.has(p.id) && !plots.includes(p));
      if (plot) plots.push(plot);
      if (plots.length >= MAX_PLOTS) break;
    }
    for (const plot of context.strategicPlotOrder || []) {
      if (plots.length >= MAX_PLOTS - 8) break;
      if (!occupied.has(plot.id) && !plots.includes(plot)) plots.push(plot);
    }
    for (const plot of context.plotOrder) {
      if (plots.length >= MAX_PLOTS) break;
      if (!occupied.has(plot.id) && !plots.includes(plot)) plots.push(plot);
    }
    return plots;
  }

  function buildAttackScores(context, state) {
    const actor = state.players[state.current];
    const range = E.hasEffect(actor, 'rangeboost');
    const strong = E.hasEffect(actor, 'strong');
    const torches = attackBoard(context, state).fortresses.filter(fort =>
      !(fort.disabledTurns > 0) && sameSide(state, actor, state.players[fort.owner]));
    // These are the board changes that affect the range or damage of a proposed
    // attack. Buying and most other builds leave both unchanged.
    const key = JSON.stringify([range ? range.power || 1 : 0, strong ? strong.power || 10 : 0,
      torches.map(fort => [fort.x, fort.y])]);
    context.buildAttackScores ??= new Map();
    if (!context.buildAttackScores.has(key)) context.buildAttackScores.set(key, new Map());
    return context.buildAttackScores.get(key);
  }

  function enduringState(context, state) {
    context.enduringStates ??= new WeakMap();
    if (!context.enduringStates.has(state)) context.enduringStates.set(state, { ...state,
      players: state.players.map(p => ({ ...p,
        effects: p.effects.filter(e => e.effect !== 'rangeboost' && e.effect !== 'strong') })) });
    return context.enduringStates.get(state);
  }

  function placementContext(context) {
    if (context.state.gameMode === 'survival' || context.permanentRanking) return context;
    if (!context.placementContext) {
      const state = enduringState(context, context.state), actor = state.players[context.actor.id];
      const rank = tacticalContext({ state, actor, graph: context.graph, remaining: context.graph.lap,
        calls: 0, capped: false, prepared: new Map(), opponentForecasts: 0,
        opponents: context.opponents.map(p => state.players[p.id]),
        allies: context.allies.map(p => state.players[p.id]) });
      // A reference lap supplies a stable emplacement ranking. The real
      // decision's horizon still prices and filters these chosen sites below.
      rank.horizon = Math.min(14, context.graph.lap / 3.5);
      rank.economyHorizon = Math.min(32, context.graph.lap / 3.5);
      rank.permanentRanking = true;
      context.placementContext = rank;
    }
    return context.placementContext;
  }

  function combatPlacementBid(context, state, action, cost, killShot) {
    const def = fortDef(action.typeId), plot = state.map.plots.find(p => p.id === action.plotId);
    const fort = { ...plot, plotId: plot.id, type: def.id, owner: state.current, facing: action.facing,
      cooldownLeft: def.arm || 0, usesLeft: def.uses, shieldLeft: def.shieldHp };
    const plant = plantValue(context, state, fort);
    const support = def.category === 'wall' || def.category === 'buff';
    const strategic = def.category === 'buff' ? strategicSupportValue(context, state, fort)
      : support || def.global ? 0 : strategicAttackValue(context, state, fort);
    const protection = !support && !def.global ? protectedStrategicValue(context, state, fort, strategic) : 0;
    return killShot ? 150 : plant + strategic + protection - cost * 0.05 * cashValueScale(context, state) - combatSpaceCost(context, state, fort);
  }

  function immediatePlots(context, state) {
    if (!context.immediatePlotOrder) {
      const demand = [];
      for (const { routes } of immediateRoutes(context)) for (const route of routes)
        for (const entry of route.path) demand.push({ tile: context.graph.tiles[entry.index], chance: route.chance });
      context.immediatePlotOrder = state.map.plots.map(plot => ({ plot,
        value: demand.reduce((sum, entry) => {
          const d = plotDistance(plot, entry.tile);
          return sum + (d > 0 && d <= 4 ? entry.chance / (d * d) : 0);
        }, 0) })).filter(entry => entry.value > 0).sort((a, b) => b.value - a.value).map(entry => entry.plot);
    }
    const occupied = new Set(state.fortresses.map(f => f.plotId));
    return context.immediatePlotOrder.filter(p => !occupied.has(p.id)).slice(0, 12);
  }

  function fundsPermanentGuard(context, state, fort, cost) {
    if (state.gameMode === 'survival') return true;
    const def = fortDef(fort.type);
    if (!def.global && strategicAttackValue(context, state, fort) < 8) return true;
    const near = nearbyPlants(context, state, fort);
    if (near.some(f => f.owner === fort.owner && fortDef(f.type).category === 'wall' &&
        E.shieldLeftOf(f) > 0 && E.shieldCovers(f, fort))) return true;
    const available = ['wallnut', 'tallnut'].filter(type => !E.plantBuildBlock(state, type));
    if (!available.length) return true; // Recharge is a separate planning constraint.
    const guardCost = Math.min(...available.map(type => E.fortressCost(state, fort.owner, type)));
    return state.players[fort.owner].gold - cost >= guardCost;
  }

  function protectedStrategicValue(context, state, fort, strategic) {
    let best = 0;
    for (const wall of nearbyPlants(context, state, fort)) {
      if (wall.owner !== fort.owner || fortDef(wall.type).category !== 'wall' ||
          E.shieldLeftOf(wall) <= 0 || !E.shieldCovers(wall, fort)) continue;
      const before = strategicSupportValue(context, state, wall);
      best = Math.max(best, Math.min(20, before + strategic * 0.35) - before);
    }
    return best;
  }

  // Where a permanent formation belongs comes from the map. Whether it still
  // has a purpose is separate: after the last lap's targets pass it, don't fund
  // a formation they cannot meet again. Include actual pushback re-entry and a
  // beneficial, publicly affordable Warp rather than assuming a new free lap.
  function remainingExposure(context, state) {
    context.remainingExposures ??= new WeakMap();
    if (context.remainingExposures.has(state)) return context.remainingExposures.get(state);
    const { graph } = context, actor = state.players[context.actor.id], reached = new Set();
    const targets = context.opponents.map(p => state.players[p.id]);
    if (targets.some(p => p.laps + 1 < state.targetLaps)) {
      const all = { all: true, reached }; context.remainingExposures.set(state, all); return all;
    }
    if (E.mapHasCheckpoints(state) && !E.pastLastCheckpoint(state, actor)) for (const rival of [...targets]) {
      const warp = rival.items.swap > 0 || rival.shopOwned && !E.hasEffect(rival, 'curse') &&
        E.shopStockOf(rival, 'swap') > 0 && rival.gold >= E.itemDef('swap').cost;
      const exchanged = { ...rival, tile: actor.tile, cpVisited: actor.cpVisited };
      if (warp && stepsToWin(context, exchanged) < stepsToWin(context, rival)) targets.push(exchanged);
    }
    for (const rival of targets) {
      const pushes = Array.from({ length: graph.count }, () => []);
      for (const f of state.fortresses) {
        const def = fortDef(f.type);
        if (sameSide(state, rival, state.players[f.owner]) || def.fx?.kind !== 'knockback' ||
            f.cooldownLeft || f.disabledTurns || def.uses && f.usesLeft <= 0) continue;
        for (const index of coverage(graph, f, rangeOf(context, state, f))) pushes[index].push(def.fx.amount);
      }
      const queue = [rival], seen = new Set();
      for (let scan = 0; scan < queue.length; scan++) {
        if (scan >= MAX_DISTANCE_STATES) {
          const all = { all: true, reached }; context.remainingExposures.set(state, all); return all;
        }
        const p = queue[scan];
        for (const index of graph.forward[graph.index.get(p.tile)] || []) {
          const id = graph.tiles[index].id;
          const visited = graph.checkpoints.includes(id) ? { ...p.cpVisited, [id]: true } : p.cpVisited;
          if (id === state.map.start && graph.checkpoints.every(cp => visited[cp])) continue;
          reached.add(index);
          const destinations = [index];
          let pushed = index;
          for (const amount of pushes[index]) {
            pushed = pushbackRoute(context, state, pushed, amount).at(-1) ?? pushed;
            destinations.push(pushed);
          }
          for (const next of destinations) {
            const key = next + ':' + graph.checkpoints.map(cp => visited[cp] ? '1' : '0').join('');
            if (seen.has(key)) continue;
            seen.add(key);
            // Backward travel never fires a plant; only future forward entries
            // are inserted into reached, retaining banked checkpoints.
            queue.push({ ...p, tile: graph.tiles[next].id, cpVisited: visited });
          }
        }
      }
    }
    const result = { all: false, reached };
    context.remainingExposures.set(state, result);
    return result;
  }

  function permanentHasPurpose(context, state, fort, source) {
    if (state.gameMode === 'survival') return true;
    const def = fortDef(fort.type);
    if (def.income || def.category === 'decoy' || def.global) return true;
    const exposure = remainingExposure(context, state);
    if (exposure.all) return true;
    const ranking = placementContext(context);
    source = attackBoard(ranking, enduringState(context, source || state));
    if (def.category === 'wall' || def.category === 'buff') {
      const supported = fort.type === 'torch' ? { ...source, fortresses: [...source.fortresses, fort] } : source;
      return nearbyPlants(context, state, fort).some(f => f.owner === fort.owner &&
        fortDef(f.type).category !== 'wall' && fortDef(f.type).category !== 'buff' &&
        !fortDef(f.type).income && permanentHasPurpose(context, state, f, supported));
    }
    return coverage(context.graph, fort, rangeOf(ranking, source, fort)).some(i => exposure.reached.has(i));
  }

  function globalPlot(context, state) {
    let best;
    for (const site of plotAssessment(context, state).sites) {
      if (!site || site.mining) continue;
      const target = { ...site.plot, plotId: site.plot.id, type: 'cactus', owner: state.current };
      const shield = E.rocketImpact(state, target) !== target;
      const hits = nearbyPlants(context, state, site.plot).reduce((n, f) => n +
        (sameSide(state, state.players[state.current], state.players[f.owner]) && E.shieldCovers(f, target) ? E.shieldLeftOf(f) : 0), 0);
      // Global fire needs safety, not a road-facing plot that a directional
      // partner or a cheap denial plant could use.
      const value = Number(shield) * 1000 + Math.min(5, hits) * 20 + site.economy + (8 - site.neighbors.length) * 0.5 - site.road -
        site.cluster - (site.contested ? 30 : 0);
      if (!best || value > best.value) best = { plot: site.plot, value };
    }
    return best?.plot;
  }

  function protectLauncherAction(context, state, action) {
    if (action.type !== 'build' || !fortDef(action.typeId).global) return action;
    const actor = state.players[state.current], damage = E.effDamage(state, { type: action.typeId, owner: actor.id });
    // A last-opponent kill is executable before any counter-Rocket. Likewise
    // the explicit next-finisher defense may spend its last coins to survive.
    if (context.emergencyConstruction || state.gameMode === 'survival' && context.opponents.length === 1 &&
        !E.hasEffect(actor, 'nosniper') && context.opponents.some(p => p.hp <= damage &&
          p.aegisStacks < 2 && !E.hasEffect(p, 'shield'))) return action;
    const safe = globalPlot(context, state);
    if (safe) {
      const target = { ...safe, type: action.typeId, owner: actor.id };
      if (E.rocketImpact(state, target) !== target) return { ...action, plotId: safe.id };
    }
    const occupied = new Set(state.fortresses.map(f => f.plotId));
    const sites = plotAssessment(context, state).sites, geometry = plotGeometry(context);
    const mine = context.opponents.some(p => p.items.mine > 0) || state.mines.length > 0;
    const rockets = context.opponents.reduce((n, p) => n + (p.items.rocket || 0) +
      (p.shopOwned ? Math.min(E.shopStockOf(p, 'rocket'), Math.floor(p.gold / E.itemDef('rocket').cost)) : 0), 0);
    for (const type of mine || rockets >= 2 ? ['tallnut', 'wallnut'] : ['wallnut', 'tallnut']) {
      if (E.plantBuildBlock(state, type)) continue;
      const cost = E.fortressCost(state, actor.id, type) + E.fortressCost(state, actor.id, action.typeId);
      if (actor.gold + economyPlan(context, state).next < cost) continue;
      let best;
      for (const site of sites) {
        if (!site || site.mining || site.contested) continue;
        for (const index of geometry.plots[geometry.indexes.get(site.plot.id)].neighbors) {
          const target = sites[index];
          if (!target || target.mining || target.contested || occupied.has(target.plot.id)) continue;
          const value = (16 - site.neighbors.length - target.neighbors.length) -
            (site.opportunity + target.opportunity) * 8 - (site.road + target.road) * 2;
          if (!best || value > best.value) best = { plot: site.plot, target: target.plot, value };
        }
      }
      if (best) {
        context.launcherProtection = { reason: 'Nut first, then Launcher in its actual shield area',
          guard: type, plot: best.plot.id, launcherPlot: best.target.id };
        return { type: 'build', typeId: type, plotId: best.plot.id, facing: 'N' };
      }
    }
    context.launcherProtection = { reason: 'No funded shield foundation; choose a useful alternative or save' };
    return context.nonLauncherAlternative || { type: 'endTurn' };
  }

  function activeIncome(context, state, owner = context.actor.id) {
    context.activeIncomes ??= new WeakMap();
    if (!context.activeIncomes.has(state)) {
      const income = state.players.map(player => E.passiveIncome(state, player));
      for (const fort of state.fortresses) if (!fort.disabledTurns) income[fort.owner] += fortDef(fort.type).income || 0;
      context.activeIncomes.set(state, income.map((value,id) => E.adjustedIncome(state.players[id], value)));
    }
    return context.activeIncomes.get(state)[owner];
  }

  function economyPlan(context, state, owner = context.actor.id) {
    context.economyPlans ??= new WeakMap();
    if (!context.economyPlans.has(state)) context.economyPlans.set(state, new Map());
    const cache = context.economyPlans.get(state);
    if (cache.has(owner)) return cache.get(owner);
    const configured = state.config.aiHardIncomeLimit;
    // Zero is the measurement-only uncapped control. Production defaults to
    // 400; numeric overrides let the benchmark test 300 and map-derived caps.
    const limit = configured === 0 ? Infinity : Number.isFinite(configured) && configured > 0
      ? configured : DEFAULT_INCOME_LIMIT;
    let capacity = E.passiveIncome(state, owner), active = capacity, next = capacity;
    const producers = new Set();
    for (const fort of state.fortresses) {
      const income = fort.owner === owner ? fortDef(fort.type).income || 0 : 0;
      if (!income) continue;
      capacity += income; producers.add(fort.id);
      if (!fort.disabledTurns) active += income;
      if (fort.disabledTurns <= 1) next += income;
    }
    capacity=E.adjustedIncome(state.players[owner],capacity);active=E.adjustedIncome(state.players[owner],active);next=E.adjustedIncome(state.players[owner],next);
    const plan = { limit, capacity, active, next, producers,
      phase: capacity + MIN_PRODUCER_INCOME > limit ? 'late' : 'growth' };
    cache.set(owner, plan);
    return plan;
  }

  function allowsIncomeBuild(context, state, def) {
    if (!def.income) return true;
    const economy = economyPlan(context, state);
    // A temporarily disabled farm still occupies future economic capacity.
    // Destruction/removal frees capacity, so recovery needs no hidden latch.
    return economy.capacity + def.income <= economy.limit;
  }

  function profitableProducer(context, state, def) {
    return def.income && allowsIncomeBuild(context, state, def) &&
      (context.economyHorizon || context.horizon) > E.fortressCost(state, state.current, def.id) / def.income + 1;
  }

  function growthReserve(context, state, includeShop = true) {
    if (state.gameMode === 'survival') return 0;
    const actor = state.players[state.current], income = economyPlan(context, state).next;
    const crops = D.FORTRESSES.filter(d => profitableProducer(context, state, d) &&
      E.rechargeLeft(actor, d.id) <= 2).sort((a, b) =>
      E.rechargeLeft(actor, a.id) - E.rechargeLeft(actor, b.id) || b.income - a.income);
    let spent = 0, reserve = 0, capacity = economyPlan(context, state).capacity;
    for (const crop of crops) {
      if (capacity + crop.income > economyPlan(context, state).limit) continue;
      const due = E.rechargeLeft(actor, crop.id);
      spent += E.fortressCost(state, actor.id, crop.id);
      reserve = Math.max(reserve, spent - income * due);
      capacity += crop.income;
    }
    const shop = raceShopFunding(context, state);
    if (includeShop && shop) reserve = Math.max(reserve, Math.min(actor.gold, state.config.shopUnlockCost));
    return Math.max(0, reserve);
  }

  function economicDecision(context, state) {
    if (state.gameMode === 'survival' || E.hasEffect(context.actor, 'buildlock')) return null;
    const actor = state.players[state.current], economy = economyPlan(context, state);
    const choose = (action, reason) => {
      context.economyDecision = { reason, income: economy.active, capacity: economy.capacity,
        reserve: growthReserve(context, state) };
      if (action.type === 'build') {
        const next = engineCall(context, E.buildFortress, state, action.plotId, action.typeId, action.facing);
        const components = context.trace ? {} : undefined;
        const score = next && next !== state ? valueOfAction(context, state, next, components) : 0;
        context.trace?.placements.push({ action, threatClass: 'permanent', economicPriority: true, reason });
        context.trace?.candidates.push({ action, score, preference: 0, components, economicPriority: true });
      }
      return action;
    };
    const exposed = context.opponents.some(p => p.items.rocket > 0 || p.items.mine > 0) || state.mines.length > 0;
    const guard = farmGuard(context, state, exposed);
    if (exposed && guard) return choose(guard, 'Protect existing Twin income against public ordnance');
    const funding = raceShopFunding(context, state);
    // Once the farm can replenish the unlock in at most three upkeeps, buy
    // access rather than repeatedly spending that saving on disposable guns.
    if (funding && actor.gold >= state.config.shopUnlockCost)
      return E.shopUnlockBlock(state) ? null : choose({ type: 'buyShop' }, 'Farm supports shop access');

    const crops = D.FORTRESSES.filter(d => profitableProducer(context, state, d) && !E.plantBuildBlock(state, d.id))
      .sort((a, b) => b.income - a.income);
    for (const crop of crops) {
      const cost = E.fortressCost(state, actor.id, crop.id);
      if (!allowsRaceFundingBuild(context, state, crop, cost)) continue;
      const site = bestEconomicPlot(context, state, crop);
      if (site) return choose({ type: 'build', typeId: crop.id, plotId: site.plot.id, facing: 'N' }, 'Compound safe production before discretionary spending');
    }

    // A Wall shelters a group of Twins, never a cluster of ordinary Suns.
    // Do this while farms recharge, without consuming their next funding.
    if (guard) return choose(guard, 'Protect the Twin farm while producers recharge');
    return null;
  }

  function farmGuard(context, state, exposed) {
    const actor = state.players[state.current];
    const twins = state.fortresses.filter(f => f.owner === actor.id && f.type === 'twinsun' && E.rocketImpact(state, f) === f);
    if (twins.length < 2) return null;
    const mine = context.opponents.some(p => p.items.mine > 0) || state.mines.length > 0;
    const occupied = new Set(state.fortresses.map(f => f.plotId));
    for (const type of mine ? ['tallnut', 'wallnut'] : ['wallnut', 'tallnut']) {
      if (E.plantBuildBlock(state, type) || actor.gold - E.fortressCost(state, actor.id, type) < growthReserve(context, state, !exposed)) continue;
      let best;
      for (const plot of state.map.plots) {
        if (occupied.has(plot.id) || state.mines.some(m => plotDistance(plot, m) <= (m.radius || 1))) continue;
        const count = twins.filter(f => plotDistance(plot, f) <= 1).length;
        if (count >= 2 && (!best || count > best.count)) best = { plot, count };
      }
      if (best) return { type: 'build', typeId: type, plotId: best.plot.id, facing: 'N' };
    }
    return null;
  }

  function fundedInterception(context, state) {
    const actor = state.players[state.current], income = activeIncome(context, state);
    // The replay's Chard was bought AFTER a working farm and shop, on a
    // near-certain next-runner pushback. It is not an opening build template.
    if (!actor.shopOwned || income < state.config.shopUnlockCost / 3) return null;
    let best;
    for (const type of ['chard', 'cattail']) {
      if (E.plantBuildBlock(state, type)) continue;
      const cost = E.fortressCost(state, actor.id, type);
      if (actor.gold - cost + income < growthReserve(context, state)) continue;
      for (const plot of immediatePlots(context, state)) for (const facing of D.FACING_ORDER) {
        if (!allowsConstruction(context, state, { type: 'build', typeId: type, plotId: plot.id, facing })) continue;
        const fort = { ...plot, plotId: plot.id, type, owner: actor.id, facing };
        const opportunity = immediateAttackValue(context, state, fort);
        if (!opportunity.targets.some(t => t.hitChance >= 0.85 &&
            (t.meanLostSteps >= 3 || t.knockoutChance >= 0.75))) continue;
        const access = new Set(coverage(context.graph, fort, E.effRange(state, fort)));
        if (state.fortresses.some(f => f.owner === actor.id && !f.disabledTurns && !f.cooldownLeft &&
            fortDef(f.type).fx?.kind === 'knockback' && coverage(context.graph, f, E.effRange(state, f)).some(i => access.has(i)))) continue;
        if (!best || opportunity.value > best.value) best = {
          action: { type: 'build', typeId: type, plotId: plot.id, facing }, value: opportunity.value, opportunity };
      }
    }
    if (best) {
      context.economyDecision = { reason: 'Funded near-certain pushback window; at most one upkeep to replace farm funding',
        income, opportunity: best.opportunity };
      context.trace?.placements.push({ ...best, threatClass: 'immediate' });
      return best.action;
    }
    return null;
  }

  function raceShopFunding(context, state) {
    const actor = state.players[state.current], income = activeIncome(context, state);
    if (state.gameMode === 'survival' || actor.shopOwned || context.horizon < 6 ||
        income < state.config.shopUnlockCost / 3) return null;
    const gap = Math.max(0, state.config.shopUnlockCost - actor.gold);
    const turns = Math.ceil(gap / income);
    return turns <= Math.min(5, Math.floor(context.horizon - 2)) ? { turns, income } : null;
  }

  function allowsRaceFundingBuild(context, state, def, cost) {
    if (!allowsIncomeBuild(context, state, def)) return false;
    if (state.gameMode !== 'survival' && def.id === 'sunbud') {
      const actor = state.players[state.current], twin = fortDef('twinsun');
      const twinCost = E.fortressCost(state, actor.id, twin.id), income = economyPlan(context, state).next;
      if (profitableProducer(context, state, twin) && E.rechargeLeft(actor, twin.id) <= 1 &&
          actor.gold < twinCost && actor.gold + income >= twinCost &&
          actor.gold - cost + income + def.income < twinCost) return false;
    }
    if (state.gameMode !== 'survival' && !context.stoppingFinish && !def.income && !def.resetAll &&
        state.players[state.current].gold - cost < growthReserve(context, state)) return false;
    const funding = raceShopFunding(context, state);
    if (!funding || def.category === 'wall' || def.resetAll) return true;
    const actor = state.players[state.current];
    const gap = Math.max(0, state.config.shopUnlockCost - actor.gold + cost);
    return Math.ceil(gap / (funding.income + (def.income || 0))) <= funding.turns;
  }

  function cashValueScale(context, state, owner = context.actor.id) {
    if (state.gameMode === 'survival') return 1;
    context.cashScales ??= new WeakMap();
    if (!context.cashScales.has(state)) context.cashScales.set(state, new Map());
    const scales = context.cashScales.get(state);
    if (scales.has(owner)) return scales.get(owner);
    const actor = state.players[owner], rawIncome = activeIncome(context, state, owner);
    const income = owner === context.actor.id ? Math.min(rawIncome, economyPlan(context, state, owner).limit) : rawIncome;
    // Preserve a shop unlock when needed, basic remedies and one Launcher,
    // or two rounds of income. Extra cash beyond that has lower opportunity cost.
    const reserve = Math.max(income * 2, (actor.shopOwned ? 0 : state.config.shopUnlockCost) +
      E.itemDef('heal').cost + E.itemDef('antidote').cost + E.fortressCost(state, actor.id, 'cactus'));
    const scale = Math.min(1, reserve / Math.max(1, actor.gold));
    scales.set(owner, scale);
    return scale;
  }

  function mayInvestInContestedPlot(context, state, def, cost) {
    return def.global || state.gameMode !== 'survival' && cashValueScale(context, state) < 1 &&
      state.players[state.current].gold - cost >= Math.max(state.config.shopUnlockCost, context.income * 2);
  }

  function buildOffers(context, state, offers, onlyPlot) {
    const actor = state.players[state.current];
    const plots = onlyPlot ? [onlyPlot] : valuablePlots(context, state);
    let sites;
    let indexes;
    let supportPlots = onlyPlot ? [onlyPlot] : undefined;
    let attackScores;
    const survival = state.gameMode === 'survival';
    const ranking = placementContext(context), rankedState = survival ? state : enduringState(context, state);
    const permanent = new Set(plots.map(p => p.id));
    const urgent = survival ? [] : onlyPlot ? [onlyPlot] : immediatePlots(context, state);
    const protectedPlots = onlyPlot ? [] : state.map.plots.filter(plot => !state.fortresses.some(f => f.plotId === plot.id) &&
      state.fortresses.some(f => sameSide(state, actor, state.players[f.owner]) &&
        fortDef(f.type).category === 'wall' && E.shieldLeftOf(f) > 0 && E.shieldCovers(f, plot)));
    const attackPlots = [...new Map([...plots, ...urgent, ...protectedPlots].map(p => [p.id, p])).values()];
    const shopCost = state.config.shopUnlockCost;
    const roundsToSave = context.income >= 60 ? 5 : 3;
    const launcherCost = E.fortressCost(state, actor.id, 'cactus');
    const aimingForLauncher = survival && actor.shopOwned && context.launchers === 0 && context.income >= 45 &&
      !E.hasEffect(actor, 'nosniper') && E.rechargeLeft(actor, 'cactus') === 0 &&
      actor.gold >= launcherCost - context.income * 2 && (context.threat < actor.hp || actor.items.heal > 0);
    for (const def of D.FORTRESSES) {
      // Pea is constructed exclusively by the certified Mine-denial sequence.
      if (def.id === 'pea') continue;
      if (E.plantBuildBlock(state, def.id)) continue;
      const cost = E.fortressCost(state, actor.id, def.id);
      if (!allowsRaceFundingBuild(context, state, def, cost)) continue;
      // Keep a reachable purchase from slipping further away each turn. Low
      // income still permits economizing, and walls can answer immediate fire.
      const killShot = survival && def.global && !E.hasEffect(actor, 'nosniper') && context.opponents.some(foe => {
        const target = state.players[foe.id];
        const damage = E.effDamage(state, { type: def.id, owner: actor.id }) + (E.hasEffect(target, 'vulnerable')?.power || 0);
        return target.alive && target.hp <= damage && (target.aegisStacks || 0) < 2 && !E.hasEffect(target, 'shield');
      });
      if (def.resetAll) {
        // A reset has no persistent fortress value. Evaluate the actual rewind
        // even while leading, when our checkpoint can preserve the whole lead.
        if (!onlyPlot && plots.length) {
          const action = { type: 'build', typeId: def.id, plotId: plots[0].id, facing: 'N' };
          const result = engineCall(context, E.buildFortress, state, action.plotId, def.id, 'N');
          if (result && result !== state) offers.push({ action, value: valueOfAction(context, state, result) });
        }
        continue;
      }
      if (def.income || def.category === 'decoy') {
        if (def.category === 'decoy' && survival && !actor.shopOwned && context.income >= 25 &&
            actor.gold >= shopCost - context.income * roundsToSave && actor.gold - cost < shopCost) continue;
        const site = bestEconomicPlot(ranking, rankedState, def, onlyPlot);
        if (site) {
          const fort = { ...site.plot, type: def.id, owner: actor.id };
          const plant = plantValue(context, state, fort);
          const positional = placementValue(context, def, assessedPlot(context, state, site.plot.id), plant, state);
          const value = plant + positional - cost * 0.05 * cashValueScale(context, state);
          const mapValue = plantValue(ranking, rankedState, fort) + site.value - cost * 0.05 * cashValueScale(ranking, rankedState);
          const offer = { action: { type: 'build', typeId: def.id, plotId: site.plot.id, facing: 'N' }, value, mapValue, threatClass: 'permanent' };
          offers.push(offer);
          if (context.trace && actor === context.actor && state.fortresses === context.state.fortresses) context.trace.placements.push(offer);
        }
        continue;
      }
      if (survival && !actor.shopOwned && context.income >= 25 && def.category !== 'wall' &&
          actor.gold >= shopCost - context.income * roundsToSave && actor.gold - cost < shopCost && !killShot) continue;
      if (aimingForLauncher && !def.income && !def.global && def.category !== 'wall' && actor.gold - cost < launcherCost) continue;
      if (!killShot && !def.resetAll && !sites) {
        sites = plotAssessment(context, state, onlyPlot).sites;
        indexes = plotGeometry(context).indexes;
      }
      const facing = def.directional ? D.FACING_ORDER : ['N'];
      let best, immediate;
      const regional = new Map();
      const rankedAlternatives = [];
      const support = def.category === 'wall' || def.category === 'buff';
      let scoresByPlot;
      if (!support && !def.global && !def.resetAll) {
        attackScores ??= buildAttackScores(ranking, rankedState);
        if (!attackScores.has(def.id)) attackScores.set(def.id, new Map());
        scoresByPlot = attackScores.get(def.id);
      }
      if (support && !supportPlots) {
        const occupied = new Set(state.fortresses.map(fort => fort.plotId));
        const aroundAssets = new Set();
        for (const fort of state.fortresses) {
          if (!sameSide(state, actor, state.players[fort.owner]) || fortDef(fort.type).category === 'wall') continue;
          for (let x = fort.x - 1; x <= fort.x + 1; x++) {
            for (let y = fort.y - 1; y <= fort.y + 1; y++) aroundAssets.add(x + ',' + y);
          }
        }
        supportPlots = state.map.plots.filter(plot =>
          !occupied.has(plot.id) && aroundAssets.has(plot.x + ',' + plot.y));
      }
      const safeGlobal = def.global && !onlyPlot;
      const globalSite = safeGlobal ? globalPlot(ranking, rankedState) : null;
      for (const plot of support ? supportPlots : safeGlobal ? globalSite ? [globalSite] : [] : attackPlots) {
        if (!killShot && sites[indexes.get(plot.id)]?.contested && !mayInvestInContestedPlot(context, state, def, cost)) continue;
        let scores = scoresByPlot?.get(plot);
        if (scoresByPlot && !scores) {
          scores = [];
          scoresByPlot.set(plot, scores);
        }
        for (let i = 0; i < facing.length; i++) {
          const direction = facing[i];
          let plant = scores?.[i];
          if (plant === undefined && !killShot) {
            const fort = { ...plot, type: def.id, owner: actor.id, facing: direction, shieldLeft: def.shieldHp };
            plant = plantValue(ranking, rankedState, fort);
            if (scores) scores[i] = plant;
          }
          const strategic = def.category === 'buff' ? strategicSupportValue(ranking, rankedState,
            { ...plot, plotId: plot.id, type: def.id, owner: actor.id }) : support || def.global ? 0 : strategicAttackValue(ranking, rankedState,
            { ...plot, plotId: plot.id, type: def.id, owner: actor.id, facing: direction,
              cooldownLeft: def.arm || 0, usesLeft: def.uses });
          const protection = !support && !def.global ? protectedStrategicValue(ranking, rankedState,
            { ...plot, plotId: plot.id, type: def.id, owner: actor.id, facing: direction }, strategic) : 0;
          const value = killShot ? 150 : plant + strategic + protection - cost * 0.05 * cashValueScale(ranking, rankedState) -
            combatSpaceCost(ranking, rankedState, { ...plot, plotId: plot.id, type: def.id, owner: actor.id, facing: direction });
          const action = { type: 'build', typeId: def.id, plotId: plot.id, facing: direction };
          const mapCandidate = (support || def.global || permanent.has(plot.id) || protectedPlots.includes(plot)) && (support ||
            fundsPermanentGuard(ranking, rankedState, { ...plot, plotId: plot.id, type: def.id, owner: actor.id, facing: direction }, cost));
          const rootOffer = state.fortresses === context.state.fortresses && state.players === context.state.players;
          if (def.id === 'repeater' && mapCandidate && rootOffer) {
            context.batteryOpenings ??= new Map();
            const previous = context.batteryOpenings.get(plot.id);
            if (!previous || value > previous.value) context.batteryOpenings.set(plot.id, { action, value });
          }
          const block = constructionBlock(context, state, action);
          if (block) {
            if (['heavy-without-guard', 'battery-without-tallnut'].includes(block) && mapCandidate && rootOffer &&
                permanentHasPurpose(context, state, { ...plot, plotId: plot.id, type: def.id, owner: actor.id, facing: direction })) {
              context.guardDemand ??= new Map();
              const key = def.id + ':' + plot.id;
              if (!context.guardDemand.has(key) || value > context.guardDemand.get(key).value)
                context.guardDemand.set(key, { action, value, block });
            }
            continue;
          }
          if (mapCandidate) {
            const offer = { action, value, killShot, threatClass: 'permanent' };
            rankedAlternatives.push(offer);
            if (!best || value > best.value) best = offer;
          }
          // Keep a map-ranked candidate for each fixed objective before asking
          // whether that objective still matters. Rejecting the global winner
          // must not erase an entire remaining finish/checkpoint emplacement.
          if (!survival && !support && !def.global && mapCandidate) {
            const access = coverage(context.graph, { ...plot, type: def.id, facing: direction },
              rangeOf(ranking, rankedState, { ...plot, type: def.id, owner: actor.id }));
            for (let zone = 0; zone < (context.strategicZones || []).length; zone++) {
              if (access.some(index => context.strategicZones[zone].has(index)) &&
                  (!regional.has(zone) || value > regional.get(zone).value))
                regional.set(zone, { action, value, killShot, threatClass: 'permanent',
                  objective: context.strategicZoneNames[zone] });
            }
          }
          if (!support && !def.global && !survival) {
            const opportunity = immediateAttackValue(context, state,
              { ...plot, plotId: plot.id, type: def.id, owner: actor.id, facing: direction });
            if (opportunity.value > 0) {
              const immediateValue = combatPlacementBid(context, state, action, cost, killShot) + opportunity.value;
              if (!immediate || immediateValue > immediate.value)
                immediate = { action, value: immediateValue, threatClass: 'immediate', opportunity };
            }
          }
        }
        if (def.global || def.resetAll) break;
      }
      const permanentOffers = [...new Map([best, ...regional.values()].filter(Boolean)
        .map(offer => [actionKey(offer.action), offer])).values()];
      // The map ranking is immutable; remaining purpose is a separate filter.
      // Try the next map-ranked direction/site when the winner is obsolete,
      // including useful route control outside the named anchor regions.
      const continuation = rankedAlternatives.sort((a, b) => b.value - a.value).find(offer =>
        permanentHasPurpose(context, state, { ...state.map.plots.find(p => p.id === offer.action.plotId),
          plotId: offer.action.plotId, type: offer.action.typeId, owner: actor.id, facing: offer.action.facing }));
      if (context.tracePlacementRankings && actor === context.actor && state.fortresses === context.state.fortresses) {
        context.trace.placementRankings ??= {};
        context.trace.placementRankings[def.id] = rankedAlternatives.map(o => ({ action: o.action, mapValue: o.value }));
      }
      const extra = continuation && !permanentOffers.some(o => actionKey(o.action) === actionKey(continuation.action))
        ? { ...continuation, selectedBy: 'remaining-purpose' } : null;
      const available = [...permanentOffers, ...[extra].filter(Boolean)];
      for (const offer of available) {
        offer.mapValue = offer.value;
        offer.value = combatPlacementBid(context, state, offer.action, cost, offer.killShot);
        offer.eligible = permanentHasPurpose(context, state,
          { ...state.map.plots.find(p => p.id === offer.action.plotId), plotId: offer.action.plotId,
            type: offer.action.typeId, owner: actor.id, facing: offer.action.facing });
        if (offer.eligible && (!immediate || actionKey(immediate.action) !== actionKey(offer.action))) offers.push(offer);
      }
      if (immediate) offers.push({ ...immediate, permanentCandidate: available.some(o =>
        o.eligible && actionKey(o.action) === actionKey(immediate.action)) });
      if (context.trace && actor === context.actor && state.fortresses === context.state.fortresses)
        context.trace.placements.push(...permanentOffers, ...[immediate].filter(Boolean));
      if (extra && context.trace && actor === context.actor && state.fortresses === context.state.fortresses) {
        context.trace.eligiblePlacements ??= [];
        context.trace.eligiblePlacements.push(extra);
      }
    }
  }

  function defensiveStock(context, player, itemId) {
    const hp = player.hp / Math.max(1, player.maxHp);
    const threat = context.threat / Math.max(1, player.hp);
    const owned = player.items[itemId] || 0;
    const survival = context.state.gameMode === 'survival';
    if (survival) {
      if (itemId === 'heal' && owned < (threat >= 0.6 ? 3 : 2)) return 16 + (1 - hp) * 12 + Math.min(threat, 1.8) * 7 - owned * 5;
      if (itemId === 'antidote' && owned < 2) return 12 + Math.max(0, -effectValue(player, true)) - owned * 3;
      if (itemId === 'aegis' && owned < 2) return 8 + Math.min(threat, 1.8) * 8 - owned * 2;
    }
    if (!survival && itemId === 'antidote') {
      // Farms and formations keep producing. An unused medicine does not:
      // purchase one for a consequential effect, rather than refill a quota.
      if (owned || !player.effects.some(status => importantCure(context, context.state, player, status.effect))) return 0;
    }
    if (!survival && itemId === 'heal') {
      if (player.hp >= player.maxHp) return 0;
      const imminent = Math.max(context.threat || 0, context.launcherWindow?.damage || 0);
      const poison = remainingEffectAfterAction(context.state, player, 'poison')?.power || 0;
      const minimum = Math.max(90, imminent + poison + 1);
      const needed = Math.max(0, Math.ceil((minimum - player.hp) / E.itemDef('heal').heal));
      if (!needed || owned >= needed) return 0;
    }
    if (itemId === 'heal') {
      const reserve = context.launcherWindow?.damageByFort.size && owned < 2 ? 8 - owned * 3 : 0;
      return Math.max(0, (1 - hp) * 11 + Math.min(threat, 1.8) * 6 +
        context.horizon * (survival ? 1.5 : 0.7) - owned * 6 + reserve);
    }
    if (itemId === 'antidote') return Math.max(0, 3 - effectValue(player) + Math.min(context.horizon, 8) * 0.55 - owned * 4);
    if (itemId === 'aegis') {
      const reserve = context.reserveFullWard && owned < 2 ? 15 - owned * 2 : 0;
      return Math.max(0, Math.min(threat, 1.8) * 5 - owned * 3 + reserve);
    }
    if (itemId === 'rocket') return context.threat > 40 && !owned ? 5 : 0;
    return 0;
  }

  function shopPotential(context) {
    if (context.state.gameMode === 'survival') {
      return context.horizon * (context.income >= 25 ? 8 : 3.8);
    }
    return context.horizon * 3.05;
  }

  function ordnanceTargetValue(context, state, fort) {
    const local = plantValue(context, state, fort), def = fortDef(fort.type);
    if (state.gameMode === 'survival' || sameSide(state, context.actor, state.players[fort.owner]) ||
        !['attack', 'buff'].includes(def.category) || !fort.id || !context.forts.has(fort.id)) return local;
    context.ordnanceMapValues ??= new Map();
    if (!context.ordnanceMapValues.has(fort.id)) {
      context.ordnanceViews ??= new Map();
      if (!context.ordnanceViews.has(fort.owner)) {
        // Appraise the enemy's permanent formation by the same map objectives
        // used for our own. This is a fixed public baseline for this decision,
        // not another four-step forecast chasing our runner's current tile.
        const base = enduringState(context, context.state), view = { ...base, current: fort.owner };
        const actor = view.players[fort.owner];
        const rank = tacticalContext({ state: view, actor, graph: context.graph,
          remaining: context.graph.lap, calls: 0, capped: false, prepared: new Map(), opponentForecasts: 0,
          opponents: view.players.filter(p => E.targetable(p) && !sameSide(view, actor, p)),
          allies: view.players.filter(p => p.id !== actor.id && E.targetable(p) && sameSide(view, actor, p)) });
        rank.horizon = Math.min(14, context.graph.lap / 3.5);
        rank.permanentRanking = true;
        context.ordnanceViews.set(fort.owner, { rank, view });
      }
      const { rank, view } = context.ordnanceViews.get(fort.owner);
      const original = context.forts.get(fort.id);
      const value = permanentHasPurpose(rank, view, original) ? plantValue(rank, view, original) +
        strategicAttackValue(rank, view, original) : 0;
      context.ordnanceMapValues.set(fort.id, value);
    }
    return Math.max(local, context.ordnanceMapValues.get(fort.id));
  }

  function mineValue(context, state, mine, impact = E.previewMineImpact(state, mine)) {
    const { removed, shieldSpent } = impact;
    const sign = fort => sameSide(state, context.actor, state.players[fort.owner]) ? -1 : 1;
    const score = removed.reduce((sum, fort) => sum + sign(fort) *
      (fortDef(fort.type).category === 'wall' ? 1.5 : Math.min(12, ordnanceTargetValue(context, state, fort) * 0.62)), 0) +
      shieldSpent.reduce((sum, fort) => sum + sign(fort) * 0.65, 0);
    // The fuse ticks in two of the owner's turns; current player positions
    // can change before then, so only score blast damage to plants here.
    return score * 0.75 + economicMineValue(context, state, impact, mine.fuse);
  }

  function economicMineValue(context, state, impact, fuse = E.itemDef('mine').fuse) {
    if (state.gameMode !== 'race') return 0;
    const cost = E.itemDef('mine').cost;
    const perRival = new Map();
    for (const fort of impact.removed) {
      const def = fortDef(fort.type);
      if (sameSide(state, context.actor, state.players[fort.owner])) {
        if (def.category !== 'decoy') return 0;
      } else if (def.income) {
        const cluster = perRival.get(fort.owner) ?? { plants: 0, income: 0 };
        cluster.plants++;
        cluster.income += def.income;
        perRival.set(fort.owner, cluster);
      }
    }
    let value = 0;
    for (const { plants, income } of perRival.values()) {
      const futureIncome = income * Math.max(0, context.horizon - fuse);
      if (plants >= 2 && futureIncome >= cost) {
        value = Math.max(value, Math.min(25, futureIncome * 0.045));
      }
    }
    return value;
  }

  function economicMineOffer(context, state) {
    const actor = state.players[state.current];
    const def = E.itemDef('mine');
    if (state.gameMode !== 'race' || context.horizon <= def.fuse ||
        (actor.usedItemThisTurn && !E.isSpammable(def, state.config)) ||
        (!actor.items.mine && E.itemBuyBlock(state, def.id))) return null;
    return mineOffer(context, state, { economicOnly: true });
  }

  function openingMine(context, opportunityCost = 0) {
    const { state, actor } = context;
    // A missing Mine can be bought in Action after seeing the real landing
    // and comparing the plant budget. Only allocate this roll's item slot to
    // an already-held Mine here; do not prepay a speculative shop purchase.
    if (state.gameMode !== 'race' || !actor.items.mine || actor.hp < actor.maxHp * 0.45) return null;
    context.horizon ??= horizon(context);
    const mine = economicMineOffer(context, state);
    if (!mine || mine.value <= opportunityCost) return null;
    // Leave the placement until Action. The board and the need for the slot
    // can change during movement, so reassess the target there.
    return { type: 'roll' };
  }

  function enemyWalls(context, state) {
    context.enemyWallCache ??= new WeakMap();
    if (!context.enemyWallCache.has(state)) {
      const actor = state.players[state.current];
      context.enemyWallCache.set(state, state.fortresses.filter(fort => fortDef(fort.type).category === 'wall' &&
        !sameSide(state, actor, state.players[fort.owner])));
    }
    return context.enemyWallCache.get(state);
  }

  function canReplaceWall(state, owner, roundsFor) {
    return state.players.some(player => {
      if (!E.targetable(player) || !sameSide(state, player, owner)) return false;
      const rounds = roundsFor(player);
      return rounds > 0 && ['wallnut', 'tallnut'].some(type =>
        E.rechargeLeft(player, type) <= rounds &&
        player.gold + E.passiveIncome(state, player) * rounds >= fortDef(type).cost);
    });
  }

  function mineSetupValue(context, state, mine, requireRocket = false, shieldId) {
    const impact = E.previewMineImpact(state, mine);
    const immediate = mineValue(context, state, mine, impact);
    const actor = state.players[state.current];
    if (!actor.items.rocket || E.hasEffect(actor, 'nosniper')?.turns > 1) return requireRocket ? 0 : immediate;
    let best = immediate;
    const { removed, shieldSpent } = impact;
    for (const wall of shieldSpent.concat(removed)) {
      if (fortDef(wall.type).category !== 'wall' || E.shieldLeftOf(wall) !== 1 ||
          shieldId && wall.id !== shieldId ||
          sameSide(state, actor, state.players[wall.owner])) continue;
      const cleared = E.previewRocketHit(state, wall);
      const followUp = mineValue(context, cleared, mine);
      // In the standard turn rules, a new mine leaves one Action to shoot
      // before the fuse expires. Charge the plan for that second item.
      const replace = canReplaceWall(state, state.players[wall.owner], () => 2);
      best = Math.max(best, immediate + (followUp - immediate) * (replace ? 0.25 : 0.68) - 5);
    }
    return requireRocket && best <= immediate ? 0 : best;
  }

  function openingRocketPlans(context, state, walls) {
    const actor = state.players[state.current];
    const plans = new Map();
    if ((actor.items.rocket || 0) < 2 || !actor.items.mine ||
        context.horizon < 4 || state.mines.some(mine => state.players[mine.owner]?.alive &&
          sameSide(state, actor, state.players[mine.owner]))) return plans;
    const candidates = walls.filter(wall => E.shieldLeftOf(wall) === 2 &&
      !canReplaceWall(state, state.players[wall.owner], () => 3))
      .map(wall => ({ wall, stakes: nearbyPlants(context, state, wall).reduce((total, fort) =>
        total + (fortDef(fort.type).category !== 'wall' && sameSide(state, state.players[wall.owner], state.players[fort.owner])
          ? ordnanceTargetValue(context, state, fort) : 0), 0) }))
      .filter(entry => entry.stakes > 15)
      .sort((a, b) => b.stakes - a.stakes)
      .slice(0, 3);
    for (const { wall } of candidates) {
      // Shoot once, arm on the next Action and fire again on the last Action
      // before the Mine goes off. The second shot must aid this same blast.
      const chipped = E.previewRocketHit(state, wall);
      const plan = mineOffer(context, chipped, { requireRocket: true, shieldId: wall.id });
      if (plan) plans.set(wall.id, plan.value * 0.72);
    }
    return plans;
  }

  function rocketMinePlans(context, state, mines) {
    const results = new Map();
    const actor = state.players[state.current];
    const walls = enemyWalls(context, state);
    const held = actor.items.rocket || 0;
    const seats = state.players.length;
    const seatsUntil = id => (id - actor.id + seats) % seats || seats;
    for (const mine of mines) {
      const impact = E.previewMineImpact(state, mine);
      const current = mineValue(context, state, mine, impact);
      const hitByBlast = new Set([...impact.removed, ...impact.shieldSpent].map(fort => fort.id));
      for (const wall of walls) {
        const shots = E.shieldLeftOf(wall);
        if (!hitByBlast.has(wall.id) || shots !== mine.fuse || shots > held) continue;
        let cleared = E.previewRocketHit(state, wall);
        if (shots === 2) cleared = E.previewRocketHit(cleared, { ...wall, shieldLeft: 1 });
        const improved = mineValue(context, cleared, mine) - current;
        const untilBlast = seatsUntil(mine.owner) + (mine.fuse - 1) * seats;
        const replace = canReplaceWall(state, state.players[wall.owner], player =>
          1 + Math.floor((untilBlast - 1 - seatsUntil(player.id)) / seats));
        const value = improved * (replace ? 0.25 : shots === 1 ? 0.85 : 0.60);
        if (value > 0) results.set(wall.id, Math.max(results.get(wall.id) || 0, value));
      }
    }
    return results;
  }

  function rocketPlans(context, state) {
    context.rocketPlanCache ??= new WeakMap();
    const cached = context.rocketPlanCache.get(state);
    if (cached) return cached;
    const actor = state.players[state.current];
    if (!E.canUseItem(state, 'rocket')) {
      const empty = new Map();
      context.rocketPlanCache.set(state, empty);
      return empty;
    }

    const walls = enemyWalls(context, state);
    const held = actor.items.rocket || 0;
    const mines = state.mines.filter(mine => mine.fuse <= 2 &&
      state.players[mine.owner]?.alive && sameSide(state, actor, state.players[mine.owner]));
    const results = rocketMinePlans(context, state, mines);
    context.rocketPlanCache.set(state, results);
    for (const [id, value] of openingRocketPlans(context, state, walls)) {
      results.set(id, Math.max(results.get(id) || 0, value));
    }

    const spare = Number(actor.shopOwned && actor.gold >= E.itemDef('rocket').cost &&
      (E.shopStockOf(actor, 'rocket') > 0 || E.shopRestockIn(actor, 'rocket') === 1));
    const rounds = Math.min(held + spare, 3) - 1;
    if (rounds <= 0 || !walls.length || context.horizon <= rounds) return results;
    const shieldBoard = { ...state, fortresses: walls };
    for (const target of state.fortresses) {
      if (fortDef(target.type).category === 'wall' || sameSide(state, actor, state.players[target.owner])) continue;
      const struck = E.rocketImpact(shieldBoard, target);
      if (struck === target) continue;
      const guards = walls.filter(wall => sameSide(state, state.players[target.owner], state.players[wall.owner]) &&
        E.shieldCovers(wall, target));
      const shotsToClear = guards.reduce((total, wall) => total + E.shieldLeftOf(wall), 0);
      if (shotsToClear > rounds) continue;
      const canReplace = canReplaceWall(state, state.players[target.owner], () => shotsToClear);
      const reward = ordnanceTargetValue(context, state, target) * (canReplace ? 0.14 : 0.62) / Math.sqrt(shotsToClear);
      results.set(struck.id, Math.max(results.get(struck.id) || 0, reward));
    }
    return results;
  }

  function reservedRocket(context, state) {
    const actor = state.players[state.current];
    if (actor.items.rocket !== 1) return 0;
    const nextRound = state.mines.filter(mine => mine.fuse === 2 &&
      state.players[mine.owner]?.alive && sameSide(state, actor, state.players[mine.owner]));
    if (!nextRound.length) return 0;
    context.rocketReserveCache ??= new WeakMap();
    if (!context.rocketReserveCache.has(state)) {
      const plans = rocketMinePlans(context, state, nextRound.map(mine => ({ ...mine, fuse: 1 })));
      context.rocketReserveCache.set(state, Math.max(0, ...plans.values()) * 0.72);
    }
    return context.rocketReserveCache.get(state);
  }

  function mineOffer(context, state, { requireRocket = false, shieldId, economicOnly = false } = {}) {
    const { radius, cost, fuse } = E.itemDef('mine');
    const occupied = new Set(state.fortresses.map(fort => fort.x + ',' + fort.y));
    let reach;
    if (requireRocket) {
      reach = new Set();
      for (const wall of enemyWalls(context, state)) {
        if (E.shieldLeftOf(wall) !== 1 || shieldId && wall.id !== shieldId) continue;
        const distance = radius + fortDef(wall.type).protectRadius;
        for (let x = wall.x - distance; x <= wall.x + distance; x++) {
          for (let y = wall.y - distance; y <= wall.y + distance; y++) reach.add(x + ',' + y);
        }
      }
    }
    const centers = new Map();
    for (const fort of state.fortresses) {
      if (sameSide(state, context.actor, state.players[fort.owner])) continue;
      const income = fortDef(fort.type).income;
      if (economicOnly && !income) continue;
      let priority;
      for (let x = fort.x - radius; x <= fort.x + radius; x++) {
        for (let y = fort.y - radius; y <= fort.y + radius; y++) {
          const key = x + ',' + y;
          if (reach && !reach.has(key)) continue;
          if (!context.graph.coordinates.has(key) && (!context.graph.plotCells.has(key) || occupied.has(key))) continue;
          if (!centers.has(key)) centers.set(key, { point: { x, y }, priority: 0 });
          priority ??= economicOnly ? income : ordnanceTargetValue(context, state, fort);
          centers.get(key).priority += priority;
        }
      }
    }
    const minimum = economicOnly ? Math.max(2, cost / (context.horizon - fuse)) : 0;
    const candidates = [...centers.values()].filter(entry => !economicOnly || entry.priority >= minimum)
      .sort((a, b) => b.priority - a.priority).slice(0, MINE_CENTERS);
    let best;
    for (const { point } of candidates) {
      if (state.mines.some(mine => mine.x === point.x && mine.y === point.y)) continue;
      const mine = { ...point, radius };
      const value = economicOnly ? economicMineValue(context, state, E.previewMineImpact(state, mine))
        : mineSetupValue(context, state, mine, requireRocket, shieldId);
      if (value > (best?.value || 0)) best = { point, value };
    }
    return best;
  }

  function mineDenialPlan(context, start, apply) {
    if (start.gameMode === 'survival') return null;
    const actor = start.players[start.current], occupied = new Set(start.fortresses.map(f => f.plotId));
    const blockers = ['puff', 'sunbud', 'pea'].filter(type => !E.plantBuildBlock(start, type) &&
      allowsIncomeBuild(context, start, fortDef(type))).sort((a, b) =>
      E.fortressCost(start, actor.id, a) - E.fortressCost(start, actor.id, b));
    if (!blockers.length) return null;
    const seats = start.players.length;
    const offset = id => (id - actor.id + seats) % seats || seats;
    let best;
    for (const mine of start.mines) {
      if (!sameSide(start, actor, start.players[mine.owner]) || context.horizon <= mine.fuse) continue;
      const impact = E.previewMineImpact(start, mine);
      const targets = impact.removed.filter(f => !sameSide(start, actor, start.players[f.owner]));
      if (!targets.length) continue;
      const plain = mineValue(context, start, mine, impact), replies = [];
      const untilBlast = offset(mine.owner) + (mine.fuse - 1) * seats;
      for (const defender of context.opponents) {
        const rounds = 1 + Math.floor((untilBlast - 1 - offset(defender.id)) / seats);
        if (rounds <= 0 || E.hasEffect(defender, 'buildlock')?.turns >= rounds) continue;
        const funds = defender.gold + activeIncome(context, start, defender.id) * rounds;
        for (const type of ['wallnut', 'tallnut']) {
          const def = fortDef(type);
          if (E.rechargeLeft(defender, type) > rounds || funds < E.fortressCost(start, defender.id, type)) continue;
          for (const plot of start.map.plots) {
            if (occupied.has(plot.id) || !targets.some(f => sameSide(start, defender, start.players[f.owner]) &&
                plotDistance(plot, f) <= def.protectRadius)) continue;
            // A read-only defensive forecast; the actual Puff below must go
            // through the engine. Preview includes area shields and team cover.
            const guard = { ...plot, id: 'forecast-guard', plotId: plot.id, type,
              owner: defender.id, facing: 'N', cooldownLeft: 0, disabledTurns: 0, shieldLeft: def.shieldHp };
            const value = mineValue(context, { ...start, fortresses: [...start.fortresses, guard] }, mine);
            if (value < plain) replies.push({ plotId: plot.id, owner: defender.id, type, value });
          }
        }
      }
      if (!replies.length) continue;
      const before = Math.min(plain, ...replies.map(r => r.value));
      const sites = [...new Set(replies.map(r => r.plotId))].map(plotId => ({ plotId,
        value: Math.min(...replies.filter(r => r.plotId === plotId).map(r => r.value)) }))
        .sort((a, b) => a.value - b.value || a.plotId.localeCompare(b.plotId));
      for (let count = 1; count <= Math.min(blockers.length, sites.length); count++) {
        const blocked = new Set(sites.slice(0, count).map(s => s.plotId));
        const sequence = sites.slice(0, count).map((site, i) => ({
          type: 'build', typeId: blockers[i], plotId: site.plotId, facing: 'N' }));
        const cost = sequence.reduce((n, a) => n + E.fortressCost(start, actor.id, a.typeId), 0);
        if (cost > actor.gold) continue;
        const after = Math.min(plain, ...replies.filter(r => !blocked.has(r.plotId)).map(r => r.value));
        const gain = after - before;
        const bid = gain * 0.72 ** count - cost * 0.05 * cashValueScale(context, start);
        if (bid <= 0) continue;
        if (!best || bid > best.bid) best = { sequence, gain, before, after, plain, mine, replies, bid };
      }
    }
    if (!best) return null;
    const action = best.sequence[0];
    context.mineBlockBuilds ??= new Map();
    for (const step of best.sequence) context.mineBlockBuilds.set(actionKey(step), best.mine);
    let built = start;
    for (const step of best.sequence) {
      const next = engineCall(context, apply, built, step);
      if (!next || next === built) return null;
      built = next;
    }
    const score = valueOfAction(context, start, built) + best.gain * 0.72 ** best.sequence.length;
    context.trace?.mineDenialPlans.push({ action, sequence: best.sequence, mine: best.mine, score, gain: best.gain,
      defenseBefore: best.before, defenseAfter: best.after, replies: best.replies,
      unopposed: best.plain,
      assumptions: 'Blocks up to three defensive sites with available cheap types. Single-Nut reply model includes team cover and projected funds/recharge; destroying blockers or other multi-action responses remain possible.' });
    if (score <= 0) return null;
    const plan = { action, key: actionKey(action), score, position: built, sequence: best.sequence };
    context.mineDenialPlan = plan;
    return plan;
  }

  function fallbackShop(context, start, offers) {
    const actor = start.players[start.current];
    if (start.gameMode === 'survival' || !actor.shopOwned || context.horizon <= 2 ||
        cashValueScale(context, start) >= 1 || offers.some(o => o.action.type === 'build' && o.score > 0)) return null;
    const enemies = start.fortresses.filter(f => !sameSide(start, actor, start.players[f.owner]) &&
      fortDef(f.type).category !== 'decoy');
    if (!enemies.length) return null;
    const cluster = enemies.some(f => enemies.some(other => other !== f && plotDistance(f, other) <= 2));
    const fullGuard = cluster && enemies.some(f => fortDef(f.type).category === 'wall' && E.shieldLeftOf(f) >= 2);
    const held = id => actor.items[id] || 0;
    const activeMine = start.mines.some(m => m.owner === actor.id);
    const targets = { rocket: fullGuard && (held('mine') || activeMine) ? 2 : 1,
      mine: cluster && !activeMine ? 1 : 0, aegis: 2, gamble: E.mapHasCheckpoints(start) ? 1 : 0 };
    const order = held('mine') || activeMine ? ['rocket', 'aegis', 'gamble', 'mine']
      : held('rocket') ? ['mine', 'rocket', 'aegis', 'gamble'] : ['rocket', 'mine', 'aegis', 'gamble'];
    const reserve = Math.max(start.config.shopUnlockCost, Math.min(activeIncome(context, start),
      economyPlan(context, start).limit) * 2);
    for (const id of order) {
      if (held(id) >= targets[id] || E.itemBuyBlock(start, id) || actor.gold - E.itemDef(id).cost < reserve) continue;
      const action = { type: 'buyItem', itemId: id };
      if (context.trace) context.trace.fallbackShop = { action, reserve, targets,
        reason: 'No selected positive construction/continuation; finite tactical inventory from surplus, after all normal plans.' };
      context.fallbackShop = id;
      return action;
    }
    return null;
  }

  function fallbackOrdnance(context, start, offers) {
    if (start.gameMode === 'survival' || context.horizon <= 2 || cashValueScale(context, start) >= 1) return null;
    const plans = rocketPlans(context, start), reserve = reservedRocket(context, start);
    let best;
    for (const offer of offers) {
      const action = offer.action;
      if (action.type !== 'useItem') continue;
      let value = 0;
      if (action.itemId === 'rocket') {
        const target = start.fortresses.find(f => f.id === action.target.fortressId);
        value = plans.get(E.rocketImpact(start, target).id) || 0;
        if (value < reserve) continue;
      } else if (action.itemId === 'mine') {
        value = mineSetupValue(context, start, { ...action.target,
          radius: E.itemDef('mine').radius, fuse: E.itemDef('mine').fuse });
      }
      // A complete held-weapon plan can be worthwhile even when the generic
      // immediate score charges its future setup too conservatively. This is
      // only the alternative to passing with surplus, never blind firing.
      const minimum = action.itemId === 'rocket' ? 0 : 5;
      if (value > minimum && (!best || value > best.value)) best = { action, value };
    }
    if (best && context.trace) context.trace.fallbackOrdnance = best;
    if (best) context.fallbackOrdnance = best.action.itemId;
    return best?.action || null;
  }

  function ordnanceStock(context, state) {
    context.ordnanceStockCache ??= new WeakMap();
    const existing = context.ordnanceStockCache.get(state);
    if (existing) return existing;
    const credits = {};
    context.ordnanceStockCache.set(state, credits);
    const actor = state.players[state.current];
    if (!actor.shopOwned || E.hasEffect(actor, 'nosniper')?.turns > 1) return credits;
    if (!actor.items.mine && actor.hp >= actor.maxHp * 0.45) {
      const plan = economicMineOffer(context, state);
      if (plan) credits.mine = plan.value;
    }
    if (!E.itemBuyBlock(state, 'rocket')) credits.rocket = defensiveRocketPurchase(context, state);
    const reserve = E.itemDef('heal').cost + E.itemDef('antidote').cost;
    const rocketCost = E.itemDef('rocket').cost;
    if (actor.items.rocket === 1 && actor.items.mine && actor.gold >= rocketCost + reserve &&
        !E.itemBuyBlock(state, 'rocket')) {
      const purchased = engineCall(context, E.buyItem, state, 'rocket');
      if (purchased && purchased !== state) {
        const gain = Math.max(0, ...openingRocketPlans(context, purchased, enemyWalls(context, state)).values());
      if (gain > rocketCost * 0.036 + 2) credits.rocket = Math.max(credits.rocket || 0, gain);
      }
    }
    const missing = ['rocket', 'mine'].filter(id => !actor.items[id]);
    if (!missing.length) return credits;

    // A planted Mine is already paid for. Only count a Rocket we can buy and
    // fire before its final tick, when the real blast check opens a target.
    if (missing.includes('rocket') && !E.itemBuyBlock(state, 'rocket') &&
        state.mines.some(mine => mine.fuse === 1 && state.players[mine.owner]?.alive &&
          sameSide(state, actor, state.players[mine.owner]))) {
      const purchased = engineCall(context, E.buyItem, state, 'rocket');
      if (purchased && purchased !== state) {
        const gain = Math.max(0, ...rocketPlans(context, purchased).values());
      if (gain > E.itemDef('rocket').cost * 0.036 + 5) credits.rocket = Math.max(credits.rocket || 0, gain - 5);
      }
    }

    if (context.horizon < 4 || missing.some(id => E.itemBuyBlock(state, id))) return credits;
    const cost = missing.reduce((total, id) => total + E.itemDef(id).cost, 0);
    if (actor.gold < cost + reserve) return credits;
    if (!enemyWalls(context, state).some(wall => E.shieldLeftOf(wall) === 1)) return credits;
    const players = state.players.slice();
    players[actor.id] = { ...actor, items: { ...actor.items, rocket: Math.max(1, actor.items.rocket || 0) } };
    const prepared = { ...state, players };
    const plan = mineOffer(context, prepared, { requireRocket: true });
    const alternative = actor.items.mine && !actor.items.rocket ? mineOffer(context, state)?.value || 0 : 0;
    const gain = (plan?.value || 0) - alternative;
    if (gain > cost * 0.036 + 2) {
      for (const id of missing) {
        const credit = gain * E.itemDef(id).cost / cost;
        credits[id] = Math.max(credits[id] || 0, credit);
      }
    }
    return credits;
  }

  function offersFor(context, state) {
    const actor = state.players[state.current];
    const offers = [];
    const item = (itemId, target, value) => offers.push({ action: { type: 'useItem', itemId, target }, value });
    if (!E.hasEffect(actor, 'nosniper')) {
      for (const fort of state.fortresses) {
        if (fort.owner !== actor.id || !fortDef(fort.type).global || fort.cooldownLeft || fort.disabledTurns) continue;
        for (const opponent of context.opponents.filter(p => state.players[p.id].alive !== false)) {
          const damage = E.effDamage(state, fort);
          const value = (damage >= state.players[opponent.id].hp ? 24 : damage * 0.1) * rivalThreat(context, opponent);
          offers.push({ action: { type: 'fireSniper', fortressId: fort.id, targetPlayerId: opponent.id }, value });
        }
      }
    }
    const medicalNeed = state.gameMode === 'survival' || actor.hp < Math.max(90, context.threat || 0,
      context.launcherWindow?.damage || 0) + (remainingEffectAfterAction(state, actor, 'poison')?.power || 0) + 1;
    if (medicalNeed && E.canUseItem(state, 'heal') && actor.hp < actor.maxHp) item('heal', null, 5 + defensiveStock(context, { ...actor, items: {} }, 'heal'));
    if (E.canUseItem(state, 'antidote')) {
      for (const effect of actor.effects.filter(effect => !D.EFFECTS[effect.effect].good)) {
        if (importantCure(context, state, actor, effect.effect)) item('antidote', { effect: effect.effect }, 6);
      }
    }
    if (E.canUseItem(state, 'swap')) {
      for (const foe of context.opponents) {
        const target = state.players[foe.id];
        if (!E.targetable(target) || E.pastLastCheckpoint(state, target)) continue;
        const wins = state.gameMode !== 'survival' && actor.laps + 1 === state.targetLaps &&
          target.tile === state.map.start && actor.tile !== target.tile;
        item('swap', { playerId: target.id }, wins ? 200 : 6);
      }
    }
    if (E.canUseItem(state, 'rocket')) {
      const targets = state.fortresses.filter(fort => !sameSide(state, actor, state.players[fort.owner]));
      const shields = { ...state, fortresses: enemyWalls(context, state) };
      const impacts = new Set();
      const plans = rocketPlans(context, state);
      const reserve = reservedRocket(context, state);
      for (const target of targets) {
        const struck = E.rocketImpact(shields, target);
        if (impacts.has(struck.id)) continue;
        impacts.add(struck.id);
        const value = fortDef(struck.type).category === 'wall' ? 0.65 : ordnanceTargetValue(context, state, struck);
        const plan = plans.get(struck.id) || 0;
        item('rocket', { fortressId: target.id }, value + plan - Math.max(0, reserve - plan) +
          rocketWindowBonus(context, state, struck.id));
      }
    }
    if (E.canUseItem(state, 'mine')) {
      const mine = mineOffer(context, state);
      if (mine) item('mine', mine.point, mine.value);
    }
    if (E.canUseItem(state, 'blindbox')) item('blindbox', null, 2);
    if (!E.shopUnlockBlock(state)) {
      offers.push({ action: { type: 'buyShop' }, value: shopPotential(context) - state.config.shopUnlockCost * 0.036 });
    }
    const stock = ordnanceStock(context, state);
    for (const def of D.SUPPORT_ITEMS) {
      const value = Math.max(stock[def.id] || 0, defensiveStock(context, actor, def.id));
      if (value > 0 && !E.itemBuyBlock(state, def.id)) offers.push({ action: { type: 'buyItem', itemId: def.id }, value });
    }
    buildOffers(context, state, offers);
    return offers.sort((a, b) => b.value - a.value).slice(0, SHORTLIST);
  }

  function valueOfAction(context, state, next, components, rocketSource) {
    const { actor } = context;
    if (next.winner !== null) {
      const outcome = sameSide(next, actor, next.players[next.winner]) ? 200 : -200;
      if (components) components.outcome = outcome;
      return outcome;
    }
    const before = state.players[actor.id], after = next.players[actor.id];
    const cashScale = cashValueScale(context, state);
    let value = evaluate(context, next) + (after.gold - before.gold) * 0.036 * cashScale;
    if (state.gameMode !== 'survival') {
      const materialChange = (resources(after) - resources(actor)) / 26;
      const goldChange = (after.gold - actor.gold) / 104;
      // Inventory remains bounded; cash is charged linearly at its marginal
      // value. Clipping the whole wallet change subsidized a second purchase
      // and made the planner abandon its own supposedly profitable follow-up.
      value += 5 * (limited(materialChange - goldChange) + goldChange * cashScale - limited(materialChange));
    }
    let measured = 0;
    const record = components && (key => {
      components[key] = value - measured;
      measured = value;
    });
    record?.('stateAndSun');
    if (state.gameMode === 'race' || state.gameMode === '2v2') {
      // Action can exchange whole checkpoint segments. Value the full change
      // in the leading team member's winning distance relative to the rival.
      value += 5 * raceLeadChange(context, next) - 60 * limited(progressChange(context, next) / 12);
    }
    record?.('raceTempo');
    const reducedThreat = state.gameMode === 'survival' && next.fortresses.length < state.fortresses.length;
    const threat = reducedThreat ? ownThreat(context, next, after) : context.threat;
    const strength = (player, danger) => 1 - Math.min(1, danger / Math.max(player.hp, 1));
    value += (strength(after, threat) - strength(before, context.threat)) * (state.gameMode === 'survival' ? 23 : 12);
    if (state.gameMode === 'survival' && before.hp <= context.threat && after.hp > threat) value += 24;
    record?.('safety');
    if (!before.shopOwned && after.shopOwned) value += shopPotential(context);
    for (const { id } of D.SUPPORT_ITEMS) {
      const change = (after.items[id] || 0) - (before.items[id] || 0);
      if (change > 0) value += change * Math.max(
        ordnanceStock(context, state)[id] || 0, defensiveStock(context, before, id));
    }
    record?.('shopAndStock');
    if (state.gameMode !== 'survival') {
      let purchases = 0;
      for (const def of D.SUPPORT_ITEMS) {
        const initialStock = actor.shopOwned ? E.shopStockOf(actor, def.id) : def.stockMax;
        const bought = after.shopOwned ? Math.max(0, initialStock - E.shopStockOf(after, def.id)) : 0;
        const urgentHeal = def.id === 'heal' && (context.launcherWindow?.damage || 0) >= actor.hp;
        const finishingWard = def.id === 'aegis' && context.reserveFullWard && (actor.items.aegis || 0) < 2;
        if (!urgentHeal && !finishingWard) purchases += bought * def.cost;
      }
      // This score is not a quota: pay for a meaningful concrete
      // plan, while giving up ten utility points per hundred sun spent in shop.
      value -= purchases * 0.10 * cashScale;
    }
    record?.('shopOpportunityCost');
    if (context.finishFunding && !fundsFinishingPurchase(context, next)) value -= context.finishFunding.gain;
    record?.('finishingPurchase');
    for (const foe of context.opponents) {
      const target = next.players[foe.id];
      if (foe.alive && !target.alive) value += 32;
      value += ((foe.hp - target.hp) * 0.12 + (next.simulatedKnockouts?.[foe.id] || 0) * 9) * rivalThreat(context, foe);
    }
    if (context.rivalLead !== undefined) {
      const delayed = Math.min(...context.opponents.map(player => stepsToWin(context, next.players[player.id]))) - context.rivalLead;
      value += 18 * limited(delayed / 15);
    }
    record?.('opposition');
    const nextForts = new Map(next.fortresses.map(fort => [fort.id, fort]));
    let siteValue = 0, immediateValue = 0, spaceCost = 0;
    for (const [id, fort] of nextForts) {
      if (context.forts.has(id)) continue;
      const plant = plantValue(context, next, fort);
      value += plant;
      if (fort.owner === actor.id) immediateValue += immediateAttackValue(context, next, fort).value;
      const def = fortDef(fort.type);
      if (fort.owner === actor.id) spaceCost += combatSpaceCost(context, next, fort);
      if (def.income || def.category === 'decoy') {
        const beforePlot = assessedPlot(context, state, fort.plotId);
        const priority = placementValue(context, def, beforePlot, plant, state);
        if (Number.isFinite(priority)) {
          const turnsUntilPayback = def.income ? def.cost / def.income : 0;
          const time = turnsUntilPayback ? Math.max(0, Math.min(1, context.horizon / turnsUntilPayback - 1)) : 1;
          siteValue += priority < 0 || def.category === 'decoy' ? priority : priority * time * 0.35;
        }
      }
    }
    for (const [id, fort] of context.forts) {
      const remaining = nextForts.get(id);
      const sign = sameSide(state, actor, state.players[fort.owner]) ? -1 : 1;
      if (!remaining) value += sign * (rocketSource && fortDef(fort.type).category === 'wall'
        ? 0.65 : rocketSource ? ordnanceTargetValue(context, state, fort) : plantValue(context, state, fort));
      else if (remaining.shieldLeft < fort.shieldLeft) value += sign * 0.65;
      if (!remaining && rocketSource) value += rocketWindowBonus(context, state, id);
    }
    for (const mine of next.mines.slice(state.mines.length)) value += mineSetupValue(context, state, mine);
    record?.('fortressesAndMines');
    value += immediateValue;
    record?.('immediateThreat');
    value += siteValue;
    record?.('strategicPlot');
    value -= spaceCost;
    record?.('constructionSpace');
    value += strategicGardenValue(context, next) - strategicGardenValue(context, context.state);
    record?.('strategicGarden');
    for (const fort of next.fortresses) if (context.forts.has(fort.id) && fort.owner === actor.id &&
        fortDef(fort.type).category === 'wall') {
      value += strategicSupportValue(context, next, fort) - strategicSupportValue(context, context.state, context.forts.get(fort.id));
    }
    record?.('strategicProtection');
    const window = context.launcherWindow;
    if (window?.damage >= before.hp && forecastLaunchers(next, after).damage < after.hp) {
      const progressGivenUp = Math.max(0, finishDistance(context.graph, after) - context.remaining);
      value += Math.max(0, Math.min(60, 16 + window.setback * 3) - 4 * progressGivenUp);
    }
    record?.('launcherSafety');
    if (rocketSource) {
      const plans = rocketPlans(context, rocketSource);
      let planValue = 0;
      for (const [id, bonus] of plans) {
        const remaining = nextForts.get(id);
        if (!remaining || E.shieldLeftOf(remaining) < E.shieldLeftOf(context.forts.get(id))) planValue += bonus;
      }
      // Firing now competes with a future opening and with the expensive-item slot.
      value += planValue - 5 - Math.max(0, reservedRocket(context, rocketSource) - planValue);
    }
    record?.('rocketPlan');
    return value;
  }

  function nextFinisher(context) {
    const { state, actor, graph } = context;
    if (state.gameMode === 'survival') return null;
    for (let offset = 1; offset < state.players.length; offset++) {
      const player = state.players[(actor.id + offset) % state.players.length];
      if (!E.targetable(player)) continue;
      const haste = E.hasEffect(player, 'haste')?.power || 0;
      const boost = E.hasEffect(player, 'extramove')?.power || 0;
      return !sameSide(state, actor, player) && player.laps + 1 === state.targetLaps &&
        finishDistance(graph, player) <= 6 + haste + boost ? player : null;
    }
    return null;
  }

  function projectedFinish(context, position, rival) {
    const nextTurn = engineCall(context, E.endTurn, position);
    if (!nextTurn) return null;
    context.opponentForecasts++;
    if (nextTurn.winner !== null) return sameSide(nextTurn, context.actor, nextTurn.players[nextTurn.winner]) ? 0 : 1;
    if (nextTurn.current !== rival.id) return 0;
    if (finishDistance(context.graph, nextTurn.players[rival.id]) > 12) return 0;
    let wins = 0;
    for (const face of [3, 6]) {
      let step = engineCall(context, E.commitMove, { ...nextTurn, phase: 'rolled', dice: face });
      if (!step) return null;
      for (let count = 0; (step.phase === 'move' || step.phase === 'fork') && count < MAX_MOVEMENT_STEPS; count++) {
        let tile;
        if (step.phase === 'fork') {
          // Prefer the shortest remaining checkpoint route. The engine handles
          // forced detours using the isolated sample RNG from the action search.
          let best = Infinity;
          for (const id of step.pending.forkOptions) {
            const player = step.players[rival.id];
            const cpVisited = context.graph.checkpoints.includes(id) ? { ...player.cpVisited, [id]: true } : player.cpVisited;
            const distance = finishDistance(context.graph, { ...player, tile: id, cpVisited });
            if (distance < best) { best = distance; tile = id; }
          }
        }
        step = engineCall(context, E.advanceMove, step, tile);
        if (!step) return null;
      }
      if (step.winner !== null && !sameSide(step, context.actor, step.players[step.winner])) wins++;
    }
    return wins / 2;
  }

  function avoidNextFinish(context, start, offers, best) {
    const rival = nextFinisher(context);
    if (!rival) return best;
    const idleRisk = projectedFinish(context, start, rival);
    if (!idleRisk) return best;
    const options = offers.filter(offer => offer.next.winner === null && offer.score > 0);
    options.sort((a, b) => b.score - a.score);
    let score = best.score;
    if (best.position) {
      const risk = projectedFinish(context, best.position, rival);
      if (risk === null) return best;
      score += (idleRisk - risk) * 70;
    }
    for (const offer of options.slice(0, 3)) {
      if (offer.key === best.key) continue;
      const risk = projectedFinish(context, offer.next, rival);
      if (risk === null) break;
      const guarded = offer.score + offer.preference + (idleRisk - risk) * 70;
      if (guarded > score || guarded === score && offer.key < best.key) {
        best = { action: offer.action, key: offer.key, score: guarded };
        score = guarded;
      }
    }
    return best;
  }

  function actionKey({ type, typeId, plotId, facing, fortressId, targetPlayerId, itemId, target }) {
    return JSON.stringify([type, typeId, plotId, facing, fortressId, targetPlayerId, itemId,
      target?.effect, target?.playerId, target?.fortressId, target?.x, target?.y, target?.steps]);
  }

  function actionOrder(a, b) {
    return a.key < b.key ? -1 : Number(a.key > b.key);
  }

  function batteryPlans(context, start, apply) {
    if (!context.batteryOpenings?.size || ['tallnut', 'repeater', 'torch'].some(t => E.plantBuildBlock(start, t))) return [];
    const actor = start.players[start.current];
    const cost = ['tallnut', 'repeater', 'torch'].reduce((n, t) => n + E.fortressCost(start, actor.id, t), 0);
    if (actor.gold < cost + growthReserve(context, start)) return [];
    const sites = plotAssessment(context, start).sites, geometry = plotGeometry(context);
    const occupied = new Set(start.fortresses.map(f => f.plotId)), plans = [];
    const openings = [...context.batteryOpenings.values()].sort((a, b) => b.value - a.value)
      .filter(o => permanentHasPurpose(context, start, { ...start.map.plots.find(p => p.id === o.action.plotId),
        plotId: o.action.plotId, owner: actor.id, type: 'repeater', facing: o.action.facing })).slice(0, 2);
    for (const opening of openings) {
      const target = start.map.plots.find(p => p.id === opening.action.plotId);
      if (start.fortresses.some(f => f.type === 'torch' &&
          sameSide(start, actor, start.players[f.owner]) && plotDistance(f, target) <= 1)) continue;
      let best;
      for (const i of geometry.plots[geometry.indexes.get(target.id)].neighbors) {
        const torch = start.map.plots[i], torchSite = sites[i];
        if (occupied.has(torch.id) || !torchSite || torchSite.mining || torchSite.contested) continue;
        for (const j of geometry.plots[geometry.indexes.get(target.id)].neighbors) {
          const nut = start.map.plots[j], nutSite = sites[j];
          if (nut.id === torch.id || occupied.has(nut.id) || !nutSite || nutSite.mining || nutSite.contested ||
              plotDistance(nut, torch) > 1) continue;
          const room = geometry.plots[i].neighbors.filter(k => !occupied.has(start.map.plots[k].id) &&
            ![target.id, nut.id].includes(start.map.plots[k].id) && plotDistance(start.map.plots[k], nut) <= 1).length;
          const value = room * 2 - torchSite.opportunity * 3 - nutSite.opportunity * 3;
          if (!best || value > best.value) best = { torch, nut, value };
        }
      }
      if (!best) continue;
      const sequence = [{ type: 'build', typeId: 'tallnut', plotId: best.nut.id, facing: 'N' }, opening.action,
        { type: 'build', typeId: 'torch', plotId: best.torch.id, facing: 'N' }];
      let position = start, firstValue, complete = true;
      for (const action of sequence) {
        const next = engineCall(context, apply, position, action);
        if (!next || next === position) { complete = false; break; }
        position = next;
        firstValue ??= valueOfAction(context, start, position);
      }
      if (!complete) continue;
      const combined = valueOfAction(context, start, position);
      const score = firstValue + Math.max(0, combined - firstValue) * 0.72 ** 2;
      context.trace?.batteryPlans.push({ sequence, firstValue, combined, score });
      if (score > 0) plans.push({ action: sequence[0], key: actionKey(sequence[0]), score, position });
    }
    return plans;
  }

  function heavyFoundationPlans(context, start, apply) {
    if (!context.guardDemand?.size || context.horizon < 2) return [];
    const actor = start.players[start.current], occupied = new Set(start.fortresses.map(f => f.plotId));
    const sites = plotAssessment(context, start).sites, indexes = plotGeometry(context).indexes;
    const demands = [...context.guardDemand.values()].sort((a, b) => b.value - a.value);
    const selected = [], plans = [];
    for (const demand of demands) {
      if (demand.value <= 0 || selected.some(d => d.action.plotId === demand.action.plotId)) continue;
      selected.push(demand);
      if (selected.length === 3) break;
    }
    for (const demand of selected) {
      const target = start.map.plots.find(p => p.id === demand.action.plotId);
      for (const type of demand.block === 'battery-without-tallnut' ? ['tallnut'] : ['wallnut', 'tallnut']) {
        if (E.plantBuildBlock(start, type)) continue;
        if (actor.gold < E.fortressCost(start, actor.id, type) +
            E.fortressCost(start, actor.id, demand.action.typeId) + growthReserve(context, start)) continue;
        let best;
        for (const index of plotGeometry(context).plots[indexes.get(target.id)].neighbors) {
          const plot = start.map.plots[index], site = sites[index];
          if (occupied.has(plot.id) || !site || site.mining || site.contested) continue;
          const planned = { ...plot, id: 'planned-guard', plotId: plot.id, owner: actor.id, type,
            shieldLeft: fortDef(type).shieldHp };
          if (!allowsConstruction(context, { ...start, fortresses: [...start.fortresses, planned] }, demand.action)) continue;
          const existing = start.fortresses.filter(f => sameSide(start, actor, start.players[f.owner]) &&
            fortDef(f.type).category !== 'wall' && E.shieldCovers({ ...plot, type }, f)).length;
          const value = existing * 2 - site.opportunity * 3 - site.road;
          if (!best || value > best.value) best = { plot, value };
        }
        if (!best) continue;
        const guard = { type: 'build', typeId: type, plotId: best.plot.id, facing: 'N' };
        const built = engineCall(context, apply, start, guard);
        if (!built || built === start) continue;
        const result = engineCall(context, apply, built, demand.action);
        if (!result || result === built) continue;
        const firstValue = valueOfAction(context, start, built), combined = valueOfAction(context, start, result);
        const score = firstValue + Math.max(0, combined - firstValue) * 0.72;
        const sequence = [guard, demand.action];
        context.trace?.guardFoundations.push({ sequence, firstValue, combined, score });
        if (score > 0) plans.push({ action: guard, key: actionKey(guard), score, position: result });
      }
    }
    return plans;
  }

  function clusterPlans(context, start, apply) {
    if (!context.lanes.length || context.horizon < 2) return [];
    const ranking = placementContext(context), rankedStart = enduringState(context, start);
    const actor = start.players[start.current];
    const occupied = new Set(start.fortresses.map(fort => fort.plotId));
    const sites = plotAssessment(context, start).sites;
    const indexes = plotGeometry(context).indexes;
    const choices = valuablePlots(context, start);
    const openings = [];
    // Examine a small set of purposeful foundations, then complete a local
    // pair using actual purchases/builds. No free future plants or recharge.
    for (const type of ['cattail', 'repeater']) {
      if (E.plantBuildBlock(start, type)) continue;
      const cost = E.fortressCost(start, actor.id, type);
      if (!allowsRaceFundingBuild(context, start, fortDef(type), cost)) continue;
      for (const plot of choices) {
        const site = sites[indexes.get(plot.id)];
        if (!site || site.mining || site.contested) continue;
        for (const facing of D.FACING_ORDER) {
          const fort = { ...plot, plotId: plot.id, type, owner: actor.id, facing };
          const strategic = strategicAttackValue(ranking, rankedStart, fort);
          if (strategic < 5) continue;
          openings.push({ action: { type: 'build', typeId: type, plotId: plot.id, facing }, fort,
            value: plantValue(ranking, rankedStart, fort) + strategic - cost * 0.05 });
        }
      }
    }
    openings.sort((a, b) => b.value - a.value || actionKey(a.action).localeCompare(actionKey(b.action)));
    const foundations = [];
    for (const opening of openings) {
      if (foundations.some(other => other.action.typeId === opening.action.typeId)) continue;
      foundations.push(opening);
      if (foundations.length === 2) break;
    }
    const plans = [];
    for (const first of foundations) {
      if (!permanentHasPurpose(context, start, first.fort)) continue;
      const built = engineCall(context, apply, start, first.action);
      if (!built || built === start) continue;
      const firstValue = valueOfAction(context, start, built);
      const rankedBuilt = enduringState(context, built);
      const access = new Set(coverage(context.graph, first.fort, rangeOf(ranking, rankedBuilt, first.fort)));
      const returns = new Set([...access].flatMap(index => pushbackRoute(context, built, index, 2)));
      const followUps = [];
      const cells = plotGeometry(context).plotsByCell;
      const nearbyPlots = [];
      for (let x = first.fort.x - 2; x <= first.fort.x + 2; x++) {
        for (let y = first.fort.y - 2; y <= first.fort.y + 2; y++) {
          const index = cells.get(x + ',' + y);
          if (index !== undefined) nearbyPlots.push(start.map.plots[index]);
        }
      }
      for (const type of ['cattail', 'witch', 'goopea', 'bramble', 'repeater', 'torch', 'wallnut', 'tallnut']) {
        if (E.plantBuildBlock(built, type)) continue;
        const def = fortDef(type), cost = E.fortressCost(built, actor.id, type);
        if (!allowsRaceFundingBuild(context, built, def, cost)) continue;
        let best;
        for (const plot of nearbyPlots) {
          if (occupied.has(plot.id) || plot.id === first.action.plotId || plotDistance(plot, first.fort) > 2) continue;
          const site = sites[indexes.get(plot.id)];
          if (!site || site.mining || site.contested) continue;
          for (const facing of def.directional ? D.FACING_ORDER : ['N']) {
            if (!allowsConstruction(context, built, { type: 'build', typeId: type, plotId: plot.id, facing })) continue;
            const fort = { ...plot, plotId: plot.id, type, owner: actor.id, facing, shieldLeft: def.shieldHp };
            const support = def.category === 'wall' || type === 'torch';
            if (support ? plotDistance(fort, first.fort) > 1 : !coverage(context.graph, fort,
              rangeOf(ranking, rankedBuilt, fort)).some(index => access.has(index) || returns.has(index))) continue;
            const value = plantValue(ranking, rankedBuilt, fort) + (support ? strategicSupportValue(ranking, rankedBuilt, fort)
              : strategicAttackValue(ranking, rankedBuilt, fort)) - cost * 0.05;
            if (!best || value > best.value) best = { action: { type: 'build', typeId: type, plotId: plot.id, facing }, value };
          }
        }
        if (best && permanentHasPurpose(context, built,
            { ...start.map.plots.find(p => p.id === best.action.plotId), plotId: best.action.plotId,
              type: best.action.typeId, owner: actor.id, facing: best.action.facing })) followUps.push(best);
      }
      followUps.sort((a, b) => b.value - a.value || actionKey(a.action).localeCompare(actionKey(b.action)));
      const foundation = built.fortresses.find(f => f.plotId === first.action.plotId);
      const guardFirst = foundation && E.rocketImpact(built, foundation) === foundation &&
        followUps.some(o => fortDef(o.action.typeId).category === 'wall');
      const companions = guardFirst ? followUps.filter(o => fortDef(o.action.typeId).category === 'wall') : followUps;
      for (const second of companions.slice(0, 3)) {
        const result = engineCall(context, apply, built, second.action);
        if (!result || result === built) continue;
        const combined = valueOfAction(context, start, result);
        const score = firstValue + Math.max(0, combined - firstValue) * 0.72;
        const sequence = [first.action, second.action];
        context.trace?.clusterPlans.push({ sequence, firstValue, combined, score });
        if (combined > firstValue) plans.push({ action: first.action, key: actionKey(first.action), score, position: result });
      }
    }
    return plans;
  }

  function replacementPlans(context, start, apply) {
    const actor = start.players[start.current];
    const puffs = start.fortresses.filter(fort => fort.owner === actor.id && fort.type === 'puff')
      .sort((a, b) => a.lifeLeft - b.lifeLeft || a.plotId.localeCompare(b.plotId)).slice(0, 3);
    const candidates = [...puffs];
    if (start.gameMode !== 'survival' && (economyPlan(context, start).phase === 'late' || cashValueScale(context, start) < 1)) {
      const ranking = placementContext(context), rankedStart = enduringState(context, start);
      const farms = start.fortresses.filter(f => f.owner === actor.id && fortDef(f.type).income);
      const ready = D.FORTRESSES.filter(d => !d.income && d.category !== 'decoy' && !d.resetAll &&
        !E.plantBuildBlock(start, d.id));
      const sites = farms.map(farm => {
        let value = -Infinity, immediate = 0;
        for (const def of ready) for (const facing of def.directional ? D.FACING_ORDER : ['N']) {
          const fort = { plotId: farm.plotId, x: farm.x, y: farm.y, owner: farm.owner,
            type: def.id, facing, cooldownLeft: def.arm || 0,
            usesLeft: def.uses, disabledTurns: 0, shieldLeft: def.shieldHp };
          const plant = plantValue(ranking, rankedStart, fort);
          const strategic = strategicAttackValue(ranking, rankedStart, fort);
          if (permanentHasPurpose(context, start, fort)) value = Math.max(value, plant + strategic);
          const opportunity = immediateAttackValue(context, start, fort).value;
          if (opportunity > 0) immediate = Math.max(immediate, plantValue(context, start, fort) +
            strategicAttackValue(context, start, fort) + opportunity);
        }
        return { farm, value, immediate };
      });
      // Rank real replacement opportunities, not the old generic plot order.
      // Position scores stay map-based; current runners only decide whether a
      // permanent site remains relevant or opens a separate immediate window.
      const selected = sites.filter(s => Number.isFinite(s.value)).sort((a, b) => b.value - a.value).slice(0, 2);
      const urgent = sites.filter(s => s.immediate > 0).sort((a, b) => b.immediate - a.immediate)[0];
      if (urgent && !selected.includes(urgent)) selected.push(urgent);
      candidates.push(...selected.map(s => s.farm));
      if (context.trace) context.trace.replacementSites = sites.map(({ farm, value, immediate }) =>
        ({ fortressId: farm.id, plotId: farm.plotId, value, immediate, selected: selected.some(s => s.farm === farm) }));
    }
    if (!candidates.length || !actor.shovelOwned && actor.gold < start.config.shovelCost) return [];
    const prefix = actor.shovelOwned ? [] : [{ type: 'buyShovel' }];
    const equipped = prefix.length ? engineCall(context, apply, start, prefix[0]) : start;
    if (!equipped || prefix.length && equipped === start) return [];
    const plans = [];
    for (const puff of candidates) {
      const shovel = { type: 'shovel', fortressId: puff.id };
      const opened = engineCall(context, apply, equipped, shovel);
      if (!opened || opened === equipped) continue;
      const candidates = [];
      buildOffers(context, opened, candidates, fortDef(puff.type).income ? undefined
        : start.map.plots.find(plot => plot.id === puff.plotId));
      const replacements = candidates.filter(({ action }) => action.plotId === puff.plotId &&
        action.typeId !== 'puff' && !fortDef(action.typeId).resetAll &&
        (!fortDef(puff.type).income || !fortDef(action.typeId).income))
        .sort((a, b) => b.value - a.value).slice(0, 2);
      for (const replacement of replacements) {
        const result = engineCall(context, apply, opened, replacement.action);
        if (!result || result === opened) continue;
        const funding = raceShopFunding(context, start);
        if (funding && fortDef(replacement.action.typeId).category !== 'wall' &&
            Math.ceil(Math.max(0, start.config.shopUnlockCost - result.players[actor.id].gold) /
              activeIncome(context, result)) > funding.turns) continue;
        const sequence = [...prefix, shovel, replacement.action];
        const first = prefix.length ? equipped : opened;
        const firstScore = valueOfAction(context, start, first);
        const components = context.trace ? {} : undefined;
        const combined = valueOfAction(context, start, result, components);
        // Price every step, then discount the gain that still needs execution.
        const score = firstScore + Math.max(0, combined - firstScore) * 0.72 ** (sequence.length - 1);
        const plan = { action: sequence[0], key: actionKey(sequence[0]), score, position: result };
        plans.push(plan);
        context.trace?.replacementPlans.push({ sequence, combined, score, components });
      }
    }
    return plans;
  }

  function warpPurchasePlans(context, start, apply) {
    const actor = start.players[start.current];
    if (start.gameMode === 'survival' || actor.items.swap > 0 ||
        !E.mapHasCheckpoints(start) || E.itemBuyBlock(start, 'swap')) return [];
    const targets = context.opponents.filter(target => !E.pastLastCheckpoint(start, target));
    if (!targets.length) return [];
    const action = { type: 'buyItem', itemId: 'swap' };
    const purchased = engineCall(context, apply, start, action);
    if (!purchased || purchased === start || !E.canUseItem(purchased, 'swap')) return [];
    const plans = [];
    for (const target of targets) {
      const use = { type: 'useItem', itemId: 'swap', target: { playerId: target.id } };
      const result = engineCall(context, apply, purchased, use);
      if (!result || result === purchased) continue;
      const components = context.trace ? {} : undefined;
      // Both actions complete in this Action phase without a roll or opposing turn.
      // Score the paid, consumed item and transferred checkpoints together.
      const score = valueOfAction(context, start, result, components);
      plans.push({ action, key: actionKey(action), score, position: result });
      context.trace?.warpPurchases.push({ sequence: [action, use], score, components });
    }
    return plans;
  }

  function openingInvestmentPlan(context, start) {
    const actor = start.players[start.current];
    const cost = E.fortressCost(start, actor.id, 'twinsun');
    if (start.gameMode !== 'race' || context.horizon < 9 || context.income >= 60 ||
        context.income <= 0 || actor.gold >= cost || actor.gold + context.income < cost ||
        E.rechargeLeft(actor, 'twinsun') > 1 || context.threat >= actor.hp) return null;
    // Project known upkeeps, not opponents' moves or purchases. Score only the
    // marginal farm investment relative to that projected financial position.
    let projected = start;
    for (let seat = 0; seat < start.players.length; seat++) {
      projected = engineCall(context, E.endTurn, projected);
      if (!projected || projected.winner !== null) return null;
    }
    if (projected.current !== actor.id || projected.simulatedKnockouts?.[actor.id] ||
        projected.players[actor.id].hp <= context.threat) return null;
    const position = { ...projected, phase: 'action', simulatedKnockouts: {} };
    if (E.plantBuildBlock(position, 'twinsun') || !allowsIncomeBuild(context, position, fortDef('twinsun'))) return null;
    const income = projected.fortresses.reduce((sum, fort) => sum +
      (fort.owner === actor.id && !fort.disabledTurns ? fortDef(fort.type).income || 0 : 0),
    E.passiveIncome(projected, actor.id));
    // A projected upkeep changes horizon, stock and disabled guns. Its scoring
    // context must not inherit memo tables for today's different position.
    const future = tacticalContext({ state: position, actor: position.players[actor.id],
      graph: context.graph, remaining: finishDistance(context.graph, position.players[actor.id]),
      calls: context.calls, capped: false, prepared: new Map(), opponentForecasts: 0,
      opponents: context.opponents.map(p => position.players[p.id]),
      allies: context.allies.map(p => position.players[p.id]) });
    future.horizon = context.horizon - 1;
    const site = bestEconomicPlot(placementContext(future), enduringState(future, position), fortDef('twinsun'));
    if (!site) return null;
    const build = { type: 'build', typeId: 'twinsun', plotId: site.plot.id, facing: 'N' };
    const planted = engineCall(context, E.buildFortress, position, build.plotId, 'twinsun', 'N');
    if (!planted || planted === position) return null;
    future.calls = context.calls;
    const score = valueOfAction(future, position, planted);
    context.calls = future.calls;
    context.capped ||= future.capped;
    const action = { type: 'endTurn' };
    context.trace?.waitInvestments.push({ action, nextOwnAction: build,
      projectedGold: position.players[actor.id].gold, income, score });
    return { action, key: actionKey(action), score, waitForTwin: true };
  }

  function finishingPurchasePlan(context, start) {
    const actor = start.players[start.current], cost = E.itemDef('gamble').cost;
    if (start.gameMode === 'survival' || !actor.shopOwned || actor.items.gamble > 0 ||
        actor.laps + 1 !== start.targetLaps || stepsToWin(context, actor) > 6 ||
        actor.gold + economyPlan(context, start).next < cost ||
        context.allies.some(ally => stepsToWin(context, ally) < stepsToWin(context, actor))) return;
    // Conditional next-own-turn projection, as in the opening investment plan:
    // run actual upkeeps and effect expiry, without inventing enemy moves/builds.
    // Keep at least 80 calls for today's ordinary action search.
    const limit = Math.min(context.calls + 80, MAX_SIMULATIONS - 80);
    if (limit <= context.calls) return;
    const future = { state: start, actor, graph: context.graph, remaining: context.remaining,
      calls: context.calls, simulationLimit: limit, capped: false, prepared: new Map(),
      opponentForecasts: 0, allies: context.allies, opponents: context.opponents };
    let projected = start;
    for (let seat = 0; seat < start.players.filter(p => p.alive !== false).length; seat++) {
      projected = engineCall(future, E.endTurn, projected);
      if (!projected || projected.winner !== null) break;
    }
    if (projected && projected.winner === null && projected.current === actor.id &&
        !projected.simulatedKnockouts?.[actor.id] && !E.itemBuyBlock(projected, 'gamble')) {
      const player = projected.players[actor.id];
      Object.assign(future, { state: projected, actor: player,
        remaining: finishDistance(context.graph, player),
        allies: context.allies.map(p => projected.players[p.id]),
        opponents: context.opponents.map(p => projected.players[p.id]) });
      const normal = distribution(future, []);
      if (normal) {
        const face = normal.scores.indexOf(Math.max(...normal.scores)) + 1;
        const paid = meanOutcome(future, [{ id: 'gamble', buy: true, target: { steps: face } }], null, null);
        const gain = paid === null ? 0 : paid - normal.mean - cost * 0.036;
        if (paid === 130 && gain > 0) context.finishFunding = {
          cost, face, gain, normalMean: normal.mean, projectedGold: player.gold,
          income: player.gold - actor.gold, baselineIncome: economyPlan(context, start).next,
          projectedTurn: projected.turn,
          assumptions: 'Known upkeeps and expiry; six dice and isolated event samples; no intervening enemy moves, purchases, attacks or Warp.'
        };
      }
    }
    context.calls = future.calls;
    if (context.trace) context.trace.finishFunding = context.finishFunding || { inconclusive: true, budget: future.capped };
  }

  function fundsFinishingPurchase(context, state) {
    const plan = context.finishFunding;
    if (!plan) return true;
    const actor = state.players[context.actor.id];
    if (actor.items.gamble > 0) return true;
    const changedIncome = economyPlan(context, state).next - plan.baselineIncome;
    return actor.gold + plan.income + changedIncome >= plan.cost;
  }

  function prepareFinisher(context, input, ward) {
    let state = input;
    const use = (id, target) => {
      const actor = state.players[state.current];
      if (!actor.items[id]) {
        if (E.itemBuyBlock(state, id)) return true;
        const bought = engineCall(context, E.buyItem, state, id);
        if (!bought) return false;
        if (bought === state) return true;
        state = bought;
      }
      if (!E.canUseItem(state, id)) return true;
      const next = engineCall(context, E.useItem, state, id, target);
      if (!next) return false;
      state = next; return true;
    };
    if (ward) for (let n = 0; n < 2; n++) {
      const stacks = state.players[state.current].aegisStacks || 0;
      if (stacks >= 2) break;
      if (!use('aegis', null)) return null;
      if ((state.players[state.current].aegisStacks || 0) === stacks) break;
    }
    if (!state.players[state.current].aegisStacks) for (const effect of ['root', 'slow']) {
      if (E.hasEffect(state.players[state.current], effect) && !use('antidote', { effect })) return null;
    }
    while ((state.players[state.current].aegisStacks || 0) < 2) {
      const actor = state.players[state.current];
      if (actor.hp >= actor.maxHp) break;
      const hp = actor.hp;
      if (!use('heal', null)) return null;
      if (state.players[state.current].hp === hp) break;
    }
    return state;
  }

  function possibleEntries(context, state, player) {
    let maximum = 6 + (E.hasEffect(player, 'haste')?.power || 0) + (E.hasEffect(player, 'extramove')?.power || 0);
    const remedy = id => player.items[id] > 0 || player.shopOwned && !E.hasEffect(player, 'curse') &&
      (E.shopStockOf(player, id) > 0 || E.shopRestockIn(player, id) === 1);
    if (!remedy('aegis') && !remedy('antidote')) {
      if (E.hasEffect(player, 'root')) maximum = 0;
      else if (E.hasEffect(player, 'slow')) maximum = Math.ceil(maximum / (E.hasEffect(player, 'slow').power || 2));
    }
    const reached = new Set();
    if (maximum > MAX_MOVEMENT_STEPS) return new Set(context.graph.tiles.map((_, i) => i));
    const pushes = Array.from({ length: context.graph.count }, () => 0);
    for (const f of state.fortresses) if (!sameSide(state, player, state.players[f.owner]) &&
        fortDef(f.type).fx?.kind === 'knockback' && !f.cooldownLeft && !f.disabledTurns &&
        (!fortDef(f.type).uses || f.usesLeft > 0)) {
      for (const i of coverage(context.graph, f, E.effRange(state, f))) pushes[i] += fortDef(f.type).fx.amount;
    }
    const queue = [[context.graph.index.get(player.tile), maximum]], seen = new Set();
    for (let scan = 0; scan < queue.length; scan++) {
      const [index, left] = queue[scan], key = left * context.graph.count + index;
      if (left <= 0 || seen.has(key)) continue;
      seen.add(key);
      for (const next of context.graph.forward[index]) {
        if (context.graph.tiles[next].id === state.map.start && E.pastLastCheckpoint(state, player)) continue;
        reached.add(next); queue.push([next, left - 1]);
        // Include every possible backward destination; traversing backward does
        // not itself fire a gun, but later forward re-entry can do so.
        if (pushes[next]) for (const previous of pushbackRoute(context, state, next, pushes[next]))
          queue.push([previous, left - 1]);
      }
    }
    return reached;
  }

  function mayShareInterception(context, state, earlier, target) {
    const a = possibleEntries(context, state, earlier), b = possibleEntries(context, state, state.players[target.id]);
    if (!a.size || !b.size) return false;
    return state.fortresses.some(f => {
      const def = fortDef(f.type);
      if (def.global || !def.range || !def.damage && !def.fx && !def.instakill && !def.steal ||
          f.cooldownLeft || f.disabledTurns || def.uses && f.usesLeft <= 0 ||
          sameSide(state, earlier, state.players[f.owner]) || sameSide(state, target, state.players[f.owner])) return false;
      const tiles = coverage(context.graph, f, E.effRange(state, f));
      return tiles.some(i => a.has(i)) && tiles.some(i => b.has(i));
    });
  }

  function finisherCanWin(context, position, target) {
    const maximum = 6 + (E.hasEffect(target, 'haste')?.power || 0) + (E.hasEffect(target, 'extramove')?.power || 0);
    if (stepsToWin(context, position.players[target.id]) > maximum) return { canWin: false, reason: 'distance' };
    const changed = new Map(); let complete = true;
    const record = state => {
      const remaining = new Map(state.fortresses.map(f => [f.id, f]));
      for (const fort of position.fortresses) {
        const next = remaining.get(fort.id), prior = changed.get(fort.id) || {};
        if (!next) { changed.set(fort.id, { removed: true }); continue; }
        const delta = { ...prior };
        if (next.cooldownLeft > fort.cooldownLeft) delta.cooldownLeft = Math.max(prior.cooldownLeft || 0, next.cooldownLeft);
        if (next.usesLeft < fort.usesLeft) delta.usesLeft = Math.min(prior.usesLeft ?? fort.usesLeft, next.usesLeft);
        if (next.shieldLeft < fort.shieldLeft) delta.shieldLeft = Math.min(prior.shieldLeft ?? fort.shieldLeft, next.shieldLeft);
        if (next.disabledTurns > fort.disabledTurns) delta.disabledTurns = Math.max(prior.disabledTurns || 0, next.disabledTurns);
        if (Object.keys(delta).length) changed.set(fort.id, delta);
      }
    };
    for (let sample = 0; sample < SAMPLES; sample++) {
      let next = { ...position, rng: publicSeed(context.state, context.actor, 40 + sample), log: [] };
      let earlierChanges = 0;
      for (let seat = 0; next.current !== target.id && seat < position.players.length; seat++) {
        if (next.current !== context.actor.id) {
          const prior = context.finishSpent?.get(position)?.get(next.current);
          if (prior) {
            earlierChanges += prior.size;
            next = { ...next, fortresses: next.fortresses.filter(f => !prior.get(f.id)?.removed).map(f => {
              const change = prior.get(f.id);
              if (!change) return f;
              return { ...f,
                ...(change.cooldownLeft !== undefined ? { cooldownLeft: Math.max(f.cooldownLeft || 0, change.cooldownLeft) } : {}),
                ...(change.usesLeft !== undefined ? { usesLeft: Math.min(f.usesLeft, change.usesLeft) } : {}),
                ...(change.shieldLeft !== undefined ? { shieldLeft: Math.min(E.shieldLeftOf(f), change.shieldLeft) } : {}),
                ...(change.disabledTurns !== undefined ? { disabledTurns: Math.max(f.disabledTurns || 0, change.disabledTurns) } : {}) };
            }) };
          } else if (mayShareInterception(context, next, next.players[next.current], target)) {
            return null; // Do not grant an unproved extra shot to a later rival.
          }
        }
        next = engineCall(context, E.endTurn, next);
        if (!next) return null;
        if (next.winner !== null) return { canWin: !sameSide(next, context.actor, next.players[next.winner]) };
      }
      if (next.current !== target.id) return null;
      const player = next.players[target.id];
      if (stepsToWin(context, player) > 6 + (E.hasEffect(player, 'haste')?.power || 0) +
          (E.hasEffect(player, 'extramove')?.power || 0)) { complete = false; continue; }
      const seen = new Set();
      // Bare/cured/healed and ward-first/cured/healed are legal public replies.
      // No free item, stock or extra big-item slot is invented by the forecast.
      for (const ward of [false, true]) {
        const prepared = prepareFinisher(context, next, ward);
        if (!prepared) return null;
        const rival = prepared.players[target.id];
        const key = JSON.stringify([rival.hp, rival.gold, rival.items, rival.effects, rival.aegisStacks]);
        if (seen.has(key)) continue;
        seen.add(key);
        for (const face of [...FACES].reverse()) {
          const first = engineCall(context, E.commitMove, { ...prepared, phase: 'rolled', dice: face, chosenRoll: false });
          if (!first) return null;
          let layer = [first];
          for (let step = 0; layer.length && step <= MAX_MOVEMENT_STEPS; step++) {
            const moves = [];
            for (const state of layer) {
              if (state.winner !== null && sameSide(state, rival, state.players[state.winner]))
                return { canWin: true, sample, face, ward, hp: rival.hp, stacks: rival.aegisStacks || 0, earlierChanges };
              if (!['move', 'fork'].includes(state.phase)) { record(state); continue; }
              if (step === MAX_MOVEMENT_STEPS) return null;
              for (const choice of state.phase === 'fork' ? state.pending.forkOptions : [null]) {
                const moved = engineCall(context, E.advanceMove, state, choice);
                if (!moved) return null;
                moves.push(moved);
              }
            }
            moves.sort((a, b) => stepsToWin(context, a.players[target.id]) - stepsToWin(context, b.players[target.id]) ||
              b.players[target.id].hp - a.players[target.id].hp);
            layer = moves.slice(0, BEAM_WIDTH);
          }
        }
      }
    }
    if (complete) {
      context.finishSpent ??= new WeakMap();
      if (!context.finishSpent.has(position)) context.finishSpent.set(position, new Map());
      context.finishSpent.get(position).set(target.id, changed);
    }
    return { canWin: false, reason: 'engine forecast' };
  }

  function stopImminentFinish(context, start) {
    if (start.gameMode === 'survival') return null;
    const actor = start.players[start.current], targets = [];
    for (let offset = 1; offset < start.players.length; offset++) {
      const target = start.players[(actor.id + offset) % start.players.length];
      if (!E.targetable(target)) continue;
      if (sameSide(start, actor, target)) break; // The ally gets the next defensive decision.
      const maximum = 6 + (E.hasEffect(target, 'haste')?.power || 0) + (E.hasEffect(target, 'extramove')?.power || 0);
      if (target.laps + 1 === start.targetLaps && stepsToWin(context, target) <= maximum) targets.push(target);
    }
    if (!targets.length) return null;
    const search = { ...context, trace: undefined, tracePlacementRankings: false,
      simulationLimit: MAX_SIMULATIONS - 80, capped: false };
    const detail = { targets: targets.map(p => p.id), forecasts: [], plans: [],
      assumptions: 'Known upkeeps; two public event samples; six dice; bounded forks; legal cured/healed and ward-first replies. Earlier completed forecasts retain spent gun readiness/uses conservatively across continuations. Unknown shared interceptions are inconclusive; other actions are not simulated.' };
    const finish = action => {
      context.calls = search.calls;
      if (context.trace) context.trace.immediateDefense = { ...detail, selected: action,
        ...(action ? { alternativesCapped: search.capped || undefined } : { inconclusive: search.capped || undefined }) };
      return action;
    };
    const threats = [];
    for (const target of targets) {
      const forecast = finisherCanWin(search, start, target);
      detail.forecasts.push({ player: target.id, ...forecast });
      if (!forecast && !threats.length) return finish(null);
      if (!forecast) { threats.push(target); continue; }
      if (forecast.canWin) threats.push(target);
    }
    if (!threats.length) return finish(null);
    const probe = (position, sequence) => {
      if (!position) return null;
      const forecasts = [];
      for (const target of targets) {
        const result = finisherCanWin(search, position, target);
        forecasts.push({ player: target.id, ...result });
        if (!result || result.canWin) {
          detail.plans.push({ sequence, forecasts, preventsAll: false }); return null;
        }
      }
      detail.plans.push({ sequence, forecasts, preventsAll: true });
      return sequence[0];
    };
    // Prove the reset fallback before spending the search budget on more
    // speculative guns. Prefer a non-rewinding defense when one is verified.
    let rewind;
    if (!E.plantBuildBlock(start, 'thyme')) {
      const plot = start.map.plots.find(p => !start.fortresses.some(f => f.plotId === p.id));
      if (plot) {
        const action = { type: 'build', typeId: 'thyme', plotId: plot.id, facing: 'N' };
        const rewound = engineCall(search, E.buildFortress, start, plot.id, 'thyme', 'N');
        if (rewound && rewound !== start) rewind = probe(rewound, [action]);
      }
    }
    const ready = E.hasEffect(actor, 'nosniper') ? [] : start.fortresses.filter(f => f.owner === actor.id &&
      fortDef(f.type).global && !f.cooldownLeft && !f.disabledTurns).slice(0, 2);
    for (const target of threats) for (let i = 0; i < ready.length; i++) {
      const first = { type: 'fireSniper', fortressId: ready[i].id, targetPlayerId: target.id };
      const shot = engineCall(search, E.fireSniper, start, ready[i].id, target.id);
      if (!shot || shot === start) continue;
      const choice = probe(shot, [first]); if (choice) return finish(choice);
      for (let j = i + 1; j < ready.length; j++) {
        const second = { type: 'fireSniper', fortressId: ready[j].id, targetPlayerId: target.id };
        const twice = engineCall(search, E.fireSniper, shot, ready[j].id, target.id);
        if (twice && twice !== shot) { const choice = probe(twice, [first, second]); if (choice) return finish(choice); }
      }
    }
    // Check existing map-ranked ground placements before spending on a Launcher
    // or rewinding a runner. START itself cannot be attacked before victory.
    const offers = [];
    buildOffers(search, start, offers);
    const approach = new Set();
    for (const rival of threats) {
      let layer = [context.graph.index.get(rival.tile)];
      for (let step = 0; step < 6 && layer.length; step++) {
        layer = [...new Set(layer.flatMap(i => context.graph.forward[i]))].filter(i => context.graph.tiles[i].id !== start.map.start);
        for (const index of layer) approach.add(index);
      }
    }
    const ground = offers.filter(o => {
      if (o.action.type !== 'build') return false;
      const def = fortDef(o.action.typeId);
      if (def.global || def.resetAll || !def.damage && !def.fx && !def.instakill) return false;
      const plot = start.map.plots.find(p => p.id === o.action.plotId);
      const fort = { ...plot, type: def.id, owner: actor.id, facing: o.action.facing };
      return coverage(context.graph, fort, E.effRange(start, fort)).some(i => approach.has(i));
    }).sort((a, b) => b.value - a.value).slice(0, 3);
    for (const { action } of ground) {
      const built = engineCall(search, E.buildFortress, start, action.plotId, action.typeId, action.facing);
      if (!built || built === start) continue;
      const choice = probe(built, [action]); if (choice) return finish(choice);
    }
    if (!E.hasEffect(actor, 'nosniper') && !E.plantBuildBlock(start, 'cactus')) {
      const plot = globalPlot(context, start);
      if (plot) {
        const action = { type: 'build', typeId: 'cactus', plotId: plot.id, facing: 'N' };
        const built = engineCall(search, E.buildFortress, start, plot.id, 'cactus', 'N');
        if (built && built !== start) for (const target of threats) {
          const fort = built.fortresses.at(-1), fire = { type: 'fireSniper', fortressId: fort.id, targetPlayerId: target.id };
          const shot = engineCall(search, E.fireSniper, built, fort.id, target.id);
          if (shot && shot !== built) { const choice = probe(shot, [action, fire]); if (choice) return finish(choice); }
        }
      }
    }
    return finish(rewind || null);
  }

  function runnerRemedy(context, start) {
    if (start.gameMode === 'survival') return null;
    const actor = start.players[start.current];
    const poison = remainingEffectAfterAction(start, actor, 'poison');
    if (!poison || actor.aegisStacks >= 2) return null;
    const setback = finishDistance(context.graph, { ...actor, tile: actor.lastCheckpoint || start.map.start }) - context.remaining;
    const exposure = poison.power + context.threat;
    const heal = E.itemDef('heal').heal;
    // When Root needs the held cure, a Berry can preserve the move AND the
    // planned builds. Otherwise prefer the normal comparison unless a cure
    // alone cannot cross the predicted gun damage.
    const needsRootCure = E.hasEffect(actor, 'root') && E.canUseItem(start, 'antidote');
    if (setback < 5 || actor.hp > exposure || actor.hp + heal <= exposure ||
        !needsRootCure && actor.hp > context.threat) return null;
    if (E.canUseItem(start, 'heal')) return { type: 'useItem', itemId: 'heal', target: null };
    if (!actor.items.heal && !E.itemBuyBlock(start, 'heal')) {
      const purchased = engineCall(context, E.buyItem, start, 'heal');
      if (purchased && E.canUseItem(purchased, 'heal')) return { type: 'buyItem', itemId: 'heal' };
    }
    return null;
  }

  function fortifyPermanentCluster(context, state) {
    const ranking = placementContext(context), rankedState = enduringState(context, state);
    const actor = state.players[state.current];
    const mine = context.opponents.some(p => p.items.mine > 0) || state.mines.length > 0;
    const battery = new Set(state.fortresses.filter(f => sameSide(state, actor, state.players[f.owner]) && f.type === 'torch')
      .flatMap(f => batteryMembers(state, f)).map(f => f.id));
    const needsTall = new Set(state.fortresses.filter(f => battery.has(f.id) && !tallCovers(state, f)).map(f => f.id));
    const assets = state.fortresses.filter(f => {
      if (f.owner !== actor.id && !needsTall.has(f.id) || f.disabledTurns > context.horizon) return false;
      const unguarded = E.rocketImpact(state, f) === f;
      const blast = (mine || needsTall.has(f.id)) && !tallCovers(state, f);
      if (!unguarded && !blast) return false;
      const def = fortDef(f.type);
      if (def.uses && f.usesLeft < 2 || def.consumable && f.cooldownLeft > context.horizon) return false;
      return (def.global || battery.has(f.id) || strategicAttackValue(ranking, rankedState, f) >= 8) && permanentHasPurpose(context, state, f);
    });
    if (!assets.length) return null;
    const hostileWeapons = context.opponents.reduce((n, p) => n + (p.items.rocket || 0) +
      (p.shopOwned ? Math.min(E.shopStockOf(p, 'rocket'), Math.floor(p.gold / E.itemDef('rocket').cost)) : 0), 0);
    const types = mine || needsTall.size || hostileWeapons >= 2 ? ['tallnut', 'wallnut'] : ['wallnut', 'tallnut'];
    const occupied = new Set(state.fortresses.map(f => f.plotId));
    for (const type of types) {
      if (E.plantBuildBlock(state, type)) continue;
      if (!allowsRaceFundingBuild(context, state, fortDef(type), E.fortressCost(state, actor.id, type))) continue;
      let best;
      for (const plot of state.map.plots) {
        if (occupied.has(plot.id) || state.mines.some(m => plotDistance(plot, m) <= (m.radius || 1))) continue;
        const targets = assets.filter(f => plotDistance(plot, f) <= 1 && (type === 'tallnut' || !needsTall.has(f.id)));
        if (!targets.length) continue;
        if (targets.every(f => E.rocketImpact(state, f) !== f && !needsTall.has(f.id)) && targets.length < 2) continue;
        const room = [];
        for (const neighbor of plotGeometry(context).plots[plotGeometry(context).indexes.get(plot.id)].neighbors) {
          const future = state.map.plots[neighbor];
          if (occupied.has(future.id)) continue;
          const potential = Math.max(...D.FACING_ORDER.map(facing => {
            const access = new Set(coverage(context.graph, { ...future, type: 'repeater', facing }, 4));
            return mapStrategy(context).entries.reduce((best, e) => access.has(e.index)
              ? Math.max(best, e.chance * (e.finish * 1.5 + e.checkpoint + e.hazards)) : best, 0);
          }));
          room.push(potential);
        }
        room.sort((a, b) => b - a);
        const expansion = room.slice(0, 2).reduce((n, v) => n + v, 0) * 3;
        const value = expansion + targets.reduce((n, f) => n + (fortDef(f.type).global
          ? E.fortressCost(state, actor.id, 'cactus') * 0.04 : needsTall.has(f.id)
            ? Math.max(8, plantValue(ranking, rankedState, f) * 0.3) : strategicAttackValue(ranking, rankedState, f)), 0);
        if (!best || value > best.value) best = { plot, value, targets, expansion };
      }
      if (!best) continue;
      const action = { type: 'build', typeId: type, plotId: best.plot.id, facing: 'N' };
      const built = engineCall(context, E.buildFortress, state, best.plot.id, type, 'N');
      if (!built || built === state || !fundsFinishingPurchase(context, built) ||
          best.targets.some(f => E.rocketImpact(built, f) === f || needsTall.has(f.id) && !tallCovers(built, f))) continue;
      if (context.trace) context.trace.fortification = { threatClass: 'permanent', action,
        assets: best.targets.map(f => f.id), shield: fortDef(type).shieldHp, expansion: best.expansion,
        reason: needsTall.size ? 'Tall-nut blast cover for the Repeater/Torch battery'
          : mine || hostileWeapons >= 2 ? 'Mine or multiple public Rocket purchases' : 'Protect the strategic core before expanding' };
      return action;
    }
    return null;
  }

  function cureBuildPlan(context, start, apply) {
    if (start.gameMode === 'survival' || !E.hasEffect(context.actor, 'buildlock')) return null;
    const status = E.hasEffect(context.actor, 'buildlock');
    const prefix = [];
    let prepared = start;
    if (!E.canUseItem(prepared, 'antidote')) {
      if (context.actor.items.antidote || E.itemBuyBlock(prepared, 'antidote')) return null;
      const buy = { type: 'buyItem', itemId: 'antidote' };
      prepared = engineCall(context, apply, prepared, buy);
      if (!prepared || prepared === start) return null;
      prefix.push(buy);
    }
    const cure = { type: 'useItem', itemId: 'antidote', target: { effect: 'buildlock' } };
    const cleared = engineCall(context, apply, prepared, cure);
    if (!cleared || cleared === prepared) return null;
    prefix.push(cure);
    const free = start.map.plots.length - start.fortresses.length;
    const scarce = free === 1 && context.opponents.some(p => D.FORTRESSES.some(d =>
      !E.plantBuildBlock({ ...cleared, current: p.id }, d.id)));
    const threatened = start.mines.length || context.opponents.some(p => p.items.rocket > 0 || p.items.mine > 0);
    const candidates = [];
    buildOffers(context, cleared, candidates);
    candidates.sort((a, b) => b.value - a.value);
    let best;
    for (const offer of candidates.slice(0, 3)) {
      const result = engineCall(context, apply, cleared, offer.action);
      if (!result || result === cleared) continue;
      const fort = result.fortresses.find(f => f.plotId === offer.action.plotId);
      if (!fort) continue;
      const opportunity = immediateAttackValue(context, cleared, fort).value;
      const guard = threatened && fortDef(fort.type).category === 'wall';
      // One-turn Frost is usually worth waiting out. Pay to clear it only for
      // a concrete current interception, protection or a contested last site.
      if (status.turns <= 1 && !scarce && !guard && opportunity < 6) continue;
      const components = context.trace ? {} : undefined;
      const score = valueOfAction(context, start, result, components);
      const sequence = [...prefix, offer.action];
      context.trace?.cureBuildPlans.push({ sequence, score, scarce, opportunity, guard: !!guard, components });
      if (score > 0 && (!best || score > best.score)) best = {
        action: sequence[0], key: actionKey(sequence[0]), score, position: result
      };
    }
    return best;
  }

  function survivalPoisonRemedy(context, state) {
    const actor = state.players[state.current], poison = remainingEffectAfterAction(state, actor, 'poison');
    if (!poison || poison.power < actor.hp) return null;
    // A new Tall-nut must never consume the only affordable remedy before a
    // lethal upkeep. Verify the real item result, including blocked healing.
    for (const itemId of ['antidote', 'heal']) {
      const target = itemId === 'antidote' ? { effect: 'poison' } : null;
      const use = { type: 'useItem', itemId, target };
      const survives = next => next && next.players[actor.id].hp >
        (remainingEffectAfterAction(next, next.players[actor.id], 'poison')?.power || 0);
      if (E.canUseItem(state, itemId)) {
        const result = engineCall(context, E.useItem, state, itemId, target);
        if (result && result !== state && survives(result)) return use;
      }
      if (actor.items[itemId] || E.itemBuyBlock(state, itemId)) continue;
      const purchased = engineCall(context, E.buyItem, state, itemId);
      if (!purchased || purchased === state || !E.canUseItem(purchased, itemId)) continue;
      const result = engineCall(context, E.useItem, purchased, itemId, target);
      if (result && result !== purchased && survives(result)) return { type: 'buyItem', itemId };
    }
    return null;
  }

  function actionDecision(context, apply, raceProposal) {
    const start = scenario(context, 0);
    const trace = context.trace;
    const immediateWarp = winningWarp(context, start);
    if (immediateWarp) return immediateWarp;
    context.stoppingFinish = true;
    const finishingShot = stopImminentFinish(context, start);
    context.stoppingFinish = false;
    if (finishingShot) { context.emergencyConstruction = true; return finishingShot; }
    if (start.gameMode === 'survival') {
      const poisonRemedy = survivalPoisonRemedy(context, start);
      if (poisonRemedy) return poisonRemedy;
    }
    const poison = remainingEffectAfterAction(start, context.actor, 'poison');
    if (start.gameMode !== 'survival' && poison && poison.power >= context.actor.hp) {
      if (E.canUseItem(start, 'antidote')) return { type: 'useItem', itemId: 'antidote', target: { effect: 'poison' } };
      if (!context.actor.items.antidote && !E.itemBuyBlock(start, 'antidote')) {
        const purchased = engineCall(context, E.buyItem, start, 'antidote');
        if (purchased && purchased !== start && E.canUseItem(purchased, 'antidote')) return { type: 'buyItem', itemId: 'antidote' };
      }
    }
    const remedy = runnerRemedy(context, start);
    if (remedy) return remedy;
    finishingPurchasePlan(context, start);
    // Keep concrete checkpoint exchanges/rewinds ahead of a farm purchase
    // that could consume their funding. This retains the existing item plan;
    // ordinary speculative interception receives no such exception.
    const warpPlans = warpPurchasePlans(context, start, apply);
    const advances = next => stepsToWin(context, context.actor) - stepsToWin(context, next.players[start.current]);
    const tempo = warpPlans.filter(plan => advances(plan.position) >= 12 || plan.position.winner !== null);
    if (start.gameMode !== 'survival') {
      if (E.canUseItem(start, 'swap')) for (const foe of context.opponents) {
        const action = { type: 'useItem', itemId: 'swap', target: { playerId: foe.id } };
        const next = engineCall(context, apply, start, action);
        if (next && next !== start && advances(next) >= 12) tempo.push({ action, score: valueOfAction(context, start, next) });
      }
      if (!E.plantBuildBlock(start, 'thyme')) {
        const plot = start.map.plots.find(p => !start.fortresses.some(f => f.plotId === p.id));
        if (plot) {
          const action = { type: 'build', typeId: 'thyme', plotId: plot.id, facing: 'N' };
          const next = engineCall(context, apply, start, action);
          if (next && next !== start) {
            const loss = stepsToWin(context, next.players[start.current]) - stepsToWin(context, context.actor);
            const delay = Math.max(0, ...context.opponents.map(p => stepsToWin(context, next.players[p.id]) - stepsToWin(context, p))) - loss;
            if (delay >= 12 || context.actor.hp <= context.threat && next.players[start.current].hp > context.threat)
              tempo.push({ action, score: valueOfAction(context, start, next) });
          }
        }
      }
    }
    const decisive = tempo.sort((a, b) => b.score - a.score)[0];
    if (decisive?.score > RACE_PLAN_VALUE) return decisive.action;
    // A funded Mine already has a fuse. Complete its cheap sacrificial block
    // before ordinary farm expansion, rather than abandon the paid clear.
    const mineDenial = mineDenialPlan(context, start, apply);
    if (mineDenial && cashValueScale(context, start) < 1 &&
        mineDenial.position.players[context.actor.id].gold >= Math.max(start.config.shopUnlockCost, context.income * 2) &&
        !context.opponents.some(p => p.laps + 1 === start.targetLaps && stepsToWin(context, p) <= 12)) return mineDenial.action;
    const economic = economicDecision(context, start);
    if (economic) {
      const decision = context.economyDecision;
      const interception = fundedInterception(context, start);
      if (interception) return interception;
      context.economyDecision = decision;
      return economic;
    }
    let proposal;
    if (raceProposal && start.gameMode !== 'survival') {
      const map = { ...start.map, plots: valuablePlots(context, start) };
      const sample = { rng: publicSeed(start, context.actor, SAMPLES) };
      proposal = raceProposal({ ...start, map }, () => E.rand(sample));
      // Shop acquisitions compete on their own utility; a legacy proposal
      // cannot add a fixed bonus to spending money instead of building.
      if (proposal?.type === 'buyItem') {
        if (trace) trace.deferredShopPurchase = proposal;
        proposal = null;
      }
      if (proposal?.type === 'useItem' && proposal.itemId === 'antidote' &&
          !importantCure(context, start, context.actor, proposal.target?.effect)) proposal = { type: 'endTurn' };
      if (proposal?.type === 'build') {
        const def = fortDef(proposal.typeId);
        if (!allowsRaceFundingBuild(context, start, def, E.fortressCost(start, context.actor.id, def.id))) {
          proposal = null;
        } else if (def.income || def.category === 'decoy') {
          const site = bestEconomicPlot(context, start, def);
          proposal = site ? { ...proposal, plotId: site.plot.id } : null;
        } else if (!def.resetAll && assessedPlot(context, start, proposal.plotId)?.contested &&
            !mayInvestInContestedPlot(context, start, def, E.fortressCost(start, context.actor.id, def.id))) {
          proposal = null;
        }
      }
    }
    const preliminary = offersFor(context, start);
    // An immediate interception can precede fortification (the human Chard
    // example). Otherwise protect an established map control core before more
    // permanent expansion. Only an engine-accepted wall may satisfy this rule.
    const urgentInterception = preliminary.some(o => o.threatClass === 'immediate' && o.opportunity.targets.some(t =>
      t.meanLostSteps >= 3 || t.knockoutChance >= 0.5));
    if (!urgentInterception) {
      const guard = fortifyPermanentCluster(context, start);
      if (guard) return guard;
    }
    const guardedFoundations = [...batteryPlans(context, start, apply), ...heavyFoundationPlans(context, start, apply)];
    if (proposal?.type === 'build') {
      const def = fortDef(proposal.typeId);
      if (!def.resetAll) {
        // Keep Medium's plant-type proposal, but let Hard choose its plot and
        // direction. A sampled legacy placement gets no positional preference.
        const original = proposal;
        proposal = preliminary.find(offer => offer.action.type === 'build' && offer.action.typeId === def.id)?.action || null;
        if (trace) trace.proposalPlacement = { original, normalized: proposal };
      }
    }
    const proposedKey = proposal && actionKey(proposal);
    const planValue = start.gameMode === '2v2' ? TEAM_PLAN_VALUE - Math.min(22, context.supportLag * 0.65) : RACE_PLAN_VALUE;
    const candidates = preliminary.map(offer => ({ ...offer, key: actionKey(offer.action) }));
    if (proposal && proposal.type !== 'endTurn' && !candidates.some(({ key }) => key === proposedKey)) {
      if (candidates.length >= SHORTLIST) candidates.pop();
      candidates.unshift({ action: proposal, key: proposedKey });
    }
    const offers = [];
    for (const { action, key, killShot, threatClass, opportunity } of candidates) {
      const next = engineCall(context, apply, start, action);
      if (!next || next === start) continue;
      if (start.gameMode !== 'survival' && action.type === 'buyItem' &&
          next.players[start.current].gold < growthReserve(context, start)) continue;
      const components = trace ? {} : undefined;
      const rocketSource = action.type === 'useItem' && action.itemId === 'rocket' ? start : undefined;
      let score = valueOfAction(context, start, next, components, rocketSource);
      const preference = key === proposedKey && action.itemId !== 'rocket' && action.itemId !== 'mine' ? planValue : 0;
      const outcomes = trace && action.itemId === 'blindbox' ? [] : undefined;
      if (action.itemId === 'blindbox') {
        let expected = 0, weight = 0;
        for (const { id, w } of E.itemDef('blindbox').odds) {
          if (w <= 0) continue;
          const result = engineCall(context, E.previewBlindBox, start, id);
          if (!result || result === start) {
            weight = 0;
            break;
          }
          const parts = trace ? {} : undefined;
          const evaluated = valueOfAction(context, start, result, parts);
          outcomes?.push({ id, weight: w, score: evaluated, components: parts });
          weight += w;
          expected += w * evaluated;
        }
        if (weight === 0) continue;
        score = expected / weight;
      }
      trace?.candidates.push({ action, score, preference, components, outcomes, threatClass, opportunity });
      offers.push({ action, key, next, score, preference, killShot });
    }
    offers.sort((a, b) => (b.score + b.preference) - (a.score + a.preference) || actionOrder(a, b));
    context.nonLauncherAlternative = offers.find(o => o.score + o.preference > 0 &&
      !(o.action.type === 'build' && fortDef(o.action.typeId).global))?.action;
    const end = { type: 'endTurn' };
    // Only an actual pass recommendation carries the conservative plan value.
    // Rejecting a shop purchase must not manufacture a recommendation to pass.
    const safeToYield = !context.launcherWindow || context.launcherWindow.damage < context.actor.hp;
    let best = { action: end, key: actionKey(end), score: proposal?.type === 'endTurn' && safeToYield &&
      cashValueScale(context, start) === 1 ? planValue : 0 };
    for (const offer of offers) {
      if (offer.next.winner !== null) {
        if (sameSide(offer.next, context.actor, offer.next.players[offer.next.winner])) return offer.action;
        continue;
      }
      const score = offer.score + offer.preference;
      if (score > best.score || score === best.score && offer.key < best.key) {
        best = { action: offer.action, key: offer.key, score, position: offer.next };
      }
    }
    for (const plan of guardedFoundations) if (plan.score > best.score) best = plan;
    const followUp = new Set([...offers.slice(0, 3), ...offers.filter(offer => offer.killShot)]);
    for (const offer of followUp) {
      if (offer.next.winner !== null || offer.action.itemId === 'blindbox') continue;
      const followUps = offersFor(context, offer.next).slice(0, 3);
      for (const { action } of followUps) {
        if (action.itemId === 'blindbox') continue;
        const result = engineCall(context, apply, offer.next, action);
        if (!result || result === offer.next) continue;
        const components = trace ? {} : undefined;
        const rocketSource = action.type === 'useItem' && action.itemId === 'rocket' ? offer.next
          : offer.action.type === 'useItem' && offer.action.itemId === 'rocket' ? start : undefined;
        const combined = valueOfAction(context, start, result, components, rocketSource);
        trace?.followUps.push({ first: offer.action, action, score: combined, components });
        if (result.winner !== null) {
          if (sameSide(result, context.actor, result.players[result.winner])) return offer.action;
          continue;
        }
        const score = offer.score + offer.preference + Math.max(0, combined - offer.score) * 0.72;
        if (score > best.score || score === best.score && offer.key < best.key) {
          best = { action: offer.action, key: offer.key, score, position: result };
        }
      }
    }
    if (best.action.type === 'endTurn' && proposal?.type === 'endTurn') {
      // A cheap, high-value block can fit before the conservative Race plan ends the turn.
      const threshold = start.gameMode === '2v2' ? 6 : 3;
      const denial = offers.find(offer => offer.action.typeId === 'puff' && offer.score >= threshold);
      if (denial) best = { ...denial, position: denial.next };
    }
    for (const plan of replacementPlans(context, start, apply)) {
      if (plan.score > best.score || plan.score === best.score && plan.key < best.key) best = plan;
    }
    for (const plan of clusterPlans(context, start, apply)) {
      if (plan.score > best.score || plan.score === best.score && plan.key < best.key) best = plan;
    }
    const construction = cureBuildPlan(context, start, apply);
    if (construction && construction.score > best.score) best = construction;
    if (mineDenial && (mineDenial.score > best.score || best.action.type === 'endTurn')) best = mineDenial;
    for (const plan of warpPlans) {
      if (plan.position.winner !== null && sameSide(plan.position, context.actor, plan.position.players[plan.position.winner])) {
        return plan.action;
      }
      if (plan.score > best.score || plan.score === best.score && plan.key < best.key) best = plan;
    }
    const investment = openingInvestmentPlan(context, start);
    if (investment && investment.score > best.score) best = investment;
    const resolved = avoidNextFinish(context, start, offers, best);
    context.waitForTwin = !!resolved.waitForTwin;
    const chosen = resolved.action.type === 'endTurn' ? fallbackOrdnance(context, start, offers) ||
      fallbackShop(context, start, offers) || resolved.action : resolved.action;
    if (chosen.type === 'buyItem' && ['rocket', 'mine'].includes(chosen.itemId) &&
        (ordnanceStock(context, start)[chosen.itemId] || 0) > defensiveStock(context, context.actor, chosen.itemId)) {
      context.ordnancePurchase = chosen.itemId;
    }
    return chosen;
  }

  function decide(state, apply, stats, raceProposal) {
    const actor = state.players[state.current];
    const graph = graphFor(state.map, stats);
    const trace = stats?.trace === true && state.phase === 'action' ?
      { candidates: [], placements: [], followUps: [], replacementPlans: [], clusterPlans: [], batteryPlans: [], guardFoundations: [], cureBuildPlans: [], warpPurchases: [], waitInvestments: [], mineDenialPlans: [] } : undefined;
    const context = {
      state, actor, graph, remaining: finishDistance(graph, actor), calls: 0, capped: false, prepared: new Map(), opponentForecasts: 0,
      trace, tracePlacementRankings: !!trace && !!stats?.placementRankings,
      allies: state.players.filter(player => player.id !== actor.id && E.targetable(player) && sameSide(state, actor, player)),
      opponents: state.players.filter(player => E.targetable(player) && !sameSide(state, actor, player))
    };
    let action;
    if (state.phase === 'roll') action = preroll(context);
    else if (state.phase === 'rolled') action = rolled(context);
    else if (state.phase === 'fork') action = fork(context);
    else if (state.phase === 'action') {
      action = actionDecision(tacticalContext(context), apply, raceProposal);
      action = protectLauncherAction(context, state, action);
      if (!allowsConstruction(context, state, action)) {
        context.rejectedConstruction = action;
        action = { type: 'endTurn' };
      }
    }
    else action = { type: 'endTurn' };
    if (stats) Object.assign(stats, {
      engineCalls: context.calls, capped: context.capped, opponentForecasts: context.opponentForecasts,
      ordnancePurchase: context.ordnancePurchase, waitForTwin: context.waitForTwin,
      checkpointPlans: context.checkpointPlans || 0,
      fallbackShop: context.fallbackShop, fallbackOrdnance: context.fallbackOrdnance,
      mineDenial: context.mineDenialPlan && actionKey(action) === context.mineDenialPlan.key
        ? { typeId: action.typeId, sequenceLength: context.mineDenialPlan.sequence.length } : undefined,
      threat: context.threat, income: context.income, horizon: context.horizon
    });
    if (stats && context.economyDecision) stats.economyDecision = context.economyDecision;
    if (stats && context.launcherProtection) stats.launcherProtection = context.launcherProtection;
    if (stats && state.phase === 'action') stats.constructionPolicy = {
      heavyTypes: [...HEAVY_PLANTS], unguardedChance: UNGUARDED_HEAVY_CHANCE,
      spacedTypes: Object.keys(STATUS_ROAD_GAPS), minimumRoadGaps: STATUS_ROAD_GAPS,
      delayStage: raceDelayStage(context, state),
      roll: constructionRoll(context), allowUnguarded: constructionRoll(context) < UNGUARDED_HEAVY_CHANCE,
      rejected: context.rejectedConstruction,
      mineBlock: action.typeId === 'pea' && !!context.mineDenialPlan?.sequence.some(a => actionKey(a) === actionKey(action))
    };
    if (stats) {
      const economy = economyPlan(context, state);
      stats.economy = { limit: Number.isFinite(economy.limit) ? economy.limit : null,
        capacity: economy.capacity, activeIncome: economy.active, nextIncome: economy.next, phase: economy.phase };
    }
    if (trace) stats.trace = { ...trace, selected: action,
      ordnanceMapValues: context.ordnanceMapValues ? Object.fromEntries(context.ordnanceMapValues) : {},
      permanentPlots: valuablePlots(context, state).map(p => p.id),
      mapProfile: state.gameMode === 'survival' ? null : {
        completeRouteMass: mapStrategy(context).routes.reduce((n, r) => n + r.chance, 0),
        routes: mapStrategy(context).routes.length, unresolvedMass: mapStrategy(context).unresolvedMass
      }, lanes: context.lanes.map(lane => ({
      rival: lane.rival, permanent: lane.permanent, entries: lane.entries.map(entry => ({
        tile: graph.tiles[entry.index].id, chance: entry.chance, readinessWindow: entry.readinessWindow,
        finish: entry.finish, checkpoint: entry.checkpoint, hazards: entry.hazards
      }))
    })) };
    return action;
  }

  const api = { decide, geometry:graphFor, remaining:function(state,player){if(player.laps>=state.targetLaps)return 0;const graph=graphFor(state.map);return Math.max(0,state.targetLaps-player.laps-1)*graph.lap+finishDistance(graph,player);}, navigation:function(state,apply,stats){if(state.phase==='action')throw Error('Navigation only');return decide(state,apply,stats);} };
  root.GGHardAI = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : this);
