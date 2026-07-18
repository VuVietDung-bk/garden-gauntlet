/*
 * Garden Gauntlet — pure game engine (directed one-way roads).
 * No DOM. Every public action clones state, mutates the clone, returns it.
 */
(function (root) {
  'use strict';
  var D = (typeof require !== 'undefined') ? require('./data.js') : root.GGData;

  // Shovel tuning that is fixed by design (NOT per-game configurable):
  var SHOVEL_MAX_LEVEL = 5;          // 5 upgrades
  var SHOVEL_REFUND_PER_LEVEL = 0.10; // +10% refund each, max 50%

  // Deep-clone only the mutable state; the map graph (map/distToStart/rev) is
  // immutable during play, so we keep it by reference for speed and stable identity.
  function clone(s) {
    var map = s.map, dist = s.distToStart, rev = s.rev;
    s.map = null; s.distToStart = null; s.rev = null;
    var c = JSON.parse(JSON.stringify(s));
    s.map = map; s.distToStart = dist; s.rev = rev;
    c.map = map; c.distToStart = dist; c.rev = rev;
    return c;
  }
  function fortDef(id) { for (var i = 0; i < D.FORTRESSES.length; i++) if (D.FORTRESSES[i].id === id) return D.FORTRESSES[i]; return null; }
  function itemDef(id) { for (var i = 0; i < D.SUPPORT_ITEMS.length; i++) if (D.SUPPORT_ITEMS[i].id === id) return D.SUPPORT_ITEMS[i]; return null; }
  function pickWeighted(list, wKey) {
    var total = 0, i; for (i = 0; i < list.length; i++) total += list[i][wKey];
    var r = Math.random() * total;
    for (i = 0; i < list.length; i++) { r -= list[i][wKey]; if (r <= 0) return list[i]; }
    return list[list.length - 1];
  }
  // logSeq is a monotonic id (the UI keys its toast off it); the log itself is capped
  // so a long game never grows the state we clone on every action.
  var LOG_CAP = 200;
  function log(s, text, kind) {
    s.logSeq = (s.logSeq || 0) + 1;
    s.log.push({ text: text, kind: kind || 'info', seq: s.logSeq });
    if (s.log.length > LOG_CAP) s.log.splice(0, s.log.length - LOG_CAP);
  }
  function cur(s) { return s.players[s.current]; }
  function player(s, id) { return s.players[id]; }
  function tilesIndex(map) { var idx = {}; map.tiles.forEach(function (t) { idx[t.id] = t; }); return idx; }

  // ---------- effects ----------
  function addEffect(s, p, effect, turns, power) {
    for (var i = 0; i < p.effects.length; i++) {
      if (p.effects[i].effect === effect) { p.effects[i].turns = Math.max(p.effects[i].turns, turns); p.effects[i].power = power; p.effects[i].appliedTurn = s.turn; return; }
    }
    p.effects.push({ effect: effect, turns: turns, power: power || 0, appliedTurn: s.turn });
  }
  function hasEffect(p, effect) { for (var i = 0; i < p.effects.length; i++) if (p.effects[i].effect === effect) return p.effects[i]; return null; }
  function removeEffect(p, effect) { p.effects = p.effects.filter(function (e) { return e.effect !== effect; }); }

  // ---------- graph helpers ----------
  function bfsFromStart(map) {
    var idx = tilesIndex(map), dist = {}, q = [map.start]; dist[map.start] = 0;
    while (q.length) { var id = q.shift(); idx[id].out.forEach(function (n) { if (dist[n] === undefined) { dist[n] = dist[id] + 1; q.push(n); } }); }
    return dist;
  }
  function reverseAdj(map) {
    var rev = {}; map.tiles.forEach(function (t) { rev[t.id] = rev[t.id] || []; });
    map.tiles.forEach(function (t) { t.out.forEach(function (n) { (rev[n] = rev[n] || []).push(t.id); }); });
    return rev;
  }

  // Directional plants cover a STRAIGHT LINE along their facing (no cone).
  // Non-directional plants cover a Chebyshev radius.
  function coversTile(f, tx, ty, range) {
    var dx = tx - f.x, dy = ty - f.y;
    var def = fortDef(f.type);
    if (!def.directional) {
      if (def.area === 'plus') { // orthogonal only (a "+"), no diagonals
        var man = Math.abs(dx) + Math.abs(dy);
        return man > 0 && man <= range;
      }
      var cheb = Math.max(Math.abs(dx), Math.abs(dy));
      return cheb > 0 && cheb <= range;
    }
    var fv = D.FACINGS[f.facing];
    if (fv.dx !== 0) return dy === 0 && dx * fv.dx > 0 && Math.abs(dx) <= range;
    return dx === 0 && dy * fv.dy > 0 && Math.abs(dy) <= range;
  }
  function adjacentTorch(s, f) {
    for (var i = 0; i < s.fortresses.length; i++) {
      var o = s.fortresses[i];
      if (o.owner !== f.owner || o.type !== 'torch' || o.disabledTurns > 0) continue;
      if (Math.max(Math.abs(o.x - f.x), Math.abs(o.y - f.y)) <= 1) return true;
    }
    return false;
  }
  function effRange(s, f) {
    var def = fortDef(f.type), r = def.range;
    if (def.category === 'attack' && adjacentTorch(s, f)) r += fortDef('torch').buff.range;
    if (hasEffect(player(s, f.owner), 'rangeboost')) r += 1;
    return r;
  }
  function effDamage(s, f) {
    var def = fortDef(f.type), d = def.damage;
    if (def.category === 'attack' && adjacentTorch(s, f)) d += fortDef('torch').buff.damage;
    return d;
  }

  // ---------- damage / effect application ----------
  function applyHit(s, victim, damage, fx, sourceText) {
    var shield = hasEffect(victim, 'shield');
    if (shield) { removeEffect(victim, 'shield'); log(s, victim.name + '\'s shield blocks ' + sourceText + '.', 'shield'); return; }
    var dmg = damage, vuln = hasEffect(victim, 'vulnerable');
    if (vuln && dmg > 0) dmg += vuln.power;
    if (dmg > 0) { victim.hp -= dmg; log(s, sourceText + ' hits ' + victim.name + ' for ' + dmg + '.', 'hit'); }
    if (fx) applyFx(s, victim, fx, sourceText);
  }

  function grantRandomItem(s, p) {
    var it = D.SUPPORT_ITEMS[Math.floor(Math.random() * D.SUPPORT_ITEMS.length)];
    p.items[it.id] = (p.items[it.id] || 0) + 1;
    log(s, p.name + ' receives ' + it.icon + ' ' + it.name + '.', 'gift');
    return it;
  }
  function loseRandomItems(s, p, amount) {
    for (var n = 0; n < amount; n++) {
      var held = [];
      D.SUPPORT_ITEMS.forEach(function (it) { if (p.items[it.id] > 0) held.push(it.id); });
      if (!held.length) break;
      var id = held[Math.floor(Math.random() * held.length)];
      p.items[id] -= 1;
      log(s, p.name + ' loses ' + itemDef(id).icon + ' ' + itemDef(id).name + '.', 'debuff');
    }
  }

  function applyFx(s, p, fx, sourceText) {
    switch (fx.kind) {
      case 'gold': p.gold += fx.amount; log(s, p.name + ' +' + fx.amount + ' gold.', 'gift'); break;
      case 'goldtax': { var t = Math.min(p.gold, fx.amount); p.gold -= t; log(s, p.name + ' loses ' + t + ' gold.', 'debuff'); break; }
      case 'interest': { var g = Math.floor(p.gold * fx.rate); p.gold += g; log(s, p.name + ' earns ' + g + ' interest.', 'gift'); break; }
      case 'heal': p.hp = Math.min(p.maxHp, p.hp + fx.amount); log(s, p.name + ' heals ' + fx.amount + '.', 'gift'); break;
      case 'damage': p.hp -= fx.amount; log(s, p.name + ' takes ' + fx.amount + ' damage.', 'hit'); break;
      case 'item': grantRandomItem(s, p); break;
      case 'loseitems': loseRandomItems(s, p, fx.amount); break;
      case 'reroll': p.rerolls += (fx.amount || 1); log(s, p.name + ' gains a reroll.', 'gift'); break;
      case 'cleanse': { var bad = p.effects.filter(function (e) { return !D.EFFECTS[e.effect].good; }); if (bad.length) { removeEffect(p, bad[0].effect); log(s, p.name + ' shakes off ' + D.EFFECTS[bad[0].effect].name + '.', 'gift'); } break; }
      case 'teleport': walkForward(s, p, fx.amount); log(s, p.name + ' warps ' + fx.amount + ' forward.', 'gift'); break;
      case 'knockback': walkBackward(s, p, fx.amount); log(s, p.name + ' is knocked back ' + fx.amount + '.', 'debuff'); break;
      case 'disable': { var owned = s.fortresses.filter(function (f) { return f.owner === p.id; }); if (owned.length) { var f = owned[Math.floor(Math.random() * owned.length)]; f.disabledTurns = Math.max(f.disabledTurns, fx.turns); log(s, p.name + '\'s ' + fortDef(f.type).name + ' is jammed.', 'debuff'); } break; }
      case 'status': addEffect(s, p, fx.effect, fx.turns, fx.power); log(s, p.name + ': ' + D.EFFECTS[fx.effect].name + '.', D.EFFECTS[fx.effect].good ? 'gift' : 'debuff'); break;
      default: break;
    }
  }

  // ---------- movement ----------
  function forwardCandidates(s, p) { return tilesIndex(s.map)[p.tile].out.slice(); }
  function missingCheckpoints(s, p) {
    if (!s.map.requireCheckpoints) return [];
    return s.map.checkpoints.filter(function (c) { return !p.cpVisited[c]; });
  }
  // normal=true means a real dice-driven step. Only normal steps can COMPLETE a lap by
  // crossing START — teleport/warp (normal=false) move you and bank checkpoints but never
  // hand out a lap, so you can't skip the finish line with a warp.
  function enterTile(s, p, tileId, normal) {
    if (normal === undefined) normal = true;
    s._moved = true;
    p.tile = tileId;
    var t = tilesIndex(s.map)[tileId];
    if (t.kind === 'checkpoint') {
      if (!p.cpVisited[tileId]) {
        p.cpVisited[tileId] = true;
        var got = s.map.checkpoints.length - missingCheckpoints(s, p).length;
        log(s, p.name + ' reaches a checkpoint (' + got + '/' + s.map.checkpoints.length + ').', 'lap');
      }
      p.lastCheckpoint = tileId;
    }
    if (tileId === s.map.start && normal) {
      var missing = missingCheckpoints(s, p);
      if (missing.length) {
        log(s, p.name + ' crosses the start line but still needs ' + missing.length + ' checkpoint(s) — no lap.', 'debuff');
      } else {
        p.laps += 1; p.cpVisited = {};
        log(s, p.name + ' completes lap ' + p.laps + '!', 'lap');
      }
      p.lastCheckpoint = tileId;
    }
  }
  function walkForward(s, p, steps) {
    for (var i = 0; i < steps; i++) { var cand = forwardCandidates(s, p); if (!cand.length) break; enterTile(s, p, cand[0], false); }
  }
  function walkBackward(s, p, steps) {
    for (var i = 0; i < steps; i++) {
      var preds = s.rev[p.tile] || [], best = null, bd = Infinity;
      for (var j = 0; j < preds.length; j++) { var d = s.distToStart[preds[j]]; if (d !== undefined && d < bd) { bd = d; best = preds[j]; } }
      if (best === null) { if (!preds.length) break; best = preds[0]; }
      p.tile = best;
    }
  }

  // ---------- combat ----------
  // Fires whenever an enemy ENTERS a covered cell — crossing the line is enough,
  // they do not have to end their move there.
  function fireAt(s, victim) {
    var vt = tilesIndex(s.map)[victim.tile];
    for (var i = 0; i < s.fortresses.length; i++) {
      var f = s.fortresses[i], def = fortDef(f.type);
      if (f.owner === victim.id) continue;
      if (def.category === 'economy' || def.category === 'buff' || def.global) continue;
      if (f.cooldownLeft > 0 || f.disabledTurns > 0) continue;
      if (!coversTile(f, vt.x, vt.y, effRange(s, f))) continue;
      applyHit(s, victim, effDamage(s, f), def.fx, def.name + ' (' + s.players[f.owner].name + ')');
      f.cooldownLeft = def.cooldown;
      if (victim.hp <= 0) return;
    }
  }

  function resetIfDead(s, p) {
    if (p.hp > 0) return false;
    p.hp = p.maxHp; p.effects = []; p.tile = p.lastCheckpoint || s.map.start;
    log(s, p.name + ' was wiped out and falls back to a checkpoint.', 'reset');
    return true;
  }

  // ---------- mines ----------
  function detonate(s, mine) {
    var r = mine.radius || 1, idx = tilesIndex(s.map);
    s.boomCount = (s.boomCount || 0) + 1;
    s.lastBoom = { x: mine.x, y: mine.y, r: r, key: s.boomCount };
    log(s, '💥 A Spore Mine detonates!', 'boom');
    s.players.forEach(function (pl) {
      var t = idx[pl.tile];
      if (t && Math.max(Math.abs(t.x - mine.x), Math.abs(t.y - mine.y)) <= r) {
        pl.hp -= mine.damage; log(s, pl.name + ' is caught in the blast (-' + mine.damage + ').', 'hit'); resetIfDead(s, pl);
      }
    });
    s.fortresses = s.fortresses.filter(function (f) {
      if (Math.max(Math.abs(f.x - mine.x), Math.abs(f.y - mine.y)) <= r) { log(s, s.players[f.owner].name + '\'s ' + fortDef(f.type).name + ' is blown up.', 'boom'); return false; }
      return true;
    });
  }
  // Mines count down per ROUND: a mine ticks only on ITS OWNER's turn (like fortress
  // cooldowns), so fuse is measured in the owner's own turns, not in raw turns.
  function tickMines(s, ownerId) {
    var remaining = [];
    s.mines.forEach(function (m) {
      if (m.owner !== ownerId) { remaining.push(m); return; }
      m.fuse -= 1;
      if (m.fuse <= 0) detonate(s, m); else remaining.push(m);
    });
    s.mines = remaining;
  }

  // =====================================================================
  //  PUBLIC API
  // =====================================================================
  // overrides: partial CONFIG the host/setup screen chose for THIS game. It is merged
  // over D.CONFIG (the defaults) and stored on the state, so every game/room is self-contained.
  function createGame(mapId, playerConfigs, targetLaps, overrides) {
    var map = clone(D.MAPS[mapId]);
    var cfg = Object.assign({}, D.CONFIG, overrides || {});
    var s = {
      mapId: mapId, map: map, distToStart: bfsFromStart(map), rev: reverseAdj(map),
      config: cfg,
      targetLaps: targetLaps || cfg.defaultTargetLaps,
      players: [], fortresses: [], mines: [], tileType: {},
      current: 0, turn: 1, phase: 'roll', dice: null, pending: null,
      log: [], logSeq: 0, winner: null, lastBoom: null, boomCount: 0,
      lastEvent: null, eventSeq: 0
    };
    map.tiles.forEach(function (t) {
      if (t.kind === 'start' || t.kind === 'checkpoint') { s.tileType[t.id] = t.kind; return; }
      s.tileType[t.id] = pickWeighted(D.TILE_KINDS, 'weight').kind;
    });
    playerConfigs.forEach(function (pc, i) {
      s.players.push({
        id: i, name: pc.name, color: pc.color, accent: pc.accent, avatar: pc.avatar,
        tile: map.start, hp: cfg.maxHp, maxHp: cfg.maxHp,
        gold: cfg.startGold, laps: 0, rerolls: cfg.startRerolls || 0, effects: [],
        items: JSON.parse(JSON.stringify(cfg.startItems || {})),
        usedItemThisTurn: false, recharge: {},
        shovelOwned: false, shovelLevel: 0,
        cpVisited: {}, lastCheckpoint: map.start
      });
    });
    log(s, 'Garden Gauntlet begins on ' + map.name + '! First to ' + s.targetLaps + ' laps wins.', 'lap');
    log(s, s.players[0].name + '\'s turn — roll to move.', 'info');
    return s;
  }

  function runUpkeep(s0) {
    var s = clone(s0), p = cur(s);
    p.usedItemThisTurn = false;
    Object.keys(p.recharge).forEach(function (k) {
      p.recharge[k] -= 1;
      if (p.recharge[k] <= 0) delete p.recharge[k];
    });
    s.fortresses.forEach(function (f) {
      if (f.owner !== p.id) return;
      if (f.cooldownLeft > 0) f.cooldownLeft -= 1;
      if (f.disabledTurns > 0) f.disabledTurns -= 1;
      var def = fortDef(f.type);
      if (def.income && f.disabledTurns <= 0) p.gold += def.income;
    });
    var pois = hasEffect(p, 'poison');
    if (pois) { p.hp -= pois.power; log(s, p.name + ' suffers ' + pois.power + ' poison.', 'debuff'); resetIfDead(s, p); }
    tickMines(s, p.id); // owner's mines count down one round at their upkeep
    s.phase = 'roll';
    return s;
  }

  function rollDice(s0, forced) {
    var s = clone(s0);
    s.dice = forced || (1 + Math.floor(Math.random() * 6));
    log(s, cur(s).name + ' rolls a ' + s.dice + '.', 'roll');
    s.phase = 'rolled';
    return s;
  }
  function useReroll(s0) {
    var s = clone(s0), p = cur(s);
    if (p.rerolls <= 0 || s.phase !== 'rolled') return s0;
    p.rerolls -= 1; s.dice = 1 + Math.floor(Math.random() * 6);
    log(s, p.name + ' rerolls — a ' + s.dice + '.', 'info');
    return s;
  }
  function commitMove(s0) {
    var s = clone(s0), p = cur(s), steps = s.dice;
    var extra = hasEffect(p, 'extramove'); if (extra) steps += extra.power;
    if (hasEffect(p, 'root')) { steps = 0; log(s, p.name + ' is rooted and cannot move.', 'debuff'); }
    else { var slow = hasEffect(p, 'slow'); if (slow && steps > slow.power) { steps = slow.power; log(s, p.name + ' is slowed to ' + steps + '.', 'debuff'); } }
    s.pending = { stepsLeft: steps, forkOptions: null }; s._moved = false;
    if (steps <= 0) return finishMove(s);
    s.phase = 'move'; // UI advances one tile at a time (advanceMove) so the walk is watchable
    return s;
  }

  // Advance the current player exactly ONE tile. Returns with phase:
  //   'move'   — more steps remain, call again (the UI paces these with a delay)
  //   'fork'   — needs a direction; call again passing the chosen tile id
  //   'action' / 'gameover' — the move is finished
  function advanceMove(s0, chosenTileId) {
    var s = clone(s0), p = cur(s);
    if (!s.pending || s.pending.stepsLeft <= 0) return finishMove(s);
    var cand = forwardCandidates(s, p), nextId;
    if (cand.length === 0) return finishMove(s);
    else if (cand.length === 1) nextId = cand[0];
    else if (chosenTileId && cand.indexOf(chosenTileId) !== -1) nextId = chosenTileId;
    else if (hasEffect(p, 'detour')) { nextId = cand[Math.floor(Math.random() * cand.length)]; log(s, p.name + ' is forced onto a detour.', 'debuff'); }
    else { s.phase = 'fork'; s.pending.forkOptions = cand; return s; }
    s.pending.forkOptions = null;
    enterTile(s, p, nextId);
    s.pending.stepsLeft -= 1;
    fireAt(s, p);
    if (resetIfDead(s, p)) return finishMove(s);
    if (p.laps >= s.targetLaps) return finishMove(s);
    if (s.pending.stepsLeft <= 0) return finishMove(s);
    s.phase = 'move';
    return s;
  }

  function finishMove(s) {
    var p = cur(s); s.pending = null;
    if (s._moved && p.hp > 0 && s.winner === null && p.laps < s.targetLaps) resolveTileEvent(s, p);
    if (p.laps >= s.targetLaps && s.winner === null) { s.winner = p.id; s.phase = 'gameover'; log(s, '🏆 ' + p.name + ' wins the Garden Gauntlet!', 'lap'); return s; }
    s.phase = 'action';
    return s;
  }

  function resolveTileEvent(s, p) {
    var kind = s.tileType[p.tile];
    var lines = [];
    if (kind === 'gift' || kind === 'mixed') { var g = pickWeighted(D.GIFTS, 'w'); log(s, '🎁 ' + g.text + '.', 'gift'); applyFx(s, p, g.fx, 'gift'); lines.push({ good: true, text: g.text }); }
    if (kind === 'debuff' || kind === 'mixed') { var d = pickWeighted(D.DEBUFFS, 'w'); log(s, '☣️ ' + d.text + '.', 'debuff'); applyFx(s, p, d.fx, 'hazard'); resetIfDead(s, p); lines.push({ good: false, text: d.text }); }
    if (kind === 'shop') { var it = grantRandomItem(s, p); log(s, '🛒 A wandering merchant supplies you.', 'gift'); lines.push({ good: true, text: 'Merchant: ' + it.icon + ' ' + it.name }); }
    if (lines.length) { s.eventSeq = (s.eventSeq || 0) + 1; s.lastEvent = { key: s.eventSeq, kind: kind, playerId: p.id, lines: lines }; }
  }

  // Price of a plant for a player right now: base + costPerOwned per one already
  // owned (sniper scaling), then any discount.
  function fortressCost(s, playerId, typeId) {
    var def = fortDef(typeId);
    var cost = def.cost;
    if (def.costPerOwned) {
      var owned = s.fortresses.filter(function (f) { return f.owner === playerId && f.type === typeId; }).length;
      cost += def.costPerOwned * owned;
    }
    var disc = hasEffect(player(s, playerId), 'discount');
    if (disc) cost = Math.floor(cost * disc.power);
    return cost;
  }
  function rechargeLeft(p, typeId) { return p.recharge[typeId] || 0; }

  function buildFortress(s0, plotId, typeId, facing) {
    var s = clone(s0), p = cur(s);
    if (hasEffect(p, 'buildlock')) return s0;
    if (rechargeLeft(p, typeId) > 0) return s0;
    if (s.fortresses.some(function (f) { return f.plotId === plotId; })) return s0;
    var plot = s.map.plots.filter(function (pl) { return pl.id === plotId; })[0];
    var def = fortDef(typeId);
    if (!plot || !def) return s0;
    var cost = fortressCost(s, p.id, typeId);
    if (p.gold < cost) return s0;
    p.gold -= cost;
    if (hasEffect(p, 'discount')) removeEffect(p, 'discount');
    if (def.recharge) p.recharge[typeId] = def.recharge;
    s.fortresses.push({ id: 'f' + s.fortresses.length + '_' + s.turn, owner: p.id, plotId: plotId, x: plot.x, y: plot.y, type: typeId, facing: facing || 'N', cooldownLeft: 0, disabledTurns: 0, paidCost: cost });
    log(s, p.name + ' plants a ' + def.name + (def.directional ? ' facing ' + D.FACINGS[facing || 'N'].label : '') + ' for ' + cost + ' gold.', 'build');
    return s;
  }

  // ---------- shovel: dig up your own plants for a partial refund ----------
  // These read the per-game config, so pass the state (s). The UI has the game state.
  function shovelUpgradeCost(s, level) { return s.config.shovelUpgradeBase * Math.pow(2, level); }
  function shovelRefundPct(s, p) { return (p.shovelLevel || 0) * SHOVEL_REFUND_PER_LEVEL; }

  function buyShovel(s0) {
    var s = clone(s0), p = cur(s);
    if (p.shovelOwned || p.gold < s.config.shovelCost) return s0;
    p.gold -= s.config.shovelCost; p.shovelOwned = true; p.shovelLevel = 0;
    log(s, p.name + ' buys a 🪏 Shovel for ' + s.config.shovelCost + ' gold.', 'build');
    return s;
  }
  function upgradeShovel(s0) {
    var s = clone(s0), p = cur(s);
    if (!p.shovelOwned || p.shovelLevel >= SHOVEL_MAX_LEVEL) return s0;
    var cost = shovelUpgradeCost(s, p.shovelLevel);
    if (p.gold < cost) return s0;
    p.gold -= cost; p.shovelLevel += 1;
    log(s, p.name + ' upgrades the 🪏 Shovel to Lv ' + p.shovelLevel + ' (refund ' + Math.round(shovelRefundPct(s, p) * 100) + '%).', 'build');
    return s;
  }
  function shovelFortress(s0, fortressId) {
    var s = clone(s0), p = cur(s);
    if (!p.shovelOwned) return s0;
    var f = s.fortresses.filter(function (x) { return x.id === fortressId; })[0];
    if (!f || f.owner !== p.id) return s0;
    var value = (f.paidCost !== undefined) ? f.paidCost : fortDef(f.type).cost;
    var refund = Math.floor(value * shovelRefundPct(s, p));
    s.fortresses = s.fortresses.filter(function (x) { return x.id !== fortressId; });
    p.gold += refund;
    log(s, p.name + ' shovels up a ' + fortDef(f.type).name + ' (refund ' + refund + ' gold).', 'build');
    return s;
  }

  function fireSniper(s0, fortressId, targetPlayerId) {
    var s = clone(s0), p = cur(s);
    if (hasEffect(p, 'nosniper')) return s0;
    var f = s.fortresses.filter(function (x) { return x.id === fortressId; })[0];
    if (!f || f.owner !== p.id) return s0;
    var def = fortDef(f.type);
    if (!def.global || f.cooldownLeft > 0 || f.disabledTurns > 0) return s0;
    var target = player(s, targetPlayerId);
    if (!target || target.id === p.id) return s0;
    applyHit(s, target, effDamage(s, f), def.fx, def.name + ' (' + p.name + ')');
    resetIfDead(s, target); f.cooldownLeft = def.cooldown;
    return s;
  }

  // Use a support item. target shape depends on the item: {playerId} | {fortressId} | {x,y}
  function useItem(s0, itemId, target) {
    var s = clone(s0), p = cur(s);
    if (p.usedItemThisTurn) return s0;
    if (s.phase === 'move' || s.phase === 'fork' || s.phase === 'gameover') return s0;
    if (!p.items[itemId] || p.items[itemId] <= 0) return s0;
    var def = itemDef(itemId);
    var ok = true;
    switch (itemId) {
      case 'antidote': {
        var bad = p.effects.filter(function (e) { return !D.EFFECTS[e.effect].good; });
        p.effects = p.effects.filter(function (e) { return D.EFFECTS[e.effect].good; });
        log(s, p.name + ' uses Antidote' + (bad.length ? ' — cleansed ' + bad.length + ' effect(s).' : '.'), 'gift');
        break;
      }
      case 'heal': p.hp = Math.min(p.maxHp, p.hp + def.heal); log(s, p.name + ' uses First-Aid Berry (+' + def.heal + ' HP).', 'gift'); break;
      case 'swap': {
        var other = target && player(s, target.playerId);
        if (!other || other.id === p.id) { ok = false; break; }
        // Swap the WHOLE track state (position + lap progress) so it stays consistent —
        // otherwise a warped player keeps their old checkpoint progress at a new spot and
        // crossing START would not count a lap. Completed laps (score) are NOT swapped.
        var tmpTile = p.tile; p.tile = other.tile; other.tile = tmpTile;
        var tmpCp = p.cpVisited; p.cpVisited = other.cpVisited; other.cpVisited = tmpCp;
        var tmpLc = p.lastCheckpoint; p.lastCheckpoint = other.lastCheckpoint; other.lastCheckpoint = tmpLc;
        log(s, p.name + ' swaps places with ' + other.name + '!', 'gift');
        break;
      }
      case 'mine': {
        if (!target || target.x === undefined) { ok = false; break; }
        s.mines.push({ owner: p.id, x: target.x, y: target.y, fuse: def.fuse, radius: def.radius, damage: def.damage });
        log(s, p.name + ' arms a Spore Mine (fuse ' + def.fuse + ').', 'build');
        break;
      }
      case 'rocket': {
        var fid = target && target.fortressId;
        var f = fid && s.fortresses.filter(function (x) { return x.id === fid; })[0];
        if (!f || f.owner === p.id) { ok = false; break; }
        s.fortresses = s.fortresses.filter(function (x) { return x.id !== fid; });
        log(s, p.name + '\'s rocket destroys ' + s.players[f.owner].name + '\'s ' + fortDef(f.type).name + '!', 'boom');
        break;
      }
      default: ok = false;
    }
    if (!ok) return s0;
    p.items[itemId] -= 1; p.usedItemThisTurn = true;
    return s;
  }

  function endTurn(s0) {
    var s = clone(s0);
    if (s.winner !== null) return s;
    var p = cur(s);
    p.effects = p.effects.filter(function (e) { if (e.appliedTurn < s.turn) e.turns -= 1; return e.turns > 0; });
    s.current = (s.current + 1) % s.players.length;
    s.turn += 1; s.dice = null; s.pending = null;
    log(s, cur(s).name + '\'s turn.', 'info');
    return runUpkeep(s);
  }

  // ---------- read-only helpers ----------
  function previewCoverage(s, plot, typeId, facing, ownerId) {
    var def = fortDef(typeId);
    if (def.global || def.category === 'economy' || def.category === 'buff') return [];
    var fake = { type: typeId, x: plot.x, y: plot.y, facing: facing, owner: ownerId };
    var r = def.range + (hasEffect(player(s, ownerId), 'rangeboost') ? 1 : 0);
    var out = [];
    s.map.tiles.forEach(function (t) { if (coversTile(fake, t.x, t.y, r)) out.push(t.id); });
    return out;
  }

  var ENGINE = {
    createGame: createGame, runUpkeep: runUpkeep, rollDice: rollDice, useReroll: useReroll,
    commitMove: commitMove, advanceMove: advanceMove, buildFortress: buildFortress,
    fireSniper: fireSniper, useItem: useItem, endTurn: endTurn,
    buyShovel: buyShovel, upgradeShovel: upgradeShovel, shovelFortress: shovelFortress,
    shovelUpgradeCost: shovelUpgradeCost, shovelRefundPct: shovelRefundPct,
    SHOVEL_MAX_LEVEL: SHOVEL_MAX_LEVEL, SHOVEL_REFUND_PER_LEVEL: SHOVEL_REFUND_PER_LEVEL,
    fortDef: fortDef, itemDef: itemDef, previewCoverage: previewCoverage, hasEffect: hasEffect,
    fortressCost: fortressCost, rechargeLeft: rechargeLeft, missingCheckpoints: missingCheckpoints
  };
  root.GGEngine = ENGINE;
  if (typeof module !== 'undefined' && module.exports) module.exports = ENGINE;
})(typeof self !== 'undefined' ? self : this);
