/*
 * Garden Gauntlet — pure game engine (directed one-way roads).
 * No DOM. Every public action clones state, mutates the clone, returns it.
 */
(function (root) {
  'use strict';
  var D = (typeof require !== 'undefined') ? require('./data.js') : root.GGData;
  var Profiles = (typeof require !== 'undefined') ? require('./bot-profiles.js') : root.GGBotProfiles;
  var fortressDefinitions = new Map(D.FORTRESSES.map(function (def) { return [def.id, def]; }));
  var itemDefinitions = new Map(D.SUPPORT_ITEMS.map(function (def) { return [def.id, def]; }));
  var CURRENT_PLAYER_ONLY = { keepOtherPlayers: true, keepFortressRecords: true };
  var KEEP_FORTRESS_RECORDS = { keepFortressRecords: true };
  var KEEP_OTHER_PLAYERS = { keepOtherPlayers: true };
  var combatObserver;
  var logObserver;

  // Observe official transitions without raising the bounded on-screen log limit.
  function observeLog(observer, apply) {
    var previous = logObserver;
    logObserver = observer;
    try { return apply(); }
    finally { logObserver = previous; }
  }

  // Offline replays can observe a single official action without adding fields
  // to snapshots or changing the log used by the client.
  function observeCombat(observer, apply) {
    var previous = combatObserver;
    combatObserver = observer;
    try { return apply(); }
    finally { combatObserver = previous; }
  }

  function combatEvent(s, kind, victim, amount, source, fort, from) {
    combatObserver({
      kind: kind, turn: s.turn, victim: victim.id, tile: victim.tile,
      checkpoint: victim.lastCheckpoint || s.map.start, lap: victim.laps, hp: victim.hp,
      amount: amount, source: source, fortressId: fort && fort.id, plotId: fort && fort.plotId,
      from: from
    });
  }

  // Shovel tuning that is fixed by design (NOT per-game configurable):
  var SHOVEL_MAX_LEVEL = 5;          // 5 upgrades
  var SHOVEL_REFUND_PER_LEVEL = 0.10; // +10% refund each, max 50%

  // Deep-clone only the mutable state; the map graph (map/distToStart/rev) is
  // immutable during play, so we keep it by reference for speed and stable identity.
  function clone(s, simulationOptions) {
    if (s.simulatedKnockouts) return cloneSimulation(s, simulationOptions);
    var map = s.map, dist = s.distToStart, rev = s.rev;
    s.map = null; s.distToStart = null; s.rev = null;
    var c = JSON.parse(JSON.stringify(s));
    s.map = map; s.distToStart = dist; s.rev = rev;
    c.map = map; c.distToStart = dist; c.rev = rev;
    return c;
  }
  function cloneSimulation(s, options) {
    // The planner only runs actions on existing boards. Config, graph, tile
    // types, and previously revealed events are read-only during those actions.
    // Actions that only read existing plants can share their records. The array
    // stays separate so building in one branch cannot occupy its siblings' plots.
    return Object.assign({}, s, {
      players: s.players.map(function (player, seat) {
        if (options?.keepOtherPlayers && seat !== s.current) return player;
        var stock = {};
        Object.keys(player.shopStock || {}).forEach(function (id) { stock[id] = Object.assign({}, player.shopStock[id]); });
        return Object.assign({}, player, {
          items: Object.assign({}, player.items), recharge: Object.assign({}, player.recharge),
          cpVisited: Object.assign({}, player.cpVisited), shopStock: stock,
          effects: player.effects.map(function (effect) { return Object.assign({}, effect); })
        });
      }),
      fortresses: options?.keepFortressRecords ? s.fortresses.slice() :
        s.fortresses.map(function (fort) { return { ...fort }; }),
      mines: s.mines.map(function (mine) { return Object.assign({}, mine); }),
      ...(s.campaign ? {campaign: Object.assign({}, s.campaign, {
        upkeepTurns: Object.assign({}, s.campaign.upkeepTurns),
        ownedUpkeepTicks: Object.assign({}, s.campaign.ownedUpkeepTicks)
      })} : {}),
      pending: s.pending && Object.assign({}, s.pending),
      simulatedKnockouts: Object.assign({}, s.simulatedKnockouts), log: []
    });
  }
  function fortDef(id) { return fortressDefinitions.get(id) || null; }
  function itemDef(id) { return itemDefinitions.get(id) || null; }

  // Plant count shrinks after shovels, rockets and explosions. A saved sequence keeps
  // replacement plants distinct even when several builds happen during the same turn.
  function allocateFortressId(s) {
    var sequence = Number.isSafeInteger(s.nextFortressId) && s.nextFortressId >= 0 ? s.nextFortressId : 0;
    s.fortresses.forEach(function (fort) {
      var match = /^f(\d+)_\d+$/.exec(fort.id);
      var serial = match && Number(match[1]);
      if (Number.isSafeInteger(serial)) sequence = Math.max(sequence, serial + 1);
    });
    s.nextFortressId = sequence + 1;
    return 'f' + sequence + '_' + s.turn;
  }

  // Repair ambiguous legacy snapshots before clients receive their next target list.
  // Unique old IDs and snapshots without duplicates remain unchanged.
  function normalizeFortressIds(s0) {
    var seen = new Set();
    var ambiguous = s0.fortresses.some(function (fort) {
      if (seen.has(fort.id)) return true;
      seen.add(fort.id); return false;
    });
    if (!ambiguous) return s0;
    var s = clone(s0);
    seen.clear();
    s.fortresses.forEach(function (fort) {
      if (seen.has(fort.id)) fort.id = allocateFortressId(s);
      seen.add(fort.id);
    });
    return s;
  }

  // ---------- deterministic RNG (seeded, lives IN state) ----------
  // Every random draw runs through this so a game is fully reproducible from its seed: two
  // engines fed the same seed + same actions reach the same state. That is the prerequisite
  // for an authoritative online server (RNG on the server only) and for replay/testing.
  // `s.rng` is a 32-bit integer advanced in place; since actions clone→mutate→return, the
  // advanced value travels with the new state — no globals, still pure.
  function seedRng(s, seed) {
    var n = (seed === undefined || seed === null) ? (Date.now() ^ Math.floor(Math.random() * 0x7fffffff)) : seed;
    s.rng = (n >>> 0) || 0x9e3779b9;   // never seed to 0
  }
  function rand(s) {                    // mulberry32 → float in [0,1)
    s.rng = (s.rng + 0x6D2B79F5) >>> 0;
    var t = s.rng;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  function randInt(s, n) { return Math.floor(rand(s) * n); }

  function pickWeighted(s, list, wKey) {
    var total = 0, i; for (i = 0; i < list.length; i++) total += list[i][wKey];
    var r = rand(s) * total;
    for (i = 0; i < list.length; i++) { r -= list[i][wKey]; if (r <= 0) return list[i]; }
    return list[list.length - 1];
  }
  // Two-stage draw for the tiered GIFTS/DEBUFFS tables: pick a family by
  // `family_w`, then a tier within it by `w`. Returns the chosen tier
  // ({text, fx}) so callers keep using tier.text / tier.fx unchanged.
  function drawTiered(s, families) {
    var fam = pickWeighted(s, families, 'family_w');
    return pickWeighted(s, fam.tiers, 'w');
  }
  // logSeq is a monotonic id (the UI keys its toast off it); the log itself is capped
  // so a long game never grows the state we clone on every action.
  var LOG_CAP = 200;
  function log(s, text, kind) {
    if (s.simulatedKnockouts) return;
    s.logSeq = (s.logSeq || 0) + 1;
    s.log.push({ text: text, kind: kind || 'info', seq: s.logSeq });
    if (logObserver) logObserver(s.log[s.log.length - 1]);
    if (s.log.length > LOG_CAP) s.log.splice(0, s.log.length - LOG_CAP);
  }
  function cur(s) { return s.players[s.current]; }
  function player(s, id) { return s.players[id]; }
  // Two players are teammates only in 2v2 (never in race/survival). Used to gate friendly fire.
  function sameTeam(s, a, b) { return !!(a && b && (s.campaign ? a.campaignSide != null && a.campaignSide === b.campaignSide : s.gameMode === '2v2' && a.team != null && a.team === b.team)); }
  function areAllies(s, a, b) { if(typeof a==='number')a=s.players[a];if(typeof b==='number')b=s.players[b];return !!(a&&b&&(a.id===b.id||sameTeam(s,a,b))); }
  function targetable(p) { return !!p && p.alive !== false && !p.petrified; }
  // Two fortress owners are on the SAME SIDE: the same player always, or teammates in 2v2. This
  // is what buffs (Torchwood) and shields (Wall-nut) key off, so a teammate's plant helps yours.
  function sameSide(s, a, b) { return a === b || sameTeam(s, s.players[a], s.players[b]); }
  // Central win declaration. In 2v2 the finisher's TEAM wins (winnerTeam drives the overlay);
  // in race/survival winnerTeam stays null. Idempotent — the first winner sticks.
  function declareWinner(s, p) {
    if (s.winner !== null) return;
    s.winner = p.id;
    s.winnerTeam = (s.gameMode === '2v2') ? p.team : null;
    s.phase = 'gameover';
  }
  // Has player p met the lap goal? Survival has no lap goal — you win by outlasting everyone.
  function checkLapWin(s, p) { return s.gameMode !== 'survival' && p.laps >= s.targetLaps; }
  // Winner label for logs: the team in 2v2, otherwise the player.
  function winLogName(s, p) { return (s.gameMode === '2v2' && p.team != null) ? ('Team ' + (p.team === 0 ? 'A' : 'B')) : p.name; }
  var tileIndexes = new WeakMap();
  function tilesIndex(map) {
    var index = tileIndexes.get(map);
    if (!index) {
      index = {};
      map.tiles.forEach(function (tile) { index[tile.id] = tile; });
      tileIndexes.set(map, index);
    }
    return index;
  }

  // ---------- effects ----------
  function addEffect(s, p, effect, turns, power) {
    if(p.petrified)return;
    var def = D.EFFECTS[effect] || {};
    for (var i = 0; i < p.effects.length; i++) {
      if (p.effects[i].effect === effect) {
        var e = p.effects[i];
        if (def.stack === 'extend') {
          // magnitude effect: stacks EXTEND duration (turns add up, no cap) while per-tick power
          // is kept at the strongest value seen — a stack lasts longer but never weakens.
          e.turns += turns; e.power = Math.max(e.power || 0, power || 0);
        } else {
          // control/binary effect: refresh only (longer of the two durations, latest power).
          e.turns = Math.max(e.turns, turns); e.power = power;
        }
        e.appliedTurn = s.turn; return;
      }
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
      if (!sameSide(s, o.owner, f.owner) || o.type !== 'torch' || o.disabledTurns > 0) continue;
      if (Math.max(Math.abs(o.x - f.x), Math.abs(o.y - f.y)) <= 1) return true;
    }
    return false;
  }
  function effRange(s, f) {
    var def = fortDef(f.type), r = def.range;
    if (def.category === 'attack' && adjacentTorch(s, f)) r += fortDef('torch').buff.range;
    var rb = hasEffect(player(s, f.owner), 'rangeboost'); if (rb) r += (rb.power || 1);
    return r;
  }
  function effDamage(s, f) {
    var def = fortDef(f.type), d = def.damage;
    if (def.category === 'attack' && adjacentTorch(s, f)) d *= fortDef('torch').buff.damageMult;
    // Strengthened is a FLAT bonus on anything of ours that actually deals damage, applied
    // after the Torchwood multiplier so "+10" means +10 and not +20 next to a Torchwood.
    if (d > 0) {
      var st = hasEffect(player(s, f.owner), 'strong');
      if (st) d += (st.power || 10);
    }
    return d;
  }

  // ---------- damage / effect application ----------
  // Which fx are HARMFUL (an Aegis Charm blocks these; boons still land).
  function isHarmfulFx(fx) {
    switch (fx.kind) {
      case 'goldtax': case 'goldpct': case 'damage': case 'loseitems': case 'disable': case 'knockback': return true;
      case 'status': return !(D.EFFECTS[fx.effect] && D.EFFECTS[fx.effect].good);
      default: return false; // gold / heal / interest / item / reroll / cleanse / teleport
    }
  }
  // Aegis Charm wards in TWO strengths (see useItem): one charm blocks harmful EFFECTS only
  // (debuffs, theft, knockback) but NOT direct HP damage; a SECOND charm stacked the same turn
  // restores full immunity — damage included. `aegisStacks` counts charms active this ward.
  function aegisWards(p) { return (p.aegisStacks || 0) >= 1; }   // blocks non-damage harm
  function aegisFull(p) { return (p.aegisStacks || 0) >= 2; }    // a stacked pair also blocks damage
  function applyHit(s, victim, damage, fx, sourceText, fort) {
    if(victim.petrified)return;
    if (aegisFull(victim)) { log(s, victim.name + ' is fully warded and ignores ' + sourceText + '.', 'shield'); return; }
    var shield = hasEffect(victim, 'shield');
    if (shield) { removeEffect(victim, 'shield'); log(s, victim.name + '\'s shield blocks ' + sourceText + '.', 'shield'); return; }
    var dmg = damage, vuln = hasEffect(victim, 'vulnerable');
    if (vuln && dmg > 0) dmg += vuln.power;
    if (dmg > 0) {
      victim.hp -= dmg;
      if (combatObserver) combatEvent(s, 'damage', victim, dmg, fort.type, fort);
      log(s, sourceText + ' hits ' + victim.name + ' for ' + dmg + '.', 'hit');
    }
    if (fx) applyFx(s, victim, fx, sourceText, fort);
  }

  // Random support-item drop (shop tile / "item" gift). Rarity scales with price:
  // the draw weight is INVERSELY proportional to cost, so cheap items appear far more
  // often than pricey ones. An item without a price falls back to an average weight.
  function grantRandomItem(s, p) {
    // shopOnly items (the Blind Box) are never handed out — the shop counter is the only
    // place they exist, so every free-item source has to skip them.
    var items = D.SUPPORT_ITEMS.filter(function (it) { return !it.shopOnly; });
    var weights = [], total = 0, i;
    for (i = 0; i < items.length; i++) { var w = items[i].cost > 0 ? 1 / items[i].cost : 0; weights.push(w); total += w; }
    var r = rand(s) * total, it = items[items.length - 1];
    for (i = 0; i < items.length; i++) { r -= weights[i]; if (r <= 0) { it = items[i]; break; } }
    p.items[it.id] = (p.items[it.id] || 0) + 1;
    log(s, p.name + ' receives ' + it.icon + ' ' + it.name + '.', 'gift');
    return it;
  }
  function loseRandomItems(s, p, amount) {
    for (var n = 0; n < amount; n++) {
      var held = [];
      D.SUPPORT_ITEMS.forEach(function (it) { if (p.items[it.id] > 0) held.push(it.id); });
      if (!held.length) break;
      var id = held[randInt(s, held.length)];
      p.items[id] -= 1;
      log(s, p.name + ' loses ' + itemDef(id).icon + ' ' + itemDef(id).name + '.', 'debuff');
    }
  }

  function applyFx(s, p, fx, sourceText, fort) {
    if(p.petrified && fx.kind!=='disable')return;
    // A ward blocks harmful fx — but a single charm lets DIRECT DAMAGE through; only a full
    // (stacked) ward stops damage too.
    if (aegisWards(p) && isHarmfulFx(fx) && (aegisFull(p) || fx.kind !== 'damage')) {
      var what = fx.kind === 'status' ? D.EFFECTS[fx.effect].name : fx.kind;
      log(s, p.name + ' is warded — ' + what + ' is blocked.', 'shield');
      return;
    }
    switch (fx.kind) {
      case 'gold': p.gold += fx.amount; log(s, p.name + ' +' + fx.amount + ' sun.', 'gift'); break;
      case 'goldtax': { var t = Math.min(p.gold, fx.amount); p.gold -= t; log(s, p.name + ' loses ' + t + ' sun.', 'debuff'); break; }
      case 'goldpct': { var gl = Math.floor(p.gold * fx.rate); p.gold -= gl; log(s, p.name + ' loses ' + gl + ' sun to rot.', 'debuff'); break; }
      case 'interest': { var g = Math.floor(p.gold * fx.rate); p.gold += g; log(s, p.name + ' earns ' + g + ' interest.', 'gift'); break; }
      case 'heal': p.hp = Math.min(p.maxHp, p.hp + fx.amount); log(s, p.name + ' heals ' + fx.amount + '.', 'gift'); break;
      case 'damage':
        p.hp -= fx.amount;
        if (combatObserver) combatEvent(s, 'damage', p, fx.amount, sourceText);
        log(s, p.name + ' takes ' + fx.amount + ' damage.', 'hit'); break;
      case 'item': { var ni = fx.count || 1; for (var gii = 0; gii < ni; gii++) grantRandomItem(s, p); break; }
      case 'loseitems': loseRandomItems(s, p, fx.amount); break;
      case 'reroll': p.rerolls += (fx.amount || 1); log(s, p.name + ' gains ' + (fx.amount || 1) + ' reroll' + ((fx.amount || 1) > 1 ? 's' : '') + '.', 'gift'); break;
      case 'cleanse': {
        var amt = fx.amount || 1;
        for (var ci = 0; ci < amt; ci++) {
          var bad = p.effects.filter(function (e) { return !D.EFFECTS[e.effect].good; });
          if (!bad.length) break;
          removeEffect(p, bad[0].effect); log(s, p.name + ' shakes off ' + D.EFFECTS[bad[0].effect].name + '.', 'gift');
        }
        break;
      }
      case 'teleport': walkForward(s, p, fx.amount); log(s, p.name + ' warps ' + fx.amount + ' forward.', 'gift'); break;
      case 'knockback': {
        var from = p.tile, steps = walkBackward(s, p, fx.amount);
        if (combatObserver) combatEvent(s, 'knockback', p, steps, fort ? fort.type : sourceText, fort, from);
        log(s, p.name + ' is knocked back ' + fx.amount + '.', 'debuff'); break;
      }
      case 'disable': { var owned = s.fortresses.filter(function (f) { return f.owner === p.id; }); if (owned.length) { var f = owned[randInt(s, owned.length)]; f.disabledTurns = Math.max(f.disabledTurns, fx.turns); log(s, p.name + '\'s ' + fortDef(f.type).name + ' is jammed.', 'debuff'); } break; }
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
  // Does this map gate laps with checkpoints at all? The whole Warp anti-camp system is built
  // on them, so a map without any can't enforce it.
  function mapHasCheckpoints(s) { return !!s.map.requireCheckpoints && s.map.checkpoints.length > 0; }
  // A player has "passed the last checkpoint" once they hold EVERY checkpoint and only the
  // finish line remains — the final stretch to a lap. Warp (swap) is barred onto such a player
  // so the pack can't camp Warp, wait for the front-runner to reach the home straight, then
  // swap onto them and steal the win. Lap-based modes only; a map that doesn't gate laps with
  // checkpoints has no "last checkpoint" to pass, so the rule doesn't apply there.
  function pastLastCheckpoint(s, pl) {
    return s.gameMode !== 'survival' && mapHasCheckpoints(s) && missingCheckpoints(s, pl).length === 0;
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
  // A player dropped exactly ONTO the START tile by a warp "touches the start line",
  // which completes a lap — unconditionally. Crossing START via warp is its own rule
  // and does NOT depend on checkpoints (a player at 2/3 checkpoints who is warped onto
  // START still finishes the lap). Then a fresh lap begins, and reaching the target wins.
  function creditWarpToStart(s, pl) {
    pl.laps += 1; pl.cpVisited = {}; pl.lastCheckpoint = s.map.start;
    log(s, pl.name + ' is warped onto the start line, completing lap ' + pl.laps + '!', 'lap');
    if (checkLapWin(s, pl) && s.winner === null) {
      declareWinner(s, pl);
      log(s, '🏆 ' + winLogName(s, pl) + ' wins the Garden Gauntlet!', 'lap');
    }
  }
  // A forward teleport (gift / meta event) still CROSSES the start line, so it completes a
  // lap exactly like a warp that lands on it — same rule as creditWarpToStart, independent
  // of checkpoints. enterTile is called with normal=false so it only banks checkpoints; the
  // lap is credited here instead.
  function walkForward(s, p, steps) {
    for (var i = 0; i < steps; i++) {
      var cand = forwardCandidates(s, p); if (!cand.length) break;
      enterTile(s, p, cand[0], false);
      if (p.tile === s.map.start) creditWarpToStart(s, p);
      if (s.winner !== null) break;                 // the teleport already won it
    }
  }
  function walkBackward(s, p, steps) {
    for (var i = 0; i < steps; i++) {
      // Never shove anyone back across a start line they already crossed: predecessors of
      // START sit at the FAR end of the lap, so wrapping would leave them with the same lap
      // count but a near-complete lap's worth of progress — i.e. a knockback would read as
      // a huge gain in the standings.
      if (p.tile === s.map.start) break;
      var preds = s.rev[p.tile] || [], best = null, bd = Infinity;
      for (var j = 0; j < preds.length; j++) { var d = s.distToStart[preds[j]]; if (d !== undefined && d < bd) { bd = d; best = preds[j]; } }
      if (best === null) { if (!preds.length) break; best = preds[0]; }
      p.tile = best;
    }
    return i;
  }

  // ---------- combat ----------
  // Transfer gold / a random item from the victim to the fortress owner (leech plants).
  function stealFrom(s, owner, victim, steal, src) {
    if (steal.gold) {
      var amt = Math.min(victim.gold, steal.gold);
      if (amt > 0) { victim.gold -= amt; owner.gold += amt; log(s, src + ' siphons ' + amt + ' sun from ' + victim.name + '.', 'debuff'); }
      else log(s, src + ' finds no sun to take from ' + victim.name + '.', 'info');
    }
    if (steal.item) {
      for (var n = 0; n < steal.item; n++) {
        var held = [];
        D.SUPPORT_ITEMS.forEach(function (it) { if (victim.items[it.id] > 0) held.push(it.id); });
        if (!held.length) { if (n === 0) log(s, src + ' finds no items to take from ' + victim.name + '.', 'info'); break; }
        var id = held[randInt(s, held.length)];
        victim.items[id] -= 1; owner.items[id] = (owner.items[id] || 0) + 1;
        log(s, src + ' lifts ' + itemDef(id).icon + ' ' + itemDef(id).name + ' from ' + victim.name + '.', 'debuff');
      }
    }
  }
  // Fires whenever an enemy ENTERS a covered cell — crossing the line is enough,
  // they do not have to end their move there. landOnly plants are the exception:
  // they fire only when the enemy STOPS on a covered cell (isLanding).
  function fireAt(s, victim, isLanding) {
    if(victim.petrified)return;
    var vt = tilesIndex(s.map)[victim.tile], toRemove = [];
    for (var i = 0; i < s.fortresses.length; i++) {
      var f = s.fortresses[i];
      if (f.owner === victim.id || sameTeam(s, s.players[f.owner], victim)) continue; // never fire on yourself or a teammate
      var def = fortDef(f.type);
      if (def.category === 'economy' || def.category === 'buff' || def.category === 'wall' || def.category === 'decoy' || def.category === 'reset' || def.global) continue;
      if (def.landOnly && !isLanding) continue;
      if (f.cooldownLeft > 0 || f.disabledTurns > 0) continue; // includes the arming period
      // A straight shot cannot reach off-axis tiles, even with a range boost.
      if (def.directional && vt.x !== f.x && vt.y !== f.y) continue;
      if (!coversTile(f, vt.x, vt.y, effRange(s, f))) continue;
      var owner = s.players[f.owner], src = def.name + ' (' + owner.name + ')';
      if (def.instakill) {
        log(s, src + ' lunges at ' + victim.name + '!', 'hit');
        applyHit(s, victim, victim.hp, def.fx, src, f); // exactly lethal, but a shield still blocks it
      } else if (def.steal) {
        if (aegisWards(victim)) { log(s, victim.name + ' is warded and loses nothing to ' + src + '.', 'shield'); }
        else { stealFrom(s, owner, victim, def.steal, src); if (def.fx) applyFx(s, victim, def.fx, src, f); }
      } else {
        applyHit(s, victim, effDamage(s, f), def.fx, src, f);
      }
      f.cooldownLeft = def.cooldown;
      if (def.uses) { f.usesLeft -= 1; if (f.usesLeft <= 0) toRemove.push(f.id); }
      if (def.consumable) toRemove.push(f.id);
      if (victim.hp <= 0) break;
    }
    if (toRemove.length) s.fortresses = s.fortresses.filter(function (x) { return toRemove.indexOf(x.id) === -1; });
  }

  // Thyme Warp: rewinds the board for EVERYONE, the owner included. It is deliberately a
  // catch-up tool, not a weapon — whoever is furthest ahead loses the most ground, and
  // everyone comes back to full HP. Laps already banked are untouched.
  function thymeWarp(s, actor) {
    log(s, actor.name + ' plants a Thyme Warp — the whole garden rewinds!', 'reset');
    s.players.forEach(function (pl) {
      if(pl.petrified)return;
      pl.tile = pl.lastCheckpoint || s.map.start;
      pl.hp = pl.maxHp;
      log(s, pl.name + ' is pulled back to their last checkpoint, fully restored.', 'reset');
    });
  }

  function resetIfDead(s, p) {
    if(p.petrified)return false;
    if (p.hp > 0) return false;
    if (combatObserver && p.alive) combatEvent(s, 'wipe', p);
    if (s.simulatedKnockouts && p.alive) {
      s.simulatedKnockouts[p.id] = (s.simulatedKnockouts[p.id] || 0) + 1;
    }
    // Survival: losing all HP eliminates you for good — no respawn, no max-HP growth. Your
    // token stays put and your plants/mines remain on the board as live hazards (owner-keyed
    // firing never needed you alive). Last survivor wins.
    if (s.gameMode === 'survival') {
      if (!p.alive) return true;                 // already out (a later hit in the same event)
      p.alive = false; p.effects = [];
      log(s, '💀 ' + p.name + ' is wiped out and eliminated!', 'reset');
      checkSurvival(s);
      return true;
    }
    // Each wipe permanently raises this player's MAX HP by deathHpBonus (config, default 50).
    // A player who keeps dying at a gauntlet grows tougher until they can push through, so the
    // race can't stall forever on someone stuck in a death loop.
    var bonus = (s.config && typeof s.config.deathHpBonus === 'number') ? s.config.deathHpBonus : 50;
    if (bonus > 0) p.maxHp += bonus;
    p.hp = p.maxHp; p.effects = []; p.tile = p.lastCheckpoint || s.map.start;
    log(s, p.name + ' was wiped out and falls back to a checkpoint' +
      (bonus > 0 ? ' — max HP grows to ' + p.maxHp + '.' : '.'), 'reset');
    return true;
  }

  // Survival end-check: when the field is down to one alive player, they win. A blast that
  // eliminates the last two at once leaves nobody standing — award it to the higher-ranked of
  // the field (furthest along) so the game still resolves.
  function checkSurvival(s) {
    if (s.gameMode !== 'survival' || s.winner !== null) return;
    var alive = s.players.filter(function (x) { return x.alive; });
    if (alive.length === 1) {
      declareWinner(s, alive[0]);
      log(s, '🏆 ' + alive[0].name + ' is the last one standing — victory!', 'lap');
    } else if (alive.length === 0) {
      var top = rankPlayers(s)[0];
      declareWinner(s, top);
      log(s, '🏆 ' + top.name + ' outlasts the field — victory!', 'lap');
    }
  }

  // ---------- mines ----------
  // Hits a nut can still absorb. Older saves (and hand-built test fortresses) have no
  // shieldLeft, so fall back to the def — a nut is always worth at least one hit.
  function shieldLeftOf(f) {
    var d = fortDef(f.type);
    if (!d.protectRadius) return 0;
    return (f.shieldLeft === undefined || f.shieldLeft === null) ? (d.shieldHp || 1) : f.shieldLeft;
  }
  function shieldCovers(w, f) {
    return Math.max(Math.abs(w.x - f.x), Math.abs(w.y - f.y)) <= fortDef(w.type).protectRadius;
  }
  // Find a friendly nut with a hit to spare that can take the one meant for `fort` (a plant
  // inside its 3×3, never the plant itself). `spent` maps nut id -> hits already absorbed
  // this event. The CHEAPEST able nut goes first, so a 50-sun Wall-nut is spent before a
  // Tall-nut that still has work to do.
  function wallnutShield(s, fort, spent) {
    if (fortDef(fort.type).category === 'wall') return null; // a nut can't shield a nut
    var best = null, bestCost = Infinity;
    for (var i = 0; i < s.fortresses.length; i++) {
      var w = s.fortresses[i];
      if (w.id === fort.id || !sameSide(s, w.owner, fort.owner)) continue;
      var wd = fortDef(w.type);
      if (wd.category !== 'wall' || !wd.protectRadius) continue;
      if (shieldLeftOf(w) - ((spent && spent[w.id]) || 0) <= 0) continue;
      if (!shieldCovers(w, fort)) continue;
      if (wd.cost < bestCost) { bestCost = wd.cost; best = w; }
    }
    return best;
  }

  function rocketImpact(s, fort) {
    return wallnutShield(s, fort, null) || fort;
  }

  function previewRocketHit(s, struck) {
    var left = shieldLeftOf(struck) - 1;
    var fortresses = left > 0
      ? s.fortresses.map(function (f) {
        return f.id === struck.id ? Object.assign({}, f, { shieldLeft: left }) : f;
      })
      : s.fortresses.filter(function (f) { return f.id !== struck.id; });
    return Object.assign({}, s, { fortresses: fortresses });
  }

  function detonate(s, mine) {
    var r = mine.radius || 1, idx = tilesIndex(s.map);
    s.boomCount = (s.boomCount || 0) + 1;
    s.lastBoom = { x: mine.x, y: mine.y, r: r, key: s.boomCount };
    log(s, '💥 A Spore Mine detonates!', 'boom');
    var mineOwner = mine.owner != null ? s.players[mine.owner] : null;
    s.players.forEach(function (pl) {
      if(pl.petrified)return;
      if (mineOwner && sameTeam(s, mineOwner, pl)) return;   // 2v2: your own mine spares your team
      var t = idx[pl.tile];
      if (t && Math.max(Math.abs(t.x - mine.x), Math.abs(t.y - mine.y)) <= r) {
        if (aegisFull(pl)) { log(s, pl.name + ' is fully warded from the blast.', 'shield'); return; }
        pl.hp -= mine.damage;
        if (combatObserver) combatEvent(s, 'damage', pl, mine.damage, 'mine');
        log(s, pl.name + ' is caught in the blast (-' + mine.damage + ').', 'hit'); resetIfDead(s, pl);
      }
    });
    detonateFortresses(s, mine, r);
  }

  function detonateFortresses(s, mine, r) {
    // Fortress destruction, resolved in three passes: AREA nuts (Tall-nut) first, since one
    // hit of theirs saves their whole 3×3 at once; then per-plant nuts (Wall-nut) for what
    // is left; then whatever nobody covered. Nuts pay their hits at the end and only fall
    // once they run out.
    var inBlast = s.fortresses.filter(function (f) { return Math.max(Math.abs(f.x - mine.x), Math.abs(f.y - mine.y)) <= r; });
    var spent = {}, saved = {}, toRemove = [];

    // 1. area shields — one hit covers every friendly plant in range, the nut included
    s.fortresses.forEach(function (w) {
      var wd = fortDef(w.type);
      if (wd.category !== 'wall' || !wd.protectRadius || !wd.shieldAll) return;
      if (shieldLeftOf(w) <= 0) return;
      var saves = inBlast.filter(function (f) { return sameSide(s, f.owner, w.owner) && shieldCovers(w, f); });
      if (!saves.length) return;                      // nothing of theirs in the blast
      spent[w.id] = 1;
      saves.forEach(function (f) { saved[f.id] = true; });
      log(s, s.players[w.owner].name + '\'s ' + wd.name + ' takes the whole blast, shielding ' +
        saves.length + ' plant' + (saves.length > 1 ? 's' : '') + '.', 'shield');
    });

    // 2. per-plant shields for anything the area nuts did not cover
    inBlast.forEach(function (f) {
      if (saved[f.id] || fortDef(f.type).category === 'wall') return; // nuts handled below
      var w = wallnutShield(s, f, spent);
      if (w) {
        spent[w.id] = (spent[w.id] || 0) + 1;
        log(s, s.players[w.owner].name + '\'s ' + fortDef(w.type).name + ' shields their ' + fortDef(f.type).name + ' from the blast.', 'shield');
      } else { toRemove.push(f.id); log(s, s.players[f.owner].name + '\'s ' + fortDef(f.type).name + ' is blown up.', 'boom'); }
    });

    // 3. nuts in the blast that neither acted nor were shielded
    inBlast.forEach(function (f) {
      if (fortDef(f.type).category !== 'wall' || saved[f.id] || spent[f.id]) return;
      if (toRemove.indexOf(f.id) === -1) {
        toRemove.push(f.id); log(s, s.players[f.owner].name + '\'s ' + fortDef(f.type).name + ' is blown up.', 'boom');
      }
    });

    // 4. charge the nuts that worked; they fall only when they run out
    Object.keys(spent).forEach(function (id) {
      var w = s.fortresses.filter(function (x) { return x.id === id; })[0];
      if (!w) return;
      var left = shieldLeftOf(w) - spent[id];
      if (left > 0) { w.shieldLeft = left; }
      else if (toRemove.indexOf(id) === -1) {
        toRemove.push(id); log(s, s.players[w.owner].name + '\'s ' + fortDef(w.type).name + ' is spent.', 'boom');
      }
    });
    s.fortresses = s.fortresses.filter(function (f) { return toRemove.indexOf(f.id) === -1; });
  }

  // The fuse gives players time to move. Preview only the plants in the blast
  // on the current board, using the same shield rules as the resolution.
  function previewMineImpact(s, mine) {
    var r = mine.radius || 1;
    var nearby = s.fortresses.filter(function (f) {
      var def = fortDef(f.type);
      // An area shield can protect plants while standing outside the blast.
      return Math.max(Math.abs(f.x - mine.x), Math.abs(f.y - mine.y)) <= r + (def.protectRadius || 0);
    });
    var preview = Object.assign({}, s, {
      fortresses: nearby.map(function (f) { return Object.assign({}, f); }),
      simulatedKnockouts: {}
    });
    detonateFortresses(preview, mine, r);
    var remaining = new Map(preview.fortresses.map(function (f) { return [f.id, f]; }));
    return {
      removed: nearby.filter(function (f) { return !remaining.has(f.id); }),
      shieldSpent: nearby.filter(function (f) {
        return remaining.has(f.id) && shieldLeftOf(remaining.get(f.id)) < shieldLeftOf(f);
      })
    };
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

  // Assign a kind (gift/debuff/…) to every non-special path tile.
  //   'random'   — each tile drawn independently by weight (counts drift per map).
  //   'balanced' — exact proportional counts via the largest-remainder method,
  //                then shuffled onto the tiles, so every map matches the weights.
  function assignTileTypes(s, map, cfg) {
    var weights = cfg.tileWeights || {};
    var normal = [];
    map.tiles.forEach(function (t) {
      if (t.kind === 'start' || t.kind === 'checkpoint') { s.tileType[t.id] = t.kind; return; }
      normal.push(t);
    });
    // kinds with a positive weight, in the canonical TILE_KINDS order
    var wlist = D.TILE_KINDS.map(function (k) { return { kind: k.kind, weight: weights[k.kind] != null ? weights[k.kind] : 0 }; })
      .filter(function (x) { return x.weight > 0; });
    if (!wlist.length) { normal.forEach(function (t) { s.tileType[t.id] = 'blank'; }); return; }

    if (cfg.tileMix === 'random') {
      normal.forEach(function (t) { s.tileType[t.id] = pickWeighted(s, wlist, 'weight').kind; });
      return;
    }

    // balanced: integer quota per kind summing exactly to N (largest remainder)
    var N = normal.length, totalW = 0; wlist.forEach(function (x) { totalW += x.weight; });
    var quota = wlist.map(function (x) { var ideal = N * x.weight / totalW; var base = Math.floor(ideal); return { kind: x.kind, base: base, frac: ideal - base }; });
    var used = 0; quota.forEach(function (x) { used += x.base; });
    var leftover = N - used;
    // hand the remaining slots to the largest fractional remainders (mutates the same objects)
    quota.slice().sort(function (a, b) { return b.frac - a.frac; }).forEach(function (x) { if (leftover > 0) { x.base += 1; leftover -= 1; } });
    var bag = [];
    quota.forEach(function (x) { for (var i = 0; i < x.base; i++) bag.push(x.kind); });
    for (var i = bag.length - 1; i > 0; i--) { var j = randInt(s, i + 1); var tmp = bag[i]; bag[i] = bag[j]; bag[j] = tmp; }
    normal.forEach(function (t, k) { s.tileType[t.id] = bag[k]; });
  }

  // =====================================================================
  //  PUBLIC API
  // =====================================================================
  // overrides: partial CONFIG the host/setup screen chose for THIS game. It is merged
  // over D.CONFIG (the defaults) and stored on the state, so every game/room is self-contained.
  function createGame(mapId, playerConfigs, targetLaps, overrides, mapSnapshot) {
    var map = mapSnapshot ? JSON.parse(JSON.stringify(mapSnapshot)) : clone(D.MAPS[mapId]);
    var cfg = Object.assign({}, D.CONFIG, overrides || {});
    var s = {
      mapId: mapId, map: map, distToStart: bfsFromStart(map), rev: reverseAdj(map),
      config: cfg, aiLevelVersion: D.AI_LEVEL_VERSION,
      targetLaps: targetLaps || cfg.defaultTargetLaps,
      players: [], fortresses: [], nextFortressId: 0, mines: [], tileType: {},
      gameMode: cfg.gameMode || 'race',
      current: 0, turn: 1, phase: 'roll', dice: null, pending: null,
      log: [], logSeq: 0, winner: null, winnerTeam: null, lastBoom: null, boomCount: 0,
      lastEvent: null, eventSeq: 0, rng: 0
    };
    // Seed the RNG before ANY draw (tile-type assignment below is the first). A `seed` in the
    // overrides makes the whole game reproducible (server/online, replay, tests); offline it
    // is left out, so seedRng picks a fresh random seed for a normal varied game.
    seedRng(s, cfg.seed);
    assignTileTypes(s, map, cfg);
    playerConfigs.forEach(function (pc, i) {
      var profile=pc.kind==='ai'?Profiles.resolve(pc):null;
      if(profile&&!Profiles.supports(profile,s.gameMode))throw Object.assign(Error(profile.name+' is unavailable in '+s.gameMode),{code:'profile_mode'});
      s.players.push({
        ...(profile?{profileId:profile.id,profileVersion:profile.version}:{}),
        id: i, name: pc.name, color: pc.color, accent: pc.accent, avatar: pc.avatar,
        kind: pc.kind === 'ai' ? 'ai' : 'human', aiLevel: profile ? profile.baseLevel : D.normalizeAiLevel(pc.aiLevel, 'easy'),
        // 2v2 pairs turn positions 1+4 vs 2+3, i.e. ids {0,3} = Team A, {1,2} = Team B, so
        // neither team takes both early turns. team is null outside 2v2. alive drives survival.
        team: (s.gameMode === '2v2') ? ((i === 0 || i === 3) ? 0 : 1) : null, alive: true,
        tile: map.start, hp: cfg.maxHp, maxHp: cfg.maxHp,
        gold: cfg.startGold, laps: 0, rerolls: cfg.startRerolls || 0, effects: [],
        items: JSON.parse(JSON.stringify(cfg.startItems || {})),
        // startRecharge: plants nobody may open the game with start already on the clock
        usedItemThisTurn: false, recharge: startingRecharge(), aegisStacks: 0,
        shovelOwned: false, shovelLevel: 0, shopOwned: false, shopStock: {},
        cpVisited: {}, lastCheckpoint: map.start
      });
    });
    var goalText = s.gameMode === 'survival' ? 'Last plant standing wins — no respawns!'
      : (s.gameMode === '2v2' && s.players.length === 4) ? 'Teams: 🅰 ' + s.players[0].name + ' + ' + s.players[3].name + ' vs 🅱 ' + s.players[1].name + ' + ' + s.players[2].name + '. First team to ' + s.targetLaps + ' laps wins.'
      : 'First to ' + s.targetLaps + ' laps wins.';
    log(s, 'Garden Gauntlet begins on ' + map.name + '! ' + goalText, 'lap');
    log(s, s.players[0].name + '\'s turn — roll to move.', 'info');
    return s;
  }

  function passiveIncome(s, p) {
    if (typeof p === 'number') p = s.players[p];
    return p && p.passiveIncome !== undefined ? p.passiveIncome : (s.config.passiveIncome || 0);
  }
  function adjustedIncome(p, income) { return Math.floor(income*(p.campaignRules?.incomeMultiplier??1)); }
  function incomeOf(s,p,next) {
    if(typeof p==='number')p=s.players[p];
    var income=passiveIncome(s,p);
    s.fortresses.forEach(function(f){if(f.owner===p.id && (f.disabledTurns||0)<=(next?1:0))income+=fortDef(f.type).income||0;});
    return adjustedIncome(p,income);
  }
  function shopUnlockBlock(s) { var p=cur(s);return skipsTurn(s)||p.campaignRules?.bans.shopUnlock?'challenge':p.shopOwned?'owned':p.gold<s.config.shopUnlockCost?'sun':null; }
  function setParticipation(s0,id,petrified) {
    if(!s0.campaign || !s0.players[id] || s0.players[id].kind!=='human')return s0;
    var old=s0.players[id];if(!!old.petrified===!!petrified)return s0;
    var s=clone(s0),p=s.players[id];p.petrified=!!petrified;
    if(!petrified && s.current===id)p.resumeAfterTurn=s.turn;
    if(petrified && s.current===id){s.pending=null;s.dice=null;s.chosenRoll=false;s.phase='action';}
    log(s,p.name+(petrified?' is petrified; their plants remain active.':' returns; control resumes on their next turn.'),'info');
    return s;
  }
  function skipsTurn(s) { var p=cur(s);return !!(p.petrified || p.resumeAfterTurn===s.turn); }
  function runUpkeep(s0) {
    if(s0.campaign && s0.campaign.upkeepTurns[s0.current]===s0.turn)return s0;
    var s = clone(s0), p = cur(s);
    if(s.campaign){s.campaign.upkeepTurns[p.id]=s.turn;s.campaign.ownedUpkeepTicks[p.id]=(s.campaign.ownedUpkeepTicks[p.id]||0)+1;}
    p.usedItemThisTurn = false; p.aegisStacks = 0;   // fresh turn: slot open, any lingering ward cleared
    // Baseline income every round, independent of any fortress — a safety net so a player
    // stripped of their economy can still rebuild. Configurable (0 disables).
    var passive = passiveIncome(s, p);
    var income = Math.max(0, passive);
    Object.keys(p.recharge).forEach(function (k) {
      p.recharge[k] -= 1;
      if (p.recharge[k] <= 0) delete p.recharge[k];
    });
    var withered = [];
    s.fortresses.forEach(function (f) {
      if (f.owner !== p.id) return;
      if (f.cooldownLeft > 0) f.cooldownLeft -= 1;
      if (f.disabledTurns > 0) f.disabledTurns -= 1;
      var def = fortDef(f.type);
      if (def.income && f.disabledTurns <= 0) income += def.income;
      // lifespan plants (Puff-shroom) wither after a set number of the owner's rounds
      if (def.lifespan) { f.lifeLeft -= 1; if (f.lifeLeft <= 0) withered.push(f.id); }
    });
    p.gold += adjustedIncome(p, income);
    if (withered.length) {
      s.fortresses = s.fortresses.filter(function (f) {
        if (withered.indexOf(f.id) === -1) return true;
        log(s, p.name + '\'s ' + fortDef(f.type).name + ' withers away.', 'build'); return false;
      });
    }
    var pois = hasEffect(p, 'poison');
    if (pois && !p.petrified && !aegisFull(p)) {
      p.hp -= pois.power;
      if (combatObserver) combatEvent(s, 'damage', p, pois.power, 'poison');
      log(s, p.name + ' suffers ' + pois.power + ' poison.', 'debuff'); resetIfDead(s, p);
    }
    var rgn = hasEffect(p, 'regen');
    if (rgn && !p.petrified && p.hp > 0 && p.hp < p.maxHp) { var h = Math.min(rgn.power, p.maxHp - p.hp); p.hp += h; log(s, p.name + ' regrows ' + h + ' HP.', 'gift'); }
    tickShopStock(s, p); // the player's own shop shelves refill on their own rounds
    tickMines(s, p.id); // owner's mines count down one round at their upkeep
    s.phase = 'roll';
    return s;
  }

  function rollDice(s0, forced) {
    if(skipsTurn(s0))return s0;
    var s = clone(s0, CURRENT_PLAYER_ONLY);
    s.dice = forced || (1 + randInt(s, 6));
    s.chosenRoll = false;   // an actual throw, not a Calculated Gamble
    log(s, cur(s).name + ' rolls a ' + s.dice + '.', 'roll');
    s.phase = 'rolled';
    return s;
  }
  function useReroll(s0) {
    if(skipsTurn(s0))return s0;
    var s = clone(s0, CURRENT_PLAYER_ONLY), p = cur(s);
    if (p.rerolls <= 0 || s.phase !== 'rolled') return s0;
    if (s.chosenRoll) return s0;   // a Calculated Gamble was deliberately named, not rolled
    p.rerolls -= 1; s.dice = 1 + randInt(s, 6);
    log(s, p.name + ' rerolls — a ' + s.dice + '.', 'info');
    return s;
  }
  function commitMove(s0) {
    if(skipsTurn(s0))return s0;
    var s = clone(s0, CURRENT_PLAYER_ONLY), p = cur(s), steps = Math.max(0,s.dice+(p.campaignRules?.diceStepsOffset||0));
    var extra = hasEffect(p, 'extramove'); if (extra) steps += extra.power;
    var hst = hasEffect(p, 'haste'); if (hst) steps += hst.power; // lasts several turns, stacks with extramove
    if (aegisWards(p)) { /* warded: immune to movement effects (slow/root) this move */ }
    else if (hasEffect(p, 'root')) { steps = 0; log(s, p.name + ' is rooted and cannot move.', 'debuff'); }
    else {
      // slow DIVIDES speed by `power` (default 2), rounded up, min 1 — not a hard cap.
      var slow = hasEffect(p, 'slow');
      if (slow) {
        var slowed = steps > 0 ? Math.max(1, Math.ceil(steps / (slow.power || 2))) : 0;
        if (slowed < steps) { steps = slowed; log(s, p.name + ' is slowed to ' + steps + '.', 'debuff'); }
      }
    }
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
    if(skipsTurn(s0))return s0;
    var s = clone(s0), p = cur(s);
    if (!s.pending || s.pending.stepsLeft <= 0) return finishMove(s);
    var cand = forwardCandidates(s, p), nextId;
    if (cand.length === 0) return finishMove(s);
    else if (cand.length === 1) nextId = cand[0];
    else if (chosenTileId && cand.indexOf(chosenTileId) !== -1) nextId = chosenTileId;
    else if (hasEffect(p, 'detour')) {
      nextId = cand[randInt(s, cand.length)];
      // `power` is how many forks it forces; spend one and drop the effect once they run out.
      var dt = hasEffect(p, 'detour');
      dt.power = (dt.power || 1) - 1;
      if (dt.power <= 0) removeEffect(p, 'detour');
      log(s, p.name + ' is forced onto a detour' + (dt.power > 0 ? ' (' + dt.power + ' more)' : '') + '.', 'debuff');
    }
    else { s.phase = 'fork'; s.pending.forkOptions = cand; return s; }
    s.pending.forkOptions = null;
    enterTile(s, p, nextId);
    s.pending.stepsLeft -= 1;
    // "landing" = this is the tile the player stops on (last step, or a dead end).
    var isLanding = s.pending.stepsLeft <= 0 || forwardCandidates(s, p).length === 0;
    fireAt(s, p, isLanding);
    if (resetIfDead(s, p)) return finishMove(s);
    if (checkLapWin(s, p)) return finishMove(s);
    if (s.pending.stepsLeft <= 0) return finishMove(s);
    s.phase = 'move';
    return s;
  }

  function finishMove(s) {
    var p = cur(s); s.pending = null;
    if (s._moved && p.hp > 0 && s.winner === null && !checkLapWin(s, p)) resolveTileEvent(s, p);
    // The tile event itself can end the game (a teleport across START, or a meta event that
    // pushes someone over the line) — respect that instead of falling through to 'action'.
    if (s.winner !== null) { s.phase = 'gameover'; return s; }
    if (checkLapWin(s, p)) { declareWinner(s, p); log(s, '🏆 ' + winLogName(s, p) + ' wins the Garden Gauntlet!', 'lap'); return s; }
    // Survival: a player wiped out during their OWN move is eliminated — there is no action
    // phase for them, so hand the turn straight to the next survivor.
    if (s.gameMode === 'survival' && !p.alive) return endTurn(s);
    s.phase = 'action';
    // An Aegis Charm protects until the CURRENT player's next move ends — which is this
    // finishMove. Aegis is used before rolling, so its ward always covers exactly this turn's
    // move and fades here (a stacked pair fades together).
    if (p.aegisStacks) { p.aegisStacks = 0; log(s, p.name + '\'s Aegis Charm fades.', 'shield'); }
    return s;
  }

  // Is an fx a boon (for reveal colouring)? Best-effort classification.
  function fxIsGood(fx) {
    switch (fx.kind) {
      case 'gold': case 'heal': case 'interest': case 'item': case 'reroll': case 'cleanse': return true;
      case 'goldtax': case 'goldpct': case 'damage': case 'loseitems': case 'disable': return false;
      case 'status': return !!(D.EFFECTS[fx.effect] && D.EFFECTS[fx.effect].good);
      default: return true;
    }
  }
  // Standings: laps → progress within the current lap → gold.
  //   `distToStart[tile]` is the number of FORWARD steps from START to that tile
  //   (well-defined because every fork's branches are equal length), so a larger
  //   value = further along this lap. rank[0] = leader, rank[last] = trailing.
  function rankPlayers(s) {
    function prog(p) { var d = s.distToStart[p.tile]; return d === undefined ? 0 : d; }
    return s.players.slice().sort(function (a, b) {
      return (b.laps - a.laps) || (prog(b) - prog(a)) || (b.gold - a.gold);
    });
  }
  // Which players a META event hits, by its scope.
  function metaTargets(s, p, scope) {
    if (scope === 'others') return s.players.filter(function (x) { return x.id !== p.id; });
    if (scope === 'lowest') { var r = rankPlayers(s); return [r[r.length - 1]]; }
    if (scope === 'leader') { var r2 = rankPlayers(s); return [r2[0]]; }
    if (scope === 'random1') return [s.players[randInt(s, s.players.length)]];
    return s.players.slice(); // 'all'
  }

  // Cursed players get HALF value from a gift's numeric payoff (gold / heal / interest).
  // Returns a halved CLONE (data.js fx objects are shared, never mutate them).
  function curseFx(fx) {
    if (fx.kind === 'gold' || fx.kind === 'heal') { var c = Object.assign({}, fx); c.amount = Math.max(1, Math.floor(fx.amount / 2)); return c; }
    if (fx.kind === 'interest') { var c2 = Object.assign({}, fx); c2.rate = fx.rate / 2; return c2; }
    return fx;
  }
  function resolveTileEvent(s, p) {
    var kind = s.tileType[p.tile];
    var lines = [];
    if (kind === 'gift' || kind === 'mixed') {
      var draws = hasEffect(p, 'lucky') ? 2 : 1; // Lucky = draw the gift table twice
      for (var gi = 0; gi < draws; gi++) {
        var g = drawTiered(s, D.GIFTS);
        var fx = hasEffect(p, 'curse') ? curseFx(g.fx) : g.fx;
        var txt = (draws > 1 ? '🍀 ' : '🎁 ') + g.text + (fx !== g.fx ? ' (cursed — halved)' : '') + '.';
        log(s, txt, 'gift'); applyFx(s, p, fx, 'gift'); lines.push({ good: true, text: g.text });
      }
    }
    if (kind === 'debuff' || kind === 'mixed') {
      var hdraws = hasEffect(p, 'unlucky') ? 2 : 1;  // Unlucky = draw the hazard table twice
      for (var di = 0; di < hdraws; di++) {
        var d = drawTiered(s, D.DEBUFFS);
        log(s, (hdraws > 1 ? '🐈‍⬛ ' : '☣️ ') + d.text + '.', 'debuff');
        applyFx(s, p, d.fx, 'hazard'); resetIfDead(s, p);
        lines.push({ good: false, text: d.text });
      }
    }
    if (kind === 'shop') {
      // The merchant hands out 1 item, plus one extra for every lap the WHOLE field has
      // finished: count = 1 + min(laps) across all players. So once everyone has banked a
      // lap, the shop starts giving 2, and so on.
      var minLaps = s.players.reduce(function (m, pl) { return Math.min(m, pl.laps); }, Infinity);
      if (!isFinite(minLaps)) minLaps = 0;
      var shopN = 1 + Math.max(0, minLaps);
      log(s, '🛒 A wandering merchant supplies you' + (shopN > 1 ? ' (' + shopN + ' items)' : '') + '.', 'gift');
      for (var si = 0; si < shopN; si++) { var it = grantRandomItem(s, p); lines.push({ good: true, text: 'Merchant: ' + it.icon + ' ' + it.name }); }
    }
    if (kind === 'meta') {
      var fam = pickWeighted(s, D.META_EVENTS, 'family_w');
      var mt = pickWeighted(s, fam.tiers, 'w');
      var targets = metaTargets(s, p, fam.scope);
      log(s, '🌐 ' + mt.text + '.', 'meta');
      targets.forEach(function (tp) { applyFx(s, tp, mt.fx, fam.name); resetIfDead(s, tp); });
      lines.push({ good: fxIsGood(mt.fx), text: mt.text, icon: '🌐 ' });
    }
    if (lines.length) { s.eventSeq = (s.eventSeq || 0) + 1; s.lastEvent = { key: s.eventSeq, kind: kind, playerId: p.id, lines: lines }; }
  }

  // Price of a plant for a player right now: base + costPerOwned per one already
  // owned (sniper scaling), then any discount.
  function fortressCost(s, playerId, typeId) {
    var def = fortDef(typeId);
    var cost = player(s,playerId).campaignRules?.plantCostOverrides?.[typeId] ?? def.cost;
    if (def.costPerOwned) {
      var owned = s.fortresses.filter(function (f) { return f.owner === playerId && f.type === typeId; }).length;
      cost += def.costPerOwned * owned;
    }
    var disc = hasEffect(player(s, playerId), 'discount');
    if (disc) cost = Math.floor(cost * disc.power);
    return cost;
  }
  function rechargeLeft(p, typeId) { return p.recharge[typeId] || 0; }
  function startingRecharge() {
    var r = {};
    D.FORTRESSES.forEach(function (def) { if (def.startRecharge) r[def.id] = def.startRecharge; });
    return r;
  }

  function plantBuildBlock(s, typeId) {
    var p = cur(s), def = fortDef(typeId);
    if(skipsTurn(s) || p.campaignRules?.bans.plants.includes(typeId))return 'challenge';
    if(!Profiles.allowedPlant(p,typeId))return 'profile';
    if (!def) return 'unknown';
    if (s.gameMode === 'survival' && (def.resetAll || def.instakill)) return 'survival';
    if (hasEffect(p, 'buildlock')) return 'frost';
    if (rechargeLeft(p, typeId) > 0) return 'recharge';
    return p.gold < fortressCost(s, p.id, typeId) ? 'sun' : null;
  }

  function buildFortress(s0, plotId, typeId, facing) {
    if (plantBuildBlock(s0, typeId)) return s0;
    if (s0.fortresses.some(function (f) { return f.plotId === plotId; })) return s0;
    var plot = s0.map.plots.find(function (pl) { return pl.id === plotId; });
    if (!plot) return s0;
    var def = fortDef(typeId);
    var s = clone(s0, def.resetAll ? KEEP_FORTRESS_RECORDS : CURRENT_PLAYER_ONLY), p = cur(s);
    var cost = fortressCost(s, p.id, typeId);
    p.gold -= cost;
    if (hasEffect(p, 'discount')) removeEffect(p, 'discount');
    var recharge=p.campaignRules?.plantRechargeOverrides[typeId] ?? def.recharge;
    if (recharge) p.recharge[typeId] = recharge;
    // resetAll (Thyme Warp) fires on the spot and never becomes a fortress — planting it
    // IS using it, so the plot stays free and nothing is added to the board.
    if (def.resetAll) {
      log(s, p.name + ' plants a ' + def.name + ' for ' + cost + ' sun.', 'build');
      thymeWarp(s, p);
      return s;
    }
    // arm (Potato Mine) reuses cooldownLeft: it can't fire until it counts down to 0.
    s.fortresses.push({ id: allocateFortressId(s), owner: p.id, plotId: plotId, x: plot.x, y: plot.y, type: typeId, facing: facing || 'N', cooldownLeft: def.arm || 0, disabledTurns: 0, usesLeft: def.uses || 0, lifeLeft: def.lifespan || 0, shieldLeft: def.protectRadius ? (def.shieldHp || 1) : 0, paidCost: cost });
    log(s, p.name + ' plants a ' + def.name + (def.directional ? ' facing ' + D.FACINGS[facing || 'N'].label : '') + ' for ' + cost + ' sun' + (def.arm ? ' — arming for ' + def.arm + ' rounds' : '') + '.', 'build');
    return s;
  }

  // ---------- shovel: dig up your own plants for a partial refund ----------
  // These read the per-game config, so pass the state (s). The UI has the game state.
  function shovelUpgradeCost(s, level) { return s.config.shovelUpgradeBase * Math.pow(2, level); }
  function shovelRefundPct(s, p) { return (p.shovelLevel || 0) * SHOVEL_REFUND_PER_LEVEL; }

  function buyShovel(s0) {
    if(skipsTurn(s0))return s0;
    var s = clone(s0), p = cur(s);
    if (p.shovelOwned || p.gold < s.config.shovelCost) return s0;
    p.gold -= s.config.shovelCost; p.shovelOwned = true; p.shovelLevel = 0;
    log(s, p.name + ' buys a 🪏 Shovel for ' + s.config.shovelCost + ' sun.', 'build');
    return s;
  }
  function upgradeShovel(s0) {
    if(skipsTurn(s0))return s0;
    var s = clone(s0), p = cur(s);
    if (!p.shovelOwned || p.shovelLevel >= SHOVEL_MAX_LEVEL) return s0;
    var cost = shovelUpgradeCost(s, p.shovelLevel);
    if (p.gold < cost) return s0;
    p.gold -= cost; p.shovelLevel += 1;
    log(s, p.name + ' upgrades the 🪏 Shovel to Lv ' + p.shovelLevel + ' (refund ' + Math.round(shovelRefundPct(s, p) * 100) + '%).', 'build');
    return s;
  }
  function shovelFortress(s0, fortressId) {
    if(skipsTurn(s0))return s0;
    var s = clone(s0), p = cur(s);
    if (!p.shovelOwned) return s0;
    var f = s.fortresses.filter(function (x) { return x.id === fortressId; })[0];
    if (!f || f.owner !== p.id) return s0;
    var value = (f.paidCost !== undefined) ? f.paidCost : fortDef(f.type).cost;
    var refund = Math.floor(value * shovelRefundPct(s, p));
    s.fortresses = s.fortresses.filter(function (x) { return x.id !== fortressId; });
    p.gold += refund;
    log(s, p.name + ' shovels up a ' + fortDef(f.type).name + ' (refund ' + refund + ' sun).', 'build');
    return s;
  }

  // ---------- item shop: unlock once, then buy support items (limited stock) ----------
  // Stock is PER PLAYER and regenerates on that player's own upkeep, so buying is paced
  // instead of spammable. Invariant: whenever n === stockMax, cd === restockEvery (idle),
  // so a purchase from a full shelf immediately starts a fresh restock timer.
  function shopStockOf(p, itemId) {
    var st = p.shopStock && p.shopStock[itemId];
    return st ? st.n : 0;
  }
  function shopRestockIn(p, itemId) {
    var st = p.shopStock && p.shopStock[itemId];
    var def = itemDef(itemId);
    if (!st || !def || st.n >= def.stockMax) return 0;
    return st.cd;
  }
  function tickShopStock(s, p) {
    if (!p.shopOwned || !p.shopStock) return;
    D.SUPPORT_ITEMS.forEach(function (it) {
      var st = p.shopStock[it.id];
      if (!st || st.n >= it.stockMax) return;
      st.cd -= 1;
      if (st.cd <= 0) {
        st.n += 1; st.cd = it.restockEvery;
        if (st.n >= it.stockMax) log(s, p.name + '\'s shop restocks ' + it.icon + ' ' + it.name + ' (full).', 'build');
      }
    });
  }

  function buyShop(s0) {
    if(shopUnlockBlock(s0))return s0;
    var s = clone(s0, CURRENT_PLAYER_ONLY), p = cur(s);
    if (p.shopOwned || p.gold < s.config.shopUnlockCost) return s0;
    p.gold -= s.config.shopUnlockCost; p.shopOwned = true;
    // shelves start FULL
    p.shopStock = {};
    D.SUPPORT_ITEMS.forEach(function (it) { p.shopStock[it.id] = { n: it.stockMax, cd: it.restockEvery }; });
    log(s, p.name + ' unlocks the 🛍️ Item Shop for ' + s.config.shopUnlockCost + ' sun.', 'build');
    return s;
  }
  function itemBuyBlock(s, itemId) {
    if(skipsTurn(s))return 'challenge';
    var p = cur(s), def = itemDef(itemId);
    if (!p.shopOwned) return 'shop_locked';
    if (!def || def.cost === undefined) return 'unknown';
    if (!(shopStockOf(p, itemId) > 0)) return 'stock';
    return p.gold < def.cost ? 'sun' : null;
  }

  function buyItem(s0, itemId) {
    if (itemBuyBlock(s0, itemId)) return s0;
    var s = clone(s0, CURRENT_PLAYER_ONLY), p = cur(s), def = itemDef(itemId), st = p.shopStock[itemId];
    if (st.n >= def.stockMax) st.cd = def.restockEvery; // leaving a full shelf starts the timer
    st.n -= 1;
    p.gold -= def.cost;
    p.items[itemId] = (p.items[itemId] || 0) + 1;
    log(s, p.name + ' buys ' + def.icon + ' ' + def.name + ' for ' + def.cost + ' sun (' + st.n + '/' + def.stockMax + ' left).', 'build');
    return s;
  }

  function fireSniper(s0, fortressId, targetPlayerId) {
    if(skipsTurn(s0))return s0;
    var s = clone(s0), p = cur(s);
    if (hasEffect(p, 'nosniper')) return s0;
    var f = s.fortresses.filter(function (x) { return x.id === fortressId; })[0];
    if (!f || f.owner !== p.id) return s0;
    var def = fortDef(f.type);
    if (!def.global || f.cooldownLeft > 0 || f.disabledTurns > 0) return s0;
    var target = player(s, targetPlayerId);
    if (!targetable(target) || target.id === p.id || sameTeam(s, p, target)) return s0;
    if (s.gameMode === 'survival' && !target.alive) return s0;              // can't snipe the eliminated
    applyHit(s, target, effDamage(s, f), def.fx, def.name + ' (' + p.name + ')', f);
    resetIfDead(s, target); f.cooldownLeft = def.cooldown;
    return s;
  }

  // Support items split into SPAMMABLE (cheap: any number per turn) and UNSPAMMABLE
  // (pricey: at most one per turn). `usedItemThisTurn` tracks only the unspammable slot.
  function isSpammable(s, def) {
    var thresh = (s.config && s.config.spammableUnder) || 125;
    return (def.cost || 0) < thresh;
  }

  // Can the current player use this item RIGHT NOW? Single source of truth for the phase
  // gates (preRollOnly / postRollOnly), the one-per-turn unspammable slot, and the special
  // Aegis rule (a SECOND Aegis may stack even though the slot is spent — but only onto a
  // first Aegis, never after some other unspammable, and never past two). The UI greys out
  // items with this; useItem enforces it too so an out-of-turn request is a clean no-op.
  function itemUseBlock(s, itemId) {
    if (s.phase === 'move' || s.phase === 'fork' || s.phase === 'gameover') return 'phase';
    var p = cur(s), def = itemDef(itemId);
    if(skipsTurn(s) || p.campaignRules?.bans.itemUse.includes(itemId))return 'challenge';
    if (!def) return 'unknown';
    if (!p.items[itemId] || p.items[itemId] <= 0) return 'not_owned';
    if (itemId === 'swap' && !mapHasCheckpoints(s)) return 'checkpoints';
    if (itemId === 'rocket' && hasEffect(p, 'nosniper')) return 'fog';
    if (def.preRollOnly && s.phase !== 'roll') return 'before_roll';
    if (def.postRollOnly && s.phase === 'roll') return 'after_roll';
    if (isSpammable(s, def)) return null;
    if (itemId === 'aegis') {
      if ((p.aegisStacks || 0) >= 2) return 'aegis_full';
      if (p.aegisStacks > 0) return null;
    }
    return p.usedItemThisTurn ? 'item_spent' : null;
  }

  function canUseItem(s, itemId) { return itemUseBlock(s, itemId) === null; }

  // Use a support item. target shape depends on the item: {playerId} | {fortressId} | {x,y}
  //   | {effect} (Antidote) | {steps} (Calculated Gamble)
  function useItem(s0, itemId, target) {
    return applyItem(s0, itemId, target);
  }

  // Offline planning can enumerate a public outcome without changing the live draw.
  function previewBlindBox(s0, prizeId) {
    if (!s0.simulatedKnockouts || !itemDef('blindbox').odds.some(function (entry) { return entry.id === prizeId && entry.w > 0; })) return s0;
    return applyItem(s0, 'blindbox', null, prizeId);
  }

  function applyItem(s0, itemId, target, prizeId) {
    if (!canUseItem(s0, itemId)) return s0;
    var cloneOptions;
    if (itemId === 'antidote' || itemId === 'blindbox' || itemId === 'gamble' ||
        itemId === 'heal' || itemId === 'aegis' || itemId === 'mine') cloneOptions = CURRENT_PLAYER_ONLY;
    else if (itemId === 'swap') cloneOptions = KEEP_FORTRESS_RECORDS;
    else if (itemId === 'rocket') cloneOptions = KEEP_OTHER_PLAYERS;
    var s = clone(s0, cloneOptions), p = cur(s);
    var def = itemDef(itemId);
    var spammable = isSpammable(s, def);
    var ok = true;
    switch (itemId) {
      case 'antidote': {
        // Cures ONE chosen affliction, not the whole set — picking which one is the
        // decision the item is for. No choice (or a bogus one) is a no-op, never a
        // silently wasted charge.
        var bad = p.effects.filter(function (e) { return !D.EFFECTS[e.effect].good; });
        var wanted = target && target.effect;
        var chosen = wanted && bad.filter(function (e) { return e.effect === wanted; })[0];
        if (!chosen) { ok = false; break; }
        removeEffect(p, chosen.effect);
        log(s, p.name + ' uses Antidote — cures ' + D.EFFECTS[chosen.effect].name + '.', 'gift');
        break;
      }
      case 'blindbox': {
        // Draws from its OWN odds table, not the generic rarity curve — those odds are
        // what make it worth its price on average (see SUPPORT_ITEMS).
        var odds = def.odds || [], tot = 0, k;
        for (k = 0; k < odds.length; k++) tot += odds[k].w;
        if (!tot) { ok = false; break; }
        var roll = rand(s) * tot, won = odds[odds.length - 1];
        for (k = 0; k < odds.length; k++) { roll -= odds[k].w; if (roll <= 0) { won = odds[k]; break; } }
        var prize = itemDef(prizeId || won.id);
        p.items[prize.id] = (p.items[prize.id] || 0) + 1;
        log(s, p.name + ' opens a 🎲 Blind Box — ' + prize.icon + ' ' + prize.name + '!', 'gift');
        break;
      }
      case 'gamble': {
        // Names the next move. Only legal BEFORE rolling; it stands in for the roll, so it
        // moves the turn straight to the 'rolled' phase with the chosen value. `chosenRoll`
        // marks that this die was picked, not thrown (so nobody rerolls it away).
        if (def.preRollOnly && s.phase !== 'roll') { ok = false; break; }
        var n = target && target.steps;
        var lo = def.minSteps || 1, hi = def.maxSteps || 6;
        if (typeof n !== 'number' || n < lo || n > hi || n !== Math.floor(n)) { ok = false; break; }
        s.dice = n; s.phase = 'rolled'; s.chosenRoll = true;
        log(s, p.name + ' plays a Calculated Gamble — sets the move to ' + n + '.', 'gift');
        break;
      }
      case 'heal': p.hp = Math.min(p.maxHp, p.hp + def.heal); log(s, p.name + ' uses First-Aid Berry (+' + def.heal + ' HP).', 'gift'); break;
      case 'aegis':
        p.aegisStacks = (p.aegisStacks || 0) + 1;
        if (p.aegisStacks >= 2) log(s, p.name + ' stacks a second Aegis Charm — fully warded against ALL harm, damage included, until their next move ends.', 'shield');
        else log(s, p.name + ' invokes an Aegis Charm — wards off effects (but not damage) until their next move ends.', 'shield');
        break;
      case 'swap': {
        var other = target && player(s, target.playerId);
        // No swapping with yourself, a teammate (2v2), or an eliminated player (survival).
        if (!targetable(other) || other.id === p.id || sameTeam(s, p, other)) { ok = false; break; }
        // Anti-camp: can't Warp onto someone who has passed the last checkpoint (final stretch).
        if (pastLastCheckpoint(s, other)) { ok = false; break; }
        var start = s.map.start;
        // Decide, BEFORE swapping, who gets dropped ONTO the start tile and thereby
        // completes a lap. A player earns the lap only if they land on START *and*
        // were NOT already standing on START — two players both on START swapping
        // wouldn't actually cross the line, so neither may bank a free lap.
        var pGetsLap = (other.tile === start) && (p.tile !== start);
        var otherGetsLap = (p.tile === start) && (other.tile !== start);
        // Swap the WHOLE track state (position + lap progress) so it stays consistent —
        // otherwise a warped player keeps their old checkpoint progress at a new spot and
        // crossing START would not count a lap. Completed laps (score) are NOT swapped.
        var tmpTile = p.tile; p.tile = other.tile; other.tile = tmpTile;
        var tmpCp = p.cpVisited; p.cpVisited = other.cpVisited; other.cpVisited = tmpCp;
        var tmpLc = p.lastCheckpoint; p.lastCheckpoint = other.lastCheckpoint; other.lastCheckpoint = tmpLc;
        log(s, p.name + ' swaps places with ' + other.name + '!', 'gift');
        // Touching the start line via warp completes a lap immediately (checkpoints do
        // not gate a warp crossing), so the player isn't left needing a full extra lap.
        if (pGetsLap) creditWarpToStart(s, p);
        if (otherGetsLap) creditWarpToStart(s, other);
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
        if (!f || f.owner === p.id || sameTeam(s, p, s.players[f.owner])) { ok = false; break; } // no blowing up a teammate's plant
        // A friendly nut steps in front if one can; otherwise the target eats it itself —
        // which is how a nut aimed at directly survives its first hits.
        var struck = rocketImpact(s, f), shield = struck !== f ? struck : null;
        var left = shieldLeftOf(struck) - 1;
        if (left > 0) {
          struck.shieldLeft = left;
          log(s, s.players[struck.owner].name + '\'s ' + fortDef(struck.type).name + ' holds against ' + p.name +
            '\'s rocket' + (shield ? ', saving their ' + fortDef(f.type).name : '') + ' — ' + left + ' hit left.', 'shield');
        } else {
          s.fortresses = s.fortresses.filter(function (x) { return x.id !== struck.id; });
          if (shield) log(s, s.players[f.owner].name + '\'s ' + fortDef(shield.type).name + ' takes ' + p.name + '\'s rocket, saving their ' + fortDef(f.type).name + '!', 'shield');
          else log(s, p.name + '\'s rocket destroys ' + s.players[f.owner].name + '\'s ' + fortDef(f.type).name + '!', 'boom');
        }
        break;
      }
      default: ok = false;
    }
    if (!ok) return s0;
    p.items[itemId] -= 1;
    if (!spammable) p.usedItemThisTurn = true;   // spammable items never spend the slot
    return s;
  }

  function endTurn(s0) {
    var s = clone(s0);
    if (s.winner !== null) return s;
    var p = cur(s);
    p.effects = p.effects.filter(function (e) {
      var d = D.EFFECTS[e.effect] || {};
      // `persist` effects never expire by time — they are consumed when they fire (detour is
      // spent at the next fork). `sameTurn` effects count the turn they were applied on, so a
      // debuff whose consequence lands LATER in the same turn (No Build hits the build phase,
      // which comes after movement) blocks exactly `turns` of the player's turns, not one
      // extra. Everything else keeps a full turn after being applied (movement debuffs land
      // before your move, so they must survive to your next one).
      if (d.persist) return true;
      if (d.sameTurn || e.appliedTurn < s.turn) e.turns -= 1;
      return e.turns > 0;
    });
    // Advance to the next player, skipping any who have been eliminated (survival). At least
    // one player is always alive here — the win check fires the moment the field hits one.
    var n = s.players.length;
    for (var step = 0; step < n; step++) {
      s.current = (s.current + 1) % n;
      if (s.players[s.current].alive) break;
    }
    s.turn += 1; s.dice = null; s.pending = null; s.chosenRoll = false;
    log(s, cur(s).name + '\'s turn.', 'info');
    return runUpkeep(s);
  }

  // ---------- read-only helpers ----------
  function previewCoverage(s, plot, typeId, facing, ownerId) {
    var def = fortDef(typeId);
    if (def.global || def.category === 'economy' || def.category === 'buff' || def.category === 'wall' || def.category === 'decoy' || def.category === 'reset') return [];
    var fake = { type: typeId, x: plot.x, y: plot.y, facing: facing, owner: ownerId };
    var prb = hasEffect(player(s, ownerId), 'rangeboost');
    var r = def.range + (prb ? (prb.power || 1) : 0);
    var out = [];
    s.map.tiles.forEach(function (t) { if (coversTile(fake, t.x, t.y, r)) out.push(t.id); });
    return out;
  }

  var ENGINE = {
    observeLog: observeLog, observeCombat: observeCombat,
    createGame: createGame, runUpkeep: runUpkeep, rollDice: rollDice, useReroll: useReroll,
    passiveIncome: passiveIncome,
    incomeOf: incomeOf, adjustedIncome: adjustedIncome, shopUnlockBlock: shopUnlockBlock,
    areAllies: areAllies, areTeammates: sameTeam, targetable: targetable, setParticipation: setParticipation, skipsTurn: skipsTurn,
    commitMove: commitMove, advanceMove: advanceMove, buildFortress: buildFortress,
    fireSniper: fireSniper, useItem: useItem, endTurn: endTurn,
    buyShovel: buyShovel, upgradeShovel: upgradeShovel, shovelFortress: shovelFortress,
    buyShop: buyShop, buyItem: buyItem,
    shopStockOf: shopStockOf, shopRestockIn: shopRestockIn,
    shovelUpgradeCost: shovelUpgradeCost, shovelRefundPct: shovelRefundPct,
    SHOVEL_MAX_LEVEL: SHOVEL_MAX_LEVEL, SHOVEL_REFUND_PER_LEVEL: SHOVEL_REFUND_PER_LEVEL,
    fortDef: fortDef, itemDef: itemDef, previewCoverage: previewCoverage, hasEffect: hasEffect, addEffect: addEffect,
    effDamage: effDamage, effRange: effRange, coversTile: coversTile,
    fortressCost: fortressCost, rechargeLeft: rechargeLeft, missingCheckpoints: missingCheckpoints,
    pastLastCheckpoint: pastLastCheckpoint, mapHasCheckpoints: mapHasCheckpoints,
    drawTiered: drawTiered, fxIsGood: fxIsGood, rankPlayers: rankPlayers,
    shieldLeftOf: shieldLeftOf, shieldCovers: shieldCovers, rocketImpact: rocketImpact,
    normalizeFortressIds: normalizeFortressIds,
    previewRocketHit: previewRocketHit, previewBlindBox: previewBlindBox,
    previewMineImpact: previewMineImpact,
    isSpammable: function (def, cfg) { return isSpammable({ config: cfg || D.CONFIG }, def); },
    canUseItem: canUseItem, plantBuildBlock: plantBuildBlock, itemBuyBlock: itemBuyBlock, itemUseBlock: itemUseBlock,
    // seeded RNG — exposed for the online server / replay / deterministic tests
    seedRng: seedRng, rand: rand, randInt: randInt
  };
  root.GGEngine = ENGINE;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = Object.assign({}, ENGINE, { observeCombat: observeCombat, observeLog: observeLog });
  }
})(typeof self !== 'undefined' ? self : this);
