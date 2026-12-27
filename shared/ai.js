/*
 * Garden Gauntlet — computer players.
 *
 * PURE and DOM-free, like engine.js. `decide(state)` inspects a game state and returns a
 * single ACTION DESCRIPTOR for whoever's turn it is. It never mutates state and never
 * applies anything itself — the caller feeds the action through the normal engine
 * functions, so every rule (cost, recharge, cooldown, stock, targeting) stays enforced in
 * exactly one place and the AI is fully testable headlessly.
 *
 * Action shapes:
 *   { type:'roll' } | { type:'reroll' } | { type:'move' }
 *   { type:'fork',       tileId }
 *   { type:'build',      plotId, typeId, facing }
 *   { type:'useItem',    itemId, target }       // {playerId}|{fortressId}|{x,y}|null
 *   { type:'fireSniper', fortressId, targetPlayerId }
 *   { type:'buyShop' } | { type:'buyItem', itemId }
 *   { type:'buyShovel' }
 *   { type:'shovel', fortressId }
 *   { type:'endTurn' }
 *
 * Baby retains the original random policy. Easy grows a small economy and spends
 * on legal random builds. Medium and Hard retain their independent policies.
 */
(function (root) {
  'use strict';
  var D = (typeof require !== 'undefined') ? require('./data.js') : root.GGData;
  var E = (typeof require !== 'undefined') ? require('./engine.js') : root.GGEngine;
  var Hard = (typeof require !== 'undefined') ? require('./ai-hard.js') : null;
  var Profiles=(typeof require !== 'undefined')?require('./bot-profiles'):root.GGBotProfiles;
  var Eris=(typeof require !== 'undefined')?require('./ai-eris'):null;

  // Roughly how many more of OUR turns the race has left, from the leader's progress.
  // Sun is the strongest thing in this game, but only if it has time to pay back — near
  // the finish a Sunflower never earns its price, so the horizon decides how hard we invest.
  // Tiles in one full lap (the largest forward distance from START, plus the closing step).
  function lapLength(s) {
    var lapLen = 1;
    s.map.tiles.forEach(function (t) {
      var d = s.distToStart[t.id];
      if (d !== undefined && d > lapLen) lapLen = d;
    });
    return lapLen + 1;
  }
  // Steps this player still needs to cross the finish line — i.e. reach START on the lap
  // that wins them the game.
  function stepsToFinish(s, pl) {
    var lapsLeft = s.targetLaps - pl.laps;
    if (lapsLeft <= 0) return 0;
    var lapLen = lapLength(s);
    return (lapsLeft - 1) * lapLen + (lapLen - (s.distToStart[pl.tile] || 0));
  }
  // distToStart of the FINAL checkpoint on a lap (the one furthest along, just before the
  // finish line). 0 when the map has no checkpoints — then "last checkpoint" is the finish.
  function lastCheckpointDist(s) {
    var cps = s.map.checkpoints || [], best = 0;
    for (var i = 0; i < cps.length; i++) { var d = s.distToStart[cps[i]] || 0; if (d > best) best = d; }
    return best;
  }
  // Steps this player still needs to reach the LAST checkpoint (analogue of stepsToFinish,
  // but measured to the final checkpoint rather than the finish). Used to rank Warp targets.
  function stepsToLastCheckpoint(s, pl) {
    var lapsLeft = s.targetLaps - pl.laps;
    if (lapsLeft <= 0) return 0;
    var lapLen = lapLength(s), here = s.distToStart[pl.tile] || 0;
    var rem = lastCheckpointDist(s) - here;
    if (rem < 0) rem += lapLen;   // already past it this lap -> they reach it again next lap
    return (lapsLeft - 1) * lapLen + rem;
  }

  function roundsLeft(s) {
    var lapLen = lapLength(s);
    var best = 0;
    s.players.forEach(function (pl) {
      var prog = pl.laps * lapLen + (s.distToStart[pl.tile] || 0);
      if (prog > best) best = prog;
    });
    var total = s.targetLaps * lapLen;
    return Math.max(0, (total - best) / 3.5);   // ~3.5 tiles moved per turn
  }

  // Where the rivals are about to BE, not where they already stand. One unit of arrival is
  // pushed forward from each opponent, splitting at every fork, for the next couple of
  // rolls — tiles they can reach on the very next roll count fullest. Rewarding the tile a
  // rival occupies right now is useless: by the time the plant exists they have moved on.
  function incomingMap(s, p) {
    var byId = tileById(s), out = {};
    opponents(s, p).forEach(function (o) {
      var frontier = {}; frontier[o.tile] = 1;
      for (var step = 1; step <= REACH_STEPS; step++) {
        var next = {};
        Object.keys(frontier).forEach(function (id) {
          var amt = frontier[id];
          if (amt <= 0.001) return;
          var t = byId[id]; if (!t || !t.out.length) return;
          t.out.forEach(function (nid) { next[nid] = (next[nid] || 0) + amt / t.out.length; });
        });
        var w = step <= 6 ? 1 : 0.4;            // reachable this roll vs the one after
        Object.keys(next).forEach(function (id) { out[id] = (out[id] || 0) + next[id] * w; });
        frontier = next;
      }
    });
    return out;
  }

  // Share of GIFT ground in the stretch just after each tile. A curse only halves gifts the
  // victim has yet to collect, so Witch Hazel is only worth planting where it covers the
  // run-up to gift tiles — anywhere else it does nothing at all.
  function giftAheadMap(s, byId) {
    var out = {};
    s.map.tiles.forEach(function (t) {
      var n = 0, seen = 0, at = t.id;
      for (var i = 0; i < 10; i++) {
        var tt = byId[at]; if (!tt || !tt.out.length) break;
        at = tt.out[0];
        var k = s.tileType[at];
        if (k === 'gift') n += 1; else if (k === 'mixed') n += 0.5;
        seen++;
      }
      out[t.id] = seen ? n / seen : 0;
    });
    return out;
  }

  function byIdKeys(o) { return Object.keys(o); }
  function rnd(n, random) { return Math.floor(random() * n); }
  function pick(a, random) { return a.length ? a[rnd(a.length, random)] : null; }
  function clone(s) { return JSON.parse(JSON.stringify(s)); }

  function tileById(s) {
    var m = {}; s.map.tiles.forEach(function (t) { m[t.id] = t; }); return m;
  }
  function freePlots(s) {
    var taken = {};
    s.fortresses.forEach(function (f) { taken[f.plotId] = true; });
    return s.map.plots.filter(function (pl) { return !taken[pl.id]; });
  }
  // Teammates in 2v2 are never foes; eliminated players (survival) are no longer targets.
  function sameTeam(s, a, b) { return E.areTeammates(s,a,b); }
  function isFoe(s, p, x) { return x.id !== p.id && E.targetable(x) && !sameTeam(s, p, x); }
  function opponents(s, p) {
    return s.players.filter(function (x) { return isFoe(s, p, x); });
  }
  // The current leader among a player's rivals (engine's own standings order).
  function leaderAmongRivals(s, p) {
    var ranked = E.rankPlayers(s).filter(function (x) { return isFoe(s, p, x); });
    return ranked.length ? s.players[ranked[0].id] : null;
  }
  // Is a fortress an enemy's (not ours, not a teammate's)? Drives threat maps + rocket targets.
  function isEnemyFort(s, p, f) { return f.owner !== p.id && !sameTeam(s, p, s.players[f.owner]); }

  // ---- threat map: how many live enemy guns cover each tile -------------------
  // Built from the SAME coverage routine the engine fires with, by asking for each
  // existing enemy fortress's coverage at its own plot/facing.
  function enemyDanger(s, p) {
    var danger = {};
    s.fortresses.forEach(function (f) {
      if (!isEnemyFort(s, p, f)) return;   // our own and teammates' guns are no threat
      var def = E.fortDef(f.type);
      if (def.global || def.category === 'economy' || def.category === 'buff' ||
          def.category === 'wall' || def.category === 'decoy') return;
      if (f.cooldownLeft > 0 || f.disabledTurns > 0) return;
      E.previewCoverage(s, { x: f.x, y: f.y }, f.type, f.facing, f.owner).forEach(function (id) {
        danger[id] = (danger[id] || 0) + 1 + (def.damage || 0) / 40;
      });
    });
    return danger;
  }

  // How often each tile actually gets walked on in one lap. Start with 1 unit of traffic
  // at START and push it forward, splitting evenly at every fork, until the lap closes.
  // Main-line tiles come out at 1.0, tiles on a two-way split at 0.5 — so a gun covering
  // the main line is worth twice one hidden down a side lane.
  function trafficMap(s) {
    var byId = tileById(s), w = {}, frontier = {};
    frontier[s.map.start] = 1;
    var steps = 0, cap = s.map.tiles.length + 5;
    while (steps++ < cap) {
      var next = {}, any = false;
      Object.keys(frontier).forEach(function (id) {
        var amt = frontier[id];
        if (amt <= 0.0005) return;
        w[id] = (w[id] || 0) + amt;
        var t = byId[id];
        if (!t || !t.out.length) return;
        t.out.forEach(function (o) {
          if (o === s.map.start) return;            // lap closed
          next[o] = (next[o] || 0) + amt / t.out.length;
          any = true;
        });
      });
      frontier = next;
      if (!any) break;
    }
    return w;
  }

  // How much ground a rival LOSES if they are wiped out on each tile. A wipe drops you at
  // your last checkpoint, so a gun sited just BEFORE a checkpoint costs the victim that
  // whole segment, while the same gun just AFTER one costs them almost nothing.
  function setbackMap(s) {
    var anchors = [s.map.start].concat(s.map.checkpoints)
      .map(function (id) { return s.distToStart[id] || 0; })
      .sort(function (a, b) { return a - b; });
    var out = {};
    s.map.tiles.forEach(function (t) {
      var d = s.distToStart[t.id];
      if (d === undefined) { out[t.id] = 1; return; }
      var prev = 0;
      for (var i = 0; i < anchors.length; i++) if (anchors[i] <= d) prev = anchors[i];
      out[t.id] = Math.max(1, d - prev);
    });
    return out;
  }

  // Walk forward from a tile, following the first exit each step (good enough to
  // sample what lies down a branch).
  function lookahead(s, byId, fromId, steps) {
    var out = [], at = fromId, guard = 0;
    while (guard++ < steps) {
      var t = byId[at]; if (!t || !t.out.length) break;
      out.push(at);
      at = t.out[0];
    }
    return out;
  }
  function tileScore(s, danger, id) {
    var kind = s.tileType[id];
    var v = 0;
    if (kind === 'gift') v += 3;
    else if (kind === 'shop') v += 2;
    else if (kind === 'meta') v += 0.5;
    else if (kind === 'debuff') v -= 3;
    else if (kind === 'mixed') v -= 0.5;
    else if (kind === 'checkpoint') v += 2;
    v -= (danger[id] || 0) * 2.5;
    return v;
  }

  // ---------------- pre-roll: Calculated Gamble ----------------
  // Tiles of advantage the best chosen face must have over an average roll before it is
  // worth spending the one-per-6-rounds Gamble. A lap completion or a dodged wipe clears
  // this easily; a marginally better landing does not, so we hold it for the moment it wins.
  var GAMBLE_MIN_EDGE = 6;
  // Play out a move of exactly `n` on a copy and score the result in "tiles gained", with
  // the landing tile's quality and any HP/gold swing folded in. A knockback or a wipe shows
  // up directly as lost ground, so this one number captures the whole outcome.
  function gambleOutcome(s, p, n) {
    var sim = clone(s);
    sim.dice = n; sim.phase = 'rolled'; sim.chosenRoll = true;
    sim = E.commitMove(sim);
    var guard = 0;
    while ((sim.phase === 'move' || sim.phase === 'fork') && guard++ < 300) {
      sim = E.advanceMove(sim, sim.phase === 'fork' ? sim.pending.forkOptions[0] : null);
    }
    var after = sim.players[p.id], lap = lapLength(s), danger = enemyDanger(s, p);
    var progAfter = after.laps * lap + (sim.distToStart[after.tile] || 0);
    var progNow = p.laps * lap + (s.distToStart[p.tile] || 0);
    var score = progAfter - progNow;                          // ground made (wipes go negative)
    score += tileScore(s, danger, after.tile);                // quality of where we stop
    score -= (p.hp - after.hp) / p.maxHp * 6;                 // damage taken on the way
    score += (after.gold - p.gold) / 40;                      // gold gained/lost
    return score;
  }
  function bestGamble(s, p) {
    var def = null;
    for (var i = 0; i < D.SUPPORT_ITEMS.length; i++) if (D.SUPPORT_ITEMS[i].id === 'gamble') def = D.SUPPORT_ITEMS[i];
    if (!def) return null;
    var lo = def.minSteps || 1, hi = def.maxSteps || 6;
    var best = null, bestScore = -Infinity, sum = 0, cnt = 0;
    for (var n = lo; n <= hi; n++) {
      var sc = gambleOutcome(s, p, n);
      sum += sc; cnt++;
      if (sc > bestScore) { bestScore = sc; best = n; }
    }
    // Compare the best face to the mean over all faces (a proxy for a random roll). Only
    // spend the Gamble when picking clearly beats leaving it to chance.
    return (bestScore - sum / cnt >= GAMBLE_MIN_EDGE) ? best : null;
  }
  function decidePreroll(s, p, lvl) {
    if (lvl === 'medium' && !p.usedItemThisTurn) {
      // Aegis is now a BEFORE-roll charm, so it is spent here: raise it when we are about to
      // run through a rival's guns or are already low. (It wards effects, not damage — still
      // the ground a race is lost on: slow/root/knockback.)
      if (held(p, 'aegis') > 0 && !p.aegisStacks) {
        var danger = enemyDanger(s, p), byIdA = tileById(s), threat = 0;
        lookahead(s, byIdA, p.tile, 7).forEach(function (id) { threat += (danger[id] || 0); });
        if (threat > 0 || p.hp <= p.maxHp * 0.55) return { type: 'useItem', itemId: 'aegis', target: null };
      }
      // Otherwise, name a roll if a specific face clearly beats leaving it to chance.
      if (held(p, 'gamble') > 0) {
        var n = bestGamble(s, p);
        if (n) return { type: 'useItem', itemId: 'gamble', target: { steps: n } };
      }
    }
    return { type: 'roll' };
  }

  // ---------------- roll / reroll ----------------
  function decideRolled(s, p, lvl) {
    if (s.chosenRoll) return { type: 'move' };   // we named this face on purpose; keep it
    if (lvl !== 'medium' || p.rerolls <= 0) return { type: 'move' };
    // Full-fidelity peek: the engine is pure, so play the move out on a copy and see
    // how much it hurts. (The copy consumes its own randomness; the real state is safe.)
    var sim = clone(s), guard = 0, logLen = s.log.length;
    sim = E.commitMove(sim);
    while ((sim.phase === 'move' || sim.phase === 'fork') && guard++ < 300) {
      sim = E.advanceMove(sim, sim.phase === 'fork' ? sim.pending.forkOptions[0] : null);
    }
    var after = sim.players[p.id];
    if (after.laps > p.laps) return { type: 'move' };        // never reroll away a lap
    // Getting wiped back to a checkpoint is the single worst thing that can happen in a
    // race — always reroll out of it if we can.
    var wiped = sim.log.slice(logLen).some(function (l) {
      return l.kind === 'reset' && l.text.indexOf(p.name) === 0;
    });
    if (wiped) return { type: 'reroll' };
    var hpLost = p.hp - after.hp, goldLost = p.gold - after.gold;
    var knocked = (s.distToStart[after.tile] || 0) < (s.distToStart[p.tile] || 0);
    if (knocked || hpLost >= p.maxHp * 0.12 || goldLost >= 40) return { type: 'reroll' };
    return { type: 'move' };
  }

  // ---------------- fork ----------------
  function decideFork(s, p, lvl, random) {
    var opts = (s.pending && s.pending.forkOptions) || [];
    if (!opts.length) return { type: 'endTurn' };
    if (lvl !== 'medium') return { type: 'fork', tileId: pick(opts, random) };
    var byId = tileById(s), danger = enemyDanger(s, p);
    var need = E.missingCheckpoints(s, p);
    var best = opts[0], bestScore = -Infinity;
    opts.forEach(function (id) {
      var score = 0;
      lookahead(s, byId, id, 8).forEach(function (t, i) {
        var w = 1 - i * 0.08;                                 // nearer tiles matter more
        score += tileScore(s, danger, t) * w;
        if (need.indexOf(t) !== -1) score += 6;               // a checkpoint it still needs
      });
      if (score > bestScore) { bestScore = score; best = id; }
    });
    return { type: 'fork', tileId: best };
  }

  // ---------------- snipers ----------------
  function decideSniper(s, p, lvl, random) {
    if (E.hasEffect(p, 'nosniper')) return null;
    var ready = s.fortresses.filter(function (f) {
      return f.owner === p.id && E.fortDef(f.type).global && f.cooldownLeft === 0 && f.disabledTurns === 0;
    });
    if (!ready.length) return null;
    var foes = opponents(s, p);
    if (!foes.length) return null;
    var target = (lvl === 'medium') ? (leaderAmongRivals(s, p) || foes[0]) : pick(foes, random);
    return { type: 'fireSniper', fortressId: ready[0].id, targetPlayerId: target.id };
  }

  // ---------------- items ----------------
  function held(p, id) { return p.items[id] || 0; }

  function randomItemTarget(s, p, it, random) {
    if (it.target === 'player') {
      // Warp can't land on a player past the last checkpoint — don't offer them as a target.
      var cands = opponents(s, p).filter(function (o) { return !(it.id === 'swap' && E.pastLastCheckpoint(s, o)); });
      var f = pick(cands, random); return f ? { playerId: f.id } : null;
    }
    if (it.target === 'fortress') {
      var enemy = s.fortresses.filter(function (x) { return isEnemyFort(s, p, x); });
      var t = pick(enemy, random); return t ? { fortressId: t.id } : null;
    }
    if (it.target === 'cell') { var c = pick(s.map.plots, random); return c ? { x: c.x, y: c.y } : null; }
    if (it.target === 'effect') {                               // Antidote cures ONE of them
      var bad = p.effects.filter(function (e) { return !D.EFFECTS[e.effect].good; });
      var e = pick(bad, random);                                        // easy picks carelessly
      return e ? { effect: e.effect } : null;
    }
    if (it.target === 'steps') {                                // Calculated Gamble: any face
      var lo = it.minSteps || 1, hi = it.maxSteps || 6;
      return { steps: lo + rnd(hi - lo + 1) };
    }
    return null;
  }

  // Which affliction an Antidote should cure. A race is decided by lap progress, so the
  // effects that stop us MOVING come first; then the ones that bleed us; cosmetic ones last.
  // Unlucky sits high: doubling every hazard draw compounds into knockbacks and wipes,
  // which cost far more ground than a single lingering poison.
  var CURE_PRIORITY = ['root', 'slow', 'unlucky', 'poison', 'curse', 'vulnerable', 'nosniper', 'buildlock', 'detour', 'disable'];
  function worstEffect(p) {
    var bad = p.effects.filter(function (e) { return !D.EFFECTS[e.effect].good; });
    if (!bad.length) return null;
    bad.sort(function (a, b) {
      var ai = CURE_PRIORITY.indexOf(a.effect), bi = CURE_PRIORITY.indexOf(b.effect);
      if (ai < 0) ai = 99; if (bi < 0) bi = 99;
      if (ai !== bi) return ai - bi;
      return b.turns - a.turns;                                 // then whichever lingers longest
    });
    return bad[0];
  }

  // ---- Spore Mine siting ------------------------------------------------------------
  // The blast is a 3×3 that destroys EVERY fortress inside it — ours included — so the mine
  // is aimed at PLANTS, not players: its 2-round fuse gives a rival ample time to walk out
  // of the circle, but a plant cannot move. That makes it the only guaranteed multi-kill in
  // the game, and the answer to an opponent who has stacked a corner with expensive guns.
  //
  // Mirrors the engine's nut interception exactly (`detonate`), because getting this wrong
  // means bombing a corner a Tall-nut simply shrugs off: area nuts resolve first (one hit
  // saves their whole 3×3 at once), then per-plant nuts, then whatever nobody covered — and
  // a nut only falls when it runs out of hits. A minding nut may sit OUTSIDE the blast and
  // still burn, which is enemy sun removed either way, so it counts.
  function shieldFor(s, fort, spent, walls) {
    if (E.fortDef(fort.type).category === 'wall') return null;
    var best = null, bestCost = Infinity;
    var candidates = walls || s.fortresses;
    for (var i = 0; i < candidates.length; i++) {
      var w = candidates[i];
      if (w.id === fort.id || !E.areAllies(s,w.owner,fort.owner)) continue;
      var wd = E.fortDef(w.type);
      if (wd.category !== 'wall' || !wd.protectRadius) continue;
      if (E.shieldLeftOf(w) - (spent[w.id] || 0) <= 0) continue;
      if (!E.shieldCovers(w, fort)) continue;
      if (wd.cost < bestCost) { bestCost = wd.cost; best = w; }
    }
    return best;
  }

  // Sun a rocket aimed at `f` actually removes from the board. Mirrors the engine: a friendly
  // nut steps in front if one can, otherwise the target eats it — and either way something
  // with hits to spare merely loses a hit and stands. Chipping a nut still has a price for
  // its owner, so it scores a fraction rather than zero.
  function rocketGain(s, p, f) {
    var shield = shieldFor(s, f, {});
    var struck = shield || f;
    if (E.shieldLeftOf(struck) - 1 > 0) return paidValue(struck) * 0.25;   // survives, worn down
    return paidValue(struck);
  }

  // Sun destroyed by a blast centred on (cx,cy), split by side.
  function blastLoss(s, p, cx, cy, r, analysis) {
    var inBlast = s.fortresses.filter(function (f) {
      return Math.max(Math.abs(f.x - cx), Math.abs(f.y - cy)) <= r;
    });
    if (!inBlast.length) return null;
    var spent = {}, saved = {}, dead = [];
    (analysis ? analysis.walls : s.fortresses).forEach(function (w) { // 1. area nuts
      var wd = E.fortDef(w.type);
      if (wd.category !== 'wall' || !wd.protectRadius || !wd.shieldAll) return;
      if (E.shieldLeftOf(w) <= 0) return;
      var saves = inBlast.filter(function (f) { return E.areAllies(s,f.owner,w.owner) && E.shieldCovers(w, f); });
      if (!saves.length) return;
      spent[w.id] = 1;
      saves.forEach(function (f) { saved[f.id] = true; });
    });
    inBlast.forEach(function (f) {                               // 2. per-plant nuts
      if (saved[f.id] || E.fortDef(f.type).category === 'wall') return;
      var w = shieldFor(s, f, spent, analysis && analysis.walls);
      if (w) spent[w.id] = (spent[w.id] || 0) + 1; else dead.push(f);
    });
    inBlast.forEach(function (f) {                               // 3. uncovered nuts
      if (E.fortDef(f.type).category !== 'wall' || saved[f.id] || spent[f.id]) return;
      dead.push(f);
    });
    Object.keys(spent).forEach(function (id) {                   // 4. nuts that run out
      var w = analysis ? analysis.byId[id] : s.fortresses.filter(function (x) { return x.id === id; })[0];
      if (w && E.shieldLeftOf(w) - spent[id] <= 0 && dead.indexOf(w) === -1) dead.push(w);
    });
    var enemy = 0, own = 0, kills = 0;
    dead.forEach(function (f) {
      if (E.areAllies(s,f.owner,p.id)) own += paidValue(f);
      else { enemy += paidValue(f); kills++; }
    });
    return { enemy: enemy, own: own, kills: kills };
  }

  // Cells the mine may be CENTRED on — exactly the ones a human can click: any road tile,
  // or a plot with no fortress on it. A player cannot drop a mine onto an occupied plot, so
  // neither may the AI (it used to centre blasts right on enemy plants, which is illegal for
  // a human). The 3×3 still reaches a cluster from an adjacent empty cell.
  function validMineCells(s) {
    var ok = {}, taken = {};
    s.fortresses.forEach(function (f) { taken[f.x + ',' + f.y] = true; });
    s.map.tiles.forEach(function (t) { ok[t.x + ',' + t.y] = true; });          // road tiles
    s.map.plots.forEach(function (pl) { if (!taken[pl.x + ',' + pl.y]) ok[pl.x + ',' + pl.y] = true; });
    return ok;
  }

  // Best 3×3 to arm, or null if nothing on the board is worth 300 sun. Candidate CENTRES are
  // every legal cell within the blast radius of an enemy plant, which covers every cluster.
  function bestMineSpot(s, p) {
    var def = itemDefById('mine'), r = (def && def.radius) || 1;
    var legal = validMineCells(s);
    // One immutable analysis per mine search. Keep each owner's original nut
    // order (including equal-cost ties), without scanning every non-wall for
    // every plant in every candidate blast. Never retain it across decisions.
    var analysis = { walls: [], byOwner: {}, byId: {} };
    s.fortresses.forEach(function (f) {
      if (!analysis.byId[f.id]) analysis.byId[f.id] = f;
      if (E.fortDef(f.type).category !== 'wall') return;
      analysis.walls.push(f);
      (analysis.byOwner[f.owner] || (analysis.byOwner[f.owner] = [])).push(f);
    });
    var seen = {}, best = null, bestNet = MINE_MIN_VALUE;
    s.fortresses.forEach(function (f) {
      if (!isEnemyFort(s, p, f)) return;
      for (var dx = -r; dx <= r; dx++) for (var dy = -r; dy <= r; dy++) {
        var cx = f.x + dx, cy = f.y + dy, key = cx + ',' + cy;
        if (seen[key]) continue;
        seen[key] = true;
        if (!legal[key]) continue;                       // only where a human could place it
        var loss = blastLoss(s, p, cx, cy, r, analysis);
        if (!loss || !loss.kills) continue;
        // Our own plants in the circle are worth MORE to us than the enemy's are to them —
        // they are already built and already aimed — so self-damage is weighted up.
        var net = loss.enemy - loss.own * 1.5;
        // A double kill is worth more than the sun says: each plant also costs its owner a
        // build turn, and recharge means they cannot replace both at once.
        if (loss.kills > 1) net *= 1 + 0.25 * (loss.kills - 1);
        if (net > bestNet) { bestNet = net; best = { x: cx, y: cy, net: net, kills: loss.kills }; }
      }
    });
    return best;
  }

  function decideItem(s, p, lvl, random) {
    // Once this turn's single UNSPAMMABLE use is spent, only spammable items remain — the
    // Calculated Gamble is handled before the roll, never here.
    var slotSpent = p.usedItemThisTurn;
    var canUnspam = function (id) { return !slotSpent; };
    var owned = D.SUPPORT_ITEMS.filter(function (it) {
      if (held(p, it.id) <= 0) return false;
      if (it.preRollOnly) return false;                       // used before rolling, not here
      if (slotSpent && !E.isSpammable(it, s.config)) return false;
      return true;
    });
    if (!owned.length) return null;

    if (lvl !== 'medium') {
      if (random() > 0.3) return null;                   // often just sits on them
      var it = pick(owned, random);
      var tgt = randomItemTarget(s, p, it, random);
      if (it.target !== 'none' && !tgt) return null;
      return { type: 'useItem', itemId: it.id, target: tgt };
    }

    // Medium priority order. A race is lost by SETBACKS, so survival and keeping our own
    // movement come before offense. Spammable items (antidote/heal/blindbox) are always
    // available; the pricier ones are gated behind the one-per-turn slot.
    var bad = p.effects.filter(function (e) { return !D.EFFECTS[e.effect].good; });
    // root/slow directly cost lap progress — clear them the moment they land
    var stuck = E.hasEffect(p, 'root') || E.hasEffect(p, 'slow');
    if (held(p, 'antidote') && (stuck || bad.length >= 2)) {
      // one dose, one affliction — spend it on whichever is costing us the most ground
      var cure = worstEffect(p);
      if (cure) return { type: 'useItem', itemId: 'antidote', target: { effect: cure.effect } };
    }
    // (Aegis is a before-roll charm now — handled in decidePreroll, not here.)
    if (held(p, 'heal') && p.hp <= p.maxHp * 0.55) return { type: 'useItem', itemId: 'heal', target: null };
    // A sealed Blind Box is 100 sun doing nothing. Opening it can only help, and whatever
    // falls out gets judged by the rules below on a later turn — so never sit on one.
    if (held(p, 'blindbox')) return { type: 'useItem', itemId: 'blindbox', target: null };

    // Mine BEFORE rocket: it is the bigger swing, and a rocket fired first would only pick
    // off one plant of a cluster the mine was about to take whole. Both are unspammable, so
    // the slot naturally allows only one of them this turn.
    if (canUnspam('mine') && held(p, 'mine')) {
      var spot = bestMineSpot(s, p);
      if (spot) return { type: 'useItem', itemId: 'mine', target: { x: spot.x, y: spot.y } };
    }
    if (canUnspam('rocket') && held(p, 'rocket') && !E.hasEffect(p, 'nosniper')) {  // fog blinds rockets too
      var enemyForts = s.fortresses.filter(function (f) { return isEnemyFort(s, p, f); });
      if (enemyForts.length) {
        // What the rocket actually removes: a minding nut steps in front, and a tough nut
        // just soaks it. Score the plant we truly destroy, so a Tall-nut'd corner does not
        // keep eating rockets for free.
        enemyForts.sort(function (a, b) { return rocketGain(s, p, b) - rocketGain(s, p, a); });
        if (rocketGain(s, p, enemyForts[0]) > 0) {
          return { type: 'useItem', itemId: 'rocket', target: { fortressId: enemyForts[0].id } };
        }
      }
    }
    // Warp is an AFTER-roll item now, so it always fires here: take our own move first, then
    // steal the better position of any rival ahead of us and dump them back at ours.
    if (canUnspam('swap') && held(p, 'swap') && E.canUseItem(s, 'swap')) {   // canUseItem bans Warp on no-checkpoint maps
      var mark = warpMark(s, p, WARP_POST_MIN, WARP_POST_MAX);
      if (mark) return { type: 'useItem', itemId: 'swap', target: { playerId: mark.id } };
    }
    return null;
  }

  // ---------------- Medium shop strategy ----------------
  // Total race position: laps first, then how far around the current lap we are.
  function progressOf(s, pl) { return pl.laps * 100000 + (s.distToStart[pl.tile] || 0); }
  // How far the leader is ahead of us (negative = we lead).
  function deficit(s, p) {
    var lead = leaderAmongRivals(s, p);
    return lead ? progressOf(s, lead) - progressOf(s, p) : -1;
  }
  // The nearest rival who is AHEAD of us and whose distance to the LAST CHECKPOINT is in
  // [lo,hi] — the best Warp target for that window, or null. Swapping steals their run-in and
  // dumps them back at ours; we only do it against someone actually ahead so we never trade
  // down. Ranking by distance-to-last-checkpoint (not to the finish) matches the anti-camp
  // rule: post-checkpoint runners can't be warped onto, so we aim at whoever is closing on it.
  function warpMark(s, p, lo, hi) {
    var myProg = progressOf(s, p), mark = null, nearest = Infinity;
    opponents(s, p).forEach(function (o) {
      if (progressOf(s, o) <= myProg) return;
      if (E.pastLastCheckpoint(s, o)) return;   // rule: no Warp onto a player past the last checkpoint
      var st = stepsToLastCheckpoint(s, o);
      if (st < lo || st > hi) return;
      if (st < nearest) { nearest = st; mark = o; }
    });
    return mark;
  }

  // Survival items keep our own lap progress, which beats blowing up a plant.
  // Offensive items only ever reach this table once `needsNow` has confirmed a real target,
  // so a Spore Mine scores high: by then it is a confirmed multi-kill, not a maybe.
  var ITEM_VALUE = { aegis: 10, heal: 9, mine: 8, antidote: 7, rocket: 5, swap: 4 };
  // Enemy sun a 3×3 must destroy before the 300-sun mine is worth arming.
  var MINE_MIN_VALUE = 250;
  var STAPLE_COST = 100;   // at or under this we may keep one spare; above it, buy on demand
  // Sun per round below which the Item Shop is not worth opening at all. Items sitting in
  // hand are sun that should be in the ground, so the shop only earns its 500 once income
  // is large enough that stocking it costs us nothing in plants.
  var SHOP_INCOME_MIN = 200;
  // Warp window: a rival AHEAD of us, this many steps from the finish line. Warp is after-roll
  // only now, so a single window covers any rival within a lap's reach whose spot is worth
  // stealing once we've taken our own move.
  var WARP_POST_MIN = 1, WARP_POST_MAX = 12;
  // Gold above which spare sun is a genuine SURPLUS the ground can't absorb — safe to spend
  // on a Blind Box (a fair 100-sun gamble) without starving a build.
  var SURPLUS_SUN = 400;
  // How far ahead of the rivals we look for "they are about to step here", and how hard
  // that outweighs plain traffic. Higher = plant right in their path instead of building
  // for a lap's time.
  var REACH_STEPS = 12;
  var IMMINENT_WEIGHT = 3;

  function itemDefById(id) {
    for (var i = 0; i < D.SUPPORT_ITEMS.length; i++) if (D.SUPPORT_ITEMS[i].id === id) return D.SUPPORT_ITEMS[i];
    return null;
  }

  // Sun per round this player collects: every income plant plus the passive baseline.
  function incomeOf(s, p) {
    if(s.campaign)return E.incomeOf(s,p);
    var income=E.passiveIncome(s,p);
    s.fortresses.forEach(function(f){if(f.owner===p.id)income+=E.fortDef(f.type).income||0;});
    return income;
  }
  function decideShop(s, p) {
    var reserve = 60;                                          // keep enough to keep building
    if (!p.shopOwned) {
      if (p.campaignRules?.bans.shopUnlock) return null;
      if (incomeOf(s, p) <= SHOP_INCOME_MIN) return null;      // too early — sun belongs in plants
      return (p.gold >= s.config.shopUnlockCost + reserve) ? { type: 'buyShop' } : null;
    }
    // Warp first, always. It is the one item that can flip a lost race outright, it only
    // restocks every 8 rounds, and the moment it becomes useful is unpredictable — so buy
    // it the instant we can and hold exactly one, waiting for that moment.
    var warp = itemDefById('swap');
    if (warp && E.mapHasCheckpoints(s) && !held(p, 'swap') && E.shopStockOf(p, 'swap') > 0 && p.gold >= warp.cost) {
      return { type: 'buyItem', itemId: 'swap' };   // never buy a Warp we could never use (no checkpoints)
    }

    // On-demand NEEDED items (mine on a cluster, rocket on a target, a staple) always come
    // before the surplus buys below — a wipe-worthy Spore Mine must never lose its turn to a
    // Blind Box.
    var behind = deficit(s, p) > 5;
    var best = null, bestScore = 0;
    D.SUPPORT_ITEMS.forEach(function (it) {
      if (it.id === 'swap') return;                            // handled above; never a second one
      if (it.id === 'gamble' || it.id === 'blindbox') return;  // surplus buys, handled last
      if (E.shopStockOf(p, it.id) <= 0) return;
      if (p.gold < it.cost + reserve) return;
      // Cheap staples are worth keeping one spare of; anything pricier is bought strictly
      // on demand, the turn it is actually wanted — stockpiling expensive items just
      // freezes sun that should be in the ground.
      var staple = it.cost <= STAPLE_COST;
      if (held(p, it.id) >= (staple ? 2 : 1)) return;
      if (!staple && !needsNow(s, p, it.id, behind)) return;
      var score = (ITEM_VALUE[it.id] || 1) / it.cost * 1000;
      if (score > bestScore) { bestScore = score; best = it.id; }
    });
    if (best) return { type: 'buyItem', itemId: best };

    // A Calculated Gamble is a planning tool — held for the turn a named roll wins a lap or
    // dodges a wipe (bestGamble picks that moment). Buy ONE to hold, like the Warp, but only
    // once income is fat enough that 200 sun won't crowd out a plant.
    var gambleDef = itemDefById('gamble');
    if (gambleDef && !held(p, 'gamble') && E.shopStockOf(p, 'gamble') > 0 &&
        incomeOf(s, p) > RICH_INCOME && p.gold >= gambleDef.cost + reserve + STAPLE_COST) {
      return { type: 'buyItem', itemId: 'gamble' };
    }
    // A Blind Box is a pure surplus sink — a fair 100-sun gamble. Buy one only when we are
    // genuinely FLUSH, so the sun had nowhere better (the ground) to go. decideItem opens a
    // held box next turn, so we hold at most one at a time.
    var boxDef = itemDefById('blindbox');
    if (boxDef && held(p, 'blindbox') < 1 && E.shopStockOf(p, 'blindbox') > 0 && p.gold >= SURPLUS_SUN) {
      return { type: 'buyItem', itemId: 'blindbox' };
    }
    return null;
  }

  // Would we spend this item RIGHT NOW if we had it? Mirrors the use rules in decideItem,
  // so the AI never buys an expensive item "just in case".
  function needsNow(s, p, id, behind) {
    if (id === 'antidote') {
      return !!(E.hasEffect(p, 'root') || E.hasEffect(p, 'slow')) ||
        p.effects.filter(function (e) { return !D.EFFECTS[e.effect].good; }).length >= 2;
    }
    if (id === 'heal') return p.hp <= p.maxHp * 0.55;
    if (id === 'aegis') {
      if (p.hp <= p.maxHp * 0.55) return true;
      var danger = enemyDanger(s, p), byId = tileById(s), threat = 0;
      lookahead(s, byId, p.tile, 7).forEach(function (t) { threat += (danger[t] || 0); });
      return threat > 0;
    }
    if (id === 'rocket') {
      return s.fortresses.some(function (f) {
        // worth a rocket only if the rocket actually gets through — see rocketGain
        return isEnemyFort(s, p, f) && rocketGain(s, p, f) >= 200;
      });
    }
    if (id === 'mine') return !!bestMineSpot(s, p);             // only with a cluster to erase
    if (id === 'swap') return false;                           // bought up-front, not on demand
    return false;
  }

  // ---------------- building ----------------
  // How much a plant hurts a RIVAL'S LAP TIME (not how much it costs). Knockback and
  // instant-KO rip away lap progress; movement debuffs cost turns; damage only matters
  // once it accumulates into a wipe.
  // The game's designed power curve: plants that apply an EFFECT are the strong ones, and
  // a pricier plant is simply a better plant. Value is deliberately NOT divided by cost —
  // ranking by "damage per sun" makes the AI spam the cheapest gun and lose, because raw
  // chip damage is not what wins a race here. Buy the strongest thing you can afford.
  var MAX_HP = 200;                    // CONFIG.maxHp; only used as a scale reference
  // Income per round above which a limited-use plant stops being a liability: we can
  // simply replant it, so Chard Guard's huge knockback is worth its 3 shots.
  var RICH_INCOME = 175;
  var WALLNUT_PROTECT_MIN = 300;   // plants worth at least this get a Wall-nut minder
  var TORCH_MIN_GAIN = 40;         // peak own-gun damage a Torchwood must double to be worth 175 sun
  var GLOBAL_CAP = 3;              // never keep more than this many Banana Launchers
  var BANANA_PAYBACK_ROUNDS = 2;   // an EXTRA launcher must earn back its escalating price this fast
  // Should we add ANOTHER Banana Launcher right now? The 1st is core (built at its own slot); an
  // extra one only once income can earn back its escalating price (costPerOwned) within
  // BANANA_PAYBACK_ROUNDS, capped at GLOBAL_CAP. Callers reach this only AFTER economy is handled,
  // and only when the launcher is already off recharge (affordableTypes), so no sun is reserved.
  function wantAnotherGlobal(s, p, globalCount, income) {
    if (globalCount === 0 || globalCount >= GLOBAL_CAP) return false;
    var nextCost = E.fortressCost(s, p.id, 'cactus');   // base + costPerOwned*owned (the NEXT one)
    return income * BANANA_PAYBACK_ROUNDS >= nextCost;  // at payback 2: 2nd needs income>=400, 3rd >=600
  }

  function racingValue(def, dmgMult, rich) {
    var maxHp = (D.CONFIG && D.CONFIG.maxHp) || MAX_HP;
    // Price is the power proxy, but with DIMINISHING returns: taken linearly it alone
    // decides everything, so a 225-sun plant automatically outranks a 100-sun one 2.25:1
    // before its effect is even considered — which buried Snow Pea (slow + solid damage)
    // behind pricier plants it is genuinely competitive with.
    var v = Math.sqrt((def.cost || 50) / 100);
    if (def.fx || def.instakill || def.steal) v *= 2.2;      // effect plants are the payoff
    if (def.instakill) v *= 1.5;
    v += (def.damage || 0) * (dmgMult || 1) / maxHp * 4;     // damage still counts, mildly
    // genuine drawbacks
    if (def.landOnly) v *= 0.6;                              // must be STOPPED on
    if (def.uses) v *= rich ? 0.95 : 0.7;                    // wilts after a few shots (late on we can just replant)
    if (def.consumable) v *= 0.6;                            // one-shot
    if (def.cooldown > 6) v /= (1 + (def.cooldown - 6) * 0.1);
    return Math.max(0.05, v);
  }

  // Is (x,y) inside the buff radius of a live Torchwood on OUR SIDE? Mirrors the engine's
  // adjacentTorch()/sameSide(): our own or a 2v2 teammate's torch, Chebyshev <= 1, not jammed.
  function torchAdjacent(s, p, x, y) {
    return s.fortresses.some(function (o) {
      return !isEnemyFort(s, p, o) && o.type === 'torch' && o.disabledTurns <= 0 &&
        Math.max(Math.abs(o.x - x), Math.abs(o.y - y)) <= 1;
    });
  }
  // Damage a Torchwood dropped here would unlock, by doubling our not-yet-boosted
  // attack plants next to it. This is the cheapest damage multiplier in the game and
  // nothing else in the scoring would ever find it.
  // How many of our own attack plants sit next to this spot. Clustering costs nothing —
  // every gun covering a tile fires when a rival crosses it, so a tight battery deals the
  // same damage as a spread-out one — but a battery can later be DOUBLED by one Torchwood.
  function friendlyGunsAdjacent(s, p, x, y) {
    var n = 0;
    s.fortresses.forEach(function (f) {
      if (isEnemyFort(s, p, f)) return;               // our own + 2v2 teammates' guns cluster together
      var fd = E.fortDef(f.type);
      if (fd.category !== 'attack' || !fd.damage) return;
      if (Math.max(Math.abs(f.x - x), Math.abs(f.y - y)) <= 1) n++;
    });
    return n;
  }
  function torchGain(s, p, plot) {
    var gain = 0;
    s.fortresses.forEach(function (f) {
      if (isEnemyFort(s, p, f)) return;               // a torch buffs our whole side (2v2 teammates too)
      var fd = E.fortDef(f.type);
      if (fd.category !== 'attack' || !fd.damage) return;
      if (Math.max(Math.abs(f.x - plot.x), Math.abs(f.y - plot.y)) > 1) return;
      if (torchAdjacent(s, p, f.x, f.y)) return;      // already doubled by another torch on our side
      gain += fd.damage;
    });
    return gain;
  }

  // Damage our existing guns already project onto each tile. Stacking guns so their zones
  // OVERLAP is what turns chip damage into an actual wipe: every gun covering a tile fires
  // on the same pass, so 200 HP worth of overlap kills a rival outright as they cross.
  function myDamageMap(s, p) {
    var dmg = {};
    s.fortresses.forEach(function (f) {
      if (f.owner !== p.id) return;
      var fd = E.fortDef(f.type);
      if (!fd.damage || fd.global) return;
      var mult = (fd.category === 'attack' && torchAdjacent(s, p, f.x, f.y)) ? 2 : 1;
      E.previewCoverage(s, { x: f.x, y: f.y }, f.type, f.facing, p.id).forEach(function (id) {
        dmg[id] = (dmg[id] || 0) + fd.damage * mult;
      });
    });
    return dmg;
  }

  // Does a nut on our SIDE already stand guard over this plant (our own, or a 2v2 teammate's)
  // — and does it still have a hit left in it? A spent nut is decoration.
  function wallnutCovers(s, p, f) {
    return s.fortresses.some(function (w) {
      if (isEnemyFort(s, p, w) || w.id === f.id) return false;
      var wd = E.fortDef(w.type);
      if (wd.category !== 'wall' || !wd.protectRadius) return false;
      if (E.shieldLeftOf(w) <= 0) return false;
      return E.shieldCovers(w, f);
    });
  }
  function paidValue(f) {
    return f.paidCost !== undefined ? f.paidCost : E.fortDef(f.type).cost;
  }

  // Tiles a Thyme Warp would win us against the best rival ahead of us. Everyone snaps back
  // to their OWN last checkpoint, so the swing is (their walk since their checkpoint) minus
  // (ours). Banked laps are untouched, so a rival a whole lap up is not reeled in — only
  // ground inside the current lap counts.
  var THYME_MIN_GAIN = 8;    // tiles; ~2 turns of movement, for 150 sun
  function thymeGain(s, p) {
    function lossOf(pl) {
      var here = s.distToStart[pl.tile] || 0;
      var cp = s.distToStart[pl.lastCheckpoint || s.map.start] || 0;
      return Math.max(0, here - cp);
    }
    var ours = lossOf(p), best = 0;
    opponents(s, p).forEach(function (o) {
      if (progressOf(s, o) <= progressOf(s, p)) return;   // only rivals actually ahead of us
      var g = lossOf(o) - ours;
      if (g > best) best = g;
    });
    return best;
  }

  // Is this plot close enough to the road for a short-range gun to reach it at all?
  function nearRoad(s, byId, plot) {
    for (var i = 0; i < s.map.tiles.length; i++) {
      var t = s.map.tiles[i];
      if (Math.max(Math.abs(t.x - plot.x), Math.abs(t.y - plot.y)) <= 2) return true;
    }
    return false;
  }

  function affordableTypes(s, p) {
    return D.FORTRESSES.filter(function (def) {
      // Survival bans Thyme Warp (resetAll) and Chomper (instakill) — never propose them there.
      if (s.gameMode === 'survival' && (def.resetAll || def.instakill)) return false;
      return E.rechargeLeft(p, def.id) === 0 && p.gold >= E.fortressCost(s, p.id, def.id);
    });
  }

  function decideBuild(s, p, lvl, random) {
    if (E.hasEffect(p, 'buildlock')) return null;
    var open = freePlots(s);
    if (!open.length) return null;
    var options = affordableTypes(s, p);
    if (!options.length) return null;

    if (lvl !== 'medium') {
      if (random() > 0.6) return null;                    // wastes turns
      var def = pick(options, random), plot = pick(open, random);
      return { type: 'build', plotId: plot.id, typeId: def.id, facing: pick(D.FACING_ORDER, random) };
    }

    // Medium prioritizes income, so plant
    // it every single time we can and never stop; the recharge timer is the only limit.
    // Guns get built with whatever is left while sun is recharging.
    var mineForts = s.fortresses.filter(function (f) { return f.owner === p.id; });
    var horizon = roundsLeft(s);
    var ecoOptions = options.filter(function (d) {
      // only if it still earns its price back before the race ends
      return d.income && (E.fortressCost(s, p.id, d.id) / d.income) < horizon;
    });
    if (ecoOptions.length) {
      var eco = ecoOptions.sort(function (a, b) { return b.income - a.income; })[0];
      var spot = pick(open.length > 40 ? shuffleSample(open, 40, random) : open, random);
      if (spot) return { type: 'build', plotId: spot.id, typeId: eco.id, facing: 'N' };
    }

    // Thyme Warp drags EVERYONE back to their own last checkpoint, so it is worth its 150
    // only when a rival who is ahead of us loses meaningfully more ground than we do — it
    // is a catch-up button, and planting it while leading throws away our own lead.
    var thymeDef = s.gameMode === 'survival' ? null : options.filter(function (d) { return d.resetAll; })[0];
    if (thymeDef && thymeGain(s, p) >= THYME_MIN_GAIN) {
      var tspot = open[0];
      if (tspot) return { type: 'build', plotId: tspot.id, typeId: thymeDef.id, facing: 'N' };
    }

    var incomePerRound = incomeOf(s, p);
    var rich = incomePerRound > RICH_INCOME;

    // A nut is cheap insurance: it takes the hit in place of a neighbouring plant when a
    // Seeker Rocket or Spore Mine would destroy it, so a 50-sun nut can save a 300+ sun one.
    var wallDefs = options.filter(function (d) { return d.category === 'wall' && d.protectRadius; });
    if (wallDefs.length) {
      // In 2v2 a nut we build can body-block hits for a TEAMMATE's plant too, so guard the
      // whole side's exposed, valuable plants — not just our own.
      var teamForts = s.fortresses.filter(function (f) { return !isEnemyFort(s, p, f); });
      var exposed = teamForts.filter(function (f) {
        return E.fortDef(f.type).category !== 'wall' && paidValue(f) >= WALLNUT_PROTECT_MIN && !wallnutCovers(s, p, f);
      });
      if (exposed.length) {
        // Best plot for each nut we can afford: the one standing over the most value. A
        // Wall-nut only ever saves ONE of them, so its haul is capped at its best single
        // charge; a Tall-nut takes two hits and stops a whole blast for its 3×3, so it is
        // worth its 125 exactly when there is more than one plant to mind.
        var nutBest = null, nutScore = 0, nutType = null;
        wallDefs.forEach(function (wd) {
          open.forEach(function (pl) {
            var covered = exposed.filter(function (f) {
              return Math.max(Math.abs(f.x - pl.x), Math.abs(f.y - pl.y)) <= wd.protectRadius;
            });
            if (!covered.length) return;
            var v = 0;
            if (wd.shieldAll) covered.forEach(function (f) { v += paidValue(f); });
            else covered.forEach(function (f) { if (paidValue(f) > v) v = paidValue(f); });
            // Extra hits are worth less than the first: the rival has to choose to spend a
            // second rocket on the same corner, which is far from certain.
            v *= 1 + 0.5 * ((wd.shieldHp || 1) - 1);
            v -= wd.cost;                            // net of what the nut itself costs
            if (v > nutScore) { nutScore = v; nutBest = pl; nutType = wd.id; }
          });
        });
        if (nutBest) return { type: 'build', plotId: nutBest.id, typeId: nutType, facing: 'N' };
      }
    }

    // A Banana Launcher — the only gun that cannot be dodged, reaches any rival anywhere, and
    // always fires at the leader. Buy it only AFTER the Item Shop is open (the shop comes first);
    // the 1st is core, extras only with surplus income (eco already ran above, so a Sunflower is
    // preferred over an extra launcher).
    var globalDef = options.filter(function (d) { return d.global; })[0];
    var globalCount = mineForts.filter(function (f) { return E.fortDef(f.type).global; }).length;
    if (globalDef && p.shopOwned && (globalCount === 0 || wantAnotherGlobal(s, p, globalCount, incomePerRound))) {
      var gspot = pick(open.length > 40 ? shuffleSample(open, 40, random) : open, random);
      if (gspot) return { type: 'build', plotId: gspot.id, typeId: globalDef.id, facing: 'N' };
    }

    // Don't dribble sun away on a weak plant when a genuinely better one (or the Item
    // Shop) is only a turn or two of income away — in this game the expensive plants are
    // the strong ones, so waiting for them beats buying filler now.
    var income = incomePerRound;
    if (income > 0) {
      var isGun = function (d) {
        return d.category === 'attack' || d.category === 'trap' || d.category === 'leech' || d.category === 'sniper';
      };
      var ready = D.FORTRESSES.filter(function (d) { return isGun(d) && E.rechargeLeft(p, d.id) === 0; });
      var bestAff = 0, bestAny = null;
      ready.forEach(function (d) {
        var rv = racingValue(d, 1, rich);
        if (p.gold >= E.fortressCost(s, p.id, d.id)) { if (rv > bestAff) bestAff = rv; }
        if (!bestAny || rv > racingValue(bestAny, 1, rich)) bestAny = d;
      });
      if (bestAny && racingValue(bestAny, 1, rich) > bestAff * 1.5) {
        var need = E.fortressCost(s, p.id, bestAny.id) - p.gold;
        if (need > 0 && need <= income * 2) return null;      // hold: it lands within ~2 rounds
      }
      // same idea for the shop, but only once income is comfortably past the threshold
      if (!p.shopOwned && income > SHOP_INCOME_MIN) {
        var shortfall = s.config.shopUnlockCost - p.gold;
        if (shortfall > 0 && shortfall <= income * 2) return null;
      }
    }

    // Then guns, scored jointly as (how much traffic it covers) × (how badly it hurts a
    // racer). Picking the type first and the spot second under-values wide, cheap guns.
    var guns = options.filter(function (d) {
      // globals (the Banana Launcher) are handled ONLY by the dedicated banana step above, so its
      // count/shop gate is authoritative — never let the gun scorer build an extra one for free.
      return (d.category === 'attack' || d.category === 'trap' || d.category === 'leech' || d.category === 'sniper') && !d.global;
    }).sort(function (a, b) { return racingValue(b, 1, rich) - racingValue(a, 1, rich); }).slice(0, 6);
    if (!guns.length) {
      // nothing worth shooting with — keep compounding instead of hoarding sun
      if (ecoOptions.length) {
        var spot2 = pick(open.length > 40 ? shuffleSample(open, 40, random) : open, random);
        if (spot2) return { type: 'build', plotId: spot2.id, typeId: ecoOptions[0].id, facing: 'N' };
      }
      return null;
    }

    var byId = tileById(s), traffic = trafficMap(s), setback = setbackMap(s);
    var giftAhead = giftAheadMap(s, byId);
    var isCurse = function (d) { return d.fx && d.fx.kind === 'status' && d.fx.effect === 'curse'; };
    var incoming = incomingMap(s, p);
    // Prefer plots whose neighbourhood actually touches the road: a random sample of the
    // whole (mostly useless) plot field often misses the few spots that matter.
    var candidates = open.filter(function (pl) { return nearRoad(s, byId, pl); });
    if (!candidates.length) candidates = open;
    if (candidates.length > 70) candidates = shuffleSample(candidates, 70, random);

    var maxHp = (D.CONFIG && D.CONFIG.maxHp) || MAX_HP;
    // WHICH plant to build is decided by its strength ALONE — range/coverage is
    // deliberately not part of the priority. Getting a plant within reach of the tiles you
    // want is just a matter of picking the right plot, so letting a long line outrank a
    // strong short-range plant (Snow Pea: slow + solid damage) was simply wrong.
    // Range only decides WHERE it goes, below.
    var best = null, bestScore = 0;
    for (var gi = 0; gi < guns.length && !best; gi++) {
      var def2 = guns[gi];
      var facings = def2.directional ? D.FACING_ORDER : ['N'];
      var spotBest = null, spotScore = 0;
      candidates.forEach(function (plot) {
        facings.forEach(function (fc) {
          var score = 0;
          if (def2.global) {
            // A sniper has no ground coverage — it shoots ANY rival ANYWHERE, so it can't
            // be dodged and we always aim it at the leader.
            score = 2.5;
          } else {
            E.previewCoverage(s, plot, def2.id, fc, p.id).forEach(function (id) {
              var t = byId[id]; if (!t) return;
              // traversal odds, scaled by how far a wipe on this tile throws the victim back
              var lose = Math.min(2.0, Math.max(0.35, (setback[id] || 1) / 14));
              var w = (traffic[id] || 0.15) * (def2.damage ? lose : 1);
              // a curse is only worth what the victim is about to pick up
              if (isCurse(def2)) w *= 0.15 + 2.2 * (giftAhead[id] || 0);
              // Bother the rivals as much as possible RIGHT NOW: ground they are about to
              // run over is worth far more than ground that merely looks important. No
              // bonus for camping checkpoints — that is preparing instead of disrupting.
              score += w * (1 + IMMINENT_WEIGHT * (incoming[id] || 0));
            });
          }
          // Nudge guns into batteries so a single Torchwood can double several at once, and
          // pull them next to a torch we already own so the battery forms AROUND it.
          if (def2.category === 'attack' && def2.damage) {
            score *= 1 + 0.18 * friendlyGunsAdjacent(s, p, plot.x, plot.y) +
              (torchAdjacent(s, p, plot.x, plot.y) ? 0.3 : 0);
          }
          if (score > spotScore) { spotScore = score; spotBest = { plotId: plot.id, typeId: def2.id, facing: fc }; }
        });
      });
      // take the strongest plant that can actually be sited somewhere worthwhile
      if (spotBest && spotScore > 0.15) { best = spotBest; bestScore = spotScore * racingValue(def2, 1, rich); }
    }

    // A Torchwood doubles the damage of every friendly attacker beside it — but ONLY ours, so
    // it is only ever worth building next to our OWN gun cluster. torchGain sums the peak
    // damage of our not-yet-boosted attackers adjacent to a plot (0 on enemy/empty ground), so
    // scoring on it can never plant a torch amid rival forts. Require a real cluster
    // (>= TORCH_MIN_GAIN) so we don't burn 175 sun to buff a single cheap gun; the gun nudge
    // above then grows the battery around it. Competes with the gun/eco pick by score.
    var torchDef = options.filter(function (d) { return d.id === 'torch'; })[0];
    if (torchDef) {
      candidates.forEach(function (plot) {
        if (torchGain(s, p, plot) < TORCH_MIN_GAIN) return;   // must double a real OWN cluster
        // Value it in the SAME currency as a gun: for every not-yet-boosted attacker beside
        // this plot, the torch adds another full damage layer over the tiles that gun already
        // covers, weighted by rival traffic. Summed over the cluster, so doubling three guns
        // beats building a fourth — while a lone gun on quiet ground stays below the gun pick.
        var val = 0;
        s.fortresses.forEach(function (f) {
          if (isEnemyFort(s, p, f)) return;
          var fd = E.fortDef(f.type);
          if (fd.category !== 'attack' || !fd.damage) return;
          if (Math.max(Math.abs(f.x - plot.x), Math.abs(f.y - plot.y)) > 1) return;
          if (torchAdjacent(s, p, f.x, f.y)) return;          // already doubled
          var sp = 0;
          E.previewCoverage(s, { x: f.x, y: f.y }, fd.id, f.facing, p.id).forEach(function (id) {
            var t = byId[id]; if (!t) return;
            var lose = Math.min(2.0, Math.max(0.35, (setback[id] || 1) / 14));
            sp += (traffic[id] || 0.15) * lose;
          });
          val += sp * racingValue(fd, 1, rich) * 0.6;          // doubling ~0.6 of a fresh same gun
        });
        if (val > bestScore) { bestScore = val; best = { plotId: plot.id, typeId: 'torch', facing: 'N' }; }
      });
    }
    if (!best || bestScore <= 0) return null;
    return { type: 'build', plotId: best.plotId, typeId: best.typeId, facing: best.facing };
  }

  function shuffleSample(arr, n, random) {
    var a = arr.slice();
    for (var i = a.length - 1; i > 0; i--) { var j = rnd(i + 1, random); var t = a[i]; a[i] = a[j]; a[j] = t; }
    return a.slice(0, n);
  }

  // ================= SURVIVAL — a separate combat brain (Medium policy) =================
  // Survival inverts the win condition: no lap goal, a wipe is PERMANENT, last alive wins.
  // The foundation is still economy-first (sun funds the board and the items that keep us
  // alive), but the objectives (kill / survive vs lap progress) and the item/build order are
  // different enough to warrant their own decision path. Race + 2v2 never enter here.
  var SV_ITEM_STOCK = 5;         // Berry + Antidote the shop tops us up to (a healthy reserve)
  var SV_COMBAT_ITEMS = 3;       // reserve we must be HOLDING to switch from eco to attack plants
  var SV_INCOME_TARGET = 60;     // income/round past which more sun is worth less than a gun
  var SV_SHOP_INCOME_MIN = 25;   // survival opens the shop early — Berry/Antidote keep us alive
  var SV_HEAVY_DMG = 60;         // a single move costing this much HP is worth a reroll
  var SV_HP_DRAIN = ['poison', 'vulnerable'];   // debuffs that bleed us — cured on sight
  // Survival attacker priority (best → worst), weighing effect + damage + tier, not raw
  // fire-rate. Ranking by damage/cooldown alone spammed the cheap effect-less Peashooter and
  // ignored the Repeater; this fixed order is the intended value in survival. Only these
  // count as survival attackers (Banana is handled separately; Potato Mine and the leech
  // plants are not part of the attacker rotation here).
  var SV_ATTACK_ORDER = ['repeater', 'cattail', 'goopea', 'snow', 'chard', 'pea', 'bramble', 'witch'];
  // Unbuffed adjacent attack-damage (peak) a Torchwood must double before it earns its price.
  // A torch adds +100% damage and +1 range to every `attack` plant in its 3×3 — a permanent
  // multiplier, so one Repeater (40) already justifies it; the 40 floor just avoids torching a
  // lone cheap Peashooter (20).
  var SV_TORCH_MIN_GAIN = 40;
  // Sun to keep free for a gun before topping Berry/Antidote past the survival floor toward the
  // full stockpile. Without it, sustained late-game damage made the AI spend every spare coin
  // rebuying its 4th/5th item and never putting an attack plant down.
  var SV_GUN_RESERVE = 275;

  function lowestHpFoe(s, p) {
    var foes = opponents(s, p);   // already excludes self, teammates, and the eliminated
    if (!foes.length) return null;
    return foes.slice().sort(function (a, b) { return a.hp - b.hp; })[0];
  }

  // Never roll into death, and avoid heavy chip — a wipe here can't be undone.
  function svRolled(s, p) {
    if (s.chosenRoll || p.rerolls <= 0) return { type: 'move' };
    var sim = clone(s), guard = 0;
    sim = E.commitMove(sim);
    while ((sim.phase === 'move' || sim.phase === 'fork') && guard++ < 300) {
      sim = E.advanceMove(sim, sim.phase === 'fork' ? sim.pending.forkOptions[0] : null);
    }
    var after = sim.players[p.id];
    if (!after) return { type: 'move' };
    if (after.alive === false || after.hp <= 0) return { type: 'reroll' };   // lethal — never take it
    if (p.hp - after.hp >= SV_HEAVY_DMG) return { type: 'reroll' };          // heavy chip — avoid
    return { type: 'move' };
  }

  // Banana Launcher (the un-dodgeable global gun) finishes the weakest foe first.
  function svSniper(s, p) {
    if (E.hasEffect(p, 'nosniper')) return null;
    var ready = s.fortresses.filter(function (f) {
      return f.owner === p.id && E.fortDef(f.type).global && f.cooldownLeft === 0 && f.disabledTurns === 0;
    });
    if (!ready.length) return null;
    var foe = lowestHpFoe(s, p);
    return foe ? { type: 'fireSniper', fortressId: ready[0].id, targetPlayerId: foe.id } : null;
  }

  function svItem(s, p) {
    // Antidote clears any HP-draining debuff (Poison / Vulnerable) the instant it lands —
    // both are cheap staples (spammable), so this never competes for the one-per-turn slot.
    if (held(p, 'antidote')) {
      var drain = p.effects.filter(function (e) { return SV_HP_DRAIN.indexOf(e.effect) >= 0; });
      if (drain.length) {
        drain.sort(function (a, b) { return SV_HP_DRAIN.indexOf(a.effect) - SV_HP_DRAIN.indexOf(b.effect); });
        return { type: 'useItem', itemId: 'antidote', target: { effect: drain[0].effect } };
      }
    }
    // Berry the moment a full heal (60) would not be wasted.
    if (held(p, 'heal') && p.hp <= p.maxHp - 60) return { type: 'useItem', itemId: 'heal', target: null };
    // Mine and Rocket keep their RACE algorithms — Rocket does no player damage and the Mine
    // is a plant-killer with a dodgeable fuse, so both stay aimed at plants (unspammable slot).
    if (!p.usedItemThisTurn) {
      if (held(p, 'mine')) { var spot = bestMineSpot(s, p); if (spot) return { type: 'useItem', itemId: 'mine', target: { x: spot.x, y: spot.y } }; }
      if (held(p, 'rocket') && !E.hasEffect(p, 'nosniper')) {   // fog blinds rockets too
        var ef = s.fortresses.filter(function (f) { return isEnemyFort(s, p, f); });
        if (ef.length) { ef.sort(function (a, b) { return rocketGain(s, p, b) - rocketGain(s, p, a); });
          if (rocketGain(s, p, ef[0]) > 0) return { type: 'useItem', itemId: 'rocket', target: { fortressId: ef[0].id } }; }
      }
    }
    if (held(p, 'blindbox')) return { type: 'useItem', itemId: 'blindbox', target: null };
    return null;
  }

  function svShop(s, p) {
    var reserve = 60;
    if (!p.shopOwned) {
      if (p.campaignRules?.bans.shopUnlock) return null;
      // Survival opens the shop EARLY — Berry/Antidote are the difference between living and
      // being eliminated, so it isn't gated behind the race's steep income bar.
      if (incomeOf(s, p) < SV_SHOP_INCOME_MIN) return null;
      return (p.gold >= s.config.shopUnlockCost + reserve) ? { type: 'buyShop' } : null;
    }
    var prio = ['antidote', 'heal'];   // Warp is NEVER bought in survival; these are the staples
    // 1. Survival FLOOR — hold SV_COMBAT_ITEMS of each Berry/Antidote. Top priority, always:
    //    this is the reserve that keeps us alive and unlocks attack-plant building.
    for (var i = 0; i < prio.length; i++) {
      var id = prio[i], def = itemDefById(id);
      if (def && held(p, id) < SV_COMBAT_ITEMS && E.shopStockOf(p, id) > 0 && p.gold >= def.cost + reserve) {
        return { type: 'buyItem', itemId: id };
      }
    }
    var floored = held(p, 'heal') >= SV_COMBAT_ITEMS && held(p, 'antidote') >= SV_COMBAT_ITEMS;
    // 2. On-demand plant-killers (Mine / Rocket), one held at a time — once the floor is safe.
    if (floored) {
      var best = null, bestScore = 0;
      D.SUPPORT_ITEMS.forEach(function (it) {
        if (['swap', 'antidote', 'heal', 'gamble', 'blindbox'].indexOf(it.id) >= 0) return;  // never warp; staples handled above
        if (E.shopStockOf(p, it.id) <= 0 || p.gold < it.cost + reserve || held(p, it.id) >= 1) return;
        if (!needsNow(s, p, it.id, false)) return;
        var score = (ITEM_VALUE[it.id] || 1) / it.cost * 1000;
        if (score > bestScore) { bestScore = score; best = it.id; }
      });
      if (best) return { type: 'buyItem', itemId: best };
    }
    // 3. LUXURY top-up toward SV_ITEM_STOCK — ONLY with sun to spare (keep SV_GUN_RESERVE free for
    //    a gun), so restocking the 4th/5th item never starves attack-plant building. svBuild runs
    //    right after this: below the threshold we let the sun go to a plant instead.
    for (var k = 0; k < prio.length; k++) {
      var id2 = prio[k], def2 = itemDefById(id2);
      if (def2 && held(p, id2) < SV_ITEM_STOCK && E.shopStockOf(p, id2) > 0 &&
        p.gold >= def2.cost + reserve + SV_GUN_RESERVE) {
        return { type: 'buyItem', itemId: id2 };
      }
    }
    return null;
  }

  function svBuild(s, p, random) {
    if (E.hasEffect(p, 'buildlock')) return null;
    var open = freePlots(s); if (!open.length) return null;
    var options = affordableTypes(s, p); if (!options.length) return null;  // already excludes Thyme + Chomper
    var mineForts = s.fortresses.filter(function (f) { return f.owner === p.id; });
    var income = incomeOf(s, p);
    var ecoOptions = options.filter(function (d) { return d.income; });
    var bestEco = ecoOptions.sort(function (a, b) { return b.income - a.income; })[0] || null;
    var econEstablished = income >= SV_INCOME_TARGET;
    // Offense unlocks with the survival INFRASTRUCTURE — shop owned + economy established — NOT
    // with a full 3+3 reserve HELD. Under sustained late-game damage the shop only restocks ~1
    // item/round, so Berry/Antidote can't be hoarded to 3+3; gating builds on holding them froze
    // a sun-rich AI (+200/wave) into buying items and never putting a plant down. svShop still
    // buys the staples FIRST every turn, so survival stays the priority — we just spend the
    // leftover sun (which the reserve gate used to waste) on attack plants.
    var combatReady = p.shopOwned && econEstablished;

    // 1. EARLY ECONOMY — until the economy is established, sun comes first (it funds the shop,
    //    the items and the guns). Once income clears SV_INCOME_TARGET, another Sunflower is
    //    worth less than a gun, so we stop leading with eco.
    if (!econEstablished && bestEco) {
      var espot = pick(open.length > 40 ? shuffleSample(open, 40, random) : open, random);
      if (espot) return { type: 'build', plotId: espot.id, typeId: bestEco.id, facing: 'N' };
    }

    // 2. Protect the board: only when a foe is actually holding a Mine or Rocket, wall our
    //    MOST VALUABLE plant (attack or income — whichever is worth the most) if it has no
    //    minder. Cheap Sunflowers aren't worth a nut (the score nets the nut's own cost).
    var enemyHasBomb = opponents(s, p).some(function (o) { return held(o, 'mine') > 0 || held(o, 'rocket') > 0; });
    if (enemyHasBomb) {
      var wallDefs = options.filter(function (d) { return d.category === 'wall' && d.protectRadius; });
      var exposed = mineForts.filter(function (f) { return E.fortDef(f.type).category !== 'wall' && !wallnutCovers(s, p, f); });
      if (wallDefs.length && exposed.length) {
        var nutBest = null, nutScore = 0, nutType = null;
        wallDefs.forEach(function (wd) {
          open.forEach(function (pl) {
            var v = 0;
            exposed.forEach(function (f) {
              if (Math.max(Math.abs(f.x - pl.x), Math.abs(f.y - pl.y)) <= wd.protectRadius) {
                if (wd.shieldAll) v += paidValue(f); else if (paidValue(f) > v) v = paidValue(f);
              }
            });
            v -= wd.cost;
            if (v > nutScore) { nutScore = v; nutBest = pl; nutType = wd.id; }
          });
        });
        if (nutBest) return { type: 'build', plotId: nutBest.id, typeId: nutType, facing: 'N' };
      }
    }

    // 3. Keep one Banana Launcher up — the un-dodgeable gun svSniper aims at the weakest foe.
    //    Only after the Item Shop is open (survival opens it early); the shop comes first.
    var globalDef = options.filter(function (d) { return d.global; })[0];
    var haveGlobal = mineForts.some(function (f) { return E.fortDef(f.type).global; });
    if (globalDef && p.shopOwned && !haveGlobal) {
      var gspot = pick(open.length > 40 ? shuffleSample(open, 40, random) : open, random);
      if (gspot) return { type: 'build', plotId: gspot.id, typeId: globalDef.id, facing: 'N' };
    }

    // 4. Attack plants once we hold a working Berry/Antidote reserve — NOW ahead of more sun.
    //    Ranked by damage per round, sited to cover the lowest-HP foe's path so the chip lands
    //    on whoever is closest to elimination. Fall back to general road coverage if the foe's
    //    path can't be covered from anywhere.
    if (combatReady) {
      var foe = lowestHpFoe(s, p);

      // 4a. Torchwood — the cheapest damage multiplier. Once we have an attack cluster, drop a
      //     torch on the open plot that DOUBLES the most (not-yet-buffed) adjacent attack damage.
      //     It buffs `attack` plants only (Repeater/Bamboo/Goo/Snow/Pea/Chard), never the Banana
      //     or traps, and self-limits: a buffed cluster scores 0, and torch's recharge stops spam.
      if (options.some(function (d) { return d.id === 'torch'; })) {
        var tBest = null, tGain = 0;
        open.forEach(function (pl) { var tg = torchGain(s, p, pl); if (tg > tGain) { tGain = tg; tBest = pl; } });
        if (tBest && tGain >= SV_TORCH_MIN_GAIN) return { type: 'build', plotId: tBest.id, typeId: 'torch', facing: 'N' };
      }

      var svRank = function (d) { return SV_ATTACK_ORDER.indexOf(d.id); };
      // All ready (off-cooldown) survival attackers, best priority first — regardless of gold.
      var pool = D.FORTRESSES.filter(function (d) { return svRank(d) >= 0 && E.rechargeLeft(p, d.id) === 0; })
        .sort(function (a, b) { return svRank(a) - svRank(b); });
      var income = incomeOf(s, p);
      // Don't dribble sun on a lesser gun when a HIGHER-priority one is a round or two of income
      // away — save for it instead (this is what makes the priority show up as actual builds,
      // e.g. waiting for the Repeater rather than buying two Peashooters).
      var guns = pool.filter(function (d) { return p.gold >= E.fortressCost(s, p.id, d.id); });
      if (guns.length) {
        var topAffRank = svRank(guns[0]);
        var betterComing = pool.some(function (h) {
          if (svRank(h) >= topAffRank) return false;                 // only strictly higher priority
          var need = E.fortressCost(s, p.id, h.id) - p.gold;
          return need > 0 && need <= income * 2;                     // affordable within ~2 rounds
        });
        if (betterComing) return null;                              // hold gold — do NOT spend on eco either
      }
      if (guns.length) {
        var byId = tileById(s);
        var pathSet = {};
        if (foe) lookahead(s, byId, foe.tile, 10).forEach(function (id) { pathSet[id] = true; });
        var candidates = open.filter(function (pl) { return nearRoad(s, byId, pl); });
        if (!candidates.length) candidates = open;
        if (candidates.length > 70) candidates = shuffleSample(candidates, 70, random);
        var traffic = trafficMap(s);
        for (var gi = 0; gi < guns.length; gi++) {
          var gun = guns[gi];
          var facings = gun.directional ? D.FACING_ORDER : ['N'];
          var spotBest = null, spotScore = 0;
          candidates.forEach(function (plot) {
            facings.forEach(function (fc) {
              var onPath = 0, road = 0;
              E.previewCoverage(s, plot, gun.id, fc, p.id).forEach(function (id) {
                if (pathSet[id]) onPath += 1;
                road += (traffic[id] || 0);
              });
              // Prefer covering the weakest foe's path; general road traffic tiebreaks (and is
              // the fallback when nothing can cover the foe). A small clustering bonus draws new
              // guns next to existing ones so a single Torchwood can later double several at once.
              var score = onPath * 100 + road + friendlyGunsAdjacent(s, p, plot.x, plot.y) * 8;
              if (score > spotScore) { spotScore = score; spotBest = { plotId: plot.id, typeId: gun.id, facing: fc }; }
            });
          });
          if (spotBest && spotScore > 0) return { type: 'build', plotId: spotBest.plotId, typeId: spotBest.typeId, facing: spotBest.facing };
        }
      }
    }

    // 5. Nothing better to do — keep compounding the economy while the reserve refills.
    if (bestEco) {
      var espot2 = pick(open.length > 40 ? shuffleSample(open, 40, random) : open, random);
      if (espot2) return { type: 'build', plotId: espot2.id, typeId: bestEco.id, facing: 'N' };
    }
    // 6. Genuine surplus (no Sunflower to build this turn) + rich enough -> add another Banana
    //    Launcher. Lowest priority, so spam-sun always outranks it; the 1st was built in step 3.
    var globalCount = mineForts.filter(function (f) { return E.fortDef(f.type).global; }).length;
    if (globalDef && p.shopOwned && wantAnotherGlobal(s, p, globalCount, income)) {
      var gspot2 = pick(open.length > 40 ? shuffleSample(open, 40, random) : open, random);
      if (gspot2) return { type: 'build', plotId: gspot2.id, typeId: globalDef.id, facing: 'N' };
    }
    return null;
  }

  function decideSurvival(s, p, random) {
    if (s.phase === 'roll') return decidePreroll(s, p, 'medium');   // Aegis/Gamble, danger-aware
    if (s.phase === 'rolled') return svRolled(s, p);              // never roll into death
    if (s.phase === 'fork') return decideFork(s, p, 'medium', random);      // steer toward the safest branch
    if (s.phase !== 'action') return { type: 'endTurn' };         // 'move' self-paces
    var a = svSniper(s, p); if (a) return a;
    a = svItem(s, p); if (a) return a;
    a = svShop(s, p); if (a) return a;
    a = svBuild(s, p, random); if (a) return a;
    return { type: 'endTurn' };
  }

  // Easy's small serialized turn record counts attempts, not calls to decide.
  // Only apply writes it, after the ordinary engine accepted an action.
  var EASY_PARAMETERS = Object.freeze({ incomeTarget: null, itemChance: 0.35,
    healMissing: 40, maxBuilds: 20, maxActions: 30, shop: false });
  var easyGeometry = new WeakMap();
  function easyDirections(s, plot, range) {
    var g = easyGeometry.get(s.map);
    if (!g) { g = { cells: new Set(s.map.tiles.map(function (t) { return t.x + ',' + t.y; })), dirs: new Map() }; easyGeometry.set(s.map, g); }
    var key = plot.id + ':' + range;
    if (!g.dirs.has(key)) g.dirs.set(key, D.FACING_ORDER.filter(function (facing) {
      var v = D.FACINGS[facing];
      for (var d = 1; d <= range; d++) if (g.cells.has((plot.x + v.dx * d) + ',' + (plot.y + v.dy * d))) return true;
      return false;
    }));
    return g.dirs.get(key);
  }
  function easyBuildOptions(s, p) {
    var open = freePlots(s); if (!open.length) return [];
    return D.FORTRESSES.filter(function (def) { return !E.plantBuildBlock(s, def.id); }).map(function (def) {
      var sites = open.map(function (plot) {
        var fake = { type: def.id, x: plot.x, y: plot.y, owner: p.id };
        var dirs = def.directional ? easyDirections(s, plot, E.effRange(s, fake)) : ['N'];
        // Basic function checks, with no ranking or multi-turn formation plan.
        if (def.category === 'wall' || def.buff) {
          var useful = s.fortresses.some(function (f) {
            if (f.owner !== p.id && !sameTeam(s, p, s.players[f.owner])) return false;
            var other = E.fortDef(f.type);
            if (def.buff) return other.category === 'attack' && Math.max(Math.abs(f.x-plot.x),Math.abs(f.y-plot.y)) <= 1;
            return other.category !== 'wall' && other.category !== 'decoy' && E.shieldCovers(fake, f);
          });
          if (!useful) return null;
        } else if (!def.directional && !def.global && (def.category === 'trap' || def.category === 'leech')) {
          var range = E.effRange(s, fake);
          if (!s.map.tiles.some(function (t) { return E.coversTile(fake, t.x, t.y, range); })) return null;
        }
        return dirs.length ? { plot: plot, dirs: dirs } : null;
      }).filter(Boolean);
      return { def: def, sites: sites };
    }).filter(function (option) { return option.sites.length; });
  }
  function easyTarget(s, p, id, random) {
    if (id === 'gamble') return { steps: 1 + rnd(6, random) };
    if (id === 'mine') {
      var cell = pick(Object.keys(validMineCells(s)), random);
      if (!cell) return undefined;
      var xy = cell.split(',').map(Number); return { x: xy[0], y: xy[1] };
    }
    var def = E.itemDef(id);
    if (def.target === 'none') return null;
    var target = randomItemTarget(s, p, def, random);
    return target || undefined;
  }
  function easyItemOptions(s, p, phase) {
    var view = Object.assign({}, s, { phase: phase });
    return D.SUPPORT_ITEMS.filter(function (it) {
      if (it.id === 'heal' || !!it.preRollOnly !== (phase === 'roll') || !E.canUseItem(view, it.id)) return false;
      if (it.target === 'effect') return p.effects.some(function (e) { return !D.EFFECTS[e.effect].good; });
      if (it.target === 'player') return opponents(s, p).some(function (o) { return it.id !== 'swap' || !E.pastLastCheckpoint(s, o); });
      if (it.target === 'fortress') return s.fortresses.some(function (f) { return isEnemyFort(s, p, f); });
      return it.target !== 'cell' || Object.keys(validMineCells(s)).length > 0;
    });
  }
  function decideEasy(s, p, random, stats) {
    var previous = p.aiEasy && p.aiEasy.turn === s.turn ? p.aiEasy : null;
    var memory = previous ? Object.assign({}, previous) : { turn: s.turn, actions: 0, builds: 0, healed: false, tried: false, item: null };
    if (!previous) {
      memory.tried = random() >= EASY_PARAMETERS.itemChance;
      memory.itemPhase = s.phase === 'roll' && easyItemOptions(s, p, 'roll').length && random() < 0.5 ? 'roll' : 'action';
    }
    function done(action) {
      memory.actions++;
      if (action.type === 'build') memory.builds++;
      if (action.type === 'useItem') { if (action.itemId === 'heal') memory.healed = true; else memory.tried = true; }
      if (stats) stats.easy = { parameters: EASY_PARAMETERS, memory: Object.assign({}, memory), income: incomeOf(s, p) };
      return Object.assign({}, action, { easyMemory: memory });
    }
    if (s.phase === 'roll' || s.phase === 'action') {
      if (memory.actions >= EASY_PARAMETERS.maxActions && s.phase === 'action') return done({ type: 'endTurn' });
      if (!memory.healed && p.maxHp - p.hp >= EASY_PARAMETERS.healMissing && E.canUseItem(s, 'heal')) return done({ type: 'useItem', itemId: 'heal', target: null });
      if (!memory.tried) {
        var def = memory.item ? E.itemDef(memory.item) : null;
        var phase = def ? (def.preRollOnly ? 'roll' : 'action') : memory.itemPhase || 'action';
        if (phase === s.phase) {
          memory.tried = true;
          if (!def) def = pick(easyItemOptions(s, p, phase), random);
          if (def && E.canUseItem(s, def.id)) {
            memory.item = def.id;
            var target = easyTarget(s, p, def.id, random);
            if (target !== undefined) return done({ type: 'useItem', itemId: def.id, target: target });
          }
        } else if (s.phase === 'action' && phase === 'roll') memory.tried = true;
      }
    }
    if (s.phase === 'roll') return done({ type: 'roll' });
    if (s.phase === 'rolled') return done({ type: 'move' });
    if (s.phase === 'fork') {
      var exits = s.pending && s.pending.forkOptions || [];
      return done(exits.length ? { type: 'fork', tileId: pick(exits, random) } : { type: 'endTurn' });
    }
    if (s.phase !== 'action') return done({ type: 'endTurn' });
    var shot = decideSniper(s, p, 'baby', random); if (shot) return done(shot);
    if (memory.builds < EASY_PARAMETERS.maxBuilds) {
      var options = easyBuildOptions(s, p), eco = options.filter(function (o) { return o.def.income; });
      // Keep compounding like Medium, without its placement or combat scoring.
      var farm = eco.sort(function (a, b) { return b.def.income - a.def.income; })[0];
      var pool = options.filter(function (o) { return !o.def.income; });
      var choice = farm || pick(pool, random);
      if (choice) {
        var site = pick(choice.sites, random);
        return done({ type: 'build', typeId: choice.def.id, plotId: site.plot.id, facing: pick(site.dirs, random) });
      }
    }
    return done({ type: 'endTurn' });
  }

  // ---------------- top level ----------------
  function decidePolicy(s, options) {
    var p = s.players[s.current];
    var random = options && options.random || Math.random;
    var level = D.normalizeAiLevel(options && options.level || p.aiLevel, 'easy');
    var lvl = level === 'hard' ? 'medium' : level;
    if (s.winner !== null || s.phase === 'gameover') return { type: 'endTurn' };
    if (level === 'easy') return decideEasy(s, p, random, options && options.stats);
    if (level === 'hard' && (!options || options.experimentalHard !== false) &&
        (D.AI_LEVELS.includes('hard') || options && options.experimentalHard === true)) {
      return (Hard || root.GGHardAI).decide(s, apply, options && options.stats, raceProposal);
    }
    if (s.gameMode === 'survival' && lvl === 'medium') return decideSurvival(s, p, random);
    if (s.phase === 'roll') return decidePreroll(s, p, lvl);
    if (s.phase === 'rolled') return decideRolled(s, p, lvl);
    if (s.phase === 'fork') return decideFork(s, p, lvl, random);
    if (s.phase !== 'action') return { type: 'endTurn' };      // 'move' self-paces

    return decideAction(s, p, lvl, random);
  }

  function decide(s, options) {
    if (s.campaign && E.skipsTurn(s)) return {type:'endTurn'};
    var actor=s.players[s.current],profile=actor.kind==='ai'?Profiles.resolve(actor):null;
    var action=profile?.id==='eris'?(options?.erisBaseline?(Hard||root.GGHardAI).decide(s,apply,options?.stats,raceProposal):(Eris||root.GGErisAI).decide(s,apply,options?.stats)):decidePolicy(s,options);
    if (!s.campaign) return action;
    if (action.type==='buyShop' && E.shopUnlockBlock(s) || action.type==='build' && E.plantBuildBlock(s,action.typeId) || action.type==='useItem' && E.itemUseBlock(s,action.itemId)) return {type:'endTurn'};
    return action;
  }

  function raceProposal(s, random) {
    return decideAction(s, s.players[s.current], 'medium', random);
  }

  function decideAction(s, p, lvl, random) {
    var a = decideSniper(s, p, lvl, random); if (a) return a;
    a = decideItem(s, p, lvl, random); if (a) return a;
    if (lvl === 'medium') { a = decideShop(s, p); if (a) return a; }
    a = decideBuild(s, p, lvl, random); if (a) return a;
    return { type: 'endTurn' };
  }

  // Apply an action through the ordinary engine API. Returns the new state (unchanged if
  // the engine rejected it — callers use that to avoid retry loops).
  function applyEngine(s, act) {
    switch (act.type) {
      case 'roll': return E.rollDice(s);
      case 'reroll': return E.useReroll(s);
      case 'move': return E.commitMove(s);
      case 'fork': return E.advanceMove(s, act.tileId);
      case 'build': return E.buildFortress(s, act.plotId, act.typeId, act.facing);
      case 'useItem': return E.useItem(s, act.itemId, act.target);
      case 'fireSniper': return E.fireSniper(s, act.fortressId, act.targetPlayerId);
      case 'buyShop': return E.buyShop(s);
      case 'buyItem': return E.buyItem(s, act.itemId);
      case 'buyShovel': return E.buyShovel(s);
      case 'shovel': return E.shovelFortress(s, act.fortressId);
      case 'endTurn': return E.endTurn(s);
      default: return s;
    }
  }
  function apply(s, act) {
    var next = applyEngine(s, act);
    if(next!==s&&act.erisMemory){var erisPlayers=next.players.slice();erisPlayers[s.current]={...erisPlayers[s.current],aiEris:act.erisMemory};next={...next,players:erisPlayers};}
    if (!act.easyMemory || next === s) return next;
    var players = next.players.slice();
    players[s.current] = Object.assign({}, players[s.current], { aiEasy: Object.assign({}, act.easyMemory) });
    return Object.assign({}, next, { players: players });
  }

  var API = { decide: decide, apply: apply, EASY_PARAMETERS: EASY_PARAMETERS };
  // Test-only hooks: the target-ranking metrics, so their behaviour can be asserted directly.
  API._test = { stepsToFinish: stepsToFinish, stepsToLastCheckpoint: stepsToLastCheckpoint, lastCheckpointDist: lastCheckpointDist, warpMark: warpMark,
    torchGain: torchGain, torchAdjacent: torchAdjacent, friendlyGunsAdjacent: friendlyGunsAdjacent, wallnutCovers: wallnutCovers,
    easyBuildOptions: easyBuildOptions };
  root.GGAI = API;
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
})(typeof self !== 'undefined' ? self : this);
