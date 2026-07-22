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
    // Baseline sun every player collects at their own upkeep (once per round). Keeps a
    // player who loses their economy early (e.g. a Rocket kills their Sunflower) from
    // being stuck with no way to earn. Set to 0 to disable.
    passiveIncome: 5,
    startRerolls: 0,      // free dice rerolls in hand at the start
    startItems: { heal: 1 }, // support items every player starts with, e.g. { heal: 1, antidote: 1 }
    defaultTargetLaps: 2, // laps needed to win (also selectable on the setup screen)
    tileSize: 64,         // px per grid cell in the board UI
    plotReach: 3,         // non-road cells within this Chebyshev distance of a road are buildable
    // ----- Shovel: dig up your OWN plants for a partial gold refund -----
    shovelCost: 25,          // one-time price to unlock the shovel
    shovelUpgradeBase: 25,   // first upgrade price; DOUBLES each level (500,1000,2000,4000,8000)
    // NOTE: max level (5) and refund-per-level (10%, max 50%) are HARDCODED in engine.js
    // (SHOVEL_MAX_LEVEL / SHOVEL_REFUND_PER_LEVEL) — not per-game configurable.
    // ----- Item Shop: one-time unlock, then buy support items at their listed `cost` -----
    shopUnlockCost: 500,     // one-time price to unlock the Item Shop (per player)
    confirmActions: true,     // UI only: ask before build / use-item / fire / end-turn
    // ----- Tile mix: how each path tile is typed (gift / debuff / …) -----
    tileMix: 'balanced',      // 'balanced' = exact proportional counts on every map; 'random' = independent weighted draw (varies per map)
    tileWeights: { blank: 24, gift: 30, debuff: 24, mixed: 14, shop: 8, meta: 4 } // relative weights per kind (0 = never)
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
    { id: 'pea', name: 'Peashooter', sprite: '🌱', cost: 100, category: 'attack',
      directional: true, range: 3, damage: 20, cooldown: 1, recharge: 1, fx: null,
      desc: 'Fires a straight line up to 3 cells in its facing. Hits anyone crossing it.' },
    { id: 'snow', name: 'Snow Pea', sprite: '❄️', cost: 100, category: 'attack',
      directional: true, range: 2, damage: 15, cooldown: 1, recharge: 2,
      fx: { kind: 'status', effect: 'slow', turns: 1, power: 2 },
      desc: 'Short straight line. Slows anyone who crosses it.' },
    { id: 'cattail', name: 'Bamboo Shoot', sprite: '🎋', cost: 275, category: 'attack',
      directional: true, range: 4, damage: 10, cooldown: 2, recharge: 2,
      fx: { kind: 'knockback', amount: 2 },
      desc: 'Long straight line (4 cells). Knocks anyone crossing it backward along their path.' },
    { id: 'bramble', name: 'Bramble Trap', sprite: '🌵', cost: 225, category: 'trap',
      directional: false, area: 'plus', range: 1, damage: 5, cooldown: 2, recharge: 2,
      fx: { kind: 'status', effect: 'root', turns: 1 },
      desc: 'Plus-shaped (the 4 orthogonal cells). Roots anyone who crosses an adjacent cell.' },
    { id: 'cactus', name: 'Banana Launcher', sprite: '🏹', cost: 400, costPerOwned: 400, category: 'sniper',
      directional: false, range: 0, global: true, damage: 80, cooldown: 8, recharge: 4, fx: null,
      desc: 'Target any opponent anywhere. High damage, long cooldown. Each one you own raises the next one\'s price by 50.' },
    { id: 'sunbud', name: 'Sunflower', sprite: '🌻', cost: 50, category: 'economy',
      directional: false, range: 0, damage: 0, cooldown: 0, recharge: 3, income: 10, fx: null,
      desc: 'No attack. Yields 10 sun every upkeep. Guard it with your defenses.' },
    { id: 'torch', name: 'Torchwood', sprite: '🔥', cost: 175, category: 'buff',
      directional: false, range: 1, damage: 0, cooldown: 0, recharge: 3, buff: { damageMult: 2, range: 1 }, fx: null,
      desc: 'Passive. Adjacent friendly attack fortresses deal DOUBLE damage and gain +1 range.' },

    // ===== Expansion set (1c) =====================================================
    // New mechanics used below:
    //   landOnly    — only fires when an enemy STOPS on a covered cell (not pass-through).
    //   arm         — rounds of arming after building before it can trigger (uses cooldownLeft).
    //   consumable  — destroyed the moment it fires (one-shot).
    //   uses        — total number of times it may fire, then it withers away.
    //   instakill   — sends the victim straight back to a checkpoint (respects shields).
    //   steal:{gold|item} — transfers gold/an item from the victim to the OWNER instead of damage.
    { id: 'repeater', name: 'Repeater', sprite: '☘️', cost: 250, category: 'attack',
      directional: true, range: 4, damage: 40, cooldown: 1, recharge: 2, fx: null,
      desc: 'Like the Pea Turret but double the damage (40). Straight line up to 4 cells in its facing.' },
    { id: 'goopea', name: 'Goo Peashooter', sprite: '🫛', cost: 175, category: 'attack',
      directional: true, range: 3, damage: 10, cooldown: 1, recharge: 4,
      fx: { kind: 'status', effect: 'poison', turns: 3, power: 10 },
      desc: 'Straight line (3 cells), like the Pea Turret. Poisons anyone who crosses it.' },
    { id: 'witch', name: 'Witch Hazel', sprite: '🪄', cost: 100, category: 'attack',
      directional: true, range: 4, damage: 0, cooldown: 4, recharge: 2,
      fx: { kind: 'status', effect: 'curse', turns: 3 },
      desc: 'Long straight line (4 cells). Curses anyone who crosses it — their gifts give half value.' },
    { id: 'chard', name: 'Chard Guard', sprite: '🥬', cost: 300, category: 'attack',
      directional: true, range: 1, damage: 0, cooldown: 1, recharge: 20, uses: 3,
      fx: { kind: 'knockback', amount: 5 },
      desc: 'Faces one cell ahead (like the Chomper). Hurls anyone crossing it back 5 tiles. Only 3 uses, then it wilts away.' },
    { id: 'chomper', name: 'Chomper', sprite: '🪻', cost: 350, category: 'attack',
      directional: true, range: 1, damage: 0, cooldown: 15, recharge: 10, landOnly: true, instakill: true, fx: null,
      desc: 'Faces one cell ahead. EATS any player who STOPS on that cell (straight back to a checkpoint). Then chews for 15 rounds before it can strike again.' },
    { id: 'potato', name: 'Potato Mine', sprite: '🥔', cost: 150, category: 'trap',
      directional: false, area: 'plus', range: 1, damage: 100, cooldown: 0, recharge: 15, arm: 5, consumable: true, fx: null,
      desc: 'Arms over 5 rounds. Once armed, the first player to enter its plus-area takes 100 damage — then it is spent.' },
    { id: 'goldmag', name: 'Sun Magnet', sprite: '🧲', cost: 200, category: 'leech',
      directional: false, range: 2, damage: 0, cooldown: 8, recharge: 15, landOnly: true, steal: { gold: 40 }, fx: null,
      desc: 'Steals 40 sun (to you) from any player who STOPS within its 5×5 area. Recharges over 8 rounds.' },
    { id: 'magshroom', name: 'Magnet-shroom', sprite: '🍄', cost: 175, category: 'leech',
      directional: false, range: 1, damage: 0, cooldown: 12, recharge: 20, steal: { item: 1 }, fx: null,
      desc: 'Steals one random support item (to you) from any player who crosses its 3×3 area. Recharges over 12 rounds.' },
    { id: 'twinsun', name: 'Twin Sunflower', sprite: '🌼', cost: 125, category: 'economy',
      directional: false, range: 0, damage: 0, cooldown: 0, recharge: 5, income: 20, fx: null,
      desc: 'No attack. Yields 20 sun every upkeep — double a Sunflower. Guard it well.' },

    // ===== Defensive / utility set ================================================
    // New mechanics used below:
    //   protectRadius — Wall-nut absorbs Rocket/Spore-Mine destruction aimed at a
    //                   FRIENDLY plant within this Chebyshev radius (it dies instead).
    //   lifespan      — the plant withers away after this many of the OWNER's rounds.
    { id: 'wallnut', name: 'Wall-nut', sprite: '🌰', cost: 50, category: 'wall',
      directional: false, range: 0, damage: 0, cooldown: 0, recharge: 10, protectRadius: 1, fx: null,
      desc: 'No attack. Shields your OTHER plants in its 3×3 area: it dies in their place when a Seeker Rocket or Spore Mine would destroy one.' },
    { id: 'puff', name: 'Puff-shroom', sprite: '🫧', cost: 5, category: 'decoy',
      directional: false, range: 0, damage: 0, cooldown: 0, recharge: 10, lifespan: 10, fx: null,
      desc: 'Dirt-cheap and harmless — does nothing and withers away after 10 of your rounds. A throwaway way to claim a plot.' }
  ];

  // ---- Support items (consumables) ------------------------------------
  // `cost` is the Item Shop price (sun). Players unlock the shop for CONFIG.shopUnlockCost,
  // then buy any of these at their listed price during their action phase.
  // Shop stock (hand-tuned, scarcer the pricier the item — no formula, tweak freely):
  //   stockMax     — most units a player can have available to buy at once.
  //   restockEvery — the owner's rounds needed to regenerate ONE unit, up to stockMax.
  // A player's shelves start FULL when they unlock the shop.
  var SUPPORT_ITEMS = [
    { id: 'antidote', name: 'Antidote', icon: '💊', target: 'none', cost: 50, stockMax: 3, restockEvery: 1,
      desc: 'Cleanse ALL negative effects (poison, slow, root…) from yourself.' },
    { id: 'heal', name: 'First-Aid Berry', icon: '🍓', target: 'none', heal: 60, cost: 75, stockMax: 3, restockEvery: 2,
      desc: 'Restore 60 HP immediately.' },
    { id: 'aegis', name: 'Aegis Charm', icon: '🪬', target: 'none', cost: 125, stockMax: 2, restockEvery: 4,
      desc: 'Become immune to ALL effects — damage, debuffs, knockback, theft — from now until the end of your next move. Use it before OR after rolling; it always covers your next move.' },
    { id: 'swap', name: 'Warp Whistle', icon: '🌀', target: 'player', cost: 500, stockMax: 1, restockEvery: 8,
      desc: 'Swap board positions with a chosen opponent.' },
    { id: 'mine', name: 'Spore Mine', icon: '💣', target: 'cell', fuse: 2, radius: 1, damage: 60, cost: 300, stockMax: 1, restockEvery: 6,
      desc: 'Arm a mine on a cell. After 2 of your turns (2 rounds) it detonates in a 3×3 area — damaging every player and destroying every fortress caught in it.' },
    { id: 'rocket', name: 'Seeker Rocket', icon: '🚀', target: 'fortress', cost: 200, stockMax: 1, restockEvery: 5,
      desc: 'Destroy any one chosen enemy fortress.' }
  ];

  var EFFECTS = {
    slow: { name: 'Slowed', icon: '🐌', good: false, desc: 'Next move is halved (rounded up).' },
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
    extramove: { name: 'Sprinting', icon: '💨', good: true, desc: 'Bonus movement next roll.' },
    // ----- expansion effects (1b) -----
    regen: { name: 'Regrowth', icon: '💚', good: true, desc: 'Heals HP every upkeep for a few turns.' },
    haste: { name: 'Hastened', icon: '⚡', good: true, desc: 'Extra movement each turn (lasts several turns).' },
    lucky: { name: 'Lucky', icon: '🍀', good: true, desc: 'Gift tiles draw twice while active.' },
    curse: { name: 'Cursed', icon: '👿', good: false, desc: 'Gifts you receive give half value.' }
  };

  var TILE_KINDS = [
    { kind: 'blank', weight: 24, color: '#c7e3b6', icon: '' },
    { kind: 'gift', weight: 30, color: '#7fce6b', icon: '🎁' },
    { kind: 'debuff', weight: 24, color: '#e07a6b', icon: '☣️' },
    { kind: 'mixed', weight: 14, color: '#b986e0', icon: '🎭' },
    { kind: 'shop', weight: 8, color: '#e6c94c', icon: '🛒' },
    { kind: 'meta', weight: 4, color: '#df85c8', icon: '🌐' }
  ];

  // ---- Gift & Hazard tables — TIERED (family → tier) --------------------
  // Two-stage draw: pick a FAMILY by `family_w` (independent of how many tiers
  // it has, so adding tiers never inflates a family's overall frequency), then
  // pick a TIER within it by `tiers[].w`. Each tier keeps its OWN flavour text
  // and its own `fx`, so applyFx() stays unchanged. Real odds of a tier =
  // family% × tier%.
  var GIFTS = [
    { id: 'gold', name: 'Sun Cache', icon: '☀️', family_w: 22, tiers: [
      { w: 50, text: 'A ray breaks through the canopy — 10 sun', fx: { kind: 'gold', amount: 10 } },
      { w: 30, text: 'A warm sunbeam pools at your feet — 20 sun', fx: { kind: 'gold', amount: 20 } },
      { w: 14, text: 'A bright shaft of sunlight — 40 sun', fx: { kind: 'gold', amount: 40 } },
      { w: 6, text: 'A dazzling burst of sunshine — 80 sun', fx: { kind: 'gold', amount: 80 } }
    ] },
    { id: 'item', name: "Traveller's Gift", icon: '🎒', family_w: 14, tiers: [
      { w: 100, text: 'A wandering traveller gifts you a support item', fx: { kind: 'item' } }
    ] },
    { id: 'heal', name: 'Healing Dew', icon: '🌿', family_w: 12, tiers: [
      { w: 60, text: 'Morning dew restores 40 HP', fx: { kind: 'heal', amount: 40 } },
      { w: 30, text: 'A herbal poultice restores 80 HP', fx: { kind: 'heal', amount: 80 } },
      { w: 10, text: 'A miracle bloom restores 160 HP', fx: { kind: 'heal', amount: 160 } }
    ] },
    { id: 'shield', name: 'Thorn Shield', icon: '🛡️', family_w: 9, tiers: [
      { w: 70, text: 'A thorny shell blocks the next hit', fx: { kind: 'status', effect: 'shield', turns: 2, power: 1 } },
      { w: 30, text: 'A living hedge guards you far longer', fx: { kind: 'status', effect: 'shield', turns: 4, power: 1 } }
    ] },
    { id: 'warp', name: 'Vine Warp', icon: '🌱', family_w: 8, tiers: [
      { w: 55, text: 'A springy tendril flings you 2 tiles ahead', fx: { kind: 'teleport', amount: 2 } },
      { w: 30, text: 'Vine-warp whisks you 3 tiles ahead', fx: { kind: 'teleport', amount: 3 } },
      { w: 15, text: 'A great catapult-vine hurls you 5 tiles ahead', fx: { kind: 'teleport', amount: 5 } }
    ] },
    { id: 'sprint', name: 'Caffeinated Sap', icon: '💨', family_w: 8, tiers: [
      { w: 60, text: 'Caffeinated sap: +2 to your next move', fx: { kind: 'status', effect: 'extramove', turns: 1, power: 2 } },
      { w: 40, text: 'Rocket-fuel sap: +3 to your next move', fx: { kind: 'status', effect: 'extramove', turns: 1, power: 3 } }
    ] },
    { id: 'cleanse', name: 'Fresh Air', icon: '🍃', family_w: 7, tiers: [
      { w: 100, text: 'A gust of fresh air clears one debuff', fx: { kind: 'cleanse' } }
    ] },
    { id: 'reroll', name: 'Lucky Clover', icon: '🍀', family_w: 6, tiers: [
      { w: 70, text: 'A lucky clover grants a reroll', fx: { kind: 'reroll', amount: 1 } },
      { w: 30, text: 'A four-leaf jackpot grants two rerolls', fx: { kind: 'reroll', amount: 2 } }
    ] },
    { id: 'discount', name: 'Seed Sale', icon: '🏷️', family_w: 6, tiers: [
      { w: 70, text: 'Seed sale: your next build is half price', fx: { kind: 'status', effect: 'discount', turns: 2, power: 0.5 } },
      { w: 30, text: 'Fire sale: your next build is 70% off', fx: { kind: 'status', effect: 'discount', turns: 2, power: 0.3 } }
    ] },
    { id: 'focus', name: 'Sunbeam Focus', icon: '🎯', family_w: 5, tiers: [
      { w: 70, text: 'Sunbeam focus: +1 fortress range for 3 turns', fx: { kind: 'status', effect: 'rangeboost', turns: 3, power: 1 } },
      { w: 30, text: 'A solar lens: +2 fortress range for 3 turns', fx: { kind: 'status', effect: 'rangeboost', turns: 3, power: 2 } }
    ] },
    { id: 'interest', name: 'Compost Interest', icon: '📈', family_w: 5, tiers: [
      { w: 90, text: 'Compost interest: +20% of your sun', fx: { kind: 'interest', rate: 0.2 } },
      { w: 10, text: 'A bumper compost yield: +40% of your sun', fx: { kind: 'interest', rate: 0.4 } }
    ] },
    // ----- families that grant the new expansion buffs (1b) -----
    { id: 'regen', name: 'Regrowth Sap', icon: '💚', family_w: 5, tiers: [
      { w: 100, text: 'Regrowth sap knits your wounds (+20 HP each upkeep, 3 turns)', fx: { kind: 'status', effect: 'regen', turns: 3, power: 20 } }
    ] },
    { id: 'haste', name: 'Windsole', icon: '⚡', family_w: 5, tiers: [
      { w: 70, text: 'Windsole boots: +1 movement each turn (3 turns)', fx: { kind: 'status', effect: 'haste', turns: 3, power: 1 } },
      { w: 30, text: 'Storm-runner boots: +2 movement each turn (3 turns)', fx: { kind: 'status', effect: 'haste', turns: 3, power: 2 } }
    ] },
    { id: 'lucky', name: 'Ladybug Luck', icon: '🍀', family_w: 4, tiers: [
      { w: 100, text: 'A ladybug perches on you — gift tiles draw twice (3 turns)', fx: { kind: 'status', effect: 'lucky', turns: 3, power: 1 } }
    ] }
  ];

  var DEBUFFS = [
    { id: 'slow', name: 'Sticky Sap', icon: '🐌', family_w: 12, tiers: [
      { w: 70, text: 'Sticky sap slows your next move', fx: { kind: 'status', effect: 'slow', turns: 1, power: 2 } },
      { w: 30, text: 'A tar pit mires you for two turns', fx: { kind: 'status', effect: 'slow', turns: 2, power: 2 } }
    ] },
    { id: 'poison', name: 'Spore Cloud', icon: '☠️', family_w: 11, tiers: [
      { w: 60, text: 'A spore cloud poisons you (10/turn for 3)', fx: { kind: 'status', effect: 'poison', turns: 3, power: 10 } },
      { w: 40, text: 'A toxic bloom poisons you deeply (15/turn for 4)', fx: { kind: 'status', effect: 'poison', turns: 4, power: 15 } }
    ] },
    { id: 'tax', name: 'Aphid Swarm', icon: '💸', family_w: 11, tiers: [
      { w: 60, text: 'Aphids nibble away 10 sun', fx: { kind: 'goldtax', amount: 10 } },
      { w: 30, text: 'A locust swarm strips 25 sun', fx: { kind: 'goldtax', amount: 25 } },
      { w: 10, text: 'A bandit beetle robs 50 sun', fx: { kind: 'goldtax', amount: 50 } }
    ] },
    { id: 'damage', name: 'Falling Hazard', icon: '🥥', family_w: 11, tiers: [
      { w: 55, text: 'A falling coconut cracks you for 30', fx: { kind: 'damage', amount: 30 } },
      { w: 30, text: 'A rockslide batters you for 50', fx: { kind: 'damage', amount: 50 } },
      { w: 15, text: 'A crashing log crushes you for 90', fx: { kind: 'damage', amount: 90 } }
    ] },
    { id: 'knock', name: 'Gust Bomb', icon: '💥', family_w: 9, tiers: [
      { w: 60, text: 'A gust bomb knocks you back 2', fx: { kind: 'knockback', amount: 2 } },
      { w: 30, text: 'A blast bomb knocks you back 3', fx: { kind: 'knockback', amount: 3 } },
      { w: 10, text: 'A hurricane hurls you back 5', fx: { kind: 'knockback', amount: 5 } }
    ] },
    { id: 'root', name: 'Tangleroot', icon: '🕸️', family_w: 8, tiers: [
      { w: 70, text: 'Tangled roots make you skip your next move', fx: { kind: 'status', effect: 'root', turns: 1 } },
      { w: 30, text: 'Iron brambles pin you for two turns', fx: { kind: 'status', effect: 'root', turns: 2 } }
    ] },
    { id: 'loseitem', name: 'Thieving Crow', icon: '🐦', family_w: 8, tiers: [
      { w: 70, text: 'A thieving crow snatches a support item', fx: { kind: 'loseitems', amount: 1 } },
      { w: 30, text: 'A pair of magpies grab two supplies', fx: { kind: 'loseitems', amount: 2 } }
    ] },
    { id: 'disable', name: 'Rust Jam', icon: '⚙️', family_w: 7, tiers: [
      { w: 70, text: 'Rust jams a random fortress for 2 turns', fx: { kind: 'disable', turns: 2 } },
      { w: 30, text: 'Deep corrosion jams a fortress for 3 turns', fx: { kind: 'disable', turns: 3 } }
    ] },
    { id: 'vuln', name: 'Wilt', icon: '💔', family_w: 5, tiers: [
      { w: 70, text: 'Wilt leaves you taking +10 damage (2 turns)', fx: { kind: 'status', effect: 'vulnerable', turns: 2, power: 10 } },
      { w: 30, text: 'Deep wilt leaves you taking +20 damage (2 turns)', fx: { kind: 'status', effect: 'vulnerable', turns: 2, power: 20 } }
    ] },
    { id: 'detour', name: 'Overgrowth', icon: '🔀', family_w: 5, tiers: [
      { w: 100, text: 'Overgrowth forces a detour at the next fork', fx: { kind: 'status', effect: 'detour', turns: 1 } }
    ] },
    { id: 'buildlock', name: 'Frost Snap', icon: '🧊', family_w: 5, tiers: [
      { w: 100, text: 'A frost snap stops you building this turn', fx: { kind: 'status', effect: 'buildlock', turns: 1 } }
    ] },
    { id: 'nosniper', name: 'Fog', icon: '🌫️', family_w: 4, tiers: [
      { w: 100, text: 'Fog blinds your snipers this turn', fx: { kind: 'status', effect: 'nosniper', turns: 1 } }
    ] },
    // ----- family that inflicts the new curse (1b) -----
    { id: 'curse', name: 'Hex', icon: '👿', family_w: 5, tiers: [
      { w: 70, text: 'A hex curses you — gifts give half value (3 turns)', fx: { kind: 'status', effect: 'curse', turns: 3 } },
      { w: 30, text: 'A deep hex curses you for longer (5 turns)', fx: { kind: 'status', effect: 'curse', turns: 5 } }
    ] }
  ];

  // ---- Meta events — fire when a player STOPS on a 🌐 META tile -------------
  // Same tiered schema as GIFTS/DEBUFFS, plus a `scope` (who it hits):
  //   all | others | lowest | leader | random1   (see META_EVENT.md).
  // fx must be "global-safe" (no teleport/knockback broadcast). Applied per target.
  var META_EVENTS = [
    // ----- A. economy boons (all) -----
    { id: 'harvest', name: 'Bountiful Harvest', icon: '🌾', family_w: 10, scope: 'all', tiers: [
      { w: 60, text: 'A bountiful harvest — everyone gains 40 sun', fx: { kind: 'gold', amount: 40 } },
      { w: 40, text: 'A record harvest — everyone gains 80 sun', fx: { kind: 'gold', amount: 80 } }
    ] },
    { id: 'care', name: 'Care Packages', icon: '📦', family_w: 9, scope: 'all', tiers: [
      { w: 100, text: 'Care packages drop — everyone gets a random item', fx: { kind: 'item' } }
    ] },
    { id: 'chest', name: 'Community Chest', icon: '🧰', family_w: 7, scope: 'all', tiers: [
      { w: 100, text: 'A community chest — everyone earns 10% interest', fx: { kind: 'interest', rate: 0.1 } }
    ] },
    { id: 'draw', name: 'Lucky Draw', icon: '🎟️', family_w: 6, scope: 'all', tiers: [
      { w: 100, text: 'A lucky draw — everyone gains a reroll', fx: { kind: 'reroll', amount: 1 } }
    ] },
    { id: 'subsidy', name: 'Seed Subsidy', icon: '🌱', family_w: 6, scope: 'all', tiers: [
      { w: 100, text: "A seed subsidy — everyone's next build is cheaper", fx: { kind: 'status', effect: 'discount', turns: 1, power: 0.8 } }
    ] },
    // ----- B. economy banes (all) -----
    { id: 'toll', name: 'Toll Gate', icon: '🚧', family_w: 8, scope: 'all', tiers: [
      { w: 100, text: 'A toll gate — everyone pays 20 sun', fx: { kind: 'goldtax', amount: 20 } }
    ] },
    { id: 'bandit', name: 'Bandit Raid', icon: '🦝', family_w: 7, scope: 'all', tiers: [
      { w: 100, text: 'A bandit raid — everyone loses a random item', fx: { kind: 'loseitems', amount: 1 } }
    ] },
    { id: 'crash', name: 'Market Crash', icon: '📉', family_w: 4, scope: 'all', tiers: [
      { w: 100, text: 'A market crash — everyone loses 50 sun', fx: { kind: 'goldtax', amount: 50 } }
    ] },
    // ----- C. buffs (all) -----
    { id: 'secondwind', name: 'Second Wind', icon: '💗', family_w: 8, scope: 'all', tiers: [
      { w: 60, text: 'A second wind — everyone heals 40 HP', fx: { kind: 'heal', amount: 40 } },
      { w: 40, text: 'A second wind — everyone heals 80 HP', fx: { kind: 'heal', amount: 80 } }
    ] },
    { id: 'rally', name: 'Rallying Cry', icon: '📣', family_w: 7, scope: 'all', tiers: [
      { w: 100, text: 'A rallying cry — everyone gets +2 to their next move', fx: { kind: 'status', effect: 'extramove', turns: 1, power: 2 } }
    ] },
    { id: 'tailwind', name: 'Tailwind', icon: '🍃', family_w: 7, scope: 'all', tiers: [
      { w: 100, text: 'A tailwind — everyone is hastened for a few turns', fx: { kind: 'status', effect: 'haste', turns: 3, power: 1 } }
    ] },
    { id: 'regrowth', name: 'Regrowth Rain', icon: '🌦️', family_w: 6, scope: 'all', tiers: [
      { w: 100, text: 'Regrowth rain — everyone regenerates HP each upkeep', fx: { kind: 'status', effect: 'regen', turns: 3, power: 10 } }
    ] },
    { id: 'aegis', name: 'Aegis Bloom', icon: '🛡️', family_w: 6, scope: 'all', tiers: [
      { w: 100, text: 'An aegis bloom — everyone gains a shield', fx: { kind: 'status', effect: 'shield', turns: 2, power: 1 } }
    ] },
    { id: 'focuspollen', name: 'Focus Pollen', icon: '🎯', family_w: 5, scope: 'all', tiers: [
      { w: 100, text: "Focus pollen — everyone's fortresses gain range", fx: { kind: 'status', effect: 'rangeboost', turns: 3, power: 1 } }
    ] },
    { id: 'cleanse', name: 'Spring Cleaning', icon: '🧹', family_w: 6, scope: 'all', tiers: [
      { w: 100, text: 'Spring cleaning — everyone sheds one debuff', fx: { kind: 'cleanse' } }
    ] },
    { id: 'fourleaf', name: 'Four-Leaf Field', icon: '🍀', family_w: 5, scope: 'all', tiers: [
      { w: 100, text: 'A four-leaf field — everyone becomes Lucky', fx: { kind: 'status', effect: 'lucky', turns: 3, power: 1 } }
    ] },
    // ----- D. debuffs (all) -----
    { id: 'coldsnap', name: 'Cold Snap', icon: '🥶', family_w: 7, scope: 'all', tiers: [
      { w: 100, text: 'A cold snap — everyone is slowed', fx: { kind: 'status', effect: 'slow', turns: 1, power: 2 } }
    ] },
    { id: 'sporestorm', name: 'Spore Storm', icon: '☠️', family_w: 6, scope: 'all', tiers: [
      { w: 100, text: 'A spore storm — everyone is poisoned', fx: { kind: 'status', effect: 'poison', turns: 2, power: 10 } }
    ] },
    { id: 'wilting', name: 'Wilting Wind', icon: '🥀', family_w: 5, scope: 'all', tiers: [
      { w: 100, text: 'A wilting wind — everyone becomes vulnerable', fx: { kind: 'status', effect: 'vulnerable', turns: 2, power: 20 } }
    ] },
    { id: 'heavyfog', name: 'Heavy Fog', icon: '🌫️', family_w: 5, scope: 'all', tiers: [
      { w: 100, text: 'Heavy fog — no one can fire snipers this turn', fx: { kind: 'status', effect: 'nosniper', turns: 1 } }
    ] },
    { id: 'freeze', name: 'Deep Freeze', icon: '🧊', family_w: 5, scope: 'all', tiers: [
      { w: 100, text: 'A deep freeze — no one can build this turn', fx: { kind: 'status', effect: 'buildlock', turns: 1 } }
    ] },
    { id: 'hexcloud', name: 'Hex Cloud', icon: '👿', family_w: 5, scope: 'all', tiers: [
      { w: 100, text: 'A hex cloud — everyone is cursed', fx: { kind: 'status', effect: 'curse', turns: 3 } }
    ] },
    { id: 'meteor', name: 'Meteor Shower', icon: '☄️', family_w: 4, scope: 'all', tiers: [
      { w: 100, text: 'A meteor shower — everyone takes 40 damage', fx: { kind: 'damage', amount: 40 } }
    ] },
    { id: 'rustwave', name: 'Rust Wave', icon: '⚙️', family_w: 5, scope: 'all', tiers: [
      { w: 100, text: "A rust wave — everyone's random fortress jams", fx: { kind: 'disable', turns: 2 } }
    ] },
    // ----- E. hurt the opponents (others) -----
    { id: 'headstart', name: 'Head Start', icon: '🏃', family_w: 5, scope: 'others', tiers: [
      { w: 100, text: 'You surge ahead — every rival is slowed', fx: { kind: 'status', effect: 'slow', turns: 1, power: 2 } }
    ] },
    { id: 'tollrivals', name: 'Toll on Rivals', icon: '💸', family_w: 6, scope: 'others', tiers: [
      { w: 100, text: 'A toll on rivals — every opponent loses 10 sun', fx: { kind: 'goldtax', amount: 10 } }
    ] },
    { id: 'smoke', name: 'Smoke Screen', icon: '💨', family_w: 5, scope: 'others', tiers: [
      { w: 100, text: 'A smoke screen — no rival can fire snipers', fx: { kind: 'status', effect: 'nosniper', turns: 1 } }
    ] },
    { id: 'sabotage', name: 'Sabotage', icon: '🧨', family_w: 5, scope: 'others', tiers: [
      { w: 100, text: 'Sabotage — a fortress of every rival jams', fx: { kind: 'disable', turns: 2 } }
    ] },
    { id: 'barricade', name: 'Thorn Barricade', icon: '🌿', family_w: 3, scope: 'others', tiers: [
      { w: 100, text: 'A thorn barricade — every rival skips their next move', fx: { kind: 'status', effect: 'root', turns: 1 } }
    ] },
    // ----- F. catch-up for the trailing racer (lowest) -----
    { id: 'underdog', name: 'Underdog Grant', icon: '🎗️', family_w: 6, scope: 'lowest', tiers: [
      { w: 100, text: 'An underdog grant — the trailing racer gains 80 sun', fx: { kind: 'gold', amount: 80 } }
    ] },
    { id: 'comeback', name: 'Comeback Kit', icon: '🎒', family_w: 5, scope: 'lowest', tiers: [
      { w: 100, text: 'A comeback kit — the trailing racer gets an item', fx: { kind: 'item' } }
    ] },
    { id: 'secondchance', name: 'Second Chance', icon: '🏁', family_w: 4, scope: 'lowest', tiers: [
      { w: 100, text: 'A second chance — the trailing racer is hastened', fx: { kind: 'status', effect: 'haste', turns: 3, power: 1 } }
    ] },
    { id: 'pityheal', name: 'Pity Heal', icon: '❤️‍🩹', family_w: 4, scope: 'lowest', tiers: [
      { w: 100, text: 'A helping hand — the trailing racer heals 120 HP', fx: { kind: 'heal', amount: 120 } }
    ] },
    // ----- G. rein in the leader (leader) -----
    { id: 'tallpoppy', name: 'Tall Poppy', icon: '👑', family_w: 5, scope: 'leader', tiers: [
      { w: 100, text: 'Tall poppy — the leader is taxed 60 sun', fx: { kind: 'goldtax', amount: 60 } }
    ] },
    { id: 'bounty', name: 'Bounty on the Leader', icon: '🏹', family_w: 4, scope: 'leader', tiers: [
      { w: 100, text: 'A bounty on the leader — they take 60 damage', fx: { kind: 'damage', amount: 60 } }
    ] },
    { id: 'headwind', name: 'Headwind', icon: '🌬️', family_w: 4, scope: 'leader', tiers: [
      { w: 100, text: 'A headwind — the leader is slowed', fx: { kind: 'status', effect: 'slow', turns: 2, power: 2 } }
    ] },
    { id: 'stickycrown', name: 'Sticky Crown', icon: '🕸️', family_w: 3, scope: 'leader', tiers: [
      { w: 100, text: 'A sticky crown — the leader skips their next move', fx: { kind: 'status', effect: 'root', turns: 1 } }
    ] },
    // ----- H. one random racer (random1) -----
    { id: 'wildfortune', name: 'Wild Fortune', icon: '🎰', family_w: 4, scope: 'random1', tiers: [
      { w: 100, text: 'Wild fortune — a random racer wins 100 sun', fx: { kind: 'gold', amount: 100 } }
    ] },
    { id: 'cosmicjoke', name: 'Cosmic Joke', icon: '🃏', family_w: 3, scope: 'random1', tiers: [
      { w: 100, text: 'A cosmic joke — a random racer is poisoned', fx: { kind: 'status', effect: 'poison', turns: 3, power: 10 } }
    ] }
  ];

  // MAPS / MAP_LIST are populated by game/maps.js from public/maps/*.json
  var DATA = {
    CONFIG: CONFIG, PLAYERS: PLAYERS, FACINGS: FACINGS, FACING_ORDER: FACING_ORDER,
    FORTRESSES: FORTRESSES, SUPPORT_ITEMS: SUPPORT_ITEMS, EFFECTS: EFFECTS,
    TILE_KINDS: TILE_KINDS, GIFTS: GIFTS, DEBUFFS: DEBUFFS, META_EVENTS: META_EVENTS, MAPS: {}, MAP_LIST: []
  };

  root.GGData = DATA;
  if (typeof module !== 'undefined' && module.exports) module.exports = DATA;
})(typeof self !== 'undefined' ? self : this);
