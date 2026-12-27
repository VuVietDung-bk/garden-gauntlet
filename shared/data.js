/*
 * Garden Gauntlet — static game data & configuration.
 * Pure data. Maps live in public/maps/*.json and are built by game/maps.js.
 */
(function (root) {
  'use strict';

  var AI_LEVEL_LABELS = { baby: 'Baby', easy: 'Easy', medium: 'Medium', hard: 'Hard' };
  var KNOWN_AI_LEVELS = Object.keys(AI_LEVEL_LABELS);
  var DEFAULT_AI_LEVEL = 'medium';
  // Selectable levels share one contract in the local client and online lobby.
  var EASY_RELEASED = true;
  var AI_LEVELS = EASY_RELEASED ? ['baby', 'easy', 'medium', 'hard'] : ['baby', 'medium', 'hard'];
  function normalizeAiLevel(level, fallback) {
    return KNOWN_AI_LEVELS.includes(level) ? level : fallback;
  }
  function migrateAiLevel(level, version, fallback) {
    if ((version == null || version === 0) && level === 'hard') return 'medium';
    if ((version == null || version < 2) && level === 'easy') return 'baby';
    return normalizeAiLevel(level, fallback || DEFAULT_AI_LEVEL);
  }
  function migrateAiGame(game, version) {
    if (!game || !Array.isArray(game.players)) return game;
    var from = game.aiLevelVersion == null ? version : game.aiLevelVersion;
    if (from != null && (!Number.isInteger(from) || from < 0 || from > 2)) throw new Error('Unsupported AI level version');
    if (from === 2) return game;
    return Object.assign({}, game, { aiLevelVersion: 2, players: game.players.map(function (p) {
      return p.kind === 'ai' ? Object.assign({}, p, { aiLevel: migrateAiLevel(p.aiLevel, from) }) : p;
    }) });
  }

  // ===== PLAYER CUSTOMISATION — tweak the whole starting loadout here =====
  var CONFIG = {
    maxHp: 300,            // starting & maximum HP for every player
    startGold: 50,        // gold each player begins with
    // Baseline sun every player collects at their own upkeep (once per round). Keeps a
    // player who loses their economy early (e.g. a Rocket kills their Sunflower) from
    // being stuck with no way to earn. Set to 0 to disable.
    passiveIncome: 5,
    // Every time a player is wiped out and respawns at a checkpoint, their MAX HP grows by this
    // much (0 disables). Keeps a player who keeps dying at a gauntlet from stalling the race
    // forever — they get tougher each death until they can break through.
    deathHpBonus: 25,
    startRerolls: 1,      // free dice rerolls in hand at the start
    startItems: { antidote: 1, heal: 1 }, // support items every player starts with, e.g. { heal: 1, antidote: 1 }
    defaultTargetLaps: 2, // laps needed to win (also selectable on the setup screen)
    randomOrder: false,   // shuffle the turn order when the game starts (else seats play in order)
    gameMode: 'race',     // 'race' (FFA, first to targetLaps) | '2v2' (teams 1+4 vs 2+3) | 'survival' (last alive wins)
    tileSize: 64,         // px per grid cell in the board UI
    plotReach: 3,         // non-road cells within this Chebyshev distance of a road are buildable
    // ----- Shovel: dig up your OWN plants for a partial gold refund -----
    shovelCost: 25,          // one-time price to unlock the shovel
    shovelUpgradeBase: 10,   // first upgrade price; DOUBLES each level (500,1000,2000,4000,8000)
    // NOTE: max level (5) and refund-per-level (10%, max 50%) are HARDCODED in engine.js
    // (SHOVEL_MAX_LEVEL / SHOVEL_REFUND_PER_LEVEL) — not per-game configurable.
    // ----- Item Shop: one-time unlock, then buy support items at their listed `cost` -----
    shopUnlockCost: 500,     // one-time price to unlock the Item Shop (per player)
    // Support items priced BELOW this are "spammable" — usable any number of times in a
    // turn. Anything at or above it is "unspammable": at most ONE per turn (use a Spore
    // Mine and you cannot also fire a Rocket the same turn).
    spammableUnder: 125,
    confirmActions: true,     // UI only: ask before build / use-item / fire / end-turn
    // ----- Tile mix: how each path tile is typed (gift / debuff / …) -----
    tileMix: 'balanced',      // 'balanced' = exact proportional counts on every map; 'random' = independent weighted draw (varies per map)
    tileWeights: { blank: 20, gift: 25, debuff: 25, mixed: 15, shop: 10, meta: 5 } // relative weights per kind (0 = never)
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
      desc: 'Fires a straight line in its facing. Hits anyone crossing it.' },
    { id: 'sunbud', name: 'Sunflower', sprite: '🌻', cost: 50, category: 'economy',
      directional: false, range: 0, damage: 0, cooldown: 0, recharge: 3, income: 10, fx: null,
      desc: 'No attack. Yields 10 sun every upkeep. Guard it with your defenses.' },
    { id: 'wallnut', name: 'Wall-nut', sprite: '🌰', cost: 50, category: 'wall',
      directional: false, range: 0, damage: 0, cooldown: 0, recharge: 10, protectRadius: 1, shieldHp: 1, fx: null,
      desc: 'No attack. Shields your OTHER plants in its 3×3 area: it dies in their place when a Seeker Rocket or Spore Mine would destroy one — one plant, once.' },
    { id: 'potato', name: 'Potato Mine', sprite: '🥔', cost: 150, category: 'trap',
      directional: false, area: 'plus', range: 1, damage: 100, cooldown: 0, recharge: 10, arm: 5, consumable: true, fx: null,
      desc: 'Arms over 5 rounds. Once armed, the first player to enter its plus-area takes 100 damage — then it is spent.' },
    { id: 'snow', name: 'Snow Pea', sprite: '❄️', cost: 125, category: 'attack',
      directional: true, range: 2, damage: 10, cooldown: 1, recharge: 2,
      fx: { kind: 'status', effect: 'slow', turns: 1, power: 2 },
      desc: 'Short straight line. Slows anyone who crosses it for 1 turn (their next move is halved).' },
    { id: 'chomper', name: 'Chomper', sprite: '🪻', cost: 350, category: 'attack',
      directional: true, range: 2, damage: 0, cooldown: 12, recharge: 10, landOnly: true, instakill: true, fx: null,
      desc: 'Covers two cells straight ahead. EATS any player who STOPS in range, then digests for 12 of your turns.' },
    { id: 'repeater', name: 'Repeater', sprite: '☘️', cost: 250, category: 'attack',
      directional: true, range: 4, damage: 40, cooldown: 1, recharge: 2, fx: null,
      desc: 'Like the Peashooter but double the damage.' },
    { id: 'puff', name: 'Puff-shroom', sprite: '🫧', cost: 5, category: 'decoy',
      directional: false, range: 0, damage: 0, cooldown: 0, recharge: 5, lifespan: 10, fx: null,
      desc: 'Dirt-cheap and harmless — does nothing and withers away after 10 of your rounds. A throwaway way to claim a plot.' },
    { id: 'torch', name: 'Torchwood', sprite: '🔥', cost: 175, category: 'buff',
      directional: false, range: 1, damage: 0, cooldown: 0, recharge: 3, buff: { damageMult: 2, range: 1 }, fx: null,
      desc: 'Passive. Adjacent friendly attack fortresses deal DOUBLE damage and gain +1 range.' },
    { id: 'tallnut', name: 'Tall-nut', sprite: '🥥', cost: 125, category: 'wall',
      directional: false, range: 0, damage: 0, cooldown: 0, recharge: 20, protectRadius: 1, shieldHp: 2, shieldAll: true, fx: null,
      desc: 'No attack, but it takes TWO hits before it falls — soaking two Seeker Rockets on its own. Against a Spore Mine one hit shields EVERY plant of yours in its 3×3 at once, itself included, where a Wall-nut saves only one.' },
    { id: 'magshroom', name: 'Magnet-shroom', sprite: '🍄', cost: 175, category: 'leech',
      directional: false, range: 1, damage: 0, cooldown: 8, recharge: 20, steal: { item: 1 }, fx: null,
      desc: 'Steals one random support item (to you) from any player who crosses its 3×3 area.' },
    { id: 'twinsun', name: 'Twin Sunflower', sprite: '🌼', cost: 125, category: 'economy',
      directional: false, range: 0, damage: 0, cooldown: 0, recharge: 5, income: 20, fx: null,
      desc: 'No attack. Yields 20 sun every upkeep — double a Sunflower. Guard it well.' },
    { id: 'goldmag', name: 'Sun Magnet', sprite: '🧲', cost: 200, category: 'leech',
      directional: false, range: 2, damage: 0, cooldown: 3, recharge: 15, landOnly: true, steal: { gold: 50 }, fx: null,
      desc: 'Steals 50 sun (to you) from any player who STOPS within its 5×5 area.' },
    { id: 'cattail', name: 'Bamboo Shoot', sprite: '🎋', cost: 275, category: 'attack',
      directional: true, range: 4, damage: 10, cooldown: 4, recharge: 8,
      fx: { kind: 'knockback', amount: 2 },
      desc: 'Long straight line. Knocks anyone crossing it back 2 tiles along their path.' },
    { id: 'bramble', name: 'Bramble Trap', sprite: '🌵', cost: 225, category: 'trap',
      directional: false, area: 'plus', range: 1, damage: 5, cooldown: 2, recharge: 4,
      fx: { kind: 'status', effect: 'root', turns: 1 },
      desc: 'Plus-shaped (the 4 orthogonal cells). Roots anyone who crosses an adjacent cell — they skip their next move.' },
    { id: 'cactus', name: 'Banana Launcher', sprite: '🏹', cost: 400, costPerOwned: 400, category: 'sniper',
      directional: false, range: 0, global: true, damage: 120, cooldown: 6, recharge: 10, fx: null,
      desc: 'Target any opponent anywhere. High damage, long cooldown. Each one you own raises the next one\'s price by 400.' },
    { id: 'goopea', name: 'Goo Peashooter', sprite: '🫛', cost: 175, category: 'attack',
      directional: true, range: 3, damage: 10, cooldown: 1, recharge: 4,
      fx: { kind: 'status', effect: 'poison', turns: 3, power: 10 },
      desc: 'Straight line like the Peashooter. Poisons anyone who crosses it (10 HP/turn for 3 turns).' },
    { id: 'witch', name: 'Witch Hazel', sprite: '🪄', cost: 100, category: 'attack',
      directional: true, range: 4, damage: 0, cooldown: 4, recharge: 2,
      fx: { kind: 'status', effect: 'unlucky', turns: 3 },
      desc: 'Long straight line. Makes anyone who crosses it unlucky for 3 turns — hazard tiles draw twice.' },
    { id: 'chard', name: 'Chard Guard', sprite: '🥬', cost: 300, category: 'attack',
      directional: true, range: 1, damage: 0, cooldown: 1, recharge: 20, uses: 3,
      fx: { kind: 'knockback', amount: 5 },
      desc: 'Faces one cell ahead. Hurls anyone crossing it back 5 tiles. Only 3 uses, then it wilts away.' },
    { id: 'thyme', name: 'Thyme Warp', sprite: '⏳', cost: 150, category: 'reset',
      directional: false, range: 0, damage: 0, cooldown: 0, recharge: 200, startRecharge: 40,
      resetAll: true, fx: null,
      desc: 'Rewinds the whole garden the moment you plant it, then vanishes. EVERY player — you included — is pulled back to their last checkpoint and restored to full HP. One every 200 rounds, and never in the first 40.' }
  ];

  // ---- Support items (consumables) ------------------------------------
  // `cost` is the Item Shop price (sun). Players unlock the shop for CONFIG.shopUnlockCost,
  // then buy any of these at their listed price during their action phase.
  // Shop stock (hand-tuned, scarcer the pricier the item — no formula, tweak freely):
  //   stockMax     — most units a player can have available to buy at once.
  //   restockEvery — the owner's rounds needed to regenerate ONE unit, up to stockMax.
  // A player's shelves start FULL when they unlock the shop.
  var SUPPORT_ITEMS = [
    { id: 'antidote', name: 'Antidote', icon: '💊', target: 'effect', cost: 50, stockMax: 3, restockEvery: 1,
      desc: 'Pick ONE negative effect on you (poison, slow, root…) and cleanse it. Choose well — the rest stay.' },
    { id: 'heal', name: 'First-Aid Berry', icon: '🍓', target: 'none', heal: 60, cost: 75, stockMax: 3, restockEvery: 2,
      desc: 'Restore 60 HP immediately.' },
    // Shop-exclusive gamble. `shopOnly` keeps it out of every random-item source (the 🛒
    // shop tile, gift drops, Care Packages). `odds` are weights out of 100, balanced to an
    // EXPECTED VALUE OF EXACTLY 100 SUN — its own price — and now including the Calculated
    // Gamble in the pool:
    //   34×50 + 29×75 + 25×125 + 4×200(rocket) + 4×200(gamble) + 3×300 + 1×500
    //   = 1700 + 2175 + 3125 + 800 + 800 + 900 + 500 = 10000  ->  10000/100 = 100
    // Antidote is kept within 1.2× of the Berry (34 / 29 = 1.17), and rarity falls with price
    // — cheaper items are commoner, so the Spore Mine is rarer than a Rocket but still more
    // likely than the pricier Warp Whistle (mine 3 > swap 1). Changing any weight or item
    // price breaks the EV — shoptest.js asserts the sum stays 100.
    { id: 'blindbox', name: 'Blind Box', icon: '🎲', target: 'none', cost: 100, stockMax: 2, restockEvery: 3,
      shopOnly: true,
      odds: [
        { id: 'antidote', w: 34 }, { id: 'heal', w: 29 }, { id: 'aegis', w: 25 },
        { id: 'rocket', w: 4 }, { id: 'gamble', w: 4 }, { id: 'mine', w: 3 }, { id: 'swap', w: 1 }
      ],
      desc: 'A sealed box — open it for one random support item. Sold in the Item Shop only.' },
    // Aegis wards only EFFECTS (debuffs, theft, knockback) — NOT damage — and only from before
    // your roll until your next move ends (`preRollOnly`, enforced in useItem). Stack a SECOND
    // one the same turn (stockMax 2) to restore full immunity, damage included — the engine's
    // aegisStacks handles the two strengths.
    { id: 'aegis', name: 'Aegis Charm', icon: '🪬', target: 'none', cost: 125, stockMax: 2, restockEvery: 4, preRollOnly: true,
      desc: 'Ward off EFFECTS — debuffs, theft, knockback — until the end of your next move, but NOT damage. Use it BEFORE you roll. Stack a SECOND Aegis the same turn to block damage too, as it once did.' },
    // Warp Whistle can no longer be played before the roll to set up a guaranteed finish —
    // `postRollOnly` bars it during the roll phase (enforced in useItem).
    { id: 'swap', name: 'Warp Whistle', icon: '🌀', target: 'player', cost: 500, stockMax: 1, restockEvery: 20, postRollOnly: true,
      desc: 'Swap board positions with a chosen opponent. Usable only AFTER you roll.' },
    { id: 'mine', name: 'Spore Mine', icon: '💣', target: 'cell', fuse: 2, radius: 1, damage: 60, cost: 300, stockMax: 1, restockEvery: 8,
      desc: 'Arm a mine on a cell. After 2 of your turns (2 rounds) it detonates in a 3×3 area — damaging every player and destroying every fortress caught in it.' },
    { id: 'rocket', name: 'Seeker Rocket', icon: '🚀', target: 'fortress', cost: 200, stockMax: 1, restockEvery: 5,
      desc: 'Destroy any one chosen enemy fortress.' },
    // Pick your own die face — usable ONLY before you roll. `target: 'steps'` carries the
    // chosen count; `preRollOnly` is enforced in useItem. Not shopOnly, so it can also turn
    // up on a 🛒 shop tile.
    { id: 'gamble', name: 'Calculated Gamble', icon: '🎰', target: 'steps', cost: 200,
      stockMax: 1, restockEvery: 6, minSteps: 1, maxSteps: 6, preRollOnly: true,
      desc: 'Name your next move instead of rolling for it — choose any value from 1 to 6. Can only be used BEFORE you roll, and it counts as your roll.' }
  ];

  var EFFECTS = {
    // `stack: 'extend'` marks a MAGNITUDE effect (one that carries a meaningful `power`): re-applying
    // it ADDS to its duration instead of just refreshing (per-tick power is unchanged — kept at the
    // strongest value seen — so stacks last longer but never hit harder, and there is no cap). Binary /
    // control effects below have no `stack` flag and keep the old refresh (max-turns) behaviour.
    slow: { name: 'Slowed', icon: '🐌', good: false, stack: 'extend', desc: 'Next move is halved (rounded up).' },
    root: { name: 'Rooted', icon: '🕸️', good: false, desc: 'Skips the next move.' },
    poison: { name: 'Poisoned', icon: '☠️', good: false, stack: 'extend', desc: 'Loses HP each upkeep.' },
    vulnerable: { name: 'Vulnerable', icon: '💔', good: false, stack: 'extend', desc: 'Takes extra damage.' },
    disable: { name: 'Jammed', icon: '🚫', good: false, desc: 'A fortress is offline.' },
    nosniper: { name: 'Fogged', icon: '🌫️', good: false, desc: 'Cannot fire snipers or Seeker Rockets.' },
    // persist + forkBased: measured in FORKS, not turns — `power` is how many forks it still
    // forces, so the effect chip shows a fork count, and it never expires by time.
    detour: { name: 'Detour', icon: '🔀', good: false, persist: true, forkBased: true, desc: 'Your next fork is chosen for you at random.' },
    buildlock: { name: 'No Build', icon: '⛔', good: false, sameTurn: true, desc: 'Cannot build.' },
    shield: { name: 'Shielded', icon: '🛡️', good: true, desc: 'Blocks the next hit.' },
    rangeboost: { name: 'Focused', icon: '🎯', good: true, stack: 'extend', desc: 'Your fortresses gain extra range.' },
    discount: { name: 'Thrifty', icon: '🏷️', good: true, desc: 'Your next build is discounted.' },
    extramove: { name: 'Sprinting', icon: '💨', good: true, stack: 'extend', desc: 'Bonus tiles on your next move.' },
    // ----- expansion effects (1b) -----
    regen: { name: 'Regrowth', icon: '💚', good: true, stack: 'extend', desc: 'Heals HP at the start of each turn.' },
    haste: { name: 'Hastened', icon: '⚡', good: true, stack: 'extend', desc: 'Extra tiles on every move.' },
    lucky: { name: 'Lucky', icon: '🍀', good: true, desc: 'Gift tiles draw twice.' },
    curse: { name: 'Cursed', icon: '👿', good: false, desc: 'Gifts you receive give half value.' },
    // ----- expansion effects (1d) -----
    strong: { name: 'Strengthened', icon: '💪', good: true, stack: 'extend', desc: 'All your attacking plants deal extra damage.' },
    unlucky: { name: 'Unlucky', icon: '🐈‍⬛', good: false, desc: 'Hazard tiles draw twice while active.' }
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
      { w: 82, text: 'A wandering traveller gifts you 1 support item', fx: { kind: 'item', count: 1 } },
      { w: 17, text: 'A generous caravan shares 2 support items', fx: { kind: 'item', count: 2 } },
      { w: 1, text: 'A whole merchant caravan showers you with 3 support items', fx: { kind: 'item', count: 3 } }
    ] },
    { id: 'heal', name: 'Healing Dew', icon: '🌿', family_w: 12, tiers: [
      { w: 60, text: 'Morning dew restores 20 HP', fx: { kind: 'heal', amount: 20 } },
      { w: 35, text: 'A herbal poultice restores 40 HP', fx: { kind: 'heal', amount: 40 } },
      { w: 5, text: 'A miracle bloom restores 80 HP', fx: { kind: 'heal', amount: 80 } }
    ] },
    { id: 'shield', name: 'Thorn Shield', icon: '🛡️', family_w: 9, tiers: [
      { w: 70, text: 'A thorny shell blocks the next hit (up to 2 turns)', fx: { kind: 'status', effect: 'shield', turns: 2, power: 1 } },
      { w: 30, text: 'A living hedge blocks the next hit (up to 4 turns)', fx: { kind: 'status', effect: 'shield', turns: 4, power: 1 } }
    ] },
    { id: 'warp', name: 'Vine Warp', icon: '🌱', family_w: 8, tiers: [
      { w: 60, text: 'A springy tendril flings you 2 tiles ahead', fx: { kind: 'teleport', amount: 2 } },
      { w: 38, text: 'Vine-warp whisks you 3 tiles ahead', fx: { kind: 'teleport', amount: 3 } },
      { w: 2, text: 'A great catapult-vine hurls you 5 tiles ahead', fx: { kind: 'teleport', amount: 5 } }
    ] },
    { id: 'sprint', name: 'Caffeinated Sap', icon: '💨', family_w: 8, tiers: [
      { w: 60, text: 'Caffeinated sap: +2 to your next move', fx: { kind: 'status', effect: 'extramove', turns: 1, power: 2 } },
      { w: 38, text: 'Rocket-fuel sap: +3 to your next move', fx: { kind: 'status', effect: 'extramove', turns: 1, power: 3 } },
      { w: 2, text: 'Nitro sap floods your veins: +4 to your next move', fx: { kind: 'status', effect: 'extramove', turns: 1, power: 4 } }
    ] },
    { id: 'cleanse', name: 'Fresh Air', icon: '🍃', family_w: 7, tiers: [
      { w: 72, text: 'A gust of fresh air clears 1 debuff', fx: { kind: 'cleanse', amount: 1 } },
      { w: 24, text: 'A clean mountain breeze clears 2 debuffs', fx: { kind: 'cleanse', amount: 2 } },
      { w: 4, text: 'A cleansing rain washes away ALL your debuffs', fx: { kind: 'cleanse', amount: 99 } }
    ] },
    { id: 'reroll', name: 'Lucky Clover', icon: '🍀', family_w: 6, tiers: [
      { w: 70, text: 'A lucky clover grants a reroll', fx: { kind: 'reroll', amount: 1 } },
      { w: 27, text: 'A four-leaf jackpot grants two rerolls', fx: { kind: 'reroll', amount: 2 } },
      { w: 3, text: 'Impossibly high luck grants five rerolls', fx: { kind: 'reroll', amount: 5 } }
    ] },
    { id: 'discount', name: 'Seed Sale', icon: '🏷️', family_w: 6, tiers: [
      { w: 93, text: 'Seed sale: your next build is half price', fx: { kind: 'status', effect: 'discount', turns: 2, power: 0.5 } },
      { w: 6, text: 'Fire sale: your next build is 70% off', fx: { kind: 'status', effect: 'discount', turns: 2, power: 0.3 } },
      { w: 1, text: 'A seed windfall: your next build is completely FREE', fx: { kind: 'status', effect: 'discount', turns: 2, power: 0 } }
    ] },
    { id: 'focus', name: 'Sunbeam Focus', icon: '🎯', family_w: 5, tiers: [
      { w: 67, text: 'Sunbeam focus: +1 fortress range for 3 turns', fx: { kind: 'status', effect: 'rangeboost', turns: 3, power: 1 } },
      { w: 28, text: 'A solar lens: +2 fortress range for 3 turns', fx: { kind: 'status', effect: 'rangeboost', turns: 3, power: 2 } },
      { w: 5, text: 'A blazing solar array: +3 fortress range for 3 turns', fx: { kind: 'status', effect: 'rangeboost', turns: 3, power: 3 } }
    ] },
    { id: 'interest', name: 'Compost Interest', icon: '📈', family_w: 5, tiers: [
      { w: 89, text: 'Compost interest: +20% of your sun', fx: { kind: 'interest', rate: 0.2 } },
      { w: 10, text: 'A bumper compost yield: +40% of your sun', fx: { kind: 'interest', rate: 0.4 } },
      { w: 1, text: 'A legendary compost yield: +60% of your sun', fx: { kind: 'interest', rate: 0.6 } }
    ] },
    // ----- family that grants the new Strengthened (1d) -----
    { id: 'strong', name: 'Growth Serum', icon: '💪', family_w: 6, tiers: [
      { w: 67, text: 'A growth serum — all your attacking plants hit for +10 (3 turns)', fx: { kind: 'status', effect: 'strong', turns: 3, power: 10 } },
      { w: 28, text: 'A potent growth serum — all your attacking plants hit for +20 (3 turns)', fx: { kind: 'status', effect: 'strong', turns: 3, power: 20 } },
      { w: 5, text: 'An unstable growth serum — all your attacking plants hit for +30 (3 turns)', fx: { kind: 'status', effect: 'strong', turns: 3, power: 30 } }
    ] },
    // ----- families that grant the new expansion buffs (1b) -----
    { id: 'regen', name: 'Regrowth Sap', icon: '💚', family_w: 5, tiers: [
      { w: 67, text: 'Regrowth sap knits your wounds (+15 HP each turn for 3 turns)', fx: { kind: 'status', effect: 'regen', turns: 3, power: 15 } },
      { w: 28, text: 'Potent regrowth sap floods you (+20 HP each turn for 4 turns)', fx: { kind: 'status', effect: 'regen', turns: 4, power: 20 } },
      { w: 5, text: 'A miraculous regrowth sap surges through you (+30 HP each turn for 4 turns)', fx: { kind: 'status', effect: 'regen', turns: 4, power: 30 } }
    ] },
    { id: 'haste', name: 'Windsole', icon: '⚡', family_w: 5, tiers: [
      { w: 85, text: 'Windsole boots: +1 movement each turn (3 turns)', fx: { kind: 'status', effect: 'haste', turns: 3, power: 1 } },
      { w: 15, text: 'Storm-runner boots: +2 movement each turn (3 turns)', fx: { kind: 'status', effect: 'haste', turns: 3, power: 2 } }
    ] },
    { id: 'lucky', name: 'Ladybug Luck', icon: '🍀', family_w: 4, tiers: [
      { w: 90, text: 'A ladybug perches on you — gift tiles draw twice for 3 turns', fx: { kind: 'status', effect: 'lucky', turns: 3, power: 1 } },
      { w: 10, text: 'A swarm of ladybugs blesses you — gift tiles draw twice for 5 turns', fx: { kind: 'status', effect: 'lucky', turns: 5, power: 1 } }
    ] }
  ];

  var DEBUFFS = [
    { id: 'slow', name: 'Sticky Sap', icon: '🐌', family_w: 12, tiers: [
      { w: 70, text: 'Sticky sap slows your next move', fx: { kind: 'status', effect: 'slow', turns: 1, power: 2 } },
      { w: 30, text: 'A tar pit mires you for two turns', fx: { kind: 'status', effect: 'slow', turns: 2, power: 2 } }
    ] },
    { id: 'poison', name: 'Spore Cloud', icon: '☠️', family_w: 11, tiers: [
      { w: 60, text: 'A spore cloud poisons you (15/turn for 3)', fx: { kind: 'status', effect: 'poison', turns: 3, power: 15 } },
      { w: 35, text: 'A toxic bloom poisons you deeply (20/turn for 4)', fx: { kind: 'status', effect: 'poison', turns: 4, power: 20 } },
      { w: 5, text: 'A necrotic bloom rots you to the core (25/turn for 5)', fx: { kind: 'status', effect: 'poison', turns: 5, power: 25 } }
    ] },
    { id: 'tax', name: 'Aphid Swarm', icon: '💸', family_w: 11, tiers: [
      { w: 60, text: 'Aphids nibble away 10 sun', fx: { kind: 'goldtax', amount: 10 } },
      { w: 30, text: 'A locust swarm strips 25 sun', fx: { kind: 'goldtax', amount: 25 } },
      { w: 10, text: 'A bandit beetle robs 50 sun', fx: { kind: 'goldtax', amount: 50 } }
    ] },
    { id: 'rot', name: 'Compost Rot', icon: '📉', family_w: 5, tiers: [
      { w: 87, text: 'Compost rot spoils 20% of your sun', fx: { kind: 'goldpct', rate: 0.2 } },
      { w: 10, text: 'A creeping blight spoils 40% of your sun', fx: { kind: 'goldpct', rate: 0.4 } },
      { w: 3, text: 'A ravaging blight devours 60% of your sun', fx: { kind: 'goldpct', rate: 0.6 } }
    ] },
    { id: 'damage', name: 'Falling Hazard', icon: '🥥', family_w: 11, tiers: [
      { w: 60, text: 'A falling coconut cracks you for 30', fx: { kind: 'damage', amount: 30 } },
      { w: 30, text: 'A rockslide batters you for 50', fx: { kind: 'damage', amount: 50 } },
      { w: 10, text: 'A crashing log crushes you for 90', fx: { kind: 'damage', amount: 90 } }
    ] },
    { id: 'knock', name: 'Gust Bomb', icon: '💥', family_w: 9, tiers: [
      { w: 60, text: 'A gust bomb knocks you back 2', fx: { kind: 'knockback', amount: 2 } },
      { w: 30, text: 'A blast bomb knocks you back 3', fx: { kind: 'knockback', amount: 3 } },
      { w: 10, text: 'A hurricane hurls you back 5', fx: { kind: 'knockback', amount: 5 } }
    ] },
    { id: 'root', name: 'Tangleroot', icon: '🕸️', family_w: 4, tiers: [
      { w: 90, text: 'Tangled roots make you skip your next move', fx: { kind: 'status', effect: 'root', turns: 1 } },
      { w: 10, text: 'Iron brambles pin you for two turns', fx: { kind: 'status', effect: 'root', turns: 2 } }
    ] },
    { id: 'loseitem', name: 'Thieving Crow', icon: '🐦', family_w: 8, tiers: [
      { w: 79, text: 'A thieving crow snatches a support item', fx: { kind: 'loseitems', amount: 1 } },
      { w: 19, text: 'A pair of magpies grab two supplies', fx: { kind: 'loseitems', amount: 2 } },
      { w: 2, text: 'A murder of crows strips three of your supplies', fx: { kind: 'loseitems', amount: 3 } }
    ] },
    { id: 'disable', name: 'Rust Jam', icon: '⚙️', family_w: 7, tiers: [
      { w: 70, text: 'Rust jams a random fortress for 2 turns', fx: { kind: 'disable', turns: 2 } },
      { w: 30, text: 'Deep corrosion jams a fortress for 3 turns', fx: { kind: 'disable', turns: 3 } }
    ] },
    { id: 'vuln', name: 'Wilt', icon: '💔', family_w: 5, tiers: [
      { w: 67, text: 'Wilt leaves you taking +10 damage (2 turns)', fx: { kind: 'status', effect: 'vulnerable', turns: 2, power: 10 } },
      { w: 30, text: 'Deep wilt leaves you taking +20 damage (2 turns)', fx: { kind: 'status', effect: 'vulnerable', turns: 2, power: 20 } },
      { w: 3, text: 'Total wilt leaves you taking +30 damage (2 turns)', fx: { kind: 'status', effect: 'vulnerable', turns: 2, power: 30 } }
    ] },
    // detour is measured in FORKS (persist, forkBased): `power` = how many upcoming forks
    // are forced random. Never expires by time, so a light one still bites eventually.
    { id: 'detour', name: 'Overgrowth', icon: '🔀', family_w: 5, tiers: [
      { w: 67, text: 'Overgrowth forces a random turn at your next fork', fx: { kind: 'status', effect: 'detour', turns: 1, power: 1 } },
      { w: 28, text: 'Dense overgrowth forces random turns at your next 2 forks', fx: { kind: 'status', effect: 'detour', turns: 1, power: 2 } },
      { w: 5, text: 'A living labyrinth forces random turns at your next 3 forks', fx: { kind: 'status', effect: 'detour', turns: 1, power: 3 } }
    ] },
    // buildlock is `sameTurn`, so turns = exactly how many of your turns are frozen: the
    // light snap costs only this turn's build, the hard freeze this turn and the next.
    { id: 'buildlock', name: 'Frost Snap', icon: '🧊', family_w: 5, tiers: [
      { w: 85, text: 'A frost snap stops you building this turn', fx: { kind: 'status', effect: 'buildlock', turns: 1 } },
      { w: 15, text: 'A hard freeze stops you building this turn and the next', fx: { kind: 'status', effect: 'buildlock', turns: 2 } }
    ] },
    { id: 'nosniper', name: 'Fog', icon: '🌫️', family_w: 4, tiers: [
      { w: 70, text: 'Fog rolls in and blinds your snipers (3 turns)', fx: { kind: 'status', effect: 'nosniper', turns: 3 } },
      { w: 30, text: 'A thick fog settles over your garden (5 turns)', fx: { kind: 'status', effect: 'nosniper', turns: 5 } }
    ] },
    // ----- family that inflicts the new curse (1b) -----
    { id: 'curse', name: 'Hex', icon: '👿', family_w: 5, tiers: [
      { w: 70, text: 'A hex curses you — gifts give half value (3 turns)', fx: { kind: 'status', effect: 'curse', turns: 3 } },
      { w: 30, text: 'A deep hex curses you for longer (5 turns)', fx: { kind: 'status', effect: 'curse', turns: 5 } }
    ] },
    // ----- family that inflicts the new Unlucky (1d) — the mirror of Lucky -----
    { id: 'unlucky', name: 'Ill Omen', icon: '🐈‍⬛', family_w: 5, tiers: [
      { w: 90, text: 'An ill omen dogs you — hazards strike twice (3 turns)', fx: { kind: 'status', effect: 'unlucky', turns: 3 } },
      { w: 10, text: 'A black omen settles on you — hazards strike twice (5 turns)', fx: { kind: 'status', effect: 'unlucky', turns: 5 } }
    ] }
  ];

  // ---- Meta events — fire when a player STOPS on a 🌐 META tile -------------
  // Same tiered schema as GIFTS/DEBUFFS, plus a `scope` (who it hits):
  //   all | others | lowest | leader | random1   (see META_EVENT.md).
  // fx must be "global-safe" (no teleport/knockback broadcast). Applied per target.
  var META_EVENTS = [
    // ----- A. economy boons (all) -----
    { id: 'harvest', name: 'Bountiful Harvest', icon: '🌾', family_w: 10, scope: 'all', tiers: [
      { w: 78, text: 'A bountiful harvest — everyone gains 40 sun', fx: { kind: 'gold', amount: 40 } },
      { w: 19, text: 'A record harvest — everyone gains 80 sun', fx: { kind: 'gold', amount: 80 } },
      { w: 3, text: 'A legendary harvest — everyone gains 160 sun', fx: { kind: 'gold', amount: 160 } }
    ] },
    { id: 'care', name: 'Care Packages', icon: '📦', family_w: 9, scope: 'all', tiers: [
      { w: 73, text: 'Care packages drop — everyone gets 1 random item', fx: { kind: 'item', count: 1 } },
      { w: 24, text: 'An airdrop — everyone gets 2 random items', fx: { kind: 'item', count: 2 } },
      { w: 3, text: 'A massive airdrop — everyone gets 3 random items', fx: { kind: 'item', count: 3 } }
    ] },
    { id: 'chest', name: 'Community Chest', icon: '🧰', family_w: 7, scope: 'all', tiers: [
      { w: 67, text: 'A community chest — everyone earns 10% interest', fx: { kind: 'interest', rate: 0.1 } },
      { w: 28, text: 'A bumper chest — everyone earns 20% interest', fx: { kind: 'interest', rate: 0.2 } },
      { w: 5, text: 'A treasure vault — everyone earns 30% interest', fx: { kind: 'interest', rate: 0.3 } }
    ] },
    { id: 'draw', name: 'Lucky Draw', icon: '🎟️', family_w: 6, scope: 'all', tiers: [
      { w: 75, text: 'A lucky draw — everyone gains 1 reroll', fx: { kind: 'reroll', amount: 1 } },
      { w: 25, text: 'A grand raffle — everyone gains 2 rerolls', fx: { kind: 'reroll', amount: 2 } }
    ] },
    { id: 'subsidy', name: 'Seed Subsidy', icon: '🌱', family_w: 6, scope: 'all', tiers: [
      { w: 70, text: "A seed subsidy — everyone's next build is 20% cheaper", fx: { kind: 'status', effect: 'discount', turns: 1, power: 0.8 } },
      { w: 30, text: "A bumper subsidy — everyone's next build is 40% cheaper", fx: { kind: 'status', effect: 'discount', turns: 1, power: 0.6 } }
    ] },
    // ----- B. economy banes (all) -----
    { id: 'toll', name: 'Toll Gate', icon: '🚧', family_w: 8, scope: 'all', tiers: [
      { w: 70, text: 'A toll gate — everyone pays 25 sun', fx: { kind: 'goldtax', amount: 25 } },
      { w: 30, text: 'Extra toll gate — everyone pays 50 sun', fx: { kind: 'goldtax', amount: 50 } }
    ] },
    { id: 'bandit', name: 'Bandit Raid', icon: '🦝', family_w: 7, scope: 'all', tiers: [
      { w: 75, text: 'A bandit raid — everyone loses 1 random item', fx: { kind: 'loseitems', amount: 1 } },
      { w: 25, text: 'A brazen raid — everyone loses 2 random items', fx: { kind: 'loseitems', amount: 2 } }
    ] },
    { id: 'crash', name: 'Market Crash', icon: '📉', family_w: 4, scope: 'all', tiers: [
      { w: 70, text: 'A market crash — everyone loses 50 sun', fx: { kind: 'goldtax', amount: 50 } },
      { w: 30, text: 'A total crash — everyone loses 80 sun', fx: { kind: 'goldtax', amount: 80 } }
    ] },
    // ----- C. buffs (all) -----
    { id: 'secondwind', name: 'Second Wind', icon: '💗', family_w: 8, scope: 'all', tiers: [
      { w: 58, text: 'A second wind — everyone heals 40 HP', fx: { kind: 'heal', amount: 40 } },
      { w: 38, text: 'A strong second wind — everyone heals 80 HP', fx: { kind: 'heal', amount: 80 } },
      { w: 4, text: 'A miraculous second wind — everyone heals 160 HP', fx: { kind: 'heal', amount: 160 } }
    ] },
    { id: 'rally', name: 'Rallying Cry', icon: '📣', family_w: 7, scope: 'all', tiers: [
      { w: 70, text: 'A rallying cry — everyone gets +2 tiles on their next move', fx: { kind: 'status', effect: 'extramove', turns: 1, power: 2 } },
      { w: 30, text: 'A war cry — everyone gets +3 tiles on their next move', fx: { kind: 'status', effect: 'extramove', turns: 1, power: 3 } }
    ] },
    { id: 'tailwind', name: 'Tailwind', icon: '🍃', family_w: 7, scope: 'all', tiers: [
      { w: 70, text: 'A tailwind — everyone gains +1 tile per move for 3 turns', fx: { kind: 'status', effect: 'haste', turns: 3, power: 1 } },
      { w: 30, text: 'A gale — everyone gains +2 tiles per move for 3 turns', fx: { kind: 'status', effect: 'haste', turns: 3, power: 2 } }
    ] },
    { id: 'regrowth', name: 'Regrowth Rain', icon: '🌦️', family_w: 6, scope: 'all', tiers: [
      { w: 70, text: 'Regrowth rain — everyone heals +10 HP each turn for 3 turns', fx: { kind: 'status', effect: 'regen', turns: 3, power: 10 } },
      { w: 30, text: 'A healing monsoon — everyone heals +20 HP each turn for 3 turns', fx: { kind: 'status', effect: 'regen', turns: 3, power: 20 } }
    ] },
    { id: 'aegis', name: 'Aegis Bloom', icon: '🛡️', family_w: 6, scope: 'all', tiers: [
      { w: 70, text: 'An aegis bloom — everyone gains a shield (up to 2 turns)', fx: { kind: 'status', effect: 'shield', turns: 2, power: 1 } },
      { w: 30, text: 'A greater aegis bloom — everyone gains a shield (up to 4 turns)', fx: { kind: 'status', effect: 'shield', turns: 4, power: 1 } }
    ] },
    { id: 'focuspollen', name: 'Focus Pollen', icon: '🎯', family_w: 5, scope: 'all', tiers: [
      { w: 70, text: "Focus pollen — everyone's fortresses gain +1 range for 3 turns", fx: { kind: 'status', effect: 'rangeboost', turns: 3, power: 1 } },
      { w: 30, text: "A pollen bloom — everyone's fortresses gain +2 range for 3 turns", fx: { kind: 'status', effect: 'rangeboost', turns: 3, power: 2 } }
    ] },
    { id: 'cleanse', name: 'Spring Cleaning', icon: '🧹', family_w: 6, scope: 'all', tiers: [
      { w: 70, text: 'Spring cleaning — everyone sheds 1 debuff', fx: { kind: 'cleanse', amount: 1 } },
      { w: 30, text: 'A deep clean — everyone sheds 2 debuffs', fx: { kind: 'cleanse', amount: 2 } }
    ] },
    { id: 'fourleaf', name: 'Four-Leaf Field', icon: '🍀', family_w: 5, scope: 'all', tiers: [
      { w: 70, text: 'A four-leaf field — everyone is Lucky for 3 turns', fx: { kind: 'status', effect: 'lucky', turns: 3, power: 1 } },
      { w: 30, text: 'A clover meadow — everyone is Lucky for 5 turns', fx: { kind: 'status', effect: 'lucky', turns: 5, power: 1 } }
    ] },
    { id: 'bloomsurge', name: 'Bloom Surge', icon: '💪', family_w: 6, scope: 'all', tiers: [
      { w: 70, text: "A bloom surge — everyone's attacking plants hit for +10", fx: { kind: 'status', effect: 'strong', turns: 3, power: 10 } },
      { w: 30, text: "A furious bloom surge — everyone's attacking plants hit for +20", fx: { kind: 'status', effect: 'strong', turns: 3, power: 20 } }
    ] },
    // ----- D. debuffs (all) -----
    { id: 'coldsnap', name: 'Cold Snap', icon: '🥶', family_w: 7, scope: 'all', tiers: [
      { w: 70, text: 'A cold snap — everyone is slowed for 1 turn', fx: { kind: 'status', effect: 'slow', turns: 1, power: 2 } },
      { w: 30, text: 'A hard freeze — everyone is slowed for 2 turns', fx: { kind: 'status', effect: 'slow', turns: 2, power: 2 } }
    ] },
    { id: 'sporestorm', name: 'Spore Storm', icon: '☠️', family_w: 6, scope: 'all', tiers: [
      { w: 70, text: 'A spore storm — everyone is poisoned (15 HP/turn for 2 turns)', fx: { kind: 'status', effect: 'poison', turns: 2, power: 15 } },
      { w: 30, text: 'A toxic tempest — everyone is poisoned (20 HP/turn for 3 turns)', fx: { kind: 'status', effect: 'poison', turns: 3, power: 20 } }
    ] },
    { id: 'wilting', name: 'Wilting Wind', icon: '🥀', family_w: 5, scope: 'all', tiers: [
      { w: 70, text: 'A wilting wind — everyone takes +10 damage per hit (2 turns)', fx: { kind: 'status', effect: 'vulnerable', turns: 2, power: 10 } },
      { w: 30, text: 'A withering gale — everyone takes +20 damage per hit (2 turns)', fx: { kind: 'status', effect: 'vulnerable', turns: 2, power: 20 } }
    ] },
    { id: 'heavyfog', name: 'Heavy Fog', icon: '🌫️', family_w: 5, scope: 'all', tiers: [
      { w: 70, text: 'Heavy fog — no one can fire snipers (3 turns)', fx: { kind: 'status', effect: 'nosniper', turns: 3 } },
      { w: 30, text: 'A blanket of fog smothers the garden — no snipers (5 turns)', fx: { kind: 'status', effect: 'nosniper', turns: 5 } }
    ] },
    { id: 'freeze', name: 'Deep Freeze', icon: '🧊', family_w: 5, scope: 'all', tiers: [
      { w: 70, text: 'A deep freeze — no one can build this turn', fx: { kind: 'status', effect: 'buildlock', turns: 1 } },
      { w: 30, text: 'A glacier — no one can build this turn or the next', fx: { kind: 'status', effect: 'buildlock', turns: 2 } }
    ] },
    { id: 'hexcloud', name: 'Hex Cloud', icon: '👿', family_w: 5, scope: 'all', tiers: [
      { w: 70, text: 'A hex cloud — everyone is cursed for 3 turns', fx: { kind: 'status', effect: 'curse', turns: 3 } },
      { w: 30, text: 'A cursed storm — everyone is cursed for 5 turns', fx: { kind: 'status', effect: 'curse', turns: 5 } }
    ] },
    { id: 'illwind', name: 'Ill Wind', icon: '🐈‍⬛', family_w: 5, scope: 'all', tiers: [
      { w: 70, text: 'An ill wind — hazards strike everyone twice (3 turns)', fx: { kind: 'status', effect: 'unlucky', turns: 3 } },
      { w: 30, text: 'A black wind — hazards strike everyone twice (5 turns)', fx: { kind: 'status', effect: 'unlucky', turns: 5 } }
    ] },
    { id: 'meteor', name: 'Meteor Shower', icon: '☄️', family_w: 4, scope: 'all', tiers: [
      { w: 68, text: 'A meteor shower — everyone takes 40 damage', fx: { kind: 'damage', amount: 40 } },
      { w: 28, text: 'A cataclysm — everyone takes 70 damage', fx: { kind: 'damage', amount: 70 } },
      { w: 4, text: 'An extinction event — everyone takes 120 damage', fx: { kind: 'damage', amount: 120 } }
    ] },
    { id: 'rustwave', name: 'Rust Wave', icon: '⚙️', family_w: 5, scope: 'all', tiers: [
      { w: 70, text: "A rust wave — everyone's random fortress jams for 2 turns", fx: { kind: 'disable', turns: 2 } },
      { w: 30, text: "A corrosion surge — everyone's random fortress jams for 3 turns", fx: { kind: 'disable', turns: 3 } }
    ] },
    // ----- E. hurt the opponents (others) -----
    { id: 'headstart', name: 'Head Start', icon: '🏃', family_w: 5, scope: 'others', tiers: [
      { w: 70, text: 'You surge ahead — every rival is slowed for 1 turn', fx: { kind: 'status', effect: 'slow', turns: 1, power: 2 } },
      { w: 30, text: 'You bolt clear — every rival is slowed for 2 turns', fx: { kind: 'status', effect: 'slow', turns: 2, power: 2 } }
    ] },
    { id: 'tollrivals', name: 'Toll on Rivals', icon: '💸', family_w: 6, scope: 'others', tiers: [
      { w: 70, text: 'A toll on rivals — every opponent loses 10 sun', fx: { kind: 'goldtax', amount: 10 } },
      { w: 30, text: 'A steep toll on rivals — every opponent loses 25 sun', fx: { kind: 'goldtax', amount: 25 } }
    ] },
    { id: 'smoke', name: 'Smoke Screen', icon: '💨', family_w: 5, scope: 'others', tiers: [
      { w: 70, text: 'A smoke screen — no rival can fire snipers for 2 turns', fx: { kind: 'status', effect: 'nosniper', turns: 2 } },
      { w: 30, text: 'A thick smoke screen — no rival can fire snipers for 3 turns', fx: { kind: 'status', effect: 'nosniper', turns: 3 } }
    ] },
    { id: 'sabotage', name: 'Sabotage', icon: '🧨', family_w: 5, scope: 'others', tiers: [
      { w: 70, text: "Sabotage — a fortress of every rival jams for 2 turns", fx: { kind: 'disable', turns: 2 } },
      { w: 30, text: "Deep sabotage — a fortress of every rival jams for 3 turns", fx: { kind: 'disable', turns: 3 } }
    ] },
    { id: 'barricade', name: 'Thorn Barricade', icon: '🌿', family_w: 3, scope: 'others', tiers: [
      { w: 100, text: 'A thorn barricade — every rival skips their next move', fx: { kind: 'status', effect: 'root', turns: 1 } }
    ] },
    { id: 'maze', name: 'Hedge Maze', icon: '🔀', family_w: 4, scope: 'others', tiers: [
      { w: 70, text: 'A hedge maze — every rival is forced random at their next fork', fx: { kind: 'status', effect: 'detour', turns: 1, power: 1 } },
      { w: 30, text: 'A twisting labyrinth — every rival is forced random at their next 2 forks', fx: { kind: 'status', effect: 'detour', turns: 1, power: 2 } }
    ] },
    // ----- F. catch-up for the trailing racer (lowest) -----
    { id: 'underdog', name: 'Underdog Grant', icon: '🎗️', family_w: 6, scope: 'lowest', tiers: [
      { w: 67, text: 'An underdog grant — the trailing racer gains 80 sun', fx: { kind: 'gold', amount: 80 } },
      { w: 28, text: 'A big grant — the trailing racer gains 120 sun', fx: { kind: 'gold', amount: 120 } },
      { w: 5, text: 'A landslide grant — the trailing racer gains 200 sun', fx: { kind: 'gold', amount: 200 } }
    ] },
    { id: 'comeback', name: 'Comeback Kit', icon: '🎒', family_w: 5, scope: 'lowest', tiers: [
      { w: 75, text: 'A comeback kit — the trailing racer gets 1 item', fx: { kind: 'item', count: 1 } },
      { w: 25, text: 'A full comeback kit — the trailing racer gets 2 items', fx: { kind: 'item', count: 2 } }
    ] },
    { id: 'secondchance', name: 'Second Chance', icon: '🏁', family_w: 4, scope: 'lowest', tiers: [
      { w: 70, text: 'A second chance — the trailing racer gains +1 tile per move for 3 turns', fx: { kind: 'status', effect: 'haste', turns: 3, power: 1 } },
      { w: 30, text: 'A real break — the trailing racer gains +2 tiles per move for 3 turns', fx: { kind: 'status', effect: 'haste', turns: 3, power: 2 } }
    ] },
    { id: 'pityheal', name: 'Pity Heal', icon: '❤️‍🩹', family_w: 4, scope: 'lowest', tiers: [
      { w: 70, text: 'A helping hand — the trailing racer heals 120 HP', fx: { kind: 'heal', amount: 120 } },
      { w: 30, text: 'Full recovery — the trailing racer heals 200 HP', fx: { kind: 'heal', amount: 200 } }
    ] },
    // ----- G. rein in the leader (leader) -----
    { id: 'tallpoppy', name: 'Tall Poppy', icon: '👑', family_w: 5, scope: 'leader', tiers: [
      { w: 70, text: 'Tall poppy — the leader is taxed 60 sun', fx: { kind: 'goldtax', amount: 60 } },
      { w: 30, text: 'A heavy levy — the leader is taxed 100 sun', fx: { kind: 'goldtax', amount: 100 } }
    ] },
    { id: 'bounty', name: 'Bounty on the Leader', icon: '🏹', family_w: 4, scope: 'leader', tiers: [
      { w: 90, text: 'A bounty on the leader — they take 60 damage', fx: { kind: 'damage', amount: 60 } },
      { w: 10, text: 'A big bounty on the leader — they take 120 damage', fx: { kind: 'damage', amount: 120 } }
    ] },
    { id: 'headwind', name: 'Headwind', icon: '🌬️', family_w: 4, scope: 'leader', tiers: [
      { w: 70, text: 'A headwind — the leader is slowed for 1 turn', fx: { kind: 'status', effect: 'slow', turns: 1, power: 2 } },
      { w: 30, text: 'A gale — the leader is slowed for 2 turns', fx: { kind: 'status', effect: 'slow', turns: 2, power: 2 } }
    ] },
    { id: 'stickycrown', name: 'Sticky Crown', icon: '🕸️', family_w: 3, scope: 'leader', tiers: [
      { w: 100, text: 'A sticky crown — the leader skips their next move', fx: { kind: 'status', effect: 'root', turns: 1 } }
    ] },
    // ----- H. one random racer (random1) -----
    { id: 'wildfortune', name: 'Wild Fortune', icon: '🎰', family_w: 4, scope: 'random1', tiers: [
      { w: 67, text: 'Wild fortune — a random racer wins 100 sun', fx: { kind: 'gold', amount: 100 } },
      { w: 28, text: 'A jackpot — a random racer wins 150 sun', fx: { kind: 'gold', amount: 150 } },
      { w: 5, text: 'A mega jackpot — a random racer wins 250 sun', fx: { kind: 'gold', amount: 250 } }
    ] },
    { id: 'cosmicjoke', name: 'Cosmic Joke', icon: '🃏', family_w: 8, scope: 'random1', tiers: [
      { w: 70, text: 'A cosmic joke — a random racer is poisoned (15 HP/turn for 3 turns)', fx: { kind: 'status', effect: 'poison', turns: 3, power: 15 } },
      { w: 30, text: 'A cruel joke — a random racer is poisoned (20 HP/turn for 4 turns)', fx: { kind: 'status', effect: 'poison', turns: 4, power: 20 } }
    ] }
  ];

  // MAPS / MAP_LIST are populated by game/maps.js from public/maps/*.json
  var DATA = {
    CONFIG: CONFIG, PLAYERS: PLAYERS, AI_LEVELS: AI_LEVELS, AI_LEVEL_LABELS: AI_LEVEL_LABELS,
    DEFAULT_AI_LEVEL: DEFAULT_AI_LEVEL, AI_LEVEL_VERSION: 2, EASY_RELEASED: EASY_RELEASED,
    normalizeAiLevel: normalizeAiLevel, migrateAiLevel: migrateAiLevel, migrateAiGame: migrateAiGame,
    FACINGS: FACINGS, FACING_ORDER: FACING_ORDER,
    FORTRESSES: FORTRESSES, SUPPORT_ITEMS: SUPPORT_ITEMS, EFFECTS: EFFECTS,
    TILE_KINDS: TILE_KINDS, GIFTS: GIFTS, DEBUFFS: DEBUFFS, META_EVENTS: META_EVENTS, MAPS: {}, MAP_LIST: []
  };

  root.GGData = DATA;
  if (typeof module !== 'undefined' && module.exports) module.exports = DATA;
})(typeof self !== 'undefined' ? self : this);
