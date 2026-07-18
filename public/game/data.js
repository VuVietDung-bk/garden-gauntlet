/*
 * Garden Gauntlet — static game data & configuration.
 * Pure data. Maps live in public/maps/*.json and are built by game/maps.js.
 */
(function (root) {
  'use strict';

  // ===== PLAYER CUSTOMISATION — tweak the whole starting loadout here =====
  var CONFIG = {
    maxHp: 200,            // starting & maximum HP for every player
    startGold: 60,        // gold each player begins with
    startRerolls: 0,      // free dice rerolls in hand at the start
    startItems: { heal: 1 }, // support items every player starts with, e.g. { heal: 1, antidote: 1 }
    defaultTargetLaps: 2, // laps needed to win (also selectable on the setup screen)
    tileSize: 64,         // px per grid cell in the board UI
    plotReach: 3,         // non-road cells within this Chebyshev distance of a road are buildable
    // ----- Shovel: dig up your OWN plants for a partial gold refund -----
    shovelCost: 100,          // one-time price to unlock the shovel
    shovelUpgradeBase: 500    // first upgrade price; DOUBLES each level (500,1000,2000,4000,8000)
    // NOTE: max level (5) and refund-per-level (10%, max 50%) are HARDCODED in engine.js
    // (SHOVEL_MAX_LEVEL / SHOVEL_REFUND_PER_LEVEL) — not per-game configurable.
  };
  // Default player identities (colour / emoji avatar / name). Players can also
  // upload their own picture on the setup screen, which overrides the avatar.

  var PLAYERS = [
    { color: '#e0524d', accent: '#ffd7d5', avatar: '🌶️', name: 'Chili' },
    { color: '#3f8ee0', accent: '#d3e8ff', avatar: '🫐', name: 'Berry' },
    { color: '#4caf50', accent: '#d7f2d9', avatar: '🥦', name: 'Sprout' },
    { color: '#e0a83f', accent: '#ffeecb', avatar: '🌻', name: 'Sunny' }
  ];

  var FACINGS = {
    N: { dx: 0, dy: -1, label: 'North', arrow: '↑' },
    E: { dx: 1, dy: 0, label: 'East', arrow: '→' },
    S: { dx: 0, dy: 1, label: 'South', arrow: '↓' },
    W: { dx: -1, dy: 0, label: 'West', arrow: '←' }
  };
  var FACING_ORDER = ['N', 'E', 'S', 'W'];

  // ---- Fortress (plant) definitions -----------------------------------
  // directional plants fire along a STRAIGHT LINE in their facing.
  // Any enemy that crosses a covered cell is hit — they need not stop there.
  // recharge: turns before the same player may plant that type again.
  // costPerOwned: added to the price for each one you already own.
  var FORTRESSES = [
    { id: 'pea', name: 'Pea Turret', sprite: '🌱', cost: 100, category: 'attack',
      directional: true, range: 3, damage: 20, cooldown: 1, recharge: 1, fx: null,
      desc: 'Fires a straight line up to 3 cells in its facing. Hits anyone crossing it.' },
    { id: 'snow', name: 'Snow Sprout', sprite: '❄️', cost: 100, category: 'attack',
      directional: true, range: 2, damage: 15, cooldown: 1, recharge: 2,
      fx: { kind: 'status', effect: 'slow', turns: 1, power: 2 },
      desc: 'Short straight line. Slows anyone who crosses it.' },
    { id: 'cattail', name: 'Cattail Catapult', sprite: '🎋', cost: 275, category: 'attack',
      directional: true, range: 4, damage: 10, cooldown: 2, recharge: 2,
      fx: { kind: 'knockback', amount: 2 },
      desc: 'Long straight line (4 cells). Knocks anyone crossing it backward along their path.' },
    { id: 'bramble', name: 'Bramble Trap', sprite: '🌵', cost: 225, category: 'trap',
      directional: false, area: 'plus', range: 1, damage: 5, cooldown: 2, recharge: 2,
      fx: { kind: 'status', effect: 'root', turns: 1 },
      desc: 'Plus-shaped (the 4 orthogonal cells). Roots anyone who crosses an adjacent cell.' },
    { id: 'cactus', name: 'Cactus Sniper', sprite: '🏹', cost: 400, costPerOwned: 400, category: 'sniper',
      directional: false, range: 0, global: true, damage: 80, cooldown: 5, recharge: 4, fx: null,
      desc: 'Target any opponent anywhere. High damage, long cooldown. Each one you own raises the next one\'s price by 50.' },
    { id: 'sunbud', name: 'Sunbud', sprite: '🌻', cost: 50, category: 'economy',
      directional: false, range: 0, damage: 0, cooldown: 0, recharge: 3, income: 10, fx: null,
      desc: 'No attack. Yields 10 gold every upkeep. Guard it with your defenses.' },
    { id: 'torch', name: 'Torchwood Booster', sprite: '🔥', cost: 175, category: 'buff',
      directional: false, range: 1, damage: 0, cooldown: 0, recharge: 3, buff: { damage: 5, range: 1 }, fx: null,
      desc: 'Passive. Adjacent friendly attack fortresses gain +5 damage and +1 range.' }
  ];

  // ---- Support items (consumables) ------------------------------------
  var SUPPORT_ITEMS = [
    { id: 'antidote', name: 'Antidote', icon: '💊', target: 'none',
      desc: 'Cleanse ALL negative effects (poison, slow, root…) from yourself.' },
    { id: 'heal', name: 'First-Aid Berry', icon: '🍓', target: 'none', heal: 60,
      desc: 'Restore 60 HP immediately.' },
    { id: 'swap', name: 'Warp Whistle', icon: '🌀', target: 'player',
      desc: 'Swap board positions with a chosen opponent.' },
    { id: 'mine', name: 'Spore Mine', icon: '💣', target: 'cell', fuse: 2, radius: 1, damage: 60,
      desc: 'Arm a mine on a cell. After 2 of your turns (2 rounds) it detonates in a 3×3 area — damaging every player and destroying every fortress caught in it.' },
    { id: 'rocket', name: 'Seeker Rocket', icon: '🚀', target: 'fortress',
      desc: 'Destroy any one chosen enemy fortress.' }
  ];

  var EFFECTS = {
    slow: { name: 'Slowed', icon: '🐌', good: false, desc: 'Movement capped next move.' },
    root: { name: 'Rooted', icon: '🕸️', good: false, desc: 'Skips the next move.' },
    poison: { name: 'Poisoned', icon: '☠️', good: false, desc: 'Loses HP each upkeep.' },
    vulnerable: { name: 'Vulnerable', icon: '💔', good: false, desc: 'Takes extra damage.' },
    disable: { name: 'Jammed', icon: '🚫', good: false, desc: 'A fortress is offline.' },
    nosniper: { name: 'Fogged', icon: '🌫️', good: false, desc: 'Cannot fire snipers.' },
    detour: { name: 'Detour', icon: '🔀', good: false, desc: 'Forced path at next fork.' },
    buildlock: { name: 'No Build', icon: '⛔', good: false, desc: 'Cannot build this turn.' },
    shield: { name: 'Shielded', icon: '🛡️', good: true, desc: 'Blocks the next hit.' },
    rangeboost: { name: 'Focused', icon: '🎯', good: true, desc: 'Your fortresses gain +1 range.' },
    discount: { name: 'Thrifty', icon: '🏷️', good: true, desc: 'Next build is discounted.' },
    extramove: { name: 'Sprinting', icon: '💨', good: true, desc: 'Bonus movement next roll.' }
  };

  var TILE_KINDS = [
    { kind: 'blank', weight: 24, color: '#c7e3b6', icon: '' },
    { kind: 'gift', weight: 30, color: '#7fce6b', icon: '🎁' },
    { kind: 'debuff', weight: 24, color: '#e07a6b', icon: '☣️' },
    { kind: 'mixed', weight: 14, color: '#b986e0', icon: '🎭' },
    { kind: 'shop', weight: 8, color: '#e6c94c', icon: '🛒' }
  ];

  var GIFTS = [
    { id: 'gold_s', w: 18, text: 'Found 10 gold', fx: { kind: 'gold', amount: 10 } },
    { id: 'gold_l', w: 9, text: 'Struck a rich vein: 20 gold', fx: { kind: 'gold', amount: 20 } },
    { id: 'item', w: 14, text: 'A traveller gifts a support item', fx: { kind: 'item' } },
    { id: 'heal', w: 11, text: 'Healing dew: +80 HP', fx: { kind: 'heal', amount: 80 } },
    { id: 'shield', w: 9, text: 'Thorny shield blocks the next hit', fx: { kind: 'status', effect: 'shield', turns: 2, power: 1 } },
    { id: 'teleport', w: 8, text: 'Vine-warp 3 tiles forward', fx: { kind: 'teleport', amount: 3 } },
    { id: 'extramove', w: 8, text: 'Caffeinated sap: +2 to next move', fx: { kind: 'status', effect: 'extramove', turns: 1, power: 2 } },
    { id: 'reroll', w: 6, text: 'Lucky clover: gain a reroll', fx: { kind: 'reroll', amount: 1 } },
    { id: 'cleanse', w: 7, text: 'Fresh air clears one debuff', fx: { kind: 'cleanse' } },
    { id: 'discount', w: 6, text: 'Seed sale: next build is half price', fx: { kind: 'status', effect: 'discount', turns: 2, power: 0.5 } },
    { id: 'range', w: 5, text: 'Sunbeam focus: +1 fortress range', fx: { kind: 'status', effect: 'rangeboost', turns: 3, power: 1 } },
    { id: 'interest', w: 5, text: 'Compost interest: +20% of your gold', fx: { kind: 'interest', rate: 0.2 } }
  ];

  var DEBUFFS = [
    { id: 'slow', w: 13, text: 'Sticky sap slows you', fx: { kind: 'status', effect: 'slow', turns: 1, power: 2 } },
    { id: 'root', w: 9, text: 'Tangled roots — skip next move', fx: { kind: 'status', effect: 'root', turns: 1 } },
    { id: 'knock', w: 9, text: 'Gust bomb knocks you back 3', fx: { kind: 'knockback', amount: 3 } },
    { id: 'poison', w: 11, text: 'Spore cloud poisons you', fx: { kind: 'status', effect: 'poison', turns: 3, power: 10 } },
    { id: 'tax', w: 11, text: 'Aphids steal 10 gold', fx: { kind: 'goldtax', amount: 10 } },
    { id: 'loseitem', w: 10, text: 'A thieving crow snatches your supplies', fx: { kind: 'loseitems', amount: 1 } },
    { id: 'disable', w: 7, text: 'Rust jams a random fortress', fx: { kind: 'disable', turns: 2 } },
    { id: 'damage', w: 11, text: 'Falling coconut: -50 HP', fx: { kind: 'damage', amount: 50 } },
    { id: 'detour', w: 5, text: 'Overgrowth forces a detour', fx: { kind: 'status', effect: 'detour', turns: 1 } },
    { id: 'buildlock', w: 5, text: 'Frost — cannot build this turn', fx: { kind: 'status', effect: 'buildlock', turns: 1 } },
    { id: 'vuln', w: 5, text: 'Wilt: you take extra damage', fx: { kind: 'status', effect: 'vulnerable', turns: 2, power: 2 } },
    { id: 'nosniper', w: 4, text: 'Fog blinds your snipers', fx: { kind: 'status', effect: 'nosniper', turns: 1 } }
  ];

  // MAPS / MAP_LIST are populated by game/maps.js from public/maps/*.json
  var DATA = {
    CONFIG: CONFIG, PLAYERS: PLAYERS, FACINGS: FACINGS, FACING_ORDER: FACING_ORDER,
    FORTRESSES: FORTRESSES, SUPPORT_ITEMS: SUPPORT_ITEMS, EFFECTS: EFFECTS,
    TILE_KINDS: TILE_KINDS, GIFTS: GIFTS, DEBUFFS: DEBUFFS, MAPS: {}, MAP_LIST: []
  };

  root.GGData = DATA;
  if (typeof module !== 'undefined' && module.exports) module.exports = DATA;
})(typeof self !== 'undefined' ? self : this);
