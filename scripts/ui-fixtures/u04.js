// Extra fixtures for tool availability and board feedback. The B02 inventory
// of baseline scenes stays unchanged unless --u04 is supplied to serve.js.
const assert = require('node:assert/strict');
const E = require('../../shared/engine');

function u04Scenes(base) {
  function snapshot(id) {
    return structuredClone(base.find(scene => scene.id === id).game);
  }

  let tools = snapshot('medium-action');
  const current = tools.current;
  tools.players[current].gold = 2000;
  tools = E.buyShop(E.buyShovel(tools));
  const player = tools.players[current];
  player.items.gamble = 1;
  player.shopStock.rocket = { n: 0, cd: 3 };
  player.gold = 175;

  function landing(kind) {
    const input = snapshot('medium-fork');
    const target = input.pending.forkOptions[0];
    input.tileType[target] = kind;
    input.fortresses = [];
    input.players.forEach(p => { p.hp = 150; p.effects = []; });
    for (let seed = 1; seed <= 5000; seed++) {
      E.seedRng(input, seed);
      const result = E.advanceMove(input, target);
      const changedTotals = input.players.filter((p, i) => p.hp !== result.players[i].hp || p.gold !== result.players[i].gold).length;
      if (result.lastEvent?.kind === kind && (kind === 'shop' || changedTotals >= (kind === 'meta' ? 2 : 1))) {
        return { id: 'u04-' + kind, game: input };
      }
    }
    throw Error('No landing seed for ' + kind);
  }

  function sniper(mode) {
    const game = snapshot('medium-action');
    game.gameMode = mode;
    game.players.forEach(p => { p.alive = true; p.effects = []; });
    game.players[1].hp = 5;
    game.fortresses.find(f => f.type === 'cactus').cooldownLeft = 0;
    assert.ok(game.fortresses.some(f => f.type === 'cactus' && f.owner === game.current));
    return { id: 'u04-snipe-' + mode, game };
  }

  return [
    { id: 'u04-tools', game: tools },
    ...['gift', 'debuff', 'mixed', 'shop', 'meta'].map(landing),
    sniper('race'), sniper('survival'),
    { id: 'u04-takeover', game: snapshot('medium-roll'), aiTakeover: true }
  ].map((scene, i) => ({ ...scene, code: 'UF' + String(i + 1).padStart(3, '0') }));
}

module.exports = u04Scenes;
